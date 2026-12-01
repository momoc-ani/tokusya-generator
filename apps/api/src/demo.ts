import { defaultAnchorsForSurface, listVehiclePanels, panelPlacement, type Decal } from '@tokusya/shared';
import {
  addVersion,
  createConversationRecord,
  createNewDesign,
  getDesign,
  listConversationRecords,
  listDesigns,
  persistDesign,
} from './store';
import { resolveVehicle } from './vehicles';

const DEMO_NAME = 'G6 · 左前门示例';

/**
 * 第 2 步演示工程：一辆实车的一块板件。
 * 含客户参考图、板件实测尺寸、落在左前门的贴花，以及三段可回放的版本记录。
 */
/**
 * 换车适配用的两个夹具：
 * - 作者签名：物理宽 120mm，必须在新车上保持 120mm（fixed-mm）；
 * - 后门编号：绑在左后门上，双门车没有这个件，用来演示「缺对应关系」。
 */
function signatureDecal(vehicleLeftMm: number, vehicleLeftHmm: number): Decal {
  return {
    id: 'dec_sign_hero',
    name: '作者签名（保宽 120mm）',
    url: '/files/builtin/sakura.svg',
    surface: 'left',
    panelId: 'front-door-l',
    sizing: 'fixed-mm',
    widthMm: 120,
    heightMm: 34,
    u: 0.35,
    v: 0.79,
    width: 120 / vehicleLeftMm,
    height: 34 / vehicleLeftHmm,
    rotation: 0,
    opacity: 1,
    blend: 'normal',
    flipX: false,
    visible: true,
    mediaId: 'med_builtin_sakura',
  };
}

function rearNumberDecal(): Decal {
  const rear = listVehiclePanels(resolveVehicle('g6-official')).find((item) => item.id === 'rear-door-l');
  const placement = rear ? panelPlacement(rear) : { surface: 'left' as const, u: 0.59, v: 0.5 };
  return {
    id: 'dec_rear_no',
    name: '后门编号 07',
    url: '/files/builtin/neon-stars.svg',
    surface: placement.surface,
    panelId: 'rear-door-l',
    sizing: 'proportional',
    u: placement.u,
    v: placement.v,
    width: 0.18,
    height: 0.34,
    rotation: 0,
    opacity: 1,
    blend: 'normal',
    flipX: false,
    visible: true,
    mediaId: 'med_builtin_neon-stars',
  };
}

function ensureRetargetFixtures(designId: string) {
  const design = getDesign(designId);
  if (!design || design.decals.some((d) => d.id === 'dec_sign_hero')) return false;
  const vehicle = resolveVehicle(design.vehicleId);
  const decals = [
    ...design.decals,
    signatureDecal(vehicle.surfaces.left.extent[0] * 1000, vehicle.surfaces.left.extent[1] * 1000),
    rearNumberDecal(),
  ];
  const next = { ...design, decals, updatedAt: new Date().toISOString() };
  persistDesign(next);
  addVersion(designId, '第 4 版：加作者签名（保宽 120mm）与后门编号（绑左后门）', 'manual', next);
  return true;
}

function ensureDemoConversation(designId: string, vehicleId: string) {
  const has = listConversationRecords().some((record) => record.designId === designId);
  if (!has) createConversationRecord(designId, vehicleId);
}

export function ensurePanelDemo() {
  const existing = listDesigns().find((design) => design.name === DEMO_NAME);
  if (existing) {
    ensureDemoConversation(existing.id, existing.vehicleId);
    const upgraded = ensureRetargetFixtures(existing.id);
    return { designId: existing.id, created: false, upgraded };
  }

  const vehicle = resolveVehicle('g6-official');
  const panel = listVehiclePanels(vehicle).find((item) => item.id === 'front-door-l');
  if (!panel) throw new Error('车型缺少左前门板件资料');

  const placement = panelPlacement(panel);
  const referenceUrl = '/files/builtin/floral-livery.svg';

  const base = createNewDesign({
    name: DEMO_NAME,
    vehicleId: vehicle.id,
    referenceImageUrl: referenceUrl,
    anchors: defaultAnchorsForSurface('left'),
    camera: { yaw: -90, pitch: 4, distance: 8.6 },
  });

  const decal = (u: number, v: number, width: number, height: number, rotation: number): Decal => ({
    id: 'dec_door_hero',
    name: '角色主视觉（左前门）',
    url: referenceUrl,
    surface: placement.surface,
    u,
    v,
    width,
    height,
    rotation,
    opacity: 1,
    blend: 'normal',
    flipX: false,
    visible: true,
    mediaId: 'med_builtin_floral-livery',
  });

  // 建稿：人物落在板件中心，略小于门宽，留出门缝余量
  const draft: typeof base = {
    ...base,
    decals: [decal(placement.u, placement.v, 0.26, 0.62, 0)],
  };
  persistDesign(draft);
  const v1 = addVersion(draft.id, '建稿：角色图落在左前门中心', 'manual', draft);

  // 第二版：向车尾挪 20mm（面内 u 位移 = 20mm / 面宽）
  const shiftU = 20 / (vehicle.surfaces[placement.surface].extent[0] * 1000);
  const moved: typeof base = {
    ...draft,
    decals: [{ ...draft.decals[0], u: placement.u + shiftU }],
  };
  persistDesign(moved);
  const v2 = addVersion(moved.id, 'AI 微调：人物向车尾 20mm，避开门把手', 'ai', moved);

  // 第三版：标题保持原尺寸，只把人物再抬高 8mm
  const liftV = 8 / (vehicle.surfaces[placement.surface].extent[1] * 1000);
  const final: typeof base = {
    ...moved,
    decals: [
      { ...moved.decals[0], v: placement.v + liftV, name: '角色主视觉（左前门·定稿）' },
      signatureDecal(vehicle.surfaces.left.extent[0] * 1000, vehicle.surfaces.left.extent[1] * 1000),
      rearNumberDecal(),
    ],
  };
  persistDesign(final);
  const v3 = addVersion(final.id, '手工微调：人物抬高 8mm，标题尺寸锁定', 'manual', final);
  ensureDemoConversation(final.id, vehicle.id);

  return {
    designId: final.id,
    created: true,
    panel: { id: panel.id, name: panel.name, sizeMm: panel.sizeMm },
    versions: [v1.id, v2.id, v3.id],
  };
}

export function demoPanelSummary(designId: string) {
  const design = getDesign(designId);
  if (!design) return null;
  const vehicle = resolveVehicle(design.vehicleId);
  const panel = listVehiclePanels(vehicle).find((item) => item.id === 'front-door-l');
  return {
    design: { id: design.id, name: design.name, referenceImageUrl: design.referenceImageUrl },
    vehicle: { id: vehicle.id, name: vehicle.name },
    panel: panel ?? null,
    decalCount: design.decals.length,
  };
}