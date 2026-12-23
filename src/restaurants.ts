import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Place } from './mapTypes';
import { Props, frame, box, cyl, foodKind, nameHash, type FoodKind, type H } from './places';
import { Herd, Player3D, type CrowdName, type ModelKit, type SlotColors, type View } from './crowd';
import { rng, pick, bottle, chair, SKIN, HAIR, SHIRT, PANTS, type Put } from './bars';

/**
 * Restaurantes, lanchonetes, pizzarias, sorveterias e docerias: fachada aberta e iluminada, toldo com
 * babado, cavalete com o cardápio e mesas com toalha na calçada (guarda-sol nas de fora), com a comida
 * do ramo nos pratos e gente comendo de garfo; um garçom espera na porta.
 * Referencial: origem no chão da fachada, +Z = para a rua, +X = ao longo da fachada.
 */

const NEAR = 110;
const CHUNK = 300; // m: as peças fixas são juntadas por região, para o corte por visão funcionar

type Who = { herd: number; i: number; m: THREE.Matrix4; anim: Player3D; clip: 'eat' | 'idle'; speed: number };
interface Shop { x: number; z: number; people: Who[] }

const CLOTH = [['#f5f5f5', '#c62828'], ['#c62828', '#f5f5f5'], ['#f5f5f5', '#2e7d32'], ['#fff3e0', '#e65100'], ['#e3f2fd', '#1565c0']] as const;
const AWNING = ['#8e1b1b', '#1b5e20', '#0d47a1', '#e65100', '#4a148c', '#3e2723'];
const WALL = ['#fff3e0', '#fbe9e7', '#f1f8e9', '#fffde7', '#efebe9'];
const CHAIRS = [['#5d4037', '#3e2723'], ['#9e9e9e', '#616161'], ['#f5f5f5', '#bdbdbd'], ['#c62828', '#8e1b1b']] as const;

const MENU: Record<FoodKind, [string, string, string]> = {
  prato: ['PRATO FEITO', 'arroz, feijão, bife', 'R$ 22,00'],
  pizza: ['PIZZA GRANDE', 'calabresa / mussarela', 'R$ 49,90'],
  lanche: ['X-SALADA', 'com batata frita', 'R$ 18,00'],
  sushi: ['COMBINADO', '20 peças', 'R$ 59,90'],
  acai: ['AÇAÍ 500 ml', 'com granola e leite em pó', 'R$ 20,00'],
  doce: ['FATIA DE BOLO', 'e cafezinho', 'R$ 9,00'],
};
/** lousa do cavalete */
function menuTexture(kind: FoodKind) {
  const c = document.createElement('canvas');
  c.width = 192;
  c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = '#5b3a1e';
  g.fillRect(0, 0, 192, 256);
  g.fillStyle = '#1f2a24';
  g.fillRect(10, 10, 172, 236);
  g.textAlign = 'center';
  g.fillStyle = '#fafafa';
  g.font = 'bold 26px "Segoe Print", "Comic Sans MS", cursive';
  g.fillText('HOJE', 96, 48);
  const [a, b, price] = MENU[kind];
  g.fillStyle = '#ffe082';
  g.font = `bold ${a.length > 11 ? 21 : 24}px "Segoe Print", "Comic Sans MS", cursive`;
  g.fillText(a, 96, 100);
  g.fillStyle = '#e0e0e0';
  g.font = '15px "Segoe Print", "Comic Sans MS", cursive';
  g.fillText(b, 96, 132);
  g.fillStyle = '#ff8a80';
  g.font = 'bold 30px "Segoe Print", "Comic Sans MS", cursive';
  g.fillText(price, 96, 190);
  g.strokeStyle = '#fafafa';
  g.setLineDash([6, 6]);
  g.strokeRect(20, 64, 152, 150);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** a comida de uma pessoa, no lugar dela na mesa (centro do prato em x, z; tampo em y) */
function food(put: Put, kind: FoodKind, x: number, y: number, z: number, r: () => number) {
  const plate = (rad = 0.12) => put(cyl(rad, 0.015, 14), '#fafafa', x, y + 0.008, z);
  switch (kind) {
    case 'prato':
      plate();
      put(new THREE.SphereGeometry(0.05, 8, 5).scale(1, 0.45, 1), '#f7f3e8', x - 0.04, y + 0.02, z - 0.02); // arroz
      put(new THREE.SphereGeometry(0.045, 8, 5).scale(1, 0.4, 1), '#4e2c1a', x + 0.04, y + 0.02, z - 0.03); // feijão
      put(box(0.07, 0.02, 0.05), '#7a3b1c', x, y + 0.025, z + 0.045); // bife
      put(new THREE.SphereGeometry(0.03, 6, 4).scale(1, 0.5, 1), '#43a047', x + 0.06, y + 0.022, z + 0.04); // salada
      break;
    case 'pizza':
      put(cyl(0.11, 0.012, 14), '#fafafa', x, y + 0.007, z);
      put(new THREE.CylinderGeometry(0.08, 0.08, 0.015, 3, 1, false, 0, Math.PI / 4), '#e0a040', x, y + 0.02, z); // fatia
      break;
    case 'lanche':
      put(box(0.2, 0.01, 0.16), '#c62828', x, y + 0.005, z); // bandeja de papel
      put(new THREE.SphereGeometry(0.05, 8, 5, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.7, 1), '#d9993d', x - 0.03, y + 0.035, z);
      put(cyl(0.052, 0.012, 10), '#5d3418', x - 0.03, y + 0.03, z);
      put(cyl(0.05, 0.02, 10), '#e8c27a', x - 0.03, y + 0.016, z);
      put(box(0.04, 0.05, 0.03), '#f9a825', x + 0.06, y + 0.03, z + 0.03); // batata
      put(cyl(0.025, 0.1, 8), pick(r, ['#c62828', '#212121', '#2e7d32']), x + 0.08, y + 0.05, z - 0.05); // lata
      break;
    case 'sushi':
      put(box(0.22, 0.02, 0.1), '#a1887f', x, y + 0.01, z);
      for (let k = 0; k < 4; k++) put(cyl(0.018, 0.025, 8), k % 2 ? '#ff7043' : '#f5f5f5', x - 0.075 + k * 0.05, y + 0.032, z);
      break;
    case 'acai':
      put(new THREE.CylinderGeometry(0.06, 0.04, 0.07, 12), '#ffffff', x, y + 0.035, z);
      put(cyl(0.057, 0.012, 12), '#4a148c', x, y + 0.07, z);
      put(new THREE.SphereGeometry(0.02, 6, 4), '#d7a86e', x + 0.015, y + 0.08, z);
      break;
    case 'doce':
      plate(0.08);
      put(new THREE.CylinderGeometry(0.07, 0.07, 0.06, 3, 1, false, 0, Math.PI / 4), '#5d3418', x, y + 0.045, z);
      put(new THREE.CylinderGeometry(0.07, 0.07, 0.012, 3, 1, false, 0, Math.PI / 4), '#f8bbd0', x, y + 0.082, z);
      put(cyl(0.03, 0.05, 8), '#fafafa', x + 0.1, y + 0.025, z + 0.03); // xícara
      break;
  }
}

export class Restaurants {
  private readonly shops: Shop[] = [];
  private readonly herds: Herd[] = [];

  constructor(places: Place[], scene: THREE.Scene, physics: RAPIER.World, H: H, kit: ModelKit) {
    const chunks = new Map<string, { solid: Props; glow: Props }>();
    const herdNames: CrowdName[] = ['eater', 'eaterW', 'man'];
    const people: { herd: number; m: THREE.Matrix4; clip: Who['clip']; colors: SlotColors; shop: Shop }[] = [];
    const menus = new Map<FoodKind, THREE.Matrix4[]>();
    const seen = new Set<number>();

    for (const p of places) {
      const kind = foodKind(p);
      if (!kind || p.s || seen.has(p.b)) continue;
      seen.add(p.b);
      const ck = `${Math.floor(p.x / CHUNK)},${Math.floor(p.z / CHUNK)}`;
      if (!chunks.has(ck)) chunks.set(ck, { solid: new Props(), glow: new Props() });
      const { solid, glow } = chunks.get(ck)!;
      const r = rng(nameHash(p.n) ^ 0x2545f491);
      const f = frame(p, H, physics, solid, glow);
      const { put, collideBox } = f;
      const ca = Math.cos(p.a), sa = Math.sin(p.a);
      const toW = (lx: number, lz: number): [number, number] => [p.x + lx * ca + lz * sa, p.z - lx * sa + lz * ca];
      const shop: Shop = { x: p.x, z: p.z, people: [] };
      this.shops.push(shop);
      const person = (herd: number, lx: number, lz: number, dx: number, dz: number, clip: Who['clip']) => {
        const [wx, wz] = toW(lx, lz);
        const wdx = dx * ca + dz * sa, wdz = -dx * sa + dz * ca;
        const m = new THREE.Matrix4().makeRotationY(Math.atan2(-wdz, wdx)).setPosition(wx, H(wx, wz), wz);
        const waiter = herd === 2;
        const colors: SlotColors = {
          skin: new THREE.Color(pick(r, SKIN)), hair: new THREE.Color(pick(r, HAIR)),
          shirt: new THREE.Color(waiter ? '#fafafa' : pick(r, SHIRT)), pants: new THREE.Color(waiter ? '#1a1a1a' : pick(r, PANTS)),
        };
        people.push({ herd, m, clip, colors, shop });
      };

      // larguras: a fachada não invade a frente dos vizinhos; as mesas podem ocupar a calçada deles
      const el = p.el ?? 6;
      let half = Math.min(el - 0.4, 10) / 2;
      for (const q of places) {
        if (q === p || q.b !== p.b || Math.abs(Math.sin(q.a - p.a)) > 0.3 || Math.cos(q.a - p.a) < 0) continue;
        half = Math.min(half, Math.abs((q.x - p.x) * ca - (q.z - p.z) * sa) - q.w / 2 - 0.3);
      }
      const W = Math.max(3.6, half * 2), WT = Math.max(W, Math.min(el - 0.4, 10));
      const D = Math.max(1.8, Math.min(p.f, 5));
      const top = p.m - 0.45 >= 2.25 ? Math.min(2.6, p.m - 0.45) : p.m + 0.55;
      const awn = pick(r, AWNING), wall = pick(r, WALL);
      const [cloth, trim] = pick(r, CLOTH);
      const [chairC, chairD] = pick(r, CHAIRS);
      const counter = kind === 'lanche' || kind === 'acai' || kind === 'doce';

      // ---------- fachada aberta e iluminada ----------
      put(box(W, top, 0.04), wall, 0, top / 2, 0.03, { atOrigin: true });
      const DW = Math.min(3.4, W - 0.9), DH = Math.min(2.4, top - 0.12);
      put(box(DW, DH, 0.06), '#4a3426', 0, DH / 2, 0.06, { atOrigin: true }); // vão aberto (interior)
      put(box(DW - 0.3, 0.06, 0.05), '#fff1c1', 0, DH - 0.12, 0.1, { atOrigin: true, glow: true }); // luz lá dentro
      put(box(DW - 0.5, 0.5, 0.03), '#7a5a40', 0, 1.55, 0.1, { atOrigin: true }); // quadro / prateleira ao fundo
      for (const s of [-1, 1]) put(box(0.12, DH, 0.1), awn, s * (DW / 2 + 0.06), DH / 2, 0.08, { atOrigin: true }); // batentes
      if (counter) {
        // balcão com vitrine refrigerada na porta
        put(box(DW, 1.0, 0.5), '#fafafa', 0, 0.5, 0.33);
        put(box(DW, 0.12, 0.52), awn, 0, 0.94, 0.33);
        put(box(DW - 0.3, 0.32, 0.44), '#d6eef5', 0, 1.18, 0.33, { glow: true }); // vitrine iluminada
        const goods = kind === 'acai' ? ['#4a148c', '#f8bbd0', '#fff59d', '#a5d6a7', '#8d6e63'] : kind === 'doce' ? ['#5d3418', '#f8bbd0', '#fff8e1', '#d7a86e'] : ['#d99a3d', '#e8c27a', '#c77d2e'];
        for (let k = 0; k < Math.floor((DW - 0.4) / 0.2); k++) put(box(0.14, 0.08, 0.14), goods[k % goods.length], -DW / 2 + 0.3 + k * 0.2, 1.08, 0.33);
        collideBox(0, 0.5, 0.33, DW / 2, 0.5, 0.27);
      }
      // vasos de planta dos lados da entrada
      for (const s of [-1, 1]) {
        const x = s * (DW / 2 + 0.45);
        if (Math.abs(x) + 0.25 > W / 2) continue;
        put(new THREE.CylinderGeometry(0.2, 0.15, 0.4, 10), '#8d4a2b', x, 0.2, 0.32);
        put(new THREE.SphereGeometry(0.3, 8, 6), '#2e7d32', x, 0.65, 0.32);
      }

      // ---------- toldo liso com babado ----------
      const AD = Math.min(1.5, D - 0.1), drop = 0.32, slope = Math.atan2(drop, AD), len = Math.hypot(AD, drop);
      put(box(W, 0.04, len).rotateX(slope), awn, 0, top - drop / 2, AD / 2 + 0.05, { atOrigin: true });
      put(box(W, 0.05, 0.05), '#fafafa', 0, top - drop - 0.02, AD + 0.06, { atOrigin: true });
      for (let x = -W / 2 + 0.15; x < W / 2; x += 0.3)
        put(new THREE.CylinderGeometry(0.15, 0.15, 0.02, 10, 1, false, Math.PI / 2, Math.PI).rotateX(Math.PI / 2), awn, x, top - drop - 0.05, AD + 0.07, { atOrigin: true });

      // ---------- cavalete com o cardápio ----------
      {
        const mx = Math.min(WT / 2 - 0.4, DW / 2 + 0.95), mz = Math.min(D - 0.35, 1.0);
        const [wx, wz] = toW(mx, mz), gy = H(wx, wz);
        put(box(0.5, 0.75, 0.03).rotateX(-0.18), '#5b3a1e', mx, 0.4, mz - 0.07);
        const m = new THREE.Matrix4().makeRotationY(p.a).multiply(new THREE.Matrix4().makeRotationX(-0.18)).setPosition(wx + Math.sin(p.a) * -0.05, gy + 0.42, wz + Math.cos(p.a) * -0.05);
        if (!menus.has(kind)) menus.set(kind, []);
        menus.get(kind)!.push(m);
      }
      // garçom na porta, de frente para a rua
      person(2, -DW / 2 + 0.5, counter ? 0.95 : 0.6, 0, 1, 'idle');

      // ---------- mesas com toalha ----------
      const rows: number[] = [Math.min(D - 0.75, 1.45)];
      if (D >= 4.2) rows.push(rows[0] + 2.4);
      for (const [ri, tz] of rows.entries()) {
        const xs: number[] = [];
        const span = (a: number, b: number) => { for (let x = a; x <= b; x += 2.4) xs.push(x); };
        if (ri === 0) { span(-WT / 2 + 0.8, -DW / 2 - 0.1); span(DW / 2 + 1.6, WT / 2 - 0.8); }
        else span(-WT / 2 + 0.8, WT / 2 - 0.8);
        for (const tx of xs) {
          const TY = 0.75;
          put(box(0.82, 0.03, 0.82), cloth, tx, TY, tz);
          for (const s of [-1, 1]) {
            put(box(0.84, 0.16, 0.01), cloth, tx, TY - 0.08, tz + s * 0.415);
            put(box(0.01, 0.16, 0.84), cloth, tx + s * 0.415, TY - 0.08, tz);
            put(box(0.85, 0.02, 0.012), trim, tx, TY - 0.15, tz + s * 0.418);
            put(box(0.012, 0.02, 0.85), trim, tx + s * 0.418, TY - 0.15, tz);
          }
          put(cyl(0.05, TY - 0.15, 8), '#424242', tx, (TY - 0.15) / 2, tz);
          put(cyl(0.25, 0.03, 12), '#424242', tx, 0.015, tz);
          collideBox(tx, TY / 2, tz, 0.41, TY / 2, 0.41);
          if (kind === 'pizza' && r() < 0.8) { // a pizza inteira no meio
            put(cyl(0.2, 0.012, 16), '#bdbdbd', tx, TY + 0.03, tz);
            put(cyl(0.18, 0.02, 16), '#e0a040', tx, TY + 0.045, tz);
            for (let k = 0; k < 7; k++) put(cyl(0.022, 0.012, 8), '#b23a26', tx + Math.cos(k) * 0.1, TY + 0.058, tz + Math.sin(k * 1.7) * 0.1);
          }
          if (kind === 'prato' || kind === 'pizza') bottle(put, tx + 0.05, TY + 0.015, tz + 0.06, pick(r, ['#2e7d32', '#212121', '#5a2d0c']));
          // guarda-sol nas mesas de fora (longe do toldo)
          if (tz > AD + 0.5) {
            put(cyl(0.025, 2.2, 6), '#e0e0e0', tx, TY + 1.1, tz);
            put(new THREE.ConeGeometry(1.15, 0.45, 8), pick(r, [awn, '#fafafa', trim]), tx, 2.35, tz);
          }
          const sides: [number, number][] = [[-1, 0], [1, 0]];
          if (tz - 0.7 > 0.3) sides.push([0, -1]);
          if (tz + 0.75 < D) sides.push([0, 1]);
          let seated = 0;
          sides.forEach(([dx, dz], k) => {
            const cx = tx + dx * 0.66, cz = tz + dz * 0.66;
            chair(put, cx, cz, dx, dz, chairC, chairD);
            if ((k === sides.length - 1 && !seated) || r() < 0.55) {
              seated++;
              person(r() < 0.55 ? 0 : 1, cx - dx * 0.05, cz - dz * 0.05, -dx, -dz, 'eat');
              food(put, kind, tx + dx * 0.24, TY + 0.015, tz + dz * 0.24, r);
            } else if (r() < 0.5) put(cyl(0.12, 0.015, 14), '#fafafa', tx + dx * 0.24, TY + 0.023, tz + dz * 0.24); // prato vazio
          });
        }
      }
    }

    for (const { solid, glow } of chunks.values()) {
      const s = solid.mesh(new THREE.MeshLambertMaterial({ vertexColors: true }));
      if (s) { s.castShadow = true; s.receiveShadow = true; scene.add(s); }
      const gl = glow.mesh(new THREE.MeshBasicMaterial({ vertexColors: true }));
      if (gl) scene.add(gl);
    }
    for (const [kind, ms] of menus) {
      const im = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.44, 0.62), new THREE.MeshLambertMaterial({ map: menuTexture(kind) }), ms.length);
      // a lousa fica 2 cm à frente da moldura
      ms.forEach((m, i) => im.setMatrixAt(i, m.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0, 0.02))));
      im.computeBoundingSphere();
      scene.add(im);
    }

    herdNames.forEach((n, h) => {
      const mine = people.filter((q) => q.herd === h);
      const herd = new Herd(scene, kit, n, Math.max(1, mine.length));
      this.herds.push(herd);
      mine.forEach((q, i) => {
        herd.setColors(i, q.colors);
        q.shop.people.push({ herd: h, i, m: q.m, anim: new Player3D(herd.meta, Math.random()), clip: q.clip, speed: 0.75 + Math.random() * 0.5 });
      });
    });
  }

  update(dt: number, x: number, z: number, view: View) {
    for (const s of this.shops) {
      const near = (s.x - x) ** 2 + (s.z - z) ** 2 < NEAR * NEAR;
      for (const w of s.people) {
        const herd = this.herds[w.herd];
        if (!near) { herd.hide(w.i); continue; }
        const c = herd.meta.clips![w.clip];
        w.anim.play(w.clip, (dt / c.dur) * w.speed, dt);
        herd.set(w.i, w.m, w.anim.a, w.anim.b, w.anim.w);
      }
    }
    for (const h of this.herds) h.commit(view);
  }
}
