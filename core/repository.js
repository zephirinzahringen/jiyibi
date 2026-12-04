/**
 * Repository 契约：UI 只跟这一层打交道，不直接碰存储适配器。
 */
import {
  makeTransaction, makeAccount, makeCategory, makeId, nowIso, localDate,
  categoryFilterKey
} from './models.js';
import { summarize, monthRange } from './statistics.js';
import {
  buildSnapshot, serializeSnapshot, parseSnapshot,
  restoreSnapshot as restoreCore, toCsv, describeSnapshot
} from './backup.js';
import { makeRecurringRule, dueDatesUntil } from './recurring.js';

/**
 * ★ v1.3.0：支出与收入的常用词各自独立，切到「收入」不会再冒出「午餐 / 打车」。
 * 用户实际用过的词（同类型）会自动排到前面。
 */
export const NOTE_PRESETS = Object.freeze({
  expense: Object.freeze([
    '早餐', '午餐', '晚餐', '咖啡', '打车', '地铁',
    '超市', '网购', '话费', '房租', '水电', '零食'
  ]),
  income: Object.freeze([
    '工资', '奖金', '报销', '退款', '红包', '兼职',
    '利息', '分红', '转账', '收款', '补贴', '结余'
  ])
});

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

  /** 默认账户：设置页点「设为默认」写入；已归档/已删时 open() 会自动回退 */
  async setDefaultAccount(id) {
    await this.adapter.setMeta({ defaultAccountId: id || null });
  }
  async resolveDefaultAccountId() {
    const state = await this.adapter.dumpAll();
    const valid = state.accounts.find(
      (a) => a.id === state.meta.defaultAccountId && !a.archived
    );
    if (valid) return valid.id;
    return state.accounts.find((a) => a.scope === 'personal' && !a.archived)?.id
      || state.accounts.find((a) => !a.archived)?.id || null;
  }

  /**
   * 常用备注词：只从「同类型」流水里按频次学习，再用该类型的预设补齐。
   * 不额外存库 —— 越用越贴合你的账本，且快照格式不变。
   * @param {'expense'|'income'} type
   */
  async suggestNoteKeywords(type = TX_TYPE.expense, limit = 12) {
    const state = await this.adapter.dumpAll();
    const freq = new Map();
    for (const t of state.transactions) {
      if (!t.note || t.type !== type) continue;
      const note = String(t.note);
      if (note.startsWith('周期账')) continue;
      for (const w of note.split(/[\s,，、/|]+/).map((x) => x.trim()).filter(Boolean)) {
        freq.set(w, (freq.get(w) || 0) + 1);
      }
    }
    const learned = [...freq.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'))
      .map(([w]) => w);
    // meta.noteKeywords 支持 { expense: [], income: [] } 与旧版扁平数组两种形态
    const raw = state.meta.noteKeywords;
    const custom = Array.isArray(raw) ? raw : (Array.isArray(raw?.[type]) ? raw[type] : []);
    const presets = NOTE_PRESETS[type] || NOTE_PRESETS.expense;
    return [...new Set([...custom, ...learned, ...presets])].slice(0, limit);
  }

  /** ★ 重复上一笔：只取「同类型」的最近一笔，避免切到收入却带出支出内容 */
  async lastTransactionOfType(type = TX_TYPE.expense) {
    const rows = await this.adapter.listTransactions({
      types: [type], includeDeleted: false, limit: 1
    });
    return rows[0] || null;
  }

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
    // ★ v1.5.1：用「筛选键」而不是裸 categoryId —— 没选分类 / 分类被删的流水
    //   统一归到 UNCATEGORIZED_ID，筛选面板里才有办法把它们单独选出来。
    const validCatIds = new Set(state.categories.map((c) => c.id));
    const rows = await this.adapter.listTransactions({
      ...query, keyword: '', categoryIds: []
    });
    const catFilter = new Set(query.categoryIds || []);
    return rows.filter((t) => {
      if (catFilter.size && !catFilter.has(categoryFilterKey(t, validCatIds))) return false;
      if (!kw) return true;
      const note = String(t.note || '').toLowerCase();
      // 列表里这类流水显示「未分类」，所以搜「未分类」也应该能命中
      const name = catName.get(t.categoryId) || '未分类';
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
  /** 新增账户排在同作用域最后，不会插到已有账户前面 */
  async createAccount(patch = {}) {
    const state = await this.adapter.dumpAll();
    const scope = patch.scope || 'personal';
    const maxOrder = state.accounts
      .filter((a) => a.scope === scope)
      .reduce((m, a) => Math.max(m, Number(a.sortOrder) || 0), -1);
    const a = makeAccount({ ...patch, sortOrder: maxOrder + 1 });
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

  /** ★ 新增分类排在同类型最后（v1.2.0 修正） */
  async createCategory(patch = {}) {
    const state = await this.adapter.dumpAll();
    const type = patch.type || 'expense';
    const maxOrder = state.categories
      .filter((c) => c.type === type)
      .reduce((m, c) => Math.max(m, Number(c.sortOrder) || 0), -1);
    const c = makeCategory({ ...patch, type, sortOrder: maxOrder + 1 });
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
