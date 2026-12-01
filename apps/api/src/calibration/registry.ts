import fs from 'node:fs';
import path from 'node:path';
import type { SurfaceId, VehicleSpec } from '@tokusya/shared';
import { VEHICLE_DRAFT_DIR, listVehicleDrafts } from './drafts';

const REGISTRY_FILE = path.join(VEHICLE_DRAFT_DIR, 'registry.json');
const SUPPORTED = ['glb', 'gltf', 'fbx', 'obj', 'stl', 'usdz'];

/** 已采用的草稿：直接进设计器车系列表 */
export function listRegistry(): VehicleSpec[] {
  if (!fs.existsSync(REGISTRY_FILE)) return [];
  try {
    return JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf8')) as VehicleSpec[];
  } catch {
    return [];
  }
}

function writeRegistry(list: VehicleSpec[]) {
  fs.mkdirSync(VEHICLE_DRAFT_DIR, { recursive: true });
  fs.writeFileSync(REGISTRY_FILE, JSON.stringify(list, null, 2), 'utf8');
}

/** 草稿里的模型路径（../web/public/vehicles/x.glb）→ 前端 URL（/vehicles/x.glb） */
function toPublicUrl(file: string): string {
  const normalized = file.replace(/\\/g, '/');
  const marker = '/web/public';
  const index = normalized.indexOf(marker);
  return index >= 0 ? normalized.slice(index + marker.length) : normalized;
}

export function draftToVehicleSpec(
  draft: { id: string; spec: any; meta: any },
  overrides: { id?: string; name?: string } = {},
): VehicleSpec {
  const modelUrl = toPublicUrl(draft.meta?.file ?? '');
  const ext = (modelUrl.split('?')[0].split('.').pop() ?? 'glb').toLowerCase();
  const dimensions = draft.spec?.dimensions ?? { length: 4700, width: 1900, height: 1600, wheelbase: 0 };

  return {
    id: overrides.id ?? draft.id,
    name: overrides.name ?? `草稿车系 · ${path.basename(modelUrl)}`,
    subtitle: `几何标定草稿 · ${dimensions.length}mm`,
    license: '待确认（草稿）',
    kind: 'model',
    modelUrl,
    format: (SUPPORTED.includes(ext) ? ext : 'glb') as NonNullable<VehicleSpec['format']>,
    targetLength: draft.spec?.targetLength ?? 4.7,
    ...(draft.spec?.mount ? { mount: draft.spec.mount } : {}),
    rotationY: draft.spec?.rotationY ?? 0,
    bodyMeshes: draft.spec?.bodyMeshes ?? [],
    paintMaterials: draft.spec?.paintMaterials ?? [],
    dimensions,
    surfaces: draft.spec?.surfaces as Record<SurfaceId, VehicleSpec['surfaces'][SurfaceId]>,
    ...(draft.spec?.wheels ? { wheels: draft.spec.wheels } : {}),
    views: draft.spec?.views ?? { front: [0, 0.14, 1], side: [1, 0.1, 0], top: [0, 1, 0.0001], rear: [0, 0.14, -1] },
  };
}

/** 采用草稿：写入注册表（同 id 覆盖） */
export function adoptDraft(draftId: string, name?: string): VehicleSpec | { error: string } {
  const draft = listVehicleDrafts().find((d) => d.id === draftId);
  if (!draft) return { error: '草稿不存在' };
  const spec = draftToVehicleSpec(draft, { name });
  if (!spec.modelUrl) return { error: '草稿缺少模型路径，无法采用' };

  const registry = listRegistry().filter((v) => v.id !== spec.id);
  registry.push(spec);
  writeRegistry(registry);
  return spec;
}

export function removeFromRegistry(id: string): boolean {
  const registry = listRegistry();
  const next = registry.filter((v) => v.id !== id);
  if (next.length === registry.length) return false;
  writeRegistry(next);
  return true;
}