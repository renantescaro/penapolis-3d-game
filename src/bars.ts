import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Place } from './mapTypes';
import { Props, frame, box, cyl, isBar, nameHash, type H } from './places';
import { Herd, Player3D, type CrowdName, type ModelKit, type SlotColors, type View } from './crowd';

/**
 * Botecos: fachada pintada, toldo listrado, porta de enrolar aberta com balcão, engradados,
 * mesas e cadeiras de plástico na calçada com gente sentada bebendo e, em alguns, o churrasqueiro
 * com o famoso espetinho de gato (placa, carvão em brasa e fumaça).
 * Referencial de cada bar: origem no chão da fachada, +Z = para a rua, +X = ao longo da fachada.
 */

/** só anima/desenha as pessoas dos bares até esta distância do jogador */
const NEAR = 140;
/** bares que nunca têm churrasqueiro (o nome já diz que o negócio é outro) */
const NO_GRILL = /sushi|pizza|boliche|café|restaurante/i;

type Seat = { herd: number; i: number; m: THREE.Matrix4; anim: Player3D; clip: 'drink' | 'idle' | 'grill'; speed: number };
interface Bar { x: number; z: number; seats: Seat[] }

export function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const pick = <T>(r: () => number, a: readonly T[]) => a[Math.floor(r() * a.length)];

// cores
const CHAIRS = [['#d32f2f', '#c62828'], ['#fbc02d', '#f9a825'], ['#f5f5f5', '#e0e0e0'], ['#1565c0', '#0d47a1']] as const;
const WALLS = [['#f2c12e', '#2e6b4f'], ['#e8e0c8', '#8e2b22'], ['#7fb3d5', '#20425e'], ['#f0a35e', '#3b5e2b']] as const;
const AWNINGS = [['#c62828', '#f5f5f5'], ['#2e7d32', '#ffd54f'], ['#1565c0', '#f5f5f5'], ['#ef6c00', '#fff3e0']] as const;
export const SKIN = ['#f1c27d', '#e0ac69', '#c68642', '#8d5524', '#5c3a21', '#ffdbac'];
export const HAIR = ['#1b1210', '#3b2314', '#6b4423', '#a07a4a', '#d6c2a0', '#555555'];
export const SHIRT = ['#c62828', '#1565c0', '#2e7d32', '#f9a825', '#fafafa', '#212121', '#6a1b9a', '#ef6c00', '#00838f', '#f4f4f4'];
export const PANTS = ['#1f2a44', '#2b2b30', '#4e5d6c', '#6d4c41', '#c8b98f', '#37474f'];

/** placa de papelão escrita à mão */
function catSign() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 192;
  const g = c.getContext('2d')!;
  g.fillStyle = '#c9a46b';
  g.fillRect(0, 0, 256, 192);
  g.fillStyle = 'rgba(90,60,20,0.25)';
  for (let i = 0; i < 9; i++) g.fillRect(0, 10 + i * 21, 256, 2);
  g.textAlign = 'center';
  g.fillStyle = '#1a1a1a';
  g.font = 'bold 40px "Comic Sans MS", "Segoe Print", cursive';
  g.fillText('ESPETO', 128, 50);
  g.fillText('DE GATO', 128, 96);
  g.fillStyle = '#b71c1c';
  g.font = 'bold 44px "Comic Sans MS", "Segoe Print", cursive';
  g.fillText('R$ 5,00', 128, 150);
  g.strokeStyle = '#1a1a1a';
  g.lineWidth = 3;
  g.beginPath(); // carinha de gato
  g.arc(214, 170, 12, 0, Math.PI * 2);
  g.moveTo(204, 162); g.lineTo(205, 150); g.lineTo(212, 158);
  g.moveTo(224, 162); g.lineTo(223, 150); g.lineTo(216, 158);
  g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** fumaça das churrasqueiras: um único Points animado na GPU */
function smoke(points: THREE.Vector3[]) {
  const PER = 14, n = points.length * PER;
  const pos = new Float32Array(n * 3), seed = new Float32Array(n);
  points.forEach((p, i) => {
    for (let k = 0; k < PER; k++) {
      pos.set([p.x, p.y, p.z], (i * PER + k) * 3);
      seed[i * PER + k] = k / PER + Math.random() * 0.05;
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uScale: { value: 600 } },
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      uniform float uTime, uScale;
      attribute float aSeed;
      varying float vA;
      void main() {
        float life = fract(uTime * 0.22 + aSeed);
        vec3 p = position + vec3(sin(aSeed * 40.0 + uTime) * 0.25 * life + life * 0.6, life * 3.2, cos(aSeed * 23.0) * 0.25 * life);
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = (0.5 + life * 1.8) * uScale / -mv.z;
        vA = (1.0 - life) * smoothstep(0.0, 0.08, life) * 0.6;
      }`,
    fragmentShader: /* glsl */ `
      varying float vA;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        if (d > 0.5) discard;
        gl_FragColor = vec4(vec3(0.82), vA * (1.0 - d * 2.0));
      }`,
  });
  const pts = new THREE.Points(g, mat);
  pts.frustumCulled = false;
  return pts;
}

export class Bars {
  private readonly bars: Bar[] = [];
  private readonly herds: Herd[] = [];
  private smoke: THREE.Points | null = null;
  private time = 0;

  constructor(places: Place[], scene: THREE.Scene, physics: RAPIER.World, H: H, kit: ModelKit) {
    const solid = new Props(), glow = new Props();
    const herdNames: CrowdName[] = ['drinker', 'drinkerW', 'griller'];
    const people: { herd: number; m: THREE.Matrix4; clip: Seat['clip']; colors: SlotColors; bar: Bar }[] = [];
    const smokeAt: THREE.Vector3[] = [];
    const signs: THREE.Matrix4[] = [];
    const seen = new Set<number>();

    for (const p of places) {
      if (!isBar(p) || p.s) continue;
      if (seen.has(p.b)) continue; // dois bares no mesmo prédio: um só arranjo
      seen.add(p.b);
      const r = rng(nameHash(p.n));
      const f = frame(p, H, physics, solid, glow);
      const { put, collideBox } = f;
      const ca = Math.cos(p.a), sa = Math.sin(p.a);
      const toW = (lx: number, lz: number): [number, number] => [p.x + lx * ca + lz * sa, p.z - lx * sa + lz * ca];
      const bar: Bar = { x: p.x, z: p.z, seats: [] };
      this.bars.push(bar);
      /** pessoa em (lx, lz) olhando para a direção local (dx, dz) */
      const person = (herd: number, lx: number, lz: number, dx: number, dz: number, clip: Seat['clip']) => {
        const [wx, wz] = toW(lx, lz);
        // direção no mundo -> ângulo: o modelo olha para +X
        const wdx = dx * ca + dz * sa, wdz = -dx * sa + dz * ca;
        const m = new THREE.Matrix4().makeRotationY(Math.atan2(-wdz, wdx)).setPosition(wx, H(wx, wz), wz);
        const woman = herd === 1;
        const colors: SlotColors = {
          skin: new THREE.Color(pick(r, SKIN)), hair: new THREE.Color(pick(r, HAIR)),
          shirt: new THREE.Color(clip === 'grill' ? '#f4f4f4' : pick(r, SHIRT)), pants: new THREE.Color(pick(r, PANTS)),
        };
        if (woman && r() < 0.3) colors.hair = new THREE.Color('#c58b3c');
        people.push({ herd, m, clip, colors, bar });
      };

      const el = p.el ?? 6;
      // largura usada da fachada: sem passar por cima das placas das lojas vizinhas do mesmo prédio
      let half = Math.min(el - 0.4, 12) / 2;
      for (const q of places) {
        if (q === p || q.b !== p.b || Math.abs(Math.sin(q.a - p.a)) > 0.3 || Math.cos(q.a - p.a) < 0) continue;
        const along = Math.abs((q.x - p.x) * ca - (q.z - p.z) * sa);
        half = Math.min(half, along - q.w / 2 - 0.3);
      }
      const W = Math.max(3.4, half * 2);
      const WT = Math.max(W, Math.min(el - 0.4, 10)); // mesas e churrasqueira podem ocupar a calçada dos vizinhos
      const D = Math.max(1.7, Math.min(p.f, 6.5)); // fundo usado da calçada
      const [wall, tile] = pick(r, WALLS);
      const [ca1, ca2] = pick(r, AWNINGS);
      const [chairC, chairD] = pick(r, CHAIRS);

      // ---------- fachada ----------
      const top = p.m - 0.45 >= 2.25 ? Math.min(2.6, p.m - 0.45) : p.m + 0.55; // topo do toldo (abaixo da placa, se couber)
      put(box(W, top, 0.04), wall, 0, top / 2, 0.03, { atOrigin: true }); // parede pintada
      put(box(W, 1.0, 0.05), tile, 0, 0.5, 0.04, { atOrigin: true }); // barra de azulejo
      for (let x = -W / 2 + 0.15; x < W / 2; x += 0.15) put(box(0.01, 1.0, 0.055), '#ffffff', x, 0.5, 0.04, { atOrigin: true }); // rejunte
      put(box(W, 0.01, 0.055), '#ffffff', 0, 0.5, 0.04, { atOrigin: true });
      // porta de enrolar aberta: vão escuro e o rolo em cima
      const DW = Math.min(2.6, W - 1.2), DH = Math.min(2.3, top - 0.15);
      put(box(DW, DH, 0.06), '#1c1612', 0, DH / 2, 0.06, { atOrigin: true });
      put(cyl(0.13, DW + 0.1, 10).rotateZ(Math.PI / 2), '#8f969c', 0, DH + 0.1, 0.16, { atOrigin: true });
      put(box(DW - 0.2, 0.05, 0.05), '#fff3c4', 0, DH - 0.1, 0.1, { atOrigin: true, glow: true }); // lâmpada lá dentro
      // balcão na porta, com estufa de salgados e garrafas
      put(box(DW, 1.0, 0.5), '#e9e4d8', 0, 0.5, 0.33);
      put(box(DW, 0.9, 0.02), '#3d6fa6', 0, 0.48, 0.59); // azulejo azul na frente do balcão
      put(box(DW + 0.1, 0.06, 0.6), '#7a5232', 0, 1.03, 0.33); // tampo de madeira
      put(box(0.6, 0.34, 0.38), '#cfe8f0', -DW / 2 + 0.45, 1.23, 0.33); // estufa
      for (let k = 0; k < 4; k++) put(new THREE.SphereGeometry(0.045, 6, 4), '#d99a3d', -DW / 2 + 0.27 + k * 0.12, 1.12, 0.33);
      for (let k = 0; k < 5; k++) bottle(put, DW / 2 - 0.25 - k * 0.14, 1.06, 0.3 + (k % 2) * 0.1, k % 3 ? '#5a2d0c' : '#1e5e20');
      collideBox(0, 0.5, 0.33, DW / 2, 0.5, 0.27);
      // banquetas na frente do balcão e gente bebendo em pé
      for (let k = 0; k < 3; k++) {
        const x = -DW / 2 + 0.5 + k * ((DW - 1) / 2);
        put(cyl(0.18, 0.05, 12), '#b71c1c', x, 0.72, 0.95);
        put(cyl(0.03, 0.7, 6), '#9e9e9e', x, 0.35, 0.95);
      }
      const standing = 1 + Math.floor(r() * 2);
      for (let k = 0; k < standing; k++) person(r() < 0.75 ? 0 : 1, (k ? 0.55 : -0.45) + (r() - 0.5) * 0.2, 1.0, (r() - 0.5) * 0.6, -1, 'idle');
      // engradados empilhados num canto
      const cx = -DW / 2 - 0.35;
      for (let k = 0; k < 3 + Math.floor(r() * 3); k++) {
        const c = k % 2 ? '#e53935' : '#fbc02d';
        put(box(0.5, 0.3, 0.35), c, cx + (k % 2) * 0.02, 0.15 + k * 0.3, 0.3);
        for (let b = 0; b < 3; b++) put(cyl(0.03, 0.05, 6), '#5a2d0c', cx - 0.15 + b * 0.15, 0.31 + k * 0.3, 0.3);
      }
      collideBox(cx, 0.6, 0.3, 0.27, 0.6, 0.2);

      // ---------- toldo listrado, com cordão de lâmpadas ----------
      const AD = Math.min(1.6, D - 0.1), drop = 0.3, slope = Math.atan2(drop, AD), len = Math.hypot(AD, drop);
      const N = Math.max(4, Math.round(W / 0.5)), sw = W / N;
      for (let k = 0; k < N; k++) {
        const c = k % 2 ? ca1 : ca2, x = -W / 2 + sw * (k + 0.5);
        put(box(sw, 0.04, len).rotateX(slope), c, x, top - drop / 2, AD / 2 + 0.05, { atOrigin: true });
        put(box(sw, 0.22, 0.02), c, x, top - drop - 0.11, AD + 0.06, { atOrigin: true }); // aba
      }
      for (let x = -W / 2 + 0.25; x < W / 2; x += 0.5) put(new THREE.SphereGeometry(0.045, 6, 4), '#ffe9a8', x, top - drop - 0.3 - 0.06 * Math.cos(x * 6.3), AD + 0.04, { atOrigin: true, glow: true });

      // ---------- churrasqueira (em alguns) ----------
      const grill = !NO_GRILL.test(p.n) && WT >= 4.5 && r() < 0.7;
      let xr = WT / 2 - 0.3; // limite direito das mesas
      if (grill) {
        const gx = WT / 2 - 0.85, gz = Math.min(D - 0.45, 1.5), GT = 0.92;
        xr = gx - 0.9;
        for (const [lx, lz] of [[-0.5, -0.12], [0.5, -0.12], [-0.5, 0.12], [0.5, 0.12]]) put(box(0.04, GT - 0.2, 0.04), '#2b2b2b', gx + lx, (GT - 0.2) / 2, gz + lz);
        put(box(1.15, 0.2, 0.32), '#3a3a3a', gx, GT - 0.1, gz); // caixa do carvão
        put(box(1.08, 0.03, 0.26), '#ff6d1f', gx, GT - 0.02, gz, { glow: true }); // brasa
        for (let k = 0; k < 6; k++) put(box(0.08, 0.04, 0.08), k % 2 ? '#ffab40' : '#d84315', gx - 0.45 + k * 0.18, GT - 0.01, gz + (k % 3 - 1) * 0.07, { glow: true });
        // espetos atravessados na grelha
        for (let k = 0; k < 7; k++) {
          const x = gx - 0.48 + k * 0.13;
          put(box(0.012, 0.012, 0.52), '#c4a57a', x, GT + 0.04, gz + 0.05);
          for (let q = 0; q < 3; q++) put(box(0.05, 0.045, 0.05), q === 1 && k % 3 === 0 ? '#c99b4a' : '#7a3b1c', x, GT + 0.045, gz - 0.06 + q * 0.07);
        }
        // o espeto de gato: assado inteiro, com orelhas e rabo
        {
          const kx = gx + 0.43, kz = gz, ky = GT + 0.09, roast = '#8a4a22';
          put(box(0.012, 0.012, 0.6), '#c4a57a', kx, ky, kz + 0.04);
          put(new THREE.SphereGeometry(1, 10, 7).scale(0.06, 0.055, 0.14), roast, kx, ky, kz);
          put(new THREE.SphereGeometry(0.05, 9, 7), roast, kx, ky + 0.02, kz + 0.17);
          for (const s of [-1, 1]) put(new THREE.ConeGeometry(0.022, 0.05, 4), '#6b3416', kx + s * 0.028, ky + 0.075, kz + 0.17);
          put(new THREE.CylinderGeometry(0.012, 0.008, 0.16, 5).rotateX(Math.PI / 2 - 0.4), '#6b3416', kx, ky + 0.03, kz - 0.2);
          for (const [lx, lz] of [[-0.04, 0.08], [0.04, 0.08], [-0.04, -0.08], [0.04, -0.08]]) put(cyl(0.012, 0.08, 5), '#6b3416', kx + lx, ky - 0.06, kz + lz);
        }
        collideBox(gx, GT / 2, gz, 0.58, GT / 2, 0.18);
        // placa de papelão encostada no pé da churrasqueira, virada para a rua
        const [sx, sz] = toW(gx - 0.2, gz + 0.19);
        signs.push(new THREE.Matrix4().makeRotationY(p.a).multiply(new THREE.Matrix4().makeRotationX(-0.12)).setPosition(sx, H(sx, sz) + 0.4, sz));
        const [mx, mz] = toW(gx, gz);
        smokeAt.push(new THREE.Vector3(mx, H(mx, mz) + GT + 0.1, mz));
        // churrasqueiro atrás da grelha, de frente para a rua (a mão direita fica em -X local)
        person(2, gx + 0.08, gz - 0.44, 0, 1, 'grill');
        // isopor de cerveja do lado
        put(box(0.5, 0.4, 0.35), '#f5f5f5', gx - 0.05, 0.2, gz + 0.62 > D - 0.2 ? gz - 0.9 : gz + 0.62);
      }

      // ---------- mesas e cadeiras de plástico ----------
      const rows: number[] = [Math.min(D - 0.7, 1.35)];
      if (D >= 3.6) rows.push(rows[0] + 1.9);
      if (D >= 5.6) rows.push(rows[0] + 3.8);
      for (const [ri, tz] of rows.entries()) {
        const xs: number[] = [];
        const span = (a: number, b: number) => { for (let x = a; x <= b; x += 1.9) xs.push(x); };
        if (ri === 0) { span(-WT / 2 + 0.8, -DW / 2 - 0.75); span(DW / 2 + 0.75, xr - 0.45); }
        else span(-WT / 2 + 0.8, (grill && tz < 3 ? xr : WT / 2 - 0.3) - 0.45);
        for (const tx of xs) {
          // mesa
          put(box(0.72, 0.03, 0.72), chairC, tx, 0.72, tz);
          for (const [lx, lz] of [[-0.3, -0.3], [0.3, -0.3], [-0.3, 0.3], [0.3, 0.3]]) put(box(0.04, 0.71, 0.04), chairD, tx + lx, 0.355, tz + lz);
          collideBox(tx, 0.37, tz, 0.36, 0.37, 0.36);
          // na mesa: garrafas de 600 ml, copos e às vezes uma porção
          for (let k = 0; k < 1 + Math.floor(r() * 3); k++) bottle(put, tx - 0.18 + k * 0.17, 0.735, tz + (r() - 0.5) * 0.2, '#5a2d0c');
          if (r() < 0.5) {
            put(cyl(0.12, 0.02, 14), '#fafafa', tx + 0.1, 0.745, tz - 0.12);
            for (let k = 0; k < 5; k++) put(box(0.04, 0.03, 0.04), r() < 0.5 ? '#d99a3d' : '#7a3b1c', tx + 0.05 + (k % 3) * 0.05, 0.765, tz - 0.16 + (k >> 1) * 0.05);
          }
          // cadeiras em volta (para trás só se couber); cada uma com alguém sentado ou não
          const sides: [number, number][] = [[-1, 0], [1, 0]];
          if (tz - 0.7 > 0.25) sides.push([0, -1]);
          if (tz + 0.7 < D) sides.push([0, 1]);
          let seated = 0;
          sides.forEach(([dx, dz], k) => {
            const cx2 = tx + dx * 0.62, cz2 = tz + dz * 0.62;
            chair(put, cx2, cz2, dx, dz, chairC, chairD);
            const last = k === sides.length - 1 && !seated;
            if (last || r() < 0.65) {
              seated++;
              person(r() < 0.62 ? 0 : 1, cx2 - dx * 0.05, cz2 - dz * 0.05, -dx, -dz, 'drink');
            }
          });
        }
      }
    }

    const shared = new THREE.MeshLambertMaterial({ vertexColors: true });
    const s = solid.mesh(shared);
    if (s) { s.castShadow = true; s.receiveShadow = true; scene.add(s); }
    const gl = glow.mesh(new THREE.MeshBasicMaterial({ vertexColors: true }));
    if (gl) scene.add(gl);
    if (signs.length) {
      const sm = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.62, 0.46), new THREE.MeshLambertMaterial({ map: catSign(), side: THREE.DoubleSide }), signs.length);
      signs.forEach((m, i) => sm.setMatrixAt(i, m));
      sm.computeBoundingSphere();
      scene.add(sm);
    }
    if (smokeAt.length) {
      this.smoke = smoke(smokeAt);
      scene.add(this.smoke);
    }

    // pessoas: um lote por modelo
    herdNames.forEach((n, h) => {
      const mine = people.filter((q) => q.herd === h);
      const herd = new Herd(scene, kit, n, Math.max(1, mine.length));
      this.herds.push(herd);
      mine.forEach((q, i) => {
        herd.setColors(i, q.colors);
        const anim = new Player3D(herd.meta, Math.random());
        q.bar.seats.push({ herd: h, i, m: q.m, anim, clip: q.clip, speed: 0.8 + Math.random() * 0.45 });
      });
    });
  }

  update(dt: number, x: number, z: number, view: View) {
    this.time += dt;
    if (this.smoke) (this.smoke.material as THREE.ShaderMaterial).uniforms.uTime.value = this.time;
    for (const b of this.bars) {
      const near = (b.x - x) ** 2 + (b.z - z) ** 2 < NEAR * NEAR;
      for (const s of b.seats) {
        const herd = this.herds[s.herd];
        if (!near) { herd.hide(s.i); continue; }
        const c = herd.meta.clips![s.clip];
        s.anim.play(s.clip, (dt / c.dur) * s.speed, dt);
        herd.set(s.i, s.m, s.anim.a, s.anim.b, s.anim.w);
      }
    }
    for (const h of this.herds) h.commit(view);
  }
}

export type Put = ReturnType<typeof frame>['put'];

/** garrafa de cerveja de 600 ml em pé, com a base em y */
export function bottle(put: Put, x: number, y: number, z: number, c: string) {
  put(cyl(0.038, 0.17, 8), c, x, y + 0.085, z);
  put(new THREE.CylinderGeometry(0.014, 0.038, 0.06, 8), c, x, y + 0.2, z);
  put(cyl(0.015, 0.03, 6), '#e0e0e0', x, y + 0.245, z);
}

/** cadeira de plástico com o encosto do lado (dx, dz) — de costas para a mesa fica o encosto */
export function chair(put: Put, x: number, z: number, dx: number, dz: number, c: string, d: string) {
  put(box(0.44, 0.04, 0.44), c, x, 0.44, z);
  for (const [lx, lz] of [[-0.19, -0.19], [0.19, -0.19], [-0.19, 0.19], [0.19, 0.19]]) put(box(0.035, 0.44, 0.035), d, x + lx, 0.22, z + lz);
  const bx = x + dx * 0.21, bz = z + dz * 0.21;
  put(box(dx ? 0.04 : 0.44, 0.42, dx ? 0.44 : 0.04), c, bx, 0.67, bz);
}
