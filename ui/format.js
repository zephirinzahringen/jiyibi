/** UI 层格式化与转义工具（纯函数，零依赖） */
import { formatMinor } from '../core/models.js';

export function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export const money = (minor) => formatMinor(minor);

/**
 * 带正负号的展示，用于流水列表。
 * ★ v1.5.0：负数支出是「冲减」，等价于把钱加回余额，所以显示 +¥x 而不是 --¥x。
 */
export function signedMoney(tx) {
  const a = tx.amountMinor;
  if (tx.type === 'income') return `+${money(a)}`;
  return a < 0 ? `+${money(-a)}` : `-${money(a)}`;
}

/** 整数分 → input 里的元字符串（不经过浮点乘法） */
export function toYuanInput(minor) {
  const a = Math.abs(minor);
  const s = `${Math.floor(a / 100)}.${String(a % 100).padStart(2, '0')}`;
  return minor < 0 ? `-${s}` : s;
}

export function dateLabel(ymd) {
  const [, m, d] = String(ymd).split('-').map(Number);
  const week = ['日', '一', '二', '三', '四', '五', '六'];
  const dt = new Date(`${ymd}T00:00:00`);
  return `${m}月${d}日 周${week[dt.getDay()]}`;
}

export function weekRange(d = new Date()) {
  const day = (d.getDay() + 6) % 7; // 周一=0
  const mon = new Date(d.getFullYear(), d.getMonth(), d.getDate() - day);
  const sun = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 6);
  const f = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  return { from: f(mon), to: f(sun) };
}

export function yearRange(d = new Date()) {
  const y = d.getFullYear();
  return { from: `${y}-01-01`, to: `${y}-12-31` };
}

/** 按 period 与上/下期偏移取区间 */
export function periodRange(period, offset = 0, d = new Date()) {
  if (period === 'month') {
    const base = new Date(d.getFullYear(), d.getMonth() + offset, 1);
    const y = base.getFullYear(), m = base.getMonth() + 1;
    const last = new Date(y, m, 0).getDate();
    const mm = String(m).padStart(2, '0');
    return { from: `${y}-${mm}-01`, to: `${y}-${mm}-${String(last).padStart(2, '0')}`, label: `${y}年${m}月` };
  }
  if (period === 'week') {
    const shifted = new Date(d.getTime() + offset * 7 * 86400000);
    const r = weekRange(shifted);
    return { ...r, label: `${r.from.slice(5)} ~ ${r.to.slice(5)}` };
  }
  const y = d.getFullYear() + offset;
  return { from: `${y}-01-01`, to: `${y}-12-31`, label: `${y}年` };
}

export const scopeLabel = (s) => (s === 'work' ? '工作' : '个人');
export const typeLabel = (t) => (t === 'income' ? '收入' : '支出');

export const CYCLE_LABEL = {
  monthly: '每月', weekly: '每周', intervalDays: '每隔 N 天', yearly: '每年'
};

export function ruleLabel(rule) {
  const base = CYCLE_LABEL[rule.cycle] || rule.cycle;
  if (rule.cycle === 'monthly') return `每月 ${rule.dayOfMonth ?? '—'} 日`;
  if (rule.cycle === 'weekly') return `每周${['日', '一', '二', '三', '四', '五', '六'][rule.weekday ?? 0]}`;
  if (rule.cycle === 'intervalDays') return `每隔 ${rule.interval ?? 1} 天`;
  if (rule.cycle === 'yearly') return `每年 ${rule.monthOfYear ?? '—'}-${rule.dayOfYear ?? '—'}`;
  return base;
}

/**
 * ★ v1.3.0：从系统 emoji 键盘输入的内容里取「第一个完整字形」，
 * 兼容 ZWJ 组合（👨‍👩‍👧）、变体选择符（☀️）、肤色修饰等。
 * 用户粘贴「🍜 午餐」也只会留下 🍜。
 */
export function firstEmoji(value) {
  const s = String(value ?? '').trim();
  if (!s) return '';
  try {
    if (typeof Intl !== 'undefined' && Intl.Segmenter) {
      return [...new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(s)][0]?.segment || '';
    }
  } catch { /* 老 Safari 回退 */ }
  // 回退：保留 Emoji 变体选择符与零宽连接符，避免把组合 emoji 拆成半个
  const m = s.match(/[\p{Extended_Pictographic}\p{Emoji_Presentation}](?:\uFE0F|\u200D[\p{Extended_Pictographic}\p{Emoji_Presentation}]|\p{Emoji_Modifier})*/u);
  return m ? m[0] : Array.from(s)[0] || '';
}
