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
import { Traffic, Pedestrians, type Parked } from './traffic';
import { CAR_MODELS, ModelKit, View } from './crowd';
import { Bars } from './bars';
import { Barbers } from './barbers';
import { Restaurants } from './restaurants';
import { Radio } from './radio';
import { Sfx, type CarState, type ImpactKind } from './sfx';
import { setupTouch } from './touch';
import { installCustomToneMapping } from './tonemap';
import { RoadRage } from './roadRage';
import { OnFoot, ENTER_RANGE } from './onFoot';
import { MODELS_VERSION } from './modelsVersion';
import { Garages } from './garage';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = (msg: string) => ($('loading-msg').textContent = msg);

async function main() {
  if (new URLSearchParams(location.search).has('diag')) {
    const { runDiag } = await import('./diag');
    return runDiag();
  }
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
  installCustomToneMapping();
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
  const envSky = makeSky();
  // sem o disco do sol: ele tem valores HDR enormes que estouram as texturas half-float do PMREM
  // em algumas GPUs (Samsung Xclipse) e deixavam a cidade inteira amarela
  envSky.material.uniforms.showSunDisc.value = 0;
  envScene.add(envSky);
  scene.environment = pmrem.fromScene(envScene).texture;
  scene.environmentIntensity = 0.2;

  // ---------- mundo e física ----------
  status('Carregando texturas...');
  const [textures, kit] = await Promise.all([loadTextures(renderer), ModelKit.load(`${import.meta.env.BASE_URL}models/models.bin?v=${MODELS_VERSION}`)]);

  status('Construindo a cidade...');
  await new Promise((r) => setTimeout(r, 0)); // deixa a mensagem aparecer
  const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const world = buildWorld(map, scene, physics, textures);

  const input = new Input();
  const touch = setupTouch(); // controles na tela em celular/tablet
  // modelo sorteado a cada partida (?carro=sedan|hatch|suv|pickup escolhe um)
  const wanted = CAR_MODELS.find((m) => m === new URLSearchParams(location.search).get('carro'));
  /** carro que o jogador está usando; `cars` = todos os que ele já usou (os outros ficam parados onde ficaram) */
  let car = new Car(physics, scene, world.spawn.pos, world.spawn.yaw, kit, wanted);
  const cars: Car[] = [car];
  // trânsito e pedestres com densidade pelo IBGE
  const census = new Census(map);
  const traffic = new Traffic(map, scene, physics, world.heightAt, census, kit);
  const peds = new Pedestrians(map, scene, world.heightAt, census, kit);
  peds.traffic = traffic;
  // botecos: mesas na calçada, gente bebendo e churrasqueiro
  const bars = new Bars(world.places.list, scene, physics, world.heightAt, kit);
  // barbearias: salão de portas abertas, poste listrado e o barbeiro cortando cabelo
  const barbers = new Barbers(world.places.list, scene, physics, world.heightAt, kit);
  // restaurantes, lanchonetes, pizzarias, sorveterias: abertos, com mesas na calçada e gente comendo
  const restaurants = new Restaurants(world.places.list, scene, physics, world.heightAt, kit);
  const view3d = new View();
  if (import.meta.env.DEV) {
    (window as unknown as Record<string, unknown>).__city = { get car() { return car; }, get foot() { return foot; }, get garages() { return garages; }, traffic, peds, bars, barbers, restaurants, get rage() { return rage; }, scene, camera, renderer, physics, RAPIER, get sfx() { return sfx; } };
    // atalho de depuração: __tp(x, z, yaw) teleporta o carro
    (window as unknown as Record<string, unknown>).__tp = (x: number, z: number, yaw = 0) => {
      car.body.setTranslation({ x, y: world.heightAt(x, z) + 1.2, z }, true);
      car.body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
      car.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      car.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    };
  }
  input.on('KeyR', () => { if (foot.mode === 'car') car.reset(world.heightAt); });
  // rádio: liga na primeira tecla (o navegador exige interação para tocar áudio)
  const radio = new Radio();
  // no celular só pointerup/touchend/click liberam o áudio (pointerdown de toque não vale),
  // então tenta a cada gesto até o áudio estar tocando de fato
  const unlockAudio = () => { radio.unlock(); sfx.unlock(); };
  for (const ev of ['keydown', 'pointerdown', 'pointerup', 'touchend', 'click']) addEventListener(ev, unlockAudio, { capture: true, passive: true });
  // efeitos sonoros (motor, pneus, batidas, buzina, trânsito, gritos)
  const sfx = new Sfx();
  // briga de trânsito: o motorista do carro batido pode descer para tirar satisfação (30% no soco, 10% com taco)
  const rage = new RoadRage(scene, kit, world.heightAt, car, sfx);
  traffic.onRage = (c) => rage.start(c);
  // pontos: +1 por ciclista ou motoqueiro atropelado
  let score = 0;
  const scoreEl = document.getElementById('score-n')!;
  traffic.onScore = (type) => {
    score++;
    scoreEl.textContent = String(score);
    scoreEl.parentElement!.classList.remove('pop');
    void scoreEl.parentElement!.offsetWidth; // reinicia a animação
    scoreEl.parentElement!.classList.add('pop');
    toast(type === 'moto' ? '+1 ponto: motoqueiro!' : '+1 ponto: ciclista!');
  };
  // oficinas: parar na vaga azul em frente à porta abre o menu (turbo por pontos)
  const garages = new Garages(scene, world.places.list, world.heightAt, () => car);
  garages.points = () => score;
  garages.spend = (n) => { score -= n; scoreEl.textContent = String(score); };
  const turboEl = document.getElementById('turbo')!;
  const showTurbo = () => turboEl.classList.toggle('on', car.turbo);
  garages.onTurbo = showTurbo;
  // a pé (tecla F): sai do carro e controla o personagem; F de novo perto da porta do motorista entra
  const foot = new OnFoot(scene, kit, physics, world.heightAt, car, world.ground);
  rage.foot = foot;
  /** o carro sem ninguém: freio de mão puxado */
  const PARKED = { forward: false, back: false, left: false, right: false, handbrake: true } as Input;
  /**
   * F a pé: entra no carro com a porta do motorista mais perto (até ENTER_RANGE): um dos seus ou qualquer
   * estacionado. O estacionado sai da vaga e vira um carro de verdade (física, mesma cor e lugar).
   */
  foot.pick = (x, z) => {
    let best: { d: number; car?: Car; parked?: Parked } | null = null;
    for (const c of cars) {
      const s = foot.doorSpot(c), d = Math.hypot(s.x - x, s.z - z);
      if (d < ENTER_RANGE && (!best || d < best.d)) best = { d, car: c };
    }
    for (const p of traffic.parked) {
      if (p.busy) continue;
      const s = OnFoot.doorAt(p.m, p.seat, foot.enterSide), d = Math.hypot(s.x - x, s.z - z);
      if (d < ENTER_RANGE && (!best || d < best.d)) best = { d, parked: p };
    }
    if (!best) return null;
    let next = best.car;
    if (best.parked) {
      const p = best.parked;
      if (!traffic.take(p)) return null;
      next = new Car(physics, scene, new THREE.Vector3(p.x, p.y + 1, p.z), p.yaw, kit, p.model, p.color);
      // corpo na altura certa (o modelo tem a origem no chão) e parado
      next.body.setTranslation({ x: p.x, y: p.y - next.groundY + 0.02, z: p.z }, true);
      next.sync();
      cars.push(next);
    }
    car = next!;
    rage.player = car;
    return { car, stolen: !!best.parked };
  };
  // entrou num carro roubado: o alarme dispara por 5 s
  foot.onEntered = (_c, stolen) => { if (stolen) sfx.alarm(5); };
  input.on('KeyF', () => {
    if (bigMap.open) return;
    const msg = foot.toggle();
    if (msg) toast(msg);
    if (foot.mode === 'exit') sfx.hornOn(false);
  });
  addEventListener('keydown', (e) => { if (e.code === 'KeyH' && !e.repeat && foot.mode === 'car') sfx.hornOn(true); });
  addEventListener('keyup', (e) => { if (e.code === 'KeyH') sfx.hornOn(false); });
  addEventListener('blur', () => sfx.hornOn(false));
  // ---------- batidas: eventos de contato da carroceria ----------
  const events = new RAPIER.EventQueue(true);
  const touched = new Set<number>();
  let scrape = 0; // 0..1, carroceria raspando neste quadro
  const kindOf = (h: number): ImpactKind => {
    if (traffic.isVehicle(h)) return 'metal';
    if (h === world.ground) return 'ground';
    const t = physics.getCollider(h)?.shape.type;
    if (t === RAPIER.ShapeType.Cylinder) return 'pole'; // postes, árvores, totens
    return 'wall';
  };
  /** Um passo da física; devolve a batida mais forte do passo (m/s de choque) e o que foi acertado. */
  const stepPhysics = () => {
    const pre = car.body.linvel();
    physics.step(events);
    touched.clear();
    const me = car.collider.handle;
    events.drainContactForceEvents((e) => {
      const a = e.collider1(), b = e.collider2();
      if (a === me) touched.add(b);
      else if (b === me) touched.add(a);
    });
    let best = 0, kind: ImpactKind = 'wall', rubbing = false;
    for (const h of touched) {
      const k = kindOf(h);
      // veículo do trânsito: troca de impulso com ele (ele vira destroço); a força é a velocidade de aproximação
      const closing = k === 'metal' ? traffic.impact(h, car.body, pre, Car.MASS) : 0;
      const post = car.body.linvel();
      const dv = k === 'ground' ? Math.abs(post.y - pre.y) : Math.max(closing, Math.hypot(post.x - pre.x, post.z - pre.z));
      if (k !== 'ground') rubbing = true;
      if (dv > best) { best = dv; kind = k; }
    }
    if (rubbing) {
      const v = car.body.linvel();
      scrape = Math.max(scrape, Math.min(1, Math.max(0, Math.hypot(v.x, v.z) - 1.5) / 12));
    }
    return { best, kind };
  };

  const carState = (): CarState => {
    const lv = car.body.linvel(), sp = car.speed;
    const driving = foot.mode === 'car';
    return {
      engine: driving, scrape, speed: sp, throttle: driving && (input.forward || input.back) ? 1 : 0, handbrake: driving && input.handbrake,
      brake: driving && ((input.back && sp > 0.5) || (input.forward && sp < -0.5)),
      vel: new THREE.Vector3(lv.x, lv.y, lv.z), fwd: car.forward(), pos: car.mesh.position.clone(),
    };
  };
  input.on('KeyQ', () => radio.next(-1));
  input.on('KeyE', () => radio.next(1));

  const minimap = new Minimap($('minimap') as HTMLCanvasElement, map);
  $('attribution').textContent = `${map.attribution} · Modelos 3D (Poly Pizza): Quaternius (CC0), jeremy e Poly by Google (CC-BY 3.0)`;

  // ---------- GPS ----------
  const nav = new Navigator(new RoadGraph(map));
  /** onde o jogador está: o personagem quando a pé, senão o carro */
  const walking = () => foot.mode === 'foot';
  const carPt = () => (walking() ? { x: foot.x, z: foot.z } : { x: car.mesh.position.x, z: car.mesh.position.z });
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

  // tecla P (oculta, de desenvolvimento): mostra as coordenadas de onde o jogador está; ao abrir, copia o texto
  const coordEl = document.createElement('div');
  coordEl.style.cssText = 'position:absolute;right:20px;top:50%;transform:translateY(-50%);display:none;z-index:4;'
    + 'font:600 14px/1.5 ui-monospace,monospace;background:#000c;color:#fff;padding:8px 12px;border-radius:6px;white-space:pre;user-select:text';
  document.body.appendChild(coordEl);
  const cosLat = Math.cos((map.center.lat * Math.PI) / 180);
  const coordText = () => {
    const { x, z } = carPt();
    const lat = map.center.lat - z / 110540, lon = map.center.lon + x / (111320 * cosLat);
    const rumo = ((Math.atan2(fwd.x, -fwd.z) * 180) / Math.PI + 360) % 360;
    return `x ${x.toFixed(1)}  z ${z.toFixed(1)}\n${lat.toFixed(6)}, ${lon.toFixed(6)}\nrumo ${Math.round(rumo)}°\n${world.streetAt(x, z) || '—'}`;
  };
  input.on('KeyP', () => {
    const open = coordEl.style.display === 'none';
    coordEl.style.display = open ? 'block' : 'none';
    if (open) { coordEl.textContent = coordText(); navigator.clipboard?.writeText(coordEl.textContent).catch(() => {}); }
  });

  // distância de visão fixa: 300 m (casas, árvores e marcos até 230 m; além disso só ruas e chão, na névoa)
  const VIEW_FAR = 300;
  const HOUSES = 230;
  {
    camera.far = VIEW_FAR;
    camera.updateProjectionMatrix();
    const fog = scene.fog as THREE.Fog;
    fog.near = VIEW_FAR * 0.28;
    fog.far = VIEW_FAR * 0.96; // a névoa esconde o corte do far
    sky.scale.setScalar(VIEW_FAR * 1.1); // caixa do céu dentro do alcance da câmera
    world.culler.range = HOUSES;
    localStorage.removeItem('penapolis.view'); // preferência antiga da tecla V
  }
  // gráficos fixos na qualidade média: resolução 1x e sombras de 1024
  renderer.setPixelRatio(1);
  renderer.setSize(innerWidth, innerHeight);
  renderer.shadowMap.enabled = true;
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  localStorage.removeItem('penapolis.quality'); // preferência antiga da tecla G

  function updateCamera(dt: number) {
    // a pé: câmera mais perto e mais baixa, atrás do personagem
    const onFoot = walking();
    if (onFoot) foot.forward(fwd);
    else car.forward(fwd);
    const p = onFoot ? new THREE.Vector3(foot.x, foot.y, foot.z) : car.mesh.position;
    const speedFactor = onFoot ? 0 : Math.min(1, Math.abs(car.speed) / 30);
    const dist = aerial ? 40 : onFoot ? 4.2 : 8 + speedFactor * 2.5;
    const height = aerial ? 55 : onFoot ? 2.1 : 3 + speedFactor * 0.6;
    const desired = new THREE.Vector3().copy(p).addScaledVector(fwd, -dist).add(new THREE.Vector3(0, height, 0));
    const look = new THREE.Vector3().copy(p).addScaledVector(fwd, onFoot ? 1.5 : 3).add(new THREE.Vector3(0, onFoot ? 1.4 : 1, 0));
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
      // a pé, a velocidade fica 0 para os pedestres: andar/correr não "atropela" ninguém
      const player = walking() ? { x: foot.x, z: foot.z, fx: fwd.x, fz: fwd.z, speed: 0 } : { x: cp.x, z: cp.z, fx: fwd.x, fz: fwd.z, speed: car.speed };
      view3d.from(camera);
      peds.update(dt, player, view3d);
      traffic.update(dt, player, peds.list, view3d);
      bars.update(dt, player.x, player.z, view3d);
      barbers.update(dt, player.x, player.z, view3d);
      restaurants.update(dt, player.x, player.z, view3d);
      rage.update(dt, view3d);
      foot.update(dt, input, view3d);
      garages.update(foot.mode === 'car');
      showTurbo();
      document.body.classList.toggle('onfoot', foot.mode !== 'car');
    }
    acc += dt;
    scrape = 0;
    let hit = 0, hitKind: ImpactKind = 'wall';
    while (acc >= STEP) {
      for (const c of cars) c.update(STEP, c === car && foot.mode === 'car' && !garages.isOpen ? input : PARKED);
      const h = stepPhysics();
      if (h.best > hit) { hit = h.best; hitKind = h.kind; }
      acc -= STEP;
    }
    for (const c of cars) { c.updateDoor(dt); c.sync(); }
    updateCamera(dt);
    // som da batida: a partir de ~7 km/h de choque (pouso: só os duros)
    if (hit > (hitKind === 'ground' ? 4 : 2)) sfx.impact(car.mesh.position.clone().addScaledVector(fwd, 1.5), Math.min(1, (hit - 1.5) / 14), hitKind);
    sfx.update(dt, camera, carState(), traffic, peds, false);

    const cpos = car.mesh.position;
    if (cpos.y < world.heightAt(cpos.x, cpos.z) - 20) car.reset(world.heightAt);
    const p = walking() ? new THREE.Vector3(foot.x, foot.y, foot.z) : cpos;
    world.places.update(dt, camera.position.x, camera.position.z);
    world.culler.update(camera.position.x, camera.position.z);
    if (nav.update(dt, carPt()) === 'arrived') toast('Você chegou ao destino!');
    beacon.visible = !!nav.dest;
    if (nav.dest) beacon.position.set(nav.dest.x, world.heightAt(nav.dest.x, nav.dest.z), nav.dest.z);
    if (toastTimer > 0 && (toastTimer -= dt) <= 0) $('toast').style.opacity = '0';

    frames++;
    hudTimer -= dt;
    if (hudTimer <= 0) {
      hudTimer = 0.25;
      speedEl.textContent = `${Math.round(Math.abs(walking() ? foot.speed : car.speed) * 3.6)}`;
      const nowT = performance.now();
      if (nowT - fpsClock > 1000) { fpsEl.textContent = `${Math.round((frames * 1000) / (nowT - fpsClock))} FPS · ${renderer.info.render.calls} draws`; frames = 0; fpsClock = nowT; }
      streetEl.textContent = world.streetAt(p.x, p.z) || '—';
      if (coordEl.style.display !== 'none') coordEl.textContent = coordText();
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
