/**
 * 四个 Tab 的真实页面。
 * 所有写入都通过 ctx.repo 走 Repository → StorageAdapter，事务成功后由 app.js 重绘。
 * 本文件只产出 HTML 与读表单，不做任何业务判断、不碰 IndexedDB。
 */
import { esc, money, signedMoney, dateLabel, periodRange, scopeLabel, typeLabel, ruleLabel, CYCLE_LABEL, toYuanInput } from './format.js';
import { donutChart, trendChart } from './charts.js';
import {
  SCOPE, TX_TYPE, ACCOUNT_TYPES, emojiForCategory, localDate, toMinor,
  UNCATEGORIZED_ID, categoryFilterKey
} from '../core/models.js';
import { CYCLE, END_TYPE } from '../core/recurring.js';
import { evalAmountExpression, isPlainAmount } from '../core/amount-expr.js';

export const TABS = [
  { key: 'home', label: '首页', icon: '◉' },
  { key: 'add', label: '记一笔', icon: '＋' },
  { key: 'stats', label: '统计', icon: '◔' },
  { key: 'settings', label: '设置', icon: '⚙' }
];

const head = (title, desc) => `
  <header class="page-head"><h1>${title}</h1><p>${desc}</p></header>`;

const accountTypesLabel = {
  cash: '现金', bank: '银行卡', alipay: '支付宝', wechat: '微信支付', credit: '信用卡', other: '其他'
};

function nameMaps(state) {
  return {
    acc: new Map(state.accounts.map((a) => [a.id, a])),
    cat: new Map(state.categories.map((c) => [c.id, c]))
  };
}

/** ★ 分类图标改为 emoji；旧数据没有 emoji 时按名称认领默认图标 */
function catBadge(cat) {
  const emoji = cat?.emoji || emojiForCategory(cat?.name);
  return `<span class="tx-icon" aria-hidden="true">${esc(emoji)}</span>`;
}

/** 工作账户筛选标签：名字里已含「工作」就不再重复加后缀 */
function accountOptionLabel(a) {
  return a.scope === SCOPE.work && !String(a.name).includes('工作')
    ? `${a.name}（工作）`
    : a.name;
}

/**
 * ★ v1.4.0 日期字段：隐藏 input 存值（表单读取逻辑不变）+ 可见按钮触发自定义面板。
 * 原生 input[type=date] 在 iOS 上无法区分「滚完年/月」与「选完日」，
 * 换成自己的两段式面板后完全可控：年月滚完关掉那一层 → 继续选日 → 选完日整个面板隐藏。
 */
export function shortDate(v) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v || '')) return '';
  const [y, m, d] = v.split('-').map(Number);
  const now = new Date().getFullYear();
  return y === now ? `${m}月${d}日` : `${y}/${m}/${d}`;
}

function dateField(field, value, placeholder = '选日期') {
  const v = /^\d{4}-\d{2}-\d{2}$/.test(value || '') ? value : '';
  const text = v ? shortDate(v) : placeholder;
  const cls = v ? 'date-trigger' : 'date-trigger empty';
  return `<input type="hidden" data-field="${esc(field)}" value="${esc(v)}">
    <button type="button" class="${cls}" data-action="open-date-picker"
      aria-label="选择日期">${esc(text)}<span class="date-caret">▾</span></button>`;
}

/** 流水列表（首页与筛选结果共用，可单独重绘以保住搜索框焦点） */
export function renderTxList(ctx) {
  const { txs, state } = ctx;
  const { acc, cat } = nameMaps(state);
  if (!txs.length) {
    return `<div class="empty">
      <div class="empty-ico">◇</div>
      <p>这里还没有流水</p>
      <small>点上面的「记一笔」开始，或换个筛选条件</small>
    </div>`;
  }
  let lastDate = '';
  return txs.map((t) => {
    const a = acc.get(t.accountId);
    const c = cat.get(t.categoryId);
    const group = t.date !== lastDate
      ? `<div class="tx-date">${esc(dateLabel(t.date))}</div>` : '';
    lastDate = t.date;
    const workTag = a?.scope === SCOPE.work ? `<span class="mini-tag">工作</span>` : '';
    const exTag = t.excludeFromStats ? `<span class="mini-tag">不计入</span>` : '';
    // 负数支出 = 冲减，视觉上按「加回」处理，避免红色 +¥ 的别扭组合
    const cls = (t.type === TX_TYPE.income || t.amountMinor < 0) ? 'income' : 'expense';
    return `${group}
      <button type="button" class="tx-row" data-action="edit-tx" data-id="${esc(t.id)}">
        ${catBadge(c)}
        <span class="tx-main">
          <b>${esc(c?.name || '未分类')} ${workTag}${exTag}</b>
          <small>${esc(t.note || a?.name || '')}${a ? ` · ${esc(a.name)}` : ''}</small>
        </span>
        <span class="tx-amt ${cls}">${signedMoney(t)}</span>
        <span class="chev">›</span>
      </button>`;
  }).join('');
}

function filterPanel(ctx) {
  const { ui, state } = ctx;
  // 收起时返回空：搜索栏右侧已经有一个「筛选」按钮，不要再渲染第二个
  if (!ui.showFilters) return '';
  const f = ui.filters;
  // ★ 按「支出在前、收入在后 + sortOrder」稳定排序。
  // IndexedDB getAll() 按主键（随机 UUID）返回，不排序的话每次打开顺序都变，
  // 新增分类也会混在中间，看起来就像「筛不到那个分类」。
  const sortedCats = [...state.categories].sort((a, b) => {
    const t = (a.type === b.type) ? 0 : (a.type === 'expense' ? -1 : 1);
    return t || (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0);
  });
  const selectedCats = f.categoryIds || [];
  const catChips = sortedCats.map((c) => {
    const on = selectedCats.includes(c.id);
    return `<button type="button" class="chip ${on ? 'on' : ''}" data-action="toggle-cat-filter" data-id="${esc(c.id)}">${esc(c.emoji || emojiForCategory(c.name))} ${esc(c.name)}</button>`;
  }).join('');
  // ★ v1.5.1：列表里显示「未分类」的流水（没选分类，或分类被删）此前没有对应 chip，
  //   面板里根本点不到，自然筛不出来。这里补一个虚拟选项，排在真实分类最后。
  //   显示条件用**全量流水**判断，不受当前筛选影响；已经选中时也强制保留，
  //   否则用户改完分类后 chip 消失、却仍带着筛选条件，会陷入「空列表且没法取消」。
  const validCatIds = new Set(state.categories.map((c) => c.id));
  const hasUncategorized = (state.transactions || []).some(
    (t) => !t.deletedAt && categoryFilterKey(t, validCatIds) === UNCATEGORIZED_ID
  );
  const uncatOn = selectedCats.includes(UNCATEGORIZED_ID);
  const uncatChip = (hasUncategorized || uncatOn)
    ? `<button type="button" class="chip uncat ${uncatOn ? 'on' : ''}" data-action="toggle-cat-filter" data-id="${esc(UNCATEGORIZED_ID)}" title="没选分类，或分类已被删除的流水">🏷️ 未分类</button>`
    : '';
  return `
    <div class="filter-panel">
      <div class="field-row">
        <label>起始 ${dateField('from', f.from)}</label>
        <label>结束 ${dateField('to', f.to)}</label>
      </div>
      <div class="field-row">
        <label>类型
          <select data-field="types">
            <option value="" ${f.types === '' ? 'selected' : ''}>全部</option>
            <option value="expense" ${f.types === 'expense' ? 'selected' : ''}>支出</option>
            <option value="income" ${f.types === 'income' ? 'selected' : ''}>收入</option>
          </select>
        </label>
        <label>账户
          <select data-field="accountIds">
            <option value="">全部账户</option>
            ${state.accounts.map((a) => `<option value="${esc(a.id)}" ${f.accountIds === a.id ? 'selected' : ''}>${esc(accountOptionLabel(a))}</option>`).join('')}
          </select>
        </label>
      </div>
      <div class="field-row">
        <label>最低金额（元） <input type="text" inputmode="decimal" data-field="minYuan" value="${esc(f.minYuan)}" placeholder="不限"></label>
        <label>最高金额（元） <input type="text" inputmode="decimal" data-field="maxYuan" value="${esc(f.maxYuan)}" placeholder="不限"></label>
      </div>
      <div class="chips">${catChips}${uncatChip}</div>
      <div class="btn-row">
        <button type="button" class="ghost-btn" data-action="apply-filters">应用筛选</button>
        <button type="button" class="ghost-btn" data-action="clear-filters">清除</button>
      </div>
    </div>`;
}

function home(ctx) {
  const { summary, ui } = ctx;
  const exportTip = ctx.exportDays === null
    ? '尚未导出过快照 · 建议现在导一份'
    : `距上次导出 ${ctx.exportDays} 天${ctx.exportDays >= 7 ? ' · 建议今天导一份' : ''}`;
  return `
    ${head('记一笔', '数据只在这台手机里 · 全离线可用')}
    <div class="hero">
      <div class="label">本月结余 · ${esc(summary.from.slice(5))} ~ ${esc(summary.to.slice(5))}</div>
      <div class="amount ${summary.netMinor < 0 ? 'expense' : ''}">${money(summary.netMinor)}</div>
      <div class="row">
        <div><span>支出</span><b class="expense">${money(summary.expenseMinor)}</b></div>
        <div><span>收入</span><b class="income">${money(summary.incomeMinor)}</b></div>
      </div>
    </div>
    <button class="big-add" type="button" data-action="go-add">＋　记一笔</button>

    <div class="search-bar">
      <input type="search" data-field="keyword" value="${esc(ui.keyword)}" placeholder="搜备注或分类名…" autocomplete="off">
      <button type="button" class="ghost-btn" data-action="toggle-filters">筛选</button>
    </div>
    ${filterPanel(ctx)}

    <div class="list-head"><span>流水</span><small>${ctx.txs.length} 笔</small></div>
    <div id="tx-list" class="tx-list">${renderTxList(ctx)}</div>

    <div class="card backup-nudge">
      <h2>备份状态</h2>
      <p>${exportTip}</p>
      <p>纯本地 + 手动导出，没有自动兜底。去「设置」导出一份 JSON 存到「文件」App 最稳妥。</p>
    </div>
    ${ctx.initError ? `<div class="card"><h2>存储初始化异常</h2><p>${esc(ctx.initError)}</p></div>` : ''}
  `;
}

/** ★ v1.2.0：去掉标题与冗余说明，全部塞进一张白卡片，尽量一屏 */
function add(ctx) {
  const { ui, state } = ctx;
  const f = ui.form;
  const editing = Boolean(ui.editingId);
  const type = f.type || TX_TYPE.expense;
  const cats = state.categories.filter((c) => c.type === type).sort((a, b) => a.sortOrder - b.sortOrder);
  const personal = state.accounts.filter((a) => a.scope === SCOPE.personal && !a.archived);
  const work = state.accounts.filter((a) => a.scope === SCOPE.work && !a.archived);

  const chips = cats.map((c) => `
    <button type="button" class="chip ${f.categoryId === c.id ? 'on' : ''}"
      data-action="set-category" data-id="${esc(c.id)}">${esc(c.emoji || emojiForCategory(c.name))} ${esc(c.name)}</button>`).join('');

  const opt = (a) => `<option value="${esc(a.id)}" ${f.accountId === a.id ? 'selected' : ''}>${esc(a.name)}</option>`;
  const noteWords = new Set(String(f.note || '').split(/[\s,，]+/).map((x) => x.trim()).filter(Boolean));
  const keywords = (ctx.noteKeywords || []).map((w) => `
    <button type="button" class="chip tiny ${noteWords.has(w) ? 'on' : ''}"
      data-action="append-note" data-value="${esc(w)}">${esc(w)}</button>`).join('');

  return `
    <h1 class="form-title">记一笔</h1>
    <div class="add-card">
      <div class="segment">
        <button type="button" class="${type === 'expense' ? 'on' : ''}" data-action="set-type" data-value="expense">支出</button>
        <button type="button" class="${type === 'income' ? 'on' : ''}" data-action="set-type" data-value="income">收入</button>
      </div>

      <div class="amount-line">
        <div class="amount-box">
          <span class="cny">¥</span>
          <input type="text" inputmode="decimal" data-field="amount" value="${esc(f.amount ?? '')}"
            placeholder="0.00" autocomplete="off" aria-label="金额">
          <span class="calc-preview" data-calc-preview hidden></span>
        </div>
        <button type="button" class="repeat-btn" data-action="repeat-last" title="重复上一笔">
          <span class="repeat-ico">⟳</span><span>重复上一笔</span>
        </button>
      </div>

      <div class="calc-keys" aria-label="金额四则运算">
        ${[['+', '＋'], ['-', '－'], ['*', '×'], ['/', '÷'], ['(', '('], [')', ')']].map(([v, label]) =>
          `<button type="button" data-action="calc-key" data-value="${esc(v)}">${esc(label)}</button>`).join('')}
        <button type="button" class="calc-eq" data-action="calc-equals">＝</button>
        <span class="calc-hint">可直接输入算式，如 12+3×2</span>
      </div>

      <div class="sec-label">分类</div>
      <div class="chips compact">${chips || '<small class="muted">还没有分类，去设置里加一个</small>'}</div>

      <div class="field-row tight">
        <label>账户
          <select data-field="accountId">
            <option value="">请选择账户</option>
            <optgroup label="个人">${personal.map(opt).join('')}</optgroup>
            ${work.length ? `<optgroup label="工作">${work.map(opt).join('')}</optgroup>` : ''}
          </select>
        </label>
        <label>日期 ${dateField('date', f.date || localDate())}</label>
      </div>

      <div class="sec-label">备注</div>
      <input type="text" class="note-input" data-field="note" value="${esc(f.note ?? '')}" placeholder="选填，方便以后搜" autocomplete="off">
      ${keywords ? `<div class="chips note-chips">${keywords}</div>` : ''}
    </div>

    <button class="big-add save-btn" type="button" data-action="save-tx">${editing ? '保存修改' : '保存'}</button>
    ${editing
      ? `<div class="btn-row">
           <button type="button" class="ghost-btn" data-action="cancel-edit">取消编辑</button>
           <button type="button" class="danger-btn" data-action="delete-tx">删除这笔</button>
         </div>`
      : ''}
  `;
}

function stats(ctx) {
  const { ui, summary } = ctx;
  const r = periodRange(ui.period, ui.offset);
  const includeWork = ui.includeWork;
  // ★ v1.3.0：收入与支出彻底分开。环形图、分类明细跟随这里切换；
  // 数据层 summarize() 也已把两类分组拆开累计，不再混在同一个 Map 里。
  const statType = ui.statType === 'income' ? 'income' : 'expense';
  const isIncome = statType === 'income';
  const typeCn = isIncome ? '收入' : '支出';
  const catRows = isIncome ? (summary.byCategoryIncome || []) : (summary.byCategory || []);
  const catTotal = isIncome ? summary.incomeMinor : summary.expenseMinor;

  return `
    ${head('统计', '默认排除工作账户 · 口径只实现一处')}

    <div class="segment three">
      ${[['month', '月'], ['week', '周'], ['year', '年']].map(([k, l]) =>
        `<button type="button" class="${ui.period === k ? 'on' : ''}" data-action="set-period" data-value="${k}">${l}</button>`).join('')}
    </div>

    <div class="period-nav">
      <button type="button" class="ghost-btn" data-action="period-prev">‹ 上期</button>
      <b>${esc(r.label)}</b>
      <button type="button" class="ghost-btn" data-action="period-next" ${ui.offset >= 0 ? 'disabled' : ''}>下期 ›</button>
    </div>

    <div class="segment type-switch">
      <button type="button" class="${!isIncome ? 'on' : ''}" data-action="set-stat-type" data-value="expense">支出 ${money(summary.expenseMinor)}</button>
      <button type="button" class="${isIncome ? 'on' : ''}" data-action="set-stat-type" data-value="income">收入 ${money(summary.incomeMinor)}</button>
    </div>

    <div class="switch-row compact" data-action="toggle-work" role="button" tabindex="0">
      <span><b>包含工作账户</b><small>关闭时只统计个人账户（默认）</small></span>
      <input type="checkbox" data-field="includeWork" ${includeWork ? 'checked' : ''} tabindex="-1" style="pointer-events:none">
      <i></i>
    </div>

    <div class="hero">
      <div class="label">本期结余${includeWork ? '（含工作）' : ''}</div>
      <div class="amount ${summary.netMinor < 0 ? 'expense' : ''}">${money(summary.netMinor)}</div>
      <div class="row">
        <div><span>支出</span><b class="expense">${money(summary.expenseMinor)}</b></div>
        <div><span>收入</span><b class="income">${money(summary.incomeMinor)}</b></div>
      </div>
    </div>

    <div class="card">
      <h2>分类占比 · ${typeCn}</h2>
      ${donutChart(catRows, catTotal)}
      <p class="hint">只统计「${typeCn}」流水的分类，合计 ${money(catTotal)}${isIncome ? '' : '（净额，负数支出会冲减）'}。</p>
    </div>
    <div class="card"><h2>收支趋势</h2>${trendChart(summary.trend)}
      <p class="hint">红线为支出、绿线为收入，两条线独立绘制。</p>
    </div>

    <div class="card">
      <h2>账户余额</h2>
      ${summary.balances.length ? summary.balances.map((b) => `
        <div class="bal-row">
          <span>${esc(b.name)} <span class="mini-tag">${scopeLabel(b.scope)}</span></span>
          <b class="${b.balanceMinor < 0 ? 'expense' : ''}">${money(b.balanceMinor)}</b>
        </div>`).join('')
        : '<p>本期没有账户数据</p>'}
      <p class="hint">余额 = 初始余额 + 全部有效流水实时累加，不落库字段。</p>
    </div>

    <div class="card">
      <h2>分类明细 · ${typeCn}</h2>
      ${catRows.length ? catRows.map((c) => `
        <div class="bal-row"><span>${esc(c.name)}</span><b>${money(c.amountMinor)}</b></div>`).join('')
        : `<p>本期没有${typeCn}记录</p>`}
      <p class="hint">共 ${summary.count} 笔有效流水 · ${esc(summary.from)} ~ ${esc(summary.to)}</p>
    </div>
  `;
}

function accountSection(ctx) {
  const { state } = ctx;
  const defaultId = state.meta?.defaultAccountId;
  const rows = [...state.accounts].sort((a, b) => a.sortOrder - b.sortOrder).map((a) => `
    <div class="edit-row" data-account-row="${esc(a.id)}">
      <input type="text" data-field="name" value="${esc(a.name)}" aria-label="账户名">
      <select data-field="scope">
        <option value="personal" ${a.scope === 'personal' ? 'selected' : ''}>个人</option>
        <option value="work" ${a.scope === 'work' ? 'selected' : ''}>工作</option>
      </select>
      <select data-field="type">
        ${ACCOUNT_TYPES.map((t) => `<option value="${t}" ${a.type === t ? 'selected' : ''}>${accountTypesLabel[t]}</option>`).join('')}
      </select>
      <input type="number" data-field="initialBalanceYuan" value="${esc(toYuanInput(a.initialBalanceMinor || 0))}" step="0.01" aria-label="初始余额">
      <button type="button" class="mini-btn" data-action="save-account" data-id="${esc(a.id)}">存</button>
      <button type="button" class="mini-btn ${a.id === defaultId ? 'starred' : ''}" data-action="set-default-account" data-id="${esc(a.id)}">${a.id === defaultId ? '★ 默认' : '☆ 默认'}</button>
      <button type="button" class="mini-btn danger" data-action="del-account" data-id="${esc(a.id)}">删</button>
      ${a.archived ? '<span class="mini-tag">已归档</span>' : ''}
    </div>`).join('');

  return `
    <div class="card">
      <h2>账户 <button type="button" class="mini-btn" data-action="add-account">＋ 新增</button></h2>
      <p class="hint">列：名称 / 作用域 / 类型 / 初始余额（元）。点「☆ 默认」把它设成记一笔时的预选账户；有关联流水时「删」会自动转为归档。</p>
      <div class="edit-list">${rows}</div>
    </div>`;
}

/**
 * ★ v1.3.0 分类行：
 * - 图标改成普通文本输入框：点一下用「手机系统自带的 emoji 键盘」输入任意 emoji，
 *   不再是我预设的下拉列表（用户明确要的是系统键盘里的全套 emoji）
 * - 内容 / 图标改动自动保存，去掉「存」按钮
 * - 新增分类的名称框留空并自动聚焦，不用先删掉默认值
 */
function categorySection(ctx) {
  const { state } = ctx;
  const group = (type) => state.categories
    .filter((c) => c.type === type)
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((c) => `
      <div class="edit-row cat-row" data-category-row="${esc(c.id)}">
        <input type="text" class="emoji-field" data-field="emoji"
          value="${esc(c.emoji || emojiForCategory(c.name))}"
          autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck="false"
          aria-label="分类图标，用系统 emoji 键盘输入">
        <input type="text" data-field="name" value="${esc(c.name)}"
          placeholder="输入分类名" aria-label="分类名">
        <button type="button" class="mini-btn danger" data-action="del-category" data-id="${esc(c.id)}">删</button>
      </div>`).join('');
  return `
    <div class="card">
      <h2>分类
        <button type="button" class="mini-btn" data-action="add-category" data-value="expense">＋ 支出</button>
        <button type="button" class="mini-btn" data-action="add-category" data-value="income">＋ 收入</button>
      </h2>
      <p class="hint">点图标框，切到系统键盘的 😀 就能选任意 emoji；名称与图标改完自动保存，不用点「存」。新增的分类排在同组最后，名称框留空可直接输入。</p>
      <div class="sub-head">支出</div><div class="edit-list">${group('expense')}</div>
      <div class="sub-head">收入</div><div class="edit-list">${group('income')}</div>
    </div>`;
}

function ruleSection(ctx) {
  const { state } = ctx;
  const { acc, cat } = nameMaps(state);
  const f = ctx.ui.ruleForm;
  const list = state.recurringRules.map((r) => `
    <div class="rule-row">
      <div>
        <b>${esc(ruleLabel(r))} · ${money(r.amountMinor)}</b>
        <small>${typeLabel(r.type)} · ${esc(acc.get(r.accountId)?.name || '账户已删')} · ${esc(cat.get(r.categoryId)?.name || '未分类')} · ${esc(r.note || '')}</small>
        <small>下次 ${esc(r.nextDueAt || '—')} · 已生成 ${r.generatedCount || 0} 次 ${r.active ? '' : '· 已暂停'}</small>
      </div>
      <div class="rule-btns">
        <button type="button" class="mini-btn" data-action="toggle-rule" data-id="${esc(r.id)}">${r.active ? '暂停' : '启用'}</button>
        <button type="button" class="mini-btn danger" data-action="del-rule" data-id="${esc(r.id)}">删</button>
      </div>
    </div>`).join('');

  const cycleFields = () => {
    switch (f.cycle) {
      case CYCLE.monthly:
        return `<label>每月几日 <input type="number" min="1" max="31" data-field="dayOfMonth" value="${esc(f.dayOfMonth ?? 1)}"></label>`;
      case CYCLE.weekly:
        return `<label>星期
          <select data-field="weekday">${['日', '一', '二', '三', '四', '五', '六'].map((w, i) =>
            `<option value="${i}" ${Number(f.weekday ?? 1) === i ? 'selected' : ''}>周${w}</option>`).join('')}</select></label>`;
      case CYCLE.intervalDays:
        return `<label>每隔几天 <input type="number" min="1" data-field="interval" value="${esc(f.interval ?? 1)}"></label>`;
      case CYCLE.yearly:
        return `<label>月 <input type="number" min="1" max="12" data-field="monthOfYear" value="${esc(f.monthOfYear ?? 1)}"></label>
                <label>日 <input type="number" min="1" max="31" data-field="dayOfYear" value="${esc(f.dayOfYear ?? 1)}"></label>`;
      default: return '';
    }
  };

  return `
    <div class="card">
      <h2>周期账 <button type="button" class="mini-btn" data-action="run-recurring">立即补跑</button></h2>
      <p class="hint">到期自动生成流水 + 启动时补跑漏掉的日子，不需要通知权限。</p>
      ${list || '<p class="muted">还没有周期账规则</p>'}
    </div>

    <div class="card" id="rule-form">
      <h2>新增规则</h2>
      <div class="field-row">
        <label>类型 <select data-field="type">
          <option value="expense" ${f.type === 'expense' ? 'selected' : ''}>支出</option>
          <option value="income" ${f.type === 'income' ? 'selected' : ''}>收入</option>
        </select></label>
        <label>金额（元） <input type="text" inputmode="decimal" data-field="amount" value="${esc(f.amount ?? '')}" placeholder="0.00"></label>
      </div>
      <div class="field-row">
        <label>周期 <select data-field="cycle">
          ${Object.entries(CYCLE_LABEL).map(([k, v]) =>
            `<option value="${k}" ${f.cycle === k ? 'selected' : ''}>${v}</option>`).join('')}
        </select></label>
        ${cycleFields()}
      </div>
      <div class="field-row">
        <label>起始日 ${dateField('anchorDate', f.anchorDate || localDate())}</label>
        <label>结束 <select data-field="endType">
          <option value="never" ${f.endType === 'never' ? 'selected' : ''}>永不</option>
          <option value="untilDate" ${f.endType === 'untilDate' ? 'selected' : ''}>到指定日期</option>
          <option value="count" ${f.endType === 'count' ? 'selected' : ''}>共 N 次</option>
        </select></label>
      </div>
      ${f.endType === END_TYPE.untilDate
        ? `<div class="field-row"><label>结束日期 ${dateField('untilDate', f.untilDate)}</label></div>` : ''}
      ${f.endType === END_TYPE.count
        ? `<div class="field-row"><label>共几次 <input type="number" min="1" data-field="totalCount" value="${esc(f.totalCount ?? 12)}"></label></div>` : ''}
      <div class="field-row">
        <label>账户 <select data-field="accountId">
          <option value="">请选择</option>
          ${state.accounts.filter((a) => !a.archived).map((a) =>
            `<option value="${esc(a.id)}" ${f.accountId === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}
        </select></label>
        <label>分类 <select data-field="categoryId">
          <option value="">未分类</option>
          ${state.categories.map((c) =>
            `<option value="${esc(c.id)}" ${f.categoryId === c.id ? 'selected' : ''}>${esc(c.emoji || emojiForCategory(c.name))} ${esc(c.name)}</option>`).join('')}
        </select></label>
      </div>
      <label class="block-label">备注 <input type="text" data-field="note" value="${esc(f.note ?? '')}" placeholder="如：房租、订阅"></label>
      <button type="button" class="primary-btn" data-action="save-rule">保存规则</button>
    </div>

    <div class="card">
      <h2>31 号遇小月</h2>
      <div class="segment">
        <button type="button" class="${ctx.state.meta.smallMonthPolicy !== 'skip' ? 'on' : ''}" data-action="set-small-month" data-value="clamp">顺延月末</button>
        <button type="button" class="${ctx.state.meta.smallMonthPolicy === 'skip' ? 'on' : ''}" data-action="set-small-month" data-value="skip">跳过当月</button>
      </div>
    </div>`;
}

function trashSection(ctx) {
  const rows = ctx.deleted.map((t) => `
    <div class="rule-row">
      <div><b>${money(t.amountMinor)} · ${esc(t.date)}</b><small>${esc(t.note || '')}</small></div>
      <div class="rule-btns">
        <button type="button" class="mini-btn" data-action="restore-tx" data-id="${esc(t.id)}">恢复</button>
        <button type="button" class="mini-btn danger" data-action="hard-delete-tx" data-id="${esc(t.id)}">彻底删</button>
      </div>
    </div>`).join('');
  return `
    <div class="card">
      <h2>最近删除（30 天）</h2>
      ${rows || '<p class="muted">空</p>'}
      <p class="hint">软删除的流水仍在导出文件里；超过 30 天会在下次打开时清理。</p>
    </div>`;
}

function settings(ctx) {
  const exportTip = ctx.exportDays === null
    ? '尚未导出 · 现在就导一份最稳妥'
    : `距上次导出 ${ctx.exportDays} 天${ctx.exportDays >= 7 ? ' · 建议今天导一份' : ''}`;
  const rollbacks = (ctx.rollbacks || []).map((r) => `
    <div class="rule-row">
      <div><b>${esc(r.createdAt.slice(0, 19).replace('T', ' '))}</b><small>${esc(r.reason)} · ${r.state.transactions.length} 笔流水</small></div>
      <div class="rule-btns"><button type="button" class="mini-btn" data-action="rollback" data-id="${esc(r.id)}">回滚到此</button></div>
    </div>`).join('');

  return `
    ${head('设置', '账户 · 分类 · 周期账 · 导出恢复')}

    <div class="card">
      <h2>数据备份</h2>
      <p class="backup-status ${ctx.exportDays !== null && ctx.exportDays >= 7 ? 'warn' : ''}">${exportTip}</p>
      <p class="hint">纯本地 + 手动导出，没有自动兜底。手机丢了 / 刷机 / 误删图标都会丢，导出频率就是唯一保险。</p>
      <div class="btn-row wrap">
        <button type="button" class="primary-btn" data-action="export-json">导出 JSON 快照</button>
        <button type="button" class="ghost-btn" data-action="export-csv">导出 CSV 明细</button>
        <button type="button" class="ghost-btn" data-action="restore">从快照恢复</button>
      </div>
      <p class="hint">iOS 上会弹出系统分享面板，选「存储到文件」即可；不弹就直接下载。CSV 带 BOM，Excel 打开不乱码。</p>
    </div>

    <div class="card">
      <h2>恢复前底稿</h2>
      ${rollbacks || '<p class="muted">暂无（每次恢复前会自动留一份）</p>'}
      <p class="hint">回滚前也会再留一份当前库，最多保留最近 5 份。底稿只在本机，不进导出文件。</p>
    </div>

    ${accountSection(ctx)}
    ${categorySection(ctx)}
    ${ruleSection(ctx)}
    ${trashSection(ctx)}

    <div class="card">
      <h2>关于</h2>
      <p><span class="tag">v${esc(ctx.appVersion)}</span><span class="tag">schema v${esc(ctx.schemaVersion ?? '—')}</span><span class="tag">CNY</span><span class="tag">金额单位「分」</span></p>
      <p class="hint">appId <code>com.jiyibi.personal</code>　定了不改，改了等于换账本。</p>
      <p class="hint">不上锁 · 不做预算提醒 · 不做云同步 · 0 元/年</p>
      <p class="hint">版本号用于确认手机上的更新是否生效：看到 v${esc(ctx.appVersion)} 就说明跑的是这版代码。</p>
    </div>
  `;
}

export function renderTab(key, ctx = {}) {
  switch (key) {
    case 'home': return home(ctx);
    case 'add': return add(ctx);
    case 'stats': return stats(ctx);
    case 'settings': return settings(ctx);
    default: return home(ctx);
  }
}

/** 从页面 DOM 读回一组字段（供保存动作使用） */
export function readFields(root, selector = '[data-field]') {
  const out = {};
  root.querySelectorAll(selector).forEach((el) => {
    const k = el.dataset.field;
    if (!k) return;
    out[k] = el.type === 'checkbox' ? el.checked : el.value;
  });
  return out;
}

/**
 * 导出给 app.js 用的金额解析。
 * 纯金额串保持原来的严格校验（最多两位小数）；含 + - × ÷ 括号时先求值再转「分」。
 */
export function parseAmount(yuan) {
  const s = String(yuan).trim();
  if (isPlainAmount(s)) return toMinor(s);
  return toMinor(evalAmountExpression(s));
}
