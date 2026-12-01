import * as THREE from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';

/** 从嵌入的 GLB 启动本地查看器，可拖动、缩放及切换正交视角。 */
async function showModel() {
  const host = document.querySelector('main');
  const renderer = new THREE.WebGLRenderer({antialias:true,alpha:false});
  renderer.setPixelRatio(Math.min(devicePixelRatio,2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  host.prepend(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#eef1f2');
  const environment = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  scene.environment = environment.fromScene(room,.03).texture;
  room.dispose();
  environment.dispose();
  const bytes = Uint8Array.from(atob(document.getElementById('model').textContent.trim()), c=>c.charCodeAt(0));
  const model = (await new GLTFLoader().parseAsync(bytes.buffer,'')).scene;
  scene.add(model);
  model.traverse(node=>{ if(node.isMesh){ node.castShadow=true; node.receiveShadow=false; } });
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const camera = new THREE.OrthographicCamera(-1,1,1,-1,.01,size.length()*12);
  const orbit = new OrbitControls(camera,renderer.domElement);
  orbit.target.copy(center);
  orbit.enablePan = false;
  orbit.minZoom=.5;
  orbit.maxZoom=5;
  orbit.maxPolarAngle=Math.PI*.49;
  const sun = new THREE.DirectionalLight(0xfff7ec,2.8);
  sun.position.set(4,7,4);
  sun.castShadow=true;
  const span = size.length();
  Object.assign(sun.shadow.camera,{left:-span,right:span,top:span,bottom:-span});
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.mapSize.set(2048,2048);
  sun.shadow.normalBias=.018;
  scene.add(sun);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(span*30,span*30),
    new THREE.ShadowMaterial({opacity:.15}));
  ground.rotation.x=-Math.PI/2;
  ground.position.y=box.min.y-.004;
  ground.receiveShadow=true;
  scene.add(ground);
  const draw = () => renderer.render(scene,camera);
  orbit.addEventListener('change',draw);
  const poses = {angle:[1,.38,.73],side:[1,.001,0],top:[0,1,.0001]};
  /** 依据实际模型尺寸保持取景，正侧视方便核对轮廓。 */
  function pose(key) {
    camera.zoom=1;
    camera.position.copy(center).addScaledVector(new THREE.Vector3(...poses[key]).normalize(),span*1.8);
    orbit.target.copy(center);
    camera.updateProjectionMatrix();
    orbit.update();
    draw();
  }
  /** 配合窗口纵横比调整正交视锥，手机宽度同样能看全车身。 */
  function resize() {
    const width=host.clientWidth, height=host.clientHeight;
    const ratio=width/height;
    const half=Math.max(size.y*.95, size.z*.64/ratio, size.z*.345);
    Object.assign(camera,{left:-half*ratio,right:half*ratio,top:half,bottom:-half});
    renderer.setSize(width,height);
    camera.updateProjectionMatrix();
    draw();
  }
  for (const button of document.querySelectorAll('[data-view]')) {
    button.addEventListener('click',()=>pose(button.dataset.view));
  }
  const meta=model.getObjectByName('Vehicle')?.userData;
  const title=meta?.vehicle ? meta.vehicle.make+' '+meta.vehicle.model : model.name || '车辆模型';
  document.title=title+' · 3D';
  document.querySelector('h1').textContent=title;
  document.querySelector('#sizes').textContent = [size.z,size.x,size.y].map(n=>Math.round(n*1000)).join(' × ')+' mm';
  window.addEventListener('resize',resize);
  resize();
  pose('angle');
  document.documentElement.dataset.ready='true';
}
showModel().catch(error=>{document.querySelector('#sizes').textContent='无法显示模型：'+error.message;});
