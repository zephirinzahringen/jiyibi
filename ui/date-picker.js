/**
 * 两段式日期面板（v1.4.0）
 *
 * 为什么不用原生 input[type=date]：
 *   iOS 的滚轮在「滚完年 / 月」时就会触发 change，无法区分中间态与「选完日」。
 *   v1.2.0 在 change 里 blur → 滚年月就把面板收了，选不到日；
 *   v1.3.0 全删 blur → 选完日也不收起。
 *   这里把日期选择完全拿回来：
 *     阶段 1：滚动选年 / 月 → 点「下一步」关掉年月层
 *     阶段 2：日历网格选具体的日 → 点下去**整个面板隐藏**
 *
 * 值仍写回原来的隐藏 input[data-field]，表单读取 / 快照格式一律不变。
 */
import { esc } from './format.js';
import { shortDate } from './tabs.js';
import { localDate } from '../core/models.js';

const ITEM_H = 34;                 // 与 styles.css 的 .date-wheel-item 高度一致
const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

function pad(n) { return String(n).padStart(2, '0'); }
function iso(y, m, d) { return `${y}-${pad(m)}-${pad(d)}`; }

function wheelHtml(kind, values, selected, suffix = '') {
  return `
    <div class="date-wheel" data-wheel="${kind}" aria-label="${kind === 'year' ? '年' : '月'}">
      <div class="date-wheel-items">
        ${values.map((v) => `<div class="date-wheel-item ${v === selected ? 'selected' : ''}" data-value="${v}">${v}${suffix}</div>`).join('')}
      </div>
    </div>`;
}

function readWheel(overlay, kind) {
  const el = overlay.querySelector(`[data-wheel="${kind}"]`);
  const items = [...(el?.querySelectorAll('.date-wheel-item') || [])];
  const idx = Math.min(items.length - 1, Math.max(0, Math.round((el?.scrollTop || 0) / ITEM_H)));
  return Number(items[idx]?.dataset.value);
}

function monthGrid(year, month) {
  const firstWeekday = (new Date(year, month - 1, 1).getDay() + 6) % 7; // 周一开头
  const daysInMonth = new Date(year, month, 0).getDate();
  const cells = [];
  for (let i = 0; i < 42; i++) {
    const dayNum = i - firstWeekday + 1;
    if (dayNum >= 1 && dayNum <= daysInMonth) {
      cells.push({ d: dayNum, inMonth: true, value: iso(year, month, dayNum) });
    } else {
      // 前后月补齐，点了就切到那个月（仍留在阶段 2，不回到年月层）
      const shifted = new Date(year, month - 1, dayNum);
      cells.push({
        d: shifted.getDate(), inMonth: false,
        value: iso(shifted.getFullYear(), shifted.getMonth() + 1, shifted.getDate())
      });
    }
  }
  return cells;
}

function dayStageHtml(year, month, selectedDate) {
  return `
    <div class="date-stage-body">
      <div class="date-stage-head">
        <button type="button" data-pick-action="back">‹ 改年月</button>
        <b>${year} 年 ${month} 月</b>
        <span class="date-stage-spacer"></span>
      </div>
      <div class="date-week">${WEEKDAYS.map((w) => `<span>${w}</span>`).join('')}</div>
      <div class="date-grid">
        ${monthGrid(year, month).map((c) => `
          <button type="button" class="date-cell ${c.inMonth ? '' : 'outside'} ${c.value === selectedDate ? 'selected' : ''}"
            data-pick-action="day" data-value="${esc(c.value)}">${c.d}</button>`).join('')}
      </div>
      <p class="date-tip">点一下日期即完成，整个面板会自动收起</p>
    </div>`;
}

/** 把值写回触发按钮与隐藏 input，并通知调用方同步 ui */
function commit(overlay, trigger, value, onCommit) {
  const hidden = trigger.parentElement?.querySelector('input[type="hidden"][data-field]');
  if (hidden) hidden.value = value;
  const label = shortDate(value) || value;
  trigger.classList.remove('empty');
  trigger.innerHTML = `${esc(label)}<span class="date-caret">▾</span>`;
  close(overlay);
  onCommit?.(value, hidden?.dataset.field || '');
}

function close(overlay) {
  overlay?.remove();
  document.body.classList.remove('date-picker-open');
}

/**
 * @param {HTMLElement} trigger  .date-trigger 按钮
 * @param {{onCommit?:(value:string, field:string)=>void}} opts
 */
export function openDatePicker(trigger, opts = {}) {
  // 已经开着就先关掉，避免重复叠层
  close(document.querySelector('.date-overlay'));

  const hidden = trigger.parentElement?.querySelector('input[type="hidden"][data-field]');
  const current = /^\d{4}-\d{2}-\d{2}$/.test(hidden?.value || '')
    ? hidden.value : localDate();
  const [cy, cm, cd] = current.split('-').map(Number);
  const today = localDate();
  const thisYear = Number(today.slice(0, 4));

  const years = [];
  for (let y = thisYear - 12; y <= thisYear + 12; y++) years.push(y);
  const months = Array.from({ length: 12 }, (_, i) => i + 1);

  const overlay = document.createElement('div');
  overlay.className = 'date-overlay';
  overlay.innerHTML = `
    <div class="date-mask" data-pick-action="cancel"></div>
    <div class="date-sheet" role="dialog" aria-label="选择日期">
      <div class="date-sheet-head">
        <button type="button" data-pick-action="cancel">取消</button>
        <b>选择日期</b>
        <button type="button" data-pick-action="today">今天</button>
      </div>

      <div class="date-stage" data-stage="ym">
        <p class="date-stage-tip">滚动选择年 / 月，然后关掉这一层去选具体的日</p>
        <div class="date-wheels">
          ${wheelHtml('year', years, cy)}
          ${wheelHtml('month', months, cm, ' 月')}
          <div class="date-wheel-center" aria-hidden="true"></div>
        </div>
        <button type="button" class="date-next" data-pick-action="next">下一步：选日 ›</button>
      </div>

      <div class="date-stage" data-stage="day" hidden></div>
    </div>`;

  document.body.appendChild(overlay);
  document.body.classList.add('date-picker-open');

  const state = { year: cy, month: cm, day: cd, selectedDate: current };

  // 让选中项落在中间高亮条上；滚动时同步高亮，避免「中间条」和「加粗项」错位
  requestAnimationFrame(() => {
    const yw = overlay.querySelector('[data-wheel="year"]');
    const mw = overlay.querySelector('[data-wheel="month"]');
    if (yw) yw.scrollTop = years.indexOf(cy) * ITEM_H;
    if (mw) mw.scrollTop = (cm - 1) * ITEM_H;
  });
  overlay.querySelectorAll('.date-wheel').forEach((wheel) => {
    wheel.addEventListener('scroll', () => {
      const items = [...wheel.querySelectorAll('.date-wheel-item')];
      const idx = Math.min(items.length - 1, Math.max(0, Math.round(wheel.scrollTop / ITEM_H)));
      items.forEach((it, i) => it.classList.toggle('selected', i === idx));
    }, { passive: true });
  });

  const showDayStage = () => {
    state.year = readWheel(overlay, 'year') || state.year;
    state.month = readWheel(overlay, 'month') || state.month;
    const ymStage = overlay.querySelector('[data-stage="ym"]');
    const dayStage = overlay.querySelector('[data-stage="day"]');
    ymStage.hidden = true;                       // ★ 关掉年月滚动那一层
    dayStage.hidden = false;                     // ★ 继续选具体的日
    dayStage.innerHTML = dayStageHtml(state.year, state.month, state.selectedDate);
  };

  const rerenderDay = () => {
    const dayStage = overlay.querySelector('[data-stage="day"]');
    if (dayStage && !dayStage.hidden) {
      dayStage.innerHTML = dayStageHtml(state.year, state.month, state.selectedDate);
    }
  };

  overlay.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pick-action]');
    if (!btn) return;
    e.preventDefault();
    const action = btn.dataset.pickAction;

    switch (action) {
      case 'cancel':
        close(overlay);
        break;
      case 'today':
        commit(overlay, trigger, today, opts.onCommit);
        break;
      case 'next':
        showDayStage();
        break;
      case 'back': {
        const ymStage = overlay.querySelector('[data-stage="ym"]');
        const dayStage = overlay.querySelector('[data-stage="day"]');
        dayStage.hidden = true;
        ymStage.hidden = false;
        break;
      }
      case 'day': {
        const value = btn.dataset.value;
        const [y, m] = value.split('-').map(Number);
        if (y === state.year && m === state.month) {
          // ★ 选完具体的日 → 整个面板隐藏
          commit(overlay, trigger, value, opts.onCommit);
        } else {
          // 点到前后月的日期：切月，仍留在选日层
          state.year = y; state.month = m; state.selectedDate = value;
          rerenderDay();
        }
        break;
      }
      default: break;
    }
  });

  return overlay;
}
