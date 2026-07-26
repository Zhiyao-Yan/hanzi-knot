import { describe, it, expect } from 'vitest';
import { Wall, trace, parseWallKey, wallKey } from '../src/lattice';
import {
  makeBitmap,
  setCell,
  getCell,
  bitmapToWalls,
  checkerboardViolations,
  autoFixBitmap,
  openGaps,
  parityOK,
  pipeline,
  polishGaps,
  cloneBitmap,
  Bitmap,
} from '../src/repair';
import { rng } from './helpers';

/** 测试用轮廓系统：三个矩形环 + 一个田字块（含孔洞与多轮廓） */
function contourBitmap(): Bitmap {
  const bm = makeBitmap(15);
  const ring = (x0: number, y0: number, x1: number, y1: number) => {
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++)
        if (x === x0 || x === x1 || y === y0 || y === y1) setCell(bm, x, y, true);
  };
  ring(1, 1, 6, 6);
  ring(8, 1, 13, 5);
  ring(2, 8, 12, 13);
  return bm;
}

describe('验收 4：缺口位置不变性', () => {
  it('固定轮廓系统随机滑动缺口 ×100，环数不变', () => {
    const N = 15;
    const walls = bitmapToWalls(contourBitmap());
    const rand = rng(424242);
    // 基线：默认顺序开缺口
    const base = openGaps(N, walls);
    expect(base.gaps.length).toBeGreaterThan(0);
    const baseCount = trace(N, base.kept).count;
    for (let trial = 0; trial < 100; trial++) {
      // 随机边序 ⇒ 每个独立圈的缺口开在随机位置
      const order = new Map(walls.map((w) => [wallKey(w), rand()]));
      const { kept, gaps } = openGaps(N, walls, (w) => order.get(wallKey(w))!);
      expect(gaps.length).toBe(base.gaps.length); // β₁ 与位置无关
      expect(trace(N, kept).count).toBe(baseCount);
    }
  });
});

describe('位图硬约束', () => {
  it('棋盘角检测与自动修复', () => {
    const bm = makeBitmap(15);
    setCell(bm, 3, 3, true);
    setCell(bm, 4, 4, true);
    expect(checkerboardViolations(bm)).toHaveLength(1);
    const { fixed } = autoFixBitmap(bm);
    expect(checkerboardViolations(fixed)).toHaveLength(0);
  });
});

describe('验收 6：修复算法性质', () => {
  function randomBitmap(seed: number): Bitmap {
    const N = 15;
    const bm = makeBitmap(N);
    const rand = rng(seed);
    // 随机走笔画：3–5 条随机折线
    const strokes = 3 + Math.floor(rand() * 3);
    for (let s = 0; s < strokes; s++) {
      let x = 1 + Math.floor(rand() * (N - 2));
      let y = 1 + Math.floor(rand() * (N - 2));
      const len = 4 + Math.floor(rand() * 10);
      for (let k = 0; k < len; k++) {
        setCell(bm, x, y, true);
        const dir = Math.floor(rand() * 4);
        const [dx, dy] = [[1, 0], [-1, 0], [0, 1], [0, -1]][dir];
        x = Math.min(N - 2, Math.max(1, x + dx));
        y = Math.min(N - 2, Math.max(1, y + dy));
      }
    }
    return autoFixBitmap(bm).fixed;
  }

  it('任意合法位图：管线结束后环数恒为 1 或给出明确失败原因', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const bm = randomBitmap(seed * 1000 + 7);
      const { result } = pipeline(bm);
      if (result.loops !== 1) {
        expect(result.failure).toBeTruthy();
      } else {
        expect(trace(15, [...result.walls].map(parseWallKey)).count).toBe(1);
        expect(parityOK(15, result.walls.size)).toBe(true);
      }
    }
  });

  it('合并步全程不重追踪：追踪次数 ≤ 1 + d 类操作数', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const bm = randomBitmap(seed * 3000 + 11);
      const { result } = pipeline(bm);
      expect(result.traceCount).toBeLessThanOrEqual(1 + result.flipCount);
    }
  });

  it('田字端到端：单环 + 抛光后仍单环', () => {
    const N = 15;
    const bm = makeBitmap(N);
    for (let x = 2; x <= 12; x++)
      for (let y = 2; y <= 12; y++)
        if (x === 2 || x === 12 || y === 2 || y === 12 || x === 7 || y === 7) setCell(bm, x, y, true);
    const { result } = pipeline(bm);
    expect(result.failure).toBeUndefined();
    expect(result.loops).toBe(1);
    // 抛光：环数不变
    polishGaps(N, result.walls, result.bitmap!);
    expect(trace(N, [...result.walls].map(parseWallKey)).count).toBe(1);
  });
});
