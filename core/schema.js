/**
 * 版本与迁移（平台无关）
 * 业务迁移在 State 层做，两个适配器共用同一套逻辑；
 * IndexedDB 的 onupgradeneeded 只负责建物理 store / 索引，见 storage/indexeddb-adapter.js。
 */
import { defaultAccounts, defaultCategories, emojiForCategory } from './models.js';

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
  defaultAccountId: null,         // ★ v1.2.0：记一笔的默认账户
  noteKeywords: [],               // 预留：自定义常用备注词（当前由流水动态学习）
  seeded: false
});

/**
 * 把任意版本的 State 升到 SCHEMA_VERSION。
 * 纯函数：不写库，返回新 state 与已应用的版本号，由适配器在 open() 末尾持久化。
 *
 * 注意：每次 open 都会补齐 DEFAULT_META 里新增的键（不覆盖已有值），
 * 这样以后加设置项不用升 schemaVersion，旧账本也能自动获得新默认值。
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
  const missingKeys = Object.keys(DEFAULT_META).filter((k) => !(k in state.meta));

  state.meta = { ...DEFAULT_META, ...state.meta }; // 补齐新键，保留用户已设的值
  if (from < 1) applied.push(1);

  // 未来版本在此追加：if (from < 2) { ...; applied.push(2); }
  state.meta.schemaVersion = SCHEMA_VERSION;
  return { state, applied, from, metaFilled: missingKeys.length > 0 };
}

/**
 * open() 的统一入口：跑迁移 + 首次播种。
 * 两个适配器都只调这一个函数，保证行为一致。
 * needsWrite 让适配器只在真的有变化时落盘，避免每次启动都整包重写。
 */
export function prepareState(raw) {
  const { state, applied, metaFilled } = migrate(raw);
  let seeded = false;
  let defaultFilled = false;
  let emojiFilled = false;

  // ★ v1.2.0：老账本的分类只有 color 没有 emoji，按名称自动回填，
  // 否则升级后所有分类都会显示成同一个通用标签。
  for (const c of state.categories) {
    if (!c.emoji) {
      c.emoji = emojiForCategory(c.name);
      emojiFilled = true;
    }
  }

  if (!state.meta.seeded && state.accounts.length === 0 && state.categories.length === 0) {
    state.accounts = defaultAccounts();
    state.categories = defaultCategories();
    state.meta.seeded = true;
    // 首次启动就给一个默认账户（现金），进「记一笔」不用每次都选
    state.meta.defaultAccountId = state.accounts.find((a) => a.scope === 'personal')?.id || null;
    seeded = true;
  }

  // 默认账户为空、或指向已删除/已归档账户时，回退到第一个可用个人账户
  const stillValid = state.accounts.some(
    (a) => a.id === state.meta.defaultAccountId && !a.archived
  );
  if (!stillValid) {
    const fallback = state.accounts.find((a) => a.scope === 'personal' && !a.archived)
      || state.accounts.find((a) => !a.archived);
    const next = fallback?.id || null;
    if (next !== state.meta.defaultAccountId) defaultFilled = true;
    state.meta.defaultAccountId = next;
  }

  return {
    state, applied, seeded,
    needsWrite: applied.length > 0 || seeded || metaFilled || defaultFilled || emojiFilled
  };
}
