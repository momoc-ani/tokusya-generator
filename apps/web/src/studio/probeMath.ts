/**
 * 探针拖拽的纯几何逻辑，抽出来便于单测（不依赖 WebGL）。
 * CarStudio 里的实现必须调用这些函数，测试才有意义。
 */

export type Vec3 = [number, number, number];

export interface ScreenMarker {
  key: string;
  /** 屏幕坐标（CSS px） */
  x: number;
  y: number;
}

/** 屏幕距离拾取：同一 key 的球/标签可能重复出现，需去重；超过阈值返回 null */
export function pickProbeByScreen(
  markers: ScreenMarker[],
  pointer: { x: number; y: number },
  threshold = 20,
): string | null {
  const bestByKey = new Map<string, number>();
  for (const marker of markers) {
    if (!marker.key) continue;
    const distance = Math.hypot(pointer.x - marker.x, pointer.y - marker.y);
    const current = bestByKey.get(marker.key);
    if (current === undefined || distance < current) bestByKey.set(marker.key, distance);
  }

  let picked: string | null = null;
  let best = threshold;
  for (const [key, distance] of bestByKey) {
    if (distance < best) {
      best = distance;
      picked = key;
    }
  }
  return picked;
}

/** 射线与平面求交（点法式）；平行或背向返回 null */
export function intersectRayPlane(
  rayOrigin: Vec3,
  rayDir: Vec3,
  planePoint: Vec3,
  planeNormal: Vec3,
  minDistance = 1e-4,
): Vec3 | null {
  const denom =
    rayDir[0] * planeNormal[0] + rayDir[1] * planeNormal[1] + rayDir[2] * planeNormal[2];
  if (Math.abs(denom) < 1e-6) return null;

  const diff: Vec3 = [
    planePoint[0] - rayOrigin[0],
    planePoint[1] - rayOrigin[1],
    planePoint[2] - rayOrigin[2],
  ];
  const t = (diff[0] * planeNormal[0] + diff[1] * planeNormal[1] + diff[2] * planeNormal[2]) / denom;
  if (t < minDistance) return null;

  return [rayOrigin[0] + rayDir[0] * t, rayOrigin[1] + rayDir[1] * t, rayOrigin[2] + rayDir[2] * t];
}

/** 把任意点投影回“过 anchor、法线为 dir”的平面：去掉沿 dir 的偏移 */
export function constrainToProbePlane(point: Vec3, anchor: Vec3, dir: Vec3): Vec3 {
  const length = Math.hypot(dir[0], dir[1], dir[2]) || 1;
  const normal: Vec3 = [dir[0] / length, dir[1] / length, dir[2] / length];
  const offset: Vec3 = [point[0] - anchor[0], point[1] - anchor[1], point[2] - anchor[2]];
  const along = offset[0] * normal[0] + offset[1] * normal[1] + offset[2] * normal[2];
  return [
    point[0] - normal[0] * along,
    point[1] - normal[1] * along,
    point[2] - normal[2] * along,
  ];
}

/** 世界坐标 → 包围盒归一化坐标（带拖拽范围钳制） */
export function worldToNormalized(
  point: Vec3,
  boxMin: Vec3,
  boxSize: Vec3,
  clampRange: [number, number] = [-1.2, 2.2],
): Vec3 {
  const clamp = (value: number) => Math.min(clampRange[1], Math.max(clampRange[0], value));
  return [
    clamp((point[0] - boxMin[0]) / (boxSize[0] || 1)),
    clamp((point[1] - boxMin[1]) / (boxSize[1] || 1)),
    clamp((point[2] - boxMin[2]) / (boxSize[2] || 1)),
  ];
}

/**
 * 透视相机的射线方向（相机在 origin，朝 target 看，yaw/pitch 由球坐标给出）。
 * 测试里用它模拟不同俯角，避免依赖 three。
 */
export function cameraRayForNdc(
  ndc: { x: number; y: number },
  options: { yawDeg: number; pitchDeg: number; fovDeg: number; aspect: number; distance: number },
): { origin: Vec3; dir: Vec3 } {
  const yaw = (options.yawDeg * Math.PI) / 180;
  const pitch = (options.pitchDeg * Math.PI) / 180;
  const fov = (options.fovDeg * Math.PI) / 180;

  // 相机位置（沿球坐标，看向原点）
  const origin: Vec3 = [
    options.distance * Math.cos(pitch) * Math.sin(yaw),
    options.distance * Math.sin(pitch),
    options.distance * Math.cos(pitch) * Math.cos(yaw),
  ];

  // 相机基向量：forward 指向原点
  const forward: Vec3 = [
    -origin[0] / options.distance,
    -origin[1] / options.distance,
    -origin[2] / options.distance,
  ];
  const worldUp: Vec3 = [0, 1, 0];
  const right: Vec3 = [
    forward[1] * worldUp[2] - forward[2] * worldUp[1],
    forward[2] * worldUp[0] - forward[0] * worldUp[2],
    forward[0] * worldUp[1] - forward[1] * worldUp[0],
  ];
  const rightLen = Math.hypot(...right) || 1;
  const rightN: Vec3 = [right[0] / rightLen, right[1] / rightLen, right[2] / rightLen];
  const up: Vec3 = [
    rightN[1] * forward[2] - rightN[2] * forward[1],
    rightN[2] * forward[0] - rightN[0] * forward[2],
    rightN[0] * forward[1] - rightN[1] * forward[0],
  ];

  const tanHalf = Math.tan(fov / 2);
  const dir: Vec3 = [
    forward[0] + rightN[0] * ndc.x * tanHalf * options.aspect + up[0] * ndc.y * tanHalf,
    forward[1] + rightN[1] * ndc.x * tanHalf * options.aspect + up[1] * ndc.y * tanHalf,
    forward[2] + rightN[2] * ndc.x * tanHalf * options.aspect + up[2] * ndc.y * tanHalf,
  ];
  const dirLen = Math.hypot(...dir) || 1;
  return { origin, dir: [dir[0] / dirLen, dir[1] / dirLen, dir[2] / dirLen] };
}