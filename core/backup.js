/**
 * 导出 / 恢复（防丢主链路，已实现）
 * - JSON 完整快照：State 即快照 data，读出即导出、导入即恢复，无格式转换
 * - CSV 明细：全量，含工作账户、含软删除记录、含 excludeFromStats
 * - 恢复策略：整包覆盖；覆盖前自动留一份当前库底稿
 */
import { APP_ID, CURRENCY, formatMinor } from './models.js';
import { SCHEMA_VERSION } from './schema.js';

export const SNAPSHOT_FORMAT = 'jiyibi-snapshot';
export const SNAPSHOT_VERSION = 1;

export function buildSnapshot(state, exportedAt = new Date().toISOString()) {
  return {
    format: SNAPSHOT_FORMAT,
    version: SNAPSHOT_VERSION,
    appId: APP_ID,                  // 🔒 导入时校验，防止把别的账本导错
    exportedAt,
    schemaVersion: SCHEMA_VERSION,
    currency: CURRENCY,
    data: {
      accounts: state.accounts || [],
      categories: state.categories || [],
      transactions: state.transactions || [],
      recurringRules: state.recurringRules || [],
      meta: { ...(state.meta || {}) }
    }
  };
}

export function serializeSnapshot(snapshot) {
  return JSON.stringify(snapshot, null, 2);
}

/** 严格校验：格式 / 版本 / appId / 五个集合 */
export function parseSnapshot(input) {
  const snap = typeof input === 'string' ? JSON.parse(input) : input;
  if (snap?.format !== SNAPSHOT_FORMAT) throw new Error('不是「记一笔」快照文件');
  if (snap?.version !== SNAPSHOT_VERSION) {
    throw new Error(`快照版本 ${snap?.version} 不受支持（当前 ${SNAPSHOT_VERSION}）`);
  }
  if (snap?.appId !== APP_ID) {
    throw new Error('appId 不匹配：这份快照属于另一个账本，已拒绝恢复');
  }
  const d = snap.data;
  for (const key of ['accounts', 'categories', 'transactions', 'recurringRules']) {
    if (!Array.isArray(d?.[key])) throw new Error(`快照缺少 ${key} 集合`);
  }
  if (typeof d.meta !== 'object' || d.meta === null) throw new Error('快照缺少 meta');
  return snap;
}

/**
 * 整包覆盖恢复。返回 { rollbackRef, counts }。
 * 调用方拿到 rollbackRef 后应提示用户「恢复前底稿已留在 XXX」。
 */
export async function restoreSnapshot(adapter, snapshotInput) {
  const snap = parseSnapshot(snapshotInput);
  const current = await adapter.dumpAll();
  const rollbackRef = await adapter.saveRollback(current);   // 先留底，再覆盖
  await adapter.replaceAll(snap.data);
  return {
    rollbackRef,
    counts: {
      accounts: snap.data.accounts.length,
      categories: snap.data.categories.length,
      transactions: snap.data.transactions.length,
      recurringRules: snap.data.recurringRules.length
    },
    exportedAt: snap.exportedAt
  };
}

function csvCell(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function yuan(minor) { return (minor / 100).toFixed(2); }

/** CSV 明细：导出范围 = 全量，绝不漏数据 */
export function toCsv(state) {
  const acc = new Map(state.accounts.map((a) => [a.id, a]));
  const cat = new Map(state.categories.map((c) => [c.id, c]));
  const header = [
    'id', 'date', 'type', 'amount_cny', 'account', 'account_scope',
    'category', 'note', 'exclude_from_stats', 'deleted_at',
    'created_at', 'recurring_rule_id'
  ];
  const rows = state.transactions.map((t) => [
    t.id, t.date, t.type, yuan(t.amountMinor),
    acc.get(t.accountId)?.name || '(账户已删除)',
    acc.get(t.accountId)?.scope || '',
    cat.get(t.categoryId)?.name || '未分类',
    t.note || '', t.excludeFromStats ? 1 : 0,
    t.deletedAt || '', t.createdAt || '', t.recurringRuleId || ''
  ]);
  return '\uFEFF' + [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
}

/** 人类可读的快照摘要，用于恢复前的确认文案 */
export function describeSnapshot(snap) {
  const d = snap.data;
  return `${snap.exportedAt.slice(0, 10)} 导出 · ${d.transactions.length} 笔流水 · ` +
    `${d.accounts.length} 个账户 · ${formatMinor(
      d.transactions.filter((t) => !t.deletedAt).reduce((s, t) => s + t.amountMinor, 0)
    )} 流水合计`;
}
