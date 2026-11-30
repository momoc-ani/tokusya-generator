import * as THREE from 'three';
import type { VehicleSpec } from '@tokusya/shared';

/**
 * 参数化 G6 车身：按公开尺寸（4753 / 1920 / 1650，轴距 2890）放样生成。
 * 仅为无授权模型时的示意车体，几何原创，不含任何厂商商标。
 */

interface Station {
  z: number;
  halfWidth: number;
  yTop: number;
  yBottom: number;
  power: number;
}

function loft(stations: Station[], segments = 64): THREE.BufferGeometry {
  const positions: number[] = [];
  const indices: number[] = [];
  const rows = stations.length;

  for (let r = 0; r < rows; r++) {
    const s = stations[r];
    const yc = (s.yTop + s.yBottom) / 2;
    const hh = (s.yTop - s.yBottom) / 2;
    for (let i = 0; i < segments; i++) {
      const t = (i / segments) * Math.PI * 2;
      const ct = Math.cos(t);
      const st = Math.sin(t);
      const x = s.halfWidth * Math.sign(ct) * Math.pow(Math.abs(ct), 2 / s.power);
      const y = yc + hh * Math.sign(st) * Math.pow(Math.abs(st), 2 / s.power);
      positions.push(x, y, s.z);
    }
  }

  for (let r = 0; r < rows - 1; r++) {
    for (let i = 0; i < segments; i++) {
      const a = r * segments + i;
      const b = r * segments + ((i + 1) % segments);
      const c = (r + 1) * segments + i;
      const d = (r + 1) * segments + ((i + 1) % segments);
      indices.push(a, c, b, b, c, d);
    }
  }

  // 前后封口
  const firstCenter = positions.length / 3;
  positions.push(0, (stations[0].yTop + stations[0].yBottom) / 2, stations[0].z);
  const lastCenter = positions.length / 3;
  positions.push(0, (stations[rows - 1].yTop + stations[rows - 1].yBottom) / 2, stations[rows - 1].z);
  for (let i = 0; i < segments; i++) {
    indices.push(firstCenter, i, (i + 1) % segments);
    const base = (rows - 1) * segments;
    indices.push(lastCenter, base + i, base + ((i + 1) % segments));
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export function buildProceduralCar(spec: VehicleSpec): THREE.Group {
  const group = new THREE.Group();
  group.name = `procedural-${spec.id}`;

  const paint = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#e6e8ef'),
    metalness: 0.55,
    roughness: 0.26,
    clearcoat: 1,
    clearcoatRoughness: 0.05,
    side: THREE.DoubleSide,
  });
  const glass = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#0b1016'),
    metalness: 0.9,
    roughness: 0.08,
    transparent: true,
    opacity: 0.72,
    side: THREE.DoubleSide,
  });
  const trim = new THREE.MeshStandardMaterial({ color: 0x14171c, roughness: 0.55, metalness: 0.3 });
  const tire = new THREE.MeshStandardMaterial({ color: 0x0d0f12, roughness: 0.92 });
  const rim = new THREE.MeshStandardMaterial({ color: 0x9aa3af, roughness: 0.28, metalness: 0.95 });
  const lightFront = new THREE.MeshStandardMaterial({ color: 0xeaf7ff, emissive: 0xbfe8ff, emissiveIntensity: 1.6 });
  const lightRear = new THREE.MeshStandardMaterial({ color: 0xff4d6d, emissive: 0xff2d55, emissiveIntensity: 1.5 });

  const body = new THREE.Mesh(
    loft([
      { z: 2.3765, halfWidth: 0.62, yTop: 0.78, yBottom: 0.40, power: 2.6 },
      { z: 2.2, halfWidth: 0.86, yTop: 0.83, yBottom: 0.34, power: 2.9 },
      { z: 1.95, halfWidth: 0.93, yTop: 0.88, yBottom: 0.30, power: 3.2 },
      { z: 1.6, halfWidth: 0.95, yTop: 0.92, yBottom: 0.28, power: 3.4 },
      { z: 1.1, halfWidth: 0.96, yTop: 0.98, yBottom: 0.26, power: 3.6 },
      { z: 0.55, halfWidth: 0.96, yTop: 1.02, yBottom: 0.24, power: 3.6 },
      { z: 0.0, halfWidth: 0.96, yTop: 1.03, yBottom: 0.24, power: 3.6 },
      { z: -0.7, halfWidth: 0.96, yTop: 1.04, yBottom: 0.26, power: 3.6 },
      { z: -1.3, halfWidth: 0.96, yTop: 1.06, yBottom: 0.28, power: 3.5 },
      { z: -1.9, halfWidth: 0.94, yTop: 1.06, yBottom: 0.30, power: 3.3 },
      { z: -2.25, halfWidth: 0.88, yTop: 1.02, yBottom: 0.34, power: 3.0 },
      { z: -2.3765, halfWidth: 0.70, yTop: 0.96, yBottom: 0.44, power: 2.7 },
    ]),
    paint,
  );
  body.name = 'g6-body';
  group.add(body);

  const cabin = new THREE.Mesh(
    loft([
      { z: 0.95, halfWidth: 0.60, yTop: 1.12, yBottom: 1.0, power: 2.2 },
      { z: 0.75, halfWidth: 0.66, yTop: 1.32, yBottom: 1.0, power: 2.2 },
      { z: 0.45, halfWidth: 0.70, yTop: 1.52, yBottom: 1.0, power: 2.3 },
      { z: 0.10, halfWidth: 0.72, yTop: 1.62, yBottom: 1.0, power: 2.4 },
      { z: -0.55, halfWidth: 0.72, yTop: 1.63, yBottom: 1.0, power: 2.4 },
      { z: -1.10, halfWidth: 0.70, yTop: 1.57, yBottom: 1.0, power: 2.3 },
      { z: -1.55, halfWidth: 0.63, yTop: 1.44, yBottom: 1.0, power: 2.2 },
      { z: -1.80, halfWidth: 0.55, yTop: 1.28, yBottom: 1.02, power: 2.2 },
    ]),
    glass,
  );
  cabin.name = 'g6-glass';
  group.add(cabin);

  const roofPanel = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.05, 1.85), paint);
  roofPanel.position.set(0, 1.645, -0.62);
  roofPanel.name = 'g6-roof';
  group.add(roofPanel);

  const wheelPositions: Array<[number, number]> = [
    [0.855, 1.445],
    [-0.855, 1.445],
    [0.855, -1.445],
    [-0.855, -1.445],
  ];
  const tireGeo = new THREE.CylinderGeometry(0.365, 0.365, 0.255, 32);
  const rimGeo = new THREE.CylinderGeometry(0.235, 0.235, 0.262, 24);
  for (const [x, z] of wheelPositions) {
    const wheel = new THREE.Group();
    const t = new THREE.Mesh(tireGeo, tire);
    t.rotation.z = Math.PI / 2;
    t.name = 'g6-tire';
    wheel.add(t);
    const r = new THREE.Mesh(rimGeo, rim);
    r.rotation.z = Math.PI / 2;
    r.name = 'g6-rim';
    wheel.add(r);
    wheel.position.set(x, 0.365, z);
    group.add(wheel);
  }

  const rocker = new THREE.Mesh(new THREE.BoxGeometry(1.96, 0.09, 2.3), trim);
  rocker.position.set(0, 0.27, 0);
  rocker.name = 'g6-trim';
  group.add(rocker);

  const frontBar = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.05, 0.06), lightFront);
  frontBar.position.set(0, 0.66, 2.36);
  frontBar.name = 'g6-light';
  group.add(frontBar);

  const rearBar = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.05, 0.05), lightRear);
  rearBar.position.set(0, 0.88, -2.365);
  rearBar.name = 'g6-light';
  group.add(rearBar);

  for (const side of [-1, 1]) {
    const mirror = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.07, 0.17), trim);
    mirror.position.set(side * 1.0, 1.08, 0.82);
    mirror.name = 'g6-trim';
    group.add(mirror);
  }

  return group;
}

// CarStudio 通过全局钩子调用，避免 shared → web 循环依赖
(window as unknown as { __buildProceduralCar?: typeof buildProceduralCar }).__buildProceduralCar = buildProceduralCar;