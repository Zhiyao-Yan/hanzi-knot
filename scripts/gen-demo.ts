/**
 * 生成 README 演示图：
 *  1. 瑶 — 直接用黄金墙图渲染（校准图）
 *  2. 田 — 手工位图走完整管线（位图 → 缺口 → 奇偶 → 单环修复 → 抛光）验证泛化
 *
 * 用法：npm run demo
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { trace, parseWallKey } from '../src/lattice';
import { renderSVG } from '../src/render';
import { YAO_N, YAO_WALLS } from '../src/yao';
import { makeBitmap, setCell, pipeline, polishGaps, computeStats } from '../src/repair';

mkdirSync('assets', { recursive: true });

// ---- 瑶 ----
const yaoTrace = trace(YAO_N, YAO_WALLS);
if (yaoTrace.count !== 1 || yaoTrace.lengths[0] !== 900)
  throw new Error(`瑶字黄金向量校验失败：${yaoTrace.count} 环 ${yaoTrace.lengths}`);
writeFileSync('assets/yao.svg', renderSVG(YAO_N, YAO_WALLS));
console.log('✓ assets/yao.svg — 单环，有向长 900');

// ---- 田（完整管线泛化验证） ----
const N = 15;
const bm = makeBitmap(N);
for (let x = 2; x <= 12; x++)
  for (let y = 2; y <= 12; y++)
    if (x === 2 || x === 12 || y === 2 || y === 12 || x === 7 || y === 7) setCell(bm, x, y, true);

const { result } = pipeline(bm);
if (result.failure || result.loops !== 1)
  throw new Error(`田字管线失败：${result.failure ?? `${result.loops} 环`}`);
polishGaps(N, result.walls, result.bitmap!);
const stats = computeStats(N, result.walls, result.bitmap);
if (stats.loops !== 1) throw new Error('抛光后环数不为 1');
writeFileSync('assets/tian.svg', renderSVG(N, [...result.walls].map(parseWallKey)));
console.log(
  `✓ assets/tian.svg — 单环（${stats.wallCount} 墙，${result.ops.length} 步修复，追踪 ${result.traceCount} 次）`
);
