import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Input } from './input';
import { CAR_MODELS, carParts, type CarModel, type ModelKit } from './crowd';

// Convenção do chassi: +X = frente, +Y = cima, +Z = direita do motorista.
const WHEEL_Y = -0.15;
const REST = 0.3;
/** comprimento da suspensão com o carro parado (o peso comprime ~9 cm) */
const SETTLED = 0.206;

interface Wheel { x: number; z: number; front: boolean }

const MAX_SPEED = 33; // m/s (~120 km/h)
const ENGINE = 3800; // N por roda traseira
/** com turbo (comprado na oficina): até ~200 km/h e mais força */
const TURBO_SPEED = 55.6; // 200 km/h
const TURBO_ENGINE = 6200;
const REVERSE = 2200;
const BRAKE = 28;
const HANDBRAKE = 60;
const MAX_STEER = 0.55;

export class Car {
  /** massa do carro do jogador (kg) */
  static readonly MASS = 1100;
  body: RAPIER.RigidBody;
  /** colisor da carroceria: gera eventos de contato (batidas) */
  collider: RAPIER.Collider;
  vehicle: RAPIER.DynamicRayCastVehicleController;
  mesh = new THREE.Group();
  private wheelMeshes: THREE.Object3D[] = [];
  /** modelo sorteado nesta partida */
  readonly model: CarModel;
  readonly len: number;
  readonly wid: number;
  private readonly wheels: Wheel[];
  private readonly wheelR: number;
  private steer = 0;
  /** porta do motorista: pivô na dobradiça, abertura atual (0..1) e alvo */
  private doorPivot: THREE.Object3D | null = null;
  private doorAngle = 0;
  door = 0;
  doorTo = 0;
  /** altura do chão do modelo, vista do centro do chassi (o modelo tem a origem no chão) */
  readonly groundY: number;
  /** banco do motorista no espaço do modelo (para a animação de entrar e sair) */
  readonly seat: THREE.Vector3;
  private lastReset = -Infinity;
  private readonly world: RAPIER.World;

  constructor(world: RAPIER.World, scene: THREE.Scene, pos: THREE.Vector3, yaw: number, kit: ModelKit, model: CarModel = CAR_MODELS[Math.floor(Math.random() * CAR_MODELS.length)], private paint = '#9c1510') {
    this.world = world;
    const meta = kit.models[model];
    this.model = model;
    this.len = meta.len;
    this.wid = meta.wid;
    this.wheelR = meta.wheelR!;
    this.groundY = WHEEL_Y - SETTLED - this.wheelR;
    const door = meta.door!;
    // mesma conta dos carros estacionados (traffic.ts): o banco acompanha a altura do teto
    this.seat = new THREE.Vector3((door[0] + door[1]) / 2 - 0.12, Math.max(-0.14, meta.hei - 1.36), -0.38);
    this.wheels = this.buildMesh(kit);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    this.body = world.createRigidBody(
      // CCD: em alta velocidade o carro não atravessa poste, muro ou outro carro entre dois passos da física
      RAPIER.RigidBodyDesc.dynamic().setTranslation(pos.x, pos.y, pos.z).setRotation(q).setCanSleep(false).setAngularDamping(0.4).setCcdEnabled(true),
    );
    // centro de massa baixo para o carro não capotar à toa; fundo a ~32 cm do chão, para subir a guia
    const bottom = -(this.wheelR + 0.04), top = 0.4, cy = (top + bottom) / 2;
    this.collider = world.createCollider(
      RAPIER.ColliderDesc.cuboid(this.len / 2, (top - bottom) / 2, Math.min(0.95, this.wid / 2))
        .setTranslation(0, cy, 0)
        .setMassProperties(Car.MASS, { x: 0, y: -0.35 - cy, z: 0 }, { x: 405, y: 1948, z: 1691 }, { w: 1, x: 0, y: 0, z: 0 })
        .setFriction(0.2)
        .setRestitution(0.15) // devolve um pouco do choque: bate e volta, em vez de grudar
        .setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS),
      this.body,
    );

    this.vehicle = world.createVehicleController(this.body);
    this.wheels.forEach((w, i) => {
      this.vehicle.addWheel({ x: w.x, y: WHEEL_Y, z: w.z }, { x: 0, y: -1, z: 0 }, { x: 0, y: 0, z: 1 }, REST, this.wheelR);
      this.vehicle.setWheelSuspensionStiffness(i, 26);
      this.vehicle.setWheelSuspensionCompression(i, 2.2);
      this.vehicle.setWheelSuspensionRelaxation(i, 2.8);
      this.vehicle.setWheelMaxSuspensionForce(i, 1e5);
      this.vehicle.setWheelFrictionSlip(i, w.front ? 2.4 : 2.2);
    });

    scene.add(this.mesh);
  }

  /** Monta o carro com as peças do modelo e devolve a posição das rodas. */
  private buildMesh(kit: ModelKit): Wheel[] {
    // pintura metálica com verniz: reflete o céu (scene.environment)
    const looks = {
      paint: new THREE.MeshPhysicalMaterial({ color: this.paint, metalness: 0.25, roughness: 0.45, clearcoat: 1, clearcoatRoughness: 0.08 }),
      glass: new THREE.MeshStandardMaterial({ color: '#141c24', metalness: 0.9, roughness: 0.06 }),
      trim: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 }),
    };
    const ground = WHEEL_Y - SETTLED - this.wheelR; // chão do modelo, visto do centro do chassi
    // porta do motorista: gira em torno da dobradiça como nos carros do trânsito (ver PARS_VEHICLE em crowd.ts)
    const bonesAll = kit.models[this.model].bones!;
    const db = bonesAll.findIndex((b) => b.door);
    if (db >= 0) {
      this.doorPivot = new THREE.Object3D();
      this.doorPivot.position.set(bonesAll[db].sx, ground, bonesAll[db].p[2]);
      this.doorAngle = 1.1 * bonesAll[db].door!;
      this.mesh.add(this.doorPivot);
    }
    const hubs = new Map<string, { w: Wheel; spin: THREE.Object3D; steer: THREE.Object3D }>();
    const bones = kit.models[this.model].bones!;
    const parts = carParts(kit, this.model);
    for (const p of parts) {
      const mesh = new THREE.Mesh(p.geo, looks[p.look]);
      mesh.castShadow = true;
      if (p.bone === 0 || p.bone > 3) { // carroceria e porta
        if (this.doorPivot && bones[p.bone]?.door) {
          mesh.position.set(-this.doorPivot.position.x, 0, -this.doorPivot.position.z);
          this.doorPivot.add(mesh);
        } else {
          mesh.position.y = ground;
          this.mesh.add(mesh);
        }
        continue;
      }
      const key = `${p.bone}:${p.right}`;
      let h = hubs.get(key);
      if (!h) {
        const box = new THREE.Box3();
        for (const q of parts) if (q.bone === p.bone && q.right === p.right) box.union(q.geo.boundingBox!);
        h = { w: { x: bones[p.bone].p[0], z: (box.min.z + box.max.z) / 2, front: p.bone !== 1 }, spin: new THREE.Object3D(), steer: new THREE.Object3D() };
        h.steer.add(h.spin);
        h.steer.position.set(h.w.x, WHEEL_Y - SETTLED, h.w.z);
        this.mesh.add(h.steer);
        hubs.set(key, h);
      }
      mesh.geometry.translate(-h.w.x, -bones[p.bone].p[1], -h.w.z);
      h.spin.add(mesh);
    }
    const list = [...hubs.values()].sort((a, b) => Number(b.w.front) - Number(a.w.front) || b.w.z - a.w.z);
    this.wheelMeshes = list.map((h) => h.steer);
    return list.map((h) => h.w);
  }

  /** Velocidade para a frente em m/s. */
  /** turbo instalado na oficina (vale para este carro) */
  turbo = false;

  get speed() {
    return this.vehicle.currentVehicleSpeed();
  }

  update(dt: number, input: Input) {
    const v = this.speed;
    const throttle = input.forward ? 1 : 0;
    const back = input.back ? 1 : 0;

    // esterço suave, menor em alta velocidade
    const target = (input.left ? 1 : 0) - (input.right ? 1 : 0);
    const maxSteer = MAX_STEER / (1 + Math.abs(v) / 14);
    this.steer += (target * maxSteer - this.steer) * Math.min(1, dt * 6);

    let engine = 0;
    let brake = 0;
    if (throttle) {
      if (v < -0.5) brake = BRAKE;
      else engine = this.turbo ? TURBO_ENGINE * Math.max(0, 1 - v / TURBO_SPEED) : ENGINE * Math.max(0, 1 - v / MAX_SPEED);
    } else if (back) {
      if (v > 0.5) brake = BRAKE;
      else engine = -REVERSE * Math.max(0, 1 + v / 12);
    } else {
      brake = 1.2; // resistência ao rolamento
    }

    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      this.vehicle.setWheelSteering(i, w.front ? this.steer : 0);
      this.vehicle.setWheelEngineForce(i, w.front ? 0 : engine);
      const hb = input.handbrake && !w.front;
      this.vehicle.setWheelBrake(i, hb ? HANDBRAKE : brake);
      this.vehicle.setWheelFrictionSlip(i, hb ? 0.9 : w.front ? 2.4 : 2.2);
    }
    this.vehicle.updateVehicle(dt);
  }

  /** Copia o estado da física para os objetos 3D. */
  sync() {
    const t = this.body.translation();
    const r = this.body.rotation();
    this.mesh.position.set(t.x, t.y, t.z);
    this.mesh.quaternion.set(r.x, r.y, r.z, r.w);
    for (let i = 0; i < 4; i++) {
      const pivot = this.wheelMeshes[i];
      const len = this.vehicle.wheelSuspensionLength(i) ?? REST;
      pivot.position.y = WHEEL_Y - len;
      pivot.rotation.y = this.vehicle.wheelSteering(i) ?? 0;
      pivot.children[0].rotation.z = -(this.vehicle.wheelRotation(i) ?? 0);
    }
    if (this.doorPivot) this.doorPivot.rotation.y = this.door * this.doorAngle;
  }

  /** Anda a porta do motorista em direção a `doorTo`. */
  updateDoor(dt: number) {
    this.door += Math.sign(this.doorTo - this.door) * Math.min(Math.abs(this.doorTo - this.door), dt * 2.5);
  }

  /** Matriz do modelo (origem no chão, embaixo do centro), para posicionar quem entra ou sai. */
  modelMatrix(target = new THREE.Matrix4()) {
    this.mesh.updateMatrixWorld();
    return target.multiplyMatrices(this.mesh.matrixWorld, new THREE.Matrix4().makeTranslation(0, this.groundY, 0));
  }

  /**
   * Desvira o carro (tecla R). A altura vem do chão, não da posição atual: apertar várias vezes não faz o carro subir.
   * Se o lugar for inclinado, um buraco (canal) ou tiver algo em cima do chão, procura um ponto bom mais à frente.
   * Devolve false se ignorou o pedido (apertado de novo logo em seguida).
   */
  reset(heightAt: (x: number, z: number) => number) {
    const now = performance.now();
    if (now - this.lastReset < 1000) return false;
    this.lastReset = now;
    const t = this.body.translation();
    const fwd = this.forward();
    const yaw = Math.atan2(-fwd.z, fwd.x);
    const sx = -fwd.z, sz = fwd.x; // lateral
    const hl = this.len / 2 + 0.3, hw = this.wid / 2 + 0.3;

    /** chão sob o carro em (x, z), ou null se o lugar não serve */
    const spot = (x: number, z: number) => {
      const h = heightAt(x, z);
      // inclinação: desnível entre os cantos do carro
      let lo = h, hi = h;
      for (const [a, b] of [[hl, hw], [hl, -hw], [-hl, hw], [-hl, -hw], [hl, 0], [-hl, 0]]) {
        const g = heightAt(x + fwd.x * a + sx * b, z + fwd.z * a + sz * b);
        lo = Math.min(lo, g);
        hi = Math.max(hi, g);
      }
      if (hi - lo > 0.6) return null; // ~13% no comprimento do carro
      // buraco: o chão em volta (5 m) é bem mais alto que aqui
      let ring = -Infinity;
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        ring = Math.max(ring, heightAt(x + Math.cos(a) * 5, z + Math.sin(a) * 5));
      }
      if (ring - hi > 0.7) return null;
      // algo em cima do chão (prédio, muro, poste, árvore): raio de cima para baixo bate antes do chão
      for (const [a, b] of [[0, 0], [hl, hw], [hl, -hw], [-hl, hw], [-hl, -hw]]) {
        const px = x + fwd.x * a + sx * b, pz = z + fwd.z * a + sz * b;
        const top = hi + 15;
        const hit = this.world.castRay(new RAPIER.Ray({ x: px, y: top, z: pz }, { x: 0, y: -1, z: 0 }), 30, true, undefined, undefined, undefined, this.body);
        if (hit && top - hit.timeOfImpact > heightAt(px, pz) + 0.4) return null;
      }
      return hi;
    };

    // tenta aqui e, se não der, a cada 2 m para a frente (até 40 m)
    let x = t.x, z = t.z, ground: number | null = null;
    for (let d = 0; d <= 40 && ground === null; d += 2) {
      const cx = t.x + fwd.x * d, cz = t.z + fwd.z * d;
      ground = spot(cx, cz);
      if (ground !== null) { x = cx; z = cz; }
    }
    if (ground === null) ground = heightAt(x, z); // nenhum lugar bom: desvira onde está, apoiado no chão

    this.body.setTranslation({ x, y: ground + 1.0, z }, true);
    this.body.setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    return true;
  }

  /** Direção da frente do carro, projetada no plano horizontal. */
  forward(target = new THREE.Vector3()) {
    target.set(1, 0, 0).applyQuaternion(this.mesh.quaternion);
    target.y = 0;
    if (target.lengthSq() < 1e-6) target.set(1, 0, 0);
    return target.normalize();
  }
}
