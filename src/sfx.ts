import * as THREE from 'three';
import type { Traffic, Pedestrians } from './traffic';

/**
 * Efeitos sonoros sintetizados com Web Audio (nenhum arquivo de áudio):
 * motor do carro com marchas, pneu cantando, batidas, buzina, motores do trânsito em 3D,
 * buzinadas de quem fica preso atrás do jogador e gritos de pedestres atropelados.
 */
export interface CarState { speed: number; throttle: number; brake: boolean; handbrake: boolean; vel: THREE.Vector3; fwd: THREE.Vector3; pos: THREE.Vector3 }

const GEARS = [0, 7, 13, 19.5, 26, 34, 99]; // m/s em que cada marcha termina
const VOICES = 6; // motores do trânsito tocando ao mesmo tempo

export class Sfx {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private noiseBuf!: AudioBuffer;
  private engine!: { o1: OscillatorNode; o2: OscillatorNode; lp: BiquadFilterNode; gain: GainNode; rumble: GainNode };
  private screech!: { gain: GainNode; bp: BiquadFilterNode };
  private horn: { stop: () => void } | null = null;
  private voices: { osc: OscillatorNode; osc2: OscillatorNode; lp: BiquadFilterNode; gain: GainNode; pan: PannerNode; id: number }[] = [];
  private lastVel = new THREE.Vector3();
  private crashCooldown = 0;
  private honked = new Map<number, number>();
  private clock = 0;
  private rpm = 900;
  volume = 0.7;

  /** Cria o contexto de áudio (só depois de uma interação do usuário). */
  unlock() {
    if (this.ctx) return;
    const ctx = (this.ctx = new AudioContext());
    this.master = ctx.createGain();
    this.master.gain.value = this.volume;
    this.master.connect(ctx.destination);
    this.noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

    // motor do jogador: dente de serra + quadrada uma oitava acima + ronco de ruído grave
    const o1 = ctx.createOscillator(), o2 = ctx.createOscillator();
    o1.type = 'sawtooth';
    o2.type = 'square';
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 2;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const g2 = ctx.createGain();
    g2.gain.value = 0.35;
    o1.connect(lp);
    o2.connect(g2).connect(lp);
    const rumbleSrc = this.noise(true);
    const rlp = ctx.createBiquadFilter();
    rlp.type = 'lowpass';
    rlp.frequency.value = 140;
    const rumble = ctx.createGain();
    rumble.gain.value = 0;
    rumbleSrc.connect(rlp).connect(rumble).connect(gain);
    lp.connect(gain).connect(this.master);
    o1.start();
    o2.start();
    this.engine = { o1, o2, lp, gain, rumble };

    // pneu cantando: ruído em banda estreita, aguda
    const sn = this.noise(true);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 2400;
    bp.Q.value = 8;
    const sg = ctx.createGain();
    sg.gain.value = 0;
    sn.connect(bp).connect(sg).connect(this.master);
    this.screech = { gain: sg, bp };

    // vozes de motor para o trânsito (posicionais)
    for (let i = 0; i < VOICES; i++) {
      const osc = ctx.createOscillator(), osc2 = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc2.type = 'triangle';
      const vlp = ctx.createBiquadFilter();
      vlp.type = 'lowpass';
      vlp.frequency.value = 600;
      const vg = ctx.createGain();
      vg.gain.value = 0;
      const pan = this.panner();
      osc.connect(vlp);
      osc2.connect(vlp);
      vlp.connect(vg).connect(pan).connect(this.master);
      osc.start();
      osc2.start();
      this.voices.push({ osc, osc2, lp: vlp, gain: vg, pan, id: -1 });
    }
  }

  private noise(loop: boolean) {
    const src = this.ctx!.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = loop;
    if (loop) src.start(0, Math.random() * 2);
    return src;
  }

  private panner(x = 0, y = 0, z = 0) {
    const p = this.ctx!.createPanner();
    p.panningModel = 'equalpower';
    p.distanceModel = 'inverse';
    p.refDistance = 6;
    p.rolloffFactor = 1.2;
    p.maxDistance = 200;
    p.positionX.value = x;
    p.positionY.value = y;
    p.positionZ.value = z;
    return p;
  }

  /** Buzina do jogador (segurar H). */
  hornOn(on: boolean) {
    if (!this.ctx) return;
    if (on && !this.horn) this.horn = this.honk(null, 0.22, 999);
    else if (!on && this.horn) { this.horn.stop(); this.horn = null; }
  }

  /** Buzina de dois tons; `at` = posição (null = no carro do jogador). */
  private honk(at: THREE.Vector3 | null, level: number, dur: number, pitch = 1) {
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(level, t + 0.02);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 2200;
    const out = at ? this.panner(at.x, at.y, at.z) : this.master;
    if (at) out.connect(this.master);
    g.connect(lp).connect(out);
    const oscs = [400 * pitch, 500 * pitch].map((f) => {
      const o = ctx.createOscillator();
      o.type = 'square';
      o.frequency.value = f;
      o.connect(g);
      o.start(t);
      return o;
    });
    const stop = () => {
      const n = ctx.currentTime;
      g.gain.setTargetAtTime(0, n, 0.03);
      for (const o of oscs) o.stop(n + 0.2);
    };
    if (dur < 999) setTimeout(stop, dur * 1000);
    return { stop };
  }

  /** Pancada: ruído grave + baque senoidal. */
  private crash(at: THREE.Vector3, force: number) {
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const pan = this.panner(at.x, at.y, at.z);
    pan.connect(this.master);
    const n = this.noise(false);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 900 + force * 1500;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.9 * force, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.5 + force * 0.4);
    n.connect(lp).connect(g).connect(pan);
    n.start(t, Math.random());
    n.stop(t + 1.2);
    const thud = ctx.createOscillator();
    thud.frequency.setValueAtTime(110, t);
    thud.frequency.exponentialRampToValueAtTime(40, t + 0.25);
    const tg = ctx.createGain();
    tg.gain.setValueAtTime(0.8 * force, t);
    tg.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
    thud.connect(tg).connect(pan);
    thud.start(t);
    thud.stop(t + 0.4);
  }

  /** Grito: voz sintetizada (dente de serra com vibrato) passando por formantes da vogal "a". */
  scream(at: THREE.Vector3, voice: number, force: number) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime + 0.05;
    const dur = 0.7 + Math.random() * 0.5 + force * 0.3;
    const pan = this.panner(at.x, at.y + 1.5, at.z);
    pan.refDistance = 8;
    pan.connect(this.master);
    const src = ctx.createOscillator();
    src.type = 'sawtooth';
    const f0 = 260 * voice;
    src.frequency.setValueAtTime(f0 * 0.9, t);
    src.frequency.linearRampToValueAtTime(f0 * 2.1, t + 0.12);
    src.frequency.linearRampToValueAtTime(f0 * 1.8, t + dur * 0.6);
    src.frequency.linearRampToValueAtTime(f0 * 1.1, t + dur);
    // vibrato nervoso
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 7 + Math.random() * 3;
    const lfoG = ctx.createGain();
    lfoG.gain.value = f0 * 0.06;
    lfo.connect(lfoG).connect(src.frequency);
    // um pouco de ar (ruído) na voz
    const breath = this.noise(false);
    const bg = ctx.createGain();
    bg.gain.value = 0.15;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(0.55 + force * 0.3, t + 0.05);
    env.gain.setValueAtTime(0.5 + force * 0.3, t + dur * 0.7);
    env.gain.linearRampToValueAtTime(0, t + dur);
    // formantes do "aaa" (F1, F2, F3), um pouco mais altos em vozes agudas
    const k = 0.9 + (voice - 1) * 0.35;
    for (const [f, q, g] of [[850 * k, 6, 1], [1350 * k, 8, 0.6], [2700 * k, 10, 0.35]]) {
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = f;
      bp.Q.value = q;
      const fg = ctx.createGain();
      fg.gain.value = g * 2.2;
      src.connect(bp);
      breath.connect(bg).connect(bp);
      bp.connect(fg).connect(env);
    }
    env.connect(pan);
    src.start(t);
    lfo.start(t);
    breath.start(t, Math.random());
    for (const n of [src, lfo, breath]) n.stop(t + dur + 0.1);
  }

  update(dt: number, camera: THREE.Camera, car: CarState, traffic: Traffic, peds: Pedestrians, paused: boolean) {
    const ctx = this.ctx;
    // eventos são descartados enquanto o áudio não foi liberado
    if (!ctx) { peds.hits.length = 0; return; }
    const now = ctx.currentTime;
    this.clock += dt;
    this.master.gain.setTargetAtTime(paused ? this.volume * 0.25 : this.volume, now, 0.1);

    // ouvinte = câmera
    const L = ctx.listener;
    const f = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    const u = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
    if (L.positionX) {
      L.positionX.value = camera.position.x; L.positionY.value = camera.position.y; L.positionZ.value = camera.position.z;
      L.forwardX.value = f.x; L.forwardY.value = f.y; L.forwardZ.value = f.z;
      L.upX.value = u.x; L.upY.value = u.y; L.upZ.value = u.z;
    }

    // ---- motor do jogador: rotação pela marcha ----
    const v = Math.abs(car.speed);
    let g = 1;
    while (v > GEARS[g] && g < GEARS.length - 1) g++;
    const lo = GEARS[g - 1], hi = GEARS[g];
    let target = 900 + ((v - lo) / (hi - lo)) * 4300;
    if (car.throttle > 0 && v < 1.5) target = 2600; // acelerando parado
    if (car.throttle === 0) target = Math.max(850, target * 0.8);
    this.rpm += (target - this.rpm) * Math.min(1, dt * 7);
    const fEng = (this.rpm / 60) * 2;
    this.engine.o1.frequency.setTargetAtTime(fEng, now, 0.03);
    this.engine.o2.frequency.setTargetAtTime(fEng * 2, now, 0.03);
    this.engine.lp.frequency.setTargetAtTime(220 + car.throttle * 1200 + this.rpm * 0.12, now, 0.05);
    this.engine.gain.gain.setTargetAtTime(0.07 + car.throttle * 0.09 + Math.min(1, v / 30) * 0.03, now, 0.08);
    this.engine.rumble.gain.setTargetAtTime(0.5 + car.throttle * 0.8, now, 0.1);

    // ---- pneu: derrapagem lateral, freio de mão ou freada forte ----
    const lateral = Math.abs(car.vel.x * car.fwd.z - car.vel.z * car.fwd.x);
    let slip = Math.max(0, lateral - 2.2) / 6;
    if (car.handbrake && v > 4) slip = Math.max(slip, 0.6);
    if (car.brake && v > 8) slip = Math.max(slip, 0.35);
    this.screech.gain.gain.setTargetAtTime(Math.min(0.35, slip * 0.35), now, 0.05);
    this.screech.bp.frequency.setTargetAtTime(2000 + Math.min(1, slip) * 900, now, 0.1);

    // ---- batida: variação brusca de velocidade ----
    this.crashCooldown -= dt;
    if (dt > 0) {
      const decel = car.vel.clone().sub(this.lastVel).length() / dt;
      if (decel > 30 && this.crashCooldown <= 0 && !paused) {
        this.crash(car.pos, Math.min(1, decel / 120));
        this.crashCooldown = 0.4;
      }
    }
    this.lastVel.copy(car.vel);

    // ---- motores do trânsito: as VOICES fontes mais próximas ----
    const near = traffic.vehicles
      .filter((o) => o.type !== 'bike')
      .map((o) => ({ o, d: Math.hypot(o.x - car.pos.x, o.z - car.pos.z) }))
      .filter((e) => e.d < 90)
      .sort((a, b) => a.d - b.d)
      .slice(0, VOICES);
    const ids = new Set(near.map((e) => e.o.id));
    for (const vc of this.voices) if (!ids.has(vc.id)) { vc.id = -1; vc.gain.gain.setTargetAtTime(0, now, 0.1); }
    for (const { o } of near) {
      let vc = this.voices.find((x) => x.id === o.id);
      if (!vc) { vc = this.voices.find((x) => x.id === -1); if (!vc) continue; vc.id = o.id; }
      const base = o.type === 'moto' ? 70 : o.type === 'truck' || o.type === 'bus' ? 28 : 40;
      const fq = base * (1 + (o.v % 7) / 7 * 0.9) * (o.type === 'moto' ? 1.4 : 1);
      vc.osc.frequency.setTargetAtTime(fq, now, 0.1);
      vc.osc2.frequency.setTargetAtTime(fq * 2.01, now, 0.1);
      vc.lp.frequency.setTargetAtTime(o.type === 'moto' ? 1400 : 500 + o.v * 25, now, 0.1);
      vc.gain.gain.setTargetAtTime((o.type === 'moto' ? 0.06 : o.type === 'car' ? 0.05 : 0.09) * (0.5 + Math.min(1, o.v / 10)), now, 0.15);
      vc.pan.positionX.setTargetAtTime(o.x, now, 0.05);
      vc.pan.positionY.setTargetAtTime(car.pos.y, now, 0.05);
      vc.pan.positionZ.setTargetAtTime(o.z, now, 0.05);
    }

    // ---- buzinada de quem está preso atrás/na frente do jogador ----
    for (const o of traffic.vehicles) {
      if (!o.blockedByPlayer || o.wait < 1.8 || o.type === 'bike') continue;
      const last = this.honked.get(o.id) ?? -99;
      if (this.clock - last < 4 + Math.random() * 3) continue;
      this.honked.set(o.id, this.clock);
      const pitch = o.type === 'moto' ? 1.5 : o.type === 'truck' || o.type === 'bus' ? 0.6 : 0.9 + Math.random() * 0.25;
      this.honk(new THREE.Vector3(o.x, car.pos.y, o.z), 0.25, Math.random() < 0.5 ? 0.25 : 0.6, pitch);
    }

    // ---- atropelamentos: pancada + grito ----
    for (const h of peds.hits) {
      const at = new THREE.Vector3(h.x, car.pos.y, h.z);
      this.crash(at, 0.35 + h.force * 0.4);
      this.scream(at, h.voice, h.force);
    }
    peds.hits.length = 0;
  }
}
