import { describe, expect, it } from 'vitest';
import {
  cameraRayForNdc,
  constrainToProbePlane,
  intersectRayPlane,
  pickProbeByScreen,
  worldToNormalized,
  type ScreenMarker,
  type Vec3,
} from './probeMath';

const distance3 = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

describe('屏幕距离拾取（标签精灵同 key 去重）', () => {
  it('点到标签时仍返回所属面，而不是 undefined', () => {
    // 球在 (900,370)，标签被抬起 18px；两者共用同一个 key
    const markers: ScreenMarker[] = [
      { key: 'hood', x: 900, y: 370 },
      { key: 'hood', x: 900, y: 352 },
      { key: 'roof', x: 940, y: 300 },
    ];

    expect(pickProbeByScreen(markers, { x: 901, y: 353 }, 20)).toBe('hood');
    expect(pickProbeByScreen(markers, { x: 940, y: 302 }, 20)).toBe('roof');
  });

  it('超过阈值或 key 为空时返回 null（不返回空串，避免下游 surfaces[undefined]）', () => {
    const markers: ScreenMarker[] = [
      { key: '', x: 900, y: 370 },
      { key: 'hood', x: 100, y: 100 },
    ];

    expect(pickProbeByScreen(markers, { x: 900, y: 370 }, 20)).toBeNull();
    expect(pickProbeByScreen(markers, { x: 900, y: 370 }, 20)).not.toBe('');
  });

  it('多个面竞争时取最近的一个', () => {
    const markers: ScreenMarker[] = [
      { key: 'left', x: 100, y: 100 },
      { key: 'right', x: 112, y: 100 },
    ];
    expect(pickProbeByScreen(markers, { x: 110, y: 100 }, 30)).toBe('right');
  });
});

describe('低俯角斜视下的拖拽约束', () => {
  // 近似标定面板：yaw 32°、pitch 5°、视口 1074×298
  const camera = { yawDeg: 32, pitchDeg: 5, fovDeg: 38, aspect: 1074 / 298, distance: 9 };
  const anchor: Vec3 = [0, 1.85, 1.4]; // 机盖探针原点（在车身上方）
  const probeDir: Vec3 = [0, -1, 0]; // 机盖探针朝下
  const viewDir = (() => {
    const ray = cameraRayForNdc({ x: 0, y: 0 }, camera);
    return ray.dir;
  })();

  const dragTo = (ndcX: number, ndcY: number) => {
    const ray = cameraRayForNdc({ x: ndcX, y: ndcY }, camera);
    const hit = intersectRayPlane(ray.origin, ray.dir, anchor, viewDir);
    return hit;
  };

  it('屏幕平面与探针平面近乎平行时，约束后仍落在探针平面内', () => {
    const hit = dragTo(0.06, 0.02);
    expect(hit).not.toBeNull();

    const constrained = constrainToProbePlane(hit as Vec3, anchor, probeDir);
    // 与探针平面法线的偏移必须为 0，即高度不变
    expect(Math.abs(dot([constrained[0] - anchor[0], constrained[1] - anchor[1], constrained[2] - anchor[2]], probeDir))).toBeLessThan(1e-6);
    expect(constrained[1]).toBeCloseTo(anchor[1], 6);
  });

  it('未约束的命中点会离开探针平面 1m 以上，约束后归零', () => {
    const hit = dragTo(0.06, 0.02) as Vec3;
    expect(hit).not.toBeNull();

    // 原始命中点到探针平面的距离：不约束的话，机盖探针会被拖到车身下方 1.6m
    const offsetBefore = Math.abs(
      dot([hit[0] - anchor[0], hit[1] - anchor[1], hit[2] - anchor[2]], probeDir),
    );
    expect(offsetBefore).toBeGreaterThan(1);

    const constrained = constrainToProbePlane(hit, anchor, probeDir);
    const offsetAfter = Math.abs(
      dot(
        [constrained[0] - anchor[0], constrained[1] - anchor[1], constrained[2] - anchor[2]],
        probeDir,
      ),
    );
    expect(offsetAfter).toBeLessThan(1e-6);

    // 位移有界：30px 拖动不应超过 1.5m，也不该是 0（否则等于没拖动）
    const constrainedMove = distance3(constrained, anchor);
    expect(constrainedMove).toBeGreaterThan(0.5);
    expect(constrainedMove).toBeLessThan(1.5);
  });

  it('拖出车身范围时归一化坐标被钳制，不会产生越界数值', () => {
    const hit = dragTo(0.6, 0.4) ?? [10, 2, 6];
    const constrained = constrainToProbePlane(hit, anchor, probeDir);
    const normalized = worldToNormalized(constrained, [-1.09, 0, -2.37], [2.18, 1.5, 4.75]);

    expect(Number.isFinite(normalized[0])).toBe(true);
    expect(normalized[0]).toBeLessThanOrEqual(2.2);
    expect(normalized[0]).toBeGreaterThanOrEqual(-1.2);
    expect(normalized[1]).toBeCloseTo(1.2333, 3);
  });
});

describe('射线求交基本行为', () => {
  it('平行于平面时返回 null', () => {
    expect(intersectRayPlane([0, 5, 0], [1, 0, 0], [0, 0, 0], [0, 1, 0])).toBeNull();
  });

  it('背向平面时返回 null', () => {
    expect(intersectRayPlane([0, 5, 0], [0, 1, 0], [0, 0, 0], [0, 1, 0])).toBeNull();
  });

  it('正对平面时命中预期位置', () => {
    const hit = intersectRayPlane([0, 5, 0], [0, -1, 0], [0, 1.85, 1.4], [0, 1, 0]);
    expect(hit).not.toBeNull();
    expect(hit![1]).toBeCloseTo(1.85, 6);
  });
});