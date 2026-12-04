/**
 * 启动入口：首次引导 / SW 注册与自动更新 / 周期账补跑 / Tab 路由 / 全量事件总线
 *
 * 关键约束：
 * - 所有写入经 Repository → StorageAdapter 单事务落盘，成功后才 refresh 重绘，不做乐观更新
 * - 导出分享必须在用户点击手势的同步调用链里发起，故快照文本用 refresh 时已读好的 ctx.state 同步生成
 * - SW 更新后自动 reload 一次，用户「完全退出重开」即可拿到新版
 */
import { TABS, renderTab, renderTxList, readFields, parseAmount } from './ui/tabs.js';
import { money, periodRange, toYuanInput } from './ui/format.js';
import { shareOrDownload, pickJsonFile, confirmRestore } from './ui/backup-ui.js';
import { localDate, toMinor, TX_TYPE } from './core/models.js';
import { buildSnapshot, serializeSnapshot, toCsv } from './core/backup.js';
import { END_TYPE } from './core/recurring.js';

/** 🔧 每次改代码发布新版本时把这里 +1，设置页能一眼确认手机上跑的是不是新版 */
export const APP_VERSION = '1.2.0';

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
  keyword: '', showFilters: false, filters: emptyFilters(),
  form: emptyForm(), editingId: null,
  ruleForm: emptyRuleForm()
};

let repo = null;
let adapter = null;
let ctx = {};
let toastTimer = null;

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

    // 冷启动主动查更新（绕过浏览器默认的 24h 检查间隔）
    reg.update().catch(() => {});
    reg.addEventListener('updatefound', () => {
      const nw = reg.installing;
      nw?.addEventListener('statechange', () => {
        if (nw.state === 'installed' && navigator.serviceWorker.controller) {
          toast('已发现新版本，正在更新…');
        }
      });
    });

    // 从后台切回也查一次（iOS PWA 常常只是挂起而非冷启动）
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') reg.update().catch(() => {});
    });

    // 新 SW skipWaiting + claim 后会接管页面 → 自动刷新一次拿到新外壳。
    // 首次安装（原本没有 controller）不刷新，避免新用户第一次打开时闪一下。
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
    noteKeywords: await repo.suggestNoteKeywords(10),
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
        const last = (await repo.search({ limit: 1 }))[0];
        if (!last) { toast('还没有可以重复的流水'); break; }
        ui.form = {
          ...emptyForm(), type: last.type,
          amount: toYuanInput(last.amountMinor),
          categoryId: last.categoryId, accountId: last.accountId,
          excludeFromStats: Boolean(last.excludeFromStats)
        };
        await refresh();
        toast('已填上一笔，确认金额后保存');
        break;
      }
      /** 常用备注词：点一次加进去，再点一次去掉；不重绘，保住键盘与焦点 */
      case 'append-note': {
        const word = String(value || '').trim();
        if (!word) break;
        const input = page.querySelector('input[data-field="note"]');
        const parts = String(input ? input.value : (ui.form.note || ''))
          .split(/[\s,，]+/).map((x) => x.trim()).filter(Boolean);
        let next;
        if (parts.includes(word)) next = parts.filter((p) => p !== word).join(' ');
        else next = [...parts, word].join(' ');
        if (input) input.value = next;
        ui.form.note = next;
        const set = new Set(next.split(/\s+/));
        page.querySelectorAll('[data-action="append-note"]').forEach((b) => {
          b.classList.toggle('on', set.has(b.dataset.value));
        });
        break;
      }
      case 'save-tx': {
        capture();
        const f = ui.form;
        let amountMinor;
        try { amountMinor = parseAmount(f.amount); }
        catch (err) { toast(err.message); break; }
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
          toast(`已记 ${money(amountMinor)}`);
        }
        resetForm(); ui.tab = 'home'; ui.keyword = ''; ui.filters = emptyFilters();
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
        capture();
        const arr = ui.filters.categoryIds;
        ui.filters.categoryIds = arr.includes(id) ? arr.filter((x) => x !== id) : [...arr, id];
        await refresh();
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

      // 分类
      case 'add-category':
        await repo.createCategory({ name: '新分类', type: value || 'expense' });
        await refresh(); break;
      case 'save-category': {
        const row = page.querySelector(`[data-category-row="${CSS.escape(id)}"]`);
        if (!row) break;
        const f = readFields(row);
        await repo.updateCategory(id, {
          name: String(f.name || '').trim() || '未命名',
          emoji: f.emoji || '🏷️'
        });
        await refresh(); toast('分类已保存');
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
    onAction(btn.dataset.action, btn);
  });

  // 搜索框：只重绘列表，保住输入焦点
  appEl.addEventListener('input', (e) => {
    if (e.target?.dataset?.field === 'keyword') {
      ui.keyword = e.target.value;
      refresh({ listOnly: true }).catch(() => {});
    }
  });

  appEl.addEventListener('change', (e) => {
    const el = e.target;
    // ★ iOS Safari 选完日期后滚轮不会自己收起：主动 blur 让它隐藏
    if (el?.type === 'date') {
      capture();
      el.blur();
      requestAnimationFrame(() => el.blur());
      return;
    }
    // 周期类型 / 结束条件改变时要重绘对应字段
    const field = el?.dataset?.field;
    if (field === 'cycle' || field === 'endType') {
      capture();
      refresh().catch(() => {});
    }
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
