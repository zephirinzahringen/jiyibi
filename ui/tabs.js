/**
 * 四个 Tab 的框架空页面。
 * 所有写入/导出按钮都只带 data-action，由 app.js 统一弹「下一轮接入」提示，
 * 框架阶段不碰 IndexedDB —— 避免留下半截脏数据。
 */
export const TABS = [
  { key: 'home', label: '首页', icon: '◉' },
  { key: 'add', label: '记一笔', icon: '＋' },
  { key: 'stats', label: '统计', icon: '◔' },
  { key: 'settings', label: '设置', icon: '⚙' }
];

const head = (title, desc) => `
  <header class="page-head"><h1>${title}</h1><p>${desc}</p></header>`;

function home(ctx) {
  const exportTip = ctx.exportDays === null
    ? '尚未导出过快照 · 建议每周一次'
    : `距上次导出 ${ctx.exportDays} 天`;
  return `
    ${head('记一笔', '数据只在这台手机里 · 全离线可用')}
    <div class="hero">
      <div class="label">本月结余（框架占位）</div>
      <div class="amount">¥0.00</div>
      <div class="row">
        <div><span>支出</span><b class="expense">¥0.00</b></div>
        <div><span>收入</span><b class="income">¥0.00</b></div>
      </div>
    </div>
    <button class="big-add" type="button" data-action="go-add">＋　记一笔</button>
    <div class="card">
      <h2>最近 5 笔</h2>
      <div class="skeleton w80"></div><div class="skeleton w60"></div><div class="skeleton w40"></div>
      <p>列表与表单下一轮接入；存储层、统计口径、导出恢复已就绪。</p>
    </div>
    <div class="card"><h2>备份状态</h2><p>${exportTip}</p></div>
    ${ctx.initError ? `<div class="card"><h2>存储初始化异常</h2><p>${ctx.initError}</p></div>` : ''}
  `;
}

function add() {
  return `
    ${head('记一笔', '金额 · 分类 · 账户 · 日期 · 备注')}
    <div class="card">
      <h2>表单占位</h2>
      <div class="skeleton w40"></div><div class="skeleton w80"></div>
      <div class="skeleton w60"></div><div class="skeleton w80"></div>
      <p>下一轮接 Repository.addTransaction()：单笔单事务、提交即落盘、不做乐观更新。</p>
    </div>
    <div class="card">
      <h2>两个开关（已定稿）</h2>
      <p><span class="tag">工作账户不计入个人收支</span><span class="tag">不计入统计（账户间搬钱对冲）</span></p>
      <p>选账户时自动带作用域；不新增流水类型、不增加操作步骤。</p>
    </div>
    <button class="big-add" type="button" data-action="save" data-hint="保存表单下一轮接入">保存（占位）</button>
  `;
}

function stats() {
  return `
    ${head('统计', '月 / 周 / 年 · 分类占比 · 收支趋势 · 账户余额')}
    <div class="card">
      <h2>口径</h2>
      <p>默认排除工作账户与软删除流水；「包含工作账户」开关可切全量。规则只在 core/statistics.js 实现一处。</p>
      <p><span class="tag">自然日 / 自然月</span><span class="tag">系统时区</span><span class="tag">金额按分累加</span></p>
    </div>
    <div class="card">
      <h2>分类占比 · 环形图</h2>
      <div class="skeleton w60"></div><div class="skeleton w80"></div>
    </div>
    <div class="card">
      <h2>收支趋势 · 折线</h2>
      <div class="skeleton w40"></div><div class="skeleton w80"></div><div class="skeleton w60"></div>
    </div>
    <div class="card"><h2>包含工作账户</h2><p>开关占位，默认关闭。</p></div>
  `;
}

function settings(ctx) {
  const exportTip = ctx.exportDays === null
    ? '尚未导出 · 现在就导一份最稳妥'
    : `距上次导出 ${ctx.exportDays} 天${ctx.exportDays >= 7 ? ' · 建议今天导一份' : ''}`;
  return `
    ${head('设置', '账户 · 周期账 · 搜索 · 导出恢复')}
    <div class="card">
      <h2>数据备份</h2>
      <p>${exportTip}</p>
      <p>纯本地 + 手动导出，没有自动兜底。手机丢了 / 刷机 / 误删图标都会丢，导出频率就是唯一保险。</p>
      <p><button type="button" data-action="export-json" data-hint="JSON 快照下载交互下一轮接入">导出 JSON 快照</button>
         <button type="button" data-action="export-csv" data-hint="CSV 明细下载交互下一轮接入">导出 CSV 明细</button>
         <button type="button" data-action="restore" data-hint="恢复交互下一轮接入">从快照恢复</button></p>
    </div>
    <div class="card">
      <h2>账户</h2>
      <p>分「个人 / 工作」两组显示余额；首次启动预置现金、微信支付、银行卡 + 一个「工作」账户，可改名或删除。</p>
      <p>余额 = 初始余额 + 有效流水实时累加，不落库字段。</p>
    </div>
    <div class="card">
      <h2>周期账选项（已定稿）</h2>
      <p><span class="tag">每月固定日</span><span class="tag">每周选星期几</span><span class="tag">每隔 N 天</span><span class="tag">每年月日</span></p>
      <p><span class="tag">31 号顺延月末（默认）</span><span class="tag">或跳过当月</span></p>
      <p><span class="tag">永不 / 到指定日期 / 共 N 次</span><span class="tag">到期自动生成 + 启动补跑</span></p>
    </div>
    <div class="card">
      <h2>搜索</h2>
      <p>关键词 + 日期区间 + 分类/账户多选 + 金额区间。Web 壳首版用索引 + 内存过滤；FTS5 仅在原生预留壳规划。</p>
      <p>搜索与导出始终包含工作账户和软删除记录，绝不漏数据。</p>
    </div>
    <div class="card">
      <h2>关于</h2>
      <p>appId <code>com.jiyibi.personal</code> · schema v${ctx.schemaVersion ?? '—'} · CNY · 金额单位「分」</p>
      <p>不上锁 · 不做预算提醒 · 不做云同步 · 0 元/年</p>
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
