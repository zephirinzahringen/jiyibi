/**
 * Repository 契约：UI 只跟这一层打交道，不直接碰存储适配器。
 * 框架阶段：写入方法已通，页面表单与周期账补跑调度器留待下一轮接线。
 */
import { makeTransaction, nowIso } from './models.js';
import { summarize } from './statistics.js';
import {
  buildSnapshot, serializeSnapshot, parseSnapshot,
  restoreSnapshot as restoreCore, toCsv, describeSnapshot
} from './backup.js';
import { dueDatesUntil } from './recurring.js';

export class LedgerRepository {
  constructor(adapter) {
    if (!adapter) throw new Error('LedgerRepository 需要注入 StorageAdapter');
    this.adapter = adapter;
  }

  async init() { return this.adapter.open(); }

  // ---- 元数据 ----
  getMeta() { return this.adapter.getMeta(); }
  setMeta(patch) { return this.adapter.setMeta(patch); }

  // ---- 流水 ----
  async addTransaction(patch) {
    const tx = makeTransaction(patch);
    await this.adapter.addTransaction(tx);
    return tx;
  }
  listTransactions(query = {}) { return this.adapter.listTransactions(query); }
  softDelete(id) { return this.adapter.softDelete(id, nowIso()); }
  purgeExpired(days = 30) { return this.adapter.purgeExpired(new Date(), days); }

  // ---- 统计（口径唯一实现处） ----
  async summarize(opts = {}) {
    const state = await this.adapter.dumpAll();
    return summarize(state, opts);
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
    return { text: toCsv(state), fileName: `记一笔-明细-${new Date().toISOString().slice(0, 10)}.csv` };
  }

  describe(text) { return describeSnapshot(parseSnapshot(text)); }

  async restoreSnapshot(text) { return restoreCore(this.adapter, text); }

  // ---- 周期账 ----
  /**
   * ⬜ 占位：下一轮接 UI 时补全。
   * 计划：取 active 规则 → dueDatesUntil() 拿漏掉的日期 →
   *       用 makeTransaction 生成流水（带 recurringRuleId）→
   *       全部生成完再一次性 adapter.replaceAll / 批量写，避免补跑到一半被杀。
   */
  async generateRecurring(today) {
    const state = await this.adapter.dumpAll();
    const plans = state.recurringRules.map((rule) => ({
      ruleId: rule.id,
      ...dueDatesUntil(rule, today, state.meta.smallMonthPolicy || 'clamp')
    }));
    // TODO(next): 把 plans 展开为流水并持久化；本轮只返回计划，不写库
    return plans;
  }
}
