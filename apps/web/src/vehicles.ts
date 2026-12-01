import { useCallback, useEffect, useState } from 'react';
import { VEHICLES, type VehicleSpec } from '@tokusya/shared';

async function fetchVehicles(): Promise<{ list: VehicleSpec[]; error?: string }> {
  try {
    const res = await fetch('/api/vehicles');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const list = (await res.json()) as VehicleSpec[];
    if (!Array.isArray(list) || !list.length) throw new Error('接口返回空车系列表');
    return { list };
  } catch (err) {
    // 保留内置车系兜底，但必须把失败暴露出去，避免三个入口静默不一致
    return { list: VEHICLES, error: (err as Error).message };
  }
}

/** 车系列表 = 静态内置 + 已采用的标定草稿 */
export function useVehicles() {
  const [vehicles, setVehicles] = useState<VehicleSpec[]>(VEHICLES);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const { list, error: loadError } = await fetchVehicles();
    setVehicles(list);
    setError(loadError ?? null);
    setReady(true);
    return list;
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { vehicles, ready, error, refresh };
}

export function findVehicle(vehicles: VehicleSpec[], id: string): VehicleSpec {
  return vehicles.find((v) => v.id === id) ?? vehicles[0] ?? VEHICLES[0];
}
