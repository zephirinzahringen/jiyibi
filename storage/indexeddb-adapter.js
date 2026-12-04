/**
 * 浏览器真实适配器：IndexedDB（主屏 Web App 独立存储区）
 * ⚠️ 框架级实现：查询用 index + 内存过滤。个人账本数据量下足够；
 *    FTS5 全文检索只在 native/ 预留壳里规划，本轮不做。
 * ⚠️ saveRollback / 下载交互为占位，下一轮接系统分享面板。
 */
import { StorageAdapter } from './adapter.js';
import { STORES, INDEXES, prepareState } from '../core/schema.js';

const DB_NAME = 'jiyibi';
const DB_VERSION = 1;
const META_KEY = 'app';

const reqDone = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
const txDone = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error);
  tx.onabort = () => reject(tx.error || new Error('事务被中止'));
});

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

  async dumpAll() {
    const { tx, stores } = this._stores();
    const [accounts, categories, transactions, recurringRules, metaRow] = await Promise.all([
      reqDone(stores.accounts.getAll()),
      reqDone(stores.categories.getAll()),
      reqDone(stores.transactions.getAll()),
      reqDone(stores.recurringRules.getAll()),
      reqDone(stores.meta.get(META_KEY))
    ]);
    await txDone(tx);
    return {
      accounts, categories, transactions, recurringRules,
      meta: metaRow?.value || {}
    };
  }

  /** 整包覆盖：所有 clear + put 在同一个 readwrite 事务里，要么全成要么全不成 */
  async replaceAll(state) {
    const { tx, stores } = this._stores('readwrite');
    for (const name of ['accounts', 'categories', 'transactions', 'recurringRules']) {
      stores[name].clear();
    }
    for (const a of state.accounts || []) stores.accounts.put(a);
    for (const c of state.categories || []) stores.categories.put(c);
    for (const t of state.transactions || []) stores.transactions.put(t);
    for (const r of state.recurringRules || []) stores.recurringRules.put(r);
    stores.meta.put({ key: META_KEY, value: { ...(state.meta || {}) } });
    await txDone(tx);
  }

  async addTransaction(tx) {
    const { tx: idbTx, stores } = this._stores('readwrite', ['transactions']);
    stores.transactions.put(tx);
    await txDone(idbTx); // 事务完成才算保存成功，UI 不做乐观更新
  }

  updateTransaction(id, patch) {
    // 在 get 的 onsuccess 回调内同步发起 put，避免 await 跨微任务导致 IDB 事务提前提交
    return new Promise((resolve, reject) => {
      const { tx, stores } = this._stores('readwrite', ['transactions']);
      const get = stores.transactions.get(id);
      get.onsuccess = () => {
        const old = get.result;
        if (old) {
          stores.transactions.put({ ...old, ...patch, id, updatedAt: new Date().toISOString() });
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('事务被中止'));
    });
  }

  async softDelete(id, at) {
    return this.updateTransaction(id, { deletedAt: at });
  }

  async purgeExpired(now = new Date(), days = 30) {
    const cutoff = new Date(now.getTime() - days * 86400000).toISOString();
    const all = await this._getAllTx();
    const expired = all.filter((t) => t.deletedAt && t.deletedAt < cutoff);
    if (!expired.length) return 0;
    const { tx, stores } = this._stores('readwrite', ['transactions']);
    for (const t of expired) stores.transactions.delete(t.id);
    await txDone(tx);
    return expired.length;
  }

  async _getAllTx() {
    const { tx, stores } = this._stores('readonly', ['transactions']);
    const rows = await reqDone(stores.transactions.getAll());
    await txDone(tx);
    return rows;
  }

  /** 首版：内存过滤。字段见 storage/adapter.js 的 query 契约 */
  async listTransactions(query = {}) {
    const rows = await this._getAllTx();
    const {
      keyword = '', from = '', to = '', accountIds = [], categoryIds = [],
      minMinor = null, maxMinor = null, types = [], includeDeleted = false
    } = query;
    const kw = String(keyword).trim().toLowerCase();
    return rows.filter((t) => {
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
  }

  async getMeta() {
    const { tx, stores } = this._stores('readonly', ['meta']);
    const row = await reqDone(stores.meta.get(META_KEY));
    await txDone(tx);
    return row?.value || {};
  }

  async setMeta(patch) {
    const current = await this.getMeta();
    const { tx, stores } = this._stores('readwrite', ['meta']);
    stores.meta.put({ key: META_KEY, value: { ...current, ...patch } });
    await txDone(tx);
  }

  /**
   * ⬜ 占位：恢复前留底。下一轮改为「系统分享面板」，让用户自己选存到「文件」App。
   * 当前实现触发一次浏览器下载；iOS Safari 上下载行为可能受限，故仅作骨架。
   */
  async saveRollback(state) {
    const fileName = `记一笔-恢复前底稿-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = fileName;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    return fileName;
  }
}
