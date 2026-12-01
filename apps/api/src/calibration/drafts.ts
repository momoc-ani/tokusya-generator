import fs from 'node:fs';
import path from 'node:path';
import { API_ROOT, DATA_DIR, MEDIA_DIR, newId } from '../store';

/** 允许标定的模型路径：web/public 与 data/uploads 之下 */
export function resolveModelPath(requested: string): { file?: string; error?: string } {
  const allowedRoots = [path.resolve(API_ROOT, '../web/public'), path.join(MEDIA_DIR, 'uploads')];
  const candidates = allowedRoots.map((root) => path.resolve(root, requested));
  const file = candidates.find(
    (candidate) => allowedRoots.some((root) => candidate.startsWith(root)) && fs.existsSync(candidate),
  );
  if (!file) {
    return { error: `找不到模型文件：${requested}（只允许 web/public 与 data/uploads 下的路径）` };
  }
  return { file };
}

export const VEHICLE_DRAFT_DIR = path.join(DATA_DIR, 'vehicles');

/** 把标定结果写成车系草稿，前端/后续流程可直接读取 */
export function saveVehicleDraft(spec: unknown, meta: Record<string, unknown>): { id: string; file: string } {
  fs.mkdirSync(VEHICLE_DRAFT_DIR, { recursive: true });
  const id = newId('veh_');
  const file = path.join(VEHICLE_DRAFT_DIR, `${id}.json`);
  fs.writeFileSync(file, JSON.stringify({ id, createdAt: new Date().toISOString(), spec, meta }, null, 2), 'utf8');
  return { id, file };
}

/** 微调后回写草稿 spec */
export function updateDraftSpec(id: string, spec: unknown): boolean {
  const file = path.join(VEHICLE_DRAFT_DIR, `${id}.json`);
  if (!fs.existsSync(file)) return false;
  const current = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  fs.writeFileSync(file, JSON.stringify({ ...current, spec, updatedAt: new Date().toISOString() }, null, 2), 'utf8');
  return true;
}

export function listVehicleDrafts(): Array<{ id: string; file: string; createdAt: string; spec: any; meta: any }> {
  if (!fs.existsSync(VEHICLE_DRAFT_DIR)) return [];
  return fs
    .readdirSync(VEHICLE_DRAFT_DIR)
    // registry.json 是已采用车系，不是草稿
    .filter((f) => /^veh_[a-z0-9]+\.json$/i.test(f))
    .map((f) => {
      const full = path.join(VEHICLE_DRAFT_DIR, f);
      try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8')) as {
          id?: string;
          createdAt?: string;
          spec?: unknown;
          meta?: unknown;
        };
        if (!parsed?.id || !parsed.spec) return null;
        return parsed as { id: string; file: string; createdAt: string; spec: any; meta: any };
      } catch {
        return null;
      }
    })
    .filter((v): v is NonNullable<typeof v> => !!v)
    .map((v) => ({ ...v, file: path.join(VEHICLE_DRAFT_DIR, `${v.id}.json`) }))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}