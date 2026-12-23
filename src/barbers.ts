import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Place } from './mapTypes';
import { Props, frame, box, cyl, isBarber, nameHash, type H } from './places';
import { Herd, Player3D, type CrowdName, type ModelKit, type SlotColors, type View } from './crowd';
import { rng, pick, SKIN, HAIR, SHIRT, PANTS } from './bars';

/**
 * Barbearias: um salão envidraçado na frente da fachada, com as portas abertas, poste listrado girando,
 * chão xadrez, espelho e bancada; o barbeiro corta o cabelo do cliente (de capa) na cadeira
 * e, se couber, outro cliente espera no banco lendo jornal.
 * Referencial: origem no chão da fachada, +Z = para a rua, +X = ao longo da fachada.
 */

const NEAR = 120;
const AD = 2.3; // fundo do salão

type Who = { herd: number; i: number; m: THREE.Matrix4; anim: Player3D | null; speed: number };
interface Shop { x: number; z: number; people: Who[] }

const WALLS = ['#f4f1ea', '#e9eef2', '#2b2b2b', '#f2e6d0'];
const CHAIR = ['#8e1b1b', '#1b1b1b', '#5a3a22'];
const CAPE = ['#f5f5f5', '#1c1c1c', '#2f4f7f'];

/** listras do poste de barbeiro (a textura corre para dar a ilusão de giro) */
function poleTexture() {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, 64, 128);
  const band = (color: string, off: number) => {
    g.fillStyle = color;
    for (let k = -2; k < 4; k++) {
      const y = k * 64 + off;
      g.beginPath();
      g.moveTo(0, y); g.lineTo(64, y + 32); g.lineTo(64, y + 50); g.lineTo(0, y + 18);
      g.fill();
    }
  };
  band('#d32f2f', 0);
  band('#1e4fb5', 32);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(1, 2);
  return t;
}

export class Barbers {
  private readonly shops: Shop[] = [];
  private readonly herds: Herd[] = [];
  private poleTex: THREE.Texture | null = null;

  constructor(places: Place[], scene: THREE.Scene, physics: RAPIER.World, H: H, kit: ModelKit) {
    const solid = new Props(), glow = new Props(), shell = new Props(), glass = new Props();
    const herdNames: CrowdName[] = ['barber', 'man'];
    const people: { herd: number; m: THREE.Matrix4; colors: SlotColors; shop: Shop; cut: boolean }[] = [];
    const poles: THREE.Matrix4[] = [];
    const seen = new Set<number>();

    for (const p of places) {
      if (!isBarber(p) || p.s || seen.has(p.b)) continue;
      seen.add(p.b);
      const r = rng(nameHash(p.n) ^ 0x5bd1e995);
      const f = frame(p, H, physics, solid, glow);
      const { put, collideBox } = f;
      const ca = Math.cos(p.a), sa = Math.sin(p.a);
      const toW = (lx: number, lz: number): [number, number] => [p.x + lx * ca + lz * sa, p.z - lx * sa + lz * ca];
      const shop: Shop = { x: p.x, z: p.z, people: [] };
      this.shops.push(shop);
      // paredes e teto do salão não fazem sombra: senão o interior fica escuro
      const wall = (g: THREE.BufferGeometry, c: THREE.ColorRepresentation, lx: number, ly: number, lz: number) => {
        const [wx, wz] = toW(lx, lz);
        shell.add(g, c, new THREE.Matrix4().makeTranslation(wx, f.g0 + ly, wz).multiply(new THREE.Matrix4().makeRotationY(p.a)));
      };
      const pane = (g: THREE.BufferGeometry, lx: number, ly: number, lz: number, rotY = 0) => {
        const [wx, wz] = toW(lx, lz);
        glass.add(g, '#bfe3f2', new THREE.Matrix4().makeTranslation(wx, f.g0 + ly, wz).multiply(new THREE.Matrix4().makeRotationY(p.a + rotY)));
      };
      const person = (herd: number, lx: number, lz: number, dx: number, dz: number, cut: boolean) => {
        const [wx, wz] = toW(lx, lz);
        const wdx = dx * ca + dz * sa, wdz = -dx * sa + dz * ca;
        const m = new THREE.Matrix4().makeRotationY(Math.atan2(-wdz, wdx)).setPosition(wx, f.g0, wz);
        const colors: SlotColors = {
          skin: new THREE.Color(pick(r, SKIN)), hair: new THREE.Color(pick(r, HAIR)),
          shirt: new THREE.Color(herd === 0 ? pick(r, ['#111111', '#f5f5f5', '#3b3b3b']) : pick(r, SHIRT)), pants: new THREE.Color(pick(r, PANTS)),
        };
        people.push({ herd, m, colors, shop, cut });
      };

      // largura: sem invadir a frente das lojas vizinhas do mesmo prédio
      let half = Math.min((p.el ?? 6) - 0.4, 5.4) / 2;
      for (const q of places) {
        if (q === p || q.b !== p.b || Math.abs(Math.sin(q.a - p.a)) > 0.3 || Math.cos(q.a - p.a) < 0) continue;
        half = Math.min(half, Math.abs((q.x - p.x) * ca - (q.z - p.z) * sa) - q.w / 2 - 0.3);
      }
      const AW = Math.max(3.6, half * 2), x0 = -AW / 2, x1 = AW / 2;
      const HT = p.m - 0.45 >= 2.35 ? Math.min(2.6, p.m - 0.45) : 2.35; // altura do teto (abaixo da placa, se couber)
      const wc = pick(r, WALLS), chairC = pick(r, CHAIR);

      // ---------- casca: chão xadrez, paredes, teto, faixa tricolor ----------
      for (let x = x0, i = 0; x < x1 - 0.01; x += 0.4, i++)
        for (let z = 0, k = 0; z < AD - 0.01; z += 0.4, k++)
          put(box(Math.min(0.4, x1 - x), 0.03, Math.min(0.4, AD - z)), (i + k) % 2 ? '#1a1a1a' : '#f2f2f2', x + Math.min(0.2, (x1 - x) / 2), 0.015, z + Math.min(0.2, (AD - z) / 2), { atOrigin: true });
      for (const sx of [x0 + 0.05, x1 - 0.05]) {
        wall(box(0.1, HT, AD), wc, sx, HT / 2, AD / 2);
        collideBox(sx, HT / 2, AD / 2, 0.05, HT / 2, AD / 2);
      }
      wall(box(AW, 0.12, AD + 0.1), '#d9d9d9', 0, HT + 0.06, AD / 2 + 0.05);
      wall(box(AW - 0.2, HT, 0.04), '#5a3e2b', 0, HT / 2, 0.03); // painel de madeira no fundo
      for (const [k, c] of ['#d32f2f', '#f5f5f5', '#1e4fb5'].entries()) wall(box(AW, 0.1, 0.04), c, 0, HT - 0.06 - k * 0.1, AD + 0.08);
      put(box(AW * 0.6, 0.03, 0.25), '#fffbe8', 0, HT - 0.02, AD / 2, { atOrigin: true, glow: true }); // luminária

      // ---------- frente envidraçada, portas abertas para fora ----------
      const DH = HT - 0.32, DWh = 0.75;
      for (const [a, b] of [[x0 + 0.1, -DWh], [DWh, x1 - 0.1]]) {
        const w = b - a, cx = (a + b) / 2;
        put(box(w, 0.3, 0.08), '#222222', cx, 0.15, AD - 0.04, { atOrigin: true }); // rodapé
        pane(box(w, DH - 0.3, 0.02), cx, 0.3 + (DH - 0.3) / 2, AD - 0.04);
        put(box(w, 0.05, 0.07), '#222222', cx, DH, AD - 0.04, { atOrigin: true });
        collideBox(cx, DH / 2, AD - 0.04, w / 2, DH / 2, 0.05);
      }
      for (const s of [-1, 1]) {
        const hx = s * DWh;
        put(box(0.06, DH, 0.08), '#222222', hx, DH / 2, AD - 0.04, { atOrigin: true }); // batente
        // folha aberta, girada 90° para fora (colada na dobradiça)
        pane(box(0.02, DH - 0.12, DWh - 0.06), hx + s * 0.03, DH / 2, AD + DWh / 2);
        put(box(0.04, 0.05, DWh), '#222222', hx + s * 0.03, DH - 0.03, AD + DWh / 2, { atOrigin: true });
        put(box(0.04, 0.05, DWh), '#222222', hx + s * 0.03, 0.06, AD + DWh / 2, { atOrigin: true });
        put(box(0.04, DH - 0.06, 0.04), '#222222', hx + s * 0.03, DH / 2, AD + DWh - 0.02, { atOrigin: true });
      }
      // plaquinha "ABERTO" pendurada na folha da direita
      put(box(0.03, 0.14, 0.34), '#e53935', DWh + 0.06, 1.45, AD + DWh / 2, { atOrigin: true, glow: true });

      // ---------- poste de barbeiro na quina da frente ----------
      {
        const [wx, wz] = toW(x1 + 0.14, AD - 0.15);
        const gy = f.g0;
        put(box(0.16, 0.05, 0.05), '#b0b5ba', x1 + 0.06, 1.6, AD - 0.15, { atOrigin: true });
        put(new THREE.SphereGeometry(0.1, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), '#c9ced3', x1 + 0.14, 2.06, AD - 0.15, { atOrigin: true });
        put(cyl(0.1, 0.05, 12), '#c9ced3', x1 + 0.14, 2.04, AD - 0.15, { atOrigin: true });
        put(cyl(0.1, 0.06, 12), '#c9ced3', x1 + 0.14, 1.15, AD - 0.15, { atOrigin: true });
        put(new THREE.SphereGeometry(0.06, 8, 5), '#c9ced3', x1 + 0.14, 1.08, AD - 0.15, { atOrigin: true });
        poles.push(new THREE.Matrix4().makeTranslation(wx, gy + 1.6, wz));
      }

      // ---------- espelho e bancada na parede da direita ----------
      put(box(0.03, 1.0, 1.5), '#d9ecf2', x1 - 0.12, 1.55, AD / 2, { atOrigin: true, glow: true });
      put(box(0.06, 1.1, 1.6), '#6d4c35', x1 - 0.13, 1.55, AD / 2, { atOrigin: true });
      put(box(0.42, 0.85, 1.5), '#6d4c35', x1 - 0.32, 0.425, AD / 2, { atOrigin: true });
      put(box(0.44, 0.04, 1.52), '#e8e2d6', x1 - 0.32, 0.87, AD / 2, { atOrigin: true });
      for (let k = 0; k < 5; k++) {
        const z = AD / 2 - 0.55 + k * 0.26, c = pick(r, ['#2e7d32', '#1565c0', '#f9a825', '#ffffff', '#6a1b9a']);
        put(cyl(0.03, 0.14 + (k % 2) * 0.05, 8), c, x1 - 0.3, 0.96 + (k % 2) * 0.025, z, { atOrigin: true });
      }

      // ---------- cadeira de barbeiro com o cliente de capa ----------
      const cx = x1 - 1.15, cz = AD / 2;
      put(cyl(0.26, 0.05, 16), '#c9ced3', cx, 0.055, cz, { atOrigin: true });
      put(cyl(0.06, 0.35, 10), '#c9ced3', cx, 0.25, cz, { atOrigin: true });
      put(box(0.52, 0.12, 0.52), chairC, cx, 0.46, cz, { atOrigin: true });
      put(box(0.1, 0.62, 0.5), chairC, cx - 0.28, 0.84, cz, { atOrigin: true });
      put(box(0.08, 0.16, 0.24), chairC, cx - 0.29, 1.24, cz, { atOrigin: true }); // apoio de cabeça
      for (const s of [-1, 1]) put(box(0.46, 0.06, 0.08), '#c9ced3', cx, 0.68, cz + s * 0.29, { atOrigin: true });
      put(box(0.16, 0.04, 0.42), '#c9ced3', cx + 0.45, 0.18, cz, { atOrigin: true }); // descanso de pés
      collideBox(cx, 0.5, cz, 0.3, 0.5, 0.3);
      person(1, cx, cz, 1, 0, false);
      // capa: cobre do pescoço aos joelhos, braços e mãos inclusive
      const cape = new THREE.CylinderGeometry(0.14, 0.56, 0.74, 16, 1, true);
      const cp = cape.getAttribute('position');
      for (let i = 0; i < cp.count; i++) if (cp.getY(i) > 0) cp.setX(i, cp.getX(i) - 0.2); // gola em volta do pescoço
      put(cape, pick(r, CAPE), cx + 0.2, 0.79, cz, { atOrigin: true });
      for (let k = 0; k < 14; k++) put(box(0.05, 0.005, 0.03), pick(r, HAIR), cx - 0.4 + r() * 1.1, 0.033, cz - 0.5 + r() * 1.0, { atOrigin: true }); // cabelo no chão
      // barbeiro atrás da cadeira, cortando
      person(0, cx - 0.6, cz + 0.06, 1, 0, true);

      // ---------- banco de espera com cliente lendo jornal ----------
      if (cx - 0.6 - (x0 + 0.2) > 1.6) {
        const bx = x0 + 0.95;
        put(box(1.3, 0.07, 0.42), '#6d4c35', bx, 0.45, 0.33, { atOrigin: true });
        put(box(1.3, 0.45, 0.06), '#6d4c35', bx, 0.72, 0.1, { atOrigin: true });
        for (const s of [-1, 1]) put(box(0.06, 0.45, 0.4), '#3e2c20', bx + s * 0.6, 0.22, 0.33, { atOrigin: true });
        person(1, bx - 0.25, 0.4, 0, 1, false);
        put(box(0.56, 0.38, 0.01).rotateX(-0.35), '#ecebe4', bx - 0.25, 1.0, 0.86, { atOrigin: true }); // jornal
        put(box(0.5, 0.04, 0.012).rotateX(-0.35), '#444444', bx - 0.25, 1.12, 0.84, { atOrigin: true });
      }
    }

    const s = solid.mesh(new THREE.MeshLambertMaterial({ vertexColors: true }));
    if (s) { s.castShadow = true; s.receiveShadow = true; scene.add(s); }
    const sh = shell.mesh(new THREE.MeshLambertMaterial({ vertexColors: true }));
    if (sh) { sh.receiveShadow = true; scene.add(sh); }
    const gl = glow.mesh(new THREE.MeshBasicMaterial({ vertexColors: true }));
    if (gl) scene.add(gl);
    const gs = glass.mesh(new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.28, depthWrite: false }));
    if (gs) scene.add(gs);
    if (poles.length) {
      this.poleTex = poleTexture();
      const pm = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.075, 0.075, 0.86, 16, 1, true), new THREE.MeshBasicMaterial({ map: this.poleTex }), poles.length);
      poles.forEach((m, i) => pm.setMatrixAt(i, m));
      pm.computeBoundingSphere();
      scene.add(pm);
    }

    herdNames.forEach((n, h) => {
      const mine = people.filter((q) => q.herd === h);
      const herd = new Herd(scene, kit, n, Math.max(1, mine.length));
      this.herds.push(herd);
      mine.forEach((q, i) => {
        herd.setColors(i, q.colors);
        q.shop.people.push({ herd: h, i, m: q.m, anim: q.cut ? new Player3D(herd.meta, Math.random()) : null, speed: 0.85 + Math.random() * 0.3 });
      });
    });
  }

  update(dt: number, x: number, z: number, view: View) {
    if (this.poleTex) this.poleTex.offset.y = (this.poleTex.offset.y + dt * 0.35) % 1;
    for (const s of this.shops) {
      const near = (s.x - x) ** 2 + (s.z - z) ** 2 < NEAR * NEAR;
      for (const w of s.people) {
        const herd = this.herds[w.herd];
        if (!near) { herd.hide(w.i); continue; }
        const clips = herd.meta.clips!;
        if (w.anim) {
          w.anim.play('cut', (dt / clips.cut.dur) * w.speed, dt);
          herd.set(w.i, w.m, w.anim.a, w.anim.b, w.anim.w);
        } else {
          // sentado parado: pose de "beber" com as mãos no colo/na mesa
          const f = clips.drink.start + 40;
          herd.set(w.i, w.m, f, f, 0);
        }
      }
    }
    for (const h of this.herds) h.commit(view);
  }
}
