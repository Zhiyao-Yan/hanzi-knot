/**
 * ui.ts — 单页应用交互层（唯一依赖 DOM 的模块）。
 */

import { Wall, parseWallKey, wallKey } from './lattice';
import {
  Bitmap,
  makeBitmap,
  cloneBitmap,
  getCell,
  setCell,
  bitmapToWalls,
  checkerboardViolations,
  autoFixBitmap,
  openGaps,
  parityOK,
  fixParity,
  repairToSingleLoop,
  polishGaps,
  computeStats,
  RepairOp,
} from './repair';
import { renderSVG, defaultOptions, RenderOptions } from './render';
import { YAO_N, YAO_WALLS } from './yao';

interface AppState {
  N: number;
  bitmap: Bitmap;
  walls: Set<string>;
  ops: RepairOp[];
}

const state: AppState = {
  N: 15,
  bitmap: makeBitmap(15),
  walls: new Set(),
  ops: [],
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------- 汉字栅格化 ----------

function rasterizeChar(ch: string, font: string, N: number, threshold: number): Bitmap {
  const px = 512;
  const cv = document.createElement('canvas');
  cv.width = px;
  cv.height = px;
  const ctx = cv.getContext('2d', { willReadFrequently: true })!;
  ctx.clearRect(0, 0, px, px);
  ctx.fillStyle = '#000';
  ctx.font = `${Math.floor(px * 0.9)}px ${font}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(ch, px / 2, px * 0.54);
  const img = ctx.getImageData(0, 0, px, px).data;
  const ink = (x: number, y: number) => img[(y * px + x) * 4 + 3] > 100;
  // 墨迹包围盒
  let minX = px, minY = px, maxX = -1, maxY = -1;
  for (let y = 0; y < px; y++)
    for (let x = 0; x < px; x++)
      if (ink(x, y)) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
  const bm = makeBitmap(N);
  if (maxX < 0) return bm;
  const S = N - 2; // 安全区 (N-2)×(N-2)，格坐标 1..N-2
  const w = maxX - minX + 1;
  const h = maxY - minY + 1;
  const scale = Math.max(w, h) / S;
  const ox = minX + (w - S * scale) / 2;
  const oy = minY + (h - S * scale) / 2;
  for (let gy = 0; gy < S; gy++)
    for (let gx = 0; gx < S; gx++) {
      const x0 = Math.round(ox + gx * scale);
      const y0 = Math.round(oy + gy * scale);
      const x1 = Math.round(ox + (gx + 1) * scale);
      const y1 = Math.round(oy + (gy + 1) * scale);
      let hit = 0;
      let tot = 0;
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          if (x < 0 || x >= px || y < 0 || y >= px) continue;
          tot++;
          if (ink(x, y)) hit++;
        }
      if (tot > 0 && hit / tot > threshold) setCell(bm, gx + 1, gy + 1, true);
    }
  return bm;
}

// ---------- 像素编辑器 ----------

function renderEditor(): void {
  const { N, bitmap, walls } = state;
  const derived = new Set(bitmapToWalls(bitmap).map(wallKey));
  const viols = checkerboardViolations(bitmap);
  const badCells = new Set<number>();
  for (const [x, y] of viols)
    for (const [cx, cy] of [[x, y], [x + 1, y], [x, y + 1], [x + 1, y + 1]])
      if (getCell(bitmap, cx, cy)) badCells.add(cy * N + cx);

  const parts: string[] = [];
  parts.push(`<svg viewBox="-0.2 -0.2 ${N + 0.4} ${N + 0.4}" id="editor-svg">`);
  parts.push(`<rect x="0" y="0" width="${N}" height="${N}" fill="#fff" stroke="none"/>`);
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const occ = getCell(bitmap, x, y);
      const bad = badCells.has(y * N + x);
      const fill = bad ? 'rgba(220,60,60,0.85)' : occ ? 'rgba(196,160,226,0.9)' : 'rgba(240,236,246,0.6)';
      parts.push(
        `<rect data-x="${x}" data-y="${y}" x="${x + 0.04}" y="${y + 0.04}" width="0.92" height="0.92" rx="0.12" fill="${fill}"/>`
      );
    }
  // 安全区
  parts.push(
    `<rect x="1" y="1" width="${N - 2}" height="${N - 2}" fill="none" stroke="rgba(192,230,242,0.9)" stroke-width="0.08" stroke-dasharray="0.3 0.2"/>`
  );
  // 墙图叠加：实墙紫、缺口粉虚线、额外墙（延长等）蓝
  const wallLine = (w: Wall) =>
    w.t === 'V'
      ? `x1="${w.a}" y1="${w.b}" x2="${w.a}" y2="${w.b + 1}"`
      : `x1="${w.a}" y1="${w.b}" x2="${w.a + 1}" y2="${w.b}"`;
  for (const k of walls) {
    const w = parseWallKey(k);
    const extra = !derived.has(k);
    parts.push(
      `<line ${wallLine(w)} stroke="${extra ? 'rgb(64,150,200)' : 'rgb(118,83,156)'}" stroke-width="0.14" stroke-linecap="round"/>`
    );
  }
  for (const k of derived)
    if (!walls.has(k)) {
      parts.push(
        `<line ${wallLine(parseWallKey(k))} stroke="rgb(242,155,194)" stroke-width="0.12" stroke-dasharray="0.18 0.14" stroke-linecap="round"/>`
      );
    }
  parts.push('</svg>');
  $('editor').innerHTML = parts.join('');
  const svg = document.getElementById('editor-svg')!;
  svg.addEventListener('click', (ev) => {
    const t = ev.target as SVGElement;
    const xs = t.getAttribute('data-x');
    const ys = t.getAttribute('data-y');
    if (xs === null || ys === null) return;
    const x = +xs;
    const y = +ys;
    if (x < 1 || x > N - 2 || y < 1 || y > N - 2) {
      message('字形须留在安全区（虚线框）内');
      return;
    }
    setCell(state.bitmap, x, y, !getCell(state.bitmap, x, y));
    resetWallsFromBitmap('手动编辑格子');
    refresh();
  });
}

/** 位图变更后：墙图回到边界墙，清空操作日志 */
function resetWallsFromBitmap(reason: string): void {
  state.walls = new Set(bitmapToWalls(state.bitmap).map(wallKey));
  if (state.ops.length > 0) message(`${reason} — 已重置墙图与操作日志`);
  state.ops = [];
}

// ---------- 统计与操作日志 ----------

function refreshStats(): void {
  const s = computeStats(state.N, state.walls, state.bitmap);
  const viols = checkerboardViolations(state.bitmap).length;
  const cell = (label: string, value: string | number, cls = '') =>
    `<div class="stat ${cls}"><b>${value}</b>${label}</div>`;
  $('stats').innerHTML = [
    cell('墙数', s.wallCount),
    cell('轮廓数', s.contourCount),
    cell('缺口数', s.gapCount),
    cell('奇偶校验', s.parityOK ? '✓ 通过' : '✗ 不符', s.parityOK ? 'good' : 'bad'),
    cell('当前环数', s.loops, s.loops === 1 ? 'good' : 'bad'),
    cell('最长环', s.maxLen),
    cell('最短环', s.minLen),
    cell('位图违规', viols, viols === 0 ? 'good' : 'bad'),
  ].join('');
  const ol = $('ops-list');
  ol.innerHTML = state.ops
    .map((op, k) => `<li>[${op.kind}] ${op.label}${k === state.ops.length - 1 ? ' <em>(可撤销)</em>' : ''}</li>`)
    .join('');
}

function undoLastOp(): void {
  const op = state.ops.pop();
  if (!op) {
    message('没有可撤销的操作');
    return;
  }
  for (const w of op.added) state.walls.delete(wallKey(w));
  for (const w of op.removed) state.walls.add(wallKey(w));
  if (op.kind === 'flip' && op.cell) {
    setCell(state.bitmap, op.cell[0], op.cell[1], !getCell(state.bitmap, op.cell[0], op.cell[1]));
  }
  message(`已撤销：${op.label}`);
}

// ---------- 渲染预览 ----------

function currentRenderOptions(): Partial<RenderOptions> {
  const hexToRgb = (hex: string) => {
    const v = parseInt(hex.slice(1), 16);
    return `rgb(${(v >> 16) & 255}, ${(v >> 8) & 255}, ${v & 255})`;
  };
  const pinkA = ($('opt-color-a') as HTMLInputElement).value;
  return {
    ribbonWidth: +($('opt-ribbon') as HTMLInputElement).value,
    filletRadius: +($('opt-fillet') as HTMLInputElement).value,
    showWalls: ($('opt-walls') as HTMLInputElement).checked,
    invertWeave: ($('opt-invert') as HTMLInputElement).checked,
    highlight: ($('opt-highlight') as HTMLInputElement).checked,
    colors: {
      ...defaultOptions.colors,
      ribbonA: hexToRgb(pinkA),
      outline: hexToRgb(($('opt-color-outline') as HTMLInputElement).value),
    },
  };
}

let lastSVG = '';

function renderPreview(): void {
  try {
    lastSVG = renderSVG(state.N, [...state.walls].map(parseWallKey), currentRenderOptions());
    $('preview').innerHTML = lastSVG;
  } catch (e) {
    $('preview').innerHTML = `<p class="hint">渲染失败：${(e as Error).message}</p>`;
  }
}

function refresh(): void {
  renderEditor();
  refreshStats();
  renderPreview();
  saveHash();
}

function message(text: string): void {
  $('export-msg').textContent = text;
}

// ---------- URL hash 持久化 ----------

function saveHash(): void {
  const bmHex: string[] = [];
  for (let i = 0; i < state.bitmap.cells.length; i += 4) {
    let v = 0;
    for (let k = 0; k < 4; k++) if (state.bitmap.cells[i + k]) v |= 1 << k;
    bmHex.push(v.toString(16));
  }
  const payload = { v: 1, N: state.N, bm: bmHex.join(''), w: [...state.walls].join(';') };
  history.replaceState(null, '', '#' + btoa(JSON.stringify(payload)));
}

function loadHash(): boolean {
  if (!location.hash || location.hash.length < 2) return false;
  try {
    const payload = JSON.parse(atob(location.hash.slice(1)));
    if (payload.v !== 1) return false;
    state.N = payload.N;
    state.bitmap = makeBitmap(state.N);
    const hex: string = payload.bm;
    for (let i = 0; i < hex.length; i++) {
      const v = parseInt(hex[i], 16);
      for (let k = 0; k < 4; k++)
        if (v & (1 << k)) state.bitmap.cells[i * 4 + k] = 1;
    }
    state.walls = new Set(payload.w ? payload.w.split(';') : []);
    state.ops = [];
    return true;
  } catch {
    return false;
  }
}

// ---------- 导出 ----------

function downloadBlob(blob: Blob, name: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

function exportPNG(scale: number): void {
  const svgBlob = new Blob([lastSVG], { type: 'image/svg+xml' });
  const url = URL.createObjectURL(svgBlob);
  const img = new Image();
  img.onload = () => {
    const cv = document.createElement('canvas');
    cv.width = img.width * scale;
    cv.height = img.height * scale;
    const ctx = cv.getContext('2d')!;
    ctx.drawImage(img, 0, 0, cv.width, cv.height);
    cv.toBlob((b) => {
      if (b) downloadBlob(b, `knot@${scale}x.png`);
      URL.revokeObjectURL(url);
    });
  };
  img.src = url;
}

// ---------- 初始化与事件绑定 ----------

export function init(): void {
  // N 选择：奇数 9–25
  const nSel = $('n-select') as HTMLSelectElement;
  for (let n = 9; n <= 25; n += 2) {
    const o = document.createElement('option');
    o.value = String(n);
    o.textContent = `N = ${n}`;
    if (n === 15) o.selected = true;
    nSel.appendChild(o);
  }

  $('btn-rasterize').addEventListener('click', async () => {
    const ch = ($('char-input') as HTMLInputElement).value.trim();
    if (!ch) return message('请输入一个汉字');
    await document.fonts.ready;
    state.N = +nSel.value;
    const font = ($('font-select') as HTMLSelectElement).value;
    const threshold = +($('threshold') as HTMLInputElement).value;
    state.bitmap = rasterizeChar([...ch][0], font, state.N, threshold);
    resetWallsFromBitmap('栅格化');
    message('已栅格化 — 15×15 下自动效果通常需要手工润色，请在编辑器里修字形');
    refresh();
  });

  $('btn-load-yao').addEventListener('click', () => {
    state.N = YAO_N;
    nSel.value = String(YAO_N);
    state.bitmap = makeBitmap(YAO_N);
    state.walls = new Set(YAO_WALLS.map(wallKey));
    state.ops = [];
    message('已载入瑶字黄金墙图（134 墙，单环 900）');
    refresh();
  });

  $('btn-autofix').addEventListener('click', () => {
    const { fixed, changed } = autoFixBitmap(state.bitmap);
    state.bitmap = fixed;
    resetWallsFromBitmap('位图约束修复');
    message(`已修复位图约束，改动 ${changed.length} 格`);
    refresh();
  });

  $('btn-gaps').addEventListener('click', () => {
    const walls = [...state.walls].map(parseWallKey);
    const { kept, gaps } = openGaps(state.N, walls);
    if (gaps.length === 0) return message('墙图无闭圈，无需开缺口');
    state.walls = new Set(kept.map(wallKey));
    state.ops.push({ kind: 'gap', label: `开 ${gaps.length} 个缺口`, added: [], removed: gaps });
    message(`已开 ${gaps.length} 个缺口（每个独立圈一条非森林边）`);
    refresh();
  });

  $('btn-parity').addEventListener('click', () => {
    if (parityOK(state.N, state.walls.size)) {
      message(`奇偶校验通过：环数 ≡ N + 墙数 (mod 2) ⇒ 单环可达`);
    } else {
      const removed = fixParity(state.N, state.walls);
      if (removed) {
        state.ops.push({ kind: 'parity', label: `奇偶修正：删 ${wallKey(removed)}`, added: [], removed: [removed] });
        message(`奇偶不符 — 已删除一条端点墙 ${wallKey(removed)} 修正`);
      } else {
        message('奇偶不符且找不到可删的端点墙，请先开缺口');
      }
    }
    refresh();
  });

  $('btn-repair').addEventListener('click', () => {
    // 完整链条：开缺口 → 奇偶 → 修复
    let walls = [...state.walls].map(parseWallKey);
    const { kept, gaps } = openGaps(state.N, walls);
    if (gaps.length > 0) {
      state.walls = new Set(kept.map(wallKey));
      state.ops.push({ kind: 'gap', label: `开 ${gaps.length} 个缺口`, added: [], removed: gaps });
    }
    const removed = fixParity(state.N, state.walls);
    if (removed)
      state.ops.push({ kind: 'parity', label: `奇偶修正：删 ${wallKey(removed)}`, added: [], removed: [removed] });
    const result = repairToSingleLoop(state.N, [...state.walls].map(parseWallKey), state.bitmap);
    state.walls = result.walls;
    if (result.bitmap) state.bitmap = result.bitmap;
    state.ops.push(...result.ops);
    if (result.failure) {
      message(`修复失败：${result.failure}（当前环数 ${result.loops}）`);
    } else {
      message(
        `已修复为单环 ✓ 共 ${result.ops.length} 步（追踪 ${result.traceCount} 次，翻转 ${result.flipCount} 次）`
      );
    }
    refresh();
  });

  $('btn-polish').addEventListener('click', () => {
    const ops = polishGaps(state.N, state.walls, state.bitmap);
    state.ops.push(...ops);
    message(ops.length > 0 ? `已滑动 ${ops.length} 次缺口至轮廓右下侧` : '缺口已在最佳位置');
    refresh();
  });

  $('btn-undo').addEventListener('click', () => {
    undoLastOp();
    refresh();
  });

  for (const id of ['opt-ribbon', 'opt-fillet', 'opt-color-a', 'opt-color-outline', 'opt-walls', 'opt-invert', 'opt-highlight']) {
    $(id).addEventListener('input', renderPreview);
  }

  $('btn-svg').addEventListener('click', () => {
    downloadBlob(new Blob([lastSVG], { type: 'image/svg+xml' }), 'knot.svg');
  });
  $('btn-png2').addEventListener('click', () => exportPNG(2));
  $('btn-png4').addEventListener('click', () => exportPNG(4));
  $('btn-share').addEventListener('click', async () => {
    saveHash();
    await navigator.clipboard.writeText(location.href);
    message('分享链接已复制到剪贴板');
  });

  // 启动：hash 恢复，否则载入瑶字样例
  if (!loadHash()) {
    state.N = YAO_N;
    state.walls = new Set(YAO_WALLS.map(wallKey));
  }
  ($('n-select') as HTMLSelectElement).value = String(state.N);
  refresh();
}
