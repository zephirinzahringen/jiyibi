/**
 * 核心层：实体、金额工具、默认数据
 * ⚠️ 本文件不得 import 任何浏览器 / Node 专有 API。
 */

export const APP_ID = 'com.jiyibi.personal';   // 🔒 定了不改，写入快照并做导入校验
export const APP_NAME = '记一笔';
export const CURRENCY = 'CNY';

export const SCOPE = Object.freeze({ personal: 'personal', work: 'work' });
export const TX_TYPE = Object.freeze({ expense: 'expense', income: 'income' }); // 无转账
export const ACCOUNT_TYPES = Object.freeze([
  'cash', 'bank', 'alipay', 'wechat', 'credit', 'other'
]);

/** 分类图标：用 emoji 取代纯色块，设置页可直接挑选 */
export const CATEGORY_EMOJIS = Object.freeze([
  '🍜', '🍚', '☕', '🍎', '🚌', '🚕', '⛽', '✈️',
  '🛍️', '👕', '🏠', '🎮', '🎬', '💊', '📚', '🎁',
  '📦', '💰', '🎉', '📈', '🧰', '✨', '🐱', '📱',
  '💳', '🧾', '🏦', '🧧', '💼', '🏷️'
]);

export const EMOJI_LABELS = Object.freeze({
  '🍜': '餐饮', '🍚': '主食', '☕': '咖啡', '🍎': '水果',
  '🚌': '公交', '🚕': '打车', '⛽': '加油', '✈️': '旅行',
  '🛍️': '购物', '👕': '衣物', '🏠': '居住', '🎮': '娱乐',
  '🎬': '影音', '💊': '医疗', '📚': '教育', '🎁': '人情',
  '📦': '其他', '💰': '工资', '🎉': '奖金', '📈': '理财',
  '🧰': '兼职', '✨': '其他收入', '🐱': '宠物', '📱': '话费',
  '💳': '信用卡', '🧾': '账单', '🏦': '银行', '🧧': '红包',
  '💼': '工作', '🏷️': '标签'
});

/** 旧账本/旧快照里的分类没有 emoji 时，按名称认领一个默认图标 */
const EMOJI_BY_NAME = new Map(
  defaultCategories().map((c) => [c.name, c.emoji])
);
export function emojiForCategory(name) {
  return EMOJI_BY_NAME.get(String(name || '').trim()) || '🏷️';
}

/**
 * ★ v1.5.1：「未分类」在筛选面板里的虚拟 id。
 * 列表里显示「未分类」的流水分两种：没选分类（categoryId 为空），
 * 或分类后来被删了（categoryId 指向不存在的分类）。两者都归到这个键下。
 * 它只参与 UI 筛选，不写进流水、不进快照 / CSV。
 */
export const UNCATEGORIZED_ID = '__uncategorized__';

/** 把一笔流水映射到筛选键；validCatIds 是当前存在的分类 id 集合 */
export function categoryFilterKey(tx, validCatIds) {
  if (!tx?.categoryId) return UNCATEGORIZED_ID;
  if (validCatIds && !validCatIds.has(tx.categoryId)) return UNCATEGORIZED_ID;
  return tx.categoryId;
}

/** 金额：字符串 → 整数「分」，全程不经过浮点乘法 */
export function toMinor(input) {
  const s = String(input).trim().replace(/,/g, '');
  if (!/^-?\d+(\.\d{0,2})?$/.test(s)) {
    throw new Error(`金额格式不合法：${input}`);
  }
  const neg = s.startsWith('-');
  const [int, frac = ''] = s.replace('-', '').split('.');
  const cents = Number((frac + '00').slice(0, 2));
  const minor = Number(int) * 100 + cents;
  if (!Number.isSafeInteger(minor)) throw new Error('金额超出安全整数范围');
  return neg ? -minor : minor;
}

/** 整数「分」 → 展示字符串 */
export function formatMinor(minor) {
  const neg = minor < 0;
  const a = Math.abs(minor);
  const yuan = Math.floor(a / 100).toLocaleString('zh-CN');
  return `${neg ? '-' : ''}¥${yuan}.${String(a % 100).padStart(2, '0')}`;
}

export function makeId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function nowIso() { return new Date().toISOString(); }

/** 本地日历日 YYYY-MM-DD（时区跟随系统，统计按自然日/自然月） */
export function localDate(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function makeAccount(patch = {}) {
  return {
    id: makeId(),
    name: '新账户',
    type: 'cash',
    scope: SCOPE.personal,
    initialBalanceMinor: 0,
    currency: CURRENCY,
    icon: 'wallet',
    color: '#3b7cff',
    sortOrder: 0,
    archived: false,
    ...patch
  };
}

export function makeCategory(patch = {}) {
  return {
    id: makeId(),
    name: '未分类',
    parentId: null,
    type: TX_TYPE.expense,
    icon: 'tag',
    emoji: '🏷️',          // ★ v1.2.0：显示用 emoji
    color: '#8a8d98',     // 保留字段以兼容旧快照，界面不再使用
    sortOrder: 0,
    isDefault: false,
    ...patch
  };
}

/**
 * 流水。amountMinor 为整数分，方向由 type 表达。
 * ★ v1.5.0：支出允许**负数**，语义是「冲减支出」（退款 / 报销 / 记错后对冲），
 *   统计里直接累加负值、余额里按 -amountMinor 变成正数，无需新增流水类型。
 *   收入仍必须为正；0 一律拒绝（没有意义）。
 * deletedAt 非空 = 软删除；excludeFromStats = 账户间搬钱的对冲标记。
 * v1.2.0 起「记一笔」页不再暴露 excludeFromStats 开关，字段保留以兼容旧数据。
 */
export function makeTransaction(patch = {}) {
  const tx = {
    id: makeId(),
    type: TX_TYPE.expense,
    amountMinor: 0,
    currency: CURRENCY,
    date: localDate(),
    accountId: '',
    categoryId: null,
    note: '',
    excludeFromStats: false,
    recurringRuleId: null,
    createdAt: nowIso(),
    updatedAt: null,
    deletedAt: null,
    ...patch
  };
  if (![TX_TYPE.expense, TX_TYPE.income].includes(tx.type)) {
    throw new Error('type 只能是 expense / income');
  }
  if (!Number.isSafeInteger(tx.amountMinor) || tx.amountMinor === 0) {
    throw new Error('amountMinor 必须是非零整数（单位：分）');
  }
  if (tx.type === TX_TYPE.income && tx.amountMinor < 0) {
    throw new Error('收入金额不能为负；冲减请记成负数支出');
  }
  if (!tx.accountId) throw new Error('accountId 必填');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tx.date)) throw new Error('date 必须是 YYYY-MM-DD');
  return tx;
}

/** 首次启动播种：默认分类 + 三个个人账户 + 一个工作账户（均可改名/删除） */
export function defaultCategories() {
  const expense = [
    ['餐饮', '🍜'], ['交通', '🚌'], ['购物', '🛍️'], ['居住', '🏠'],
    ['娱乐', '🎮'], ['医疗', '💊'], ['教育', '📚'], ['人情', '🎁'], ['其他', '📦']
  ];
  const income = [
    ['工资', '💰'], ['奖金', '🎉'], ['理财', '📈'], ['兼职', '🧰'], ['其他收入', '✨']
  ];
  return [
    ...expense.map(([name, emoji], i) =>
      makeCategory({ name, emoji, type: TX_TYPE.expense, sortOrder: i, isDefault: true })),
    ...income.map(([name, emoji], i) =>
      makeCategory({ name, emoji, type: TX_TYPE.income, sortOrder: 100 + i, isDefault: true }))
  ];
}

export function defaultAccounts() {
  return [
    makeAccount({ name: '现金', type: 'cash', icon: 'banknote', color: '#f0a63c', sortOrder: 0 }),
    makeAccount({ name: '微信支付', type: 'wechat', icon: 'message', color: '#2fae76', sortOrder: 1 }),
    makeAccount({ name: '银行卡', type: 'bank', icon: 'card', color: '#3b7cff', sortOrder: 2 }),
    makeAccount({ name: '工作', type: 'other', scope: SCOPE.work, icon: 'briefcase', color: '#8a7cf0', sortOrder: 100 })
  ];
}

export function emptyState() {
  return {
    accounts: [],
    categories: [],
    transactions: [],
    recurringRules: [],
    meta: {}
  };
}
