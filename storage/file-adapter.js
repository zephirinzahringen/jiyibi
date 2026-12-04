/**
 * Node 验证用适配器（不参与手机端运行，sw.js 不缓存、app.js 不 import）
 * 用「临时文件 + rename」原子写，模拟每笔即时落盘；
 * 丢弃实例重建 = 模拟 App 被强杀后重启。
 */
import fs from 'node:fs';
import path from 'node:path';
import { StorageAdapter } from './adapter.js';
import { prepareState } from '../core/schema.js';
import { emptyState } from '../core/models.js';

export class FileAdapter extends StorageAdapter {
  constructor(filePath) {
    super();
    this.path = filePath;
    this.rollbackPath = `${filePath}.pre-restore.json`;
  }

  _read() {
    if (!fs.existsSync(this.path)) return structuredClone(emptyState());
    try {
      return JSON.parse(fs.readFileSync(this.path, 'utf8'));
    } catch (err) {
      // 库文件损坏时绝不「静默清空」，直接抛，交给用户用快照恢复
      throw new Error(`账本文件无法解析，请用最近一次 JSON 快照恢复：${err.message}`);
    }
  }

  /** 原子写：先写 .tmp 再 rename，避免写到一半被杀留下截断文件 */
  _write(state) {
    const dir = path.dirname(this.path);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this.path}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, this.path);
  }

  async open() {
    const raw = this._read();
    const { state, applied, seeded } = prepareState(raw);
    if (applied.length || seeded || !fs.existsSync(this.path)) this._write(state);
  }

  async dumpAll() { return this._read(); }

  async replaceAll(state) { this._write(state); }

  async saveRollback(state) {
    fs.writeFileSync(this.rollbackPath, JSON.stringify(state, null, 2), 'utf8');
    return this.rollbackPath;
  }

  async addTransaction(tx) {
    const s = this._read();
    s.transactions.push(tx);
    this._write(s); // 同步落盘：提交即持久化
  }

  async updateTransaction(id, patch) {
    const s = this._read();
    const i = s.transactions.findIndex((t) => t.id === id);
    if (i >= 0) {
      s.transactions[i] = {
        ...s.transactions[i], ...patch, id,
        updatedAt: new Date().toISOString()
      };
      this._write(s);
    }
  }

  async softDelete(id, at) { return this.updateTransaction(id, { deletedAt: at }); }

  async purgeExpired(now = new Date(), days = 30) {
    const s = this._read();
    const cutoff = new Date(now.getTime() - days * 86400000).toISOString();
    const before = s.transactions.length;
    s.transactions = s.transactions.filter((t) => !(t.deletedAt && t.deletedAt < cutoff));
    const removed = before - s.transactions.length;
    if (removed) this._write(s);
    return removed;
  }

  async listTransactions(query = {}) {
    const {
      keyword = '', from = '', to = '', accountIds = [], categoryIds = [],
      minMinor = null, maxMinor = null, types = [], includeDeleted = false
    } = query;
    const kw = String(keyword).trim().toLowerCase();
    return this._read().transactions.filter((t) => {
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
    });
  }

  async getMeta() { return this._read().meta || {}; }

  async setMeta(patch) {
    const s = this._read();
    s.meta = { ...(s.meta || {}), ...patch };
    this._write(s);
  }
}
