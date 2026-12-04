/**
 * 版本与迁移（平台无关）
 * 业务迁移在 State 层做，两个适配器共用同一套逻辑；
 * IndexedDB 的 onupgradeneeded 只负责建物理 store / 索引，见 storage/indexeddb-adapter.js。
 */
import { defaultAccounts, defaultCategories } from './models.js';

export const SCHEMA_VERSION = 1;

/** 物理 store。rollbacks 是本地安全网，不进快照（State 只含前 5 个） */
export const STORES = Object.freeze([
  'accounts', 'categories', 'transactions', 'recurringRules', 'meta', 'rollbacks'
]);

/** 快照 / replaceAll 只覆盖这 4 个业务集合，绝不动 rollbacks */
export const BUSINESS_STORES = Object.freeze([
  'accounts', 'categories', 'transactions', 'recurringRules'
]);

/** IndexedDbAdapter 建库时使用的索引（Web 壳首版查询用 index + 内存过滤） */
export const INDEXES = Object.freeze({
  transactions: ['date', 'accountId', 'categoryId', 'deletedAt'],
  accounts: ['scope'],
  categories: ['type'],
  recurringRules: ['active'],
  rollbacks: ['createdAt']
});

export const DEFAULT_META = Object.freeze({
  schemaVersion: SCHEMA_VERSION,
  lastExportedAt: null,
  lastExportFileName: null,
  smallMonthPolicy: 'clamp',      // 'clamp' 顺延月末 | 'skip' 跳过当月
  includeWorkInStats: false,      // 统计默认排除工作账户
  seeded: false
});

/**
 * 把任意版本的 State 升到 SCHEMA_VERSION。
 * 纯函数：不写库，返回新 state 与已应用的版本号，由适配器在 open() 末尾持久化。
 */
export function migrate(raw) {
  const state = {
    accounts: Array.isArray(raw?.accounts) ? raw.accounts : [],
    categories: Array.isArray(raw?.categories) ? raw.categories : [],
    transactions: Array.isArray(raw?.transactions) ? raw.transactions : [],
    recurringRules: Array.isArray(raw?.recurringRules) ? raw.recurringRules : [],
    meta: { ...(raw?.meta || {}) }
  };
  const from = Number(state.meta.schemaVersion || 0);
  const applied = [];

  if (from < 1) {
    state.meta = { ...DEFAULT_META, ...state.meta };
    state.meta.schemaVersion = 1;
    applied.push(1);
  }

  // 未来版本在此追加：if (from < 2) { ...; applied.push(2); }
  state.meta.schemaVersion = SCHEMA_VERSION;
  return { state, applied, from };
}

/**
 * open() 的统一入口：跑迁移 + 首次播种。
 * 两个适配器都只调这一个函数，保证行为一致。
 */
export function prepareState(raw) {
  const { state, applied } = migrate(raw);
  let seeded = false;
  if (!state.meta.seeded && state.accounts.length === 0 && state.categories.length === 0) {
    state.accounts = defaultAccounts();
    state.categories = defaultCategories();
    state.meta.seeded = true;
    seeded = true;
  }
  return { state, applied, seeded };
}
