import { describe, expect, it } from 'vitest';
import { measureUnfold, unfoldPercent, type SurfaceFrame } from '@tokusya/shared';

const frame: SurfaceFrame = {
  origin: [0, 0, 0],
  normal: [0, 1, 0],
  right: [1, 0, 0],
  up: [0, 0, 1],
  width: 2,
  height: 1,
};

/** 造一个平面网格：x∈[-1,1]，z∈[-0.5,0.5]，返回三角面顶点数组 */
function flatGrid(rows = 2, cols = 4) {
  const pos: number[] = [];
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const x0 = -1 + (c / cols) * 2;
      const x1 = -1 + ((c + 1) / cols) * 2;
      const z0 = -0.5 + (r / rows) * 1;
      const z1 = -0.5 + ((r + 1) / rows) * 1;
      // 两个三角形（朝 +Y）
      pos.push(x0, 0, z0, x1, 0, z1, x1, 0, z0);
      pos.push(x0, 0, z0, x0, 0, z1, x1, 0, z1);
    }
  }
  return pos;
}

describe('曲面展开（按几何面积）', () => {
  it('完全平整的面：展开系数为 0', () => {
    const r = measureUnfold(flatGrid(), null, frame);
    expect(r.planarArea).toBeCloseTo(2, 6);
    expect(r.surfaceArea).toBeCloseTo(2, 4);
    expect(r.projectedArea).toBeCloseTo(2, 4);
    expect(r.factor).toBeCloseTo(0, 3);
    expect(r.triangles).toBe(16);
  });

  it('带拱高的曲面：面积大于投影，系数为正', () => {
    // 把平面沿 x 方向拱起成半圆柱：同样投影宽度，弧长更长
    const cols = 64;
    const pos: number[] = [];
    const radius = 1 / Math.PI; // 半圆周长 = 1*2 = 投影宽度 2
    for (let c = 0; c < cols; c += 1) {
      const a0 = Math.PI * (c / cols);
      const a1 = Math.PI * ((c + 1) / cols);
      const x0 = Math.cos(a0) * radius;
      const y0 = Math.sin(a0) * radius;
      const x1 = Math.cos(a1) * radius;
      const y1 = Math.sin(a1) * radius;
      pos.push(x0, y0, -0.5, x1, y1, -0.5, x1, y1, 0.5);
      pos.push(x0, y0, -0.5, x1, y1, 0.5, x0, y0, 0.5);
    }
    const r = measureUnfold(pos, null, frame);
    // 弧长 πr = 1（曲面面积），投影宽度 2r → 系数 = π/2 − 1 ≈ 0.571
    expect(r.surfaceArea).toBeCloseTo(1, 2);
    expect(r.projectedArea).toBeCloseTo(2 / Math.PI, 2);
    expect(r.factor).toBeCloseTo(Math.PI / 2 - 1, 1);
    expect(unfoldPercent(r)).toBeCloseTo(57.1, 0);
  });

  it('背向该面的三角面不计入（避免把车底也算进引擎盖）', () => {
    const up = flatGrid(1, 1);
    // 每个三角形交换后两个顶点 → 绕序反转 → 法线朝 −Y
    const flipped = [...up];
    for (let t = 0; t < flipped.length; t += 9) {
      for (let k = 0; k < 3; k += 1) {
        const b = t + 3 + k;
        const c = t + 6 + k;
        const tmp = flipped[b];
        flipped[b] = flipped[c];
        flipped[c] = tmp;
      }
    }
    const r = measureUnfold(flipped, null, frame);
    expect(r.surfaceArea).toBeCloseTo(0, 6);
    expect(r.triangles).toBe(0);
  });

  it('落在矩形外的三角面不计入（只统计该语义面范围）', () => {
    const outside = [5, 0, 0, 6, 0, 0, 6, 0, 1];
    const r = measureUnfold(outside, null, frame);
    expect(r.surfaceArea).toBe(0);
    expect(r.triangles).toBe(0);
  });

  it('带索引的网格与不带索引结果一致', () => {
    const grid = flatGrid(2, 2);
    const byIndex = measureUnfold(grid, null, frame);
    const indices = Array.from({ length: grid.length / 3 }, (_, i) => i);
    const byIndices = measureUnfold(grid, indices, frame);
    expect(byIndices.surfaceArea).toBeCloseTo(byIndex.surfaceArea, 6);
    expect(byIndices.triangles).toBe(byIndex.triangles);
  });

  it('unfoldPercent 保留一位小数并夹掉负值', () => {
    expect(
      unfoldPercent({ planarArea: 1, surfaceArea: 1.0625, projectedArea: 1, factor: 0.0625, triangles: 1 }),
    ).toBe(6.3);
    expect(
      unfoldPercent({ planarArea: 1, surfaceArea: 0.99, projectedArea: 1, factor: -0.01, triangles: 1 }),
    ).toBe(0);
  });
});
