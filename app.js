/**
 * 启动入口：首次引导 / SW 注册 / Tab 路由 / 只读占位交互
 * ⚠️ 框架阶段：所有写入入口都只弹提示，不落库。
 *    数据层已在 core/ + storage/ 就绪，下一轮把表单接到 Repository 即可。
 */
import { TABS, renderTab } from './ui/tabs.js';

const isStandalone =
  navigator.standalone === true ||
  window.matchMedia('(display-mode: standalone)').matches;

const appEl = document.getElementById('app');
const guideEl = document.getElementById('guide');

let toastTimer = null;
function toast(msg) {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.className = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 1800);
}

function daysSince(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000));
}

async function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol !== 'https:' && location.hostname !== 'localhost') return;
  try {
    await navigator.serviceWorker.register(new URL('./sw.js', location.href), { scope: './' });
  } catch (err) {
    // 不阻断使用：只是断网可能打不开，首次联网重开一次即可
    console.warn('[记一笔] SW 注册失败', err);
  }
}

function renderShell(ctx) {
  let active = 'home';
  const bar = TABS.map((t) =>
    `<button type="button" data-tab="${t.key}" aria-selected="${t.key === active}">
       <span class="ico">${t.icon}</span><span>${t.label}</span>
     </button>`
  ).join('');

  appEl.innerHTML = `
    <main id="page" class="page"></main>
    <nav class="tabbar" role="tablist">${bar}</nav>
  `;

  const page = document.getElementById('page');
  const paint = () => {
    page.innerHTML = renderTab(active, ctx);
    appEl.querySelectorAll('.tabbar button').forEach((b) => {
      b.setAttribute('aria-selected', String(b.dataset.tab === active));
    });
    bindPageActions();
  };

  function bindPageActions() {
    page.querySelectorAll('[data-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const a = btn.dataset.action;
        if (a === 'go-add') { active = 'add'; paint(); return; }
        // 框架阶段：写入与导出交互均为占位，不碰 IndexedDB
        toast('框架阶段：' + (btn.dataset.hint || '此功能下一轮接入'));
      });
    });
  }

  appEl.querySelectorAll('.tabbar button').forEach((b) => {
    b.addEventListener('click', () => { active = b.dataset.tab; paint(); });
  });

  paint();
}

async function boot() {
  if (!isStandalone) {
    // 只读引导：绝不实例化存储、绝不建库、绝不写入
    guideEl.hidden = false;
    appEl.innerHTML = `<div class="page"><div class="card"><h2>记一笔</h2>
      <p>请按上方引导把本页添加到主屏幕，然后从主屏图标打开。当前为 Safari 预览模式，不提供任何写入功能。</p></div></div>`;
    return;
  }

  guideEl.hidden = true;
  await registerSW();

  let ctx = { exportDays: null, schemaVersion: null };
  try {
    const { IndexedDbAdapter } = await import('./storage/indexeddb-adapter.js');
    const { LedgerRepository } = await import('./core/repository.js');
    const adapter = new IndexedDbAdapter();
    await adapter.open();
    // Repository 已就绪，但框架阶段不调用任何写方法
    const repo = new LedgerRepository(adapter);
    const meta = await repo.getMeta();
    ctx = {
      exportDays: daysSince(meta?.lastExportedAt),
      schemaVersion: meta?.schemaVersion ?? null
    };
    window.__jiyibi = { adapter, repo }; // 供下一轮接线与冒烟调试
  } catch (err) {
    console.error('[记一笔] 存储初始化失败', err);
    ctx.initError = String(err?.message || err);
  }

  renderShell(ctx);
}

boot();
