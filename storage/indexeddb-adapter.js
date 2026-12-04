/**
 * 浏览器真实适配器：IndexedDB（主屏 Web App 独立存储区）
 * ⚠️ 框架级实现：查询用 index + 内存过滤。个人账本数据量下足够；
 *    FTS5 全文检索只在 native/ 预留壳里规划，本轮不做。
 * ⚠️ DB_VERSION 2 新增 rollbacks store；升级时只建新 store，绝不删已有账本。
 */
import { StorageAdapter } from './adapter.js';
import { STORES, BUSINESS_STORES, INDEXES, prepareState } from '../core/schema.js';
import { makeId, nowIso } from '../core/models.js';

const DB_NAME = 'jiyibi';
const DB_VERSION = 2;
const META_KEY = 'app';
const MAX_ROLLBACKS = 5;

const reqDone = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

/** 在 get 的 onsuccess 回调内同步发起写，避免 await 跨微任务导致 IDB 事务提前提交 */
function readWriteGet(store, key, mutate) {
  return new Promise((resolve, reject) => {
    const tx = store.transaction;
    const get = store.get(key);
    get.onsuccess = () => {
      const old = get.result;
      if (!old) return;
      const next = mutate(old);
      if (next !== null && next !== undefined) store.put(next);
      else store.delete(key);
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('事务被中止'));
  });
}

export class IndexedDbAdapter extends StorageAdapter {
  constructor() {
    super();
    this.db = null;
  }

  open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const name of STORES) {
          if (!db.objectStoreNames.contains(name)) {
            const store = db.createObjectStore(name, {
              keyPath: name === 'meta' ? 'key' : 'id'
            });
            for (const idx of INDEXES[name] || []) {
              if (!store.indexNames.contains(idx)) store.createIndex(idx, idx);
            }
          }
        }
      };
      req.onsuccess = async () => {
        this.db = req.result;
        try {
          const raw = await this.dumpAll();
          const { state, applied, seeded } = prepareState(raw);
          if (applied.length || seeded) await this.replaceAll(state); // 迁移/播种结果落盘
          resolve();
        } catch (err) { reject(err); }
      };
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('数据库被另一个标签页占用，请关闭其他页面重试'));
    });
  }

  _stores(mode = 'readonly', names = STORES) {
    const tx = this.db.transaction(names, mode);
    return { tx, stores: Object.fromEntries(names.map((n) => [n, tx.objectStore(n)])) };
  }
  _done(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('事务被中止'));
    });
  }

  /** State 只含 5 项；rollbacks 不进快照、不进统计 */
  async dumpAll() {
    const names = [...BUSINESS_STORES, 'meta'];
    const { tx, stores } = this._stores('readonly', names);
    const pending = [
      reqDone(stores.accounts.getAll()),
      reqDone(stores.categories.getAll()),
      reqDone(stores.transactions.getAll()),
      reqDone(stores.recurringRules.getAll()),
      reqDone(stores.meta.get(META_KEY))
    ];
    const done = this._done(tx);
    const [accounts, categories, transactions, recurringRules, metaRow] = await Promise.all(pending);
    await done;
    return { accounts, categories, transactions, recurringRules, meta: metaRow?.value || {} };
  }

  /** 整包覆盖：4 个业务 store + meta 在同一个事务；绝不动 rollbacks */
  async replaceAll(state) {
    const { tx, stores } = this._stores('readwrite', [...BUSINESS_STORES, 'meta']);
    for (const name of BUSINESS_STORES) stores[name].clear();
    for (const a of state.accounts || []) stores.accounts.put(a);
    for (const c of state.categories || []) stores.categories.put(c);
    for (const t of state.transactions || []) stores.transactions.put(t);
    for (const r of state.recurringRules || []) stores.recurringRules.put(r);
    stores.meta.put({ key: META_KEY, value: { ...(state.meta || {}) } });
    await this._done(tx);
  }

  // ---------- 流水 ----------
  async addTransaction(txObj) {
    const { tx, stores } = this._stores('readwrite', ['transactions']);
    stores.transactions.put(txObj);
    await this._done(tx); // 事务完成才算保存成功，UI 不做乐观更新
  }

  async updateTransaction(id, patch) {
    const { stores } = this._stores('readwrite', ['transactions']);
    await readWriteGet(stores.transactions, id, (old) => ({
      ...old, ...patch, id, updatedAt: nowIso()
    }));
  }

  softDelete(id, at) { return this.updateTransaction(id, { deletedAt: at }); }
  restoreTransaction(id) { return this.updateTransaction(id, { deletedAt: null }); }

  async hardDeleteTransaction(id) {
    const { tx, stores } = this._stores('readwrite', ['transactions']);
    stores.transactions.delete(id);
    await this._done(tx);
  }

  async purgeExpired(now = new Date(), days = 30) {
    const cutoff = new Date(now.getTime() - days * 86400000).toISOString();
    const all = await this._getAllTx();
    const expired = all.filter((t) => t.deletedAt && t.deletedAt < cutoff);
    if (!expired.length) return 0;
    const { tx, stores } = this._stores('readwrite', ['transactions']);
    for (const t of expired) stores.transactions.delete(t.id);
    await this._done(tx);
    return expired.length;
  }

  async _getAllTx() {
    const { tx, stores } = this._stores('readonly', ['transactions']);
    const pending = reqDone(stores.transactions.getAll());
    const done = this._done(tx);
    const rows = await pending;
    await done;
    return rows;
  }

  /** 首版：内存过滤。字段见 storage/adapter.js 的 query 契约 */
  async listTransactions(query = {}) {
    const rows = await this._getAllTx();
    const {
      keyword = '', from = '', to = '', accountIds = [], categoryIds = [],
      minMinor = null, maxMinor = null, types = [], includeDeleted = false,
      limit = 0
    } = query;
    const kw = String(keyword).trim().toLowerCase();
    const filtered = rows.filter((t) => {
      if (!includeDeleted && t.deletedAt) return false;
      if (from && t.date < from) return false;
      if (to && t.date > to) return false;
      if (accountIds.length && !accountIds.includes(t.accountId)) return false;
      if (categoryIds.length && !categoryIds.includes(t.categoryId)) return false;
      if (minMinor !== null && t.amountMinor < minMinor) return false;
      if (maxMinor !== null && t.amountMinor > maxMinor) return false;
      if (types.length && !types.includes(t.type)) return false;
      if (kw && !`${t.note || ''} ${t.categoryId || ''}`.toLowerCase().includes(kw)) return false;
      return true;
    }).sort((a, b) => b.date.localeCompare(a.date) || String(b.createdAt).localeCompare(String(a.createdAt)));
    return limit > 0 ? filtered.slice(0, limit) : filtered;
  }

  // ---------- 账户 / 分类 / 周期账 ----------
  async saveAccount(account) {
    const { tx, stores } = this._stores('readwrite', ['accounts']);
    stores.accounts.put(account);
    await this._done(tx);
    return account;
  }

  /** 有关联流水时不物理删，转为归档（保住流水引用，统计口径不漂移） */
  async deleteAccount(id) {
    const all = await this._getAllTx();
    if (all.some((t) => t.accountId === id)) {
      const { stores } = this._stores('readwrite', ['accounts']);
      await readWriteGet(stores.accounts, id, (old) => ({ ...old, archived: true }));
      return 'archived';
    }
    const { tx, stores } = this._stores('readwrite', ['accounts']);
    stores.accounts.delete(id);
    await this._done(tx);
    return 'deleted';
  }

  async saveCategory(category) {
    const { tx, stores } = this._stores('readwrite', ['categories']);
    stores.categories.put(category);
    await this._done(tx);
    return category;
  }

  async deleteCategory(id) {
    const { tx, stores } = this._stores('readwrite', ['categories']);
    stores.categories.delete(id);
    await this._done(tx);
  }

  async saveRecurringRule(rule) {
    const { tx, stores } = this._stores('readwrite', ['recurringRules']);
    stores.recurringRules.put(rule);
    await this._done(tx);
    return rule;
  }

  async deleteRecurringRule(id) {
    const { tx, stores } = this._stores('readwrite', ['recurringRules']);
    stores.recurringRules.delete(id);
    await this._done(tx);
  }

  /** 补跑结果单事务落盘：要么全成要么全不成，避免补跑到一半被杀 */
  async applyRecurringGeneration(newTxs, rules) {
    const { tx, stores } = this._stores('readwrite', ['transactions', 'recurringRules']);
    for (const t of newTxs) stores.transactions.put(t);
    for (const r of rules) stores.recurringRules.put(r);
    await this._done(tx);
  }

  // ---------- 恢复底稿（本地安全网，不依赖下载权限） ----------
  async saveRollback(state, reason = '恢复前留底') {
    const record = { id: makeId(), createdAt: nowIso(), reason, state };
    const { tx, stores } = this._stores('readwrite', ['rollbacks']);
    stores.rollbacks.put(record);
    await this._done(tx);
    // 只保留最近 MAX_ROLLBACKS 份
    const list = await this.listRollbacks();
    if (list.length > MAX_ROLLBACKS) {
      const { tx: t2, stores: s2 } = this._stores('readwrite', ['rollbacks']);
      for (const r of list.slice(MAX_ROLLBACKS)) s2.rollbacks.delete(r.id);
      await this._done(t2);
    }
    return record.id;
  }

  async listRollbacks() {
    const { tx, stores } = this._stores('readonly', ['rollbacks']);
    const pending = reqDone(stores.rollbacks.getAll());
    const done = this._done(tx);
    const rows = await pending;
    await done;
    return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** 回滚前再留一份当前库，防止「回滚错了」无法回头 */
  async restoreRollback(id) {
    const list = await this.listRollbacks();
    const target = list.find((r) => r.id === id);
    if (!target) throw new Error('底稿不存在或已被清理');
    const current = await this.dumpAll();
    await this.saveRollback(current, '回滚前留底');
    await this.replaceAll(target.state);
  }

  // ---------- meta ----------
  async getMeta() {
    const { tx, stores } = this._stores('readonly', ['meta']);
    const pending = reqDone(stores.meta.get(META_KEY));
    const done = this._done(tx);
    const row = await pending;
    await done;
    return row?.value || {};
  }

  async setMeta(patch) {
    const current = await this.getMeta();
    const { tx, stores } = this._stores('readwrite', ['meta']);
    stores.meta.put({ key: META_KEY, value: { ...current, ...patch } });
    await this._done(tx);
  }
}
