/**
 * 纯 SVG 图表（零第三方库，跟随深色模式用 currentColor / CSS 变量）
 * 只做数据映射，不引 Chart.js 之类，保持 Koder 可直接改。
 */
import { esc, money } from './format.js';

const PALETTE = [
  '#3b7cff', '#f2635f', '#2fae76', '#f0a63c',
  '#8a7cf0', '#38b8c4', '#e46fa8', '#9aa0ad'
];

/** 分类占比环形图：top 6 + 其他
 * ★ v1.5.0：存在负数支出（冲减）时，净支出合计会小于正分类之和。
 *   分母改用「正分类之和」，扇区加起来才正好一圈，不会出现占比 >100%；
 *   圆心仍显示净支出合计（含冲减），口径不变。负分类不画进环，但在明细里保留。
 */
export function donutChart(byCategory, totalMinor) {
  const items = (byCategory || []).filter((x) => x.amountMinor > 0);
  const denom = items.reduce((s, x) => s + x.amountMinor, 0);
  if (!items.length || denom <= 0) {
    return `<div class="chart-empty">本期没有支出记录</div>`;
  }
  const top = items.slice(0, 6);
  const rest = items.slice(6).reduce((s, x) => s + x.amountMinor, 0);
  if (rest > 0) top.push({ name: '其他', amountMinor: rest });

  const R = 52, C = 2 * Math.PI * R;
  let acc = 0;
  const rings = top.map((item, i) => {
    const len = (item.amountMinor / denom) * C;
    const seg = `<circle cx="70" cy="70" r="${R}" fill="none"
      stroke="${PALETTE[i % PALETTE.length]}" stroke-width="20"
      stroke-dasharray="${len.toFixed(2)} ${(C - len).toFixed(2)}"
      stroke-dashoffset="${(-acc).toFixed(2)}"
      transform="rotate(-90 70 70)"></circle>`;
    acc += len;
    return seg;
  }).join('');

  const legend = top.map((item, i) => `
    <div class="legend-row">
      <span class="dot" style="background:${PALETTE[i % PALETTE.length]}"></span>
      <span class="legend-name">${esc(item.name)}</span>
      <span class="legend-val">${money(item.amountMinor)}</span>
      <span class="legend-pct">${((item.amountMinor / denom) * 100).toFixed(1)}%</span>
    </div>`).join('');

  return `
    <div class="donut-wrap">
      <svg class="donut" viewBox="0 0 140 140" role="img" aria-label="分类占比环形图">
        <circle cx="70" cy="70" r="${R}" fill="none" stroke="var(--surface-2)" stroke-width="20"></circle>
        ${rings}
        <text x="70" y="65" text-anchor="middle" class="donut-label">支出合计</text>
        <text x="70" y="88" text-anchor="middle" class="donut-total">${money(totalMinor)}</text>
      </svg>
      <div class="legend">${legend}</div>
    </div>`;
}

/** 收支趋势折线：支出 / 收入两条线，按日期聚合 */
export function trendChart(trend) {
  const pts = (trend || []).slice(-31);
  if (pts.length < 2) {
    return `<div class="chart-empty">至少两天的记录才能画趋势</div>`;
  }
  const W = 320, H = 150, PAD_L = 8, PAD_R = 8, PAD_T = 14, PAD_B = 24;
  const max = Math.max(1, ...pts.map((p) => Math.max(p.incomeMinor, p.expenseMinor)));
  const x = (i) => PAD_L + (i / (pts.length - 1)) * (W - PAD_L - PAD_R);
  // ★ v1.5.0：某天净支出可能为负（冲减大于支出），clamp 到基线避免折线画出画布
  const y = (v) => H - PAD_B - (Math.max(0, v) / max) * (H - PAD_T - PAD_B);
  const path = (key) => pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[key]).toFixed(1)}`).join(' ');
  const grid = [0.25, 0.5, 0.75, 1].map((r) => {
    const gy = H - PAD_B - r * (H - PAD_T - PAD_B);
    return `<line x1="${PAD_L}" y1="${gy}" x2="${W - PAD_R}" y2="${gy}" stroke="var(--line)" stroke-width="1"></line>`;
  }).join('');

  return `
    <svg class="trend" viewBox="0 0 ${W} ${H}" role="img" aria-label="收支趋势折线图">
      ${grid}
      <path d="${path('expenseMinor')}" fill="none" stroke="var(--expense)" stroke-width="2.5"
        stroke-linejoin="round" stroke-linecap="round"></path>
      <path d="${path('incomeMinor')}" fill="none" stroke="var(--income)" stroke-width="2.5"
        stroke-linejoin="round" stroke-linecap="round"></path>
      <text x="${PAD_L}" y="${H - 6}" class="axis-label">${esc(pts[0].date.slice(5))}</text>
      <text x="${W - PAD_R}" y="${H - 6}" text-anchor="end" class="axis-label">${esc(pts[pts.length - 1].date.slice(5))}</text>
      <text x="${W - PAD_R}" y="${PAD_T}" text-anchor="end" class="axis-label">峰值 ${money(max)}</text>
    </svg>
    <div class="chart-key">
      <span><i style="background:var(--expense)"></i>支出</span>
      <span><i style="background:var(--income)"></i>收入</span>
    </div>`;
}
