/**
 * Repository 契约：UI 只跟这一层打交道，不直接碰存储适配器。
 */
import { makeTransaction, makeAccount, makeCategory, makeId, nowIso, localDate } from './models.js';
import { summarize, monthRange } from './statistics.js';
import {
  buildSnapshot, serializeSnapshot, parseSnapshot,
  restoreSnapshot as restoreCore, toCsv, describeSnapshot
} from './backup.js';
import { makeRecurringRule, dueDatesUntil } from './recurring.js';

export class LedgerRepository {
  constructor(adapter) {
    if (!adapter) throw new Error('LedgerRepository 需要注入 StorageAdapter');
    this.adapter = adapter;
  }

  init() { return this.adapter.open(); }

  // ---- 元数据 ----
  getMeta() { return this.adapter.getMeta(); }
  setMeta(patch) { return this.adapter.setMeta(patch); }
  getState() { return this.adapter.dumpAll(); }

  // ---- 流水 ----
  async addTransaction(patch) {
    const tx = makeTransaction(patch);
    await this.adapter.addTransaction(tx);
    return tx;
  }
  async editTransaction(id, patch) {
    // 不允许外部改 id / 创建时间；金额与日期合法性由 makeTransaction 复用校验
    const state = await this.adapter.dumpAll();
    const old = state.transactions.find((t) => t.id === id);
    if (!old) throw new Error('这笔流水不存在');
    const next = makeTransaction({
      ...old, ...patch, id: old.id,
      createdAt: old.createdAt, updatedAt: nowIso()
    });
    await this.adapter.updateTransaction(id, next);
    return next;
  }
  /**
   * 关键词同时匹配「备注」或「分类名」（OR 语义）。
   * 结构化过滤交给 adapter，关键词在这里做，避免 adapter 的 keyword/categoryIds
   * 变成 AND 后把「按分类名搜」的结果全滤掉。
   */
  async search(query = {}) {
    const state = await this.adapter.dumpAll();
    const kw = String(query.keyword || '').trim().toLowerCase();
    const catName = new Map(state.categories.map((c) => [c.id, c.name.toLowerCase()]));
    const rows = await this.adapter.listTransactions({
      ...query, keyword: '', categoryIds: []
    });
    const catFilter = new Set(query.categoryIds || []);
    return rows.filter((t) => {
      if (catFilter.size && !catFilter.has(t.categoryId)) return false;
      if (!kw) return true;
      const note = String(t.note || '').toLowerCase();
      const name = catName.get(t.categoryId) || '';
      return note.includes(kw) || (name && (name.includes(kw) || kw.includes(name)));
    });
  }
  /** 向后兼容别名：UI 走 search()，测试与脚本可直接列流水 */
  listTransactions(query = {}) { return this.adapter.listTransactions(query); }
  softDelete(id) { return this.adapter.softDelete(id, nowIso()); }
  restoreTransaction(id) { return this.adapter.restoreTransaction(id); }
  hardDeleteTransaction(id) { return this.adapter.hardDeleteTransaction(id); }
  purgeExpired(days = 30) { return this.adapter.purgeExpired(new Date(), days); }

  // ---- 统计（口径唯一实现处） ----
  async summarize(opts = {}) {
    const state = await this.adapter.dumpAll();
    return summarize(state, opts);
  }
  currentMonthRange(d = new Date()) {
    return monthRange(d.getFullYear(), d.getMonth() + 1);
  }

  // ---- 账户 / 分类 / 周期账 ----
  async createAccount(patch = {}) {
    const a = makeAccount(patch);
    await this.adapter.saveAccount(a);
    return a;
  }
  async updateAccount(id, patch) {
    const state = await this.adapter.dumpAll();
    const old = state.accounts.find((a) => a.id === id);
    if (!old) throw new Error('账户不存在');
    await this.adapter.saveAccount({ ...old, ...patch, id });
  }
  deleteAccount(id) { return this.adapter.deleteAccount(id); }

  async createCategory(patch = {}) {
    const c = makeCategory(patch);
    await this.adapter.saveCategory(c);
    return c;
  }
  async updateCategory(id, patch) {
    const state = await this.adapter.dumpAll();
    const old = state.categories.find((c) => c.id === id);
    if (!old) throw new Error('分类不存在');
    await this.adapter.saveCategory({ ...old, ...patch, id });
  }
  deleteCategory(id) { return this.adapter.deleteCategory(id); }

  async createRecurringRule(patch = {}) {
    if (patch.amountMinor <= 0) throw new Error('周期账金额必须大于 0');
    if (!patch.accountId) throw new Error('请选择账户');
    if (!patch.anchorDate) throw new Error('请设置起始日');
    const rule = makeRecurringRule({ ...patch, id: makeId() });
    await this.adapter.saveRecurringRule(rule);
    return rule;
  }
  async updateRecurringRule(id, patch) {
    const state = await this.adapter.dumpAll();
    const old = state.recurringRules.find((r) => r.id === id);
    if (!old) throw new Error('周期账不存在');
    await this.adapter.saveRecurringRule({ ...old, ...patch, id });
  }
  deleteRecurringRule(id) { return this.adapter.deleteRecurringRule(id); }

  /**
   * 启动补跑：算出所有「<= 今天」的漏掉到期日 → 生成流水 →
   * 全部算完后一次性落盘，避免补跑到一半被杀留下半截数据。
   * 返回 { generated, txs } 供 UI 提示。
   */
  async generateRecurring(today = localDate()) {
    const state = await this.adapter.dumpAll();
    const policy = state.meta.smallMonthPolicy || 'clamp';
    const newTxs = [];
    const updatedRules = [];

    for (const rule of state.recurringRules) {
      if (!rule.active) continue;
      const plan = dueDatesUntil(rule, today, policy);
      if (!plan.dueDates.length) continue;
      for (const date of plan.dueDates) {
        newTxs.push(makeTransaction({
          type: rule.type,
          amountMinor: rule.amountMinor,
          date,
          accountId: rule.accountId,
          categoryId: rule.categoryId || null,
          note: `周期账 · ${rule.note || '自动记账'}`,
          recurringRuleId: rule.id,
          excludeFromStats: false,
          createdAt: nowIso()
        }));
      }
      updatedRules.push({
        ...rule,
        nextDueAt: plan.nextDueAt,
        lastGeneratedAt: plan.dueDates[plan.dueDates.length - 1],
        generatedCount: plan.generatedCount
      });
    }

    if (newTxs.length) {
      await this.adapter.applyRecurringGeneration(newTxs, updatedRules);
    }
    return { generated: newTxs.length, txs: newTxs };
  }

  // ---- 导出 / 恢复 ----
  async exportSnapshot() {
    const state = await this.adapter.dumpAll();
    const snap = buildSnapshot(state);
    const fileName = `记一笔-快照-${snap.exportedAt.slice(0, 10)}.json`;
    await this.adapter.setMeta({
      lastExportedAt: snap.exportedAt,
      lastExportFileName: fileName
    });
    return { snapshot: snap, text: serializeSnapshot(snap), fileName };
  }

  async exportCsv() {
    const state = await this.adapter.dumpAll();
    return { text: toCsv(state), fileName: `记一笔-明细-${localDate()}.csv` };
  }

  describe(text) { return describeSnapshot(parseSnapshot(text)); }
  async restoreSnapshot(text) { return restoreCore(this.adapter, text); }
  listRollbacks() { return this.adapter.listRollbacks(); }
  restoreRollback(id) { return this.adapter.restoreRollback(id); }
}
