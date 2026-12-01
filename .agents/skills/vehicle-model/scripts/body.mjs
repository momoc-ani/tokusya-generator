import * as THREE from 'three';

// 各类车身的默认正侧轮廓，横轴从前保险杠到后保险杠，纵轴从地面到车顶。
export const silhouettes = {
  suv: [[0,.41],[.04,.57],[.22,.66],[.42,.96],[.52,1],[.8,.97],[.91,.86],[.98,.62],[1,.41]],
  sedan: [[0,.32],[.06,.51],[.28,.62],[.47,.98],[.57,1],[.69,.96],[.82,.69],[.94,.61],[1,.39]],
  hatchback: [[0,.35],[.045,.53],[.22,.64],[.43,.99],[.53,1],[.80,.97],[.93,.83],[.985,.61],[1,.36]],
  wagon: [[0,.33],[.04,.53],[.25,.62],[.43,.96],[.53,1],[.84,.98],[.94,.84],[1,.40]],
  fastback: [[0,.30],[.07,.50],[.28,.62],[.45,.97],[.55,1],[.69,.94],[.86,.70],[.97,.57],[1,.37]],
  mpv: [[0,.39],[.04,.57],[.14,.67],[.31,.99],[.45,1],[.85,.99],[.95,.89],[1,.45]],
  pickup: [[0,.41],[.04,.65],[.23,.68],[.37,.98],[.46,1],[.60,.99],[.64,.63],[.97,.61],[1,.42]],
};

/** 沿一条有序的归一化曲线按车长位置做线性插值。 */
function sample(points, x) {
  const end = points.findIndex(([position]) => position >= x);
  if (end < 0) return points.at(-1)[1];
  if (end === 0) return points[0][1];
  const [x0, y0] = points[end - 1];
  const [x1, y1] = points[end];
  return THREE.MathUtils.lerp(y0, y1, (x - x0) / (x1 - x0));
}

/** 用已知轴心、轮胎半径生成左右轮拱上沿，其余位置连接门槛。 */
function archFloor(z, chassis) {
  const radius = chassis.radius * 1.10;
  const gap = Math.min(...chassis.axles.map(axle => Math.abs(z - axle)));
  if (gap >= radius) return chassis.clearance;
  return Math.max(chassis.clearance, chassis.radius + Math.sqrt(radius ** 2 - gap ** 2));
}

/** 生成一帧从车底中心沿右侧、车顶、左侧闭合的车身截面。 */
function section(s, chassis, profile) {
  const {length, width, height, clearance} = chassis;
  const z = (.5 - s) * length;
  const top = sample(profile.roofline, s) * height;
  const half = sample(profile.widths, s) * width / 2;
  const shoulder = Math.min(top - .015 * height, (.605 + .065 * s) * height);
  const base = Math.min(clearance, top * .45);
  const arch = Math.min(archFloor(z, chassis), shoulder - .035 * height);
  const lower = Math.max(base, arch);
  const belt = THREE.MathUtils.lerp(lower, shoulder, .78);
  const cabin = Math.min(1, Math.max(0, (top - shoulder) / (.25 * height)));
  const upperWidth = (.91 - .15 * cabin) * half;
  const flank = [
    [.62*half, base], [.78*half, base], [.84*half, lower], [.955*half, lower],
    [.985*half, lower + (shoulder-lower)*.18], [half, belt], [.994*half, shoulder],
    [.977*half, shoulder+(top-shoulder)*.15], [upperWidth, top-.018*height],
    [.70*upperWidth, top-.004*height],
  ];
  return [[0,base], ...flank, [0,top], ...flank.toReversed().map(([x,y])=>[-x,y])]
    .map(([x,y]) => [x,y,z]);
}

/** 按玻璃范围、车柱和车身截面的区段选择车漆、玻璃和饰条。 */
function exteriorMaterial(edge, s, profile) {
  const [front, roofStart, roofEnd, rear] = profile.windows;
  const isWindshield = (s > front && s < roofStart) || (s > roofEnd && s < rear);
  const sideWindow = s > front && s < rear;
  if (edge <= 3) return 'Trim';
  if (edge === 8 && sideWindow) {
    if (s < front+.012 || s > rear-.02 || Math.abs(s-profile.pillar) < .012) return 'Pillar';
    return 'Glass';
  }
  if (edge >= 9 && isWindshield) return 'Glass';
  if ((edge === 6 || edge === 7) && s > .023 && s < .075) return 'Headlamp';
  if ((edge === 6 || edge === 7) && s > .928 && s < .976) return 'TailLamp';
  return 'CarPaint';
}

/** 将共用的截面顶点按材质重新编号，生成独立可拾取的表面网格。 */
function compactGeometry(points, normals, triangles) {
  const remap = new Map();
  const vertices = [], directions = [], indices = [];
  for (const index of triangles) {
    if (!remap.has(index)) {
      remap.set(index, vertices.length / 3);
      vertices.push(...points[index]);
      directions.push(normals.getX(index), normals.getY(index), normals.getZ(index));
    }
    indices.push(remap.get(index));
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(directions, 3));
  geometry.setIndex(indices);
  return geometry;
}

/** 依照侧视轮廓放样车身，在车窗端点和轮拱边缘加密截面，再分离可上漆网格。 */
export function bodyGeometry(chassis, profile) {
  const stations = new Set(Array.from({length:101}, (_, i) => i / 100));
  for (const [s] of [...profile.roofline, ...profile.widths]) stations.add(s);
  for (const s of profile.windows) stations.add(s);
  for (const axle of chassis.axles) {
    for (let i = 0; i <= 32; i++) {
      const z = axle + chassis.radius * 1.10 * Math.cos(i * Math.PI / 32);
      const s = .5 - z/chassis.length;
      if (s > 0 && s < 1) stations.add(s);
    }
  }
  const slices = [...stations].sort((a,b) => a-b);
  const rings = slices.map(s => section(s, chassis, profile));
  const points = rings.flat();
  const count = rings[0].length;
  const panels = Object.fromEntries(['CarPaint','Glass','Pillar','Trim','Headlamp','TailLamp'].map(key => [key,[]]));
  for (let row=0; row<rings.length-1; row++) {
    const s = (slices[row] + slices[row+1])/2;
    for (let j=0; j<count; j++) {
      const a=row*count+j, b=row*count+(j+1)%count;
      const edge = Math.min(j, count-1-j);
      panels[exteriorMaterial(edge, s, profile)].push(a, a+count, b, b, a+count, b+count);
    }
  }
  // 保险杠端面另起一圈法线，与机盖边缘形成立体折角。
  for (const row of [0, rings.length-1]) {
    const ring = rings[row];
    const start = points.length;
    points.push(...ring);
    const center = points.length;
    points.push([0, (ring[0][1]+ring[count/2][1])/2, ring[0][2]]);
    for (let j=0; j<count; j++) {
      const a = start+j, b = start+(j+1)%count;
      panels.CarPaint.push(...(row === 0 ? [center,a,b] : [center,b,a]));
    }
  }
  const combined = new THREE.BufferGeometry();
  combined.setAttribute('position', new THREE.Float32BufferAttribute(points.flat(), 3));
  combined.setIndex(Object.values(panels).flat());
  combined.computeVertexNormals();
  return Object.entries(panels).filter(([,indices])=>indices.length)
    .map(([material,indices])=>[material,compactGeometry(points,combined.getAttribute('normal'),indices)]);
}

/** 绕轮轴旋转一圈胎面截线，复用同一轮胎几何到四个车轮。 */
export function tireGeometry(radius, width, rim) {
  const half = width/2;
  const band = [[rim*.96,-half*.91],[radius*.92,-half],[radius*.985,-half*.85],
    [radius,-half*.65],[radius,half*.65],[radius*.985,half*.85],[radius*.92,half],
    [rim*.96,half*.91],[rim*.96,-half*.91]];
  return new THREE.LatheGeometry(band.map(([r,y])=>new THREE.Vector2(r,y)),48).rotateZ(-Math.PI/2);
}

/** 生成盘面、外圈、辐条和轮毂中心，按轮宽贴到朝外的一面。 */
export function rimParts(rim, tireWidth) {
  const parts = [];
  const disk = new THREE.CylinderGeometry(rim, rim, tireWidth*.86, 48).rotateZ(-Math.PI/2);
  parts.push(['Brake', disk]);
  parts.push(['Alloy', new THREE.TorusGeometry(rim*.955,rim*.045,8,48).rotateY(Math.PI/2).translate(tireWidth*.48,0,0)]);
  parts.push(['Alloy', new THREE.CylinderGeometry(rim*.20,rim*.22,tireWidth*.09,24)
    .rotateZ(-Math.PI/2).translate(tireWidth*.49,0,0)]);
  for (let i=0;i<10;i++) {
    const spoke = new THREE.BoxGeometry(tireWidth*.045,rim*.81,rim*.073);
    spoke.rotateX(.10).translate(tireWidth*.48,rim*.55,0).rotateX(i*Math.PI/5);
    parts.push(['Alloy',spoke]);
  }
  return parts;
}
