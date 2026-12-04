/**
 * 启动入口：首次引导 / SW 注册与自动更新 / 周期账补跑 / Tab 路由 / 全量事件总线
 *
 * 关键约束：
 * - 所有写入经 Repository → StorageAdapter 单事务落盘，成功后才 refresh 重绘，不做乐观更新
 * - 导出分享必须在用户点击手势的同步调用链里发起，故快照文本用 refresh 时已读好的 ctx.state 同步生成
 * - SW 更新后自动 reload 一次，用户「完全退出重开」即可拿到新版
 */
import { TABS, renderTab, renderTxList, readFields, parseAmount } from './ui/tabs.js';
import { money, periodRange, toYuanInput, firstEmoji } from './ui/format.js';
import { shareOrDownload, pickJsonFile, confirmRestore } from './ui/backup-ui.js';
import { openDatePicker } from './ui/date-picker.js';
import { localDate, toMinor, TX_TYPE } from './core/models.js';
import { buildSnapshot, serializeSnapshot, toCsv } from './core/backup.js';
import { previewExpression } from './core/amount-expr.js';
import { END_TYPE } from './core/recurring.js';

/** 🔧 每次改代码发布新版本时把这里 +1，设置页能一眼确认手机上跑的是不是新版 */
export const APP_VERSION = '1.5.0';

const isStandalone =
  navigator.standalone === true ||
  window.matchMedia('(display-mode: standalone)').matches;

const appEl = document.getElementById('app');
const guideEl = document.getElementById('guide');

const emptyForm = () => ({
  type: TX_TYPE.expense, amount: '', categoryId: null, accountId: '',
  date: localDate(), note: '', excludeFromStats: false
});
const emptyFilters = () => ({
  from: '', to: '', types: '', accountIds: '', minYuan: '', maxYuan: '', categoryIds: []
});
const emptyRuleForm = () => ({
  type: TX_TYPE.expense, amount: '', cycle: 'monthly',
  dayOfMonth: 1, weekday: 1, interval: 1, monthOfYear: 1, dayOfYear: 1,
  anchorDate: localDate(), endType: END_TYPE.never, untilDate: '', totalCount: 12,
  accountId: '', categoryId: '', note: ''
});

const ui = {
  tab: 'home',
  period: 'month', offset: 0, includeWork: false,
  statType: 'expense',                 // ★ 统计页支出 / 收入分开
  keyword: '', showFilters: false, filters: emptyFilters(),
  form: emptyForm(), editingId: null,
  ruleForm: emptyRuleForm(),
  focusCategoryId: null               // 新增分类后要聚焦的输入框
};

let repo = null;
let adapter = null;
let ctx = {};
let toastTimer = null;
let lastPaintedTab = null;

// 分类行自动保存（改完即存，不打断输入、不重绘页面）
let categorySaveTimer = null;
let pendingCategoryRow = null;

// ---------- 基础 UI ----------
function toast(msg) {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast'; el.className = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

/** 金额框右侧的实时算式预览；纯数字时隐藏，算式不完整显示 "= ?" */
function updateCalcPreview(page, raw) {
  const el = page?.querySelector('[data-calc-preview]');
  if (!el) return;
  const p = previewExpression(raw);
  if (!p) {
    el.hidden = true;
    el.textContent = '';
    el.classList.remove('error');
    return;
  }
  el.hidden = false;
  el.textContent = p.text;
  el.classList.toggle('error', Boolean(p.error));
}

/** 插入符号后把焦点与光标放回金额框，键盘不会收起 */
function restoreAmountFocus(input, caret) {
  input.focus({ preventScroll: true });
  try { input.setSelectionRange(caret, caret); } catch { /* 某些输入类型不支持 */ }
}

function daysSince(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000));
}

// ---------- Service Worker ----------
async function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol !== 'https:' && location.hostname !== 'localhost') return;
  try {
    const hadController = Boolean(navigator.serviceWorker.controller);
    const reg = await navigator.serviceWorker.register(new URL('./sw.js', location.href), { scope: './' });

    reg.update().catch(() => {});
    reg.addEventListener('updatefound', () => {
      const nw = reg.installing;
      nw?.addEventListener('statechange', () => {
        if (nw.state === 'installed' && navigator.serviceWorker.controller) {
          toast('已发现新版本，正在更新…');
        }
      });
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') reg.update().catch(() => {});
    });

    if (hadController) {
      let lastReload = Number(sessionStorage.getItem('jiyibi-sw-reload-at') || 0);
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (Date.now() - lastReload < 10000) return;
        lastReload = Date.now();
        sessionStorage.setItem('jiyibi-sw-reload-at', String(lastReload));
        location.reload();
      });
    }
  } catch (err) {
    console.warn('[记一笔] SW 注册失败', err);
  }
}

// ---------- 分类行自动保存 ----------
async function flushCategorySave() {
  if (!categorySaveTimer && !pendingCategoryRow) return;
  clearTimeout(categorySaveTimer);
  categorySaveTimer = null;
  const row = pendingCategoryRow;
  pendingCategoryRow = null;
  if (!row || !row.isConnected || !repo) return;
  const id = row.dataset.categoryRow;
  const f = readFields(row);
  const name = String(f.name || '').trim();
  const emoji = firstEmoji(f.emoji);
  const patch = {};
  if (name) patch.name = name;            // 还没输入就先不写，避免存成半截
  if (emoji) patch.emoji = emoji;
  if (!Object.keys(patch).length) return;
  try { await repo.updateCategory(id, patch); }
  catch (err) { toast(err?.message || '分类保存失败'); }
}

function queueCategorySave(row) {
  if (!repo) return;
  pendingCategoryRow = row;
  clearTimeout(categorySaveTimer);
  categorySaveTimer = setTimeout(() => { flushCategorySave(); }, 260);
}

// ---------- 数据装配与重绘 ----------
function buildQuery() {
  const f = ui.filters;
  let minMinor = null, maxMinor = null;
  try {
    if (String(f.minYuan).trim() !== '') minMinor = toMinor(String(f.minYuan).trim());
    if (String(f.maxYuan).trim() !== '') maxMinor = toMinor(String(f.maxYuan).trim());
  } catch (err) { throw new Error(`金额筛选：${err.message}`); }
  return {
    keyword: ui.keyword,
    from: f.from || '', to: f.to || '',
    types: f.types ? [f.types] : [],
    accountIds: f.accountIds ? [f.accountIds] : [],
    categoryIds: [...(f.categoryIds || [])],
    minMinor, maxMinor,
    includeDeleted: false
  };
}

async function refresh({ listOnly = false } = {}) {
  if (!repo) return;
  const state = await repo.getState();
  const meta = state.meta || {};

  // 默认账户：只在「新增」且用户还没选时预填，编辑态不覆盖
  if (ui.tab === 'add' && !ui.editingId && !ui.form.accountId) {
    ui.form.accountId = (await repo.resolveDefaultAccountId()) || '';
  }

  const homeRange = repo.currentMonthRange();
  const statRange = periodRange(ui.period, ui.offset);
  let homeSummary, statSummary, txs;
  try {
    homeSummary = await repo.summarize({ ...homeRange, includeWork: false });
    statSummary = await repo.summarize({ ...statRange, includeWork: ui.includeWork });
    txs = await repo.search(buildQuery());
  } catch (err) {
    toast(err.message || '查询失败');
    txs = [];
  }

  const allWithDeleted = await repo.search({ includeDeleted: true });
  const deleted = allWithDeleted.filter((t) => t.deletedAt)
    .sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)));

  ctx = {
    repo, state, ui,
    txs, deleted,
    summary: ui.tab === 'stats' ? statSummary : homeSummary,
    // ★ 常用词按当前记账类型计算，支出 / 收入互不串味
    noteKeywords: await repo.suggestNoteKeywords(ui.form.type, 10),
    rollbacks: await repo.listRollbacks(),
    exportDays: daysSince(meta.lastExportedAt),
    schemaVersion: meta.schemaVersion ?? null,
    appVersion: APP_VERSION,
    initError: ctx.initError || null,
    statLabel: statRange.label
  };

  if (listOnly) {
    const list = document.getElementById('tx-list');
    if (list) list.innerHTML = renderTxList(ctx);
    const counter = document.querySelector('.list-head small');
    if (counter) counter.textContent = `${txs.length} 笔`;
    return;
  }
  paint();
}

function paint() {
  const bar = TABS.map((t) =>
    `<button type="button" data-tab="${t.key}" aria-selected="${t.key === ui.tab}">
       <span class="ico">${t.icon}</span><span>${t.label}</span>
     </button>`
  ).join('');

  if (!appEl.querySelector('.tabbar')) {
    appEl.innerHTML = `<main id="page" class="page"></main>
      <nav class="tabbar" role="tablist">${bar}</nav>`;
    appEl.querySelectorAll('.tabbar button').forEach((b) => {
      b.addEventListener('click', async () => {
        capture();
        ui.tab = b.dataset.tab;
        await refresh();
      });
    });
  }

  const page = document.getElementById('page');
  page.dataset.scope = ui.tab === 'add' ? 'form' : (ui.tab === 'home' ? '' : '');
  page.innerHTML = renderTab(ui.tab, ctx);
  appEl.querySelectorAll('.tabbar button').forEach((b) => {
    b.setAttribute('aria-selected', String(b.dataset.tab === ui.tab));
  });
  // 重绘（如切支出/收入）后恢复金额算式的实时预览
  if (ui.tab === 'add') {
    updateCalcPreview(page, page.querySelector('input[data-field="amount"]')?.value || '');
  }

  // ★ 跨 Tab 切换时把滚动归零：从长页面（设置/统计）切回「记一笔」，
  // iOS 会保留旧 scrollY，导致顶部的支出/收入分段被顶到可视区外。
  if (lastPaintedTab !== ui.tab) {
    window.scrollTo(0, 0);
    requestAnimationFrame(() => window.scrollTo(0, 0));
    lastPaintedTab = ui.tab;
  }

  // 新增分类后直接聚焦名称框，不用先删掉预填文字
  if (ui.focusCategoryId) {
    const row = page.querySelector(`[data-category-row="${CSS.escape(ui.focusCategoryId)}"]`);
    const input = row?.querySelector('input[data-field="name"]');
    if (input) {
      input.focus({ preventScroll: true });
      input.select();
    }
    ui.focusCategoryId = null;
  }
}

/** 任何动作前把页面上的输入收进 ui，避免重绘丢掉用户正在填的内容 */
function capture() {
  const page = document.getElementById('page');
  if (!page) return;
  if (ui.tab === 'add') ui.form = { ...ui.form, ...readFields(page) };
  if (ui.tab === 'home') {
    const kw = page.querySelector('input[data-field="keyword"]');
    if (kw) ui.keyword = kw.value;
    const fp = page.querySelector('.filter-panel');
    if (fp) ui.filters = { ...ui.filters, ...readFields(fp) };
  }
  if (ui.tab === 'settings') {
    const rf = page.querySelector('#rule-form');
    if (rf) ui.ruleForm = { ...ui.ruleForm, ...readFields(rf) };
  }
}

function resetForm() {
  ui.form = emptyForm();
  ui.editingId = null;
}

// ---------- 动作总线 ----------
async function onAction(action, btn) {
  const page = document.getElementById('page');
  const id = btn.dataset.id;
  const value = btn.dataset.value;

  // 任何动作前先把分类行里可能还挂着的编辑落盘
  await flushCategorySave();

  try {
    switch (action) {
      // 导航
      case 'go-add': capture(); resetForm(); ui.tab = 'add'; await refresh(); break;
      case 'go-home': case 'go-stats': case 'go-settings':
        capture(); ui.tab = action.slice(3); await refresh(); break;

      // 记一笔
      case 'set-type':
        capture(); ui.form.type = value; ui.form.categoryId = null; await refresh(); break;
      case 'set-category':
        capture(); ui.form.categoryId = id; await refresh(); break;
      case 'repeat-last': {
        capture();
        // ★ 只重复「同类型」的最近一笔，切到收入不会带出支出内容
        const last = await repo.lastTransactionOfType(ui.form.type);
        if (!last) { toast(`还没有可以重复的${ui.form.type === 'income' ? '收入' : '支出'}流水`); break; }
        ui.form = {
          ...emptyForm(), type: ui.form.type,
          amount: toYuanInput(last.amountMinor),
          categoryId: last.categoryId, accountId: last.accountId,
          excludeFromStats: Boolean(last.excludeFromStats)
        };
        await refresh();
        toast('已填上一笔，确认金额后保存');
        break;
      }
      /** ★ v1.4.0：金额四则运算键。插入符号后保住键盘与光标 */
      case 'calc-key': {
        const input = page.querySelector('input[data-field="amount"]');
        if (!input) break;
        const sym = String(value || '');
        const start = input.selectionStart ?? input.value.length;
        const end = input.selectionEnd ?? input.value.length;
        const next = input.value.slice(0, start) + sym + input.value.slice(end);
        input.value = next;
        ui.form.amount = next;
        updateCalcPreview(page, next);
        restoreAmountFocus(input, start + sym.length);
        break;
      }
      /** 「＝」把算式结果填回输入框；不点也能直接保存，保存时会自动求值 */
      case 'calc-equals': {
        const input = page.querySelector('input[data-field="amount"]');
        if (!input) break;
        const p = previewExpression(input.value);
        if (!p) { toast('没有需要计算的算式'); break; }
        if (p.error) { toast('算式还不完整'); break; }
        input.value = p.value;
        ui.form.amount = p.value;
        updateCalcPreview(page, p.value);
        restoreAmountFocus(input, p.value.length);
        break;
      }
      /**
       * 常用备注词：点一次加进去，再点一次去掉。
       * ★ v1.5.0：只有在点之前**备注框本来就处于编辑态**（键盘已展开）时才把焦点放回去，
       *   这样能接着打字；若键盘本来没开，点词只改内容，**绝不主动 focus 唤起键盘**。
       *   activeElement 是浏览器里判断「是否正在键入」最可靠的信号。
       */
      case 'append-note': {
        const word = String(value || '').trim();
        const input = page.querySelector('input[data-field="note"]');
        if (!word || !input) break;
        const wasTypingNote = document.activeElement === input;
        const parts = String(input.value).split(/[\s,，]+/).map((x) => x.trim()).filter(Boolean);
        const next = parts.includes(word)
          ? parts.filter((p) => p !== word).join(' ')
          : [...parts, word].join(' ');
        input.value = next;
        ui.form.note = next;
        const set = new Set(next.split(/\s+/));
        page.querySelectorAll('[data-action="append-note"]').forEach((b) => {
          b.classList.toggle('on', set.has(b.dataset.value));
        });
        if (wasTypingNote) {
          // 已经聚焦：focus() 幂等，键盘不会收起也不会重新弹出，光标移到末尾继续键入
          input.focus({ preventScroll: true });
          try { input.setSelectionRange(next.length, next.length); } catch { /* 某些输入类型不支持 */ }
        }
        // wasTypingNote=false 时什么都不做：keepInputFocus 已在 mousedown 阻止按钮抢焦点，
        // 焦点维持原样（body 或别的输入框），键盘保持原来的收起状态。
        break;
      }
      case 'save-tx': {
        capture();
        const f = ui.form;
        let amountMinor;
        try { amountMinor = parseAmount(f.amount); }
        catch (err) { toast(err.message); break; }
        if (amountMinor === 0) { toast('金额不能为 0'); break; }
        // ★ v1.5.0：支出允许负数（冲减），收入不允许；数据层 makeTransaction 也有同样的硬校验
        if (f.type === TX_TYPE.income && amountMinor < 0) {
          toast('收入不能为负；冲减请记成负数支出');
          break;
        }
        if (!f.accountId) { toast('请选择账户'); break; }
        const patch = {
          type: f.type, amountMinor, accountId: f.accountId,
          categoryId: f.categoryId || null, date: f.date || localDate(),
          note: String(f.note || '').trim()
        };
        if (ui.editingId) {
          await repo.editTransaction(ui.editingId, patch);
          toast('已保存修改');
        } else {
          await repo.addTransaction(patch);
          toast(amountMinor < 0 ? `已记 冲减 ${money(-amountMinor)}` : `已记 ${money(amountMinor)}`);
        }
        // ★ 只重置表单，不清空首页的搜索词与筛选条件
        resetForm(); ui.tab = 'home';
        await refresh();
        break;
      }
      case 'delete-tx':
        if (!ui.editingId) break;
        if (!confirm('删除这笔？会进「最近删除」保留 30 天，可恢复。')) break;
        await repo.softDelete(ui.editingId);
        resetForm(); ui.tab = 'home'; await refresh(); toast('已移入最近删除');
        break;
      case 'cancel-edit':
        // ★ 取消编辑同样保留筛选，回到原来的筛选结果
        resetForm(); ui.tab = 'home'; await refresh(); break;
      case 'edit-tx': {
        capture();
        const t = ctx.state.transactions.find((x) => x.id === id);
        if (!t) { toast('这笔流水不存在'); break; }
        ui.editingId = id;
        ui.form = {
          type: t.type, amount: toYuanInput(t.amountMinor),
          categoryId: t.categoryId, accountId: t.accountId,
          date: t.date, note: t.note || '',
          excludeFromStats: Boolean(t.excludeFromStats)
        };
        ui.tab = 'add'; await refresh();
        break;
      }

      // 首页筛选
      case 'toggle-filters':
        capture(); ui.showFilters = !ui.showFilters; await refresh(); break;
      case 'toggle-cat-filter': {
        // ★ 不 capture()：避免把面板里还没点「应用筛选」的日期/金额值提前混进来。
        //   只切 chip 状态 + 局部重绘列表，chips 的滚动位置与多选状态都不会丢。
        const arr = ui.filters.categoryIds || [];
        ui.filters.categoryIds = arr.includes(id)
          ? arr.filter((x) => x !== id) : [...arr, id];
        const set = new Set(ui.filters.categoryIds);
        page.querySelectorAll('[data-action="toggle-cat-filter"]').forEach((b) => {
          b.classList.toggle('on', set.has(b.dataset.id));
        });
        await refresh({ listOnly: true });
        break;
      }
      case 'apply-filters': capture(); await refresh(); toast('筛选已应用'); break;
      case 'clear-filters':
        ui.keyword = ''; ui.filters = emptyFilters(); await refresh(); break;

      // 统计
      case 'set-period': capture(); ui.period = value; ui.offset = 0; await refresh(); break;
      case 'period-prev': ui.offset -= 1; await refresh(); break;
      case 'period-next': if (ui.offset < 0) { ui.offset += 1; await refresh(); } break;
      case 'toggle-work': capture(); ui.includeWork = !ui.includeWork; await refresh(); break;
      case 'set-stat-type': ui.statType = value; await refresh(); break;

      // 导出 / 恢复（分享必须在手势同步链里发起，故用 ctx.state 同步生成文本）
      case 'export-json': {
        const snap = buildSnapshot(ctx.state);
        const fileName = `记一笔-快照-${snap.exportedAt.slice(0, 10)}.json`;
        const result = await shareOrDownload({
          text: serializeSnapshot(snap), fileName, mime: 'application/json'
        });
        if (result === 'cancelled') { toast('已取消分享'); break; }
        await repo.setMeta({ lastExportedAt: snap.exportedAt, lastExportFileName: fileName });
        toast(result === 'shared' ? '已交给系统分享，选「存储到文件」' : '已下载，请检查「文件」App');
        await refresh();
        break;
      }
      case 'export-csv': {
        const fileName = `记一笔-明细-${localDate()}.csv`;
        const result = await shareOrDownload({ text: toCsv(ctx.state), fileName, mime: 'text/csv' });
        if (result === 'cancelled') { toast('已取消分享'); break; }
        toast(result === 'shared' ? '已交给系统分享' : '已下载 CSV');
        break;
      }
      case 'restore': {
        const text = await pickJsonFile();
        if (text === null) break;
        let desc;
        try { desc = await repo.describe(text); }
        catch (err) { toast(`文件不对：${err.message}`); break; }
        if (!confirmRestore(desc)) break;
        const r = await repo.restoreSnapshot(text);
        toast(`已恢复 ${r.counts.transactions} 笔，恢复前底稿已留好`);
        await refresh();
        break;
      }
      case 'rollback': {
        if (!confirm('用这份底稿覆盖当前账本？回滚前也会再留一份当前库。')) break;
        await repo.restoreRollback(id);
        await refresh(); toast('已回滚');
        break;
      }

      // 账户
      case 'add-account':
        await repo.createAccount({ name: '新账户' }); await refresh(); break;
      case 'save-account': {
        const row = page.querySelector(`[data-account-row="${CSS.escape(id)}"]`);
        if (!row) break;
        const f = readFields(row);
        await repo.updateAccount(id, {
          name: String(f.name || '').trim() || '未命名',
          scope: f.scope, type: f.type,
          initialBalanceMinor: toMinor(String(f.initialBalanceYuan || '0'))
        });
        await refresh(); toast('账户已保存');
        break;
      }
      case 'set-default-account':
        await repo.setDefaultAccount(id);
        await refresh(); toast('已设为记一笔的默认账户');
        break;
      case 'del-account': {
        if (!confirm('删除这个账户？若已有流水，会自动转为归档以保住历史账。')) break;
        const r = await repo.deleteAccount(id);
        await refresh(); toast(r === 'archived' ? '已有流水，已转为归档' : '已删除');
        break;
      }

      // 分类（名称 / 图标自动保存，设置页已去掉「存」按钮）
      case 'add-category': {
        const created = await repo.createCategory({ name: '', type: value || 'expense' });
        ui.focusCategoryId = created.id;
        await refresh();
        break;
      }
      case 'del-category':
        if (!confirm('删除这个分类？已记的流水会显示为「未分类」。')) break;
        await repo.deleteCategory(id); await refresh(); break;

      // 周期账
      case 'set-small-month':
        await repo.setMeta({ smallMonthPolicy: value }); await refresh(); break;
      case 'save-rule': {
        capture();
        const f = ui.ruleForm;
        let amountMinor;
        try { amountMinor = parseAmount(f.amount); }
        catch (err) { toast(err.message); break; }
        if (amountMinor === 0) { toast('金额不能为 0'); break; }
        if (f.type === TX_TYPE.income && amountMinor < 0) {
          toast('收入不能为负；冲减请记成负数支出');
          break;
        }
        if (!f.accountId) { toast('请选择账户'); break; }
        const patch = {
          type: f.type, amountMinor, accountId: f.accountId,
          categoryId: f.categoryId || null, note: String(f.note || '').trim(),
          cycle: f.cycle, interval: Number(f.interval) || 1,
          anchorDate: f.anchorDate || localDate(),
          dayOfMonth: Number(f.dayOfMonth) || 1,
          weekday: Number(f.weekday) || 0,
          monthOfYear: Number(f.monthOfYear) || 1,
          dayOfYear: Number(f.dayOfYear) || 1,
          endType: f.endType,
          untilDate: f.endType === END_TYPE.untilDate ? f.untilDate : null,
          totalCount: f.endType === END_TYPE.count ? Number(f.totalCount) || 1 : null
        };
        await repo.createRecurringRule(patch);
        ui.ruleForm = { ...emptyRuleForm(), accountId: f.accountId };
        await refresh(); toast('规则已保存，到期会自动记账');
        break;
      }
      case 'toggle-rule': {
        const r = ctx.state.recurringRules.find((x) => x.id === id);
        if (!r) break;
        await repo.updateRecurringRule(id, { active: !r.active });
        await refresh();
        break;
      }
      case 'del-rule':
        if (!confirm('删除这条周期账规则？已生成的流水不受影响。')) break;
        await repo.deleteRecurringRule(id); await refresh(); break;
      case 'run-recurring': {
        const r = await repo.generateRecurring();
        await refresh();
        toast(r.generated ? `补跑了 ${r.generated} 笔` : '没有需要补跑的周期账');
        break;
      }

      // 最近删除
      case 'restore-tx': await repo.restoreTransaction(id); await refresh(); toast('已恢复'); break;
      case 'hard-delete-tx':
        if (!confirm('彻底删除这笔？无法恢复，导出文件里也不会再有。')) break;
        await repo.hardDeleteTransaction(id); await refresh(); break;

      default: break;
    }
  } catch (err) {
    console.error('[记一笔] 动作失败', action, err);
    toast(err?.message || '操作失败，请重试');
  }
}

function bindEvents() {
  appEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    e.preventDefault();
    // ★ 日期字段打开自定义两段式面板（面板自身处理选日与关闭）
    if (btn.dataset.action === 'open-date-picker') {
      capture();
      openDatePicker(btn, { onCommit: () => { capture(); } });
      return;
    }
    onAction(btn.dataset.action, btn);
  });

  // ★ 阻止「点常用词 / 运算键」把焦点从输入框抢走（mousedown 阶段就拦），
  //   否则 iOS 会收起键盘，用户没法接着打字。click 仍会正常触发。
  const keepInputFocus = (e) => {
    if (e.target.closest?.(
      '[data-action="append-note"], [data-action="calc-key"], [data-action="calc-equals"]'
    )) e.preventDefault();
  };
  appEl.addEventListener('mousedown', keepInputFocus, true);
  appEl.addEventListener('pointerdown', keepInputFocus, true);

  appEl.addEventListener('input', (e) => {
    const el = e.target;
    const row = el.closest?.('[data-category-row]');
    if (row && (el.dataset.field === 'name' || el.dataset.field === 'emoji')) {
      queueCategorySave(row);   // 改完自动存，不重绘、不打断输入
      return;
    }
    if (el.dataset?.field === 'amount') {
      updateCalcPreview(document.getElementById('page'), el.value);
      return;
    }
    if (el.dataset?.field === 'keyword') {
      ui.keyword = el.value;
      refresh({ listOnly: true }).catch(() => {});
    }
  });

  appEl.addEventListener('change', (e) => {
    const el = e.target;
    const row = el.closest?.('[data-category-row]');
    if (row) { flushCategorySave(); return; }
    // 周期类型 / 结束条件改变时要重绘对应字段
    const field = el?.dataset?.field;
    if (field === 'cycle' || field === 'endType') {
      capture();
      refresh().catch(() => {});
    }
  });

  // 分类行失焦（切 Tab、点别处）时也立即落盘，不等防抖
  appEl.addEventListener('focusout', (e) => {
    if (e.target.closest?.('[data-category-row]')) flushCategorySave();
  });
}

// ---------- 启动 ----------
async function boot() {
  if (!isStandalone) {
    guideEl.hidden = false;
    appEl.innerHTML = `<div class="page"><div class="card"><h2>记一笔</h2>
      <p>请按上方引导把本页添加到主屏幕，然后从主屏图标打开。当前为 Safari 预览模式，不提供任何写入功能。</p>
      <p class="hint">更新版本后如果还看到旧界面：完全退出本 App 再重开，或到设置页看版本号。</p></div></div>`;
    return;
  }

  guideEl.hidden = true;
  await registerSW();
  bindEvents();

  try {
    const { IndexedDbAdapter } = await import('./storage/indexeddb-adapter.js');
    const { LedgerRepository } = await import('./core/repository.js');
    adapter = new IndexedDbAdapter();
    await adapter.open();
    repo = new LedgerRepository(adapter);

    const gen = await repo.generateRecurring();
    await repo.purgeExpired(30);

    window.__jiyibi = { adapter, repo, ui, refresh, APP_VERSION };
    await refresh();
    if (gen.generated) toast(`启动补跑：自动生成了 ${gen.generated} 笔周期账`);
  } catch (err) {
    console.error('[记一笔] 存储初始化失败', err);
    ctx.initError = String(err?.message || err);
    appEl.innerHTML = `<div class="page"><div class="card"><h2>账本初始化失败</h2>
      <p>${String(ctx.initError).replace(/[<>&]/g, '')}</p>
      <p class="hint">不要删主屏图标。先联网重开一次；仍失败请用最近一次 JSON 快照恢复。</p></div></div>`;
  }
}

boot();
