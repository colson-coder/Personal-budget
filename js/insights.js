// =============================================================================
// insights.js — The free money coach. Plain rules over the user's own numbers
// (no AI, nothing leaves the device). Pure and unit-tested
// (tests/insights.test.mjs).
//
// The advice follows principles that the classic personal-finance books agree on:
//
//  • The Richest Man in Babylon (Clason): the seven cures:
//      1 keep at least a tenth of all you earn   2 control your spending
//      3 make your money multiply                4 guard it from loss
//      5 own your home   6 insure a future income   7 increase your ability to earn
//    plus Arkad's debt plan: live on 70%, save 10%, pay creditors 20%.
//  • A widely shared order of priorities (e.g. The Total Money Makeover, the
//    Bogleheads "prime directive"): stop the bleeding, build a small cushion,
//    clear expensive debt, fill a full 3–6 month cushion, then invest for the
//    future.
//  • Spending guides like 50/30/20 (All Your Worth) and the "conscious spending
//    plan" (I Will Teach You to Be Rich): fixed costs ideally ≤ 50–60% of income.
//  • The Psychology of Money: leave room for error, and focus on one thing at a time.
//
// The coach shows ONE "next step" from that ladder, plus specific alerts
// (overspending, budgets, taxes, debts that never shrink). It's general
// guidance about the user's own numbers. It doesn't recommend specific
// investments and isn't financial advice.
//
// Each insight has the shape:
//   { id, tone: 'warn' | 'tip' | 'good', title, body, href, score, why?, step? }
// A higher score means more important, and the list comes back sorted.
// =============================================================================

import { addMonths, monthSummary, debtLedger, projectDebt, taxSummary, goalPace, r2 } from './finance.js';
import { merchantKey } from './importer.js';

const ymOf = (t) => (t.date || '').slice(0, 7);
const usd = (t) => Number(t.amount_usd) || 0;

// Debt at or above this APR is "expensive": paying it off beats any safe return.
export const HIGH_APR = 8;
const BABYLON = 'The Richest Man in Babylon';
const monthName = (ym) => new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 1, 1)).toLocaleString('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const LADDER = 6;

export function buildInsights(data, { fmt = (n) => String(r2(n)), today = null, max = 8 } = {}) {
  const { settings = {}, catById = new Map(), categories = [], txs = [], debts = [], streams = [], sim, todayYM } = data;
  const m = settings.modules || {};
  const day = today ? Number(today.slice(8, 10)) : 15;
  const daysInMonth = new Date(Number(todayYM.slice(0, 4)), Number(todayYM.slice(5, 7)), 0).getDate();
  const out = [];
  const add = (x) => out.push(x);

  if (!txs.length) {
    add({ id: 'start', tone: 'tip', score: 100, href: '#/add',
      title: 'Start with this month’s income',
      body: 'Add what you earned and a few expenses. Tips will appear here once there’s enough to go on.' });
    return out;
  }

  // ---- The user's typical month ---------------------------------------------------
  // Up to the last 3 complete months with any activity. With no history yet,
  // fall back to this month so far (still useful in week one).
  const active = new Set(txs.map(ymOf));
  const past = [1, 2, 3].map((i) => addMonths(todayYM, -i)).filter((ym) => active.has(ym));
  const sums = (past.length ? past : [todayYM]).map((ym) => monthSummary(ym, txs, catById));
  const fromHistory = past.length > 0;
  const avg = (k) => sums.reduce((a, s) => a + s[k], 0) / sums.length;
  const income = avg('income');
  const essentials = avg('hard') + avg('debt');           // what must be paid every month
  const spend = essentials + avg('soft') + avg('tax');
  const rate = income > 0 ? (income - spend) / income : null; // share of income kept
  const period = !fromHistory ? 'So far this month' : past.length === 1 ? 'Last month' : `Over the last ${past.length} months`;

  // ---- Funds: cushion and money put to work ----------------------------------------
  const funds = (m.plan && sim) ? sim.funds : [];
  const ef = funds.find((f) => /emergency|rainy|cushion|safety/i.test(f.fund.name))
    || funds.find((f) => f.fund.kind === 'savings' && !/trip|holiday|vacation|car|wedding|gift/i.test(f.fund.name));
  const cushion = ef && essentials > 0 ? ef.balance / essentials : null; // months covered
  const working = funds.some((f) => /invest|retire|pension|401|ira|isa|brokerage|stocks|index/i.test(f.fund.name))
    || (m.income && streams.length > 0);

  // ---- Debts -------------------------------------------------------------------------
  const ledgers = (m.debts ? debts : [])
    .map((d) => ({ d, apr: Number(d.apr) || 0, l: debtLedger(d, txs, todayYM, day) }))
    .filter((x) => x.l.balance > 0.5)
    .sort((a, b) => b.apr - a.apr);                        // avalanche order
  const payable = ledgers.filter((x) => isFinite(x.l.monthsLeft));
  const expensive = payable.filter((x) => x.apr >= HIGH_APR);

  // ---- Urgent alerts -----------------------------------------------------------------
  for (const { d, l } of ledgers) {
    if (!isFinite(l.monthsLeft)) add({ id: 'debt-stuck-' + d.id, tone: 'warn', score: 92, href: '#/debts',
      title: `${d.name} will never shrink at the minimum`,
      body: `Its interest is about ${fmt(l.monthlyInterestNow)} a month, and that’s more than the payment, so the balance keeps growing. Pay more than ${fmt(l.monthlyInterestNow)} a month, or ask the lender for a lower rate.`,
      why: 'Guard your money from loss' });
  }

  if (m.plan && sim) {
    const plan = sim.planFor(todayYM);
    const startYM = settings.plan?.start_month;
    if (startYM && startYM > todayYM && (settings.plan?.rules || []).length && plan.summary.income > 0) {
      add({ id: 'plan-later', tone: 'warn', score: 96, href: '#/settings?section=plan',
        title: `Your money plan doesn’t start until ${monthName(startYM)}`,
        body: `So this month’s income isn’t being split into your funds. To start now, go to Settings → Money plan and set “Plan starts” to this month.`,
        why: 'Pay yourself first' });
    }
    if (plan.leftToAssign < -0.5) {
      add({ id: 'overspent', tone: 'warn', score: 95, href: '#/plan',
        title: `${fmt(-plan.leftToAssign)} more went out than came in this month`,
        body: plan.summary.income > 0
          ? 'Cover it on purpose, by spending from a fund or cutting back for the rest of the month, so it doesn’t turn into debt.'
          : 'No income is logged this month yet. Add your paycheck with ＋ Income. If you’re spending money you already had, enter it in Funds → Set balances → Everyday money.',
        why: `${BABYLON} · control your spending` });
    } else if (plan.leftToAssign > 0.5 && plan.summary.income > 0) {
      add({ id: 'unassigned', tone: 'tip', score: 70, href: '#/dashboard',
        title: `${fmt(plan.leftToAssign)} doesn’t have a job yet`,
        body: 'Money without a plan tends to get spent. Use Assign to move it into a fund now, even a small part of it.',
        why: 'Tell your money where to go' });
    }
  }

  // ---- The ladder: one next step -----------------------------------------------------
  const step = nextStep();
  if (step) add(step);

  function nextStep() {
    const S = (n, o) => ({ step: { n, of: LADDER }, href: '#/plan', ...o, id: 'step-' + n });

    // 1. Spend less than you earn.
    if (rate !== null && rate < 0 && fromHistory) return S(1, { tone: 'warn', score: 88, href: '#/reports',
      title: 'First: spend less than you earn',
      body: `${period} you spent about ${fmt(spend - income)} a month more than came in. Before anything else, close that gap. Start with your biggest flexible category, then any bill you can cancel or renegotiate.`,
      why: `${BABYLON} · control your spending` });

    // 2. Keep a tenth (Arkad's 70/10/20 plan if in debt).
    if (rate !== null && rate < 0.1 && income > 0) {
      const tenth = fmt(income * 0.1);
      return S(2, { tone: 'tip', score: 80,
        title: 'Next: keep a tenth of everything you earn',
        body: ledgers.length
          ? `You keep about ${Math.max(0, Math.round(rate * 100))}% now. Arkad’s plan for people in debt: live on 70%, save 10% (${tenth} a month), and pay 20% (${fmt(income * 0.2)}) to what you owe. A plan rule can set the 10% aside before you can spend it.`
          : `You keep about ${Math.max(0, Math.round(rate * 100))}% now. Keeping 10% means ${tenth} a month. Add a plan rule so it’s set aside the moment you’re paid, before it looks spendable.`,
        why: `${BABYLON} · the first cure` });
    }

    if (!m.plan || essentials <= 0) return null; // the rest needs funds + known costs

    // 3. A starter cushion: one month of essentials.
    if (!ef || cushion < 1) return S(3, { tone: 'tip', score: 78, href: '#/funds',
      title: ef ? `Next: grow ${ef.fund.name} to one month of bills` : 'Next: start an emergency fund',
      body: ef
        ? `It holds ${fmt(ef.balance)}. One month of bills and debt payments is about ${fmt(essentials)}. That small cushion means a surprise bill won’t send you to a credit card.`
        : `Your bills and debt payments are about ${fmt(essentials)} a month. Saving that first, as a starter cushion, stops a surprise bill from becoming new debt.`,
      why: `${BABYLON} · guard your money from loss` });

    // 4. Clear expensive debt, highest rate first.
    if (expensive.length) {
      const top = expensive[0];
      // Arkad's plan: 20% of income to debts. The extra is what it takes to get
      // there from today's payments (at least 25).
      const toTwenty = Math.round((income * 0.2 - avg('debt')) / 5) * 5;
      const extra = Math.max(25, toTwenty) || 50;
      const why20 = toTwenty >= 25 ? ` That brings your debt payments to 20% of income, as in Arkad’s plan.` : '';
      const base = projectDebt(top.l.balance, top.apr, top.l.minimum, 0);
      const more = projectDebt(top.l.balance, top.apr, top.l.minimum, extra);
      const saved = base.interest - more.interest;
      return S(4, { tone: 'tip', score: 76, href: '#/debts',
        title: `Next: pay off ${top.d.name} (${top.apr}%)`,
        body: `It has your highest rate${expensive.length > 1 ? ' of ' + expensive.length + ' expensive debts' : ''}. Pay the minimum on everything else and put any extra here.`
          + (isFinite(saved) && saved > 1 ? ` Adding ${fmt(extra)} a month clears it ${base.months - more.months} months sooner and saves about ${fmt(saved)} in interest.${why20}` : ''),
        why: 'Highest interest first (the avalanche method)' });
    }

    // 5. A full cushion: 3–6 months of essentials.
    if (cushion < 3) return S(5, { tone: 'tip', score: 60, href: '#/funds',
      title: `Next: build ${ef.fund.name} to 3 months`,
      body: `It covers ${cushion.toFixed(1)} months now. ${fmt(essentials * 3 - ef.balance)} more reaches 3 months (${fmt(essentials * 3)}). That gives you room for error if income stops.`,
      why: 'Leave room for error (The Psychology of Money)' });

    // 6. Make your money multiply / provide for the future.
    if (!working) return S(6, { tone: 'tip', score: 50, href: '#/funds',
      title: 'Next: put your money to work',
      body: 'Your cushion is in place and your expensive debt is gone. Money you won’t need for 5+ years can now earn for you, for example in a retirement account or a low-cost, diversified fund. Add a fund for it so the plan feeds it every month. Learn the basics first, and avoid anything that promises quick or certain gains.',
      why: `${BABYLON} · make your money multiply` });

    return { id: 'step-done', tone: 'good', score: 18, href: '#/reports',
      title: 'Your foundations are in place',
      body: `You spend less than you earn, keep ${Math.round((rate || 0) * 100)}%, have a cushion, carry no expensive debt and have money working. From here the biggest lever is earning more: skills, a raise, or a side income.`,
      why: `${BABYLON} · increase your ability to earn` };
  }

  // ---- Encouragement ----------------------------------------------------------------
  if (rate !== null && rate >= 0.2 && fromHistory && step?.id !== 'step-done') add({ id: 'rate-good', tone: 'good', score: 15, href: '#/reports',
    title: `You keep ${Math.round(rate * 100)}% of what you earn`,
    body: 'That’s double the one-tenth rule. Keep it up.',
    why: `${BABYLON} · the first cure` });
  if (cushion !== null && cushion >= 6) add({ id: 'ef-full', tone: 'good', score: 14, href: '#/funds',
    title: `${ef.fund.name} covers ${Math.floor(cushion)} months`,
    body: 'That’s a full cushion. New savings can go to debt, investing or a goal instead.',
    why: 'Leave room for error' });

  // ---- Spending structure ------------------------------------------------------------
  if (income > 0 && fromHistory && avg('hard') / income > 0.6) add({ id: 'fixed-high', tone: 'tip', score: 38, href: '#/categories',
    title: `Fixed bills take ${Math.round(avg('hard') / income * 100)}% of your income`,
    body: 'A common guide is to keep fixed costs to 50–60%, so there’s room for saving and living. Housing is usually the biggest lever: a cheaper place, a roommate, or renegotiating. Next come insurance, phone and subscriptions.',
    why: '50/30/20 rule · conscious spending plan' });

  // Spare savings while expensive debt grows. Only once the full cushion exists.
  if (expensive.length && cushion !== null && cushion > 3) {
    const spare = ef.balance - essentials * 3;
    if (spare > 100) add({ id: 'debt-vs-cash', tone: 'tip', score: 40, href: '#/debts',
      title: `Your extra savings could pay down ${expensive[0].d.name}`,
      body: `You have about ${fmt(spare)} beyond a 3-month cushion while ${expensive[0].d.name} charges ${expensive[0].apr}%. Paying it down earns that rate, with no risk.`,
      why: 'Highest interest first' });
  }

  // ---- Goals with a date: falling behind? --------------------------------------------
  const targets = settings.fund_targets || {};
  const late = funds
    .map((f) => ({ f, p: goalPace(f, targets[f.fund.id], todayYM) }))
    .filter((x) => x.p && (x.p.status === 'behind' || x.p.status === 'overdue'))
    .sort((a, b) => (b.p.perMonth - b.p.pace) - (a.p.perMonth - a.p.pace))[0];
  if (late) {
    const { f, p } = late;
    add({ id: 'goal-' + f.fund.id, tone: 'tip', score: 44, href: '#/funds',
      title: p.status === 'overdue' ? `${f.fund.name}: the target date has passed` : `${f.fund.name} is behind schedule`,
      body: p.status === 'overdue'
        ? `${fmt(p.left)} is still to go. Pick a new date, or put more toward it each month.`
        : `To reach it on time, save ${fmt(p.perMonth)} a month. Lately it’s been growing by about ${fmt(Math.max(0, p.pace))}. Add a fixed plan rule for it, or move the date.`,
      why: 'A goal with a date becomes a plan' });
  }

  // ---- Taxes: is enough being set aside? ---------------------------------------------
  if (m.taxes) {
    const t = taxSummary({ tax: settings.tax, txs, catById, interestByMonth: sim?.interestByMonth, todayYM });
    if (t.projectedRemaining > 1) {
      const reserve = funds.filter((f) => /tax/i.test(f.fund.name)).reduce((a, f) => a + f.balance, 0);
      const gap = t.remaining - reserve;
      if (gap > Math.max(50, t.remaining * 0.15)) add({ id: 'tax-gap', tone: 'warn', score: 65, href: '#/taxes',
        title: `About ${fmt(gap)} of tax isn’t set aside`,
        body: `You likely owe ${fmt(t.remaining)} so far this tax year, and your tax fund holds ${fmt(reserve)}. Setting aside ${fmt(t.suggestedMonthly)} a month keeps you on track. Tax money isn’t yours to spend.`,
        why: 'Guard your money from loss' });
    }
  }

  // ---- Budgets this month ------------------------------------------------------------
  const spentBy = new Map();
  for (const t of txs) {
    if (t.type !== 'expense' || ymOf(t) !== todayYM) continue;
    spentBy.set(t.category_id, (spentBy.get(t.category_id) || 0) + usd(t));
  }
  const over = [], pacing = [];
  for (const c of categories) {
    const b = Number(c.monthly_budget_usd) || 0;
    if (b <= 0) continue;
    const s = spentBy.get(c.id) || 0;
    if (s > b) over.push({ c, s, b });
    // Pace only flexible spending; fixed bills land in one go.
    else if (catById.get(c.id)?.kind === 'soft' && day >= 5 && day < daysInMonth - 2
      && s / b > (day / daysInMonth) * 1.25 && s / b > 0.5) pacing.push({ c, s, b });
  }
  if (over.length) {
    const o = over.sort((a, b) => (b.s - b.b) - (a.s - a.b))[0];
    add({ id: 'over-budget', tone: 'warn', score: 68, href: '#/categories',
      title: over.length === 1 ? `${o.c.name} is ${fmt(o.s - o.b)} over budget` : `${over.length} budgets are over this month`,
      body: (over.length === 1 ? '' : `The biggest is ${o.c.name}, at ${fmt(o.s - o.b)} over. `)
        + 'Cover it from another category, or raise the budget if it was too low. Then decide whether next month needs a different number.',
      why: `${BABYLON} · control your spending` });
  }
  if (pacing.length) {
    const p = pacing.sort((a, b) => b.s / b.b - a.s / a.b)[0];
    add({ id: 'pace', tone: 'tip', score: 42, href: '#/categories',
      title: `${p.c.name} is running ahead of schedule`,
      body: `You’ve used ${Math.round(p.s / p.b * 100)}% of its budget with ${daysInMonth - day} days left. Slowing down now avoids going over.`,
      why: `${BABYLON} · control your spending` });
  }

  // ---- A flexible category that jumped well above its usual level --------------------
  if (past.length >= 2) {
    const usual = new Map();
    for (const t of txs) {
      if (t.type !== 'expense' || t.fund_id || !past.includes(ymOf(t))) continue;
      if (catById.get(t.category_id)?.kind !== 'soft') continue;
      usual.set(t.category_id, (usual.get(t.category_id) || 0) + usd(t) / past.length);
    }
    let spike = null;
    for (const [id, u] of usual) {
      const now = spentBy.get(id) || 0;
      const jump = now - u;
      if (u > 0 && now > u * 1.5 && jump > 50 && (!spike || jump > spike.jump)) spike = { id, now, u, jump };
    }
    if (spike) add({ id: 'spike', tone: 'tip', score: 35, href: '#/transactions',
      title: `${catById.get(spike.id)?.name || 'A category'} is up this month`,
      body: `${fmt(spike.now)} so far, compared with about ${fmt(spike.u)} in a usual month. Was that a need or a want?`,
      why: `${BABYLON} · tell needs from wants` });
  }

  // ---- Subscriptions: small repeating charges add up ---------------------------------
  const subs = detectRepeats(txs, { todayYM, rules: data.recurring || [] })
    .filter((r) => r.type === 'expense' && catById.get(r.category_id)?.kind !== 'hard' && r.monthlyUSD < 200);
  if (subs.length >= 2) {
    const total = subs.reduce((a, r) => a + r.monthlyUSD, 0);
    add({ id: 'subs', tone: 'tip', score: 30, href: '#/add',
      title: `${subs.length} repeating charges cost ${fmt(total)} a month`,
      body: `${subs.slice(0, 3).map((r) => r.description).join(', ')}${subs.length > 3 ? ' and more' : ''}. That’s ${fmt(total * 12)} a year. Cancel any you no longer use, and make the rest recurring so they’re logged automatically.`,
      why: `${BABYLON} · control your spending` });
  }

  // ---- No plan rules yet: automate paying yourself first ------------------------------
  if (m.plan && !(settings.plan?.rules || []).length && income > 0 && step?.id !== 'step-2') {
    add({ id: 'no-rules', tone: 'tip', score: 48, href: '#/settings',
      title: 'Pay yourself first, automatically',
      body: `Add a plan rule like “10% of income to Savings”. Then ${fmt(income * 0.1)} a month is set aside before you ever see it as spendable.`,
      why: `${BABYLON} · the first cure` });
  }

  return out.sort((a, b) => b.score - a.score).slice(0, max);
}

// --- Snapshot for the AI coach -------------------------------------------------------
// A compact summary of the user's money: totals and names they chose, never
// individual transaction descriptions. Sent with each AI coach question.
export function financeSnapshot(data, { today = null } = {}) {
  const { settings = {}, catById = new Map(), categories = [], txs = [], debts = [], streams = [], sim, todayYM } = data;
  const m = settings.modules || {};
  const day = today ? Number(today.slice(8, 10)) : 15;
  const active = new Set(txs.map(ymOf));
  const past = [1, 2, 3].map((i) => addMonths(todayYM, -i)).filter((ym) => active.has(ym));
  const typical = (k) => past.length ? r2(past.map((ym) => monthSummary(ym, txs, catById)[k]).reduce((a, b) => a + b, 0) / past.length) : null;
  const now = monthSummary(todayYM, txs, catById);
  const spentBy = new Map();
  for (const t of txs) if (t.type === 'expense' && ymOf(t) === todayYM) spentBy.set(t.category_id, (spentBy.get(t.category_id) || 0) + usd(t));

  const snap = {
    home_currency: settings.base_currency || 'USD',
    today: today || todayYM,
    features_on: Object.keys(m).filter((k) => m[k]),
    months_of_history: active.size,
    typical_month: past.length ? { income: typical('income'), fixed_bills: typical('hard'), debt_payments: typical('debt'), flexible_spending: typical('soft'), tax_paid: typical('tax') } : null,
    this_month_so_far: { income: now.income, fixed_bills: now.hard, debt_payments: now.debt, flexible_spending: now.soft, tax_paid: now.tax },
    budgets_this_month: categories.filter((c) => Number(c.monthly_budget_usd) > 0)
      .map((c) => ({ category: c.name, budget: r2(c.monthly_budget_usd), spent: r2(spentBy.get(c.id) || 0) })),
  };
  if (m.plan && sim) {
    const plan = sim.planFor(todayYM);
    snap.left_to_assign_this_month = r2(plan.leftToAssign);
    snap.funds = sim.funds.map((f) => ({ name: f.fund.name, type: f.fund.kind, balance: f.balance, goal: f.goal || null, interest_apy: Number(f.fund.apy) || 0 }));
    const fname = new Map(sim.funds.map((f) => [f.fund.id, f.fund.name]));
    snap.money_plan_rules = (settings.plan?.rules || []).map((r) => ({ fund: fname.get(r.fund_id) || '?', method: r.method, value: r.value, ...(r.value_after_goal != null ? { value_after_goal: r.value_after_goal } : {}) }));
  }
  if (m.debts) snap.debts = debts.map((d) => {
    const l = debtLedger(d, txs, todayYM, day);
    return { name: d.name, balance: l.balance, apr: Number(d.apr) || 0, minimum_payment: l.minimum, payoff: l.payoffYM || 'never at the minimum' };
  });
  if (m.income) snap.passive_income_streams = streams.map((s) => ({ name: s.name, type: s.kind, expected_monthly: Number(s.expected_monthly) || null }));
  if (m.taxes) {
    const t = taxSummary({ tax: settings.tax, txs, catById, interestByMonth: sim?.interestByMonth, todayYM });
    snap.taxes = { estimated_so_far: t.estimated, paid: t.paid, still_to_pay: t.remaining, projected_year: t.projectedYear, suggested_monthly_set_aside: t.suggestedMonthly };
  }
  snap.app_tips_showing = buildInsights(data, { today }).map((x) => x.title);
  return snap;
}

// --- Repeating charges ----------------------------------------------------------------
// Finds things that happen every month at about the same amount and day
// (Netflix, a gym, rent, a paycheck) and aren't recurring rules yet. A group
// counts when it shows up in at least 3 of the last 4 months (this month
// included), most recently this month or last month, with amounts within ~15%
// and days within a week of each other.
export function detectRepeats(txs, { rules = [], todayYM, dismissed = [] } = {}) {
  const window = [-3, -2, -1, 0].map((k) => addMonths(todayYM, k));
  const ruleKeys = new Set(rules.map((r) => merchantKey(r.description)).filter(Boolean));
  const groups = new Map();
  for (const t of txs) {
    if ((t.type !== 'expense' && t.type !== 'income') || t.fund_id || t.debt_id || t.subtype) continue;
    const ym = ymOf(t);
    if (!window.includes(ym)) continue;
    const key = merchantKey(t.description);
    if (!key) continue;
    const g = `${t.type}|${key}|${t.currency}`;
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(t);
  }
  const out = [];
  for (const [g, list] of groups) {
    const key = g.split('|')[1];
    if (ruleKeys.has(key) || dismissed.includes(key)) continue;
    // One per month (the largest). A stray second charge in a month is fine;
    // three or more a month (weekly groceries) isn't a bill.
    const perMonth = new Map();
    for (const t of list) perMonth.set(ymOf(t), [...(perMonth.get(ymOf(t)) || []), t]);
    if ([...perMonth.values()].some((xs) => xs.length > 2)) continue;
    const byMonth = new Map([...perMonth].map(([m, xs]) => [m, xs.reduce((a, b) => (Number(b.amount) > Number(a.amount) ? b : a))]));
    if (byMonth.size < 3) continue;
    const months = [...byMonth.keys()].sort();
    const last = months[months.length - 1];
    if (last < addMonths(todayYM, -1)) continue;
    const amounts = [...byMonth.values()].map((t) => Number(t.amount));
    if (Math.max(...amounts) > Math.min(...amounts) * 1.15) continue;
    const days = [...byMonth.values()].map((t) => Number(t.date.slice(8, 10))).sort((a, b) => a - b);
    if (days[days.length - 1] - days[0] > 7) continue;
    const latest = byMonth.get(last);
    out.push({
      key, type: latest.type, description: latest.description, amount: Number(latest.amount),
      currency: latest.currency, category_id: latest.category_id,
      day: days[Math.floor(days.length / 2)], lastYM: last,
      monthlyUSD: r2(Number(latest.amount_usd) || 0),
    });
  }
  return out.sort((a, b) => b.monthlyUSD - a.monthlyUSD);
}
