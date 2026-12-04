/**
 * 金额四则表达式（纯函数，平台无关）
 *
 * 只支持：数字、+ - * /、括号，以及全角 ＋ － × ÷ （ ） 与千分位逗号。
 * 绝不 eval、绝不 new Function —— 手写 tokenizer + 递归下降解析。
 *
 * 设计取舍：中间结果用 Number 计算，最后统一 round 到「分」再交回 toMinor()，
 * 保证落库永远是整数分；表达式本身不落库，保存时求值一次。
 */
const CHAR_MAP = Object.freeze({
  '＋': '+', '－': '-', '×': '*', '÷': '/',
  '（': '(', '）': ')', '，': ','
});

/** 把用户可能从中文键盘带进来的符号归一化；顺手去掉千分位逗号与空白 */
export function normalizeExpression(raw) {
  const s = String(raw ?? '').trim();
  let out = '';
  for (const ch of s) {
    const mapped = CHAR_MAP[ch] ?? ch;
    if (mapped === ',' || /\s/.test(mapped)) continue;
    out += mapped;
  }
  return out;
}

/** 纯金额串（含可选负号与千分位逗号）走原来的 toMinor，不经过表达式求值 */
export function isPlainAmount(raw) {
  const s = String(raw ?? '').trim();
  return /^-?\d[\d,]*(\.\d{0,2})?$/.test(s);
}

/** 是否含有需要求值的运算符 / 括号（前导负号不算） */
export function hasExpression(raw) {
  const s = normalizeExpression(raw).replace(/^-/, '');
  return /[+\-*/()]/.test(s);
}

function tokenize(s) {
  const tokens = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (/[0-9.]/.test(ch)) {
      let j = i;
      while (j < s.length && /[0-9.]/.test(s[j])) j++;
      const lit = s.slice(i, j);
      if (!/^\d+(\.\d*)?$|^\.\d+$/.test(lit)) {
        throw new Error(`金额表达式里的数字不合法：${lit}`);
      }
      tokens.push({ t: 'num', v: Number(lit) });
      i = j;
      continue;
    }
    if ('+-*/()'.includes(ch)) {
      tokens.push({ t: ch });
      i++;
      continue;
    }
    throw new Error(`金额里不能有「${ch}」，只能用 + - × ÷ 和括号`);
  }
  if (!tokens.length) throw new Error('金额不能为空');
  return tokens;
}

/** 递归下降：expr → term → unary → primary */
function parse(tokens) {
  let pos = 0;
  const peek = () => tokens[pos]?.t;
  const take = () => tokens[pos++];

  function expr() {
    let v = term();
    while (peek() === '+' || peek() === '-') {
      const op = take().t;
      const rhs = term();
      v = op === '+' ? v + rhs : v - rhs;
    }
    return v;
  }
  function term() {
    let v = unary();
    while (peek() === '*' || peek() === '/') {
      const op = take().t;
      const rhs = unary();
      if (op === '/') {
        if (rhs === 0) throw new Error('金额表达式里不能除以 0');
        v = v / rhs;
      } else {
        v = v * rhs;
      }
    }
    return v;
  }
  function unary() {
    const t = peek();
    if (t === '-') { take(); return -unary(); }
    if (t === '+') { take(); return unary(); }
    return primary();
  }
  function primary() {
    const tk = take();
    if (!tk) throw new Error('金额表达式不完整');
    if (tk.t === 'num') return tk.v;
    if (tk.t === '(') {
      const v = expr();
      if (take()?.t !== ')') throw new Error('金额表达式的括号没配对');
      return v;
    }
    throw new Error('金额表达式不完整');
  }

  const value = expr();
  if (pos < tokens.length) throw new Error('金额表达式有多余内容');
  return value;
}

/**
 * 求值并返回**两位小数字符串**，可直接交给 toMinor()。
 * @throws {Error} 语法错误 / 除零 / 结果超出安全范围 / 结果为负
 */
export function evalAmountExpression(raw) {
  const s = normalizeExpression(raw);
  if (!s) throw new Error('金额不能为空');
  // 先挡掉字母、全角数字等非法字符，报错比「格式不合法」更具体
  if (!/^[\d.+\-*/()]+$/.test(s)) {
    const bad = [...s].find((ch) => !/[\d.+\-*/()]/.test(ch)) || '?';
    throw new Error(`金额里不能有「${bad}」，只能用 + - × ÷ 和括号`);
  }
  // 单个数字（可带负号）沿用「最多两位小数」的严格校验，
  // 避免 12.345 这种直接输入被静默四舍五入成 12.35。
  if (!hasExpression(s) && !/^-?\d+(\.\d{0,2})?$/.test(s)) {
    throw new Error('金额格式不合法：最多两位小数（或写成算式）');
  }
  const value = parse(tokenize(s));
  if (!Number.isFinite(value)) throw new Error('金额表达式结果无效');
  const cents = Math.round(value * 100);
  if (!Number.isSafeInteger(cents)) throw new Error('金额超出安全整数范围');
  // ★ v1.5.0：允许负数结果（支出冲减），只拒绝 0。
  // 收入不能为负由 makeTransaction() 按 type 兜底，本层只管算式求值。
  if (cents === 0) throw new Error('金额不能为 0');
  return (cents / 100).toFixed(2);
}

/**
 * 给输入框做实时预览：成功返回 { text, value }，失败返回 { text:'= ?', error }。
 * 纯数字输入返回 null（不显示预览，避免干扰）。
 */
export function previewExpression(raw) {
  if (!hasExpression(raw)) return null;
  try {
    const value = evalAmountExpression(raw);
    const text = value.startsWith('-') ? `= -¥${value.slice(1)}` : `= ¥${value}`;
    return { text, value };
  } catch (err) {
    return { text: '= ?', error: err.message };
  }
}
