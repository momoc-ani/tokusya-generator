import { useCallback, useEffect, useState } from 'react';
import { VEHICLES, type VehicleSpec } from '@tokusya/shared';

async function fetchVehicles(): Promise<VehicleSpec[]> {
  try {
    const res = await fetch('/api/vehicles');
    if (!res.ok) throw new Error(String(res.status));
    const list = (await res.json()) as VehicleSpec[];
    return list.length ? list : VEHICLES;
  } catch {
    return VEHICLES;
  }
}

/** 车系列表 = 静态内置 + 已采用的标定草稿 */
export function useVehicles() {
  const [vehicles, setVehicles] = useState<VehicleSpec[]>(VEHICLES);
  const [ready, setReady] = useState(false);

  const refresh = useCallback(async () => {
    const list = await fetchVehicles();
    setVehicles(list);
    setReady(true);
    return list;
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { vehicles, ready, refresh };
}

export function findVehicle(vehicles: VehicleSpec[], id: string): VehicleSpec {
  return vehicles.find((v) => v.id === id) ?? vehicles[0] ?? VEHICLES[0];
}
