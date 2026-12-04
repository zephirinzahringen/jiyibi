/**
 * 统计口径（唯一实现处：首页 / 统计页 / 账户页共用，避免各写一遍）
 * 🔒 默认排除工作账户；excludeFromStats / 软删除一律不计入。
 */
import { SCOPE, TX_TYPE } from './models.js';

function effective(tx, accountById, includeWork) {
  if (tx.deletedAt) return false;
  if (tx.excludeFromStats) return false;
  if (includeWork) return true;
  const acc = accountById.get(tx.accountId);
  // 账户被删但流水还在时，保守当作个人账户处理，避免统计口径漂移
  return acc ? acc.scope === SCOPE.personal : true;
}

/**
 * @param {State} state
 * @param {{from?:string, to?:string, includeWork?:boolean}} opts  YYYY-MM-DD，闭区间
 */
export function summarize(state, opts = {}) {
  const { from = '0000-01-01', to = '9999-12-31', includeWork = false } = opts;
  const accountById = new Map(state.accounts.map((a) => [a.id, a]));
  const categoryById = new Map(state.categories.map((c) => [c.id, c]));

  let incomeMinor = 0;
  let expenseMinor = 0;
  let count = 0;
  // ★ v1.3.0：收入与支出的分类分组必须分开累计。
  // 旧实现把所有流水塞进同一个 byCategory，导致「分类占比·支出」里混进收入金额、
  // 环形图分母对不上、分类明细看着像没区分收支。
  const catExpense = new Map();
  const catIncome = new Map();
  const trend = new Map();
  const balanceDelta = new Map(); // 按账户累计，用于余额（不受 from 限制）

  for (const tx of state.transactions) {
    const acc = accountById.get(tx.accountId);
    const signed = tx.type === TX_TYPE.income ? tx.amountMinor : -tx.amountMinor;
    if (tx.date <= to && !tx.deletedAt) {
      balanceDelta.set(tx.accountId, (balanceDelta.get(tx.accountId) || 0) + signed);
    }
    if (!effective(tx, accountById, includeWork)) continue;
    if (tx.date < from || tx.date > to) continue;

    count += 1;
    if (tx.type === TX_TYPE.income) incomeMinor += tx.amountMinor;
    else expenseMinor += tx.amountMinor;

    const key = tx.categoryId || '__none__';
    const bucket = tx.type === TX_TYPE.income ? catIncome : catExpense;
    bucket.set(key, (bucket.get(key) || 0) + tx.amountMinor);

    const day = trend.get(tx.date) || { date: tx.date, incomeMinor: 0, expenseMinor: 0 };
    if (tx.type === TX_TYPE.income) day.incomeMinor += tx.amountMinor;
    else day.expenseMinor += tx.amountMinor;
    trend.set(tx.date, day);
  }

  const balances = state.accounts
    .filter((a) => includeWork || a.scope === SCOPE.personal)
    .map((a) => ({
      accountId: a.id,
      name: a.name,
      scope: a.scope,
      balanceMinor: (a.initialBalanceMinor || 0) + (balanceDelta.get(a.id) || 0)
    }));

  const toRows = (map) => [...map.entries()]
    .map(([categoryId, amountMinor]) => ({
      categoryId,
      name: categoryById.get(categoryId)?.name || '未分类',
      amountMinor
    }))
    .sort((a, b) => b.amountMinor - a.amountMinor);

  return {
    from, to, includeWork,
    incomeMinor,
    expenseMinor,
    netMinor: incomeMinor - expenseMinor,
    count,
    byCategory: toRows(catExpense),        // 保持旧名：仅支出，兼容既有调用
    byCategoryIncome: toRows(catIncome),   // ★ 新增：仅收入
    trend: [...trend.values()].sort((a, b) => a.date.localeCompare(b.date)),
    balances
  };
}

/** 月/周/年区间辅助：按本地自然月，时区跟随系统 */
export function monthRange(year, month1to12) {
  const y = year;
  const m = String(month1to12).padStart(2, '0');
  const last = new Date(y, month1to12, 0).getDate();
  return { from: `${y}-${m}-01`, to: `${y}-${m}-${String(last).padStart(2, '0')}` };
}
