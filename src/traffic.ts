import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { MapData } from './mapTypes';
import { Census } from './census';
import { Fleet, MODELS, type ModelName } from './models';
import { Herd, Player3D, type Clip, type CrowdName, type ModelKit, type ModelMeta, type SlotColors, type View } from './crowd';

const NOT_ROUTABLE = new Set(['footway', 'cycleway', 'path', 'pedestrian', 'raceway', 'steps', 'track']);
const SIDEWALK_TYPES = new Set(['primary', 'secondary', 'tertiary', 'residential', 'living_street', 'unclassified']);
const WALKWAYS = new Set(['footway', 'pedestrian', 'path']);
const VMAX: Record<string, number> = {
  motorway: 22, trunk: 18, primary: 15, secondary: 14, tertiary: 12.5, residential: 11, unclassified: 11,
  living_street: 6, service: 6.5, primary_link: 11, secondary_link: 10, tertiary_link: 10,
};
const TYPE_SPEED: Record<string, number> = { car: 1, moto: 1.05, bike: 0.42, truck: 0.82, bus: 0.78 };
type VehType = 'car' | 'moto' | 'bike' | 'truck' | 'bus';
type VehModel = 'sedan' | 'hatch' | 'suv' | 'pickup' | 'moto' | 'bike' | ModelName;
const CAPACITY: Record<VehModel, number> = { hatch: 24, sedan: 18, suv: 12, pickup: 10, moto: 30, bike: 14, truck: 6, bus: 4 };
/** modelos de cada tipo e o peso de cada um no sorteio */
const VARIANTS: Record<VehType, [VehModel, number][]> = {
  car: [['hatch', 42], ['sedan', 28], ['suv', 15], ['pickup', 15]], moto: [['moto', 1]], bike: [['bike', 1]], truck: [['truck', 1]], bus: [['bus', 1]],
};
const RIDERS = { biker: CAPACITY.moto, man: CAPACITY.bike, woman: CAPACITY.bike };
/** fração da frota do IBGE circulando ao mesmo tempo (estimativa de horário comum, não de pico) */
const CIRCULATING = 0.055;

// paletas (frota brasileira: muito branco, prata, preto e cinza)
const pick = <T,>(a: [T, number][]) => { let r = Math.random() * a.reduce((s, x) => s + x[1], 0); for (const [v, w] of a) if ((r -= w) < 0) return v; return a[0][0]; };
const C = (s: string) => new THREE.Color(s);
const CAR_COLORS: [string, number][] = [['#f2f2f0', 30], ['#b9bcc0', 24], ['#1c1d20', 15], ['#6d7075', 12], ['#9a1c1a', 8], ['#1f3f7a', 5], ['#5a2a1a', 2], ['#2f5a33', 2], ['#c8b58a', 2]];
const MOTO_COLORS: [string, number][] = [['#c0181b', 30], ['#1c1d20', 30], ['#1f3f9a', 15], ['#f2f2f0', 15], ['#e8a317', 5], ['#2f7a33', 5]];
const SHIRTS = ['#e8e8e8', '#1c1d20', '#2b4c8c', '#b3262b', '#3a7d44', '#e0b030', '#7a4b9a', '#e57f2a', '#5aa9d6', '#d9719a', '#6d6f72', '#f4e3c1'];
const PANTS = ['#2c3e66', '#1f2a44', '#1c1d20', '#4a4a4a', '#8a7a5a', '#5b4636', '#3a5a8c'];
const SKIN = ['#f1c9a5', '#e0ac85', '#c68a5f', '#a46a43', '#7d4b2a', '#5a341d'];
// vira-lata caramelo em maioria, claro
const COATS: [[string, string], number][] = [[['#b5763a', '#e2c79c'], 45], [['#17130f', '#6b4a2c'], 18], [['#e9e2d4', '#f6f2ea'], 12], [['#5a3a22', '#c9a987'], 14], [['#8a8680', '#d9d6cf'], 11]];
const HAIR = ['#1a1410', '#1a1410', '#2e1f15', '#4a3020', '#7a5a35', '#b08a50', '#8a8a8a'];
const rnd = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)];

const personColors = (): SlotColors => ({ shirt: C(rnd(SHIRTS)), pants: C(rnd(PANTS)), skin: C(rnd(SKIN)), hair: C(rnd(HAIR)) });

export interface Player { x: number; z: number; fx: number; fz: number; speed: number }
type H = (x: number, z: number) => number;

interface Edge { a: number; b: number; ax: number; az: number; ux: number; uz: number; len: number; off: number; vmax: number; t: string; R: number; w: number }
interface Turn { p0: [number, number]; p1: [number, number]; p2: [number, number]; L: number; t: number; node: number }
interface Veh {
  id: number; type: VehType; model: VehModel; slot: number; rider: { model: keyof typeof RIDERS; slot: number } | null; roll: number; steer: number; e: number; s: number; v: number; vf: number; lat: number;
  next: number; turn: Turn | null; x: number; z: number; yaw: number; wait: number; nudge: number; spin: number; vturn: number;
  /** parado por causa do jogador (para buzinar) */
  blockedByPlayer: boolean;
}

/** Trânsito de carros, motos, bicicletas, caminhões e ônibus nas ruas reais, com densidade pelo IBGE. */
export class Traffic {
  private xs: number[] = [];
  private zs: number[] = [];
  private out: number[][] = [];
  private deg: number[] = [];
  private edges: Edge[] = [];
  private spawnGrid = new Map<number, number[]>();
  private weight: number[] = [];
  private fleets = new Map<ModelName, Fleet>();
  private herds = new Map<VehModel, Herd>();
  private riders = new Map<string, { herd: Herd; free: number[] }>();
  private free = new Map<VehModel, number[]>();
  private size = new Map<VehModel, { len: number; wid: number; hei: number; wheelR: number }>();
  private bodies = new Map<string, RAPIER.RigidBody>();
  private colliders = new Map<string, RAPIER.Collider>();
  readonly vehicles: Veh[] = [];
  private reserved = new Map<number, { id: number; t: number }>();
  private nextId = 1;
  private clock = 0;
  private target = 0;
  private targetTimer = 0;
  private initial = true;
  private readonly m4 = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e3 = new THREE.Euler(0, 0, 0, 'YZX');
  private readonly one = new THREE.Vector3(1, 1, 1);
  private readonly pos = new THREE.Vector3();

  constructor(map: MapData, private scene: THREE.Scene, private physics: RAPIER.World, private H: H, readonly census: Census, kit: ModelKit) {
    const ids = new Map<string, number>();
    const node = (x: number, z: number) => {
      const k = `${x},${z}`;
      let i = ids.get(k);
      if (i === undefined) { i = this.xs.length; ids.set(k, i); this.xs.push(x); this.zs.push(z); this.out.push([]); }
      return i;
    };
    const nb: Set<number>[] = [];
    for (const r of map.roads) {
      if (NOT_ROUTABLE.has(r.t)) continue;
      const vmax = VMAX[r.t] ?? 9;
      for (let i = 0; i < r.p.length - 2; i += 2) {
        const a = node(r.p[i], r.p[i + 1]), b = node(r.p[i + 2], r.p[i + 3]);
        if (a === b) continue;
        const add = (from: number, to: number) => {
          const ax = this.xs[from], az = this.zs[from];
          const len = Math.hypot(this.xs[to] - ax, this.zs[to] - az);
          const off = r.oneway ? Math.max(0.3, r.w / 2 - 1.8) : r.w / 4; // faixa da direita
          const e = this.edges.push({ a: from, b: to, ax, az, ux: (this.xs[to] - ax) / len, uz: (this.zs[to] - az) / len, len, off, vmax, t: r.t, R: Math.min(5, len * 0.45), w: r.w }) - 1;
          this.out[from].push(e);
          (nb[from] ??= new Set()).add(to);
          (nb[to] ??= new Set()).add(from);
          const mx = ax + (this.xs[to] - ax) / 2, mz = az + (this.zs[to] - az) / 2;
          const k = Math.floor(mx / 50) * 100003 + Math.floor(mz / 50);
          if (!this.spawnGrid.has(k)) this.spawnGrid.set(k, []);
          this.spawnGrid.get(k)!.push(e);
          this.weight[e] = len * (0.35 + census.density(mx, mz) / 4000 + Math.min(4, census.commerce(mx, mz)) * 0.25) * (r.t === 'service' ? 0.3 : 1);
        };
        add(a, b);
        if (!r.oneway) add(b, a);
      }
    }
    this.deg = this.xs.map((_, i) => nb[i]?.size ?? 0);
    for (const t of Object.keys(CAPACITY) as VehModel[]) {
      if (t === 'truck' || t === 'bus') {
        this.fleets.set(t, new Fleet(scene, t, CAPACITY[t]));
        this.size.set(t, { ...MODELS[t], wheelR: 0.49 });
      } else {
        const herd = new Herd(scene, kit, t, CAPACITY[t]), m = herd.meta;
        this.herds.set(t, herd);
        this.size.set(t, { len: m.len, wid: m.wid, hei: t === 'moto' || t === 'bike' ? 1.65 : m.hei, wheelR: m.wheelR! });
      }
      this.free.set(t, Array.from({ length: CAPACITY[t] }, (_, i) => CAPACITY[t] - 1 - i));
    }
    for (const [r, n] of Object.entries(RIDERS)) this.riders.set(r, { herd: new Herd(scene, kit, r as CrowdName, n), free: Array.from({ length: n }, (_, i) => i) });
  }

  private lane(e: Edge, s: number, lat: number): [number, number] {
    const off = e.off + lat;
    return [e.ax + e.ux * s - e.uz * off, e.az + e.uz * s + e.ux * off];
  }

  private chooseNext(ei: number, type: VehType) {
    const E = this.edges[ei];
    let opts = this.out[E.b].filter((n) => this.edges[n].b !== E.a);
    if ((type === 'truck' || type === 'bus') && opts.some((n) => !['service', 'living_street'].includes(this.edges[n].t)))
      opts = opts.filter((n) => !['service', 'living_street'].includes(this.edges[n].t));
    if (!opts.length) opts = this.out[E.b];
    if (!opts.length) return -1;
    let total = 0;
    const w = opts.map((n) => { const d = this.edges[n].ux * E.ux + this.edges[n].uz * E.uz; const v = 0.35 + Math.max(0, d) * 2; total += v; return v; });
    let r = Math.random() * total;
    for (let i = 0; i < opts.length; i++) if ((r -= w[i]) < 0) return opts[i];
    return opts[0];
  }

  /** Quantos veículos devem circular perto do jogador: moradores num raio de 260 m × frota per capita × fração em circulação. */
  private computeTarget(px: number, pz: number) {
    let pop = 0;
    for (let x = -260; x <= 260; x += 40)
      for (let z = -260; z <= 260; z += 40) if (x * x + z * z <= 260 * 260) pop += this.census.density(px + x, pz + z) * 0.0016;
    return Math.max(6, Math.min(70, Math.round(pop * this.census.vehiclesPerCapita * CIRCULATING)));
  }

  private spawn(p: Player, minR: number, maxR: number) {
    const cand: number[] = [];
    const wts: number[] = [];
    let total = 0;
    const cx = Math.floor(p.x / 50), cz = Math.floor(p.z / 50), cr = Math.ceil(maxR / 50);
    for (let a = -cr; a <= cr; a++)
      for (let b = -cr; b <= cr; b++)
        for (const e of this.spawnGrid.get((cx + a) * 100003 + cz + b) ?? []) {
          const E = this.edges[e];
          const d = Math.hypot(E.ax + E.ux * E.len / 2 - p.x, E.az + E.uz * E.len / 2 - p.z);
          if (d < minR || d > maxR || E.len < 4) continue;
          // prefere nascer à frente do jogador (é para onde ele está indo)
          const ahead = ((E.ax - p.x) * p.fx + (E.az - p.z) * p.fz) / (d || 1);
          cand.push(e);
          wts.push(this.weight[e] * (1 + Math.max(0, ahead) * 2));
          total += wts[wts.length - 1];
        }
    if (!cand.length) return;
    let r = Math.random() * total, ei = cand[0];
    for (let i = 0; i < cand.length; i++) if ((r -= wts[i]) < 0) { ei = cand[i]; break; }
    let type = this.census.pickVehicle(Math.random());
    if ((type === 'truck' || type === 'bus') && ['service', 'living_street'].includes(this.edges[ei].t)) type = 'car';
    const model = pick(VARIANTS[type]);
    const free = this.free.get(model)!;
    if (!free.length) return;
    const E = this.edges[ei];
    const s = E.R + Math.random() * Math.max(0, E.len - 2 * E.R);
    const lat = type === 'moto' || type === 'bike' ? Math.min(0.9, E.w / 2 - E.off - 0.6) : 0;
    const [x, z] = this.lane(E, s, Math.max(0, lat));
    if (Math.hypot(x - p.x, z - p.z) < 15) return;
    for (const o of this.vehicles) if (Math.hypot(o.x - x, o.z - z) < 12) return;
    const slot = free.pop()!;
    const v: Veh = {
      id: this.nextId++, type, model, slot, rider: null, roll: 0, steer: 0, e: ei, s, v: E.vmax * TYPE_SPEED[type] * 0.7, vf: TYPE_SPEED[type] * (0.85 + Math.random() * 0.25),
      lat: Math.max(0, lat), next: -1, turn: null, x, z, yaw: Math.atan2(-E.uz, E.ux), wait: 0, nudge: 0, spin: 0, vturn: 99, blockedByPlayer: false,
    };
    v.next = this.chooseNext(ei, type);
    this.setTurnSpeed(v);
    this.vehicles.push(v);
    const body3d = C(type === 'car' ? pick(CAR_COLORS) : type === 'moto' ? pick(MOTO_COLORS) : type === 'bus' ? rnd(['#2a7ab8', '#e8a317', '#2f7a33']) : type === 'truck' ? rnd(['#f2f2f0', '#b3262b', '#1f3f7a']) : rnd(['#c0181b', '#1f3f9a', '#1c1d20', '#e8a317', '#3a7d44', '#d9719a']));
    if (model === 'truck' || model === 'bus') this.fleets.get(model)!.setColors(slot, { body: body3d });
    else this.herds.get(model)!.setColors(slot, { body: body3d });
    if (type === 'moto' || type === 'bike') {
      const rm = type === 'moto' ? 'biker' : Math.random() < 0.65 ? 'man' : 'woman';
      const r = this.riders.get(rm)!;
      if (r.free.length) {
        v.rider = { model: rm, slot: r.free.pop()! };
        r.herd.setColors(v.rider.slot, { ...personColors(), body: C(pick(MOTO_COLORS)) }); // body = capacete
      }
    }
    // corpo cinemático: o carro do jogador bate nos veículos
    const k = `${model}:${slot}`;
    if (!this.bodies.has(k)) {
      const md = this.size.get(model)!;
      const body = this.physics.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, -500 - slot, 0));
      this.colliders.set(k, this.physics.createCollider(RAPIER.ColliderDesc.cuboid(md.len / 2, md.hei / 2, md.wid / 2).setTranslation(0, md.hei / 2, 0), body));
      this.bodies.set(k, body);
    }
    const body = this.bodies.get(k)!;
    body.setTranslation({ x, y: this.H(x, z), z }, true);
  }

  private remove(i: number) {
    const v = this.vehicles[i];
    (this.herds.get(v.model) ?? this.fleets.get(v.model as ModelName)!).hide(v.slot);
    this.free.get(v.model)!.push(v.slot);
    if (v.rider) {
      const r = this.riders.get(v.rider.model)!;
      r.herd.hide(v.rider.slot);
      r.free.push(v.rider.slot);
    }
    this.bodies.get(`${v.model}:${v.slot}`)!.setTranslation({ x: 0, y: -500 - v.slot, z: 0 }, true);
    for (const [n, r] of this.reserved) if (r.id === v.id) this.reserved.delete(n);
    this.vehicles.splice(i, 1);
  }

  private setTurnSpeed(v: Veh) {
    if (v.next < 0) { v.vturn = 0; return; }
    const E = this.edges[v.e], N = this.edges[v.next];
    const dot = E.ux * N.ux + E.uz * N.uz;
    v.vturn = dot > 0.9 ? 99 : dot > 0.3 ? 8 : 5;
  }

  private startTurn(v: Veh) {
    const E = this.edges[v.e], N = this.edges[v.next];
    const p0 = this.lane(E, E.len - E.R, v.lat), p2 = this.lane(N, N.R, v.lat);
    const a = this.lane(E, E.len, v.lat), b = this.lane(N, 0, v.lat);
    const p1: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const L = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) + Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    v.turn = { p0, p1, p2, L: Math.max(0.5, L), t: 0, node: E.b };
  }

  update(dt: number, p: Player, peds: { x: number; z: number }[], view: View) {
    this.clock += dt;
    if ((this.targetTimer -= dt) <= 0) { this.targetTimer = 1; this.target = this.computeTarget(p.x, p.z); }
    // nasce longe da vista (dentro da neblina), menos no começo
    for (let i = this.vehicles.length - 1; i >= 0; i--) {
      const v = this.vehicles[i];
      const d = Math.hypot(v.x - p.x, v.z - p.z);
      if (d > 320 || (v.wait > 30 && d > 60) || v.next < 0 && v.turn === null && this.edges[v.e].len - v.s < 1) this.remove(i);
    }
    const tries = this.initial ? 200 : 2;
    for (let k = 0; k < tries && this.vehicles.length < this.target; k++) this.spawn(p, this.initial ? 25 : 120, 290);
    this.initial = false;

    const list = this.vehicles;
    for (const v of list) {
      const E = this.edges[v.e];
      const md = this.size.get(v.model)!;
      const fx = Math.cos(v.yaw), fz = -Math.sin(v.yaw);
      // distância livre à frente (veículos, jogador, pedestres na pista)
      let gap = Infinity;
      const check = (ox: number, oz: number, olen: number, latMax: number) => {
        const rx = ox - v.x, rz = oz - v.z;
        const along = rx * fx + rz * fz;
        if (along <= 0 || along > 35) return;
        if (Math.abs(rx * fz - rz * fx) > latMax) return;
        gap = Math.min(gap, along - (md.len + olen) / 2);
      };
      if (v.nudge <= 0) {
        for (const o of list) if (o !== v) check(o.x, o.z, this.size.get(o.model)!.len, o.type === 'bike' || o.type === 'moto' || v.type === 'bike' || v.type === 'moto' ? 1.1 : 1.7);
        for (const o of peds) check(o.x, o.z, 0.5, 1.2);
      } else v.nudge -= dt;
      const before = gap;
      check(p.x, p.z, 4.4, 2.0);
      v.blockedByPlayer = gap < before && gap < 6;

      const vmax = E.vmax * v.vf;
      let vT = Math.min(vmax, Math.max(0, gap - 2.2) * 1.1);
      if (!v.turn) {
        const toTurn = E.len - E.R - v.s;
        vT = Math.min(vT, Math.sqrt(v.vturn * v.vturn + 2 * 2.5 * Math.max(0, toTurn)));
        // preferência no cruzamento: um veículo de cada vez
        if (this.deg[E.b] >= 3 && toTurn < 12) {
          const r = this.reserved.get(E.b);
          if (r && r.id !== v.id && this.clock - r.t < 6) vT = Math.min(vT, Math.max(0, toTurn - 1.5) * 0.9);
          else if (!r || r.id !== v.id) this.reserved.set(E.b, { id: v.id, t: this.clock });
        }
      }
      v.v = v.v < vT ? Math.min(vT, v.v + 2.6 * dt) : Math.max(vT, v.v - 8 * dt);
      if (v.v < 0.2) { v.wait += dt; if (v.wait > 5 && v.nudge <= 0 && gap > 3) v.nudge = 1.5; } else v.wait = 0;

      // anda
      const ox = v.x, oz = v.z;
      let step = v.v * dt;
      if (!v.turn) {
        v.s += step;
        step = 0;
        if (v.s >= E.len - E.R && v.next >= 0) { step = v.s - (E.len - E.R); this.startTurn(v); }
        else if (v.next < 0) v.s = Math.min(v.s, E.len);
        if (!v.turn) [v.x, v.z] = this.lane(E, v.s, v.lat);
      }
      if (v.turn) {
        const T = v.turn;
        T.t += step / T.L;
        if (T.t >= 1) {
          const r = this.reserved.get(T.node);
          if (r?.id === v.id) this.reserved.delete(T.node);
          v.e = v.next;
          v.s = this.edges[v.e].R + (T.t - 1) * T.L;
          v.turn = null;
          v.next = this.chooseNext(v.e, v.type);
          this.setTurnSpeed(v);
          [v.x, v.z] = this.lane(this.edges[v.e], v.s, v.lat);
        } else {
          const t = T.t, a = (1 - t) * (1 - t), b = 2 * t * (1 - t), c = t * t;
          v.x = a * T.p0[0] + b * T.p1[0] + c * T.p2[0];
          v.z = a * T.p0[1] + b * T.p1[1] + c * T.p2[1];
        }
      }
      const mdx = v.x - ox, mdz = v.z - oz;
      let yawRate = 0;
      if (mdx * mdx + mdz * mdz > 1e-6 && dt > 0) {
        let dy = Math.atan2(-mdz, mdx) - v.yaw;
        dy = Math.atan2(Math.sin(dy), Math.cos(dy)) * Math.min(1, dt * 12);
        v.yaw += dy;
        yawRate = dy / dt;
      }
      v.spin += (v.v * dt) / md.wheelR;
      // rodas da frente esterçam na curva; moto e bicicleta deitam para dentro dela
      const ease = Math.min(1, dt * 6), twoWheels = v.type === 'moto' || v.type === 'bike';
      v.steer += (Math.max(-0.5, Math.min(0.5, (yawRate * md.len * 0.65) / Math.max(1.5, v.v))) - v.steer) * ease;
      if (twoWheels) v.roll += (Math.max(-0.45, Math.min(0.45, Math.atan((v.v * yawRate) / 9.8))) - v.roll) * ease;

      // matriz e corpo físico (inclinação acompanha a rampa)
      const y = this.H(v.x, v.z) + 0.08;
      const hf = this.H(v.x + fx * md.len * 0.4, v.z + fz * md.len * 0.4), hb = this.H(v.x - fx * md.len * 0.4, v.z - fz * md.len * 0.4);
      this.e3.set(-v.roll, v.yaw, Math.atan2(hf - hb, md.len * 0.8));
      this.q.setFromEuler(this.e3);
      this.pos.set(v.x, y, v.z);
      this.m4.compose(this.pos, this.q, this.one);
      if (v.model === 'truck' || v.model === 'bus') this.fleets.get(v.model)!.set(v.slot, this.m4, v.spin);
      else this.herds.get(v.model)!.set(v.slot, this.m4, v.spin % (Math.PI * 200), v.steer);
      if (v.rider) {
        const herd = this.riders.get(v.rider.model)!.herd, clips = herd.meta.clips!;
        if (v.type === 'moto') herd.set(v.rider.slot, this.m4, clips.moto.start, clips.moto.start, 0);
        else { // pedala junto com o pedivela
          const c = clips.pedal as Clip & { gear: number }, f = (((v.spin % (Math.PI * 200)) * c.gear) / (Math.PI * 2) % 1) * c.n, i = Math.floor(f) % c.n;
          herd.set(v.rider.slot, this.m4, c.start + i, c.start + ((i + 1) % c.n), f - Math.floor(f));
        }
      }
      const body = this.bodies.get(`${v.model}:${v.slot}`)!;
      body.setNextKinematicTranslation({ x: v.x, y, z: v.z });
      body.setNextKinematicRotation(this.q);
    }
    for (const f of this.fleets.values()) f.commit();
    for (const h of this.herds.values()) h.commit(view);
    for (const r of this.riders.values()) r.herd.commit(view);
  }
}

// ---------------------------------------------------------------------------------------------
const WALKERS = { man: 60, woman: 34, dress: 30, shiba: 14, husky: 5 };
type Walker = keyof typeof WALKERS;
interface Ped {
  model: Walker; dog: boolean; anim: Player3D; scale: number;
  /** dono que o cachorro acompanha (null = cachorro solto ou pessoa) */
  owner: Ped | null;
  /** parado por mais quantos segundos, e fazendo o quê */
  pause: number; pose: 'idle' | 'sniff'; gone: boolean;
  /** atravessando a rua (não para no meio) */
  crossing: boolean;
  r: number; k: number; dir: number; side: number; x: number; z: number; yaw: number; speed: number;
  slot: number; decided: string; fall: number; vx: number; vz: number;
  /** timbre da voz (1 = médio; >1 mais agudo) */
  voice: number;
}

/** Pedestres (e cachorros, soltos ou com o dono) andando pelas calçadas; mais gente onde o IBGE conta mais moradores e onde há comércio. */
export class Pedestrians {
  private roads: { p: number[]; off: number }[] = [];
  private at = new Map<string, { r: number; k: number }[]>();
  private spawnGrid = new Map<number, { r: number; i: number; w: number }[]>();
  private herds = new Map<Walker, { herd: Herd; meta: ModelMeta; free: number[] }>();
  readonly list: Ped[] = [];
  /** atropelamentos deste quadro (consumidos pelos efeitos sonoros) */
  readonly hits: { x: number; z: number; voice: number; force: number }[] = [];
  private target = 0;
  private targetTimer = 0;
  private initial = true;
  private readonly m4 = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e3 = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly one = new THREE.Vector3(1, 1, 1);
  private readonly pos = new THREE.Vector3();
  private readonly sc = new THREE.Vector3();
  static readonly CAP = 110;

  constructor(map: MapData, scene: THREE.Scene, private H: H, private census: Census, kit: ModelKit) {
    for (const r of map.roads) {
      const walk = WALKWAYS.has(r.t);
      if (!walk && !SIDEWALK_TYPES.has(r.t)) continue;
      const ri = this.roads.push({ p: r.p, off: walk ? 0.4 : r.w / 2 + 1.2 }) - 1;
      for (let k = 0; k < r.p.length / 2; k++) {
        const key = `${r.p[k * 2]},${r.p[k * 2 + 1]}`;
        if (!this.at.has(key)) this.at.set(key, []);
        this.at.get(key)!.push({ r: ri, k });
        if (k < r.p.length / 2 - 1) {
          const mx = (r.p[k * 2] + r.p[k * 2 + 2]) / 2, mz = (r.p[k * 2 + 1] + r.p[k * 2 + 3]) / 2;
          const len = Math.hypot(r.p[k * 2 + 2] - r.p[k * 2], r.p[k * 2 + 3] - r.p[k * 2 + 1]);
          const g = Math.floor(mx / 50) * 100003 + Math.floor(mz / 50);
          if (!this.spawnGrid.has(g)) this.spawnGrid.set(g, []);
          this.spawnGrid.get(g)!.push({ r: ri, i: k, w: len * (0.15 + census.density(mx, mz) / 5000 + Math.min(6, census.commerce(mx, mz)) * 0.5) });
        }
      }
    }
    for (const [m, n] of Object.entries(WALKERS) as [Walker, number][]) {
      const herd = new Herd(scene, kit, m, n);
      this.herds.set(m, { herd, meta: herd.meta, free: Array.from({ length: n }, (_, i) => i) });
    }
  }

  /** Ponto da calçada no vértice k da via r, do lado `side` (+1 esquerda, -1 direita). */
  private wp(ri: number, k: number, side: number): [number, number] {
    const p = this.roads[ri].p, n = p.length / 2;
    const seg = (i: number) => { const dx = p[i * 2 + 2] - p[i * 2], dz = p[i * 2 + 3] - p[i * 2 + 1], l = Math.hypot(dx, dz) || 1; return [dx / l, dz / l]; };
    const d0 = seg(Math.min(n - 2, Math.max(0, k - 1))); // trecho anterior
    const d1 = seg(Math.min(k, n - 2)); // trecho seguinte
    let tx = d0[0] + d1[0], tz = d0[1] + d1[1];
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl; tz /= tl;
    const miter = Math.min(1.6, 1 / Math.max(0.5, -tz * -d1[1] + tx * d1[0]));
    const o = this.roads[ri].off * miter * side;
    return [p[k * 2] - tz * o, p[k * 2 + 1] + tx * o];
  }

  private computeTarget(px: number, pz: number) {
    let pop = 0, shops = 0;
    for (let x = -200; x <= 200; x += 40)
      for (let z = -200; z <= 200; z += 40) {
        if (x * x + z * z > 200 * 200) continue;
        pop += this.census.density(px + x, pz + z) * 0.0016;
      }
    for (let x = -200; x <= 200; x += 100) for (let z = -200; z <= 200; z += 100) shops += this.census.commerce(px + x, pz + z);
    return Math.max(4, Math.min(Pedestrians.CAP - 5, Math.round(pop * 0.02 + shops * 0.3)));
  }

  private spawn(px: number, pz: number, minR: number, maxR: number) {
    const cand: { r: number; i: number; w: number }[] = [];
    let total = 0;
    const cx = Math.floor(px / 50), cz = Math.floor(pz / 50), cr = Math.ceil(maxR / 50);
    for (let a = -cr; a <= cr; a++)
      for (let b = -cr; b <= cr; b++)
        for (const s of this.spawnGrid.get((cx + a) * 100003 + cz + b) ?? []) {
          const p = this.roads[s.r].p;
          const d = Math.hypot(p[s.i * 2] - px, p[s.i * 2 + 1] - pz);
          if (d < minR || d > maxR) continue;
          cand.push(s);
          total += s.w;
        }
    if (!cand.length) return;
    let r = Math.random() * total, s = cand[0];
    for (const c of cand) if ((r -= c.w) < 0) { s = c; break; }
    const side = Math.random() < 0.5 ? 1 : -1, dir = Math.random() < 0.5 ? 1 : -1;
    const a = this.wp(s.r, s.i, side), b = this.wp(s.r, s.i + 1, side), t = Math.random();
    const k = dir > 0 ? s.i + 1 : s.i;
    const at = { r: s.r, k, dir, side, x: a[0] + (b[0] - a[0]) * t, z: a[1] + (b[1] - a[1]) * t };
    if (Math.random() < 0.1) { this.add(this.pickDog(), at, null); return; } // cachorro solto
    const ped = this.add(pick<Walker>([['man', 50], ['woman', 27], ['dress', 23]]), at, null);
    if (ped && Math.random() < 0.09) { ped.speed = Math.min(ped.speed, 1.3); this.add(this.pickDog(), at, ped); } // passeando com o cachorro
  }

  private pickDog = (): Walker => pick<Walker>([['shiba', 80], ['husky', 20]]);

  private add(model: Walker, at: Pick<Ped, 'r' | 'k' | 'dir' | 'side' | 'x' | 'z'>, owner: Ped | null) {
    const h = this.herds.get(model)!;
    if (!h.free.length) return null;
    const slot = h.free.pop()!, dog = h.meta.kind === 'dog';
    const runner = !dog && Math.random() < 0.05;
    const ped: Ped = {
      ...at, model, dog, slot, owner, anim: new Player3D(h.meta), scale: dog ? 0.8 + Math.random() * 0.3 : 0.94 + Math.random() * 0.12,
      pause: 0, pose: 'idle', gone: false, crossing: false, yaw: Math.random() * 6.28, decided: '', fall: 0, vx: 0, vz: 0,
      speed: dog ? 0.8 + Math.random() * 0.5 : runner ? 2.6 + Math.random() * 0.6 : 1.0 + Math.random() * 0.6,
      voice: model === 'man' ? 0.75 + Math.random() * 0.25 : 1.25 + Math.random() * 0.35,
    };
    this.list.push(ped);
    const [coat, coat2] = model === 'husky' ? ['#2b2c30', '#c9c8c4'] : pick(COATS);
    h.herd.setColors(slot, dog ? { coat: C(coat), coat2: C(coat2) } : personColors());
    return ped;
  }

  /** Chegou num vértice: segue, vira numa esquina ou atravessa a rua. */
  private advance(ped: Ped) {
    const road = this.roads[ped.r];
    const n = road.p.length / 2;
    ped.crossing = false;
    const key = `${road.p[ped.k * 2]},${road.p[ped.k * 2 + 1]}`;
    const here = this.at.get(key) ?? [];
    const junction = here.length > 1 || ped.k === 0 || ped.k === n - 1;
    if (!junction || ped.decided === key) {
      ped.decided = '';
      const nk = ped.k + ped.dir;
      if (nk >= 0 && nk < n) { ped.k = nk; return; }
    }
    // escolhe a próxima via/sentido
    const opts: { r: number; k: number; dir: number }[] = [];
    for (const h of here)
      for (const d of [1, -1]) {
        const nn = this.roads[h.r].p.length / 2;
        if (h.k + d < 0 || h.k + d >= nn) continue;
        if (h.r === ped.r && d === -ped.dir && here.length > 1) continue;
        opts.push({ r: h.r, k: h.k, dir: d });
      }
    if (!opts.length) { ped.dir = -ped.dir; return; }
    const o = rnd(opts);
    // lado: o mais perto (só contorna a esquina) ou, às vezes, atravessa a rua
    const pa = this.wp(o.r, o.k, 1), pb = this.wp(o.r, o.k, -1);
    const near = Math.hypot(pa[0] - ped.x, pa[1] - ped.z) < Math.hypot(pb[0] - ped.x, pb[1] - ped.z) ? 1 : -1;
    ped.side = Math.random() < 0.2 ? -near : near;
    ped.crossing = ped.side !== near;
    ped.r = o.r;
    ped.k = o.k;
    ped.dir = o.dir;
    ped.decided = key;
  }

  update(dt: number, player: Player, view: View) {
    if ((this.targetTimer -= dt) <= 0) { this.targetTimer = 1; this.target = this.computeTarget(player.x, player.z); }
    for (let i = this.list.length - 1; i >= 0; i--) {
      const p = this.list[i];
      if (p.owner?.gone || Math.hypot(p.x - player.x, p.z - player.z) > 230) {
        const h = this.herds.get(p.model)!;
        h.herd.hide(p.slot);
        h.free.push(p.slot);
        p.gone = true;
        this.list.splice(i, 1);
      }
    }
    const tries = this.initial ? 300 : 2;
    for (let k = 0; k < tries && this.list.length < this.target; k++) this.spawn(player.x, player.z, this.initial ? 8 : 110, 210);
    this.initial = false;

    const pfx = player.fx, pfz = player.fz;
    for (const p of this.list) {
      // atropelamento: cai, fica no chão um pouco e levanta
      const rx = p.x - player.x, rz = p.z - player.z;
      const along = rx * pfx + rz * pfz, lat = rx * pfz - rz * pfx;
      const meta = this.herds.get(p.model)!.meta;
      if (p.dog) { this.updateDog(p, dt, player, along, lat, meta); continue; }
      if (p.fall <= 0 && Math.abs(along) < 2.5 && Math.abs(lat) < 1.2) {
        if (Math.abs(player.speed) > 2.5) {
          p.fall = 4;
          this.hits.push({ x: p.x, z: p.z, voice: p.voice, force: Math.min(1, Math.abs(player.speed) / 15) });
          const s = Math.min(8, Math.abs(player.speed) * 0.5) * Math.sign(player.speed);
          p.vx = pfx * s + (lat >= 0 ? pfz : -pfz) * 2;
          p.vz = pfz * s + (lat >= 0 ? -pfx : pfx) * 2;
        } else {
          // empurrado para o lado
          const push = (1.25 - Math.abs(lat)) * Math.sign(lat || 1);
          p.x += pfz * push; p.z -= pfx * push;
        }
      }
      if (p.fall > 0) {
        p.fall -= dt;
        p.x += p.vx * dt; p.z += p.vz * dt;
        p.vx *= Math.exp(-dt * 3); p.vz *= Math.exp(-dt * 3);
        p.anim.play('fall', dt / 1.3, dt); // um pouco mais rápido que o original
      } else this.walk(p, dt, meta);
      this.draw(p);
    }
    for (const h of this.herds.values()) h.herd.commit(view);
  }

  /** Segue o caminho pela calçada, com paradas de vez em quando. */
  private walk(p: Ped, dt: number, meta: ModelMeta) {
    if (p.pause > 0) {
      p.pause -= dt;
      p.anim.play(p.pose, dt / meta.clips![p.pose].dur, dt);
      return;
    }
    const run = !p.dog && p.speed > 2;
    if (!p.crossing && !run && Math.random() < dt * (p.dog ? 0.08 : 0.015)) {
      p.pause = 2 + Math.random() * 5;
      p.pose = p.dog && Math.random() < 0.6 ? 'sniff' : 'idle';
    }
    const [tx, tz] = this.wp(p.r, p.k, p.side);
    const dx = tx - p.x, dz = tz - p.z, d = Math.hypot(dx, dz);
    if (d < 0.4) this.advance(p);
    else {
      const st = Math.min(d, p.speed * dt);
      p.x += (dx / d) * st;
      p.z += (dz / d) * st;
      this.turn(p, dx, dz, dt);
    }
    this.step(p, run ? 'run' : 'walk', p.speed, dt, meta);
  }

  private turn(p: Ped, dx: number, dz: number, dt: number) {
    const dy = Math.atan2(-dz, dx) - p.yaw;
    p.yaw += Math.atan2(Math.sin(dy), Math.cos(dy)) * Math.min(1, dt * 8);
  }

  /** Passada no ritmo da velocidade, para o pé não patinar. */
  private step(p: Ped, clip: 'walk' | 'run', speed: number, dt: number, meta: ModelMeta) {
    p.anim.play(clip, (speed * dt) / (meta.clips![clip].stride! * p.scale), dt);
  }

  private updateDog(p: Ped, dt: number, player: Player, along: number, lat: number, meta: ModelMeta) {
    // cachorro não é atropelado: foge para o lado quando o carro vem para cima
    const v = player.speed, coming = along * Math.sign(v);
    if (Math.abs(v) > 2 && coming > -2 && coming < 4 + Math.abs(v) * 0.9 && Math.abs(lat) < 2.4) {
      const s = lat >= 0 ? 1 : -1;
      p.fall = 0.7;
      p.pause = 1.5; // depois de fugir, espera o carro passar antes de voltar
      p.pose = 'idle';
      p.vx = player.fz * s * 6.5; p.vz = -player.fx * s * 6.5;
    }
    if (Math.abs(along) < 2.6 && Math.abs(lat) < 1.3) {
      const push = (1.35 - Math.abs(lat)) * Math.sign(lat || 1);
      p.x += player.fz * push; p.z -= player.fx * push;
    }
    const o = p.owner;
    if (p.fall > 0) {
      p.fall -= dt;
      p.x += p.vx * dt; p.z += p.vz * dt;
      this.turn(p, p.vx, p.vz, dt);
      this.step(p, 'run', 6.5, dt, meta);
    } else if (o && p.pause > 0) {
      p.pause -= dt;
      p.anim.play('idle', dt / meta.clips!.idle.dur, dt);
    } else if (o) {
      // anda ao lado do dono, do lado de dentro da calçada
      const fx = Math.cos(o.yaw), fz = -Math.sin(o.yaw);
      const dx = o.x + fx * 0.5 - fz * 0.55 - p.x, dz = o.z + fz * 0.5 + fx * 0.55 - p.z, d = Math.hypot(dx, dz);
      const moving = o.fall <= 0 && o.pause <= 0;
      if (d > (moving ? 0.08 : 0.5)) {
        const sp = Math.min(5, moving ? o.speed + (d - 0.1) * 1.5 : d * 1.5), st = Math.min(d, sp * dt);
        p.x += (dx / d) * st; p.z += (dz / d) * st;
        if (d > 0.5) this.turn(p, dx, dz, dt); else this.turn(p, fx, fz, dt);
        this.step(p, sp > 2.4 ? 'run' : 'walk', sp, dt, meta);
      } else if (moving) { this.turn(p, fx, fz, dt); this.step(p, 'walk', o.speed, dt, meta); }
      else p.anim.play(o.fall > 0 ? 'idle' : 'sniff', dt / meta.clips![o.fall > 0 ? 'idle' : 'sniff'].dur, dt);
    } else this.walk(p, dt, meta);
    this.draw(p);
  }

  private draw(p: Ped) {
    this.e3.set(0, p.yaw, 0);
    this.q.setFromEuler(this.e3);
    this.pos.set(p.x, this.H(p.x, p.z) + 0.06, p.z);
    this.m4.compose(this.pos, this.q, this.sc.setScalar(p.scale));
    this.herds.get(p.model)!.herd.set(p.slot, this.m4, p.anim.a, p.anim.b, p.anim.w);
  }
}
