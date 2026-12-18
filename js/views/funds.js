// =============================================================================
// funds.js — Savings funds / envelopes: emergency fund, giving, reserves,
// spending allowances. Balances = starting balance + plan allocations + money
// added − money spent from the fund + interest (see finance.simulateFunds).
// =============================================================================

import { db } from '../db.js';
import { CONFIG } from '../config.js';
import { loadAll, ensureCategory, getSettings, saveSettings } from '../store.js';
import { convertToUSD } from '../rates.js';
import { el, fmtUSD, toast, todayISO, openSheet, field, sparkline, progress, isValidISODate, shortMonth, ask } from '../util.js';
import { interestMode, goalPace } from '../finance.js';
import { navigate } from '../router.js';

export const FUND_KINDS = [
  { value: 'savings', label: 'Savings', icon: '◆' },
  { value: 'giving', label: 'Giving', icon: '♥' },
  { value: 'reserve', label: 'Reserve', icon: '▣' },
  { value: 'spending', label: 'Spending money', icon: '◎' },
];
const kindMeta = (k) => FUND_KINDS.find((x) => x.value === k) || FUND_KINDS[0];
const nameOf = (data, id) => data?.funds?.find((x) => x.id === id)?.name || 'another fund';
const INTEREST_LABEL = (f, data) => f.interestMode === 'parent' ? `part of ${nameOf(data, f.parentId)}`
  : f.interestMode === 'auto' ? `earns ${f.fund.apy}% APY${interestDestLabel(f.fund.id, data)}`
  : f.interestMode === 'manual' ? 'interest logged by you' : 'no interest (cash)';
export const INTEREST_MODES = [
  { value: 'auto', label: 'In an account that pays interest — estimate it for me' },
  { value: 'manual', label: 'In an account that pays interest — I’ll enter what I get' },
  { value: 'none', label: 'Cash / checking — earns no interest' },
];
const refresh = () => navigate('/funds');

export async function renderFunds() {
  const data = await loadAll();
  const { sim } = data;

  const root = el('div', { class: 'view view-funds' });
  root.append(el('div', { class: 'view-head' }, [
    el('h1', {}, 'Funds'),
    el('div', { class: 'head-actions' }, [
      sim.funds.length ? el('button', { class: 'btn btn-sm', onClick: () => balancesSheet(data) }, 'Set balances') : null,
      el('button', { class: 'btn btn-primary btn-sm', onClick: () => fundSheet(null) }, '＋ New fund'),
    ]),
  ]));

  // Interest boxes only once some fund can earn interest.
  const earns = sim.interestToDate > 0 || sim.funds.some((f) => f.interestMode === 'manual' || (f.interestMode === 'auto' && Number(f.fund.apy) > 0));
  root.append(el('div', { class: 'grid cards-3' }, [
    tile('Total in funds', fmtUSD(sim.total)),
    ...(earns ? [
      tile('Interest earned so far', fmtUSD(sim.interestToDate), 'pos'),
      tile('Interest this month (est.)', fmtUSD(sim.funds.reduce((a, f) => a + f.interestThisMonth, 0)), 'pos'),
    ] : []),
  ]));

  if (!sim.funds.length) {
    root.append(el('div', { class: 'card empty' }, [
      el('p', {}, 'Funds are pots of money for a purpose — an emergency fund, giving, a business reserve, a vacation.'),
      el('p', { class: 'muted small' }, 'Your money plan fills them automatically each month.'),
      el('button', { class: 'btn btn-primary btn-sm', onClick: () => fundSheet(null) }, 'Create your first fund'),
    ]));
    return root;
  }

  // A fund with parts is shown as one group: the account, then its parts.
  const grid = el('div', { class: 'fund-grid' });
  const byId = new Map(sim.funds.map((f) => [f.fund.id, f]));
  // Groups first: on wide screens they span the full row, so they don't leave gaps.
  const tops = sim.funds.filter((f) => !f.parentId).sort((a, b) => (b.childIds.length > 0) - (a.childIds.length > 0));
  for (const f of tops) {
    if (!f.childIds.length) { grid.append(fundCard(f, data)); continue; }
    grid.append(el('div', { class: 'fund-group' }, [
      fundCard(f, data),
      el('div', { class: 'fund-subgrid' }, f.childIds.map((id) => byId.get(id)).filter(Boolean).map((c) => fundCard(c, data))),
    ]));
  }
  root.append(grid);
  return root;
}

// " → Spending Money" when this fund's interest is sent somewhere else.
function interestDestLabel(id, data) {
  const to = getSettings().interest_to?.[id];
  if (!to || to === id) return '';
  if (to === 'everyday') return ' → everyday money';
  if (to === 'income') return ' → counted as income';
  const f = data?.funds?.find((x) => x.id === to);
  return f ? ` → ${f.name}` : '';
}

function tile(label, value, tone) {
  return el('div', { class: 'card summary-card' }, [
    el('div', { class: 'summary-label' }, label),
    el('div', { class: 'summary-value ' + (tone || '') }, value),
  ]);
}

function fundCard(f, data) {
  const meta = kindMeta(f.fund.kind);
  const tm = f.thisMonth;
  const isGiving = f.fund.kind === 'giving';
  const spentLabel = isGiving ? 'given' : 'spent';

  const parts = f.childIds.map((id) => data.sim.funds.find((x) => x.fund.id === id)).filter(Boolean);
  const card = el('div', { class: 'card fund-card kind-' + (f.fund.kind || 'savings') + (f.parentId ? ' sub' : '') + (parts.length ? ' has-parts' : '') }, [
    el('div', { class: 'fund-top' }, [
      el('span', { class: 'fund-icon' }, meta.icon),
      el('div', { class: 'rec-main' }, [
        el('span', { class: 'rec-desc' }, f.fund.name),
        el('span', { class: 'rec-meta' }, [meta.label, ' · ', INTEREST_LABEL(f, data)].join('')),
      ]),
      el('button', { class: 'icon-btn', title: 'Edit fund', onClick: () => fundSheet(f.fund, refresh, data.funds, { balance: f.balance, hasParts: f.childIds.length > 0 }) }, '✎'),
    ]),
    el('div', { class: 'fund-balance ' + (f.accountTotal < 0 ? 'neg' : '') }, fmtUSD(parts.length ? f.accountTotal : f.balance)),
  ]);

  // The account split into its parts, plus what isn't in any part.
  if (parts.length) {
    card.append(el('div', { class: 'fund-parts' }, [
      ...parts.map((c) => el('div', { class: 'fund-part' }, [
        el('span', {}, c.fund.name), el('span', { class: c.balance < 0 ? 'neg' : '' }, fmtUSD(c.balance)),
      ])),
      el('div', { class: 'fund-part general' }, [
        el('span', { class: 'muted' }, 'Not in a part (general)'), el('span', { class: f.balance < 0 ? 'neg' : '' }, fmtUSD(f.balance)),
      ]),
    ]));
  }

  if (f.goal > 0) {
    card.append(
      progress(f.pctOfGoal),
      el('div', { class: 'budget-line small' }, [
        el('span', { class: 'muted' }, `${Math.round(f.pctOfGoal * 100)}% of ${fmtUSD(f.goal)} goal`),
        el('span', { class: 'muted' }, f.leftToGoal > 0 ? `${fmtUSD(f.leftToGoal)} to go` : 'Goal reached ✓'),
      ]),
    );
    const pace = goalPace(f, getSettings().fund_targets?.[f.fund.id], data.todayYM);
    if (pace && pace.status !== 'reached') card.append(paceLine(pace, getSettings().fund_targets[f.fund.id]));
  }

  const hist = f.history.slice(-12).map((h) => h.end);
  // Only draw the trend when the balance actually moved.
  if (hist.length > 1 && Math.max(...hist) - Math.min(...hist) > 0.005) card.append(sparkline(hist, { width: 260, height: 36 }));

  if (tm && (tm.alloc + tm.added > 0 || tm.spent > 0)) {
    card.append(el('div', { class: 'fund-month' }, [
      chip('+' + fmtUSD(tm.alloc + tm.added), 'from plan & deposits this month', 'pos'),
      chip((tm.spent ? '−' : '') + fmtUSD(tm.spent), `${spentLabel} this month`, tm.spent ? 'neg' : 'muted'),
    ]));
  }

  if (f.totals.interest > 0) {
    card.append(el('div', { class: 'muted small fund-interest' }, `${fmtUSD(f.totals.interest)} interest earned so far`));
  }
  card.append(el('div', { class: 'fund-actions' }, [
    f.interestMode === 'manual' ? el('button', { class: 'btn btn-sm', onClick: () => moneySheet(f.fund, 'interest', data) }, 'Record interest') : null,
    el('button', { class: 'btn btn-sm', onClick: () => moneySheet(f.fund, 'in', data) }, 'Add money'),
    el('button', { class: 'btn btn-sm', onClick: () => moneySheet(f.fund, 'out', data) }, isGiving ? 'Record a gift' : 'Spend from it'),
    data.funds.length > 1 ? el('button', { class: 'btn btn-sm', onClick: () => moveSheet(f.fund.id, data, parts[0]?.fund.id || f.parentId) }, 'Move money') : null,
  ]));
  // Offer splitting on real accounts (ones that earn interest) and on accounts
  // that already have parts. Any fund can still be made a part from its ✎ sheet.
  if (!f.parentId && (parts.length || f.interestMode === 'auto' || f.interestMode === 'manual')) {
    card.append(el('button', { class: 'link small add-part', onClick: () => fundSheet(null, refresh, data.funds, { parentId: f.fund.id }) },
      parts.length ? `＋ Add another part to ${f.fund.name}` : `＋ Split ${f.fund.name} into parts`));
  }
  return card;
}

// "Save $145/month to reach it by Jun 2027 · On track"
export function paceLine(p, targetYM) {
  const by = shortMonth(targetYM);
  const text = p.status === 'overdue'
    ? `The ${by} target has passed. ${fmtUSD(p.left)} still to go.`
    : `Save ${fmtUSD(p.perMonth)}/month to reach it by ${by}.`;
  const tag = { on_track: ['On track', 'pos'], behind: ['Behind', 'neg'], overdue: ['Set a new date', 'neg'], new: ['', ''] }[p.status] || ['', ''];
  const detail = p.status === 'behind' && p.pace > 0 && p.projectedYM ? ` At your recent pace you’d get there in ${shortMonth(p.projectedYM)}.` : '';
  return el('div', { class: 'goal-pace small' }, [
    el('span', {}, text + detail),
    tag[0] ? el('span', { class: 'goal-tag ' + tag[1] }, tag[0]) : null,
  ]);
}

function chip(value, label, tone) {
  return el('div', { class: 'mini-stat' }, [
    el('span', { class: 'mini-value ' + (tone || '') }, value),
    el('span', { class: 'mini-label' }, label),
  ]);
}

// Create / edit a fund.
export function fundSheet(fund, onDone = refresh, allFunds = [], opts = {}) {
  openSheet(fund ? `Edit ${fund.name}` : opts.parentId ? 'New part' : 'New fund', (close) => {
    const name = el('input', { type: 'text', value: fund?.name || '', placeholder: 'e.g. Emergency Fund' });
    const kind = el('select', {}, FUND_KINDS.map((k) => el('option', { value: k.value, selected: (fund?.kind || 'savings') === k.value ? 'selected' : null }, k.label)));
    const start = el('input', { type: 'number', step: '0.01', inputmode: 'decimal', value: fund?.starting_balance ?? '', placeholder: '0.00' });
    // Editing an existing fund: say what's really in it today. The difference is
    // saved as a correction (not income, spending or assigned money).
    const editingBalance = !!fund && typeof opts.balance === 'number';
    const today = el('input', { type: 'number', step: '0.01', inputmode: 'decimal', value: editingBalance ? opts.balance.toFixed(2) : '' });
    const goal = el('input', { type: 'number', step: '1', min: '0', inputmode: 'decimal', value: fund?.goal_usd || '', placeholder: 'optional' });
    const apy = el('input', { type: 'number', step: '0.01', min: '0', inputmode: 'decimal', value: fund?.apy || '', placeholder: 'e.g. 4.5' });
    // Target month lives in settings.fund_targets (no database column needed).
    const target = el('input', { type: 'month', value: (fund && getSettings().fund_targets?.[fund.id]) || '', min: todayISO().slice(0, 7), placeholder: 'YYYY-MM' });
    const defaultMode = fund ? interestMode(fund) : 'none';
    const mode = el('select', {}, INTEREST_MODES.map((m) => el('option', { value: m.value, selected: m.value === defaultMode ? 'selected' : null }, m.label)));
    const apyField = field('Interest rate (APY %)', apy);
    const modeField = field('Where is this money kept?', mode, 'Money you hold as cash earns nothing, so it isn’t given interest.');
    // Part of another fund? (settings.fund_parent, no database column needed.)
    const fp = getSettings().fund_parent || {};
    const hasParts = !!fund && Object.values(fp).includes(fund.id);
    const curParent = (fund && fp[fund.id]) || opts.parentId || '';
    const parentChoices = allFunds.filter((x) => (!fund || x.id !== fund.id) && !fp[x.id]);
    const part = el('select', {}, [
      el('option', { value: '' }, 'No, it’s its own account'),
      ...parentChoices.map((x) => el('option', { value: x.id, selected: curParent === x.id ? 'selected' : null }, `Yes, part of ${x.name}`)),
    ]);
    const partField = field('Is this part of another fund?', part, 'For money kept in the same account but set aside for something, like a House fund inside Savings. It earns interest as part of that account.');
    if (hasParts || !parentChoices.length) partField.style.display = 'none';
    // Where the interest goes (settings.interest_to, no database column needed).
    const curDest = (fund && getSettings().interest_to?.[fund.id]) || 'self';
    const others = allFunds.filter((x) => !fund || x.id !== fund.id);
    const dest = el('select', {}, [
      el('option', { value: 'self' }, 'Keep it in this fund'),
      ...others.map((x) => el('option', { value: x.id, selected: curDest === x.id ? 'selected' : null }, `Move it to ${x.name}`)),
      el('option', { value: 'income', selected: curDest === 'income' ? 'selected' : null }, 'Count it as income (my plan splits it)'),
      el('option', { value: 'everyday', selected: curDest === 'everyday' ? 'selected' : null }, 'Everyday money (to spend or assign)'),
    ]);
    const destHint = () => dest.value === 'income'
      ? 'Added to the month’s income when the month ends, then split by your money plan like a paycheck.'
      : 'Added at the end of each month.';
    const destField = field('Where should the interest go?', dest, destHint());
    dest.addEventListener('change', () => { const h = destField.querySelector('.hint, .field-hint, small'); if (h) h.textContent = destHint(); });
    const syncMode = () => {
      const isPart = !!part.value;
      modeField.style.display = isPart ? 'none' : '';
      apyField.style.display = destField.style.display = !isPart && mode.value === 'auto' ? '' : 'none';
    };
    mode.addEventListener('change', syncMode);
    part.addEventListener('change', syncMode);
    syncMode();
    const save = el('button', { class: 'btn btn-primary btn-block' }, fund ? 'Save' : 'Create fund');

    save.addEventListener('click', async () => {
      const row = {
        name: name.value.trim(), kind: kind.value,
        starting_balance: parseFloat(start.value) || 0,
        goal_usd: parseFloat(goal.value) || 0,
        apy: !part.value && mode.value === 'auto' ? parseFloat(apy.value) || 0 : 0,
        interest_mode: part.value ? 'none' : mode.value, // a part earns as part of its account
      };
      if (row.interest_mode === 'auto' && !(row.apy > 0)) return toast('Enter the interest rate, or pick another option', 'error');
      if (!row.name) return toast('Give the fund a name', 'error');
      const by = target.value.trim();
      if (by && !/^\d{4}-\d{2}$/.test(by)) return toast('Enter the target month like 2027-06', 'error');
      save.disabled = true;
      try {
        let saved;
        if (fund) { await db.update('funds', fund.id, row); saved = fund; } else saved = await db.create('funds', row);
        if (editingBalance && today.value.trim() !== '') {
          const want = Math.round(parseFloat(today.value) * 100) / 100;
          if (Number.isFinite(want)) await setBalance(saved, opts.balance, want);
        }
        const targets = { ...(getSettings().fund_targets || {}) };
        if (by && row.goal_usd > 0) targets[saved.id] = by; else delete targets[saved.id];
        const interestTo = { ...(getSettings().interest_to || {}) };
        if (dest.value !== 'self' && row.interest_mode === 'auto') interestTo[saved.id] = dest.value; else delete interestTo[saved.id];
        const parents = { ...(getSettings().fund_parent || {}) };
        if (part.value && part.value !== saved.id) parents[saved.id] = part.value; else delete parents[saved.id];
        await saveSettings({ fund_targets: targets, interest_to: interestTo, fund_parent: parents });
        toast(fund ? 'Fund saved' : 'Fund created', 'success');
        close(); onDone();
      } catch (err) { toast('Could not save: ' + err.message, 'error'); save.disabled = false; }
    });

    const body = el('div', { class: 'sheet-body' }, [
      field('Name', name),
      field('Type', kind),
      partField,
      modeField,
      apyField,
      destField,
      el('div', { class: 'row-2' }, [
        editingBalance
          ? field(opts.hasParts ? `General part today (${CONFIG.BASE_CURRENCY})` : `Balance today (${CONFIG.BASE_CURRENCY})`, today,
            opts.hasParts ? 'What isn’t in any of its parts. Change it to match your bank.' : 'Change it to match your bank. It’s saved as a correction, not income or spending.')
          : field(`Amount in it today (${CONFIG.BASE_CURRENCY})`, start, 'Money you already have. It isn’t counted as income or as assigned money.'),
        field(`Goal (${CONFIG.BASE_CURRENCY})`, goal),
      ]),
      field('Reach the goal by (optional)', target, 'Pick a month and the app works out how much to save each month.'),
      save,
    ]);
    if (fund) {
      body.append(el('button', { class: 'btn btn-ghost btn-block danger', onClick: async () => {
        if (!(await ask({ message: `Delete "${fund.name}"? Its plan rules stop; past transactions are kept.`, confirmLabel: 'Delete', danger: true }))) return;
        await db.remove('funds', fund.id);
        // Its parts become funds of their own; it stops being a part.
        const parents = Object.fromEntries(Object.entries(getSettings().fund_parent || {}).filter(([c, p]) => c !== fund.id && p !== fund.id));
        await saveSettings({ fund_parent: parents }).catch(() => {});
        toast('Fund deleted', 'info'); close(); onDone();
      } }, 'Delete fund'));
    }
    return body;
  });
}

// Correct a fund to the balance it really has today. Saved as an 'adjust'
// transaction for the difference: not income, spending or assigned money.
export async function setBalance(fund, current, want, date = todayISO()) {
  const diff = Math.round((want - current) * 100) / 100;
  if (Math.abs(diff) < 0.005) return false;
  const amt = Math.abs(diff);
  await db.createTransaction({
    type: diff > 0 ? 'transfer' : 'expense', subtype: 'adjust', date, amount: amt,
    currency: CONFIG.BASE_CURRENCY, amount_usd: amt, exchange_rate: 1, category_id: null, fund_id: fund.id,
    description: `Balance set to ${fmtUSD(want)}`,
  });
  return true;
}

// Set every fund's real balance in one go (also used after "Start fresh").
export function balancesSheet(data, { intro, onDone = refresh } = {}) {
  const funds = data.sim.funds;
  openSheet('Set balances', (close) => {
    const restart = el('input', { type: 'checkbox' });
    // Everyday money (checking, cash): what isn't in any fund. Typing it makes
    // this month's "Left to assign" match it (saved as settings.opening_cash).
    const ym = todayISO().slice(0, 7);
    const plan = data.sim.planFor(ym);
    const cash = el('input', { type: 'number', step: '0.01', inputmode: 'decimal', value: plan.openingIn ? plan.leftToAssign.toFixed(2) : '', placeholder: 'e.g. 1250.00' });
    const cashField = field('Everyday money today (checking and cash, not in any fund)', cash,
      'Money you already have that isn’t in a fund. It becomes this month’s “Left to assign”. It isn’t counted as income.');
    const rows = funds.map((f) => {
      const input = el('input', { type: 'number', step: '0.01', inputmode: 'decimal', value: f.balance.toFixed(2) });
      const label = f.childIds.length ? `${f.fund.name} (general part)` : f.parentId ? `${f.fund.name} (in ${nameOf(data, f.parentId)})` : f.fund.name;
      return { f, input, node: field(label, input) };
    });
    const save = el('button', { class: 'btn btn-primary btn-block' }, 'Save balances');
    save.addEventListener('click', async () => {
      save.disabled = true;
      try {
        let current = new Map(funds.map((f) => [f.fund.id, f.balance]));
        if (restart.checked) {
          // Restart the plan first, then compare with the balances that gives.
          await saveSettings({ plan: { ...getSettings().plan, start_month: todayISO().slice(0, 7) } });
          const fresh = await loadAll();
          current = new Map(fresh.sim.funds.map((f) => [f.fund.id, f.balance]));
        }
        let n = 0;
        if (cash.value.trim() !== '') {
          const want = Math.round(parseFloat(cash.value) * 100) / 100;
          if (Number.isFinite(want)) {
            // Work out the opening amount that makes left to assign equal `want`.
            const now = (await loadAll()).sim.planFor(ym);
            const amount = Math.round((want - (now.leftToAssign - (now.openingIn || 0))) * 100) / 100;
            await saveSettings({ opening_cash: { ym, amount } });
            n++;
          }
        }
        for (const r of rows) {
          const want = Math.round(parseFloat(r.input.value) * 100) / 100;
          if (Number.isFinite(want) && await setBalance(r.f.fund, current.get(r.f.fund.id) || 0, want)) n++;
        }
        toast(n ? 'Balances updated' : 'Nothing changed', 'success');
        close(); onDone();
      } catch (err) { toast('Could not save: ' + err.message, 'error'); save.disabled = false; }
    });
    return el('div', { class: 'sheet-body' }, [
      el('p', { class: 'muted small' }, intro || 'Type what you really have today, for example from your bank app: your everyday money and each fund. The app counts from these numbers from now on. Changes are saved as corrections, not income or spending.'),
      cashField,
      el('p', { class: 'muted small balances-funds' }, 'Your funds'),
      ...rows.map((r) => r.node),
      el('label', { class: 'check-row' }, [restart, el('span', {}, 'Also restart my money plan from this month (earlier months stop being split into funds)')]),
      save,
    ]);
  });
}

// Move money between two funds (e.g. from Savings into its House part). Saved as
// a pair of 'move' transactions: it isn't spending, income or newly assigned money.
function moveSheet(fromId, data, toId) {
  const funds = data.funds;
  const bal = new Map(data.sim.funds.map((x) => [x.fund.id, x.balance]));
  const label = (f) => {
    const p = getSettings().fund_parent?.[f.id];
    return `${f.name}${p ? ` (in ${nameOf(data, p)})` : ''} · ${fmtUSD(bal.get(f.id) || 0)}`;
  };
  const opts = (sel) => funds.map((f) => el('option', { value: f.id, selected: f.id === sel ? 'selected' : null }, label(f)));
  const firstOther = funds.find((f) => f.id !== fromId)?.id;
  openSheet('Move money', (close) => {
    const from = el('select', {}, opts(fromId));
    const to = el('select', {}, opts(toId && toId !== fromId ? toId : firstOther));
    const amount = el('input', { type: 'number', step: '0.01', min: '0', inputmode: 'decimal', placeholder: '0.00' });
    const date = el('input', { type: 'date', value: todayISO(), max: todayISO() });
    const note = el('input', { type: 'text', placeholder: 'optional' });
    const save = el('button', { class: 'btn btn-primary btn-block' }, 'Move');
    save.addEventListener('click', async () => {
      const amt = Math.round(parseFloat(amount.value) * 100) / 100;
      if (!(amt > 0)) return toast('Enter an amount', 'error');
      if (from.value === to.value) return toast('Pick two different funds', 'error');
      if (!isValidISODate(date.value)) return toast('Pick a date', 'error');
      const fromF = funds.find((f) => f.id === from.value), toF = funds.find((f) => f.id === to.value);
      if (amt > (bal.get(fromF.id) || 0) + 0.005 && !(await ask({ message: `${fromF.name} only has ${fmtUSD(bal.get(fromF.id) || 0)}. Move ${fmtUSD(amt)} anyway?`, confirmLabel: 'Yes, continue' }))) return;
      save.disabled = true;
      const base = { date: date.value, amount: amt, currency: CONFIG.BASE_CURRENCY, amount_usd: amt, exchange_rate: 1, category_id: null, subtype: 'move' };
      try {
        await db.createTransaction({ ...base, type: 'expense', fund_id: fromF.id, description: note.value.trim() || `Moved to ${toF.name}` });
        await db.createTransaction({ ...base, type: 'transfer', fund_id: toF.id, description: note.value.trim() || `Moved from ${fromF.name}` });
        toast(`Moved ${fmtUSD(amt)} to ${toF.name}`, 'success'); close(); refresh();
      } catch (err) { toast('Could not move: ' + err.message, 'error'); save.disabled = false; }
    });
    return el('div', { class: 'sheet-body' }, [
      field('From', from), field('To', to),
      el('div', { class: 'row-2' }, [field(`Amount (${CONFIG.BASE_CURRENCY})`, amount), field('Date', date)]),
      field('Note', note),
      el('p', { class: 'muted small' }, 'Moving money between funds doesn’t count as spending or income. Your total stays the same.'),
      save,
    ]);
  });
}

// Move money into a fund (transfer) or spend from it (expense paid from fund).
function moneySheet(fund, dir, data) {
  const isGiving = fund.kind === 'giving';
  const title = dir === 'interest' ? `Interest earned — ${fund.name}` : dir === 'in' ? `Add money to ${fund.name}` : isGiving ? `Record a gift from ${fund.name}` : `Spend from ${fund.name}`;
  openSheet(title, (close) => {
    const amount = el('input', { type: 'number', step: '0.01', min: '0', inputmode: 'decimal', placeholder: '0.00' });
    const currency = el('select', {}, CONFIG.CURRENCIES.map((c) => el('option', { value: c }, c)));
    const date = el('input', { type: 'date', value: todayISO(), max: todayISO() });
    const desc = el('input', { type: 'text', placeholder: dir === 'in' ? 'e.g. Extra savings' : isGiving ? 'e.g. Church, Red Cross' : 'What was it for?' });
    const expenseCats = data.categories.filter((c) => data.catById.get(c.id)?.kind !== 'income');
    const cat = el('select', {}, expenseCats.map((c) => el('option', {
      value: c.id, selected: isGiving && c.name === 'Giving' ? 'selected' : null,
    }, c.name)));
    const save = el('button', { class: 'btn btn-primary btn-block' }, dir === 'in' ? 'Add money' : dir === 'interest' ? 'Record interest' : 'Save');

    save.addEventListener('click', async () => {
      const amt = parseFloat(amount.value);
      if (!(amt > 0)) return toast('Enter an amount', 'error');
      if (!isValidISODate(date.value)) return toast('Pick a date', 'error');
      save.disabled = true;
      try {
        const { amount_usd, exchange_rate } = await convertToUSD(amt, currency.value, date.value);
        let category_id = dir === 'out' ? cat.value : null;
        if (dir === 'out' && isGiving && !category_id) category_id = (await ensureCategory('Giving', 'soft')).id;
        if (dir === 'interest') category_id = (await ensureCategory('Interest', 'income')).id;
        await db.createTransaction({
          type: dir === 'in' ? 'transfer' : dir === 'interest' ? 'income' : 'expense',
          ...(dir === 'interest' ? { subtype: 'interest' } : {}),
          date: date.value, amount: amt, currency: currency.value, amount_usd, exchange_rate,
          category_id, fund_id: fund.id,
          description: desc.value.trim() || (dir === 'in' ? `Added to ${fund.name}` : dir === 'interest' ? `Interest — ${fund.name}` : ''),
        });
        toast('Saved', 'success'); close(); refresh();
      } catch (err) { toast('Could not save: ' + err.message, 'error'); save.disabled = false; }
    });

    return el('div', { class: 'sheet-body' }, [
      el('div', { class: 'row-2' }, [field('Amount', amount), field('Currency', currency)]),
      dir === 'out' ? field('Category', cat) : null,
      field('Date', date),
      field('Note', desc),
      el('p', { class: 'muted small' }, dir === 'interest'
        ? 'Interest your bank paid on this fund. It’s added to the balance and counted as taxable interest.'
        : dir === 'in'
        ? 'Moves money you already have into this fund — it isn’t counted as income.'
        : 'Paid from money already set aside, so it won’t count against this month’s plan.'),
      save,
    ]);
  });
}
