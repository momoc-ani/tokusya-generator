import { describe, expect, it } from 'vitest';
import {
  canvasToSurfaceU,
  canvasToUnit,
  frontAtRight,
  frontSignForNormal,
  panelBox,
  paintXToPx,
  surfaceUToCanvas,
  unitToCanvas,
} from './flatMirror';

describe('2D 画布镜像显示', () => {
  // G6：左前门 uRange [0.59,0.97]（u+ 指车头），右前门 [0.03,0.41]（右侧面 u+ 指车尾）
  const frontDoorL: [number, number] = [0.59, 0.97];
  const frontDoorR: [number, number] = [0.03, 0.41];

  it('左侧身：不镜像时左前门在画布右侧，镜像后整块翻到左侧且宽度不变', () => {
    const normal = panelBox(frontDoorL, false);
    expect(normal.leftPct).toBeCloseTo(59, 4);
    expect(normal.widthPct).toBeCloseTo(38, 4);

    const mirrored = panelBox(frontDoorL, true);
    expect(mirrored.leftPct).toBeCloseTo(3, 4); // 1 - 0.97 = 0.03
    expect(mirrored.widthPct).toBeCloseTo(38, 4);
  });

  it('右侧身：不镜像时右前门在画布左侧，镜像后翻到右侧', () => {
    expect(panelBox(frontDoorR, false).leftPct).toBeCloseTo(3, 4);
    expect(panelBox(frontDoorR, true).leftPct).toBeCloseTo(59, 4);
  });

  it('贴花坐标跟着门走：u=+0.28 在左前门中心，镜像后落到 0.22', () => {
    expect(surfaceUToCanvas(0.28, false)).toBeCloseTo(0.78, 6);
    expect(surfaceUToCanvas(0.28, true)).toBeCloseTo(0.22, 6);
    // 与板件框中心一致（0.59..0.97 → 中心 0.78）
    expect(surfaceUToCanvas(0.28, false)).toBeCloseTo((0.59 + 0.97) / 2, 6);
  });

  it('指针换算与显示换算互逆，保证写回去的仍是面内坐标', () => {
    for (const mirror of [false, true]) {
      for (const u of [-0.5, -0.28, 0, 0.28, 0.5]) {
        const back = canvasToSurfaceU(surfaceUToCanvas(u, mirror), mirror);
        expect(back).toBeCloseTo(u, 6);
      }
      for (const x of [0, 0.03, 0.5, 0.97, 1]) {
        expect(canvasToUnit(unitToCanvas(x, mirror), mirror)).toBeCloseTo(x, 6);
      }
    }
  });

  it('车头朝向：左侧面镜像后车头由右变左，右侧面相反', () => {
    const left = frontSignForNormal(-1); // 左侧面 normal.x = −1 → u+ 指车头
    const right = frontSignForNormal(1);
    expect(left).toBe(1);
    expect(right).toBe(-1);

    expect(frontAtRight(left, false)).toBe(true);
    expect(frontAtRight(left, true)).toBe(false);
    expect(frontAtRight(right, false)).toBe(false);
    expect(frontAtRight(right, true)).toBe(true);
    // 机盖这类水平面没有“车头在左/右”的说法
    expect(frontAtRight(frontSignForNormal(0), false)).toBe(false);
  });

  it('笔画像素换算：镜像时同一条笔画画到镜像位置', () => {
    expect(paintXToPx(0.2, 1000, false)).toBeCloseTo(200, 6);
    expect(paintXToPx(0.2, 1000, true)).toBeCloseTo(800, 6);
  });
});
