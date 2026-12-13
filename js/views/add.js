// =============================================================================
// add.js — Add Transaction form. Converts the entered amount to USD using the
// rate for the transaction's OWN date, then stores original + USD + exact rate.
// =============================================================================

import { db } from '../db.js';
import { getSettings, saveSettings, kindOf } from '../store.js';
import { CONFIG } from '../config.js';
import { convertToUSD } from '../rates.js';
import { el, toast, todayISO, isValidISODate, ask } from '../util.js';
import { guessCategory } from './import.js';
import { merchantKey, parseAmount } from '../importer.js';
import { detectRepeats } from '../insights.js';
import { applyRecurring } from '../recurring.js';

export async function renderAdd(params = {}) {
  const safe = (t) => db.list(t).catch(() => []);
  const [categories, history, funds, debts, streams] = await Promise.all([
    db.listCategories(),
    db.listTransactions({ limit: 500 }), // for autocomplete + smart suggestions
    safe('funds'), safe('debts'), safe('income_streams'),
  ]);
  const mods = getSettings().modules;

  const root = el('div', { class: 'view view-add' });
  root.append(el('div', { class: 'view-head' }, [el('h1', {}, 'Add transaction')]));

  const typeIncome = el('input', { type: 'radio', name: 'type', value: 'income', id: 'type-income' });
  const typeExpense = el('input', { type: 'radio', name: 'type', value: 'expense', id: 'type-expense', checked: 'checked' });

  // Default the currency to whatever was used last (one less tap per entry).
  const lastCurrency = localStorage.getItem('pb_last_currency') || CONFIG.BASE_CURRENCY;
  const amountInput = el('input', { type: 'number', step: '0.01', min: '0', id: 'f-amount', placeholder: '0.00', required: 'required', inputmode: 'decimal' });
  const currencySel = el('select', { id: 'f-currency' },
    CONFIG.CURRENCIES.map((c) => el('option', { value: c, selected: c === lastCurrency ? 'selected' : null }, c)));
  const categorySel = el('select', { id: 'f-category', required: 'required' },
    categories.length
      ? categories.map((c) => el('option', { value: c.id }, c.name))
      : [el('option', { value: '' }, 'No categories — add some first')]);
  const dateInput = el('input', { type: 'date', id: 'f-date', value: todayISO(), max: todayISO(), required: 'required' });
  const descInput = el('input', { type: 'text', id: 'f-desc', placeholder: 'e.g. Weekly groceries', list: 'desc-suggestions', autocomplete: 'off' });

  // Smart entry (Cashew-style "title recognition" — a lookup, not ML):
  // autocomplete past descriptions, and when one matches, prefill the
  // category/currency you used for it last time.
  const pastByDesc = new Map(); // lowercased description → most recent tx
  for (const t of history) {
    const k = (t.description || '').trim().toLowerCase();
    if (k && !pastByDesc.has(k)) pastByDesc.set(k, t); // history is newest-first
  }
  const datalist = el('datalist', { id: 'desc-suggestions' },
    [...pastByDesc.values()].slice(0, 50).map((t) => el('option', { value: t.description })));
  // Start on "Other" rather than whichever category sorts first.
  const otherCat = categories.find((c) => c.name.toLowerCase() === 'other');
  if (otherCat) categorySel.value = otherCat.id;
  // Once the user picks a category themselves, stop guessing over it.
  let catTouched = false;
  categorySel.addEventListener('change', () => { catTouched = true; });
  const byNameAdd = new Map(categories.map((c) => [c.name.toLowerCase(), c]));
  function guessFromText(text) {
    const learned = getSettings().import_rules?.[merchantKey(text)];
    if (learned && categories.some((c) => c.id === learned)) return learned;
    return (guessCategory(text) || '').split('|').map((n) => byNameAdd.get(n.toLowerCase())).find(Boolean)?.id || null;
  }
  descInput.addEventListener('input', () => {
    const match = pastByDesc.get(descInput.value.trim().toLowerCase());
    if (!match) {
      // New description: guess from learned shop rules and keywords (Rent → Housing & Bills).
      if (catTouched) return;
      const id = guessFromText(descInput.value);
      if (id) {
        categorySel.value = id;
        const gc = categories.find((c) => c.id === id); if (gc && kindOf(gc) === 'income') typeIncome.checked = true; else typeExpense.checked = true;
        syncOpts();
      } else if (otherCat && categorySel.value !== otherCat.id) {
        categorySel.value = otherCat.id; // nothing recognised: back to the neutral default
      }
      return;
    }
    if (match.category_id && [...categorySel.options].some((o) => o.value === match.category_id)) {
      categorySel.value = match.category_id;
    }
    if (CONFIG.CURRENCIES.includes(match.currency)) currencySel.value = match.currency;
    if (match.type === 'income') typeIncome.checked = true;
    else typeExpense.checked = true;
    if (!amountInput.value) amountInput.placeholder = String(match.amount);
  });

  const submitBtn = el('button', { class: 'btn btn-primary btn-block', type: 'submit' }, 'Save transaction');

  // Optional links: pay from a fund, toward a debt, or from an income stream.
  const opt = (rows, label) => [el('option', { value: '' }, label), ...rows.map((r) => el('option', { value: r.id }, r.name))];
  const fundSel = el('select', { id: 'f-fund' }, opt(funds, 'No — regular spending'));
  const debtSel = el('select', { id: 'f-debt' }, opt(debts, 'Not a debt payment'));
  const streamSel = el('select', { id: 'f-stream' }, opt(streams, 'Not passive income'));
  debtSel.addEventListener('change', () => {
    const c = categories.find((x) => x.name === 'Debt Payment');
    if (debtSel.value && c) categorySel.value = c.id;
  });
  streamSel.addEventListener('change', () => {
    const c = categories.find((x) => x.name === 'Passive Income');
    if (streamSel.value && c) categorySel.value = c.id;
  });
  function moreOptions() {
    const parts = [];
    if (mods.plan && funds.length) parts.push(el('div', { class: 'field opt-expense' }, [el('label', { for: 'f-fund' }, 'Paid from a fund?'), fundSel]));
    if (mods.debts && debts.length) parts.push(el('div', { class: 'field opt-expense' }, [el('label', { for: 'f-debt' }, 'Toward a debt?'), debtSel]));
    if (mods.income && streams.length) parts.push(el('div', { class: 'field opt-income' }, [el('label', { for: 'f-stream' }, 'From an income stream?'), streamSel]));
    if (!parts.length) return null;
    return el('details', { class: 'more-opts' }, [el('summary', {}, 'More options'), ...parts]);
  }
  function linkFields(type) {
    const out = {};
    if (type === 'expense') {
      if (fundSel.value) out.fund_id = fundSel.value;
      if (debtSel.value) out.debt_id = debtSel.value;
    } else if (streamSel.value) out.stream_id = streamSel.value;
    return out;
  }
  // Show only the options that fit the selected type.
  const syncOpts = () => {
    const inc = typeIncome.checked;
    root.querySelectorAll('.opt-expense').forEach((n) => { n.style.display = inc ? 'none' : ''; });
    root.querySelectorAll('.opt-income').forEach((n) => { n.style.display = inc ? '' : 'none'; });
  };
  typeIncome.addEventListener('change', syncOpts);
  typeExpense.addEventListener('change', syncOpts);
  requestAnimationFrame(syncOpts);

  const form = el('form', { class: 'card form-card' }, [
    el('div', { class: 'field' }, [
      el('label', {}, 'Type'),
      el('div', { class: 'segmented' }, [
        el('label', { class: 'seg' }, [typeExpense, el('span', {}, 'Expense')]),
        el('label', { class: 'seg' }, [typeIncome, el('span', {}, 'Income')]),
      ]),
    ]),
    el('div', { class: 'row-2' }, [
      el('div', { class: 'field' }, [el('label', { for: 'f-amount' }, 'Amount'), amountInput]),
      el('div', { class: 'field' }, [el('label', { for: 'f-currency' }, 'Currency'), currencySel]),
    ]),
    el('div', { class: 'field' }, [el('label', { for: 'f-category' }, 'Category'), categorySel]),
    el('div', { class: 'field' }, [el('label', { for: 'f-date' }, 'Date'), dateInput]),
    el('div', { class: 'field' }, [el('label', { for: 'f-desc' }, 'Description'), descInput, datalist]),
    moreOptions(),
    submitBtn,
  ]);

  // --- Quick-add links -------------------------------------------------------
  // #/add?amount=4.50&merchant=Starbucks&currency=USD&type=expense&date=…&auto=1
  // A phone automation (iOS Shortcuts "Transaction" trigger, Tasker…) opens
  // this when a card is tapped, so the purchase arrives already filled in.
  // auto=1 saves straight away when everything is valid.
  const fromLink = params.amount || params.merchant;
  if (fromLink) {
    const amt = Math.abs(parseAmount(String(params.amount || '')));
    if (amt > 0) amountInput.value = String(Math.round(amt * 100) / 100);
    const SYMBOLS = { '€': 'EUR', '£': 'GBP', '₡': 'CRC', '¥': 'JPY', '₹': 'INR', '₩': 'KRW', '₱': 'PHP', '₦': 'NGN', 'R$': 'BRL', 'C$': 'CAD', 'A$': 'AUD', 'MX$': 'MXN', 'US$': 'USD' };
    const sym = Object.keys(SYMBOLS).sort((a, b) => b.length - a.length).find((k) => String(params.amount || '').includes(k));
    const code = String(params.amount || '').toUpperCase().match(/\b[A-Z]{3}\b/)?.[0];
    // A bare "$" means your home currency when that's a dollar/peso, else USD.
    // No symbol at all: your home currency (a card purchase is usually local).
    const DOLLARISH = ['USD', 'CAD', 'AUD', 'NZD', 'MXN', 'COP', 'CLP', 'ARS', 'SGD', 'HKD'];
    const bareDollar = !sym && /\$/.test(String(params.amount || ''))
      ? (DOLLARISH.includes(CONFIG.BASE_CURRENCY) ? CONFIG.BASE_CURRENCY : 'USD') : null;
    const cur = String(params.currency || code || (sym && SYMBOLS[sym]) || bareDollar || CONFIG.BASE_CURRENCY).toUpperCase().trim();
    // A currency that isn't in the user's list is added for this entry rather
    // than silently saving ₡5,000 as $5,000.
    if (/^[A-Z]{3}$/.test(cur) && !CONFIG.CURRENCIES.includes(cur)) currencySel.append(el('option', { value: cur }, cur));
    if (/^[A-Z]{3}$/.test(cur)) currencySel.value = cur;
    if (params.type === 'income') typeIncome.checked = true;
    if (isValidISODate(params.date || '') && params.date <= todayISO()) dateInput.value = params.date;
    const merchant = String(params.merchant || params.description || '').trim().slice(0, 120);
    if (merchant) {
      descInput.value = merchant;
      const byName = new Map(categories.map((c) => [c.name.toLowerCase(), c]));
      const learned = getSettings().import_rules?.[merchantKey(merchant)];
      const past = pastByDesc.get(merchant.toLowerCase());
      const guessed = (guessCategory(merchant) || '').split('|').map((n) => byName.get(n.toLowerCase())).find(Boolean);
      const pick = [learned, past?.category_id, guessed?.id].find((id) => id && categories.some((c) => c.id === id));
      if (pick) categorySel.value = pick;
      else if (byName.get('other') && !typeIncome.checked) categorySel.value = byName.get('other').id;
    }
    if (params.auto !== '1') {
      root.querySelector('.view-head')?.after(
        el('p', { class: 'muted hint quick-hint' }, 'Filled in from your phone. Check it and tap Save.'));
    }
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const amount = parseFloat(amountInput.value);
    const currency = currencySel.value;
    const category_id = categorySel.value;
    const date = dateInput.value;
    const type = typeIncome.checked ? 'income' : 'expense';

    if (!(amount > 0)) return toast('Enter an amount greater than 0', 'error');
    if (!category_id) return toast('Pick a category', 'error');
    if (!isValidISODate(date)) return toast('Enter a valid date', 'error');

    submitBtn.disabled = true;
    submitBtn.textContent = 'Fetching rate…';
    try {
      // Convert using the rate for THIS transaction's date. Throws on failure,
      // which blocks the save rather than storing a bad conversion.
      const { amount_usd, exchange_rate } = await convertToUSD(amount, currency, date);
      const saved = await db.createTransaction({
        type, date, amount, currency, amount_usd, exchange_rate,
        category_id, description: descInput.value.trim(),
        ...linkFields(type),
      });
      // Saved from a quick-add link without a tap: show what happened, with Undo
      // (also guards against someone else's link adding an entry).
      if (fromLink && params.auto === '1' && saved?.id) showUndo(saved, categorySel.selectedOptions[0]?.textContent);
      if (fromLink && !getSettings().autolog_seen) saveSettings({ autolog_seen: true }).catch(() => {});
      localStorage.setItem('pb_last_currency', currency);
      // Learn the shop → category pairing (shared with bank import), so the
      // next purchase there is categorised the same way.
      const mk = merchantKey(descInput.value);
      if (mk && type === 'expense' && getSettings().import_rules?.[mk] !== category_id) {
        saveSettings({ import_rules: { ...(getSettings().import_rules || {}), [mk]: category_id } }).catch(() => {});
      }
      // Stay on the page for rapid entry: clear amount/description, keep
      // category/currency/date, refocus amount.
      if (!(fromLink && params.auto === '1')) toast('Saved — add another or head to the dashboard', 'success');
      amountInput.value = '';
      descInput.value = '';
      fundSel.value = ''; debtSel.value = ''; streamSel.value = '';
      submitBtn.disabled = false;
      submitBtn.textContent = 'Save transaction';
      amountInput.focus();
    } catch (err) {
      console.error(err);
      toast('Could not save: ' + (err.message || 'rate unavailable'), 'error');
      submitBtn.disabled = false;
      submitBtn.textContent = 'Save transaction';
    }
  });

  root.append(form);

  function showUndo(t, catName) {
    const bar = el('div', { class: 'card undo-bar', role: 'status' }, [
      el('div', {}, [
        el('div', { class: 'undo-title' }, `Logged ${t.description || 'purchase'}`),
        el('div', { class: 'muted small' }, `${Number(t.amount).toLocaleString()} ${t.currency} · ${catName || ''}`),
      ]),
      el('div', { class: 'undo-actions' }, [
        el('a', { class: 'btn btn-sm', href: '#/transactions' }, 'Change'),
        el('button', { class: 'btn btn-sm btn-ghost', onClick: async () => {
          await db.deleteTransaction(t.id);
          bar.replaceChildren(el('div', { class: 'muted small' }, 'Removed. Nothing was saved.'));
        } }, 'Undo'),
      ]),
    ]);
    root.querySelector('.undo-bar')?.remove();
    form.before(bar);
  }

  if (fromLink && params.auto === '1' && Number(amountInput.value) > 0 && categorySel.value) {
    // Wait until the form is on the page (a detached form can't submit).
    const trySubmit = (n = 0) => form.isConnected ? form.requestSubmit() : n < 50 && setTimeout(() => trySubmit(n + 1), 50);
    setTimeout(trySubmit, 0);
  }

  // Monthly expenses live on the Expenses page (#/expenses); point people there.
  root.append(el('a', { class: 'card bills-link', href: '#/expenses' }, [
    el('div', { class: 'rec-main' }, [
      el('span', { class: 'rec-desc' }, 'Pay the same expense every month?'),
      el('span', { class: 'rec-meta' }, 'Rent, insurance, phone, subscriptions: add them once under Expenses → Monthly and they’re taken out automatically.'),
    ]),
    el('span', { class: 'bills-link-go' }, 'Monthly expenses →'),
  ]));

  return root;
}

export async function recurringCard(categories, history = []) {
  const card = el('div', { class: 'card' });

  async function reload() {
    let rules = [];
    try {
      rules = await db.listRecurring();
    } catch { /* table missing on old setups */ }

    card.replaceChildren(
      el('div', { class: 'card-head' }, [el('h2', {}, 'Monthly expenses and income')]),
      el('p', { class: 'muted hint' },
        'Each one is logged for you on its day every month, so the money comes out of your budget without you doing anything.'),
    );

    const catById = new Map(categories.map((c) => [c.id, c]));

    if (!rules.length) {
      card.append(el('p', { class: 'muted' }, 'Nothing yet. Add your first one below.'));
    }
    for (const r of rules) {
      card.append(el('div', { class: 'rec-row' }, [
        el('div', { class: 'rec-main' }, [
          el('span', { class: 'rec-desc' }, r.description || catById.get(r.category_id)?.name || 'Recurring'),
          el('span', { class: 'rec-meta' },
            `Day ${r.day_of_month} · ${catById.get(r.category_id)?.name ?? '—'}${r.debt_id ? ' · loan payment' : r.type === 'income' ? ' · income' : ''}`),
        ]),
        el('span', { class: 'rec-amt ' + (r.type === 'income' ? 'pos' : 'neg') },
          `${Number(r.amount).toLocaleString()} ${r.currency}`),
        el('button', { class: 'icon-btn', title: 'Stop this monthly expense', onClick: async () => {
          if (!(await ask({ message: 'Stop this monthly expense? Months already logged are kept.', confirmLabel: 'Stop' }))) return;
          await db.deleteRecurring(r.id);
          toast('Stopped', 'info');
          reload();
        } }, '🗑'),
      ]));
    }

    // Suggestions: things that already repeat every month in the history.
    const todayYM = todayISO().slice(0, 7);
    const repeats = detectRepeats(history, { rules, todayYM, dismissed: getSettings().repeat_dismissed || [] });
    if (repeats.length) {
      card.append(el('div', { class: 'repeat-box' }, [
        el('div', { class: 'repeat-title' }, 'Looks like these repeat every month'),
        ...repeats.slice(0, 5).map((r) => el('div', { class: 'rec-row repeat-row' }, [
          el('div', { class: 'rec-main' }, [
            el('span', { class: 'rec-desc' }, r.description),
            el('span', { class: 'rec-meta' }, `About day ${r.day} · ${catById.get(r.category_id)?.name ?? '—'} · ${Number(r.amount).toLocaleString()} ${r.currency}`),
          ]),
          el('div', { class: 'repeat-actions' }, [
            el('button', { class: 'btn btn-sm btn-primary', onClick: async (e) => {
              e.currentTarget.disabled = true;
              try {
                // last_applied = the latest month already logged, so it isn't added twice.
                await db.createRecurring({
                  type: r.type, amount: r.amount, currency: r.currency, category_id: r.category_id,
                  day_of_month: r.day, description: r.description, last_applied: r.lastYM, active: true,
                });
                toast(`${r.description} will be logged automatically each month`, 'success');
                reload();
              } catch (err) { toast('Could not add: ' + (err.message || 'error'), 'error'); }
            } }, 'Make recurring'),
            el('button', { class: 'btn btn-sm btn-ghost', title: 'Not a repeat', onClick: async () => {
              await saveSettings({ repeat_dismissed: [...(getSettings().repeat_dismissed || []), r.key] });
              reload();
            } }, 'Not a repeat'),
          ]),
        ])),
      ]));
    }

    // Add-rule form
    const rType = el('select', {}, [
      el('option', { value: 'expense' }, 'Expense'),
      el('option', { value: 'income' }, 'Income'),
    ]);
    const rAmount = el('input', { type: 'number', step: '0.01', min: '0', placeholder: 'Amount', inputmode: 'decimal' });
    const rCurrency = el('select', {}, CONFIG.CURRENCIES.map((c) => el('option', { value: c }, c)));
    // Default to a fixed-bills category (not a loan or income one).
    const defCat = categories.find((c) => kindOf(c) === 'hard') || categories.find((c) => !['income', 'debt'].includes(kindOf(c)));
    const rCat = el('select', {}, categories.map((c) => el('option', { value: c.id, selected: c.id === defCat?.id ? 'selected' : null }, c.name)));
    const rDay = el('input', { type: 'number', min: '1', max: '31', value: '1', title: 'Day of month', inputmode: 'numeric' });
    const rDesc = el('input', { type: 'text', placeholder: 'e.g. Rent, Car insurance, Netflix' });
    const addBtn = el('button', { class: 'btn btn-primary btn-block' }, 'Save');
    // Pick a sensible category from the name as you type (Rent → Housing & Bills).
    rDesc.addEventListener('input', () => {
      const g = (guessCategory(rDesc.value) || '').split('|')
        .map((n) => categories.find((c) => c.name.toLowerCase() === n.toLowerCase() && kindOf(c) !== 'income')).find(Boolean);
      if (g && rType.value === 'expense') rCat.value = g.id;
    });

    addBtn.addEventListener('click', async () => {
      const amount = parseFloat(rAmount.value);
      const day = parseInt(rDay.value, 10);
      if (!(amount > 0)) return toast('Enter an amount greater than 0', 'error');
      if (!(day >= 1 && day <= 31)) return toast('Day must be 1–31', 'error');
      addBtn.disabled = true;
      try {
        // Already logged this month by hand (same name, or same amount and category)?
        // Then start next month so it isn't counted twice.
        const ym = todayISO().slice(0, 7);
        const desc = rDesc.value.trim().toLowerCase();
        const already = history.some((t) => (t.date || '').startsWith(ym) && t.type === rType.value
          && ((desc && (t.description || '').trim().toLowerCase() === desc)
            || (Math.abs(Number(t.amount) - amount) < 0.005 && t.currency === rCurrency.value && t.category_id === rCat.value)));
        await db.createRecurring({
          type: rType.value, amount, currency: rCurrency.value,
          category_id: rCat.value, day_of_month: day,
          description: rDesc.value.trim(), last_applied: already ? ym : null, active: true,
        });
        const n = await applyRecurring();
        toast(already ? 'Added. You’ve already logged this month’s, so it starts next month'
          : n ? 'Added, and this month’s is already logged' : 'Added. It will be logged on its day each month', 'success');
        rAmount.value = ''; rDesc.value = '';
        reload();
      } catch (err) {
        toast('Could not add rule: ' + (err.message || 'unknown error'), 'error');
        addBtn.disabled = false;
      }
    });

    // One button opens the form, so the page stays tidy until you need it.
    const form = el('div', { class: 'rec-form', hidden: 'hidden' }, [
      el('div', { class: 'rec-form-grid' }, [
        el('div', { class: 'field' }, [el('label', {}, 'Type'), rType]),
        el('div', { class: 'field' }, [el('label', {}, 'Amount'), rAmount]),
        el('div', { class: 'field' }, [el('label', {}, 'Currency'), rCurrency]),
        el('div', { class: 'field' }, [el('label', {}, 'Day of month'), rDay]),
        el('div', { class: 'field' }, [el('label', {}, 'Category'), rCat]),
        el('div', { class: 'field' }, [el('label', {}, 'Description'), rDesc]),
      ]),
      addBtn,
    ]);
    const opener = el('button', { class: 'btn btn-primary btn-block rec-open', type: 'button', 'aria-expanded': 'false' }, '＋ Add monthly expense');
    opener.addEventListener('click', () => {
      const open = form.hidden;
      form.hidden = !open;
      opener.textContent = open ? 'Cancel' : '＋ Add monthly expense';
      opener.classList.toggle('btn-primary', !open);
      opener.setAttribute('aria-expanded', String(open));
      if (open) { form.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); rDesc.focus({ preventScroll: true }); }
    });
    card.append(opener, form);
  }

  await reload();
  return card;
}
