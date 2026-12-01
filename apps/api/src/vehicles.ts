import { VEHICLES, type VehicleSpec } from '@tokusya/shared';
import { listRegistry } from './calibration/registry';

/**
 * 服务端统一车型查询：内置车系 + 已采用的标定草稿。
 * 工作台、AI 和出图必须走这一个入口，否则「采用的新车」在打印时会退回内置车型。
 */
export function listAllVehicles(): VehicleSpec[] {
  const registry = listRegistry();
  const byId = new Map<string, VehicleSpec>();
  for (const vehicle of VEHICLES) byId.set(vehicle.id, vehicle);
  for (const vehicle of registry) byId.set(vehicle.id, vehicle);
  return [...byId.values()];
}

export function resolveVehicle(id: string): VehicleSpec {
  return listAllVehicles().find((vehicle) => vehicle.id === id) ?? VEHICLES[0];
}