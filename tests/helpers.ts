import { Wall } from '../src/lattice';

/** 可复现伪随机数（mulberry32） */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 全部 2N(N-1) 个墙槽位 */
export function allSlots(N: number): Wall[] {
  const out: Wall[] = [];
  for (let a = 1; a <= N - 1; a++) for (let b = 0; b <= N - 1; b++) out.push({ t: 'V', a, b });
  for (let a = 0; a <= N - 1; a++) for (let b = 1; b <= N - 1; b++) out.push({ t: 'H', a, b });
  return out;
}
