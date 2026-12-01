import fs from 'node:fs';
import type { SurfaceId } from '@tokusya/shared';
import { loadTriangles, raycast, rotationY, transformSoup, translateSoup, type TriangleSoup } from './geometry';

export interface Normalization {
  rotateToZ: boolean;
  flipped: boolean;
  translate: [number, number, number];
}

const cache = new Map<string, { soup: TriangleSoup; mtimeMs: number }>();

async function getSoup(file: string): Promise<TriangleSoup> {
  const mtimeMs = fs.statSync(file).mtimeMs;
  const hit = cache.get(file);
  if (hit && hit.mtimeMs === mtimeMs) return hit.soup;
  const soup = await loadTriangles(file);
  cache.set(file, { soup, mtimeMs });
  return soup;
}

export interface ProbeRequest {
  surface: SurfaceId;
  origin: [number, number, number];
  dir: [number, number, number];
}

/** 用服务端几何打探针，返回命中点（毫米，模型自身坐标系）与距离 */
export async function probePoints(
  file: string,
  probes: ProbeRequest[],
  normalization?: Normalization,
): Promise<Record<string, { pointMm: [number, number, number]; distance: number } | null>> {
  let soup = await getSoup(file);
  if (normalization) {
    if (normalization.rotateToZ) soup = transformSoup(soup, rotationY(90));
    if (normalization.flipped) soup = transformSoup(soup, rotationY(180));
    soup = translateSoup(soup, ...normalization.translate);
  }
  const { min, max } = soup.bbox;
  const w = max[0] - min[0];
  const h = max[1] - min[1];
  const d = max[2] - min[2];

  const out: Record<string, { pointMm: [number, number, number]; distance: number } | null> = {};
  for (const probe of probes) {
    const origin: [number, number, number] = [
      min[0] + probe.origin[0] * w,
      min[1] + probe.origin[1] * h,
      min[2] + probe.origin[2] * d,
    ];
    const hit = raycast(soup, origin, probe.dir, 60);
    out[probe.surface] = hit
      ? {
          pointMm: [
            Math.round(hit.point[0] * 1000),
            Math.round(hit.point[1] * 1000),
            Math.round(hit.point[2] * 1000),
          ],
          distance: Number(hit.distance.toFixed(3)),
        }
      : null;
  }
  return out;
}