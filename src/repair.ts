/**
 * repair.ts — 位图管线与单环修复算法（无 DOM 依赖）。
 *
 * 管线：位图 → 边界墙 → 开缺口（生成森林，每个闭圈删一条非森林边，桥边天然保留）
 * → 奇偶修正（环数 ≡ N + 墙数 (mod 2)，单环对墙数奇偶有硬约束）
 * → 合并循环（单墙候选按"保留字形优先"的代价升序：开口 → 回缩 → 延长 → 填充 → 桥接；
 *   每个候选用并查集判定交叉点两侧是否异环，异环即执行并 union，环数必 −1，全程不重追踪；
 *   候选耗尽才做单格翻转，翻转后重追踪一次）
 * → 收尾抛光（缺口沿轮廓滑向右下，环数不变）。
 */

import {
  Wall,
  wallKey,
  parseWallKey,
  wallToCrossing,
  isValidWall,
  wallEndpoints,
  encodeState,
  trace,
  TraceResult,
  UnionFind,
  pointKey,
  pointDegrees,
  wallGraphStats,
} from './lattice';

// ---------- 位图 ----------

export interface Bitmap {
  N: number;
  /** 长度 N*N，索引 y*N + x，1=占用 */
  cells: Uint8Array;
}

export function makeBitmap(N: number): Bitmap {
  return { N, cells: new Uint8Array(N * N) };
}

export function cloneBitmap(bm: Bitmap): Bitmap {
  return { N: bm.N, cells: bm.cells.slice() };
}

export const getCell = (bm: Bitmap, x: number, y: number): boolean =>
  x >= 0 && x < bm.N && y >= 0 && y < bm.N && bm.cells[y * bm.N + x] === 1;

export function setCell(bm: Bitmap, x: number, y: number, v: boolean): void {
  bm.cells[y * bm.N + x] = v ? 1 : 0;
}

/** 位图占用区域的边界边（内外占用不同的格边） */
export function bitmapToWalls(bm: Bitmap): Wall[] {
  const { N } = bm;
  const walls: Wall[] = [];
  for (let a = 1; a <= N - 1; a++)
    for (let b = 0; b <= N - 1; b++)
      if (getCell(bm, a - 1, b) !== getCell(bm, a, b)) walls.push({ t: 'V', a, b });
  for (let a = 0; a <= N - 1; a++)
    for (let b = 1; b <= N - 1; b++)
      if (getCell(bm, a, b - 1) !== getCell(bm, a, b)) walls.push({ t: 'H', a, b });
  return walls;
}

/** 棋盘角违规：2×2 窗口恰占一条对角线。返回违规窗口左上角坐标列表。 */
export function checkerboardViolations(bm: Bitmap): [number, number][] {
  const out: [number, number][] = [];
  for (let x = 0; x < bm.N - 1; x++)
    for (let y = 0; y < bm.N - 1; y++) {
      const p = getCell(bm, x, y);
      const q = getCell(bm, x + 1, y);
      const r = getCell(bm, x, y + 1);
      const s = getCell(bm, x + 1, y + 1);
      if ((p && s && !q && !r) || (q && r && !p && !s)) out.push([x, y]);
    }
  return out;
}

/** 占用格连通块数（4 连通） */
export function occupiedComponents(bm: Bitmap): number {
  const { N } = bm;
  const seen = new Uint8Array(N * N);
  let comps = 0;
  for (let i = 0; i < N * N; i++) {
    if (bm.cells[i] !== 1 || seen[i]) continue;
    comps++;
    const stack = [i];
    seen[i] = 1;
    while (stack.length) {
      const c = stack.pop()!;
      const x = c % N;
      const y = (c - x) / N;
      for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
        if (getCell(bm, nx, ny)) {
          const k = ny * N + nx;
          if (!seen[k]) {
            seen[k] = 1;
            stack.push(k);
          }
        }
      }
    }
  }
  return comps;
}

/** 孔洞数：不与边框相连的空白连通块数（4 连通） */
export function holeCount(bm: Bitmap): number {
  const { N } = bm;
  const seen = new Uint8Array(N * N);
  const flood = (sx: number, sy: number) => {
    const stack = [sy * N + sx];
    seen[sy * N + sx] = 1;
    while (stack.length) {
      const c = stack.pop()!;
      const x = c % N;
      const y = (c - x) / N;
      for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
        if (nx < 0 || nx >= N || ny < 0 || ny >= N) continue;
        const k = ny * N + nx;
        if (bm.cells[k] === 0 && !seen[k]) {
          seen[k] = 1;
          stack.push(k);
        }
      }
    }
  };
  // 从边框空格漫水
  for (let x = 0; x < N; x++) {
    if (bm.cells[x] === 0 && !seen[x]) flood(x, 0);
    const k = (N - 1) * N + x;
    if (bm.cells[k] === 0 && !seen[k]) flood(x, N - 1);
  }
  for (let y = 0; y < N; y++) {
    if (bm.cells[y * N] === 0 && !seen[y * N]) flood(0, y);
    const k = y * N + N - 1;
    if (bm.cells[k] === 0 && !seen[k]) flood(N - 1, y);
  }
  let holes = 0;
  const hseen = new Uint8Array(N * N);
  for (let i = 0; i < N * N; i++) {
    if (bm.cells[i] === 0 && !seen[i] && !hseen[i]) {
      holes++;
      const stack = [i];
      hseen[i] = 1;
      while (stack.length) {
        const c = stack.pop()!;
        const x = c % N;
        const y = (c - x) / N;
        for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
          if (nx < 0 || nx >= N || ny < 0 || ny >= N) continue;
          const k = ny * N + nx;
          if (bm.cells[k] === 0 && !seen[k] && !hseen[k]) {
            hseen[k] = 1;
            stack.push(k);
          }
        }
      }
    }
  }
  return holes;
}

/** 一键修复位图硬约束：优先删格，其次补格；不增加占用连通块数。 */
export function autoFixBitmap(bm: Bitmap): { fixed: Bitmap; changed: [number, number][] } {
  const out = cloneBitmap(bm);
  const changed: [number, number][] = [];
  const baseComps = () => occupiedComponents(out);
  for (let iter = 0; iter < 4 * bm.N * bm.N; iter++) {
    const viols = checkerboardViolations(out);
    if (viols.length === 0) break;
    const [x, y] = viols[0];
    const occ: [number, number][] = [];
    const emp: [number, number][] = [];
    for (const [cx, cy] of [[x, y], [x + 1, y], [x, y + 1], [x + 1, y + 1]] as [number, number][]) {
      (getCell(out, cx, cy) ? occ : emp).push([cx, cy]);
    }
    const before = viols.length;
    const comps = baseComps();
    let done = false;
    // 优先删格
    for (const [cx, cy] of occ) {
      setCell(out, cx, cy, false);
      if (checkerboardViolations(out).length < before && occupiedComponents(out) <= comps) {
        changed.push([cx, cy]);
        done = true;
        break;
      }
      setCell(out, cx, cy, true);
    }
    // 其次补格（限制在安全区内）
    if (!done) {
      for (const [cx, cy] of emp) {
        if (cx < 1 || cx > bm.N - 2 || cy < 1 || cy > bm.N - 2) continue;
        setCell(out, cx, cy, true);
        if (checkerboardViolations(out).length < before) {
          changed.push([cx, cy]);
          done = true;
          break;
        }
        setCell(out, cx, cy, false);
      }
    }
    if (!done) {
      // 兜底：强制删除第一个占用格
      if (occ.length > 0) {
        setCell(out, occ[0][0], occ[0][1], false);
        changed.push(occ[0]);
      } else break;
    }
  }
  return { fixed: out, changed };
}

// ---------- 开缺口 ----------

export interface GapResult {
  kept: Wall[];
  gaps: Wall[];
}

/**
 * 并查集取生成森林：非森林边即缺口（每个独立圈一条）。
 * 桥边永远是森林边，天然不会被删。
 * 边按"左上优先"处理，成圈的最后一条边（偏右下）成为缺口。
 */
export function openGaps(
  N: number,
  walls: Wall[],
  order?: (w: Wall) => number
): GapResult {
  const score =
    order ??
    ((w: Wall) => {
      const [[x1, y1], [x2, y2]] = wallEndpoints(w);
      return Math.max(y1, y2) * 1000 + Math.max(x1, x2);
    });
  const sorted = [...walls].sort((a, b) => score(a) - score(b));
  const uf = new Map<number, number>();
  const find = (p: number): number => {
    let r = p;
    while (uf.get(r) !== undefined && uf.get(r) !== r) r = uf.get(r)!;
    uf.set(p, r);
    return r;
  };
  const kept: Wall[] = [];
  const gaps: Wall[] = [];
  for (const w of sorted) {
    const [[x1, y1], [x2, y2]] = wallEndpoints(w);
    const p = pointKey(N, x1, y1);
    const q = pointKey(N, x2, y2);
    if (uf.get(p) === undefined) uf.set(p, p);
    if (uf.get(q) === undefined) uf.set(q, q);
    const rp = find(p);
    const rq = find(q);
    if (rp === rq) gaps.push(w);
    else {
      uf.set(rp, rq);
      kept.push(w);
    }
  }
  return { kept, gaps };
}

// ---------- 奇偶 ----------

/** 单环所需墙数奇偶：环数 ≡ N + 墙数 (mod 2)，单环 ⇒ 墙数 ≡ 1 − N (mod 2) */
export function parityOK(N: number, wallCount: number): boolean {
  return ((N + wallCount) % 2 + 2) % 2 === 1;
}

/** 奇偶修正：删除一条端点墙（叶边）。返回删除的墙，或 null（无需/无法修正）。 */
export function fixParity(N: number, walls: Set<string>): Wall | null {
  if (parityOK(N, walls.size)) return null;
  const list = [...walls].map(parseWallKey);
  const deg = pointDegrees(N, list);
  // 优先删靠右下的叶边（视觉不显眼）
  let best: Wall | null = null;
  let bestScore = -Infinity;
  for (const w of list) {
    const [[x1, y1], [x2, y2]] = wallEndpoints(w);
    const d1 = deg.get(pointKey(N, x1, y1))!;
    const d2 = deg.get(pointKey(N, x2, y2))!;
    if (d1 === 1 || d2 === 1) {
      const s = Math.max(y1, y2) * 1000 + Math.max(x1, x2);
      if (s > bestScore) {
        bestScore = s;
        best = w;
      }
    }
  }
  if (best) walls.delete(wallKey(best));
  return best;
}

// ---------- 单环修复 ----------

export type OpKind = 'open' | 'extend' | 'fill' | 'retract' | 'bridge' | 'flip' | 'gap' | 'parity';

export interface RepairOp {
  kind: OpKind;
  label: string;
  /** 本操作加入的墙 */
  added: Wall[];
  /** 本操作删除的墙 */
  removed: Wall[];
  /** flip 专用：翻转的格子 */
  cell?: [number, number];
}

export interface RepairResult {
  walls: Set<string>;
  bitmap?: Bitmap;
  ops: RepairOp[];
  loops: number;
  /** 全程追踪次数（断言 ≤ 1 + flip 次数） */
  traceCount: number;
  flipCount: number;
  failure?: string;
}

interface Candidate {
  kind: 'add' | 'remove';
  opKind: OpKind;
  wall: Wall;
  cost: number;
}

/** 生成单墙候选，按美观代价升序（数值越小越优先，删墙类最便宜以保留字形） */
function generateCandidates(N: number, walls: Set<string>, bitmap?: Bitmap): Candidate[] {
  const list = [...walls].map(parseWallKey);
  const deg = pointDegrees(N, list);
  const dOf = (x: number, y: number) => deg.get(pointKey(N, x, y)) ?? 0;
  // 格点连通性（判圈用）
  const ptUF = new Map<number, number>();
  const find = (p: number): number => {
    if (ptUF.get(p) === undefined) ptUF.set(p, p);
    let r = p;
    while (ptUF.get(r) !== r) r = ptUF.get(r)!;
    ptUF.set(p, r);
    return r;
  };
  for (const w of list) {
    const [[x1, y1], [x2, y2]] = wallEndpoints(w);
    const rp = find(pointKey(N, x1, y1));
    const rq = find(pointKey(N, x2, y2));
    if (rp !== rq) ptUF.set(rp, rq);
  }
  const cands: Candidate[] = [];
  const seen = new Set<string>();
  // 开口（cost 1）：删任意中段墙。轮廓只多一个缺口，绳带穿过去，字形不受损；
  // 删墙不会破坏森林与度数约束，无需其他检查。
  for (const w of list) {
    const [[x1, y1], [x2, y2]] = wallEndpoints(w);
    const leaf = dOf(x1, y1) === 1 || dOf(x2, y2) === 1;
    if (!leaf) cands.push({ kind: 'remove', opKind: 'open', wall: w, cost: 1 });
  }
  // 延长（cost 3）：笔画端点共线伸长 1 格（远端格点必须无墙 ⇒ 无新圈、度数 ≤2）
  for (const w of list) {
    const [[x1, y1], [x2, y2]] = wallEndpoints(w);
    for (const [px, py, ox, oy] of [
      [x1, y1, x2, y2],
      [x2, y2, x1, y1],
    ] as [number, number, number, number][]) {
      if (dOf(px, py) !== 1) continue;
      const fx = 2 * px - ox;
      const fy = 2 * py - oy;
      const ext: Wall =
        w.t === 'V' ? { t: 'V', a: px, b: Math.min(py, fy) } : { t: 'H', a: Math.min(px, fx), b: py };
      if (!isValidWall(N, ext)) continue;
      const k = wallKey(ext);
      if (walls.has(k) || seen.has(k)) continue;
      if (dOf(fx, fy) !== 0) continue;
      seen.add(k);
      cands.push({ kind: 'add', opKind: 'extend', wall: ext, cost: 3 });
    }
  }
  // 填充（cost 4）：一般单墙填充（含内孔边）：两端点度 ≤1 且不成圈；若有位图则要求贴着字形
  const tryAdd = (w: Wall) => {
    const k = wallKey(w);
    if (walls.has(k) || seen.has(k)) return;
    const [[x1, y1], [x2, y2]] = wallEndpoints(w);
    const d1 = dOf(x1, y1);
    const d2 = dOf(x2, y2);
    if (d1 > 1 || d2 > 1) return;
    if (d1 > 0 && d2 > 0 && find(pointKey(N, x1, y1)) === find(pointKey(N, x2, y2))) return; // 成圈
    if (bitmap) {
      const flank: [number, number][] =
        w.t === 'V'
          ? [[w.a - 1, w.b], [w.a, w.b]]
          : [[w.a, w.b - 1], [w.a, w.b]];
      if (!flank.some(([cx, cy]) => getCell(bitmap, cx, cy))) return;
    }
    if (d1 === 0 && d2 === 0) return; // 悬空孤墙不要
    seen.add(k);
    cands.push({ kind: 'add', opKind: 'fill', wall: w, cost: 4 });
  };
  for (let a = 1; a <= N - 1; a++) for (let b = 0; b <= N - 1; b++) tryAdd({ t: 'V', a, b });
  for (let a = 0; a <= N - 1; a++) for (let b = 1; b <= N - 1; b++) tryAdd({ t: 'H', a, b });
  // 回缩（cost 2）：笔画端点缩短 1 格（删叶墙）
  for (const w of list) {
    const [[x1, y1], [x2, y2]] = wallEndpoints(w);
    if (dOf(x1, y1) === 1 || dOf(x2, y2) === 1) {
      cands.push({ kind: 'remove', opKind: 'retract', wall: w, cost: 2 });
    }
  }
  // 桥接（cost 5/6）：兜底墙——放开贴字形与悬空限制，仅保住度数 ≤2 与无圈，
  // 保证相距远的环也有单墙合并路径；离字形近的 5，远的 6，仅在前面各档都合并不动时启用。
  const nearGlyph = (w: Wall): boolean => {
    if (!bitmap) return true;
    const flank: [number, number][] =
      w.t === 'V' ? [[w.a - 1, w.b], [w.a, w.b]] : [[w.a, w.b - 1], [w.a, w.b]];
    return flank.some(
      ([cx, cy]) =>
        getCell(bitmap, cx, cy) ||
        getCell(bitmap, cx - 1, cy) ||
        getCell(bitmap, cx + 1, cy) ||
        getCell(bitmap, cx, cy - 1) ||
        getCell(bitmap, cx, cy + 1)
    );
  };
  const tryBridge = (w: Wall) => {
    const k = wallKey(w);
    if (walls.has(k) || seen.has(k)) return;
    const [[x1, y1], [x2, y2]] = wallEndpoints(w);
    const d1 = dOf(x1, y1);
    const d2 = dOf(x2, y2);
    if (d1 > 1 || d2 > 1) return;
    if (d1 > 0 && d2 > 0 && find(pointKey(N, x1, y1)) === find(pointKey(N, x2, y2))) return;
    seen.add(k);
    cands.push({ kind: 'add', opKind: 'bridge', wall: w, cost: nearGlyph(w) ? 5 : 6 });
  };
  for (let a = 1; a <= N - 1; a++) for (let b = 0; b <= N - 1; b++) tryBridge({ t: 'V', a, b });
  for (let a = 0; a <= N - 1; a++) for (let b = 1; b <= N - 1; b++) tryBridge({ t: 'H', a, b });
  cands.sort((p, q) => p.cost - q.cost);
  return cands;
}

/** 交叉点两条通道（自由点）或两条反弹弧（有墙点）的无向环编号代表状态 */
function passageStates(N: number, w: Wall, walled: boolean): [number, number] {
  const [i, j] = wallToCrossing(w);
  if (!walled) {
    // 自由交叉点：两条对角通道
    return [encodeState(N, i, j, 1, 1), encodeState(N, i, j, 1, -1)];
  }
  // 有墙：V ⇒ 左右两弧（按 dx 分），H ⇒ 上下两弧（按 dy 分）
  if (w.t === 'V') return [encodeState(N, i, j, 1, 1), encodeState(N, i, j, -1, 1)];
  return [encodeState(N, i, j, 1, 1), encodeState(N, i, j, 1, -1)];
}

/** 墙集签名：用于翻转循环的状态去重（防振荡） */
export const wallSetSignature = (walls: Set<string>): string => [...walls].sort().join('|');

/**
 * 单格翻转候选（最后手段，唯一会改动位图的操作）：翻转 = 切换该格 4 条边界墙。
 * seenSigs 里出现过的墙集状态直接跳过（防止翻回旧状态死循环）；
 * 候选之间用试探性追踪比较翻转后的环数，选环数最少者（试探不计入承诺追踪数）。
 */
function findFlip(
  N: number,
  walls: Set<string>,
  bitmap: Bitmap,
  seenSigs: Set<string>
): { cell: [number, number]; added: Wall[]; removed: Wall[]; sig: string } | null {
  const comps = occupiedComponents(bitmap);
  const holes = holeCount(bitmap);
  let best: {
    cell: [number, number];
    added: Wall[];
    removed: Wall[];
    sig: string;
    loopsAfter: number;
    cost: number;
  } | null = null;
  for (let x = 1; x <= N - 2; x++)
    for (let y = 1; y <= N - 2; y++) {
      // 只考虑贴着字形的格子
      const nearGlyph =
        getCell(bitmap, x, y) ||
        getCell(bitmap, x - 1, y) ||
        getCell(bitmap, x + 1, y) ||
        getCell(bitmap, x, y - 1) ||
        getCell(bitmap, x, y + 1);
      if (!nearGlyph) continue;
      const adding = !getCell(bitmap, x, y);
      const bm2 = cloneBitmap(bitmap);
      setCell(bm2, x, y, adding);
      if (checkerboardViolations(bm2).length > 0) continue;
      if (occupiedComponents(bm2) > comps) continue;
      if (holeCount(bm2) > holes) continue;
      // 反融合：加格不得合并笔画（连通块数减少）或吞掉孔洞——那正是"糊成一团"
      if (adding && (occupiedComponents(bm2) < comps || holeCount(bm2) < holes)) continue;
      // 翻转即切换该格 4 条边界边
      const edges: Wall[] = (
        [
          { t: 'V', a: x, b: y },
          { t: 'V', a: x + 1, b: y },
          { t: 'H', a: x, b: y },
          { t: 'H', a: x, b: y + 1 },
        ] as Wall[]
      ).filter((w) => isValidWall(N, w));
      if (edges.length < 4) continue; // 贴边框的格子不动
      const added: Wall[] = [];
      const removed: Wall[] = [];
      const next = new Set(walls);
      for (const w of edges) {
        const k = wallKey(w);
        if (next.has(k)) {
          next.delete(k);
          removed.push(w);
        } else {
          next.add(k);
          added.push(w);
        }
      }
      // 翻转后仍须：度数 ≤2、无圈
      const nl = [...next].map(parseWallKey);
      const deg = pointDegrees(N, nl);
      let ok = true;
      for (const d of deg.values())
        if (d > 2) {
          ok = false;
          break;
        }
      if (!ok) continue;
      if (wallGraphStats(N, nl).beta1 > 0) continue;
      const sig = wallSetSignature(next);
      if (seenSigs.has(sig)) continue; // 回到旧状态 ⇒ 必然振荡，跳过
      const loopsAfter = trace(N, nl).count;
      const cost = added.length * 10 + removed.length;
      if (!best || loopsAfter < best.loopsAfter || (loopsAfter === best.loopsAfter && cost < best.cost))
        best = { cell: [x, y], added, removed, sig, loopsAfter, cost };
    }
  return best ? { cell: best.cell, added: best.added, removed: best.removed, sig: best.sig } : null;
}

/**
 * 核心：修复为单环。
 * 单墙合并全程只追踪 1 次；每次翻转后追加 1 次追踪（翻转是多墙复合操作，
 * 可能夹带 +1 分裂步，并查集只并不拆，必须重建）。
 */
export function repairToSingleLoop(
  N: number,
  initialWalls: Iterable<Wall>,
  bitmap?: Bitmap,
  maxFlips = 200
): RepairResult {
  const walls = new Set<string>([...initialWalls].map(wallKey));
  const bm = bitmap ? cloneBitmap(bitmap) : undefined;
  const ops: RepairOp[] = [];
  let traceCount = 0;
  let flipCount = 0;

  let tr: TraceResult = trace(N, [...walls].map(parseWallKey));
  traceCount++;
  let uf = new UnionFind(tr.count);
  let loops = tr.count;
  const loopId = (s: number) => uf.find(tr.loopOf.get(s)!);

  const mergePass = () => {
    while (loops > 1) {
      const cands = generateCandidates(N, walls, bm);
      let applied = false;
      for (const c of cands) {
        const [s1, s2] = passageStates(N, c.wall, c.kind === 'remove');
        const l1 = loopId(s1);
        const l2 = loopId(s2);
        if (l1 === l2) continue; // 同环 ⇒ 执行会分裂（+1），跳过
        // 异环 ⇒ 合并，环数必 −1；并查集编号严格正确，无需重追踪
        if (c.kind === 'add') walls.add(wallKey(c.wall));
        else walls.delete(wallKey(c.wall));
        uf.union(l1, l2);
        loops--;
        const labels: Record<string, string> = {
          open: '开口',
          extend: '延长',
          fill: '填充',
          retract: '回缩',
          bridge: '桥接',
        };
        ops.push({
          kind: c.opKind,
          label: `${labels[c.opKind] ?? c.opKind} ${wallKey(c.wall)}`,
          added: c.kind === 'add' ? [c.wall] : [],
          removed: c.kind === 'remove' ? [c.wall] : [],
        });
        applied = true;
        break;
      }
      if (!applied) return; // 单墙候选全部同环，需要翻转
    }
  };

  const seenSigs = new Set<string>([wallSetSignature(walls)]);

  mergePass();
  while (loops > 1) {
    seenSigs.add(wallSetSignature(walls));
    if (!bm) {
      return {
        walls,
        bitmap: bm,
        ops,
        loops,
        traceCount,
        flipCount,
        failure: '单墙候选耗尽且无位图可做翻转',
      };
    }
    if (flipCount >= maxFlips) {
      return {
        walls,
        bitmap: bm,
        ops,
        loops,
        traceCount,
        flipCount,
        failure: `翻转超过上限 ${maxFlips} 次仍未收敛`,
      };
    }
    const flip = findFlip(N, walls, bm, seenSigs);
    if (!flip) {
      return {
        walls,
        bitmap: bm,
        ops,
        loops,
        traceCount,
        flipCount,
        failure: '单墙候选与合法翻转候选均耗尽（含状态去重）',
      };
    }
    setCell(bm, flip.cell[0], flip.cell[1], !getCell(bm, flip.cell[0], flip.cell[1]));
    for (const w of flip.added) walls.add(wallKey(w));
    for (const w of flip.removed) walls.delete(wallKey(w));
    seenSigs.add(flip.sig);
    ops.push({
      kind: 'flip',
      label: `翻转格 (${flip.cell[0]},${flip.cell[1]})`,
      added: flip.added,
      removed: flip.removed,
      cell: flip.cell,
    });
    flipCount++;
    // 翻转可能含 +1 分裂步 ⇒ 必须重追踪
    tr = trace(N, [...walls].map(parseWallKey));
    traceCount++;
    uf = new UnionFind(tr.count);
    loops = tr.count;
    mergePass();
  }

  return { walls, bitmap: bm, ops, loops, traceCount, flipCount };
}

// ---------- 收尾抛光：滑动缺口 ----------

/**
 * 环数为 1 后，把缺口往轮廓右下侧滑（环数不变，逐步验证）。
 * gaps = 位图边界应有而墙集缺失的边。
 */
export function polishGaps(N: number, walls: Set<string>, bitmap: Bitmap): RepairOp[] {
  const ops: RepairOp[] = [];
  const derived = new Set(bitmapToWalls(bitmap).map(wallKey));
  const score = (w: Wall) => {
    const [[x1, y1], [x2, y2]] = wallEndpoints(w);
    return Math.max(y1, y2) * 1000 + Math.max(x1, x2);
  };
  const baseline = trace(N, [...walls].map(parseWallKey)).count;
  let moved = true;
  let guard = 0;
  while (moved && guard++ < 200) {
    moved = false;
    const gaps = [...derived].filter((k) => !walls.has(k)).map(parseWallKey);
    for (const g of gaps) {
      // 候选：与缺口共端点、且在墙集中、且也属于位图边界的边
      const [[gx1, gy1], [gx2, gy2]] = wallEndpoints(g);
      const neighbors = [...walls]
        .filter((k) => derived.has(k))
        .map(parseWallKey)
        .filter((w) => {
          const [[x1, y1], [x2, y2]] = wallEndpoints(w);
          return [
            [x1, y1],
            [x2, y2],
          ].some(([x, y]) => (x === gx1 && y === gy1) || (x === gx2 && y === gy2));
        })
        .filter((w) => score(w) > score(g));
      neighbors.sort((a, b) => score(b) - score(a));
      for (const nb of neighbors) {
        // 滑动 = 补上缺口、在邻边开新缺口
        walls.add(wallKey(g));
        walls.delete(wallKey(nb));
        const deg = pointDegrees(N, [...walls].map(parseWallKey));
        let ok = true;
        for (const d of deg.values())
          if (d > 2) {
            ok = false;
            break;
          }
        if (ok && trace(N, [...walls].map(parseWallKey)).count === baseline) {
          ops.push({ kind: 'gap', label: `滑动缺口 ${wallKey(g)} → ${wallKey(nb)}`, added: [g], removed: [nb] });
          moved = true;
          break;
        }
        // 回滚
        walls.delete(wallKey(g));
        walls.add(wallKey(nb));
      }
      if (moved) break;
    }
  }
  return ops;
}

// ---------- 统计 ----------

export interface Stats {
  wallCount: number;
  gapCount: number;
  loops: number;
}

export function computeStats(N: number, walls: Set<string>, bitmap?: Bitmap): Stats {
  const tr = trace(N, [...walls].map(parseWallKey));
  let gapCount = 0;
  if (bitmap) {
    for (const k of bitmapToWalls(bitmap).map(wallKey)) if (!walls.has(k)) gapCount++;
  }
  return { wallCount: walls.size, gapCount, loops: tr.count };
}

/** 完整管线：位图 → 单环墙图 */
export function pipeline(bitmapIn: Bitmap): {
  result: RepairResult;
  gaps: Wall[];
  parityFix: Wall | null;
} {
  const N = bitmapIn.N;
  const { fixed } = autoFixBitmap(bitmapIn);
  const boundary = bitmapToWalls(fixed);
  const { kept, gaps } = openGaps(N, boundary);
  const walls = new Set(kept.map(wallKey));
  const parityFix = fixParity(N, walls);
  const result = repairToSingleLoop(N, [...walls].map(parseWallKey), fixed);
  return { result, gaps, parityFix };
}
