import * as THREE from 'three';
import { Herd, Player3D, type ModelKit, type View } from './crowd';
import { personColors, type RageCar } from './traffic';
import type { Car } from './car';
import type { Sfx } from './sfx';
import type { OnFoot } from './onFoot';

type H = (x: number, z: number) => number;
type Model = 'man' | 'woman' | 'brute';
type State = 'wait' | 'approach' | 'attack' | 'leave' | 'down';

interface Angry {
  car: RageCar; model: Model; slot: number; anim: Player3D; voice: number;
  state: State; x: number; z: number; yaw: number;
  /** tempo no estado atual, tempo desde que desceu do carro, fase do golpe (0..1) e próximo xingamento */
  t: number; age: number; phase: number; shoutIn: number; hits: number;
}

const RUN = { man: 4.3, woman: 3.9, brute: 3.8 }; // m/s
/** alcance do golpe (m, da pessoa até a lataria) e o instante do golpe dentro da animação */
const REACH = { fight: 0.85, bat: 1.25 };
const HIT_AT = { punch: 0.5, swing: 0.5 };

/**
 * Briga de trânsito: o motorista do carro em que o jogador bateu desce, corre até o carro do jogador
 * e fica socando a lataria (ou batendo com o taco), xingando. Se o jogador fugir, ele corre atrás um pouco
 * e desiste; se for atropelado, cai.
 */
export class RoadRage {
  private herds = new Map<Model, { herd: Herd; free: number[] }>();
  private list: Angry[] = [];
  private readonly m4 = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly one = new THREE.Vector3(1, 1, 1);
  private readonly pos = new THREE.Vector3();

  /** o jogador a pé (quando fora do carro, é nele que batem) */
  foot: OnFoot | null = null;

  constructor(scene: THREE.Scene, kit: ModelKit, private H: H, public player: Car, private sfx: Sfx) {
    for (const [m, n] of [['man', 3], ['woman', 2], ['brute', 2]] as [Model, number][])
      this.herds.set(m, { herd: new Herd(scene, kit, m, n), free: Array.from({ length: n }, (_, i) => i) });
  }

  /** Um motorista resolveu descer (chamado pelo trânsito). */
  start(car: RageCar) {
    const model: Model = car.mode === 'bat' ? 'brute' : Math.random() < 0.7 ? 'man' : 'woman';
    const h = this.herds.get(model)!;
    if (!h.free.length) return;
    const slot = h.free.pop()!;
    h.herd.setColors(slot, personColors());
    const voice = model === 'woman' ? 1.6 + Math.random() * 0.3 : 0.85 + Math.random() * 0.3;
    this.list.push({ car, model, slot, anim: new Player3D(h.herd.meta, 0), voice, state: 'wait', x: 0, z: 0, yaw: 0, t: 0, age: 0, phase: 0, shoutIn: 0.4, hits: 0 });
  }

  update(dt: number, view: View) {
    // alvo: a pessoa, se o jogador estiver a pé; senão o carro dele
    const foot = this.foot?.mode === 'foot' ? this.foot : null;
    let t: { x: number; y: number; z: number }, f: THREE.Vector3, hl: number, hw: number, v: { x: number; z: number };
    if (foot) {
      t = { x: foot.x, y: foot.y + 0.6, z: foot.z };
      f = foot.forward();
      hl = hw = 0.22;
      v = { x: 0, z: 0 };
    } else {
      const b = this.player.body, r = b.rotation();
      t = b.translation();
      f = new THREE.Vector3(1, 0, 0).applyQuaternion(new THREE.Quaternion(r.x, r.y, r.z, r.w)).setY(0).normalize(); // frente do carro do jogador
      hl = this.player.len / 2; hw = this.player.wid / 2;
      v = b.linvel();
    }
    const rx = -f.z, rz = f.x; // direita
    const speed = Math.hypot(v.x, v.z);

    for (let i = this.list.length - 1; i >= 0; i--) {
      const a = this.list[i];
      a.t += dt;
      const h = this.herds.get(a.model)!;
      if (a.state === 'wait') {
        if (a.car.gone()) { this.drop(i); continue; }
        if (!a.car.ready()) continue;
        const e = a.car.exit();
        Object.assign(a, { x: e.x, z: e.z, yaw: e.yaw, state: 'approach', t: 0 });
        this.shout(a);
      }
      a.age += dt;

      // ponto da lataria do jogador mais perto da pessoa
      const dx = a.x - t.x, dz = a.z - t.z;
      const lx = dx * f.x + dz * f.z, lz = dx * rx + dz * rz;
      const cx = Math.max(-hl, Math.min(hl, lx)), cz = Math.max(-hw, Math.min(hw, lz));
      const px = t.x + f.x * cx + rx * cz, pz = t.z + f.z * cx + rz * cz;
      const dist = Math.hypot(a.x - px, a.z - pz);
      const reach = REACH[a.car.mode];

      // atropelado
      if (a.state !== 'down' && dist < 0.35 && speed > 2.5) {
        Object.assign(a, { state: 'down', t: 0 });
        a.anim.cut('fall');
        const at = new THREE.Vector3(a.x, t.y, a.z);
        this.sfx.impact(at, Math.min(1, speed / 15), 'metal');
        this.sfx.scream(at, a.voice, Math.min(1, speed / 15));
        // é jogado para a frente do carro
        const s = Math.min(6, speed * 0.4);
        a.x += (v.x / speed) * s; a.z += (v.z / speed) * s;
      }
      // não fica dentro do carro parado
      if (dist < 0.35 && a.state !== 'down') {
        // dentro da caixa do carro: sai pelo lado mais perto
        const nx = dist > 1e-3 ? (a.x - px) / dist : lz >= 0 ? rx : -rx, nz = dist > 1e-3 ? (a.z - pz) / dist : lz >= 0 ? rz : -rz;
        const bx = dist > 1e-3 ? px : t.x + f.x * cx + rx * (lz >= 0 ? hw : -hw), bz = dist > 1e-3 ? pz : t.z + f.z * cx + rz * (lz >= 0 ? hw : -hw);
        a.x = bx + nx * 0.4; a.z = bz + nz * 0.4;
      }

      const faceTo = (x: number, z: number, k: number) => {
        let d = Math.atan2(-(z - a.z), x - a.x) - a.yaw;
        d = Math.atan2(Math.sin(d), Math.cos(d));
        a.yaw += d * Math.min(1, dt * k);
      };
      const meta = h.herd.meta, clips = meta.clips!;

      if (a.state === 'approach') {
        if (dist > 45 || a.age > 40) { Object.assign(a, { state: 'leave', t: 0 }); }
        else if (dist < reach * 0.85) { Object.assign(a, { state: 'attack', t: 0, phase: 0 }); }
        else {
          // corre até um ponto logo fora da lataria
          const tx = px + (dist > 1e-3 ? (a.x - px) / dist : 0) * reach * 0.6, tz = pz + (dist > 1e-3 ? (a.z - pz) / dist : 0) * reach * 0.6;
          const ddx = tx - a.x, ddz = tz - a.z, dd = Math.hypot(ddx, ddz) || 1;
          const sp = RUN[a.model] * Math.min(1, a.t / 0.4 + 0.3);
          const step = Math.min(dd, sp * dt);
          a.x += (ddx / dd) * step; a.z += (ddz / dd) * step;
          faceTo(tx, tz, 10);
          a.anim.play('run', (sp * dt) / clips.run.stride!, dt);
        }
      }
      if (a.state === 'attack') {
        if (dist > reach * 1.4) { Object.assign(a, { state: a.age > 40 ? 'leave' : 'approach', t: 0 }); }
        else {
          faceTo(px, pz, 8);
          const clip = a.car.mode === 'bat' ? 'swing' : 'punch';
          const c = clips[clip], before = a.phase;
          a.phase = (a.phase + dt / c.dur) % 1;
          const hit = HIT_AT[clip];
          if ((before < hit && a.phase >= hit) || (a.phase < before && hit >= before)) this.strike(a, px, pz, t.y, dist <= reach, foot);
          a.anim.play(clip, dt / c.dur, dt);
          if (a.age > 45) Object.assign(a, { state: 'leave', t: 0 });
        }
      }
      if (a.state === 'leave') {
        // desiste e vai embora andando, para longe do jogador
        const ax = a.x - t.x, az = a.z - t.z, al = Math.hypot(ax, az) || 1;
        a.x += (ax / al) * 1.4 * dt; a.z += (az / al) * 1.4 * dt;
        faceTo(a.x + ax, a.z + az, 4);
        a.anim.play('walk', (1.4 * dt) / clips.walk.stride!, dt);
        if (al > 70 || a.t > 25) { this.drop(i); continue; }
      }
      if (a.state === 'down') {
        a.anim.play('fall', dt / clips.fall.dur, dt);
        if (a.t > 8 && Math.hypot(a.x - t.x, a.z - t.z) > 30) { this.drop(i); continue; }
      }
      if (a.state === 'approach' || a.state === 'attack') {
        if ((a.shoutIn -= dt) <= 0) { this.shout(a); a.shoutIn = 1.4 + Math.random() * 2; }
      }

      this.q.setFromAxisAngle(this.up, a.yaw);
      this.m4.compose(this.pos.set(a.x, this.H(a.x, a.z), a.z), this.q, this.one);
      h.herd.set(a.slot, this.m4, a.anim.a, a.anim.b, a.anim.w);
    }
    for (const h of this.herds.values()) h.herd.commit(view);
  }

  /** O golpe acerta a lataria: som e um tranco no carro do jogador. */
  private strike(a: Angry, px: number, pz: number, y: number, inReach: boolean, foot: OnFoot | null) {
    if (!inReach) return;
    a.hits++;
    const bat = a.car.mode === 'bat';
    const at = new THREE.Vector3(px, y + 0.4, pz);
    if (foot) {
      // acertou o jogador a pé: baque e ele cai
      const nx = foot.x - a.x, nz = foot.z - a.z, nl = Math.hypot(nx, nz) || 1;
      this.sfx.impact(at, bat ? 0.5 : 0.25, bat ? 'wall' : 'ground');
      this.sfx.scream(at, 1, bat ? 0.4 : 0.15);
      foot.hit(nx / nl, nz / nl, bat ? 1 : 0.3);
      // derrubou: satisfeito, vai embora (com o taco basta uma; no soco, três)
      if (bat || a.hits >= 3) Object.assign(a, { state: 'leave', t: 0 });
      return;
    }
    // taco: pancada forte, e a cada três o vidro vai junto
    this.sfx.impact(at, bat ? (a.hits % 3 === 0 ? 0.75 : 0.45) : 0.2 + Math.random() * 0.08, 'metal');
    const nx = px - a.x, nz = pz - a.z, nl = Math.hypot(nx, nz) || 1;
    const J = bat ? 420 : 140; // N·s
    this.player.body.applyImpulseAtPoint({ x: (nx / nl) * J, y: -J * 0.25, z: (nz / nl) * J }, { x: px, y: y + 0.5, z: pz }, true);
  }

  private shout(a: Angry) {
    this.sfx.shout(new THREE.Vector3(a.x, this.H(a.x, a.z), a.z), a.voice);
  }

  private drop(i: number) {
    const a = this.list[i], h = this.herds.get(a.model)!;
    h.herd.hide(a.slot);
    h.free.push(a.slot);
    this.list.splice(i, 1);
  }
}
