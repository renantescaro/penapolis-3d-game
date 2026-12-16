import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { Herd, Player3D, type ModelKit, type View } from './crowd';
import type { Car } from './car';
import type { Input } from './input';

type H = (x: number, z: number) => number;
/** dirigindo, saindo do carro, a pé ou entrando no carro */
export type Mode = 'car' | 'exit' | 'foot' | 'enter';

const WALK = 1.7, RUN = 5.2, BACK = 1.1; // m/s
const TURN = 2.8; // rad/s
/** quanto a pessoa fica atrás do banco antes de entrar (igual aos pedestres que pegam carro) */
const STAND_BACK = 0.35;
/** distância máxima até a porta do motorista para conseguir entrar (m), no seu carro ou num estacionado */
export const ENTER_RANGE = 3.2;
const CAPSULE = { r: 0.3, half: 0.55 }, LIFT = 0.1; // cápsula da física, um pouco acima do chão

/**
 * O jogador a pé: sai e entra no carro com a animação de entrar no carro (de trás para a frente para sair),
 * anda com W/S, vira com A/D e corre segurando Espaço (botão CORRER no celular). A física usa o controlador de personagem do Rapier:
 * não atravessa prédios, muros, postes, árvores nem carros.
 */
export class OnFoot {
  mode: Mode = 'car';
  x = 0; z = 0; y = 0; yaw = 0;
  /** velocidade (m/s) para o HUD e para quem precisa saber se o jogador está andando */
  speed = 0;
  private herd: Herd;
  private anim: Player3D;
  private body: RAPIER.RigidBody;
  private collider: RAPIER.Collider;
  private ctrl: RAPIER.KinematicCharacterController;
  /** progresso da animação de entrar/sair (0 = do lado de fora, 1 = sentado) e espera da porta */
  private t = 0;
  private wait = 0;
  /** caído por um soco/tacada: tempo restante no chão */
  private down = 0;
  private downT = 0;
  private readonly m4 = new THREE.Matrix4();
  private readonly m5 = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly one = new THREE.Vector3(1, 1, 1);
  private readonly pos = new THREE.Vector3();
  /** o carro que está sendo pego foi roubado (estava estacionado)? */
  private stolen = false;
  /**
   * Escolhe o carro para entrar a partir de (x, z): o mais perto com a porta do motorista ao alcance
   * (um dos seus ou um estacionado, que vira carro do jogador). null = nenhum.
   */
  pick: ((x: number, z: number) => { car: Car; stolen: boolean } | null) | null = null;
  /** terminou de entrar e sentar */
  onEntered: ((car: Car, stolen: boolean) => void) | null = null;

  constructor(scene: THREE.Scene, kit: ModelKit, private physics: RAPIER.World, private H: H, public car: Car, private ground: number) {
    this.herd = new Herd(scene, kit, 'man', 1);
    this.herd.setColors(0, { shirt: new THREE.Color('#2f5d9e'), pants: new THREE.Color('#2b2b30'), skin: new THREE.Color('#c58c64'), hair: new THREE.Color('#2a1d14') });
    this.anim = new Player3D(this.herd.meta, 0);
    this.body = physics.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, -600, 0));
    this.collider = physics.createCollider(RAPIER.ColliderDesc.capsule(CAPSULE.half, CAPSULE.r), this.body);
    this.ctrl = physics.createCharacterController(0.02);
    this.ctrl.setSlideEnabled(true);
  }

  private get clips() { return this.herd.meta.clips!; }
  get onFoot() { return this.mode !== 'car'; }
  /** distância lateral entre o banco e onde a animação de entrar começa */
  get enterSide() { return this.clips.enter.side!; }

  /** Ponto do lado de fora da porta do motorista (onde a animação de entrar começa) e para onde a pessoa olha. */
  doorSpot(car = this.car) {
    return OnFoot.doorAt(car.modelMatrix(this.m5), car.seat, this.enterSide);
  }

  /** O mesmo ponto para qualquer carro, dada a matriz do modelo (origem no chão) e o banco do motorista. */
  static doorAt(m: THREE.Matrix4, seat: THREE.Vector3, side: number) {
    const p = new THREE.Vector3(seat.x - STAND_BACK, 0, seat.z - side).applyMatrix4(m);
    const into = new THREE.Vector3(0, 0, 1).transformDirection(m); // de frente para a porta
    return { x: p.x, z: p.z, yaw: Math.atan2(-into.z, into.x) };
  }

  /** Tecla F. Devolve uma mensagem quando não dá (para o aviso na tela). */
  toggle(): string | null {
    if (this.mode === 'car') {
      const v = this.car.body.linvel();
      if (Math.hypot(v.x, v.z) > 2) return 'Pare o carro para sair';
      this.mode = 'exit';
      this.t = 1;
      this.wait = 0;
      this.car.doorTo = 1;
      this.anim.cut('enter');
      return null;
    }
    if (this.mode === 'foot' && this.down <= 0) {
      const got = this.pick?.(this.x, this.z);
      if (!got) return null; // nenhum carro perto: a tecla não faz nada
      this.car = got.car;
      this.stolen = got.stolen;
      this.mode = 'enter';
      this.t = 0;
      this.wait = 0;
      this.car.doorTo = 1;
      return null;
    }
    return null;
  }

  /** Levou um soco ou uma tacada: cai e levanta depois. (nx, nz) = direção do golpe. */
  hit(nx: number, nz: number, strength: number) {
    if (this.mode !== 'foot' || this.down > 0) return;
    this.down = 1.6 + strength * 1.6;
    this.downT = 0;
    this.anim.cut('fall');
    this.move(nx * (0.4 + strength * 0.8), nz * (0.4 + strength * 0.8));
  }

  /** Move a cápsula com colisão (sem passar por prédios, postes, carros). */
  private move(dx: number, dz: number) {
    const g = this.H(this.x, this.z);
    this.body.setTranslation({ x: this.x, y: g + CAPSULE.half + CAPSULE.r + LIFT, z: this.z }, true);
    // o chão (relevo) não conta: a altura vem de H, a cápsula fica um pouco acima dele
    this.ctrl.computeColliderMovement(this.collider, { x: dx, y: 0, z: dz }, undefined, undefined, (c) => c.handle !== this.ground);
    const m = this.ctrl.computedMovement();
    this.x += m.x;
    this.z += m.z;
    this.y = this.H(this.x, this.z);
    this.body.setNextKinematicTranslation({ x: this.x, y: this.y + CAPSULE.half + CAPSULE.r + LIFT, z: this.z });
  }

  /** Quadro do personagem; quando termina de entrar no carro, volta para o modo 'car'. */
  update(dt: number, input: Input, view: View) {
    const clips = this.clips;
    if (this.mode === 'car') {
      this.herd.hide(0);
      this.herd.commit(view);
      return;
    }
    if (this.mode === 'exit' || this.mode === 'enter') {
      const c = clips.enter;
      if (this.mode === 'exit') {
        // espera a porta abrir, sai (animação de entrar ao contrário) e fecha a porta
        if (this.car.door > 0.9) this.t = Math.max(0, this.t - dt / c.dur);
        if (this.t <= 0) {
          this.car.doorTo = 0;
          const d = this.doorSpot();
          Object.assign(this, { x: d.x, z: d.z, yaw: d.yaw, mode: 'foot' as Mode });
          this.y = this.H(this.x, this.z);
          this.body.setTranslation({ x: this.x, y: this.y + CAPSULE.half + CAPSULE.r + LIFT, z: this.z }, true);
          this.anim.cut('idle');
        }
      } else if (this.wait < 1) {
        // vai até a porta, de frente para ela
        const d = this.doorSpot(), dx = d.x - this.x, dz = d.z - this.z, dist = Math.hypot(dx, dz);
        if (dist > 0.08) {
          const st = Math.min(dist, WALK * dt);
          this.x += (dx / dist) * st; this.z += (dz / dist) * st;
          this.turnTo(Math.atan2(-dz, dx), dt, 10);
          this.anim.play('walk', st / clips.walk.stride!, dt);
        } else {
          this.turnTo(d.yaw, dt, 10);
          this.anim.play('idle', dt / clips.idle.dur, dt);
          this.wait = this.car.door > 0.9 ? 1 : 0;
          if (this.wait >= 1) this.body.setTranslation({ x: 0, y: -600, z: 0 }, true);
        }
        this.y = this.H(this.x, this.z);
        this.draw();
        this.herd.commit(view);
        return;
      } else {
        this.t = Math.min(1, this.t + dt / c.dur);
        if (this.t >= 1) {
          this.car.doorTo = 0;
          this.mode = 'car';
          this.onEntered?.(this.car, this.stolen);
          this.herd.hide(0);
          this.herd.commit(view);
          return;
        }
      }
      if (this.mode === 'exit' || this.mode === 'enter') {
        // pose da animação de entrar no ponto t (a mesma conta dos pedestres que pegam carro em traffic.ts)
        const f = this.t * (c.n - 1), i = Math.min(c.n - 2, Math.floor(f));
        const seat = this.car.seat, up = seat.y * Math.min(1, Math.max(0, (this.t - 0.15) / 0.6));
        this.m5.makeTranslation(seat.x - STAND_BACK * (1 - Math.min(1, this.t / 0.7)), up, seat.z);
        this.m4.multiplyMatrices(this.car.modelMatrix(), this.m5);
        this.herd.set(0, this.m4, c.start + i, c.start + i + 1, f - i);
        this.body.setTranslation({ x: 0, y: -600, z: 0 }, true);
        this.herd.commit(view);
        this.speed = 0;
        return;
      }
    }

    // ---- a pé ----
    if (this.down > 0) {
      // caído: animação de cair, um tempo no chão e levanta (a mesma animação ao contrário)
      this.downT += dt;
      const fall = clips.fall, k = fall.n - 1;
      const tf = this.downT < 0.9 ? this.downT / 0.9 : this.downT < this.down ? 1 : Math.max(0, 1 - (this.downT - this.down) / 0.8);
      if (this.downT >= this.down + 0.8) { this.down = 0; this.anim.cut('idle'); }
      const f = tf * k, i = Math.min(k - 1, Math.floor(f));
      this.q.setFromAxisAngle(this.up, this.yaw);
      this.m4.compose(this.pos.set(this.x, this.y, this.z), this.q, this.one);
      this.herd.set(0, this.m4, fall.start + i, fall.start + i + 1, f - i);
      this.herd.commit(view);
      this.speed = 0;
      return;
    }
    const turn = (input.left ? 1 : 0) - (input.right ? 1 : 0);
    this.yaw += turn * TURN * dt;
    // Espaço (no celular, o botão CORRER) corre para a frente, sozinho ou junto com W
    const run = input.handbrake;
    const v = run ? RUN : input.forward ? WALK : input.back ? -BACK : 0;
    const fx = Math.cos(this.yaw), fz = -Math.sin(this.yaw);
    const ox = this.x, oz = this.z;
    this.move(fx * v * dt, fz * v * dt);
    this.speed = dt > 0 ? Math.hypot(this.x - ox, this.z - oz) / dt : 0;
    if (v === 0) this.anim.play('idle', dt / clips.idle.dur, dt);
    else {
      const clip = run ? 'run' : 'walk';
      // passada pela distância andada de verdade (encostado num muro, o pé não patina)
      this.anim.play(clip, (Math.sign(v) * this.speed * dt) / clips[clip].stride!, dt);
    }
    this.draw();
    this.herd.commit(view);
  }

  private turnTo(yaw: number, dt: number, k: number) {
    let d = yaw - this.yaw;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    this.yaw += d * Math.min(1, dt * k);
  }

  private draw() {
    this.q.setFromAxisAngle(this.up, this.yaw);
    this.m4.compose(this.pos.set(this.x, this.y, this.z), this.q, this.one);
    this.herd.set(0, this.m4, this.anim.a, this.anim.b, this.anim.w);
  }

  /** Frente horizontal do personagem. */
  forward(target = new THREE.Vector3()) {
    return target.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
  }
}
