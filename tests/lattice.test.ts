import { describe, it, expect } from 'vitest';
import { trace, wallGraphStats, pointDegrees, isValidWall } from '../src/lattice';
import { YAO_N, YAO_WALLS } from '../src/yao';
import { rng, allSlots } from './helpers';

describe('验收 1：空盘', () => {
  it('N=15 空盘恰好 15 环，全部有向长 60', () => {
    const tr = trace(15, []);
    expect(tr.count).toBe(15);
    expect(tr.lengths).toHaveLength(15);
    for (const l of tr.lengths) expect(l).toBe(60);
  });

  it('任意 N 空盘恰好 N 环', () => {
    for (const N of [9, 11, 13, 17, 25]) {
      expect(trace(N, []).count).toBe(N);
    }
  });
});

describe('验收 2：全墙', () => {
  it('N=15 全部 2N(N-1)=420 墙 → 225 环，全部长 4', () => {
    const slots = allSlots(15);
    expect(slots).toHaveLength(2 * 15 * 14);
    const tr = trace(15, slots);
    expect(tr.count).toBe(225);
    for (const l of tr.lengths) expect(l).toBe(4);
  });
});

describe('验收 3：奇偶律与 ±1 定律', () => {
  const N = 15;
  const slots = allSlots(N);

  it('随机墙集 ×200：环数 ≡ N + 墙数 (mod 2) 无一例外', () => {
    const rand = rng(12345);
    for (let trial = 0; trial < 200; trial++) {
      const p = rand();
      const walls = slots.filter(() => rand() < p);
      const tr = trace(N, walls);
      expect(Math.abs(tr.count - (N + walls.length)) % 2).toBe(0);
    }
  });

  it('随机单墙翻转 ×200：|Δ环数| = 1，绝无 0', () => {
    const rand = rng(67890);
    for (let trial = 0; trial < 200; trial++) {
      const p = rand();
      const set = new Set<number>();
      slots.forEach((_, k) => {
        if (rand() < p) set.add(k);
      });
      const before = trace(N, slots.filter((_, k) => set.has(k))).count;
      const flip = Math.floor(rand() * slots.length);
      if (set.has(flip)) set.delete(flip);
      else set.add(flip);
      const after = trace(N, slots.filter((_, k) => set.has(k))).count;
      expect(Math.abs(after - before)).toBe(1);
    }
  });
});

describe('验收 5：瑶字黄金向量', () => {
  it('134 道墙 → 环数 1、单环有向长 900', () => {
    expect(YAO_WALLS).toHaveLength(134);
    expect(YAO_WALLS.filter((w) => w.t === 'V')).toHaveLength(52);
    expect(YAO_WALLS.filter((w) => w.t === 'H')).toHaveLength(82);
    for (const w of YAO_WALLS) expect(isValidWall(YAO_N, w)).toBe(true);
    const tr = trace(YAO_N, YAO_WALLS);
    expect(tr.count).toBe(1);
    // 900 段 = 420 个内部交叉点各两次 + 60 个边框反射点各一次
    expect(tr.lengths).toEqual([900]);
    // 每段的正反两个方向都登记了同一环号
    expect(tr.loopOf.size).toBe(1800);
  });

  it('附加断言：11 个连通分支、全部开放路径（无闭圈）、格点关联墙数 ≤ 2', () => {
    const { components, beta1 } = wallGraphStats(YAO_N, YAO_WALLS);
    expect(components).toBe(11);
    expect(beta1).toBe(0);
    const deg = pointDegrees(YAO_N, YAO_WALLS);
    for (const d of deg.values()) expect(d).toBeLessThanOrEqual(2);
  });
});
