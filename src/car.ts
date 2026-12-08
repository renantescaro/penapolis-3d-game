import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Input } from './input';

// Convenção do chassi: +X = frente, +Y = cima, +Z = direita do motorista.
const WHEELS = [
  { x: 1.35, z: 0.82, front: true },
  { x: 1.35, z: -0.82, front: true },
  { x: -1.3, z: 0.82, front: false },
  { x: -1.3, z: -0.82, front: false },
];
const WHEEL_Y = -0.15;
const WHEEL_R = 0.36;
const REST = 0.3;

const MAX_SPEED = 33; // m/s (~120 km/h)
const ENGINE = 3800; // N por roda traseira
const REVERSE = 2200;
const BRAKE = 28;
const HANDBRAKE = 60;
const MAX_STEER = 0.55;

export class Car {
  body: RAPIER.RigidBody;
  vehicle: RAPIER.DynamicRayCastVehicleController;
  mesh = new THREE.Group();
  private wheelMeshes: THREE.Object3D[] = [];
  private steer = 0;

  constructor(world: RAPIER.World, scene: THREE.Scene, pos: THREE.Vector3, yaw: number) {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    this.body = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic().setTranslation(pos.x, pos.y, pos.z).setRotation(q).setCanSleep(false).setAngularDamping(0.4),
    );
    // centro de massa baixo para o carro não capotar à toa
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(2.1, 0.4, 0.9)
        .setMassProperties(1100, { x: 0, y: -0.35, z: 0 }, { x: 405, y: 1948, z: 1691 }, { w: 1, x: 0, y: 0, z: 0 })
        .setFriction(0.2),
      this.body,
    );

    this.vehicle = world.createVehicleController(this.body);
    WHEELS.forEach((w, i) => {
      this.vehicle.addWheel({ x: w.x, y: WHEEL_Y, z: w.z }, { x: 0, y: -1, z: 0 }, { x: 0, y: 0, z: 1 }, REST, WHEEL_R);
      this.vehicle.setWheelSuspensionStiffness(i, 26);
      this.vehicle.setWheelSuspensionCompression(i, 2.2);
      this.vehicle.setWheelSuspensionRelaxation(i, 2.8);
      this.vehicle.setWheelMaxSuspensionForce(i, 1e5);
      this.vehicle.setWheelFrictionSlip(i, w.front ? 2.4 : 2.2);
    });

    this.buildMesh();
    scene.add(this.mesh);
  }

  private buildMesh() {
    // pintura metálica com verniz: reflete o céu (scene.environment)
    const paint = new THREE.MeshPhysicalMaterial({ color: '#9c1510', metalness: 0.25, roughness: 0.45, clearcoat: 1, clearcoatRoughness: 0.08 });
    const glass = new THREE.MeshStandardMaterial({ color: '#141c24', metalness: 0.9, roughness: 0.06 });
    const trim = new THREE.MeshStandardMaterial({ color: '#1c1c1e', roughness: 0.7 });
    const chrome = new THREE.MeshStandardMaterial({ color: '#d8dade', metalness: 1, roughness: 0.2 });
    const headlight = new THREE.MeshStandardMaterial({ color: '#ffffff', emissive: '#fff4d6', emissiveIntensity: 0.8 });
    const taillight = new THREE.MeshStandardMaterial({ color: '#7a0a10', emissive: '#c0101a', emissiveIntensity: 0.6 });
    const plate = new THREE.MeshLambertMaterial({ color: '#f2f2f2' });

    const add = (geo: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0) => {
      const mesh = new THREE.Mesh(geo, m);
      mesh.position.set(x, y, z);
      mesh.castShadow = true;
      this.mesh.add(mesh);
      return mesh;
    };
    const box = (w: number, h: number, d: number, m: THREE.Material, x: number, y: number, z: number) =>
      add(new THREE.BoxGeometry(w, h, d), m, x, y, z);
    // perfil lateral (x = comprimento, y = altura) extrudado na largura, com bordas arredondadas
    const extrude = (pts: [number, number][], width: number, bevel: number, m: THREE.Material) => {
      const s = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
      const depth = width - bevel * 2;
      const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 3, curveSegments: 10 });
      g.translate(0, 0, -depth / 2);
      return add(g, m);
    };

    // carroceria com caixas de roda (arcos sobre cada roda)
    const body = new THREE.Shape();
    const R = 0.46, cy = WHEEL_Y - 0.23, a0 = Math.PI + 0.28, a1 = -0.28;
    const dx = R * Math.cos(0.28), bottom = cy - R * Math.sin(0.28);
    body.moveTo(-2.2, bottom);
    body.lineTo(-1.3 - dx, bottom);
    body.absarc(-1.3, cy, R, a0, a1, true);
    body.lineTo(1.35 - dx, bottom);
    body.absarc(1.35, cy, R, a0, a1, true);
    body.lineTo(2.2, bottom);
    for (const [x, y] of [[2.3, -0.25], [2.26, 0.06], [2.05, 0.19], [0.95, 0.29], [-1.5, 0.31], [-2.15, 0.27], [-2.28, 0.0], [-2.25, -0.3]] as const)
      body.lineTo(x, y);
    body.closePath();
    const bodyDepth = 1.72;
    const bodyGeo = new THREE.ExtrudeGeometry(body, { depth: bodyDepth, bevelEnabled: true, bevelThickness: 0.06, bevelSize: 0.06, bevelSegments: 3, curveSegments: 12 });
    bodyGeo.translate(0, 0, -bodyDepth / 2);
    add(bodyGeo, paint);

    // cabine de vidro, teto e coluna central
    extrude([[0.95, 0.28], [0.25, 0.72], [-0.9, 0.72], [-1.52, 0.3]], 1.54, 0.04, glass);
    extrude([[0.28, 0.7], [-0.92, 0.7], [-0.88, 0.77], [0.2, 0.77]], 1.5, 0.03, paint);
    box(0.09, 0.4, 1.56, trim, -0.32, 0.5, 0);

    // para-choques, grade, faróis, lanternas, placa, retrovisores
    box(0.2, 0.17, 1.84, trim, 2.25, -0.34, 0);
    box(0.2, 0.17, 1.84, trim, -2.25, -0.34, 0);
    box(0.06, 0.13, 0.8, trim, 2.31, -0.07, 0);
    for (const z of [0.6, -0.6]) {
      box(0.08, 0.13, 0.42, headlight, 2.27, 0.03, z);
      box(0.08, 0.13, 0.42, taillight, -2.27, 0.1, z);
      box(0.16, 0.1, 0.2, paint, 0.82, 0.37, z * 1.6);
    }
    box(0.02, 0.12, 0.4, plate, -2.36, -0.2, 0);

    // rodas: pneu + aro com raios (os raios mostram a rotação)
    const tireGeo = new THREE.CylinderGeometry(WHEEL_R, WHEEL_R, 0.24, 24).rotateX(Math.PI / 2);
    const tireMat = new THREE.MeshStandardMaterial({ color: '#1a1a1a', roughness: 0.9 });
    const rimGeo = new THREE.CylinderGeometry(0.24, 0.24, 0.25, 20).rotateX(Math.PI / 2);
    const rimMat = new THREE.MeshStandardMaterial({ color: '#55585c', metalness: 0.8, roughness: 0.35 });
    const spokeGeo = new THREE.BoxGeometry(0.06, 0.46, 0.27);
    for (const w of WHEELS) {
      const steerPivot = new THREE.Object3D();
      const spin = new THREE.Object3D();
      const tire = new THREE.Mesh(tireGeo, tireMat);
      tire.castShadow = true;
      spin.add(tire, new THREE.Mesh(rimGeo, rimMat));
      for (let k = 0; k < 3; k++) {
        const spoke = new THREE.Mesh(spokeGeo, chrome);
        spoke.rotation.z = (k * Math.PI) / 3;
        spin.add(spoke);
      }
      steerPivot.add(spin);
      steerPivot.position.set(w.x, WHEEL_Y - REST, w.z);
      this.mesh.add(steerPivot);
      this.wheelMeshes.push(steerPivot);
    }
  }

  /** Velocidade para a frente em m/s. */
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
      else engine = ENGINE * Math.max(0, 1 - v / MAX_SPEED);
    } else if (back) {
      if (v > 0.5) brake = BRAKE;
      else engine = -REVERSE * Math.max(0, 1 + v / 12);
    } else {
      brake = 1.2; // resistência ao rolamento
    }

    for (let i = 0; i < 4; i++) {
      const w = WHEELS[i];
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
  }

  /** Desvira o carro no lugar (tecla R). */
  reset() {
    const t = this.body.translation();
    const fwd = this.forward();
    const yaw = Math.atan2(-fwd.z, fwd.x);
    this.body.setTranslation({ x: t.x, y: t.y + 1.5, z: t.z }, true);
    this.body.setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }

  /** Direção da frente do carro, projetada no plano horizontal. */
  forward(target = new THREE.Vector3()) {
    target.set(1, 0, 0).applyQuaternion(this.mesh.quaternion);
    target.y = 0;
    if (target.lengthSq() < 1e-6) target.set(1, 0, 0);
    return target.normalize();
  }
}
