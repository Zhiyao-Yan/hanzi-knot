/**
 * lattice.ts — 双层格模型与绳带追踪器（无 DOM 依赖）。
 *
 * 墙格：N×N 格子，墙是内部格边：
 *   V 墙 ('V',a,b)：x=a 处跨第 b 行格子，a∈1..N-1, b∈0..N-1
 *   H 墙 ('H',a,b)：y=b 处跨第 a 列格子，a∈0..N-1, b∈1..N-1
 * 绳格：交叉点坐标 (i,j)，i,j∈0..2N，i+j 奇为交叉点/反射点。
 *   V 墙 ↔ 交叉点 (2a, 2b+1)；H 墙 ↔ 交叉点 (2a+1, 2b)。
 */

export type WallType = 'V' | 'H';
export interface Wall {
  t: WallType;
  a: number;
  b: number;
}

export const wallKey = (w: Wall): string => `${w.t},${w.a},${w.b}`;
export function parseWallKey(k: string): Wall {
  const [t, a, b] = k.split(',');
  return { t: t as WallType, a: +a, b: +b };
}

/** 墙 → 交叉点 (i,j) */
export function wallToCrossing(w: Wall): [number, number] {
  return w.t === 'V' ? [2 * w.a, 2 * w.b + 1] : [2 * w.a + 1, 2 * w.b];
}

/** 交叉点 (i,j)（i+j 奇、内部）→ 对应墙槽位 */
export function crossingToWall(i: number, j: number): Wall {
  if (i % 2 === 0) return { t: 'V', a: i / 2, b: (j - 1) / 2 };
  return { t: 'H', a: (i - 1) / 2, b: j / 2 };
}

export function isValidWall(N: number, w: Wall): boolean {
  if (w.t === 'V') return w.a >= 1 && w.a <= N - 1 && w.b >= 0 && w.b <= N - 1;
  return w.a >= 0 && w.a <= N - 1 && w.b >= 1 && w.b <= N - 1;
}

/** 墙的两个格点端点（格点坐标系 0..N） */
export function wallEndpoints(w: Wall): [[number, number], [number, number]] {
  if (w.t === 'V') return [[w.a, w.b], [w.a, w.b + 1]];
  return [[w.a, w.b], [w.a + 1, w.b]];
}

// ---------- 状态编码 ----------
// 状态 (i,j,dx,dy)：以方向 (dx,dy)∈{±1}² 到达 (i,j)。
// 编码为整数便于放进 TypedArray/Map。
export function encodeState(N: number, i: number, j: number, dx: number, dy: number): number {
  const M = 2 * N + 1;
  return ((i * M + j) << 2) | ((dx > 0 ? 1 : 0) << 1) | (dy > 0 ? 1 : 0);
}
export function decodeState(N: number, s: number): [number, number, number, number] {
  const M = 2 * N + 1;
  const ij = s >> 2;
  return [Math.floor(ij / M), ij % M, s & 2 ? 1 : -1, s & 1 ? 1 : -1];
}

export function validState(N: number, i: number, j: number, dx: number, dy: number): boolean {
  if (i < 0 || i > 2 * N || j < 0 || j > 2 * N) return false;
  if ((i + j) % 2 === 0) return false;
  if (i === 0 && dx !== -1) return false;
  if (i === 2 * N && dx !== 1) return false;
  if (j === 0 && dy !== -1) return false;
  if (j === 2 * N && dy !== 1) return false;
  return true;
}

/** 墙集合：以交叉点编码 i*(2N+1)+j → 'V'|'H' 的 Map */
export function buildWallMap(N: number, walls: Iterable<Wall>): Map<number, WallType> {
  const M = 2 * N + 1;
  const W = new Map<number, WallType>();
  for (const w of walls) {
    const [i, j] = wallToCrossing(w);
    W.set(i * M + j, w.t);
  }
  return W;
}

/** 单步转移（严格照规范） */
export function step(
  N: number,
  W: Map<number, WallType>,
  i: number,
  j: number,
  dx: number,
  dy: number
): [number, number, number, number] {
  const t = W.get(i * (2 * N + 1) + j);
  if (t === 'V') dx = -dx;
  if (t === 'H') dy = -dy;
  if (i === 0) dx = 1;
  else if (i === 2 * N) dx = -1;
  if (j === 0) dy = 1;
  else if (j === 2 * N) dy = -1;
  return [i + dx, j + dy, dx, dy];
}

export interface TraceResult {
  /** 无向环数 */
  count: number;
  /** 每条无向环的有向长度（降序） */
  lengths: number[];
  /** 状态编码 → 无向环编号（0..count-1） */
  loopOf: Map<number, number>;
  /** 有向环数（= 2 × 无向环数） */
  directedCount: number;
}

/** 全图追踪：返回环数、长度分布与无向环编号 */
export function trace(N: number, walls: Iterable<Wall>): TraceResult {
  const W = buildWallMap(N, walls);
  const M = 2 * N + 1;
  // 收集全部合法状态
  const states: number[] = [];
  for (let i = 0; i <= 2 * N; i++)
    for (let j = 0; j <= 2 * N; j++) {
      if ((i + j) % 2 === 0) continue;
      for (const dx of [-1, 1])
        for (const dy of [-1, 1])
          if (validState(N, i, j, dx, dy)) states.push(encodeState(N, i, j, dx, dy));
    }
  const unseen = new Set(states);
  const dirLoopOf = new Map<number, number>(); // 状态 → 有向环编号
  const dirLens: number[] = [];
  while (unseen.size > 0) {
    const start: number = unseen.values().next().value!;
    let [i, j, dx, dy] = decodeState(N, start);
    let cur = start;
    let k = 0;
    const id = dirLens.length;
    while (unseen.has(cur)) {
      unseen.delete(cur);
      dirLoopOf.set(cur, id);
      [i, j, dx, dy] = step(N, W, i, j, dx, dy);
      cur = encodeState(N, i, j, dx, dy);
      k++;
    }
    dirLens.push(k);
  }
  // 无向：每个状态与其反向伙伴 (i-dx, j-dy, -dx, -dy) 同环
  const uf = new UnionFind(dirLens.length);
  for (const s of states) {
    const [i, j, dx, dy] = decodeState(N, s);
    const rev = encodeState(N, i - dx, j - dy, -dx, -dy);
    const a = dirLoopOf.get(s)!;
    const b = dirLoopOf.get(rev)!;
    uf.union(a, b);
  }
  // 压缩为 0..count-1 的无向编号
  const remap = new Map<number, number>();
  const lengths: number[] = [];
  for (let d = 0; d < dirLens.length; d++) {
    const r = uf.find(d);
    if (!remap.has(r)) {
      remap.set(r, lengths.length);
      lengths.push(dirLens[d]);
    }
  }
  const loopOf = new Map<number, number>();
  for (const [s, d] of dirLoopOf) loopOf.set(s, remap.get(uf.find(d))!);
  lengths.sort((x, y) => y - x);
  return { count: lengths.length, lengths, loopOf, directedCount: dirLens.length };
}

/** 追踪一条从给定状态出发的有向环，返回顶点序列 [i,j] 与状态序列 */
export function traceLoopFrom(
  N: number,
  W: Map<number, WallType>,
  start: [number, number, number, number]
): { verts: [number, number][]; states: [number, number, number, number][] } {
  const verts: [number, number][] = [];
  const states: [number, number, number, number][] = [];
  let [i, j, dx, dy] = start;
  const startKey = encodeState(N, i, j, dx, dy);
  do {
    verts.push([i, j]);
    states.push([i, j, dx, dy]);
    [i, j, dx, dy] = step(N, W, i, j, dx, dy);
  } while (encodeState(N, i, j, dx, dy) !== startKey);
  return { verts, states };
}

// ---------- 并查集 ----------
export class UnionFind {
  parent: number[];
  rank: number[];
  /** 连通块数 */
  count: number;
  constructor(n: number) {
    this.parent = Array.from({ length: n }, (_, i) => i);
    this.rank = new Array(n).fill(0);
    this.count = n;
  }
  find(x: number): number {
    let r = x;
    while (this.parent[r] !== r) r = this.parent[r];
    while (this.parent[x] !== r) {
      const next = this.parent[x];
      this.parent[x] = r;
      x = next;
    }
    return r;
  }
  union(x: number, y: number): boolean {
    const rx = this.find(x);
    const ry = this.find(y);
    if (rx === ry) return false;
    if (this.rank[rx] < this.rank[ry]) this.parent[rx] = ry;
    else if (this.rank[rx] > this.rank[ry]) this.parent[ry] = rx;
    else {
      this.parent[ry] = rx;
      this.rank[rx]++;
    }
    this.count--;
    return true;
  }
  connected(x: number, y: number): boolean {
    return this.find(x) === this.find(y);
  }
}

// ---------- 墙图（格点图）辅助 ----------

/** 格点编码：p = x*(N+1)+y，x,y∈0..N */
export const pointKey = (N: number, x: number, y: number): number => x * (N + 1) + y;

/** 每个格点关联的墙数 */
export function pointDegrees(N: number, walls: Iterable<Wall>): Map<number, number> {
  const deg = new Map<number, number>();
  for (const w of walls) {
    for (const [x, y] of wallEndpoints(w)) {
      const k = pointKey(N, x, y);
      deg.set(k, (deg.get(k) ?? 0) + 1);
    }
  }
  return deg;
}

/** 墙图的连通块数、圈秩 β₁ = E − V + C */
export function wallGraphStats(N: number, walls: Wall[]): { components: number; beta1: number } {
  const pts = new Map<number, number>();
  const idx = (x: number, y: number) => {
    const k = pointKey(N, x, y);
    if (!pts.has(k)) pts.set(k, pts.size);
    return pts.get(k)!;
  };
  const edges: [number, number][] = [];
  for (const w of walls) {
    const [[x1, y1], [x2, y2]] = wallEndpoints(w);
    edges.push([idx(x1, y1), idx(x2, y2)]);
  }
  const uf = new UnionFind(pts.size);
  for (const [u, v] of edges) uf.union(u, v);
  const components = pts.size === 0 ? 0 : uf.count;
  return { components, beta1: edges.length - pts.size + components };
}
