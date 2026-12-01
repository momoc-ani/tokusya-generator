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

/** 让保险杠两角向内收圆，最突出的中心点仍遵循全长。 */
function longitudinalPosition(s, x, y, half, floor, top, chassis) {
  const front = s < .5;
  const distance = front ? s : 1-s;
  const weight = Math.max(0, 1-distance/.13) ** 2;
  const fraction = (y-floor)/(top-floor);
  const retreat = (Math.abs(x)/half) ** 2 * chassis.width*.075
    + (fraction-.5) ** 2 * chassis.height*.18;
  return (.5-s)*chassis.length + (front ? -1 : 1)*weight*retreat;
}

/** 生成一帧从车底中心沿右侧、车顶、左侧闭合的车身截面。 */
function section(s, chassis, profile) {
  const {length, width, height, clearance} = chassis;
  const z = (.5 - s) * length;
  const top = sample(profile.roofline, s) * height;
  const half = sample(profile.widths, s) * width / 2;
  const shoulder = Math.min(top - .015 * height, (.605 + .065 * s) * height);
  const endLift = Math.max(0,1-Math.min(s,1-s)/.16)**2 * height*.07;
  const base = Math.min(clearance+endLift, top * .45);
  const arch = Math.min(archFloor(z, chassis), shoulder - .035 * height);
  const lower = Math.max(base, arch);
  const belt = THREE.MathUtils.lerp(lower, shoulder, .78);
  const cabin = Math.min(1, Math.max(0, (top - shoulder) / (.25 * height)));
  const upperWidth = (.91 - .15 * cabin) * half;
  const flank = [
    [.62*half, base], [.78*half, base], [.84*half, lower], [.955*half, lower],
    [.965*half, lower + (shoulder-lower)*.18], [half, belt], [.994*half, shoulder],
    [.977*half, shoulder+(top-shoulder)*.15], [upperWidth, top-.018*height],
    [.70*upperWidth, top-.004*height],
  ];
  return [[0,base], ...flank, [0,top], ...flank.toReversed().map(([x,y])=>[-x,y])]
    .map(([x,y]) => [x,y,longitudinalPosition(s,x,y,half,base,top,chassis)]);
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
  return 'CarPaint';
}

/** 在指定高度与真实截面相交，返回该高度外侧蒙皮的横向位置。 */
function shellX(ring,y) {
  let furthest=0;
  for (let i=0;i<ring.length/2;i++) {
    const [x0,y0]=ring[i], [x1,y1]=ring[i+1];
    if (y < Math.min(y0,y1) || y>Math.max(y0,y1) || y0===y1) continue;
    furthest=Math.max(furthest,THREE.MathUtils.lerp(x0,x1,(y-y0)/(y1-y0)));
  }
  return furthest;
}

/** 细分前后围表面，依其局部坐标划分灯带、格栅和保险杠饰条。 */
function fascia(s,ring,points,panels,chassis,profile) {
  const low=ring[0][1], high=ring[ring.length/2][1];
  const half=sample(profile.widths,s)*chassis.width/2;
  const rows = [...new Set([0,.08,.16,.25,.38,.44,.50,.57,.64,.69,.74,.80,.85,.90,1,
    ...ring.map(([,y])=>Number(((y-low)/(high-low)).toFixed(5)))])].sort((a,b)=>a-b);
  const cols=40;
  const start=points.length;
  for (const v of rows) {
    const y=THREE.MathUtils.lerp(low,high,v);
    const span=shellX(ring,y);
    for (let i=0;i<=cols;i++) {
      const x=span*(2*i/cols-1);
      points.push([x,y,longitudinalPosition(s,x,y,half,low,high,chassis)]);
    }
  }
  for (let row=0;row<rows.length-1;row++) {
    const v=(rows[row]+rows[row+1])/2;
    for (let i=0;i<cols;i++) {
      const u=Math.abs((2*i+1)/cols-1);
      let mat='CarPaint';
      if (s===0) {
        const lightHeight=.68+.15*u;
        if ((u>.47 && Math.abs(v-lightHeight)<.062) || (u<=.47 && Math.abs(v-.73)<.025)) mat='Headlamp';
        if (v>.10 && v<.39-.18*u && u<.81-v*.20) mat='Intake';
        if (v>.23 && v<.54 && u>.76 && u<.98) mat='Trim';
      } else {
        if (Math.abs(v-(.71+.08*u)) < (u>.64 ? .085 : .026)) mat='TailLamp';
        if (v<.18 || (u<.30 && v>.31 && v<.47)) mat='Trim';
      }
      const a=start+row*(cols+1)+i, b=a+1, c=a+cols+1, d=c+1;
      panels[mat].push(...(s===0 ? [a,b,c,b,d,c] : [a,c,b,b,c,d]));
    }
  }
}

/** 生成两侧腰线上的把手与车门接缝示意，沿放样蒙皮取点。 */
export function flankDetails(chassis,profile,doors) {
  const parts=[];
  for (const sign of [-1,1]) {
    const joints = doors === 2 ? [.29,profile.pillar,.805] : [.29,.71];
    for (const [i,joint] of joints.entries()) {
      const at=(f)=>{
        const s=joint + (i===joints.length-1 ? -.043*(1-f)**1.5 : .007*(1-f));
        const ring=section(s,chassis,profile);
        const shoulder=ring[7][1], floor=ring[4][1]+.014;
        const y=THREE.MathUtils.lerp(floor,shoulder,f);
        const x=Math.min(chassis.width/2-.002,shellX(ring,y)+.0006);
        return new THREE.Vector3(sign*x,y,(.5-s)*chassis.length);
      };
      const path=Array.from({length:12},(_,k)=>at(k/11));
      parts.push(['Pillar',new THREE.TubeGeometry(new THREE.CatmullRomCurve3(path),18,.002,5,false)]);
      if (i===0) continue;
      const s=joint-.047, ring=section(s,chassis,profile);
      const y=ring[7][1]-.026;
      const x=Math.min(chassis.width/2-.006,shellX(ring,y)+.0015);
      const handle=new THREE.SphereGeometry(1,18,8)
        .scale(.006,.014,.064).translate(sign*x,y,(.5-s)*chassis.length);
      parts.push(['Trim',handle]);
    }
  }
  return parts;
}

/** 将共用的截面顶点按材质重新编号，生成独立可拾取的表面网格。 */
function compactGeometry(points, normals, triangles) {
  const remap = new Map();
  const vertices = [], directions = [], indices = [];
  const a = new THREE.Vector3(), ab = new THREE.Vector3(), ac = new THREE.Vector3();
  for (let i=0; i<triangles.length; i+=3) {
    const face=triangles.slice(i,i+3);
    a.fromArray(points[face[0]]);
    ab.fromArray(points[face[1]]).sub(a);
    ac.fromArray(points[face[2]]).sub(a);
    // 保险杠顶点汇合处略过零面积面，避免导出没有单位法线的孤点。
    if (ab.cross(ac).lengthSq()<1e-20) continue;
    for (const index of face) {
      if (!remap.has(index)) {
        remap.set(index, vertices.length / 3);
        vertices.push(...points[index]);
        directions.push(normals.getX(index), normals.getY(index), normals.getZ(index));
      }
      indices.push(remap.get(index));
    }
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
  const slices = [...new Set([...stations].map(s=>Number(s.toFixed(6))))].sort((a,b) => a-b);
  const rings = slices.map(s => section(s, chassis, profile));
  const points = rings.flat();
  const count = rings[0].length;
  const panels = Object.fromEntries(['CarPaint','Glass','Pillar','Trim','Intake','Headlamp','TailLamp'].map(key => [key,[]]));
  for (let row=0; row<rings.length-1; row++) {
    const s = (slices[row] + slices[row+1])/2;
    for (let j=0; j<count; j++) {
      const a=row*count+j, b=row*count+(j+1)%count;
      const edge = Math.min(j, count-1-j);
      panels[exteriorMaterial(edge, s, profile)].push(a, a+count, b, b, a+count, b+count);
    }
  }
  fascia(0,rings[0],points,panels,chassis,profile);
  fascia(1,rings.at(-1),points,panels,chassis,profile);
  const combined = new THREE.BufferGeometry();
  combined.setAttribute('position', new THREE.Float32BufferAttribute(points.flat(), 3));
  combined.setIndex(Object.values(panels).flat());
  combined.computeVertexNormals();
  // 用单位切线平分相邻截面的夹角，避免轮拱附近非均匀采样在车漆上留下反光条纹。
  const normals=combined.getAttribute('normal');
  const vector=(row,j)=>new THREE.Vector3(...rings[row][(j+count)%count]);
  for (let row=0;row<rings.length;row++) {
    for (let j=0;j<count;j++) {
      const here=vector(row,j);
      const along=here.clone().sub(vector(Math.max(0,row-1),j)).normalize()
        .add(vector(Math.min(row+1,rings.length-1),j).sub(here).normalize());
      const around=here.clone().sub(vector(row,j-1)).normalize().add(vector(row,j+1).sub(here).normalize());
      const n=along.cross(around).normalize();
      if (n.lengthSq()>.5) normals.setXYZ(row*count+j,n.x,n.y,n.z);
    }
  }
  return Object.entries(panels).filter(([,indices])=>indices.length)
    .map(([material,indices])=>[material,compactGeometry(points,normals,indices)]);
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
