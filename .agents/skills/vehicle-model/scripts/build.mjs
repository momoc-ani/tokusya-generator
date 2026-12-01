import fs from 'node:fs/promises';
import path from 'node:path';
import { Document, getBounds, NodeIO } from '@gltf-transform/core';
import * as THREE from 'three';
import { bodyGeometry, flankDetails, rimParts, silhouettes, tireGeometry } from './body.mjs';

const defaults = {
  widths: [[0,.72],[.018,.85],[.055,.95],[.14,.99],[.32,1],[.72,1],[.87,.99],[.965,.95],[.99,.86],[1,.75]],
  windows: {
    suv:[.27,.48,.79,.94], sedan:[.28,.47,.68,.81], fastback:[.28,.47,.69,.87],
    hatchback:[.22,.44,.79,.94], wagon:[.25,.43,.81,.95], mpv:[.13,.34,.82,.94], pickup:[.25,.38,.59,.64],
  },
};
const palette = {
  CarPaint:['#487998',.55,.32], Glass:['#202e39',.36,.24], Pillar:['#1d252c',.22,.25],
  Trim:['#242b31',.04,.57], Intake:['#1a2129',.12,.48], Headlamp:['#b1ccda',.54,.21], TailLamp:['#a82431',.32,.24],
  Tire:['#25272b',.02,.84], Brake:['#3b434a',.40,.44], Alloy:['#b6bec7',.74,.28],
};

/** 在写出模型前拒绝缺字段、错误单位和无出处的数据。 */
function requireValue(condition, explanation) {
  if (!condition) throw new Error(explanation);
}

/** 校验从车头至车尾的控制点，避免反向采样或局部翻面。 */
function validateCurve(points, label) {
  requireValue(Array.isArray(points) && points.length >= 2, label+' 缺少控制点');
  for (const [i,point] of points.entries()) {
    requireValue(Array.isArray(point) && point.length === 2, label+' 的每个点须为两个数');
    const [s,value] = point;
    requireValue(Number.isFinite(s) && Number.isFinite(value) && value>0 && value<=1 &&
      s>=0 && s<=1 && (!i || s>points[i-1][0]), label+' 的位置需递增，比例应在有效范围');
  }
  requireValue(points[0][0]===0 && points.at(-1)[0]===1 && Math.max(...points.map(p=>p[1]))===1,
    label+' 应覆盖 0 至 1，最高或最宽处为 1');
}

/** 把逐字段证据转换为米制底盘，并保留外形近似与额外假设。 */
function prepare(input) {
  const {vehicle, sources, dimensionsMm, shape={}} = input;
  requireValue(vehicle?.make && vehicle?.model && vehicle?.market && vehicle?.edition, '请给出品牌、车型、市场与版本');
  const style = vehicle.bodyStyle;
  requireValue(Object.hasOwn(silhouettes,style), '不支持的车身形式 '+style);
  requireValue([1,2].includes(vehicle.doorsPerSide ?? 2),'当前侧围示意支持每侧一扇或两扇门');
  requireValue(Array.isArray(sources) && sources.length && sources.every(s => s.id && s.title && s.url && s.locator),
    '来源须有 id、标题、网址或材料路径，以及页码或表格位置');
  const ids = new Set(sources.map(s=>s.id));
  requireValue(ids.size === sources.length && dimensionsMm, '请检查来源编号和尺寸表');
  const values = {};
  for (const [key, field] of Object.entries(dimensionsMm)) {
    requireValue(field && Number.isFinite(field.value) && field.value>0, key+' 须为正毫米值');
    requireValue(['published','measured','estimated'].includes(field.kind), key+' 缺少证据类型');
    requireValue(field.kind==='estimated' ? Boolean(field.note) : ids.has(field.source), key+' 缺少来源或估算依据');
    requireValue(!field.source || ids.has(field.source), key+' 引用了未知来源');
    values[key] = field.value / 1000;
  }
  for (const key of ['length','width','height','wheelbase']) requireValue(values[key], '缺少建模尺寸 '+key);
  const {length,width,height,wheelbase} = values;
  const overhang = values.frontOverhang ?? (length-wheelbase)*.5;
  const radius = (values.tireDiameter ?? Math.min(height*.43,wheelbase*.27))/2;
  const tireWidth = values.tireWidth ?? width*.122;
  const rim = (values.rimDiameter ?? radius*1.30)/2;
  const tracks = [values.frontTrack ?? width*.83, values.rearTrack ?? width*.83];
  const rearOverhang = length-wheelbase-overhang;
  const clearance = values.clearance ?? height*.115;
  requireValue(radius<Math.min(overhang,rearOverhang) && rim<radius && clearance<height*.35,
    '请核对轴距、前后悬、轮胎/轮辋直径、离地间隙及单位');
  requireValue(tracks.every(track=>track+tireWidth<=width+.0005),'轮胎超出车身宽度，请核对轮距与胎宽');
  const profile = {
    roofline:shape.roofline ?? silhouettes[style],
    widths:shape.widths ?? defaults.widths,
    windows:shape.windows ?? defaults.windows[style],
  };
  if (shape.roofline || shape.widths || shape.windows || shape.pillar !== undefined) {
    requireValue(ids.has(shape.source) || shape.note, '自定义轮廓需注明来源或估算方法');
  }
  requireValue(!shape.source || ids.has(shape.source), '外形引用了未知来源');
  validateCurve(profile.roofline,'侧视上轮廓');
  validateCurve(profile.widths,'俯视半宽');
  requireValue(Array.isArray(profile.windows) && profile.windows.length===4 &&
    profile.windows.every((v,i,a)=>Number.isFinite(v) && v>0 && v<1 && (!i || v>a[i-1])), '车窗四个分界应从前至后递增');
  profile.pillar = shape.pillar ?? (profile.windows[1]+profile.windows[2])/2;
  requireValue(profile.pillar>profile.windows[0] && profile.pillar<profile.windows[3], '侧窗中柱须落在车窗范围');
  const detailMm = {frontOverhang:overhang*1000, clearance:clearance*1000, tireDiameter:radius*2000,
    tireWidth:tireWidth*1000,rimDiameter:rim*2000,frontTrack:tracks[0]*1000,rearTrack:tracks[1]*1000};
  const inferredMm = Object.fromEntries(Object.entries(detailMm).filter(([key])=>!(key in dimensionsMm))
    .map(([key,value])=>[key,Math.round(value*10)/10]));
  const chassis = {length,width,height,clearance,radius,rim,tireWidth,tracks,
    axles:[length/2-overhang,length/2-overhang-wheelbase]};
  return {chassis,profile,inferredMm};
}

/** 将 Three 几何装入标准 glTF，保留单位法线、索引和独立可换漆材质。 */
function addGeometry(document, buffer, name, geometry, material) {
  const primitive = document.createPrimitive().setMaterial(material);
  for (const [attribute,semantic] of [['position','POSITION'],['normal','NORMAL']]) {
    const data = geometry.getAttribute(attribute);
    const item = document.createAccessor().setType('VEC3').setArray(data.array).setBuffer(buffer);
    primitive.setAttribute(semantic,item);
  }
  if (geometry.index) {
    const indices = document.createAccessor().setType('SCALAR').setArray(geometry.index.array).setBuffer(buffer);
    primitive.setIndices(indices);
  }
  return document.createMesh(name).addPrimitive(primitive);
}

/** 建立独立车漆、玻璃和轮组节点，车头为 +Z，轮胎最低点为地面。 */
function buildDocument(input, options) {
  const {chassis,profile,inferredMm} = options;
  const doc = new Document();
  const buffer = doc.createBuffer();
  const scene = doc.createScene(input.vehicle.make+' '+input.vehicle.model);
  const root = doc.createNode('Vehicle').setExtras({usage:'design-preview', unit:'metre', front:'+Z',
    vehicle:input.vehicle, dimensionsMm:input.dimensionsMm, sources:input.sources, assumedDimensionsMm:inferredMm,
    shape:input.shape ?? {}, estimatedShape:'横断面、灯具与轮毂造型为参数近似，外后视镜未计入车宽。',
    rooflineMethod:input.shape?.roofline ? 'reference-profile' : 'body-style-prior'});
  scene.addChild(root);
  const materials = {};
  for (const [name,[hex,metal,roughness]] of Object.entries(palette)) {
    const rgb = new THREE.Color(hex).toArray();
    materials[name] = doc.createMaterial(name).setBaseColorFactor([...rgb,1])
      .setMetallicFactor(metal).setRoughnessFactor(roughness);
  }
  for (const [material,geometry] of bodyGeometry(chassis,profile)) {
    const name = material==='CarPaint' ? 'BodyPaintMesh' : material+'Mesh';
    root.addChild(doc.createNode(name).setMesh(addGeometry(doc,buffer,name,geometry,materials[material])));
  }
  for (const [i,[material,geometry]] of flankDetails(chassis,profile,input.vehicle.doorsPerSide ?? 2).entries()) {
    const name='DoorDetail'+i;
    root.addChild(doc.createNode(name).setMesh(addGeometry(doc,buffer,name,geometry,materials[material])));
  }
  const tire = addGeometry(doc,buffer,'TireMesh',tireGeometry(chassis.radius,chassis.tireWidth,chassis.rim),materials.Tire);
  const rings = rimParts(chassis.rim,chassis.tireWidth).map(([material,geometry],i)=>
    addGeometry(doc,buffer,'RimPart'+i,geometry,materials[material]));
  for (const [axis,z] of chassis.axles.entries()) {
    for (const sign of [-1,1]) {
      const name = 'Wheel_'+(axis===0?'front':'rear')+'_'+(sign===1?'right':'left');
      const wheel = doc.createNode(name).setTranslation([sign*chassis.tracks[axis]/2,chassis.radius,z]);
      if (sign<0) wheel.setRotation([0,1,0,0]);
      wheel.addChild(doc.createNode('Tyre').setMesh(tire));
      for (const mesh of rings) wheel.addChild(doc.createNode(mesh.getName()).setMesh(mesh));
      root.addChild(wheel);
    }
  }
  return doc;
}

/** 生成并重新读取 GLB，检查真实包围盒与四轮轴距，再原子发布文件。 */
async function main() {
  const [sourceFile, outputFile] = process.argv.slice(2);
  requireValue(sourceFile && outputFile && path.extname(outputFile).toLowerCase()==='.glb',
    '使用 node build.mjs vehicle.json body.glb');
  const input = JSON.parse(await fs.readFile(sourceFile,'utf8'));
  const prepared = prepare(input);
  const io = new NodeIO();
  const binary = await io.writeBinary(buildDocument(input,prepared));
  const check = await io.readBinary(binary);
  const scene = check.getRoot().listScenes()[0];
  const {min,max} = getBounds(scene);
  const sizes = [2,0,1].map(axis => (max[axis]-min[axis])*1000);
  const wheel = name => check.getRoot().listNodes().find(n=>n.getName()===name).getWorldTranslation()[2];
  sizes.push((wheel('Wheel_front_right')-wheel('Wheel_rear_right'))*1000);
  const dimensions = ['length','width','height','wheelbase'];
  for (const [i,key] of dimensions.entries()) {
    requireValue(Math.abs(sizes[i]-input.dimensionsMm[key].value)<1, '几何回读与尺寸不符 '+key+' '+sizes[i]+' mm');
  }
  await fs.mkdir(path.dirname(outputFile),{recursive:true});
  const workingDir = await fs.mkdtemp(path.join(path.dirname(outputFile),'.vehicle-build-'));
  try {
    const staged = path.join(workingDir,'model.glb');
    await fs.writeFile(staged,binary);
    await fs.rename(staged,outputFile);
  } finally {
    await fs.rm(workingDir,{recursive:true,force:true});
  }
  console.log(JSON.stringify({file:outputFile,dimensionsMm:Object.fromEntries(dimensions.map((k,i)=>[k,Math.round(sizes[i])])),
    roofline:input.shape?.roofline?'reference':'body-style',estimatedMm:prepared.inferredMm,bytes:binary.length},null,2));
}

main().catch(error=>{ console.error('建模失败：'+error.message); process.exitCode=1; });
