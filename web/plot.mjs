import { measure } from './lib/profile.mjs';
import { l, fmt } from './copy.mjs';

const plot = document.getElementById('plot');
const margin = 40;
const short = n => n >= 1e6 ? +(n / 1e6).toFixed(1) + 'M' : n >= 10_000 ? Math.round(n / 1000) + 'k' : fmt(n);
export function extent(p, capacity = 0) {
  // Always include all quick presets, even for a six-request local trace.
  return Math.log2(Math.min(1e9 + 1, 2 ** Math.ceil(Math.log2(
    Math.max(65536, (p.curve.at(-1)?.[0] ?? 0) + 1, capacity + 1)))));
}
export const fromFraction = (x, scale) => Math.round(2 ** (x * scale) - 1);
export function readPosition(e, scale) {
  const rect = plot.getBoundingClientRect();
  const f = (e.clientX - rect.left - margin) / (rect.width - margin - 18);
  return fromFraction(Math.min(1, Math.max(0, f)), scale);
}

export function draw(p, m, scale) {
  const w = plot.clientWidth, h = plot.clientHeight;
  if (w < 120 || h < 90) return;
  plot.setAttribute('viewBox', `0 0 ${w} ${h}`);
  plot.setAttribute('aria-label', l(
    `At ${m.capacity} blocks, ${m.reusePercent.toFixed(2)}% of all input tokens are reused`,
    `每副本 ${m.capacity} 块，输入复用率 ${m.reusePercent.toFixed(2)}%`));
  const bottom = h - 25, right = w - 18, width = right - margin;
  const ceiling = p.reusable / p.input * 100;
  const max = Math.max(10, Math.ceil(ceiling / 10) * 10);
  const x = n => margin + Math.log2(n + 1) / scale * width;
  const y = pct => bottom - pct / max * (bottom - 14);
  const sx = x(m.capacity), sy = y(m.reusePercent);
  let grid = '';
  const step = max > 60 ? 20 : max === 10 ? 2 : max <= 30 ? 5 : 10;
  for (let tick = 0; tick <= max; tick += step) {
    grid += `<path class="guide" d="M${margin} ${y(tick)}H${right}"/><text x="${margin - 8}" y="${y(tick)+4}" text-anchor="end">${tick}%</text>`;
  }
  const stride = Math.max(1, Math.ceil(scale / Math.max(2, Math.floor(width / 82))));
  for (let i = 0; i <= scale; i += stride) {
    const n = i ? 2 ** i : 0;
    const tx = Math.min(w - 23, x(n));
    grid += `<text x="${tx}" y="${h-4}" text-anchor="middle">${short(n)}</text>`;
  }
  const steps = Math.ceil(width * 1.5);
  const ranks = new Set([m.capacity, Math.max(0, m.capacity - 1)]);
  for (let i = 0; i <= steps; i++) ranks.add(fromFraction(i / steps, scale));
  let path = `M${margin} ${bottom}`;
  for (const n of [...ranks].sort((a,b) => a-b)) {
    path += `H${x(n).toFixed(2)}V${y(measure(p, n).reusePercent).toFixed(2)}`;
  }
  const tw = fmt(m.capacity).length * 7.4 + 24;
  const tx = Math.max(margin, Math.min(right - tw, sx - tw / 2));
  const ty = sy > 52 ? sy - 44 : sy + 19;
  // This SVG contains only numeric model outputs, never source strings.
  plot.innerHTML = `<defs><linearGradient id="shade" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#2bb68a" stop-opacity=".26"/>
      <stop offset="1" stop-color="#2bb68a" stop-opacity=".025"/></linearGradient></defs>
    ${grid}
    <path fill="url(#shade)" d="${path}V${bottom}H${margin}Z"/>
    <path class="line" d="${path}"/>
    <path stroke="#0a6f55" stroke-width="1.3" stroke-dasharray="4 4" d="M${sx} ${sy}V${bottom}"/>
    <circle cx="${sx}" cy="${sy}" r="12" fill="#008567" fill-opacity=".12"/>
    <circle cx="${sx}" cy="${sy}" r="6" fill="#007554" stroke="#fff" stroke-width="2.5"/>
    <rect x="${tx}" y="${ty}" width="${tw}" height="25" rx="6" fill="#123e35"/>
    <text x="${tx+tw/2}" y="${ty+17}" text-anchor="middle" class="label">${fmt(m.capacity)}</text>`;
}
