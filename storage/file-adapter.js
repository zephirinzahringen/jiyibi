/**
 * Node 验证用适配器（不参与手机端运行，sw.js 不缓存、app.js 不 import）
 * 用「临时文件 + rename」原子写，模拟每笔即时落盘；
 * 丢弃实例重建 = 模拟 App 被强杀后重启。
 * 行为与 IndexedDbAdapter 对齐，保证测试跑的是同一套业务规则。
 */
import fs from 'node:fs';
import path from 'node:path';
import { StorageAdapter } from './adapter.js';
import { prepareState } from '../core/schema.js';
import { emptyState, makeId, nowIso } from '../core/models.js';

const MAX_ROLLBACKS = 5;

export class FileAdapter extends StorageAdapter {
  constructor(filePath) {
    super();
    this.path = filePath;
    this.rollbackPath = `${filePath}.rollbacks.json`;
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

  _readRollbacks() {
    if (!fs.existsSync(this.rollbackPath)) return [];
    try { return JSON.parse(fs.readFileSync(this.rollbackPath, 'utf8')); }
    catch { return []; }
  }
  _writeRollbacks(rows) {
    const tmp = `${this.rollbackPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(rows, null, 2), 'utf8');
    fs.renameSync(tmp, this.rollbackPath);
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

  /** 与 IndexedDB 一致：只覆盖业务集合 + meta，不动底稿 */
  async replaceAll(state) {
    this._write({
      accounts: state.accounts || [],
      categories: state.categories || [],
      transactions: state.transactions || [],
      recurringRules: state.recurringRules || [],
      meta: state.meta || {}
    });
  }

  async saveRollback(state, reason = '恢复前留底') {
    const record = { id: makeId(), createdAt: nowIso(), reason, state };
    const rows = [record, ...this._readRollbacks()].slice(0, MAX_ROLLBACKS);
    this._writeRollbacks(rows);
    return record.id;
  }

  async listRollbacks() {
    return this._readRollbacks().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async restoreRollback(id) {
    const target = this._readRollbacks().find((r) => r.id === id);
    if (!target) throw new Error('底稿不存在或已被清理');
    const current = await this.dumpAll();
    await this.saveRollback(current, '回滚前留底');
    await this.replaceAll(target.state);
  }

  // ---------- 流水 ----------
  async addTransaction(tx) {
    const s = this._read();
    s.transactions.push(tx);
    this._write(s); // 同步落盘：提交即持久化
  }

  async updateTransaction(id, patch) {
    const s = this._read();
    const i = s.transactions.findIndex((t) => t.id === id);
    if (i >= 0) {
      s.transactions[i] = { ...s.transactions[i], ...patch, id, updatedAt: nowIso() };
      this._write(s);
    }
  }

  softDelete(id, at) { return this.updateTransaction(id, { deletedAt: at }); }
  restoreTransaction(id) { return this.updateTransaction(id, { deletedAt: null }); }

  async hardDeleteTransaction(id) {
    const s = this._read();
    s.transactions = s.transactions.filter((t) => t.id !== id);
    this._write(s);
  }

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
      minMinor = null, maxMinor = null, types = [], includeDeleted = false,
      limit = 0
    } = query;
    const kw = String(keyword).trim().toLowerCase();
    const filtered = this._read().transactions.filter((t) => {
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
    const s = this._read();
    const i = s.accounts.findIndex((a) => a.id === account.id);
    if (i >= 0) s.accounts[i] = account; else s.accounts.push(account);
    this._write(s);
    return account;
  }

  async deleteAccount(id) {
    const s = this._read();
    if (s.transactions.some((t) => t.accountId === id)) {
      const a = s.accounts.find((x) => x.id === id);
      if (a) a.archived = true;
      this._write(s);
      return 'archived';
    }
    s.accounts = s.accounts.filter((a) => a.id !== id);
    this._write(s);
    return 'deleted';
  }

  async saveCategory(category) {
    const s = this._read();
    const i = s.categories.findIndex((c) => c.id === category.id);
    if (i >= 0) s.categories[i] = category; else s.categories.push(category);
    this._write(s);
    return category;
  }

  async deleteCategory(id) {
    const s = this._read();
    s.categories = s.categories.filter((c) => c.id !== id);
    this._write(s);
  }

  async saveRecurringRule(rule) {
    const s = this._read();
    const i = s.recurringRules.findIndex((r) => r.id === rule.id);
    if (i >= 0) s.recurringRules[i] = rule; else s.recurringRules.push(rule);
    this._write(s);
    return rule;
  }

  async deleteRecurringRule(id) {
    const s = this._read();
    s.recurringRules = s.recurringRules.filter((r) => r.id !== id);
    this._write(s);
  }

  async applyRecurringGeneration(newTxs, rules) {
    const s = this._read();
    s.transactions.push(...newTxs);
    for (const r of rules) {
      const i = s.recurringRules.findIndex((x) => x.id === r.id);
      if (i >= 0) s.recurringRules[i] = r; else s.recurringRules.push(r);
    }
    this._write(s); // 一次性原子写
  }

  // ---------- meta ----------
  async getMeta() { return this._read().meta || {}; }

  async setMeta(patch) {
    const s = this._read();
    s.meta = { ...(s.meta || {}), ...patch };
    this._write(s);
  }
}
