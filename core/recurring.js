/**
 * 周期账：选项清单 + 到期计算 + 启动补跑（已实现，纯函数）
 * 🔒 语义：到期自动生成流水 + 启动时补跑漏掉的日子；不做推送、不依赖后台唤醒。
 *
 * 选项（见需求表 4.1）：
 *   cycle      monthly | weekly | intervalDays | yearly
 *   interval   每月/每周/每隔 N 天/每 N 年
 *   dayOfMonth / weekday(0=周日) / monthOfYear+dayOfYear
 *   smallMonthPolicy  clamp 顺延月末（默认）| skip 跳过当月
 *   endType    never | untilDate | count
 */

export const CYCLE = Object.freeze({
  monthly: 'monthly',
  weekly: 'weekly',
  intervalDays: 'intervalDays',
  yearly: 'yearly'
});
export const SMALL_MONTH = Object.freeze({ clamp: 'clamp', skip: 'skip' });
export const END_TYPE = Object.freeze({ never: 'never', untilDate: 'untilDate', count: 'count' });

const pad = (n) => String(n).padStart(2, '0');
const parseYMD = (s) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};
const formatYMD = (d) => d.toISOString().slice(0, 10);
const addDays = (d, n) => new Date(d.getTime() + n * 86400000);
const daysInMonth = (y, m1to12) => new Date(Date.UTC(y, m1to12, 0)).getUTCDate();

export function makeRecurringRule(patch = {}) {
  return {
    id: null,                 // 由 models.makeId() 注入，避免此文件依赖平台随机源
    type: 'expense',
    amountMinor: 0,
    accountId: '',
    categoryId: null,
    note: '',
    cycle: CYCLE.monthly,
    interval: 1,
    anchorDate: null,
    dayOfMonth: null,
    weekday: null,
    monthOfYear: null,
    dayOfYear: null,
    endType: END_TYPE.never,
    untilDate: null,
    totalCount: null,
    generatedCount: 0,
    nextDueAt: null,
    lastGeneratedAt: null,
    active: true,
    ...patch,
    nextDueAt: patch.nextDueAt ?? patch.anchorDate ?? null
  };
}

/** 给定「本次到期日」，返回「下一次到期日」 */
export function advance(rule, due, policy = SMALL_MONTH.clamp) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) throw new Error('due 必须是 YYYY-MM-DD');
  const base = parseYMD(due);
  const step = Math.max(1, Number(rule.interval) || 1);

  switch (rule.cycle) {
    case CYCLE.intervalDays:
      return formatYMD(addDays(base, step));

    case CYCLE.weekly: {
      const target = Number(rule.weekday ?? 0); // 0=周日 … 6=周六
      let d = addDays(base, 1);
      for (let i = 0; i < 7 && d.getUTCDay() !== target; i++) d = addDays(d, 1);
      return formatYMD(addDays(d, (step - 1) * 7));
    }

    case CYCLE.monthly: {
      const anchor = rule.anchorDate ? parseYMD(rule.anchorDate) : base;
      const day = Number(rule.dayOfMonth ?? anchor.getUTCDate());
      let idx = base.getUTCFullYear() * 12 + base.getUTCMonth() + step; // 0-based 月序号
      for (let i = 0; i < 24; i++) {
        const y = Math.floor(idx / 12);
        const m = (idx % 12) + 1;
        const dim = daysInMonth(y, m);
        if (day <= dim) return `${y}-${pad(m)}-${pad(day)}`;
        if (policy === SMALL_MONTH.clamp) return `${y}-${pad(m)}-${pad(dim)}`;
        idx += step; // skip：本月装不下，跳到下一个周期月
      }
      throw new Error('monthly 到期计算超过 24 个周期，请检查规则');
    }

    case CYCLE.yearly: {
      const anchor = rule.anchorDate ? parseYMD(rule.anchorDate) : base;
      const m = Number(rule.monthOfYear ?? anchor.getUTCMonth() + 1);
      const d = Number(rule.dayOfYear ?? anchor.getUTCDate());
      const y0 = base.getUTCFullYear() + step;
      for (let i = 0; i < 24; i++) {
        const y = y0 + i * step;
        const dim = daysInMonth(y, m);
        if (d <= dim) return `${y}-${pad(m)}-${pad(d)}`;
        if (policy === SMALL_MONTH.clamp) return `${y}-${pad(m)}-${pad(dim)}`;
      }
      throw new Error('yearly 到期计算超过 24 个周期，请检查规则');
    }

    default:
      throw new Error(`未知周期类型：${rule.cycle}`);
  }
}

export function isEnded(rule, generatedCount = rule.generatedCount || 0) {
  if (rule.endType === END_TYPE.untilDate && rule.untilDate) {
    return (rule.nextDueAt || '') > rule.untilDate;
  }
  if (rule.endType === END_TYPE.count && Number.isFinite(rule.totalCount)) {
    return generatedCount >= rule.totalCount;
  }
  return false;
}

/**
 * 启动补跑：算出所有「<= 今天」的漏掉到期日。
 * 纯函数，不写库；调用方拿到 dueDates 后一次性生成流水并持久化。
 */
export function dueDatesUntil(rule, today, policy = SMALL_MONTH.clamp, max = 500) {
  const out = [];
  if (!rule.active || !rule.nextDueAt) return { dueDates: out, nextDueAt: rule.nextDueAt };
  let due = rule.nextDueAt;
  let generated = rule.generatedCount || 0;
  while (due <= today && out.length < max) {
    if (isEnded({ ...rule, nextDueAt: due }, generated)) break;
    out.push(due);
    generated += 1;
    due = advance(rule, due, policy);
  }
  return { dueDates: out, nextDueAt: due, generatedCount: generated };
}
