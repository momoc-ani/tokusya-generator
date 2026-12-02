import {
  bPillarZones,
  listVehiclePanels,
  type AgentRuntimeFacts,
  type DesignDoc,
  type SurfaceId,
} from '@tokusya/shared';
import { listMedia, listProviders } from '../store';
import { listAllVehicles, resolveVehicle } from '../vehicles';

/**
 * 运行时事实：把「当前这台车 / 这份稿 / 这些素材」抽出来喂给系统提示词。
 * 对话引擎与 /api/agent/profile 共用同一份，保证外部 Agent 看到的和对话里一致。
 */
export function buildAgentFacts(design: DesignDoc): AgentRuntimeFacts {
  const vehicle = resolveVehicle(design.vehicleId);
  const panels = listVehiclePanels(vehicle);
  const bPillars: AgentRuntimeFacts['bPillars'] = {};
  for (const surface of ['hood', 'roof', 'left', 'right', 'front', 'rear'] as SurfaceId[]) {
    const zones = bPillarZones(panels, surface);
    if (zones.length) bPillars[surface] = zones;
  }
  return {
    vehicle: {
      id: vehicle.id,
      name: vehicle.name,
      dimensions: vehicle.dimensions,
      license: vehicle.license,
      demoOnly: vehicle.demoOnly,
    },
    vehicles: listAllVehicles().map((v) => ({ id: v.id, name: v.name, demoOnly: v.demoOnly })),
    panels,
    bPillars,
    media: listMedia().map((m) => ({
      id: m.id,
      name: m.name,
      tags: m.tags,
      source: m.source,
      width: m.width,
      height: m.height,
    })),
    providers: listProviders().map((p) => ({
      id: p.id,
      name: p.name,
      kind: p.runtime,
      models: p.models.map((m) => m.id),
      ready: p.enabled,
    })),
    design: {
      liveryStyle: design.liveryStyle ?? 'sparse',
      paint: { color: design.paint.color },
      decals: design.decals.map((d) => ({
        id: d.id,
        name: d.name,
        surface: d.surface,
        u: d.u,
        v: d.v,
        width: d.width,
        height: d.height,
        rotation: d.rotation,
      })),
      camera: design.camera,
    },
  };
}
