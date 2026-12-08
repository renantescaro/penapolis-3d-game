import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { MapData } from './mapTypes';
import { libraryBuildings } from './noveJulho';

/**
 * Prédios conhecidos com a aparência das fotos (pasta exemplos/):
 * - E. E. Dr. Carlos Sampaio Filho: verde-claro, barrado verde-escuro, telhado de quatro águas de telha.
 * - Colégio OCEU: branco com faixas azuis e o letreiro vertical "OCEU" na esquina.
 * Os prédios são achados pela placa (lugar) de mesmo nome, então sobrevivem a uma nova geração do mapa.
 */

export interface BuildingStyle {
  wall?: string;
  roof?: string;
  /** não desenhar (o lugar é ocupado por um modelo próprio) */
  skip?: boolean;
  /** laje plana mesmo sendo casa */
  flat?: boolean;
  /** tipo de fachada no shader (0 casa, 1 loja, 2 galpão, 3 outros, 4 liso sem janelas) */
  kind?: number;
  /** altura das paredes no lugar da do mapa */
  h?: number;
  /** telhado de quatro águas: altura da cumeeira, recuo da cumeeira, beiral */
  hip?: { rise: number; inset: number; eave: number };
}

type H = (x: number, z: number) => number;
const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function findBuilding(map: MapData, test: (name: string) => boolean, type?: number) {
  const p = map.places?.find((p) => p.b >= 0 && (type === undefined || p.t === type) && test(norm(p.n)));
  return p ? p.b : -1;
}

const SCHOOL = (map: MapData) => findBuilding(map, (n) => n.includes('carlos sampaio filho'), 6);
const OCEU = (map: MapData) => findBuilding(map, (n) => n === 'oceu');

export function landmarkStyles(map: MapData) {
  const out = new Map<number, BuildingStyle>();
  const school = SCHOOL(map);
  if (school >= 0) out.set(school, { wall: '#bcd8b2', roof: '#b4593a', hip: { rise: 2.2, inset: 4.5, eave: 0.8 } });
  const oceu = OCEU(map);
  if (oceu >= 0) out.set(oceu, { wall: '#f3f3ef', roof: '#b9b9b4' });
  for (const b of libraryBuildings(map)) out.set(b, { wall: '#eef2f6', roof: '#c4c4bf', flat: true, kind: 3 });
  return out;
}

/** Faixas, barrados e letreiros que vão por fora das paredes. */
export function landmarkDecor(map: MapData, scene: THREE.Scene, H: H) {
  const geos: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, color: string, m: THREE.Matrix4) => {
    const geo = g.toNonIndexed().applyMatrix4(m);
    geo.deleteAttribute('uv');
    const c = new THREE.Color(color), n = geo.getAttribute('position').count;
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geos.push(geo);
    g.dispose();
  };
  const ringOf = (b: number) => {
    const p = map.buildings[b].p, ring: [number, number][] = [];
    for (let i = 0; i < p.length; i += 2) ring.push([p[i], p[i + 1]]);
    let gmin = Infinity, gmax = -Infinity;
    for (const [x, z] of ring) { gmin = Math.min(gmin, H(x, z)); gmax = Math.max(gmax, H(x, z)); }
    return { ring, gmin, top: gmax + map.buildings[b].h };
  };
  // faixa horizontal colada às paredes (sai `out` m para fora), de y0 a y1
  const band = (ring: [number, number][], y0: number, y1: number, out: number, color: string) => {
    let area = 0;
    for (let i = 0; i < ring.length; i++) { const [ax, az] = ring[i], [bx, bz] = ring[(i + 1) % ring.length]; area += ax * bz - bx * az; }
    const sgn = area > 0 ? 1 : -1; // sentido do anel decide qual lado é "fora"
    for (let i = 0; i < ring.length; i++) {
      const [ax, az] = ring[i], [bx, bz] = ring[(i + 1) % ring.length];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 0.3) continue;
      const nx = (sgn * (bz - az)) / len, nz = (-sgn * (bx - ax)) / len;
      const m = new THREE.Matrix4().makeTranslation((ax + bx) / 2 + nx * out / 2, (y0 + y1) / 2, (az + bz) / 2 + nz * out / 2)
        .multiply(new THREE.Matrix4().makeRotationY(Math.atan2(-(bz - az), bx - ax)));
      add(new THREE.BoxGeometry(len + out * 2, y1 - y0, out), color, m);
    }
  };

  const school = SCHOOL(map);
  if (school >= 0) {
    const { ring, gmin } = ringOf(school);
    band(ring, gmin - 1.6, gmin + 0.55, 0.06, '#3f6e3c'); // barrado verde-escuro (desce até o pátio rebaixado)
    band(ring, gmin + 3.25, gmin + 3.4, 0.08, '#e9eee4'); // friso entre os andares
  }

  const oceu = OCEU(map);
  if (oceu >= 0) {
    const { ring, gmin, top } = ringOf(oceu);
    const blue = '#1f5bc4';
    band(ring, top - 0.75, top + 0.15, 0.14, blue); // platibanda azul
    band(ring, gmin + 3.0, gmin + 3.45, 0.12, blue); // faixa entre os andares
    band(ring, gmin - 0.5, gmin + 0.35, 0.05, '#2a4f9a'); // rodapé
    // pilares azuis nas quinas
    for (const [x, z] of ring) add(new THREE.BoxGeometry(0.5, top - gmin, 0.5), blue, new THREE.Matrix4().makeTranslation(x, (top + gmin) / 2, z));
    // letreiro vertical "OCEU" na quina mais perto da esquina com a Eduardo de Castilho
    const pl = map.places!.find((p) => p.b === oceu)!;
    let best = ring[0], bd = Infinity;
    for (const r of ring) {
      const d = Math.hypot(r[0] - pl.x, r[1] - pl.z);
      if (d < bd) { bd = d; best = r; }
    }
    const signH = 4.4, signW = 1.3;
    const yaw = pl.a + Math.PI / 2; // placa perpendicular à fachada, saindo da quina
    const [nx, nz] = [Math.sin(pl.a), Math.cos(pl.a)];
    const sx = best[0] + nx * 1.0, sz = best[1] + nz * 1.0, sy = gmin + 3.4 + signH / 2;
    const m = new THREE.Matrix4().makeTranslation(sx, sy, sz).multiply(new THREE.Matrix4().makeRotationY(yaw));
    add(new THREE.BoxGeometry(signW + 0.12, signH + 0.12, 0.3), '#f4f4f4', m);
    const tex = oceuSign();
    const face = new THREE.MeshLambertMaterial({ map: tex });
    for (const side of [1, -1]) {
      const plane = new THREE.Mesh(new THREE.PlaneGeometry(signW, signH), face);
      plane.position.set(sx, sy, sz);
      plane.rotation.y = yaw + (side < 0 ? Math.PI : 0);
      plane.translateZ(0.16);
      scene.add(plane);
    }
  }

  if (!geos.length) return;
  const mesh = new THREE.Mesh(mergeGeometries(geos), new THREE.MeshLambertMaterial({ vertexColors: true }));
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.geometry.computeBoundingSphere();
  scene.add(mesh);
}

/** Letreiro vertical do colégio: logo no alto e "OCEU" com uma letra embaixo da outra. */
function oceuSign() {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 432;
  const g = c.getContext('2d')!;
  g.fillStyle = '#1f4fb0';
  g.fillRect(0, 0, c.width, c.height);
  // logo: quadrado branco com cruz azul e vermelha
  g.fillStyle = '#ffffff';
  g.fillRect(14, 10, 100, 100);
  g.fillStyle = '#d32f2f';
  g.beginPath();
  g.arc(64, 60, 40, Math.PI * 0.5, Math.PI * 1.5);
  g.fill();
  g.fillStyle = '#1f4fb0';
  g.beginPath();
  g.arc(64, 60, 40, Math.PI * 1.5, Math.PI * 0.5);
  g.fill();
  g.fillStyle = '#ffffff';
  g.fillRect(56, 24, 16, 72);
  g.fillRect(36, 52, 56, 16);
  g.font = '700 15px Arial, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('• COLÉGIO •', 64, 126);
  g.font = '800 70px "Segoe UI", Arial, sans-serif';
  ['O', 'C', 'E', 'U'].forEach((ch, i) => g.fillText(ch, 64, 180 + i * 70));
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/**
 * Telhado de quatro águas para qualquer contorno: extrusão com chanfro de um degrau, ou seja,
 * o contorno com beiral embaixo e recuado de `inset` lá em cima. Devolve triângulos já no mundo.
 */
export function hipRoofTris(ring: [number, number][], h: number, hip: { rise: number; inset: number; eave: number }) {
  const shape = new THREE.Shape(ring.map(([x, z]) => new THREE.Vector2(x, z)));
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: 0, steps: 1, bevelEnabled: true, bevelSegments: 1,
    bevelThickness: hip.rise, bevelSize: hip.inset + hip.eave, bevelOffset: -hip.inset,
  });
  const pos = g.getAttribute('position');
  const out: [number, number, number][][] = [];
  for (let i = 0; i < pos.count; i += 3) {
    const tri: [number, number, number][] = [];
    let below = false;
    for (let k = 0; k < 3; k++) {
      const z = pos.getZ(i + k);
      if (z < -1e-4) below = true;
      tri.push([pos.getX(i + k), h + z, pos.getY(i + k)]);
    }
    if (below) continue; // metade de baixo da extrusão
    const [a, b, c] = tri;
    const area = Math.hypot(
      (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]),
      (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]),
      (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]),
    );
    if (area > 1e-4) out.push(tri);
  }
  g.dispose();
  return out;
}
