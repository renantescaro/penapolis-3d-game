import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { Sky } from 'three/addons/objects/Sky.js';
import './style.css';
import type { MapData } from './mapTypes';
import { buildWorld } from './world';
import { loadTextures } from './textures';
import { Car } from './car';
import { Input } from './input';
import { Minimap, PX_PER_M } from './minimap';
import { RoadGraph } from './roadGraph';
import { Navigator } from './navigation';
import { BigMap } from './bigMap';
import { Census } from './census';
import { Traffic, Pedestrians } from './traffic';
import { Radio } from './radio';
import { Sfx, type CarState } from './sfx';
import { setupTouch } from './touch';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = (msg: string) => ($('loading-msg').textContent = msg);

async function main() {
  status('Carregando física...');
  await RAPIER.init();

  status('Baixando mapa de Penápolis...');
  const map: MapData = await (await fetch(`${import.meta.env.BASE_URL}map/penapolis.json`)).json();

  // ---------- renderização ----------
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  renderer.setSize(innerWidth, innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  // Tone mapping "Neutral" (Khronos PBR Neutral) reescrito sem desvios e protegido contra NaN/divisão por zero:
  // a versão do three deixava tudo que é iluminado pelo sol amarelo puro em algumas GPUs de celular
  // (ex.: Samsung Xclipse, Galaxy S25 FE). ?tm=none|aces|neutral troca, para diagnóstico.
  const CUSTOM_TM_STUB = 'vec3 CustomToneMapping( vec3 color ) { return color; }';
  if (!THREE.ShaderChunk.tonemapping_pars_fragment.includes(CUSTOM_TM_STUB)) console.warn('tone mapping: trecho do three mudou, usando o padrão');
  THREE.ShaderChunk.tonemapping_pars_fragment = THREE.ShaderChunk.tonemapping_pars_fragment.replace(
    CUSTOM_TM_STUB,
    `vec3 CustomToneMapping( vec3 color ) {
      const float S = 0.76;
      const float D = 0.15;
      vec3 c = max( color * toneMappingExposure, vec3( 0.0 ) );
      float x = min( c.r, min( c.g, c.b ) );
      float offset = mix( x - 6.25 * x * x, 0.04, step( 0.08, x ) );
      c -= offset;
      float peak = max( max( c.r, max( c.g, c.b ) ), 1e-4 );
      float d = 1.0 - S;
      float newPeak = 1.0 - d * d / max( peak + d - S, 1e-4 );
      float g = 1.0 - 1.0 / ( D * max( peak - newPeak, 0.0 ) + 1.0 );
      vec3 compressed = mix( c * ( newPeak / peak ), vec3( newPeak ), g );
      return clamp( mix( c, compressed, step( S, peak ) ), 0.0, 1.0 );
    }`,
  );
  const tmParam = new URLSearchParams(location.search).get('tm');
  renderer.toneMapping =
    tmParam === 'none' ? THREE.NoToneMapping
    : tmParam === 'aces' ? THREE.ACESFilmicToneMapping
    : tmParam === 'neutral' ? THREE.NeutralToneMapping
    : THREE.CustomToneMapping;
  document.body.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const haze = new THREE.Color('#c3d3e0'); // cor do horizonte, usada na névoa
  scene.background = haze;
  scene.fog = new THREE.Fog(haze, 160, 820);

  const camera = new THREE.PerspectiveCamera(65, innerWidth / innerHeight, 0.3, 850);
  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
  });

  scene.add(new THREE.HemisphereLight('#cfe2ff', '#5b4a30', 0.55));
  const sun = new THREE.DirectionalLight('#fff0d2', 2.6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -70, right: 70, top: 70, bottom: -70, near: 1, far: 400 });
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.4;
  scene.add(sun, sun.target);
  const SUN_DIR = new THREE.Vector3(-0.55, 0.85, 0.4).normalize();

  // céu atmosférico (espalhamento de Rayleigh/Mie) que acompanha a câmera
  const makeSky = () => {
    const s = new Sky();
    s.scale.setScalar(1000);
    const u = s.material.uniforms;
    u.turbidity.value = 3.5;
    u.rayleigh.value = 1.1;
    u.mieCoefficient.value = 0.004;
    u.mieDirectionalG.value = 0.85;
    u.sunPosition.value.copy(SUN_DIR);
    return s;
  };
  const sky = makeSky();
  scene.add(sky);
  renderer.toneMappingExposure = 0.9;
  // o mesmo céu vira mapa de ambiente: reflexos na pintura e nos vidros do carro
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.add(makeSky());
  scene.environment = pmrem.fromScene(envScene).texture;
  scene.environmentIntensity = 0.2;

  // ---------- mundo e física ----------
  status('Carregando texturas...');
  const textures = await loadTextures(renderer);

  status('Construindo a cidade...');
  await new Promise((r) => setTimeout(r, 0)); // deixa a mensagem aparecer
  const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const world = buildWorld(map, scene, physics, textures);

  const input = new Input();
  const touch = setupTouch(); // controles na tela em celular/tablet
  const car = new Car(physics, scene, world.spawn.pos, world.spawn.yaw);
  // trânsito e pedestres com densidade pelo IBGE
  const census = new Census(map);
  const traffic = new Traffic(map, scene, physics, world.heightAt, census);
  const peds = new Pedestrians(map, scene, world.heightAt, census);
  if (import.meta.env.DEV) {
    (window as unknown as Record<string, unknown>).__city = { traffic, peds, scene, camera, renderer, get sfx() { return sfx; } };
    // atalho de depuração: __tp(x, z, yaw) teleporta o carro
    (window as unknown as Record<string, unknown>).__tp = (x: number, z: number, yaw = 0) => {
      car.body.setTranslation({ x, y: world.heightAt(x, z) + 1.2, z }, true);
      car.body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
      car.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      car.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    };
  }
  input.on('KeyR', () => car.reset());
  // rádio: liga na primeira tecla (o navegador exige interação para tocar áudio)
  const radio = new Radio();
  const unlockAudio = () => { radio.unlock(); sfx.unlock(); };
  addEventListener('keydown', unlockAudio, { once: true });
  addEventListener('pointerdown', unlockAudio, { once: true });
  // efeitos sonoros (motor, pneus, batidas, buzina, trânsito, gritos)
  const sfx = new Sfx();
  addEventListener('keydown', (e) => { if (e.code === 'KeyH' && !e.repeat) sfx.hornOn(true); });
  addEventListener('keyup', (e) => { if (e.code === 'KeyH') sfx.hornOn(false); });
  addEventListener('blur', () => sfx.hornOn(false));
  const carState = (): CarState => {
    const lv = car.body.linvel(), sp = car.speed;
    return {
      speed: sp, throttle: input.forward || input.back ? 1 : 0, handbrake: input.handbrake,
      brake: (input.back && sp > 0.5) || (input.forward && sp < -0.5),
      vel: new THREE.Vector3(lv.x, lv.y, lv.z), fwd: car.forward(), pos: car.mesh.position.clone(),
    };
  };
  input.on('KeyQ', () => radio.next(-1));
  input.on('KeyE', () => radio.next(1));

  const minimap = new Minimap($('minimap') as HTMLCanvasElement, map);
  $('attribution').textContent = map.attribution;

  // ---------- GPS ----------
  const nav = new Navigator(new RoadGraph(map));
  const carPt = () => ({ x: car.mesh.position.x, z: car.mesh.position.z });
  const beacon = new THREE.Mesh(
    new THREE.CylinderGeometry(1.6, 1.6, 80, 20, 1, true).translate(0, 40, 0),
    new THREE.MeshBasicMaterial({ color: '#c04dff', transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide, fog: false }),
  );
  beacon.visible = false;
  scene.add(beacon);
  const navEl = $('nav');
  let toastTimer = 0;
  const toast = (msg: string) => {
    $('toast').textContent = msg;
    $('toast').style.opacity = '1';
    toastTimer = 3;
  };
  const bigMap = new BigMap(
    minimap.off, PX_PER_M, map.radius, world.streetAt,
    (x, z) => {
      if (!nav.setDestination(x, z, carPt())) return toast('Nenhuma rua perto desse ponto');
      if (!nav.route) toast('Não encontrei um caminho até lá');
    },
    () => nav.clear(),
  );
  input.on('KeyM', () => { bigMap.toggle(carPt()); radio.duck(bigMap.open); });
  input.on('Escape', () => { if (bigMap.open) bigMap.toggle(carPt()); radio.duck(bigMap.open); });
  $('loading').remove();

  // ---------- câmera de perseguição ----------
  const camPos = new THREE.Vector3();
  const camLook = new THREE.Vector3();
  const fwd = new THREE.Vector3();
  let camInit = false;
  let aerial = false; // tecla C: câmera aérea para ver o mapa
  input.on('KeyC', () => (aerial = !aerial));

  // distância de visão (V alterna): menos distância = menos coisa desenhada = mais FPS
  const VIEW = [
    { name: 'curta', far: 300 },
    { name: 'média', far: 450 },
    { name: 'longa', far: 850 },
  ];
  let view = Math.max(0, Math.min(VIEW.length - 1, Number(localStorage.getItem('penapolis.view') ?? (touch ? 0 : 1))));
  const applyView = () => {
    const far = VIEW[view].far;
    camera.far = far;
    camera.updateProjectionMatrix();
    const fog = scene.fog as THREE.Fog;
    fog.near = far * 0.28;
    fog.far = far * 0.96; // a névoa esconde o corte do far
    sky.scale.setScalar(far * 1.1); // caixa do céu dentro do alcance da câmera
    localStorage.setItem('penapolis.view', String(view));
  };
  applyView();
  // qualidade gráfica (G alterna): resolução e sombras pesam mais que tudo em GPU integrada
  const QUALITY = [
    { name: 'baixa', pr: 0.75, shadow: 0 },
    { name: 'média', pr: 1, shadow: 1024 },
    { name: 'alta', pr: Math.min(devicePixelRatio, 1.5), shadow: 2048 },
  ];
  const gpuName = (() => {
    const gl = renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : '';
  })();
  const integrated = /intel|uhd|iris|mali|adreno|powervr|apple|swiftshader|llvmpipe/i.test(gpuName);
  let quality = Number(localStorage.getItem('penapolis.quality') ?? (touch ? 0 : integrated ? 1 : 2));
  quality = Math.max(0, Math.min(QUALITY.length - 1, quality));
  const applyQuality = () => {
    const q = QUALITY[quality];
    renderer.setPixelRatio(q.pr);
    renderer.setSize(innerWidth, innerHeight);
    const shadows = q.shadow > 0;
    if (renderer.shadowMap.enabled !== shadows) {
      renderer.shadowMap.enabled = shadows;
      scene.traverse((o) => { const m = (o as THREE.Mesh).material; if (m) for (const x of Array.isArray(m) ? m : [m]) x.needsUpdate = true; });
    }
    sun.castShadow = shadows;
    if (shadows && sun.shadow.mapSize.x !== q.shadow) {
      sun.shadow.mapSize.set(q.shadow, q.shadow);
      sun.shadow.map?.dispose();
      (sun.shadow as { map: THREE.WebGLRenderTarget | null }).map = null;
    }
    localStorage.setItem('penapolis.quality', String(quality));
  };
  applyQuality();
  input.on('KeyG', () => {
    quality = (quality + 1) % QUALITY.length;
    applyQuality();
    toast(`Gráficos: ${QUALITY[quality].name}`);
  });

  input.on('KeyV', () => {
    view = (view + 1) % VIEW.length;
    applyView();
    toast(`Distância de visão: ${VIEW[view].name} (${VIEW[view].far} m)`);
  });
  function updateCamera(dt: number) {
    car.forward(fwd);
    const p = car.mesh.position;
    const speedFactor = Math.min(1, Math.abs(car.speed) / 30);
    const dist = aerial ? 40 : 8 + speedFactor * 2.5;
    const height = aerial ? 55 : 3 + speedFactor * 0.6;
    const desired = new THREE.Vector3().copy(p).addScaledVector(fwd, -dist).add(new THREE.Vector3(0, height, 0));
    const look = new THREE.Vector3().copy(p).addScaledVector(fwd, 3).add(new THREE.Vector3(0, 1, 0));
    if (!camInit) { camPos.copy(desired); camLook.copy(look); camInit = true; }
    camPos.lerp(desired, 1 - Math.exp(-dt * 5));
    camLook.lerp(look, 1 - Math.exp(-dt * 10));
    camera.position.copy(camPos);
    sky.position.copy(camPos);
    camera.lookAt(camLook);
    camera.fov = 65 + speedFactor * 10;
    camera.updateProjectionMatrix();

    sun.target.position.copy(p);
    sun.position.copy(p).addScaledVector(SUN_DIR, 200);
  }

  // ---------- loop ----------
  const STEP = 1 / 60;
  physics.timestep = STEP;
  let acc = 0;
  let last = performance.now();
  let hudTimer = 0;
  let frames = 0, fpsClock = performance.now();
  const fpsEl = $('fps');
  const speedEl = $('speed');
  const streetEl = $('street');

  renderer.setAnimationLoop((now) => {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (bigMap.open) {
      // jogo pausado enquanto o mapa está aberto
      bigMap.draw({ car: carPt(), heading: { x: fwd.x, z: fwd.z }, route: nav.remaining(carPt()), dest: nav.dest });
      sfx.update(dt, camera, { ...carState(), throttle: 0 }, traffic, peds, true);
      return;
    }
    {
      const cp = car.body.translation(); // (a malha só é sincronizada depois do primeiro passo)
      const player = { x: cp.x, z: cp.z, fx: fwd.x, fz: fwd.z, speed: car.speed };
      peds.update(dt, player);
      traffic.update(dt, player, peds.list);
    }
    acc += dt;
    while (acc >= STEP) {
      car.update(STEP, input);
      physics.step();
      acc -= STEP;
    }
    car.sync();
    updateCamera(dt);
    sfx.update(dt, camera, carState(), traffic, peds, false);

    const p = car.mesh.position;
    if (p.y < world.heightAt(p.x, p.z) - 20) car.reset();
    world.places.update(dt, camera.position.x, camera.position.z);
    if (nav.update(dt, carPt()) === 'arrived') toast('Você chegou ao destino!');
    beacon.visible = !!nav.dest;
    if (nav.dest) beacon.position.set(nav.dest.x, world.heightAt(nav.dest.x, nav.dest.z), nav.dest.z);
    if (toastTimer > 0 && (toastTimer -= dt) <= 0) $('toast').style.opacity = '0';

    frames++;
    hudTimer -= dt;
    if (hudTimer <= 0) {
      hudTimer = 0.25;
      speedEl.textContent = `${Math.round(Math.abs(car.speed) * 3.6)}`;
      const nowT = performance.now();
      if (nowT - fpsClock > 1000) { fpsEl.textContent = `${Math.round((frames * 1000) / (nowT - fpsClock))} FPS · ${renderer.info.render.calls} draws`; frames = 0; fpsClock = nowT; }
      streetEl.textContent = world.streetAt(p.x, p.z) || '—';
      if (nav.dest) {
        const d = nav.remainingDistance(carPt());
        navEl.textContent = nav.route ? `Destino · ${d >= 1000 ? (d / 1000).toFixed(1).replace('.', ',') + ' km' : Math.round(d / 10) * 10 + ' m'}` : 'Recalculando rota...';
        navEl.style.display = 'block';
      } else navEl.style.display = 'none';
    }
    minimap.draw(p.x, p.z, fwd.x, fwd.z, nav.remaining(carPt()), nav.dest);
    renderer.render(scene, camera);
  });
}

main().catch((err) => {
  console.error(err);
  status('Erro ao iniciar: ' + err.message);
});
