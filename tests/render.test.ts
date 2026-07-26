import { describe, it, expect } from 'vitest';
import { computeWeave, renderSVG } from '../src/render';
import { YAO_N, YAO_WALLS } from '../src/yao';
import { rng, allSlots } from './helpers';

describe('渲染规范：编织断言', () => {
  it('瑶字：over/under 严格交替、每个自由交叉点恰好一上一下', () => {
    const wv = computeWeave(YAO_N, YAO_WALLS);
    // 420 内部交叉点 − 134 墙 = 286 个自由交叉点，各有一条在上绳段
    expect(wv.overSlash.size).toBe(286);
    expect(wv.loops).toHaveLength(1);
    expect(wv.loops[0].verts).toHaveLength(900);
  });

  it('全局取反同样满足断言', () => {
    expect(() => computeWeave(YAO_N, YAO_WALLS, true)).not.toThrow();
  });

  it('空盘与随机墙集 ×20 均满足编织断言', () => {
    expect(() => computeWeave(15, [])).not.toThrow();
    const slots = allSlots(15);
    const rand = rng(20240727);
    for (let trial = 0; trial < 20; trial++) {
      const p = rand();
      const walls = slots.filter(() => rand() < p);
      expect(() => computeWeave(15, walls)).not.toThrow();
    }
  });

  it('SVG 输出包含三层绸带与配色', () => {
    const svg = renderSVG(YAO_N, YAO_WALLS);
    expect(svg).toContain('<svg');
    expect(svg).toContain('rgb(118, 83, 156)'); // 轮廓紫
    expect(svg).toContain('rgb(242, 155, 194)'); // 绸带粉
    expect(svg).toContain('rgb(192, 230, 242)'); // 外框淡蓝
    expect(svg).toContain('linearGradient');
  });
});
