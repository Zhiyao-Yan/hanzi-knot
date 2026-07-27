/**
 * ui.ts — 单页应用交互层（唯一依赖 DOM 的模块）。
 */

import { Wall, parseWallKey, wallKey } from './lattice';
import {
  Bitmap,
  makeBitmap,
  getCell,
  setCell,
  bitmapToWalls,
  checkerboardViolations,
  autoFixBitmap,
  openGaps,
  fixParity,
  repairToSingleLoop,
  polishGaps,
  computeStats,
  RepairOp,
} from './repair';
import { renderSVG, defaultOptions, RenderOptions } from './render';
import { YAO_N, YAO_WALLS, YAO_ROWS } from './yao';

/** 瑶字位图：由 YAO_ROWS 字面量构建 */
function yaoBitmap(): Bitmap {
  const bm = makeBitmap(YAO_N);
  YAO_ROWS.forEach((row, y) => {
    [...row].forEach((c, x) => {
      if (c === '#') setCell(bm, x, y, true);
    });
  });
  return bm;
}

interface AppState {
  N: number;
  bitmap: Bitmap;
  walls: Set<string>;
  ops: RepairOp[];
  /** 编辑器模式：cell = 选取格子（翻转占用），wall = 选取墙（单独增删墙） */
  editMode: 'cell' | 'wall';
  /** 当前汉字，用于导出文件命名（未栅格化时为空） */
  char: string;
}

const state: AppState = {
  N: 15,
  bitmap: makeBitmap(15),
  walls: new Set(),
  ops: [],
  editMode: 'cell',
  char: '',
};

/** 渲染风格预设：常见配色系（马卡龙 / 中国传统色 / 莫兰迪等） */
interface StylePreset {
  name: string;
  colors: { outline: string; ribbonA: string; ribbonB: string; background: string; frame: string };
  /** 环数 >1 时的逐环区分色，与风格同一色系 */
  loopColors: string[];
}
const STYLE_PRESETS: StylePreset[] = [
  {
    name: '马卡龙',
    colors: { outline: 'rgb(118, 83, 156)', ribbonA: 'rgb(242, 155, 194)', ribbonB: 'rgb(244, 187, 215)', background: 'rgb(255, 253, 254)', frame: 'rgb(192, 230, 242)' },
    loopColors: ['rgb(242, 155, 194)', 'rgb(148, 120, 196)', 'rgb(126, 192, 230)', 'rgb(247, 202, 136)', 'rgb(154, 205, 158)', 'rgb(228, 147, 124)'],
  },
  {
    name: '青花瓷',
    colors: { outline: 'rgb(0, 52, 114)', ribbonA: 'rgb(23, 124, 176)', ribbonB: 'rgb(143, 193, 217)', background: 'rgb(248, 251, 253)', frame: 'rgb(184, 217, 232)' },
    loopColors: ['rgb(23, 124, 176)', 'rgb(75, 92, 196)', 'rgb(102, 180, 226)', 'rgb(46, 78, 126)', 'rgb(22, 169, 169)', 'rgb(140, 158, 206)'],
  },
  {
    name: '朱砂红',
    colors: { outline: 'rgb(124, 24, 35)', ribbonA: 'rgb(195, 39, 43)', ribbonB: 'rgb(240, 161, 132)', background: 'rgb(253, 246, 236)', frame: 'rgb(240, 214, 149)' },
    loopColors: ['rgb(195, 39, 43)', 'rgb(240, 124, 64)', 'rgb(158, 16, 64)', 'rgb(230, 180, 84)', 'rgb(133, 66, 32)', 'rgb(240, 161, 132)'],
  },
  {
    name: '莫兰迪',
    colors: { outline: 'rgb(107, 122, 104)', ribbonA: 'rgb(150, 164, 139)', ribbonB: 'rgb(207, 216, 205)', background: 'rgb(247, 246, 242)', frame: 'rgb(216, 206, 184)' },
    loopColors: ['rgb(150, 164, 139)', 'rgb(178, 150, 158)', 'rgb(139, 158, 173)', 'rgb(196, 178, 142)', 'rgb(120, 132, 120)', 'rgb(180, 166, 190)'],
  },
  {
    name: '翡翠',
    colors: { outline: 'rgb(47, 79, 67)', ribbonA: 'rgb(62, 180, 137)', ribbonB: 'rgb(159, 216, 192)', background: 'rgb(244, 250, 247)', frame: 'rgb(191, 227, 210)' },
    loopColors: ['rgb(62, 180, 137)', 'rgb(30, 120, 96)', 'rgb(140, 200, 120)', 'rgb(0, 150, 136)', 'rgb(190, 168, 90)', 'rgb(96, 178, 178)'],
  },
  {
    name: '墨玉鎏金',
    colors: { outline: 'rgb(212, 175, 55)', ribbonA: 'rgb(230, 200, 110)', ribbonB: 'rgb(245, 230, 184)', background: 'rgb(29, 43, 58)', frame: 'rgb(66, 80, 102)' },
    loopColors: ['rgb(230, 200, 110)', 'rgb(200, 205, 215)', 'rgb(214, 140, 90)', 'rgb(120, 200, 170)', 'rgb(140, 180, 225)', 'rgb(225, 150, 150)'],
  },
];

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
  const { N, bitmap, walls, editMode } = state;
  const derived = new Set(bitmapToWalls(bitmap).map(wallKey));

  const parts: string[] = [];
  parts.push(`<svg viewBox="-0.2 -0.2 ${N + 0.4} ${N + 0.4}" id="editor-svg">`);
  parts.push(`<rect x="0" y="0" width="${N}" height="${N}" fill="#fff" stroke="none"/>`);
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const occ = getCell(bitmap, x, y);
      const fill = occ ? 'rgba(196,160,226,0.9)' : 'rgba(240,236,246,0.6)';
      parts.push(
        `<rect data-x="${x}" data-y="${y}" x="${x + 0.04}" y="${y + 0.04}" width="0.92" height="0.92" rx="0.12" fill="${fill}"/>`
      );
    }
  // 安全区
  parts.push(
    `<rect x="1" y="1" width="${N - 2}" height="${N - 2}" fill="none" stroke="rgba(192,230,242,0.9)" stroke-width="0.08" stroke-dasharray="0.3 0.2" pointer-events="none"/>`
  );
  // 墙图叠加：位图边界上的墙紫色实线、缺口粉色虚线、不在边界上的墙（单线笔画/修复所加）蓝色
  const wallLine = (w: Wall) =>
    w.t === 'V'
      ? `x1="${w.a}" y1="${w.b}" x2="${w.a}" y2="${w.b + 1}"`
      : `x1="${w.a}" y1="${w.b}" x2="${w.a + 1}" y2="${w.b}"`;
  for (const k of walls) {
    const w = parseWallKey(k);
    const extra = !derived.has(k);
    parts.push(
      `<line ${wallLine(w)} stroke="${extra ? 'rgb(64,150,200)' : 'rgb(118,83,156)'}" stroke-width="0.14" stroke-linecap="round" pointer-events="none"/>`
    );
  }
  for (const k of derived)
    if (!walls.has(k)) {
      parts.push(
        `<line ${wallLine(parseWallKey(k))} stroke="rgb(242,155,194)" stroke-width="0.12" stroke-dasharray="0.18 0.14" stroke-linecap="round" pointer-events="none"/>`
      );
    }
  // 选取墙模式：为全部内部墙槽位铺透明点击热区
  if (editMode === 'wall') {
    const hot = (w: Wall) =>
      parts.push(
        `<line ${wallLine(w)} data-wt="${w.t}" data-wa="${w.a}" data-wb="${w.b}" stroke="rgba(0,0,0,0)" stroke-width="0.34" stroke-linecap="round" pointer-events="stroke" cursor="pointer"/>`
      );
    for (let a = 1; a <= N - 1; a++) for (let b = 0; b <= N - 1; b++) hot({ t: 'V', a, b });
    for (let a = 0; a <= N - 1; a++) for (let b = 1; b <= N - 1; b++) hot({ t: 'H', a, b });
  }
  parts.push('</svg>');
  $('editor').innerHTML = parts.join('');
  const svg = document.getElementById('editor-svg')!;
  svg.addEventListener('click', (ev) => {
    const t = ev.target as SVGElement;
    if (state.editMode === 'wall') {
      const wt = t.getAttribute('data-wt');
      if (wt === null) return;
      const w: Wall = { t: wt as Wall['t'], a: +t.getAttribute('data-wa')!, b: +t.getAttribute('data-wb')! };
      const k = wallKey(w);
      if (state.walls.has(k)) {
        state.walls.delete(k);
        message(`已删墙 ${k}`);
      } else {
        state.walls.add(k);
        message(`已加墙 ${k}`);
      }
      refresh();
      return;
    }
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
  const cell = (label: string, value: string | number, cls = '') =>
    `<div class="stat ${cls}"><b>${value}</b>${label}</div>`;
  $('stats').innerHTML = [
    cell('墙数', s.wallCount),
    cell('缺口数', s.gapCount),
    cell('当前环数', s.loops, s.loops === 1 ? 'good' : 'bad'),
  ].join('');
  const ol = $('ops-list');
  ol.innerHTML = state.ops.map((op) => `<li>[${op.kind}] ${op.label}</li>`).join('');
}

/** 长计算的进行中提示：禁用按钮、显示状态，让浏览器先重绘再开算 */
function runBusy(label: string, fn: () => void): void {
  const status = $('repair-status');
  const btns = [$('btn-repair'), $('btn-polish')] as HTMLButtonElement[];
  const busyText = `${label}进行中…`;
  status.textContent = busyText;
  btns.forEach((b) => (b.disabled = true));
  setTimeout(() => {
    try {
      fn();
    } finally {
      btns.forEach((b) => (b.disabled = false));
      // fn 内若已写完成信息则保留，否则清掉进行中提示
      if (status.textContent === busyText) status.textContent = '';
    }
  }, 30);
}

// ---------- 渲染预览 ----------

function currentRenderOptions(): Partial<RenderOptions> {
  const idx = +($('opt-style') as HTMLSelectElement).value || 0;
  const preset = STYLE_PRESETS[idx] ?? STYLE_PRESETS[0];
  return {
    ribbonWidth: +($('opt-ribbon') as HTMLInputElement).value,
    filletRadius: +($('opt-fillet') as HTMLInputElement).value,
    showWalls: ($('opt-walls') as HTMLInputElement).checked,
    invertWeave: ($('opt-invert') as HTMLInputElement).checked,
    highlight: ($('opt-highlight') as HTMLInputElement).checked,
    colors: { ...defaultOptions.colors, ...preset.colors },
    loopColors: preset.loopColors,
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
  $('repair-status').textContent = text;
}

// ---------- URL hash 持久化 ----------

function saveHash(): void {
  const bmHex: string[] = [];
  for (let i = 0; i < state.bitmap.cells.length; i += 4) {
    let v = 0;
    for (let k = 0; k < 4; k++) if (state.bitmap.cells[i + k]) v |= 1 << k;
    bmHex.push(v.toString(16));
  }
  const payload = { v: 1, N: state.N, bm: bmHex.join(''), w: [...state.walls].join(';'), c: encodeURIComponent(state.char) };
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
    state.char = typeof payload.c === 'string' ? decodeURIComponent(payload.c) : '';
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

/** 导出文件名主体：当前字，未栅格化时回退 */
const fileBase = () => state.char || 'knot';

function exportPNG(scale: number, label: string): void {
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
      if (b) downloadBlob(b, `${fileBase()}-${label}.png`);
      URL.revokeObjectURL(url);
    });
  };
  img.src = url;
}

// ---------- 初始化与事件绑定 ----------

export function init(): void {
  // N 选择：奇数 15–31
  const nSel = $('n-select') as HTMLSelectElement;
  for (let n = 15; n <= 31; n += 2) {
    const o = document.createElement('option');
    o.value = String(n);
    o.textContent = `N = ${n}`;
    if (n === 15) o.selected = true;
    nSel.appendChild(o);
  }

  // 渲染风格选择
  const styleSel = $('opt-style') as HTMLSelectElement;
  STYLE_PRESETS.forEach((p, k) => {
    const o = document.createElement('option');
    o.value = String(k);
    o.textContent = p.name;
    styleSel.appendChild(o);
  });

  // 笔画粗细数值实时显示
  const thickInput = $('thickness') as HTMLInputElement;
  thickInput.addEventListener('input', () => {
    $('thickness-val').textContent = (+thickInput.value).toFixed(2);
  });

  // 编辑器模式切换
  for (const radio of document.querySelectorAll<HTMLInputElement>('input[name="edit-mode"]')) {
    radio.addEventListener('change', () => {
      state.editMode = radio.value as 'cell' | 'wall';
      renderEditor();
    });
  }

  $('btn-rasterize').addEventListener('click', async () => {
    const ch = ($('char-input') as HTMLInputElement).value.trim();
    if (!ch) return message('请输入一个汉字');
    await document.fonts.ready;
    state.N = +nSel.value;
    const font = ($('font-select') as HTMLSelectElement).value;
    // 粗细越大 ⇒ 判定占用所需的墨迹覆盖率越低 ⇒ 笔画越粗
    const threshold = 1 - +thickInput.value;
    state.char = [...ch][0];
    state.bitmap = rasterizeChar(state.char, font, state.N, threshold);
    resetWallsFromBitmap('栅格化');
    message('已栅格化 — 自动效果通常需要手工润色，请在编辑器里修字形');
    refresh();
  });

  $('btn-load-yao').addEventListener('click', () => {
    state.N = YAO_N;
    nSel.value = String(YAO_N);
    state.char = '瑶';
    state.bitmap = yaoBitmap();
    state.walls = new Set(YAO_WALLS.map(wallKey));
    state.ops = [];
    message('已载入瑶字手工案例（134 墙，单环 900）');
    refresh();
  });

  $('btn-repair').addEventListener('click', () => {
    // 一笔画完整链条：位图约束修复 → 开缺口 → 奇偶修正 → 单环修复
    runBusy('一笔画', () => {
      // 已是单环（如瑶字手工案例）就不动墙图
      if (computeStats(state.N, state.walls, state.bitmap).loops === 1) {
        message('已经是单环 ✓');
        refresh();
        return;
      }
      if (checkerboardViolations(state.bitmap).length > 0) {
        const { fixed, changed } = autoFixBitmap(state.bitmap);
        state.bitmap = fixed;
        resetWallsFromBitmap(`位图约束修复（${changed.length} 格）`);
      }
      const { kept, gaps } = openGaps(state.N, [...state.walls].map(parseWallKey));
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
        message(`一笔画失败：${result.failure}（当前环数 ${result.loops}）`);
      } else {
        message(`一笔画完成 ✓ 共 ${result.ops.length} 步`);
      }
      refresh();
    });
  });

  $('btn-polish').addEventListener('click', () => {
    runBusy('边缘优化', () => {
      const ops = polishGaps(state.N, state.walls, state.bitmap);
      state.ops.push(...ops);
      message(ops.length > 0 ? `边缘优化完成：滑动 ${ops.length} 次缺口至轮廓右下侧` : '缺口已在最佳位置');
      refresh();
    });
  });

  for (const id of ['opt-ribbon', 'opt-fillet', 'opt-style', 'opt-walls', 'opt-invert', 'opt-highlight']) {
    $(id).addEventListener('input', renderPreview);
  }

  $('btn-svg').addEventListener('click', () => {
    downloadBlob(new Blob([lastSVG], { type: 'image/svg+xml' }), `${fileBase()}.svg`);
  });
  $('btn-png2').addEventListener('click', () => exportPNG(2, '高清'));
  $('btn-png4').addEventListener('click', () => exportPNG(4, '超清'));
  $('btn-share').addEventListener('click', async () => {
    saveHash();
    await navigator.clipboard.writeText(location.href);
    message('分享链接已复制到剪贴板');
  });

  // 启动：hash 恢复，否则载入瑶字手工案例
  if (!loadHash()) {
    state.N = YAO_N;
    state.char = '瑶';
    state.bitmap = yaoBitmap();
    state.walls = new Set(YAO_WALLS.map(wallKey));
  }
  ($('n-select') as HTMLSelectElement).value = String(state.N);
  refresh();
}
