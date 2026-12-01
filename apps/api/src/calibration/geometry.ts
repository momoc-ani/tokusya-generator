import fs from 'node:fs';
import path from 'node:path';
import { NodeIO, type Document, type Node as GltfNode, type Primitive } from '@gltf-transform/core';
import { KHRDracoMeshCompression } from '@gltf-transform/extensions';
import draco3d from 'draco3dgltf';

/** 极简 4x4（列主序，与 glTF 一致） */
export type Mat4 = number[];

export const identity = (): Mat4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + r] * b[c * 4 + k];
      out[c * 4 + r] = sum;
    }
  }
  return out;
}

export function compose(t: number[], q: number[], s: number[]): Mat4 {
  const [x, y, z, w] = q;
  const xx = x * x;
  const yy = y * y;
  const zz = z * z;
  const xy = x * y;
  const xz = x * z;
  const yz = y * z;
  const wx = w * x;
  const wy = w * y;
  const wz = w * z;
  return [
    (1 - 2 * (yy + zz)) * s[0],
    2 * (xy + wz) * s[0],
    2 * (xz - wy) * s[0],
    0,
    2 * (xy - wz) * s[1],
    (1 - 2 * (xx + zz)) * s[1],
    2 * (yz + wx) * s[1],
    0,
    2 * (xz + wy) * s[2],
    2 * (yz - wx) * s[2],
    (1 - 2 * (xx + yy)) * s[2],
    0,
    t[0],
    t[1],
    t[2],
    1,
  ];
}

export function applyPoint(m: Mat4, p: ArrayLike<number>): [number, number, number] {
  const [x, y, z] = [p[0], p[1], p[2]];
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

export function rotationY(deg: number): Mat4 {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1];
}

export interface TriangleSoup {
  /** 每 9 个数一个三角形（世界坐标，米） */
  positions: Float32Array;
  bbox: { min: [number, number, number]; max: [number, number, number] };
  triangles: number;
  meshNames: string[];
  materialNames: string[];
  paintMeshNames: string[];
}

/** 读 GLB/glTF，展开 Draco，输出世界坐标三角面 */
/** 极简 OBJ 解析：只要几何（v + f），够标定用 */
export function parseObj(file: string): TriangleSoup {
  const text = fs.readFileSync(file, 'utf8');
  const verts: number[] = [];
  const out: number[] = [];
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('v ')) {
      const [x, y, z] = line.split(/\s+/).slice(1, 4).map(Number);
      verts.push(x, y, z);
      if (x < min[0]) min[0] = x;
      if (y < min[1]) min[1] = y;
      if (z < min[2]) min[2] = z;
      if (x > max[0]) max[0] = x;
      if (y > max[1]) max[1] = y;
      if (z > max[2]) max[2] = z;
    } else if (line.startsWith('f ')) {
      const idx = line
        .split(/\s+/)
        .slice(1)
        .map((token) => {
          const first = token.split('/')[0];
          const index = Number(first);
          return index < 0 ? verts.length / 3 + index : index - 1;
        });
      for (let i = 1; i + 1 < idx.length; i++) {
        for (const vertexIndex of [idx[0], idx[i], idx[i + 1]]) {
          out.push(verts[vertexIndex * 3], verts[vertexIndex * 3 + 1], verts[vertexIndex * 3 + 2]);
        }
      }
    }
  }

  return {
    positions: new Float32Array(out),
    bbox: { min, max },
    triangles: Math.floor(out.length / 9),
    meshNames: ['obj-mesh'],
    materialNames: [],
    paintMeshNames: [],
  };
}

export async function loadTriangles(
  file: string,
  options: { exclude?: RegExp } = {
    exclude: /(^|\s)RYY|固定摄像头|ground|shadow|plane|地板|地面|fabric|carpet|interior|seat|内饰|座椅|地毯/i,
  },
): Promise<TriangleSoup> {
  if (/\.obj$/i.test(file)) return parseObj(file);
  const io = new NodeIO().registerExtensions([KHRDracoMeshCompression]).registerDependencies({
    'draco3d.decoder': await draco3d.createDecoderModule({}),
    'draco3d.encoder': await draco3d.createEncoderModule({}),
  });
  const doc: Document = await io.read(file);
  const out: number[] = [];
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];

  const walk = (node: GltfNode, parent: Mat4) => {
    const local = node.getMatrix() ?? compose(node.getTranslation(), node.getRotation(), node.getScale());
    const world = multiply(parent, local);
    const mesh = node.getMesh();
    const meshName = `${mesh?.getName() ?? ''} ${node.getName() ?? ''}`.trim();
    const excluded = !!options.exclude && options.exclude.test(meshName);
    if (mesh && !excluded) {
      for (const prim of mesh.listPrimitives()) {
        const pos = prim.getAttribute('POSITION');
        if (!pos) continue;
        const indices = prim.getIndices();
        const count = pos.getCount();
        const arr = pos.getArray();
        if (!arr) continue;
        const stride = pos.getElementSize();
        const points: number[] = [];
        for (let i = 0; i < count; i++) {
          const base = i * stride;
          const [x, y, z] = applyPoint(world, [arr[base], arr[base + 1], arr[base + 2]]);
          points.push(x, y, z);
          if (x < min[0]) min[0] = x;
          if (y < min[1]) min[1] = y;
          if (z < min[2]) min[2] = z;
          if (x > max[0]) max[0] = x;
          if (y > max[1]) max[1] = y;
          if (z > max[2]) max[2] = z;
        }
        if (indices) {
          for (let i = 0; i < indices.getCount(); i += 3) {
            for (let k = 0; k < 3; k++) {
              const idx = indices.getScalar(i + k);
              out.push(points[idx * 3], points[idx * 3 + 1], points[idx * 3 + 2]);
            }
          }
        } else {
          out.push(...points);
        }
      }
    }
    for (const child of node.listChildren()) walk(child, world);
  };

  for (const scene of doc.getRoot().listScenes()) {
    for (const node of scene.listChildren()) walk(node, identity());
  }

  const meshNames = new Set<string>();
  const materialNames = new Set<string>();
  const paintMeshNames = new Set<string>();
  for (const mesh of doc.getRoot().listMeshes()) {
    if (mesh.getName()) meshNames.add(mesh.getName());
    for (const prim of mesh.listPrimitives()) {
      const mat = prim.getMaterial();
      const matName = mat?.getName() ?? '';
      if (matName) materialNames.add(matName);
      if (/paint|carpaint|车漆/i.test(matName) && mesh.getName()) paintMeshNames.add(mesh.getName());
    }
  }

  return {
    positions: new Float32Array(out),
    bbox: { min, max },
    triangles: Math.floor(out.length / 9),
    meshNames: [...meshNames],
    materialNames: [...materialNames],
    paintMeshNames: [...paintMeshNames],
  };
}

/** 面法线（不做归一化前的叉积即可，后面归一化） */
export function faceNormal(a: number, b: number, c: number, positions: Float32Array): [number, number, number] {
  const ax = positions[a * 3];
  const ay = positions[a * 3 + 1];
  const az = positions[a * 3 + 2];
  const bx = positions[b * 3] - ax;
  const by = positions[b * 3 + 1] - ay;
  const bz = positions[b * 3 + 2] - az;
  const cx = positions[c * 3] - ax;
  const cy = positions[c * 3 + 1] - ay;
  const cz = positions[c * 3 + 2] - az;
  const nx = by * cz - bz * cy;
  const ny = bz * cx - bx * cz;
  const nz = bx * cy - by * cx;
  const len = Math.hypot(nx, ny, nz) || 1;
  return [nx / len, ny / len, nz / len];
}

export interface RayHit {
  point: [number, number, number];
  normal: [number, number, number];
  distance: number;
}

/** Möller–Trumbore，返回最近正向命中 */
export function raycast(
  soup: TriangleSoup,
  origin: [number, number, number],
  dir: [number, number, number],
  maxDistance = 50,
): RayHit | null {
  const p = soup.positions;
  let best: RayHit | null = null;
  const [ox, oy, oz] = origin;
  const [dx, dy, dz] = dir;

  for (let t = 0; t < p.length; t += 9) {
    const e1x = p[t + 3] - p[t];
    const e1y = p[t + 4] - p[t + 1];
    const e1z = p[t + 5] - p[t + 2];
    const e2x = p[t + 6] - p[t];
    const e2y = p[t + 7] - p[t + 1];
    const e2z = p[t + 8] - p[t + 2];

    const px = dy * e2z - dz * e2y;
    const py = dz * e2x - dx * e2z;
    const pz = dx * e2y - dy * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-8) continue;
    const inv = 1 / det;

    const tx = ox - p[t];
    const ty = oy - p[t + 1];
    const tz = oz - p[t + 2];
    const u = (tx * px + ty * py + tz * pz) * inv;
    if (u < 0 || u > 1) continue;

    const qx = ty * e1z - tz * e1y;
    const qy = tz * e1x - tx * e1z;
    const qz = tx * e1y - ty * e1x;
    const v = (dx * qx + dy * qy + dz * qz) * inv;
    if (v < 0 || u + v > 1) continue;

    const distance = (e2x * qx + e2y * qy + e2z * qz) * inv;
    if (distance <= 0.001 || distance > maxDistance) continue;
    if (best && distance >= best.distance) continue;

    best = {
      point: [ox + dx * distance, oy + dy * distance, oz + dz * distance],
      normal: faceNormal(t, t + 1, t + 2, p),
      distance,
    };
  }

  return best;
}

/** 对整份三角面应用矩阵（标定归一化用） */
export function transformSoup(soup: TriangleSoup, m: Mat4): TriangleSoup {
  const p = soup.positions;
  const out = new Float32Array(p.length);
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i];
    const y = p[i + 1];
    const z = p[i + 2];
    const nx = m[0] * x + m[4] * y + m[8] * z + m[12];
    const ny = m[1] * x + m[5] * y + m[9] * z + m[13];
    const nz = m[2] * x + m[6] * y + m[10] * z + m[14];
    out[i] = nx;
    out[i + 1] = ny;
    out[i + 2] = nz;
    if (nx < min[0]) min[0] = nx;
    if (ny < min[1]) min[1] = ny;
    if (nz < min[2]) min[2] = nz;
    if (nx > max[0]) max[0] = nx;
    if (ny > max[1]) max[1] = ny;
    if (nz > max[2]) max[2] = nz;
  }
  return { ...soup, positions: out, bbox: { min, max } };
}

export function translateSoup(soup: TriangleSoup, dx: number, dy: number, dz: number): TriangleSoup {
  return transformSoup(soup, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, dx, dy, dz, 1]);
}
