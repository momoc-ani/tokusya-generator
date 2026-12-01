import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { DecalGeometry } from 'three/addons/geometries/DecalGeometry.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { MTLLoader } from 'three/addons/loaders/MTLLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { USDZLoader } from 'three/addons/loaders/USDZLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { anchorFromHit, focusCameraFor } from './anchorMath';
import {
  constrainToProbePlane,
  intersectRayPlane,
  pickProbeByScreen,
  worldToNormalized,
  type ScreenMarker,
  type Vec3,
} from './probeMath';
import type { Anchor, Decal, DesignDoc, Paint, SurfaceId, VehicleSpec, Wrap } from '@tokusya/shared';
import { measureUnfold, unfoldPercent } from '@tokusya/shared';
import { SURFACE_LABELS } from '@tokusya/shared';

export type ViewName = 'persp' | 'front' | 'side' | 'rear' | 'top';

const VIEW_PRESET: Record<ViewName, { yaw: number; pitch: number; distance: number }> = {
  persp: { yaw: 32, pitch: 12, distance: 8.6 },
  front: { yaw: 0, pitch: 6, distance: 8.8 },
  side: { yaw: 90, pitch: 4, distance: 9.2 },
  rear: { yaw: 180, pitch: 6, distance: 8.8 },
  top: { yaw: 0, pitch: 78, distance: 9.4 },
};

interface SurfaceFrame {
  origin: THREE.Vector3;
  hitMesh?: THREE.Mesh;
  normal: THREE.Vector3;
  right: THREE.Vector3;
  up: THREE.Vector3;
  width: number;
  height: number;
}

export class CarStudio {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private clock = new THREE.Clock();

  private carRoot = new THREE.Group();
  private decalRoot = new THREE.Group();
  private anchorRoot = new THREE.Group();
  private helpers = new THREE.Group();
  private probeRoot = new THREE.Group();
  private commentRoot = new THREE.Group();
  private probeDrag: {
    key: string;
    dir: THREE.Vector3;
    planeNormal: THREE.Vector3;
    anchor: THREE.Vector3;
  } | null = null;

  private vehicle: VehicleSpec | null = null;
  private bodyMeshes: THREE.Mesh[] = [];
  private allMeshes: THREE.Mesh[] = [];
  private paintMaterials: THREE.MeshPhysicalMaterial[] = [];
  private bodyBox = new THREE.Box3();
  private frames = new Map<SurfaceId, SurfaceFrame>();

  private orthoRenderer: THREE.WebGLRenderer | null = null;
  private orthoCameras: Array<{ key: ViewName; camera: THREE.OrthographicCamera }> = [];
  private orthoContainer: HTMLElement | null = null;

  private textureCache = new Map<string, THREE.Texture>();
  private ephemeralTextures = new Set<THREE.Texture>();
  private draco: DRACOLoader;
  private gltf: GLTFLoader;
  private resizeObserver: ResizeObserver | null = null;
  private disposed = false;
  private ro: ResizeObserver | null = null;

  showGrid = true;
  showAnchors = true;

  constructor(container: HTMLElement) {
    this.container = container;
    const { clientWidth: w, clientHeight: h } = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true });
    this.renderer.setSize(w || 800, h || 600);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    container.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(38, (w || 800) / (h || 600), 0.1, 200);
    this.camera.position.set(5, 3, 8);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.075;
    this.controls.minDistance = 3.2;
    this.controls.maxDistance = 18;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.02;
    this.controls.target.set(0, 0.85, 0);

    this.scene.background = new THREE.Color(0x0b0d11);
    this.scene.fog = new THREE.Fog(0x0b0d11, 26, 60);
    this.scene.add(this.carRoot, this.decalRoot, this.anchorRoot, this.helpers, this.probeRoot, this.commentRoot);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.9;

    this.buildLights();
    this.buildGround();

    this.draco = new DRACOLoader();
    this.draco.setDecoderPath('/draco/');
    this.gltf = new GLTFLoader();
    this.gltf.setDRACOLoader(this.draco);

    this.bindProbePointer();
    this.ro = new ResizeObserver(() => this.handleResize());
    this.ro.observe(container);

    this.renderer.setAnimationLoop(() => this.tick());
  }

  private buildLights() {
    const hemi = new THREE.HemisphereLight(0xdfe8ff, 0x11151c, 0.55);
    this.scene.add(hemi);
    const key = new THREE.DirectionalLight(0xffffff, 2.1);
    key.position.set(6, 9, 7);
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0x9fc4ff, 0.85);
    fill.position.set(-7, 4, -6);
    this.scene.add(fill);
    const rim = new THREE.DirectionalLight(0xffd9ef, 0.6);
    rim.position.set(-2, 3, -9);
    this.scene.add(rim);
  }

  private buildGround() {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 256;
    const ctx = canvas.getContext('2d')!;
    const grad = ctx.createRadialGradient(128, 128, 8, 128, 128, 128);
    grad.addColorStop(0, 'rgba(120,140,180,0.42)');
    grad.addColorStop(0.55, 'rgba(60,72,96,0.18)');
    grad.addColorStop(1, 'rgba(11,13,17,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);
    const tex = new THREE.CanvasTexture(canvas);
    const plane = new THREE.Mesh(
      new THREE.PlaneGeometry(26, 26),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }),
    );
    plane.rotation.x = -Math.PI / 2;
    plane.position.y = 0.002;
    this.helpers.add(plane);

    const grid = new THREE.GridHelper(30, 30, 0x2b3240, 0x191d24);
    grid.position.y = 0.001;
    grid.name = 'grid';
    this.helpers.add(grid);
  }

  setGrid(visible: boolean) {
    this.showGrid = visible;
    const grid = this.helpers.getObjectByName('grid');
    if (grid) grid.visible = visible;
  }

  /* ------------------------------- 车模加载 ------------------------------- */

  async loadVehicle(spec: VehicleSpec) {
    this.vehicle = spec;
    this.bodyMeshes = [];
    this.paintMaterials = [];
    this.frames.clear();
    this.clearGroup(this.carRoot);
    this.clearGroup(this.decalRoot);
    this.clearGroup(this.anchorRoot);

    if (spec.kind === 'model' && spec.modelUrl) {
      const modelScene = await this.loadModelObject(spec);
      const mountRY = this.mountRotY(spec);
      const pivotY = new THREE.Group();
      pivotY.rotation.y = mountRY;
      const pivotX = new THREE.Group();
      pivotX.rotation.x = spec.mount?.upAxis === 'z' ? -Math.PI / 2 : 0;
      pivotY.add(pivotX);
      pivotX.add(modelScene);

      const dropped: THREE.Object3D[] = [];
      modelScene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        const name = `${mesh.name} ${mesh.parent?.name ?? ''}`;
        if (spec.ignoreMeshes?.some((n) => name.includes(n)) || /^RYY(\.|\s|$)/.test(name.trim())) {
          dropped.push(mesh);
          return;
        }
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        const isPaint = spec.paintMaterials?.some((m) =>
          Array.isArray(mesh.material) ? mesh.material.some((mm) => mm.name === m) : mesh.material?.name === m,
        );
        if (isPaint) {
          const upgraded = this.upgradePaint(mesh.material as THREE.MeshStandardMaterial);
          mesh.material = upgraded;
          this.paintMaterials.push(upgraded);
        }
      });
      dropped.forEach((obj) => obj.removeFromParent());
      this.allMeshes = this.collectMeshes(modelScene);

      this.carRoot.add(pivotY);

      // 归一化到目标车长
      const box = new THREE.Box3().setFromObject(pivotY);
      const size = box.getSize(new THREE.Vector3());
      const length = Math.max(size.x, size.z);
      const scale = spec.targetLength / (length || spec.targetLength);
      pivotY.scale.setScalar(scale);

      // 无专用车漆材质时（OBJ/STL 等），把顶点最多的网格当作车身并上漆
      let fallbackBody: THREE.Mesh | undefined;
      if (!this.paintMaterials.length) {
        const candidate = this.collectMeshes(modelScene).sort(
          (a, b) => (b.geometry.attributes.position?.count ?? 0) - (a.geometry.attributes.position?.count ?? 0),
        )[0];
        if (candidate) {
          const upgraded = this.upgradePaint(candidate.material as THREE.MeshStandardMaterial);
          candidate.material = upgraded;
          this.paintMaterials.push(upgraded);
          fallbackBody = candidate;
        }
      }

      if (spec.wheels) {
        await this.buildWheels(spec, modelScene, scale);
      }

      // 落地 + 居中
      const finalBox = new THREE.Box3().setFromObject(this.carRoot);
      const center = finalBox.getCenter(new THREE.Vector3());
      this.carRoot.position.set(-center.x, -finalBox.min.y, -center.z);
      this.bodyBox = new THREE.Box3().setFromObject(this.carRoot);

      const bodyNames = spec.bodyMeshes;
      const paintNames = spec.paintMaterials ?? [];
      modelScene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        const matName = (mesh.material as THREE.Material | undefined)?.name ?? '';
        if (bodyNames.some((n) => (mesh.name || '').includes(n)) || (paintNames.length > 0 && paintNames.includes(matName))) {
          this.bodyMeshes.push(mesh);
        }
      });
      if (!this.bodyMeshes.length) {
        this.bodyMeshes.push(fallbackBody ?? this.collectMeshes(modelScene)[0]);
        this.bodyMeshes = this.bodyMeshes.filter((m): m is THREE.Mesh => !!m);
      }
    } else {
      const group = new THREE.Group();
      group.name = 'procedural';
      // 参数化车身由 UI 侧的 builder 提供
      const builder = (window as unknown as { __buildProceduralCar?: (spec: VehicleSpec) => THREE.Group })
        .__buildProceduralCar;
      if (!builder) throw new Error('参数化车身构建器未加载');
      const built = builder(spec);
      group.add(built);
      this.carRoot.add(group);
      const box = new THREE.Box3().setFromObject(this.carRoot);
      const size = box.getSize(new THREE.Vector3());
      const length = Math.max(size.x, size.z);
      const scale = spec.targetLength / (length || spec.targetLength);
      group.scale.setScalar(scale);
      const finalBox = new THREE.Box3().setFromObject(this.carRoot);
      const center = finalBox.getCenter(new THREE.Vector3());
      this.carRoot.position.set(-center.x, -finalBox.min.y, -center.z);
      this.bodyBox = new THREE.Box3().setFromObject(this.carRoot);
      group.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        if (spec.bodyMeshes.includes(mesh.name)) this.bodyMeshes.push(mesh);
        if (spec.paintMaterials?.includes(mesh.name) || mesh.name === 'g6-body') {
          const mat = this.upgradePaint(mesh.material as THREE.MeshStandardMaterial);
          mesh.material = mat;
          this.paintMaterials.push(mat);
        }
      });
    }

    this.buildSurfaceFrames();
    this.frameCamera(VIEW_PRESET.persp);
  }

  /** 按扩展名/显式 format 选择加载器，不绑定 GLB */
  private async loadModelObject(spec: VehicleSpec): Promise<THREE.Object3D> {
    const url = spec.modelUrl as string;
    const ext = (spec.format ?? url.split('?')[0].split('.').pop() ?? 'glb').toLowerCase();

    switch (ext) {
      case 'glb':
      case 'gltf': {
        const gltf = await this.gltf.loadAsync(url);
        return gltf.scene;
      }
      case 'fbx': {
        return await new FBXLoader().loadAsync(url);
      }
      case 'obj': {
        const loader = new OBJLoader();
        if (spec.mtlUrl) {
          const materials = await new MTLLoader().loadAsync(spec.mtlUrl);
          materials.preload();
          loader.setMaterials(materials);
        }
        return await loader.loadAsync(url);
      }
      case 'stl': {
        const geometry = await new STLLoader().loadAsync(url);
        geometry.computeVertexNormals();
        const mesh = new THREE.Mesh(
          geometry,
          new THREE.MeshPhysicalMaterial({ color: 0xdddddd, metalness: 0.35, roughness: 0.32 }),
        );
        mesh.name = 'stl-body';
        return mesh;
      }
      case 'usdz': {
        return await new USDZLoader().loadAsync(url);
      }
      default:
        throw new Error(`不支持的模型格式：${ext}（支持 glb/gltf/fbx/obj/stl/usdz）`);
    }
  }

  private mountRotY(spec: VehicleSpec) {
    const mount = spec.mount;
    if (!mount) return THREE.MathUtils.degToRad(spec.rotationY ?? 0);
    if (mount.frontAxis === 'x') return mount.frontSign === 1 ? -Math.PI / 2 : Math.PI / 2;
    return mount.frontSign === 1 ? 0 : Math.PI;
  }

  private async buildWheels(spec: VehicleSpec, bodyScene: THREE.Object3D, scale: number) {
    if (!spec.wheels) return;
    const gltf = await this.gltf.loadAsync(spec.wheels.glbUrl);
    const proto = gltf.scene;

    // 自动判定轮轴方向：包围盒最薄的一轴即轴向，转到车的 X 轴
    const protoBox = new THREE.Box3().setFromObject(proto);
    const protoSize = protoBox.getSize(new THREE.Vector3());
    const dims = [protoSize.x, protoSize.y, protoSize.z];
    const axle = dims.indexOf(Math.min(...dims));
    const wheelRotY = axle === 2 ? Math.PI / 2 : axle === 1 ? 0 : 0;

    const { wheelbaseMm, trackMm, radiusMm } = spec.wheels;
    const slots: Array<[number, number, boolean]> = [
      [trackMm / 2000, wheelbaseMm / 2000, false],
      [-trackMm / 2000, wheelbaseMm / 2000, true],
      [trackMm / 2000, -wheelbaseMm / 2000, false],
      [-trackMm / 2000, -wheelbaseMm / 2000, true],
    ];

    for (const [x, z, flip] of slots) {
      const holder = new THREE.Group();
      holder.position.set(x, radiusMm / 1000, z);
      holder.rotation.y = flip ? Math.PI : 0;

      const rotor = new THREE.Group();
      rotor.rotation.y = wheelRotY;
      const clone = proto.clone(true);
      rotor.add(clone);
      rotor.updateMatrixWorld(true);

      const box = new THREE.Box3().setFromObject(rotor);
      const center = box.getCenter(new THREE.Vector3());
      clone.position.sub(center);
      rotor.scale.setScalar(scale);

      holder.add(rotor);
      this.carRoot.add(holder);
    }
    void bodyScene;
  }

  private collectMeshes(root: THREE.Object3D) {
    const out: THREE.Mesh[] = [];
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) out.push(m);
    });
    return out;
  }

  private upgradePaint(source: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial) {
    if ((source as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial) return source as THREE.MeshPhysicalMaterial;
    const mat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#ffffff'),
      map: null,
      normalMap: source.normalMap ?? null,
      roughnessMap: source.roughnessMap ?? null,
      metalnessMap: source.metalnessMap ?? null,
      aoMap: source.aoMap ?? null,
      metalness: source.metalness ?? 0.4,
      roughness: source.roughness ?? 0.35,
      clearcoat: 1,
      clearcoatRoughness: 0.05,
      side: THREE.DoubleSide,
    });
    mat.name = source.name;
    return mat;
  }

  private buildSurfaceFrames() {
    const spec = this.vehicle;
    if (!spec) return;
    this.carRoot.updateMatrixWorld(true);
    this.frames.clear();

    for (const surface of Object.keys(spec.surfaces) as SurfaceId[]) {
      const s = spec.surfaces[surface];
      const normal = new THREE.Vector3(...s.normal).normalize();
      const horizontal = Math.abs(normal.y) > 0.7;
      const ref = horizontal ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
      const right = new THREE.Vector3().crossVectors(normal, ref).normalize();
      const up = new THREE.Vector3().crossVectors(right, normal).normalize();

      const dir = new THREE.Vector3(...s.probe.dir).normalize();
      const origin = this.probeToWorld(s.probe.origin);
      const hit = this.probeHit(origin, dir);

      if (!hit) continue;
      const frameRight = horizontal ? right.clone() : right.clone().multiplyScalar(-1);
      let frameUp = up.clone();
      if (frameUp.y < 0) {
        frameUp = frameUp.multiplyScalar(-1);
        frameRight.multiplyScalar(-1);
      }
      this.frames.set(surface, {
        origin: hit.point.clone(),
        normal,
        right: frameRight,
        up: frameUp,
        width: s.extent[0],
        height: s.extent[1],
        hitMesh: hit.object as THREE.Mesh,
      });
    }
  }

  /** 探针：先按配置射线，未命中就在垂直平面内做网格搜索（不同车模曲面差异很大） */
  private probeHit(origin: THREE.Vector3, dir: THREE.Vector3): THREE.Intersection | null {
    const first = this.castRay(origin, dir);
    if (first) return first;

    const basisA = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0));
    if (basisA.lengthSq() < 1e-4) basisA.crossVectors(dir, new THREE.Vector3(0, 0, 1));
    basisA.normalize();
    const basisB = new THREE.Vector3().crossVectors(dir, basisA).normalize();

    const box = this.bodyBox.isEmpty() ? new THREE.Box3(new THREE.Vector3(-2.4, 0, -2.4), new THREE.Vector3(2.4, 1.6, 2.4)) : this.bodyBox;
    const size = box.getSize(new THREE.Vector3());
    const stepA = size.x * 0.05;
    const stepB = size.y * 0.05;
    const offsets: Array<[number, number]> = [];
    for (let a = -3; a <= 3; a++) for (let b = -3; b <= 3; b++) if (a || b) offsets.push([a, b]);
    offsets.sort((p, q) => p[0] * p[0] + p[1] * p[1] - (q[0] * q[0] + q[1] * q[1]));

    for (const [a, b] of offsets) {
      const p = origin.clone().addScaledVector(basisA, a * stepA).addScaledVector(basisB, b * stepB);
      const hit = this.castRay(p, dir);
      if (hit) return hit;
    }
    return null;
  }

  private castRay(origin: THREE.Vector3, dir: THREE.Vector3) {
    const raycaster = new THREE.Raycaster(origin, dir, 0, 60);
    const targets = this.allMeshes.length ? this.allMeshes : this.bodyMeshes;
    const hits = raycaster.intersectObjects(targets, false);
    return hits[0] ?? null;
  }

  private probeToWorld(v: [number, number, number]) {
    const box = this.bodyBox.isEmpty() ? new THREE.Box3(new THREE.Vector3(-2.4, 0, -2.4), new THREE.Vector3(2.4, 1.6, 2.4)) : this.bodyBox;
    return new THREE.Vector3(
      box.min.x + v[0] * (box.max.x - box.min.x),
      box.min.y + v[1] * (box.max.y - box.min.y),
      box.min.z + v[2] * (box.max.z - box.min.z),
    );
  }

  private raycastBody(origin: THREE.Vector3, dir: THREE.Vector3): THREE.Intersection | null {
    const raycaster = new THREE.Raycaster(origin, dir, 0, 60);
    const hits = raycaster.intersectObjects(this.bodyMeshes, false);
    return hits[0] ?? null;
  }

  /* -------------------------------- 车漆/贴花 ------------------------------- */

  setPaint(paint: Paint) {
    const color = new THREE.Color(paint.color);
    for (const mat of this.paintMaterials) {
      mat.color.copy(color);
      mat.metalness = paint.metalness;
      mat.roughness = paint.roughness;
      mat.clearcoat = paint.clearcoat;
      mat.clearcoatRoughness = paint.clearcoatRoughness;
      mat.needsUpdate = true;
    }
  }

  /**
   * 整车包覆：用世界坐标三向投影把整版图铺满车身。
   * 与贴花（单面平面投影）互补：包覆负责底色/连续花柄，贴花负责局部图案。
   */
  applyWrap(wrap: Wrap | null) {
    const enabled = !!wrap?.enabled && !!wrap.url;
    for (const mat of this.paintMaterials) {
      if (!enabled) {
        if (mat.userData.wrapApplied) {
          mat.onBeforeCompile = () => {};
          mat.customProgramCacheKey = () => 'tokusya-paint';
          mat.userData.wrapApplied = false;
          mat.needsUpdate = true;
        }
        continue;
      }
      const conf = wrap as Wrap;
      const tex = this.texture(conf.url, false);
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.needsUpdate = true;

      mat.onBeforeCompile = (shader) => {
        shader.uniforms.uWrapMap = { value: tex };
        shader.uniforms.uWrapScale = { value: 1 / Math.max(0.2, conf.scale) };
        shader.uniforms.uWrapOffset = { value: new THREE.Vector2(conf.offsetX, conf.offsetY) };
        shader.uniforms.uWrapRotate = { value: THREE.MathUtils.degToRad(conf.rotation) };
        shader.uniforms.uWrapOpacity = { value: conf.opacity };

        shader.vertexShader = shader.vertexShader
          .replace(
            '#include <common>',
            '#include <common>\nvarying vec3 vWrapPos;\nvarying vec3 vWrapNormal;',
          )
          .replace(
            '#include <begin_vertex>',
            `#include <begin_vertex>
             vWrapPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
             vWrapNormal = normalize(mat3(modelMatrix) * objectNormal);`,
          );

        shader.fragmentShader = shader.fragmentShader
          .replace(
            '#include <common>',
            `#include <common>
             uniform sampler2D uWrapMap;
             uniform float uWrapScale;
             uniform float uWrapOpacity;
             uniform float uWrapRotate;
             uniform vec2 uWrapOffset;
             varying vec3 vWrapPos;
             varying vec3 vWrapNormal;
             vec2 wrapUv(vec2 uv) {
               vec2 d = uv - 0.5;
               float s = sin(uWrapRotate);
               float c = cos(uWrapRotate);
               return vec2(d.x * c - d.y * s, d.x * s + d.y * c) + 0.5 + uWrapOffset;
             }`,
          )
          .replace(
            '#include <map_fragment>',
            `#include <map_fragment>
             {
               vec3 wn = normalize(vWrapNormal);
               vec3 wb = pow(abs(wn), vec3(4.0));
               wb /= max(wb.x + wb.y + wb.z, 0.0001);
               vec4 cx = texture2D(uWrapMap, wrapUv(vWrapPos.zy * uWrapScale));
               vec4 cy = texture2D(uWrapMap, wrapUv(vWrapPos.xz * uWrapScale));
               vec4 cz = texture2D(uWrapMap, wrapUv(vWrapPos.xy * uWrapScale));
               vec4 wc = cx * wb.x + cy * wb.y + cz * wb.z;
               float wa = clamp(wc.a * uWrapOpacity, 0.0, 1.0);
               diffuseColor.rgb = mix(diffuseColor.rgb, wc.rgb, wa);
             }`,
          );
      };
      mat.customProgramCacheKey = () => `tokusya-wrap:${conf.url}`;
      mat.userData.wrapApplied = true;
      mat.needsUpdate = true;
    }
  }

  applyDecals(decals: Decal[]) {
    this.clearGroup(this.decalRoot);
    // 绘制层纹理是 data URL，每次重绘都会换新，必须及时释放
    this.ephemeralTextures.forEach((tex) => tex.dispose());
    this.ephemeralTextures.clear();
    const spec = this.vehicle;
    if (!spec) return;
    // 贴花需要正确的 world matrix 才能换算到网格局部空间
    this.carRoot.updateMatrixWorld(true);
    for (const decal of decals) {
      if (!decal.visible) continue;
      const frame = this.frames.get(decal.surface);
      if (!frame) continue;
      const width = frame.width * decal.width;
      const height = frame.height * decal.height;
      const center = frame.origin
        .clone()
        .addScaledVector(frame.normal, 0.006)
        .addScaledVector(frame.right, decal.u * frame.width)
        .addScaledVector(frame.up, decal.v * frame.height);

      const texture = this.texture(decal.url, decal.flipX);
      const material = new THREE.MeshStandardMaterial({
        map: texture,
        transparent: true,
        opacity: decal.opacity,
        roughness: 0.55,
        metalness: 0.0,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -8,
        polygonOffsetUnits: -8,
        blending:
          decal.blend === 'add' ? THREE.AdditiveBlending : decal.blend === 'multiply' ? THREE.MultiplyBlending : THREE.NormalBlending,
        side: THREE.DoubleSide,
      });

      const targets = this.bodyMeshes.length ? this.bodyMeshes : [];
      if (frame.hitMesh && !targets.includes(frame.hitMesh)) targets.push(frame.hitMesh);
      const ordered = [frame.hitMesh, ...targets].filter(Boolean) as THREE.Mesh[];
      const seen = new Set<THREE.Mesh>();
      let placed = 0;

      for (const mesh of ordered) {
        if (!mesh || seen.has(mesh)) continue;
        seen.add(mesh);
        const projector = new THREE.Object3D();
        projector.position.copy(center);
        projector.lookAt(center.clone().add(frame.normal));
        projector.rotateZ(THREE.MathUtils.degToRad(-decal.rotation));
        projector.updateMatrixWorld();

        let geometry: THREE.BufferGeometry | null = null;
        try {
          // DecalGeometry 内部会把顶点乘 mesh.matrixWorld，因此传世界坐标与世界尺寸
          geometry = new DecalGeometry(
            mesh,
            center.clone(),
            projector.rotation.clone(),
            new THREE.Vector3(width, height, 1.4),
          );
        } catch {
          geometry = null;
        }
        if (!geometry || !geometry.attributes.position || geometry.attributes.position.count === 0) continue;

        const decalMesh = new THREE.Mesh(geometry, material);
        decalMesh.renderOrder = 2;
        decalMesh.name = `decal:${decal.id}`;
        this.decalRoot.add(decalMesh);
        placed++;
        if (placed >= 2) break;
      }
    }
  }

  private texture(url: string, flipX: boolean) {
    if (url.startsWith('data:')) {
      const tex = new THREE.TextureLoader().load(url);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 8;
      this.ephemeralTextures.add(tex);
      return tex;
    }
    const key = `${url}|${flipX ? 'f' : 'n'}`;
    const cached = this.textureCache.get(key);
    if (cached) return cached;
    const tex = new THREE.TextureLoader().load(url);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    if (flipX) {
      tex.wrapS = THREE.RepeatWrapping;
      tex.repeat.x = -1;
      tex.offset.x = 1;
    }
    this.textureCache.set(key, tex);
    return tex;
  }

  /** 探针拖动回调：返回面内归一化坐标 */
  onProbeDrag?: (key: string, origin: [number, number, number]) => void;

  private bindProbePointer() {
    const el = this.renderer.domElement;
    el.addEventListener(
      'pointerdown',
      (event: PointerEvent) => {
        if (!this.probeRoot.children.length) return;
        const rect = el.getBoundingClientRect();
        const markers: ScreenMarker[] = [];
        const seen = new Set<string>();
        for (const child of this.probeRoot.children) {
          const key = child.userData.probeKey as string | undefined;
          if (!key || seen.has(key)) continue;
          seen.add(key);
          const projected = child.position.clone().project(this.camera);
          markers.push({
            key,
            x: rect.left + ((projected.x + 1) / 2) * rect.width,
            y: rect.top + ((1 - projected.y) / 2) * rect.height,
          });
        }

        const pickedKey = pickProbeByScreen(markers, { x: event.clientX, y: event.clientY }, 20);
        if (!pickedKey) return;
        const picked = this.probeRoot.children.find(
          (child) => child.userData.probeKey === pickedKey && child.userData.probeDir,
        );
        if (!picked) return;

        const dir = (picked.userData.probeDir as THREE.Vector3).clone();
        const viewDir = this.camera.getWorldDirection(new THREE.Vector3());
        this.probeDrag = { key: pickedKey, dir, planeNormal: viewDir, anchor: picked.position.clone() };
        this.controls.enabled = false;
        // 阻止 OrbitControls 抢事件（捕获阶段先于其冒泡监听）
        event.stopPropagation();
        event.preventDefault();
      },
      true,
    );

    el.addEventListener('pointermove', (event: PointerEvent) => {
      if (!this.probeDrag) return;
      const rect = el.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
      );
      const raycaster = new THREE.Raycaster();
      raycaster.setFromCamera(ndc, this.camera);

      const drag = this.probeDrag;
      const hitPoint = intersectRayPlane(
        [raycaster.ray.origin.x, raycaster.ray.origin.y, raycaster.ray.origin.z],
        [raycaster.ray.direction.x, raycaster.ray.direction.y, raycaster.ray.direction.z],
        [drag.anchor.x, drag.anchor.y, drag.anchor.z],
        [drag.planeNormal.x, drag.planeNormal.y, drag.planeNormal.z],
      );
      if (!hitPoint) return;

      const constrained = constrainToProbePlane(
        hitPoint,
        [drag.anchor.x, drag.anchor.y, drag.anchor.z],
        [drag.dir.x, drag.dir.y, drag.dir.z],
      );
      this.onProbeDrag?.(drag.key, this.worldToProbe(constrained));
    });

    window.addEventListener('pointerup', () => {
      if (!this.probeDrag) return;
      this.probeDrag = null;
      this.controls.enabled = true;
    });
  }

  /** 世界坐标 → 包围盒归一化坐标 */
  private worldToProbe(point: THREE.Vector3 | Vec3): [number, number, number] {
    const box = this.bodyBox.isEmpty()
      ? new THREE.Box3(new THREE.Vector3(-2.4, 0, -2.4), new THREE.Vector3(2.4, 1.6, 2.4))
      : this.bodyBox;
    const size = box.getSize(new THREE.Vector3());
    const p: Vec3 = Array.isArray(point) ? point : [point.x, point.y, point.z];
    return worldToNormalized(
      p,
      [box.min.x, box.min.y, box.min.z],
      [size.x, size.y, size.z],
      [-1.2, 2.2],
    );
  }

  /* -------------------------------- 探针调试 ------------------------------- */

  /** 显示探针原点/命中点（标定面板用） */
  setProbeMarkers(markers: Array<{ key: string; origin: [number, number, number]; dir: [number, number, number]; hit?: [number, number, number] }>) {
    this.clearGroup(this.probeRoot);

    for (const marker of markers) {
      const origin = this.probeToWorld(marker.origin);
      const dir = new THREE.Vector3(...marker.dir).normalize();
      const hit = marker.hit ? new THREE.Vector3(...marker.hit) : this.raycastBody(origin, dir)?.point;

      const sphere = new THREE.Mesh(
        new THREE.SphereGeometry(0.035, 16, 12),
        new THREE.MeshBasicMaterial({ color: 0xff4fa3 }),
      );
      sphere.name = `probe-marker-origin-${marker.key}`;
      sphere.position.copy(origin);
      sphere.userData.probeKey = marker.key;
      sphere.userData.probeDir = new THREE.Vector3(...marker.dir).normalize();
      this.probeRoot.add(sphere);

      const label = this.makeLabel(marker.key.slice(0, 2).toUpperCase());
      label.scale.setScalar(0.18);
      label.position.copy(origin).add(new THREE.Vector3(0, 0.1, 0));
      label.name = `probe-marker-label-${marker.key}`;
      label.userData.probeKey = marker.key;
      label.userData.probeDir = sphere.userData.probeDir;
      this.probeRoot.add(label);

      if (hit) {
        const hitSphere = new THREE.Mesh(
          new THREE.SphereGeometry(0.03, 12, 10),
          new THREE.MeshBasicMaterial({ color: 0x37e6ff }),
        );
        hitSphere.name = `probe-marker-hit-${marker.key}`;
        hitSphere.position.copy(hit);
        hitSphere.userData.probeKey = marker.key;
        hitSphere.userData.probeDir = sphere.userData.probeDir;
        this.probeRoot.add(hitSphere);

        const line = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints([origin, hit]),
          new THREE.LineBasicMaterial({ color: 0x37e6ff, transparent: true, opacity: 0.5 }),
        );
        line.name = `probe-marker-ray-${marker.key}`;
        this.probeRoot.add(line);
      }
    }
  }

  /** 归一化坐标打一条探针，返回世界命中点（标定面板用） */
  probeAt(originNorm: [number, number, number], dir: [number, number, number]) {
    this.carRoot.updateMatrixWorld(true);
    const origin = this.probeToWorld(originNorm);
    const hit = this.raycastBody(origin, new THREE.Vector3(...dir).normalize());
    return hit ? hit.point.toArray() : null;
  }

  /* --------------------------------- 锚点 --------------------------------- */

  applyAnchors(anchors: Anchor[]) {
    this.clearGroup(this.anchorRoot);
    this.anchorRoot.visible = this.showAnchors;
    for (const anchor of anchors) {
      const frame = this.frames.get(anchor.surface);
      if (!frame) continue;
      const point = frame.origin
        .clone()
        .addScaledVector(frame.normal, 0.012)
        .addScaledVector(frame.right, anchor.u * frame.width)
        .addScaledVector(frame.up, anchor.v * frame.height);

      const g = new THREE.Group();
      g.position.copy(point);
      g.lookAt(point.clone().add(frame.normal));

      const mat = new THREE.LineBasicMaterial({ color: 0x37e6ff, transparent: true, opacity: 0.95 });
      const size = 0.055;
      const pts = [
        new THREE.Vector3(-size, 0, 0),
        new THREE.Vector3(size, 0, 0),
        new THREE.Vector3(0, -size, 0),
        new THREE.Vector3(0, size, 0),
      ];
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const lines = new THREE.LineSegments(geo, mat);
      g.add(lines);

      const ring = new THREE.Mesh(
        new THREE.RingGeometry(size * 0.62, size * 0.72, 24),
        new THREE.MeshBasicMaterial({ color: 0x37e6ff, transparent: true, opacity: 0.55, side: THREE.DoubleSide }),
      );
      g.add(ring);

      const label = this.makeLabel(anchor.label);
      label.scale.setScalar(0.16);
      label.position.set(size * 1.5, size * 1.5, 0);
      g.add(label);
      this.anchorRoot.add(g);
    }
  }

  /**
   * 屏幕点 → 面内锚点（分享页批注用）。
   * 命中车身→挑法线最贴合的面帧→把命中点投到该帧的 u/v；不落在面框内则返回 null。
   */
  anchorFromScreen(clientX: number, clientY: number): { surface: SurfaceId; u: number; v: number } | null {
    const el = this.renderer.domElement;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, this.camera);
    const hits = raycaster.intersectObjects(this.bodyMeshes, false);
    const hit = hits[0];
    if (!hit || !hit.face) return null;

    const faceNormal = hit.face.normal
      .clone()
      .applyMatrix3(new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld))
      .normalize();

    const frames = [...this.frames.entries()].map(([surface, frame]) => ({
      surface,
      origin: [frame.origin.x, frame.origin.y, frame.origin.z] as [number, number, number],
      right: [frame.right.x, frame.right.y, frame.right.z] as [number, number, number],
      up: [frame.up.x, frame.up.y, frame.up.z] as [number, number, number],
      normal: [frame.normal.x, frame.normal.y, frame.normal.z] as [number, number, number],
      width: frame.width,
      height: frame.height,
    }));
    const picked = anchorFromHit([hit.point.x, hit.point.y, hit.point.z], [faceNormal.x, faceNormal.y, faceNormal.z], frames);
    if (!picked) return null;
    return { surface: picked.surface as SurfaceId, u: picked.u, v: picked.v };
  }

  /** 把机位转到某条批注所在位置：目标点设为锚点，相机从该面法线方向看过去 */
  focusAnchor(surface: SurfaceId, u: number, v: number): boolean {
    const frame = this.frames.get(surface);
    if (!frame) return false;
    const point = frame.origin
      .clone()
      .addScaledVector(frame.right, u * frame.width)
      .addScaledVector(frame.up, v * frame.height);
    const cam = focusCameraFor([frame.normal.x, frame.normal.y, frame.normal.z], frame.width, frame.height);
    this.controls.target.copy(point);
    this.frameCamera(cam);
    this.controls.update();
    return true;
  }

  /** 批注编号标记：粉色圆牌，与青色十字锚点区分开 */
  applyCommentPins(pins: Array<{ surface: SurfaceId; u: number; v: number; index: number }>) {
    this.clearGroup(this.commentRoot);
    for (const pin of pins) {
      const frame = this.frames.get(pin.surface);
      if (!frame) continue;
      const point = frame.origin
        .clone()
        .addScaledVector(frame.normal, 0.02)
        .addScaledVector(frame.right, pin.u * frame.width)
        .addScaledVector(frame.up, pin.v * frame.height);

      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 128;
      const ctx = canvas.getContext('2d')!;
      ctx.beginPath();
      ctx.arc(60, 56, 44, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,79,163,0.92)';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 8;
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 58px -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(pin.index), 60, 58);

      const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), transparent: true, depthWrite: false }),
      );
      sprite.position.copy(point);
      sprite.scale.setScalar(0.19);
      this.commentRoot.add(sprite);
    }
  }

  setCommentPinsVisible(visible: boolean) {
    this.commentRoot.visible = visible;
  }

  setAnchorsVisible(visible: boolean) {
    this.showAnchors = visible;
    this.anchorRoot.visible = visible;
  }

  private makeLabel(text: string) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 128;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'rgba(8,16,22,0.78)';
    ctx.beginPath();
    ctx.roundRect(8, 8, 112, 112, 24);
    ctx.fill();
    ctx.strokeStyle = '#37e6ff';
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.fillStyle = '#bff6ff';
    ctx.font = 'bold 68px -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 64, 68);
    const tex = new THREE.CanvasTexture(canvas);
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
    return sprite;
  }

  /* --------------------------------- 机位 --------------------------------- */

  setView(view: ViewName) {
    const preset = VIEW_PRESET[view];
    this.frameCamera(preset);
    this.controls.target.set(0, this.vehicle ? this.bodyBox.max.y * 0.42 : 0.85, 0);
    this.controls.update();
  }

  setCamera(camera: { yaw: number; pitch: number; distance: number }) {
    this.frameCamera(camera);
    this.controls.update();
  }

  private frameCamera(preset: { yaw: number; pitch: number; distance: number }) {
    const target = this.controls.target.clone();
    const yaw = THREE.MathUtils.degToRad(preset.yaw);
    const pitch = THREE.MathUtils.degToRad(preset.pitch);
    const d = preset.distance;
    this.camera.position.set(
      target.x + d * Math.cos(pitch) * Math.sin(yaw),
      target.y + d * Math.sin(pitch),
      target.z + d * Math.cos(pitch) * Math.cos(yaw),
    );
    this.camera.lookAt(target);
  }

  getCameraState() {
    const target = this.controls.target;
    const offset = this.camera.position.clone().sub(target);
    const distance = offset.length();
    const yaw = THREE.MathUtils.radToDeg(Math.atan2(offset.x, offset.z));
    const pitch = THREE.MathUtils.radToDeg(Math.asin(offset.y / distance));
    return { yaw: Math.round(yaw), pitch: Math.round(pitch), distance: Number(distance.toFixed(2)) };
  }

  onCameraChange(cb: (state: { yaw: number; pitch: number; distance: number }) => void) {
    let firing = false;
    this.controls.addEventListener('end', () => {
      if (firing) return;
      firing = true;
      setTimeout(() => (firing = false), 120);
      cb(this.getCameraState());
    });
  }

  /* -------------------------------- 三视图 -------------------------------- */

  mountOrthoViews(container: HTMLElement) {
    this.orthoContainer = container;
    const { clientWidth: w, clientHeight: h } = container;
    this.orthoRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true });
    this.orthoRenderer.setSize(w || 560, h || 360);
    this.orthoRenderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.orthoRenderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.orthoRenderer.outputColorSpace = THREE.SRGBColorSpace;
    this.orthoRenderer.domElement.style.width = '100%';
    this.orthoRenderer.domElement.style.height = '100%';
    this.orthoRenderer.domElement.style.display = 'block';
    container.appendChild(this.orthoRenderer.domElement);

    const keys: ViewName[] = ['front', 'side', 'rear', 'top'];
    this.orthoCameras = keys.map((key) => ({
      key,
      camera: new THREE.OrthographicCamera(-2.5, 2.5, 1.8, -1.8, 0.1, 60),
    }));
    this.updateOrthoCameras();
  }

  private updateOrthoCameras() {
    if (!this.vehicle) return;
    const box = this.bodyBox.isEmpty() ? new THREE.Box3(new THREE.Vector3(-2.4, 0, -2.4), new THREE.Vector3(2.4, 1.6, 2.4)) : this.bodyBox;
    const center = box.getCenter(new THREE.Vector3());
    const radius =
      Math.max(box.max.x - box.min.x, box.max.z - box.min.z, box.max.y - box.min.y) * 0.5 * 1.12;
    const cw = this.orthoContainer?.clientWidth ?? 560;
    const ch = this.orthoContainer?.clientHeight ?? 360;
    const cellAspect = Math.max(0.8, cw / 2 / Math.max(1, ch / 2));
    const span = radius;
    for (const { key, camera } of this.orthoCameras) {
      const dir = new THREE.Vector3(...(this.vehicle.views[key === 'persp' ? 'front' : key] as [number, number, number])).normalize();
      const dist = span * 4;
      camera.position.copy(center).addScaledVector(dir, dist);
      camera.up.set(0, key === 'top' ? 0 : 1, key === 'top' ? -1 : 0);
      camera.lookAt(center);
      camera.left = -span * cellAspect;
      camera.right = span * cellAspect;
      camera.top = span;
      camera.bottom = -span;
      camera.updateProjectionMatrix();
    }
  }

  private renderOrtho() {
    const renderer = this.orthoRenderer;
    const container = this.orthoContainer;
    if (!renderer || !container) return;
    const w = container.clientWidth;
    const h = container.clientHeight;
    const halfW = Math.floor(w / 2);
    const halfH = Math.floor(h / 2);
    const prevBg = this.scene.background;
    this.scene.background = new THREE.Color(0x0e1116);
    renderer.setScissorTest(true);
    this.orthoCameras.forEach(({ camera }, index) => {
      const x = (index % 2) * halfW;
      const y = index < 2 ? halfH : 0;
      renderer.setViewport(x, y, halfW, halfH);
      renderer.setScissor(x, y, halfW, halfH);
      renderer.render(this.scene, camera);
    });
    renderer.setScissorTest(false);
    this.scene.background = prevBg;
  }

  /* --------------------------------- 渲染 --------------------------------- */

  private tick() {
    if (this.disposed) return;
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
    this.renderOrtho();
    this.clock.getDelta();
  }

  private handleResize() {
    const { clientWidth: w, clientHeight: h } = this.container;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.orthoContainer && this.orthoRenderer) {
      const ow = this.orthoContainer.clientWidth;
      const oh = this.orthoContainer.clientHeight;
      if (ow && oh) this.orthoRenderer.setSize(ow, oh, false);
    }
  }

  /**
   * 整版烘焙：把某个语义面按正交视角渲染成 1:1 平面图（含车漆/包覆/贴花）。
   * 用于打印店只收栅格图的场景；矢量分块走 /print/tiles。
   */
  async bakeSurface(
    surface: SurfaceId,
    dpi = 40,
    paintColor = '#ffffff',
  ): Promise<{ dataUrl: string; widthMm: number; heightMm: number; pxW: number; pxH: number } | null> {
    const frame = this.frames.get(surface);
    if (!frame) return null;

    const widthMm = frame.width * 1000;
    const heightMm = frame.height * 1000;
    const pxW = Math.max(64, Math.min(6000, Math.round((widthMm / 25.4) * dpi)));
    const pxH = Math.max(64, Math.round((pxW * heightMm) / widthMm));

    const cam = new THREE.OrthographicCamera(
      -frame.width / 2,
      frame.width / 2,
      frame.height / 2,
      -frame.height / 2,
      0.01,
      20,
    );
    cam.position.copy(frame.origin).addScaledVector(frame.normal, 5);
    cam.up.copy(frame.up);
    cam.lookAt(frame.origin);
    cam.updateMatrixWorld();

    const target = new THREE.WebGLRenderTarget(pxW, pxH, { colorSpace: THREE.SRGBColorSpace });
    const prevBackground = this.scene.background;
    const prevFog = this.scene.fog;
    this.scene.background = null;
    this.scene.fog = null;

    // 只保留车漆网格：玻璃、轮胎、灯组不进入印刷面
    const hidden: THREE.Object3D[] = [];
    const keep = new Set<THREE.Object3D>(this.bodyMeshes);
    this.carRoot.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh || keep.has(mesh)) return;
      if (mesh.visible) {
        mesh.visible = false;
        hidden.push(mesh);
      }
    });
    const anchorsVisible = this.anchorRoot.visible;
    this.anchorRoot.visible = false;

    this.renderer.setRenderTarget(target);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.clear(true, true, true);
    this.renderer.render(this.scene, cam);

    const buffer = new Uint8Array(pxW * pxH * 4);
    this.renderer.readRenderTargetPixels(target, 0, 0, pxW, pxH, buffer);

    this.renderer.setRenderTarget(null);
    this.scene.background = prevBackground;
    this.scene.fog = prevFog;
    hidden.forEach((mesh) => (mesh.visible = true));
    this.anchorRoot.visible = anchorsVisible;
    target.dispose();

    // 翻转 Y 并铺底色，避免透明区域打印成白
    const raw = document.createElement('canvas');
    raw.width = pxW;
    raw.height = pxH;
    const rawCtx = raw.getContext('2d');
    if (!rawCtx) return null;
    const image = rawCtx.createImageData(pxW, pxH);
    for (let y = 0; y < pxH; y++) {
      const src = (pxH - 1 - y) * pxW * 4;
      image.data.set(buffer.subarray(src, src + pxW * 4), y * pxW * 4);
    }
    rawCtx.putImageData(image, 0, 0);

    const out = document.createElement('canvas');
    out.width = pxW;
    out.height = pxH;
    const ctx = out.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = paintColor;
    ctx.fillRect(0, 0, pxW, pxH);
    ctx.drawImage(raw, 0, 0);

    return { dataUrl: out.toDataURL('image/png'), widthMm, heightMm, pxW, pxH };
  }

  /**
   * 按模型几何测算每个语义面的展开系数。
   *
   * 把车身网格转成世界坐标三角面，统计落在该面投影矩形内、且不背向的三角面面积，
   * 除以同一批三角面的投影面积，得到“曲面比平面多出来的比例”。
   * 这替代了手填的曲面系数：同一块钣金弯得越厉害，系数越大。
   */
  measureSurfaceUnfold(): Record<string, { percent: number; surfaceArea: number; projectedArea: number; triangles: number }> {
    const out: Record<string, { percent: number; surfaceArea: number; projectedArea: number; triangles: number }> = {};
    if (!this.bodyMeshes.length) return out;

    // 先收集一次世界坐标三角面，避免每个面重复遍历
    const positions: number[] = [];
    const v = new THREE.Vector3();
    for (const mesh of this.bodyMeshes) {
      const geometry = mesh.geometry as THREE.BufferGeometry;
      const attr = geometry.getAttribute('position');
      if (!attr) continue;
      mesh.updateMatrixWorld(true);
      const matrix = mesh.matrixWorld;
      const index = geometry.getIndex();
      const count = index ? index.count : attr.count;
      for (let i = 0; i < count; i += 1) {
        const vi = index ? index.getX(i) : i;
        v.fromBufferAttribute(attr as THREE.BufferAttribute, vi).applyMatrix4(matrix);
        positions.push(v.x, v.y, v.z);
      }
    }
    const triangles = Float32Array.from(positions);

    for (const [surface, frame] of this.frames) {
      const result = measureUnfold(triangles, null, {
        origin: [frame.origin.x, frame.origin.y, frame.origin.z],
        normal: [frame.normal.x, frame.normal.y, frame.normal.z],
        right: [frame.right.x, frame.right.y, frame.right.z],
        up: [frame.up.x, frame.up.y, frame.up.z],
        width: frame.width,
        height: frame.height,
      });
      out[surface] = {
        percent: unfoldPercent(result),
        surfaceArea: result.surfaceArea,
        projectedArea: result.projectedArea,
        triangles: result.triangles,
      };
    }
    return out;
  }

  captureMain() {
    this.renderer.render(this.scene, this.camera);
    return this.renderer.domElement.toDataURL('image/png');
  }

  /** 遮罩渲染用的纯白材质（复用，出图后即还原） */
  private flatWhite = new THREE.MeshBasicMaterial({ color: 0xffffff });

  /**
   * 出局部重绘的两路遮罩图（与 captureView 同机位、同画布尺寸，保证像素对齐）：
   * - silhouette：只有车漆面，白底剪影
   * - decals：只有贴花覆盖
   * 前端把两路做像素运算得到最终遮罩，避免把车身轮廓和贴花一起重画掉。
   */
  captureMaskLayers(preset: { yaw: number; pitch: number; distance: number }) {
    const savedPos = this.camera.position.clone();
    const savedQuat = this.camera.quaternion.clone();
    const savedBg = this.scene.background;
    const anchorWas = this.anchorRoot.visible;
    const probeWas = this.probeRoot.visible;
    const carWas = this.carRoot.visible;
    const decalWas = this.decalRoot.visible;

    const swapped: Array<{ mesh: THREE.Mesh; mat: THREE.Material | THREE.Material[] }> = [];
    const hiddenMeshes: Array<{ mesh: THREE.Mesh; was: boolean }> = [];

    this.anchorRoot.visible = false;
    this.probeRoot.visible = false;
    this.scene.background = new THREE.Color(0x000000);
    this.frameCamera(preset);
    this.camera.updateMatrixWorld(true);

    // 1) 车漆剪影：只保留车漆网格并换成纯白
    this.decalRoot.visible = false;
    this.carRoot.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      if (this.bodyMeshes.includes(mesh)) {
        swapped.push({ mesh, mat: mesh.material });
        mesh.material = this.flatWhite;
      } else {
        hiddenMeshes.push({ mesh, was: mesh.visible });
        mesh.visible = false;
      }
    });
    this.renderer.render(this.scene, this.camera);
    const silhouette = this.renderer.domElement.toDataURL('image/png');

    // 2) 贴花覆盖：只保留贴花
    for (const item of swapped) item.mesh.material = item.mat;
    for (const item of hiddenMeshes) item.mesh.visible = item.was;
    hiddenMeshes.length = 0;
    this.carRoot.visible = false;
    this.decalRoot.visible = true;
    // 贴花按“图案实际不透明处”出覆盖图，而不是整块投影矩形：
    // 像整面色带这种大面积透明的贴花，否则会被当成全屏遮挡，把可重绘区吃到零。
    const decalMats: THREE.Material[] = [];
    this.decalRoot.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      swapped.push({ mesh, mat: mesh.material });
      const src = mesh.material as THREE.MeshStandardMaterial;
      const cover = new THREE.MeshBasicMaterial({
        map: src.map ?? null,
        color: 0xffffff,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      decalMats.push(cover);
      mesh.material = cover;
    });
    this.renderer.render(this.scene, this.camera);
    const decals = this.renderer.domElement.toDataURL('image/png');

    // 还原现场
    for (const item of swapped) item.mesh.material = item.mat;
    for (const mat of decalMats) mat.dispose();
    this.carRoot.visible = carWas;
    this.decalRoot.visible = decalWas;
    this.anchorRoot.visible = anchorWas;
    this.probeRoot.visible = probeWas;
    this.scene.background = savedBg;
    this.camera.position.copy(savedPos);
    this.camera.quaternion.copy(savedQuat);
    this.camera.updateMatrixWorld(true);
    this.renderer.render(this.scene, this.camera);

    return { silhouette, decals };
  }

  /**
   * 按指定机位渲染一帧并取图。
   * 只借用相机，不动设计稿里存的相机参数：出图后立刻还原视角，
   * 避免"出一张效果图把工作台镜头带跑"。
   */
  captureView(preset: { yaw: number; pitch: number; distance: number }) {
    const savedPos = this.camera.position.clone();
    const savedQuat = this.camera.quaternion.clone();
    // 锚点 / 探针是作图辅助，效果图里不该出现
    const anchorsWereVisible = this.anchorRoot.visible;
    const probesWereVisible = this.probeRoot.visible;
    this.anchorRoot.visible = false;
    this.probeRoot.visible = false;
    this.frameCamera(preset);
    this.camera.updateMatrixWorld(true);
    this.renderer.render(this.scene, this.camera);
    const data = this.renderer.domElement.toDataURL('image/png');
    this.camera.position.copy(savedPos);
    this.camera.quaternion.copy(savedQuat);
    this.anchorRoot.visible = anchorsWereVisible;
    this.probeRoot.visible = probesWereVisible;
    this.camera.updateMatrixWorld(true);
    this.renderer.render(this.scene, this.camera);
    return data;
  }

  captureOrtho() {
    this.renderOrtho();
    return this.orthoRenderer?.domElement.toDataURL('image/png') ?? '';
  }

  private clearGroup(group: THREE.Group) {
    for (const child of [...group.children]) {
      group.remove(child);
      child.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.isMesh) {
          mesh.geometry?.dispose?.();
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          mats.forEach((m) => m?.dispose?.());
        }
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.renderer.setAnimationLoop(null);
    this.ro?.disconnect();
    this.controls.dispose();
    this.clearGroup(this.carRoot);
    this.clearGroup(this.decalRoot);
    this.textureCache.forEach((t) => t.dispose());
    this.textureCache.clear();
    this.renderer.dispose();
    this.orthoRenderer?.dispose();
    this.renderer.domElement.remove();
    this.orthoRenderer?.domElement.remove();
    void this.resizeObserver;
  }
}

export const SURFACE_ORDER: SurfaceId[] = ['hood', 'roof', 'left', 'right', 'front', 'rear'];
export { SURFACE_LABELS };
export type { DesignDoc };