/**
 * render.ts — 凯尔特结 SVG 渲染器（无 DOM 依赖，输出 SVG 字符串）。
 *
 * 绸带 = 三层描边同一路径：外轮廓 → 绸带色（单环渐变 / 多环逐环取色）→ 内侧高光。
 * 编织规则：V 型交叉点（i 偶）"/"向绳段在上，H 型（i 奇）"\"向在上。
 * 沿绳带相邻自由交叉点 i 奇偶交替 ⇒ 自动严格交替编织（渲染前断言）。
 */

import { Wall, buildWallMap, trace, traceLoopFrom, decodeState } from './lattice';

export interface RenderOptions {
  /** 一个墙格的边长（px） */
  cell: number;
  margin: number;
  /** 绸带宽度（格的倍数） */
  ribbonWidth: number;
  /** 轮廓单边厚度（格的倍数） */
  outlineWidth: number;
  /** 转角圆角半径（格的倍数） */
  filletRadius: number;
  colors: {
    outline: string;
    ribbonA: string;
    ribbonB: string;
    background: string;
    frame: string;
  };
  highlight: boolean;
  showWalls: boolean;
  /** true = 全局取反编织方向 */
  invertWeave: boolean;
  /** 环数 >1 时逐环取色（循环使用）；单环时忽略、用渐变绸带 */
  loopColors: string[];
}

/** 多环区分色：Okabe–Ito 色盲友好调色板（通用标准） */
export const LOOP_COLORS = [
  'rgb(230, 159, 0)',
  'rgb(86, 180, 233)',
  'rgb(0, 158, 115)',
  'rgb(204, 121, 167)',
  'rgb(0, 114, 178)',
  'rgb(213, 94, 0)',
  'rgb(240, 228, 66)',
  'rgb(153, 153, 153)',
];

export const defaultOptions: RenderOptions = {
  cell: 40,
  margin: 28,
  ribbonWidth: 0.38,
  outlineWidth: 0.07,
  filletRadius: 0.34,
  colors: {
    outline: 'rgb(118, 83, 156)',
    ribbonA: 'rgb(242, 155, 194)',
    ribbonB: 'rgb(244, 187, 215)',
    background: 'rgb(255, 253, 254)',
    frame: 'rgb(192, 230, 242)',
  },
  highlight: true,
  showWalls: false,
  invertWeave: false,
  loopColors: LOOP_COLORS,
};

type Slash = '/' | '\\';

export interface WeaveResult {
  /** 交叉点编码 i*(2N+1)+j → 在上的绳段方向 */
  overSlash: Map<number, Slash>;
  /** 交叉点编码 → 在上绳段所属的环编号（与 loops 下标一致） */
  overLoop: Map<number, number>;
  loops: { verts: [number, number][]; states: [number, number, number, number][] }[];
}

/**
 * 计算编织并断言：每条环上 over/under 严格交替；每个自由交叉点恰好一上一下。
 * 违反时抛异常（不应发生——若发生说明格点模型被破坏）。
 */
export function computeWeave(
  N: number,
  walls: Wall[],
  invert = false
): WeaveResult {
  const W = buildWallMap(N, walls);
  const tr = trace(N, walls);
  const M = 2 * N + 1;
  // 每条无向环取一个有向代表
  const repOf = new Map<number, number>();
  for (const [s, id] of tr.loopOf) if (!repOf.has(id)) repOf.set(id, s);
  const loops: WeaveResult['loops'] = [];
  const overSlash = new Map<number, Slash>();
  const overLoop = new Map<number, number>();
  const passCount = new Map<number, { over: number; under: number }>();
  for (const rep of repOf.values()) {
    const start = decodeState(N, rep);
    const loop = traceLoopFrom(N, W, start);
    loops.push(loop);
    let last: boolean | null = null;
    let first: boolean | null = null;
    for (const [i, j, dx, dy] of loop.states) {
      const interior = i > 0 && i < 2 * N && j > 0 && j < 2 * N;
      if (!interior || W.has(i * M + j)) continue; // 只看自由交叉点
      const slash: Slash = dx === dy ? '\\' : '/';
      let over = i % 2 === 0 ? slash === '/' : slash === '\\';
      if (invert) over = !over;
      if (first === null) first = over;
      if (last !== null && last === over)
        throw new Error(`编织断言失败：交叉点 (${i},${j}) 处 over/under 未交替`);
      last = over;
      const key = i * M + j;
      if (over) {
        overSlash.set(key, slash);
        overLoop.set(key, loops.length - 1);
      }
      const pc = passCount.get(key) ?? { over: 0, under: 0 };
      if (over) pc.over++;
      else pc.under++;
      passCount.set(key, pc);
    }
    // 环首尾衔接处也须交替（有自由交叉点时）
    if (first !== null && last !== null && first === last && passCount.size > 0) {
      // 环上自由交叉点次数为偶时首尾必然相异；相同即违规
      throw new Error('编织断言失败：环首尾 over/under 未交替');
    }
  }
  for (const [key, pc] of passCount) {
    if (pc.over !== 1 || pc.under !== 1)
      throw new Error(
        `编织断言失败：交叉点 ${Math.floor(key / M)},${key % M} over=${pc.over} under=${pc.under}`
      );
  }
  return { overSlash, overLoop, loops };
}

/** 顶点序列 → 圆角化 SVG path d 属性 */
function loopPath(
  verts: [number, number][],
  toX: (i: number) => number,
  toY: (j: number) => number,
  r: number
): string {
  const n = verts.length;
  const px = verts.map(([i, j]) => [toX(i), toY(j)] as [number, number]);
  const segLen = Math.hypot(px[1][0] - px[0][0], px[1][1] - px[0][1]);
  const rr = Math.min(r, 0.45 * segLen);
  const m0: [number, number] = [(px[0][0] + px[1][0]) / 2, (px[0][1] + px[1][1]) / 2];
  const parts: string[] = [`M ${m0[0].toFixed(2)} ${m0[1].toFixed(2)}`];
  for (let k = 1; k <= n; k++) {
    const v = px[k % n];
    const prev = px[(k - 1) % n];
    const next = px[(k + 1) % n];
    const din: [number, number] = [v[0] - prev[0], v[1] - prev[1]];
    const dout: [number, number] = [next[0] - v[0], next[1] - v[1]];
    const li = Math.hypot(din[0], din[1]);
    const lo = Math.hypot(dout[0], dout[1]);
    const uin: [number, number] = [din[0] / li, din[1] / li];
    const uout: [number, number] = [dout[0] / lo, dout[1] / lo];
    if (Math.abs(uin[0] - uout[0]) < 1e-9 && Math.abs(uin[1] - uout[1]) < 1e-9) {
      parts.push(`L ${v[0].toFixed(2)} ${v[1].toFixed(2)}`);
    } else {
      const p1 = [v[0] - uin[0] * rr, v[1] - uin[1] * rr];
      const p2 = [v[0] + uout[0] * rr, v[1] + uout[1] * rr];
      parts.push(
        `L ${p1[0].toFixed(2)} ${p1[1].toFixed(2)} Q ${v[0].toFixed(2)} ${v[1].toFixed(2)} ${p2[0].toFixed(2)} ${p2[1].toFixed(2)}`
      );
    }
  }
  parts.push('Z');
  return parts.join(' ');
}

/** 渲染完整 SVG 字符串 */
export function renderSVG(N: number, walls: Wall[], options: Partial<RenderOptions> = {}): string {
  const o: RenderOptions = {
    ...defaultOptions,
    ...options,
    colors: { ...defaultOptions.colors, ...(options.colors ?? {}) },
  };
  const u = o.cell / 2; // 一个 (i,j) 单位
  const size = 2 * o.margin + 2 * N * u;
  const toX = (i: number) => o.margin + i * u;
  const toY = (j: number) => o.margin + j * u;
  const { overSlash, overLoop, loops } = computeWeave(N, walls, o.invertWeave);
  const M = 2 * N + 1;
  // 环数 >1：逐环上色以便区分；单环：渐变绸带
  const multi = loops.length > 1;
  const ribbonOf = (k: number) => (multi ? o.loopColors[k % o.loopColors.length] : 'url(#ribbon)');

  const ribbonW = o.ribbonWidth * o.cell;
  const outlineW = ribbonW + 2 * o.outlineWidth * o.cell;
  const fillet = o.filletRadius * o.cell;

  const paths = loops.map((lp) => loopPath(lp.verts, toX, toY, fillet));

  const svg: string[] = [];
  svg.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">`
  );
  svg.push(`<defs><linearGradient id="ribbon" x1="0%" y1="0%" x2="100%" y2="100%">` +
    `<stop offset="0%" stop-color="${o.colors.ribbonA}"/>` +
    `<stop offset="100%" stop-color="${o.colors.ribbonB}"/>` +
    `</linearGradient></defs>`);
  // 背景 + 淡蓝圆角外框
  svg.push(`<rect width="${size}" height="${size}" fill="${o.colors.background}"/>`);
  const fw = 0.28 * o.cell;
  svg.push(
    `<rect x="${(o.margin - fw) / 1}" y="${o.margin - fw}" width="${2 * N * u + 2 * fw}" height="${2 * N * u + 2 * fw}" rx="${o.cell * 0.7}" fill="none" stroke="${o.colors.frame}" stroke-width="${fw}"/>`
  );

  // 基础层：先画所有环的外轮廓，再叠所有环的绸带
  for (const d of paths)
    svg.push(
      `<path d="${d}" fill="none" stroke="${o.colors.outline}" stroke-width="${outlineW.toFixed(2)}" stroke-linejoin="round"/>`
    );
  paths.forEach((d, k) =>
    svg.push(`<path d="${d}" fill="none" stroke="${ribbonOf(k)}" stroke-width="${ribbonW.toFixed(2)}" stroke-linejoin="round"/>`)
  );
  if (o.highlight)
    for (const d of paths)
      svg.push(
        `<path d="${d}" fill="none" stroke="rgba(255,255,255,0.38)" stroke-width="${(ribbonW * 0.28).toFixed(2)}" stroke-linejoin="round"/>`
      );

  // 编织层：每个自由交叉点把"在上"绳段（两侧各半段）连同轮廓重画盖顶
  const overSegs: { x1: number; y1: number; x2: number; y2: number; loop: number }[] = [];
  for (const [key, slash] of overSlash) {
    const i = Math.floor(key / M);
    const j = key % M;
    const [dx, dy] = slash === '\\' ? [1, 1] : [1, -1];
    overSegs.push({
      x1: toX(i - dx * 0.5),
      y1: toY(j - dy * 0.5),
      x2: toX(i + dx * 0.5),
      y2: toY(j + dy * 0.5),
      loop: overLoop.get(key) ?? 0,
    });
  }
  const ext = o.outlineWidth * o.cell; // 绸带两端略伸出轮廓，避免出现横切缝
  for (const s of overSegs) {
    svg.push(
      `<line x1="${s.x1.toFixed(2)}" y1="${s.y1.toFixed(2)}" x2="${s.x2.toFixed(2)}" y2="${s.y2.toFixed(2)}" stroke="${o.colors.outline}" stroke-width="${outlineW.toFixed(2)}"/>`
    );
  }
  for (const s of overSegs) {
    const len = Math.hypot(s.x2 - s.x1, s.y2 - s.y1);
    const ux = (s.x2 - s.x1) / len;
    const uy = (s.y2 - s.y1) / len;
    svg.push(
      `<line x1="${(s.x1 - ux * ext).toFixed(2)}" y1="${(s.y1 - uy * ext).toFixed(2)}" x2="${(s.x2 + ux * ext).toFixed(2)}" y2="${(s.y2 + uy * ext).toFixed(2)}" stroke="${ribbonOf(s.loop)}" stroke-width="${ribbonW.toFixed(2)}"/>`
    );
    if (o.highlight)
      svg.push(
        `<line x1="${s.x1.toFixed(2)}" y1="${s.y1.toFixed(2)}" x2="${s.x2.toFixed(2)}" y2="${s.y2.toFixed(2)}" stroke="rgba(255,255,255,0.38)" stroke-width="${(ribbonW * 0.28).toFixed(2)}"/>`
      );
  }

  // 墙图叠加层（调试用）
  if (o.showWalls) {
    const wl: string[] = [];
    for (const w of walls) {
      if (w.t === 'V')
        wl.push(
          `<line x1="${toX(2 * w.a)}" y1="${toY(2 * w.b)}" x2="${toX(2 * w.a)}" y2="${toY(2 * w.b + 2)}"/>`
        );
      else
        wl.push(
          `<line x1="${toX(2 * w.a)}" y1="${toY(2 * w.b)}" x2="${toX(2 * w.a + 2)}" y2="${toY(2 * w.b)}"/>`
        );
    }
    svg.push(
      `<g stroke="rgba(40,120,180,0.55)" stroke-width="${(0.1 * o.cell).toFixed(2)}" stroke-linecap="round">${wl.join('')}</g>`
    );
  }

  svg.push('</svg>');
  return svg.join('\n');
}
