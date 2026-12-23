// Converte os GLBs de data/raw/models/ num único arquivo leve: public/models/models.bin
//  - só as animações usadas, amostradas como matrizes de osso (a GPU anima tudo, sem esqueleto na CPU);
//  - poses de pilotar moto e de pedalar criadas aqui, por cinemática inversa;
//  - duas versões de cada malha: completa (perto) e simplificada (longe);
//  - rodas, guidão, pedais e a porta do motorista viram "ossos" com pivô próprio;
//  - a animação de entrar no carro e sentar ao volante também é criada aqui;
//  - "brute" = homem com um taco de beisebol preso à mão direita (para as brigas de trânsito).
// Convenção de saída: metros, +X = frente, y = 0 no chão, +Z = direita.
// Uso: node scripts/build-models.mjs   (antes: node scripts/fetch-models.mjs)
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptSimplifier } from 'meshoptimizer';
import { MODELS, SLOTS } from './models.config.mjs';

await MeshoptSimplifier.ready;
globalThis.self ??= globalThis;
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const Z = V(0, 0, 1);

// ---------- leitura ----------
/** PNG RGBA de 8 bits sem entrelaçamento (o formato das duas texturas usadas). */
function decodePng(b) {
  let i = 8, w = 0, h = 0;
  const idat = [];
  while (i < b.length) {
    const n = b.readUInt32BE(i), t = b.toString('latin1', i + 4, i + 8), d = b.subarray(i + 8, i + 8 + n);
    if (t === 'IHDR') {
      w = d.readUInt32BE(0); h = d.readUInt32BE(4);
      if (d[8] !== 8 || d[9] !== 6 || d[12]) throw new Error('PNG não suportado');
    }
    if (t === 'IDAT') idat.push(d);
    i += 12 + n;
  }
  const raw = inflateSync(Buffer.concat(idat)), bpp = 4, st = w * bpp, out = Buffer.alloc(st * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (st + 1)];
    for (let x = 0; x < st; x++) {
      const a = x >= bpp ? out[y * st + x - bpp] : 0, u = y ? out[(y - 1) * st + x] : 0, c = x >= bpp && y ? out[(y - 1) * st + x - bpp] : 0;
      let p = 0;
      if (f === 1) p = a; else if (f === 2) p = u; else if (f === 3) p = (a + u) >> 1;
      else if (f === 4) { const q = a + u - c, pa = Math.abs(q - a), pb = Math.abs(q - u), pc = Math.abs(q - c); p = pa <= pb && pa <= pc ? a : pb <= pc ? u : c; }
      out[y * st + x] = raw[y * (st + 1) + 1 + x] + p;
    }
  }
  return (u, v) => { // sRGB 0..1
    const x = Math.min(w - 1, Math.floor((u - Math.floor(u)) * w)), y = Math.min(h - 1, Math.floor((v - Math.floor(v)) * h)), o = (y * w + x) * 4;
    return [out[o] / 255, out[o + 1] / 255, out[o + 2] / 255];
  };
}

async function loadGlb(name) {
  const b = await readFile(`data/raw/models/${name}.glb`);
  const n = b.readUInt32LE(12), j = JSON.parse(b.toString('utf8', 20, 20 + n)), bin = b.subarray(28 + n);
  let sample = null;
  if (j.images?.length) {
    const v = j.bufferViews[j.images[0].bufferView], o = v.byteOffset ?? 0;
    sample = decodePng(bin.subarray(o, o + v.byteLength));
  }
  // o GLTFLoader não decodifica imagens no Node: tira as texturas e guarda quem as usava
  for (const m of j.materials ?? []) {
    const p = m.pbrMetallicRoughness;
    if (p?.baseColorTexture) { m.extras = { tex: true }; delete p.baseColorTexture; }
    delete m.normalTexture; delete m.occlusionTexture; delete m.emissiveTexture; if (p) delete p.metallicRoughnessTexture;
  }
  delete j.images; delete j.textures; delete j.samplers;
  let js = Buffer.from(JSON.stringify(j));
  js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 32)]);
  const head = Buffer.alloc(20), bh = Buffer.alloc(8);
  head.write('glTF', 0, 'latin1'); head.writeUInt32LE(2, 4); head.writeUInt32LE(28 + js.length + bin.length, 8);
  head.writeUInt32LE(js.length, 12); head.write('JSON', 16, 'latin1');
  bh.writeUInt32LE(bin.length, 0); bh.write('BIN\0', 4, 'latin1');
  const all = Buffer.concat([head, js, bh, bin]);
  const ab = all.buffer.slice(all.byteOffset, all.byteOffset + all.length);
  const gltf = await new Promise((ok, no) => new GLTFLoader().parse(ab, '', ok, no));
  return { gltf, sample };
}

// ---------- malha ----------
/** Vértices soltos (3 por triângulo): pos, nrm, rgb (sRGB 0..255), slot, b0, b1, w0. */
function triangles(root, cfg, sample, boneOf, colorRule) {
  const tris = [];
  root.traverse((o) => {
    if (!o.isMesh) return;
    const g = o.geometry, P = g.attributes.position, N = g.attributes.normal, U = g.attributes.uv, S = g.attributes.skinIndex, W = g.attributes.skinWeight;
    const idx = g.index ? Array.from(g.index.array) : Array.from({ length: P.count }, (_, i) => i);
    const nm = new THREE.Matrix3().getNormalMatrix(o.matrixWorld);
    const c = o.material.color.clone().convertLinearToSRGB();
    const slotName = cfg.slots[o.material.name];
    for (let t = 0; t < idx.length; t += 3) {
      const tri = [];
      let col = [c.r, c.g, c.b], slot = slotName ? SLOTS.indexOf(slotName) + 1 : 0;
      if (o.material.userData.tex && U) {
        let u = 0, v = 0;
        for (let k = 0; k < 3; k++) { u += U.getX(idx[t + k]) / 3; v += U.getY(idx[t + k]) / 3; }
        col = sample(u, v);
      }
      const over = colorRule?.(o, col);
      if (over?.slot) slot = SLOTS.indexOf(over.slot) + 1;
      if (over?.col) col = over.col;
      for (let k = 0; k < 3; k++) {
        const i = idx[t + k];
        const p = V(P.getX(i), P.getY(i), P.getZ(i)), nn = V(N.getX(i), N.getY(i), N.getZ(i));
        const v = { p, n: nn, c: col.map((x) => Math.round(x * 255)), slot, b0: 0, b1: 0, w0: 1 };
        if (S) { // os dois ossos mais influentes
          const l = [0, 1, 2, 3].map((q) => [S.getComponent(i, q), W.getComponent(i, q)]).sort((a, b) => b[1] - a[1]);
          v.b0 = l[0][0]; v.b1 = l[1][1] > 0.02 ? l[1][0] : l[0][0];
          v.w0 = l[1][1] > 0.02 ? l[0][1] / (l[0][1] + l[1][1]) : 1;
        } else { p.applyMatrix4(o.matrixWorld); nn.applyMatrix3(nm).normalize(); }
        tri.push(v);
      }
      if (boneOf) {
        const b = boneOf(o, tri);
        for (const v of tri) { v.b0 = v.b1 = b; if (b && slot && boneOf.plainWheels?.includes(b)) { v.slot = 0; v.c = [150, 152, 156]; } }
      }
      tris.push(tri);
    }
  });
  return tris;
}

function weld(tris, useNormal) {
  const map = new Map(), verts = [], index = [];
  for (const t of tris) {
    const ids = t.map((v) => {
      const k = [...v.p.toArray().map((x) => x.toPrecision(5)), ...(useNormal ? v.n.toArray().map((x) => x.toFixed(2)) : []), ...v.c, v.slot, v.b0, v.b1, v.w0.toFixed(2)].join();
      let i = map.get(k);
      if (i === undefined) { i = verts.length; map.set(k, i); verts.push(v); }
      return i;
    });
    if (ids[0] !== ids[1] && ids[1] !== ids[2] && ids[0] !== ids[2]) index.push(...ids);
  }
  return { verts, index };
}

function compact({ verts, index }) {
  const m = new Map(), out = [];
  const idx = index.map((i) => { if (!m.has(i)) { m.set(i, out.length); out.push(verts[i]); } return m.get(i); });
  return { verts: out, index: idx };
}

function simplify(mesh, target, err, flags = ['Permissive', 'Prune']) {
  const pos = new Float32Array(mesh.verts.flatMap((v) => v.p.toArray()));
  const [idx, e] = MeshoptSimplifier.simplify(new Uint32Array(mesh.index), pos, 3, target * 3, err, flags);
  return { mesh: compact({ verts: mesh.verts, index: Array.from(idx) }), err: e };
}

// ---------- saída binária ----------
const chunks = [];
let size = 0;
function put(arr) {
  const b = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength), o = size, pad = (4 - (b.length % 4)) % 4;
  chunks.push(b, Buffer.alloc(pad));
  size += b.length + pad;
  return [o, arr.length];
}
function putMesh(mesh, normals, scale) {
  const n = mesh.verts.length;
  if (n > 65535) throw new Error('malha grande demais');
  const pos = new Int16Array(n * 4), nrm = new Int8Array(n * 4), col = new Uint8Array(n * 4), bone = new Uint8Array(n * 4);
  mesh.verts.forEach((v, i) => {
    v.p.toArray().forEach((x, k) => (pos[i * 4 + k] = Math.round((x / scale) * 32767)));
    v.n.toArray().forEach((x, k) => (nrm[i * 4 + k] = Math.round(x * 127)));
    col.set([...v.c, v.slot], i * 4);
    bone.set([v.b0, v.b1, Math.round(v.w0 * 255), 0], i * 4);
  });
  return { verts: n, tris: mesh.index.length / 3, pos: put(pos), nrm: normals ? put(nrm) : null, col: put(col), bone: put(bone), idx: put(new Uint16Array(mesh.index)) };
}
const maxAbs = (tris) => Math.max(...tris.flat().map((v) => Math.max(Math.abs(v.p.x), Math.abs(v.p.y), Math.abs(v.p.z))));

// ---------- porta do motorista ----------
const lerpV = (a, b, t) => ({ ...a, p: a.p.clone().lerp(b.p, t), n: a.n.clone().lerp(b.n, t).normalize() });
/** Corta um triângulo por um plano (eixo k em `at`): [partes do lado maior, partes do lado menor]. */
function cut(tri, k, at) {
  const side = (keep) => {
    const poly = [];
    tri.forEach((a, i) => {
      const b = tri[(i + 1) % 3], da = (a.p[k] - at) * keep, db = (b.p[k] - at) * keep;
      if (da >= 0) poly.push(a);
      if (da * db < 0) poly.push(lerpV(a, b, da / (da - db)));
    });
    return poly.length < 3 ? [] : poly.slice(2).map((c, i) => [poly[0], poly[i + 1], c]);
  };
  return [side(1), side(-1)];
}
/** Recorta a porta da lateral esquerda: ela vira um osso que abre, com forro, e deixa um vão escuro atrás. */
function carveDoor(tris, [x0, x1, y0, y1], halfW, bone) {
  const rest = [], door = [];
  for (const t of tris) {
    const n = t[0].n.clone().add(t[1].n).add(t[2].n).normalize();
    if (t[0].b0 !== 0 || n.z > -0.35 || t.some((v) => v.p.z > -0.5 * halfW)) { rest.push(t); continue; }
    let inside = [t];
    for (const [k, at, keep] of [['x', x0, 0], ['x', x1, 1], ['y', y0, 0], ['y', y1, 1]]) {
      const next = [];
      for (const q of inside) { const c = cut(q, k, at); next.push(...c[keep]); rest.push(...c[1 - keep]); }
      inside = next;
    }
    door.push(...inside);
  }
  const DARK = { c: [26, 26, 28], slot: 0 }, LINING = { c: [58, 56, 54], slot: 0 };
  const out = [...rest], key = (v) => v.p.toArray().map((x) => x.toFixed(3)).join();
  for (const t of door) {
    out.push(t.map((v) => ({ ...v, b0: bone, b1: bone })));
    const back = (dz, look, b) => [t[0], t[2], t[1]].map((v) => ({ ...v, ...look, p: v.p.clone().add(V(0, 0, dz)), n: v.n.clone().negate(), b0: b, b1: b }));
    out.push(back(0.03, LINING, bone)); // forro da porta
    out.push(t.map((v) => ({ ...v, ...DARK, p: v.p.clone().setZ(-0.12 * halfW) }))); // fundo do vão
  }
  // paredes do vão: as arestas que só um triângulo da porta usa formam o contorno
  const edges = new Map();
  for (const t of door) for (let i = 0; i < 3; i++) {
    const a = t[i], b = t[(i + 1) % 3], k = [key(a), key(b)].sort().join('|');
    edges.set(k, edges.has(k) ? null : [a, b]);
  }
  for (const e of edges.values()) {
    if (!e) continue;
    const [a, b] = e, a2 = a.p.clone().setZ(-0.12 * halfW), b2 = b.p.clone().setZ(-0.12 * halfW);
    const n = b.p.clone().sub(a.p).cross(V(0, 0, 1)).normalize();
    const w = (p, s) => ({ ...a, ...DARK, p, n: n.clone().multiplyScalar(s) });
    out.push([w(a.p, 1), w(b.p, 1), w(b2, 1)], [w(a.p, 1), w(b2, 1), w(a2, 1)], [w(b2, -1), w(b.p, -1), w(a.p, -1)], [w(a2, -1), w(b2, -1), w(a.p, -1)]);
  }
  if (!door.length) throw new Error('porta vazia');
  return { tris: out, hinge: V(x1, 0, Math.min(...door.flat().map((v) => v.p.z)) + 0.04) };
}

// ---------- veículos ----------
const bbox = (o) => new THREE.Box3().setFromObject(o);
const frontX = new THREE.Matrix4().makeRotationY(Math.PI / 2); // +Z do glTF -> +X
const ride = {}; // pontos de apoio do piloto, usados nas poses

function buildVehicle(name, cfg, gltf, sample) {
  const g = new THREE.Group();
  g.add(gltf.scene);
  if (name !== 'moto') g.applyMatrix4(frontX); // a moto já vem de frente para +X
  g.updateMatrixWorld(true);
  let b = bbox(g);
  const s = cfg.length / (b.max.x - b.min.x);
  g.applyMatrix4(new THREE.Matrix4().makeScale(s, s, s));
  g.updateMatrixWorld(true);
  b = bbox(g);
  g.applyMatrix4(new THREE.Matrix4().makeTranslation(-(b.min.x + b.max.x) / 2, -b.min.y, -(b.min.z + b.max.z) / 2));
  g.updateMatrixWorld(true);
  b = bbox(g);

  // ossos: 0 = carroceria; os demais giram em torno de (x, y, z) e/ou esterçam
  const bones = [{ p: [0, 0, 0], spin: 0, steer: 0, sx: 0 }];
  const addBone = (c, spin, steer, sx = c.x) => bones.push({ p: c.toArray(), spin, steer, sx }) - 1;
  const meshes = [];
  g.traverse((o) => o.isMesh && meshes.push(o));
  const named = (re) => meshes.filter((m) => re.test(m.name) || re.test(m.parent.name));
  const boxOf = (l) => l.reduce((a, m) => a.union(bbox(m)), new THREE.Box3());
  const byMesh = new Map();
  const assign = (re, spin, steer, sx) => {
    const l = named(re);
    if (!l.length) throw new Error(`${name}: peça ${re} não encontrada`);
    const bx = boxOf(l), i = addBone(bx.getCenter(V()), spin, steer, sx);
    l.forEach((m) => byMesh.set(m, i));
    return bx;
  };
  let boneOf, rule, wheelR;

  if (cfg.kind === 'car') {
    const w = assign(/BackWheels/, 1, 0);
    wheelR = (w.max.y - w.min.y) / 2;
    assign(/Front(Left)?Wheel(_L)?(_|$)(?!R)/, 1, 1);
    assign(/Front(RightWheel|Wheel_R)/, 1, 1);
    boneOf = (o) => byMesh.get(o) ?? 0;
    if (name === 'pickup') rule = (o, c) => (o.material.userData.tex && c[2] - c[0] > 0.12 ? { slot: 'body' } : null);
  } else if (name === 'bike') {
    const helm = boxOf(named(/^Helm/)), sx = helm.min.x + (helm.max.x - helm.min.x) * 0.35;
    const w = assign(/^Wheel_a/, 1, 1, sx);
    wheelR = (w.max.y - w.min.y) / 2;
    assign(/^Wheel_b/, 1, 0);
    const crank = boxOf(named(/^Pedal_c/)), cc = crank.getCenter(V());
    const GEAR = 0.42; // voltas do pedivela por volta da roda
    const ci = addBone(V(cc.x, cc.y, 0), GEAR, 0);
    for (const m of named(/^Pedal_/)) byMesh.set(m, ci);
    const hi = addBone(helm.getCenter(V()), 0, 1, sx);
    for (const m of named(/^Helm/)) byMesh.set(m, hi);
    boneOf = (o) => byMesh.get(o) ?? 0;
    rule = (o, c) => (/Frame/.test(o.name + o.parent.name) && Math.max(...c) - Math.min(...c) > 0.25 ? { slot: 'body' } : null);
    const pa = boxOf(named(/^Pedal_a/)).getCenter(V()), pb = boxOf(named(/^Pedal_b/)).getCenter(V());
    const right = pa.z > pb.z ? pa : pb, sad = boxOf(named(/^Saddle/));
    ride.bike = {
      seat: [sad.min.x + (sad.max.x - sad.min.x) * 0.6, sad.max.y - 0.01], gear: GEAR,
      hand: [(helm.min.x + helm.max.x) / 2 - 0.01, helm.max.y - 0.07, helm.max.z - 0.04],
      crank: [cc.x, cc.y, Math.abs(pa.z)], r: Math.hypot(right.x - cc.x, right.y - cc.y), a0: Math.atan2(right.y - cc.y, right.x - cc.x),
    };
  } else { // moto: uma malha só; separa pelas peças soltas (componentes conexos)
    const all = triangles(g, cfg, sample, null, null), par = new Map();
    const key = (p) => p.toArray().map((x) => x.toFixed(4)).join();
    const find = (k) => { while (par.get(k) !== k) k = par.get(k); return k; };
    for (const t of all) { const ks = t.map((v) => key(v.p)); for (const k of ks) if (!par.has(k)) par.set(k, k); par.set(find(ks[0]), find(ks[1])); par.set(find(ks[1]), find(ks[2])); }
    const boxes = new Map();
    for (const t of all) { const r = find(key(t[0].p)); if (!boxes.has(r)) boxes.set(r, new THREE.Box3()); t.forEach((v) => boxes.get(r).expandByPoint(v.p)); }
    const L = cfg.length / 15.785; // unidade original -> metros
    const tire = [...boxes.values()].filter((x) => x.min.y < 0.02).sort((p, q) => q.max.x - p.max.x);
    if (tire.length !== 2) throw new Error('moto: pneus não encontrados');
    const [front, rear] = tire.map((x) => x.getCenter(V()));
    wheelR = (tire[0].max.y - tire[0].min.y) / 2;
    const grips = [...boxes.values()].filter((x) => x.min.y > 7.3 * L && x.max.z - x.min.z > 1.8 * L && x.max.z - x.min.z < 2.4 * L);
    const gr = grips.reduce((a, x) => a.union(x), new THREE.Box3()), sx = gr.max.x;
    const fi = addBone(front, 1, 1, sx), ri = addBone(rear, 1, 0), si = addBone(front, 0, 1, sx);
    const inside = (bx, c) => { const q = bx.getCenter(V()); return Math.hypot(q.x - c.x, q.y - c.y) < 0.12 * wheelR && bx.max.y - bx.min.y > wheelR; };
    boneOf = (_o, t) => { const bx = boxes.get(find(key(t[0].p))); return inside(bx, front) ? fi : inside(bx, rear) ? ri : bx.min.x > b.min.x + (2.3 + 8.6) * L ? si : 0; };
    boneOf.plainWheels = [fi, ri];
    rule = (o) => (o.material.name === '039BE5' ? { col: [0.13, 0.17, 0.2] } : null); // para-brisa escuro
    const pegs = [...boxes.values()].filter((x) => x.max.y < 3.2 * L && x.max.y - x.min.y < 0.5 * L).reduce((a, x) => a.union(x), new THREE.Box3());
    ride.moto = { seat: [-2.6 * L, 5.95 * L + 0.07], hand: [gr.min.x + 0.04, gr.max.y + 0.01, gr.max.z - 0.06], peg: [(pegs.min.x + pegs.max.x) / 2, pegs.max.y, pegs.max.z - 0.04] };
  }
  const far = triangles(g, cfg, sample, boneOf, rule);
  const sz = b.getSize(V());
  let tris = far, door;
  if (cfg.door) {
    const r = carveDoor(far, cfg.door, sz.z / 2, bones.length);
    tris = r.tris;
    bones.push({ p: [0, 0, r.hinge.z], spin: 0, steer: 0, sx: r.hinge.x, door: -1 });
    door = cfg.door.slice(0, 3);
  }
  return { tris, far, meta: { kind: cfg.kind, len: +sz.x.toFixed(2), wid: +Math.min(sz.z, 1.95).toFixed(2), hei: +sz.y.toFixed(2), wheelR: +wheelR.toFixed(3), bones, door } };
}

// ---------- pessoas e cachorros ----------
/** distância (m) entre o banco do motorista e onde a pessoa para, do lado de fora */
const ENTER_SIDE = 1.12;
const CLIPS = {
  // nome no jogo: [animação original, quadros por segundo, repete]
  person: { walk: ['Walk', 24, true], run: ['Run', 24, true], idle: ['Idle', 10, true], fall: ['Death', 20, false], punch: ['Punch', 24, true], swing: ['SwordSlash', 24, true] },
  dog: { walk: ['Walk', 24, true], run: ['Gallop', 30, true], idle: ['Idle', 10, true], sniff: ['Eating', 12, true] },
};

function rotateWorld(bone, q) { // gira o osso no espaço do mundo
  const wq = bone.getWorldQuaternion(new THREE.Quaternion()), pq = bone.parent.getWorldQuaternion(new THREE.Quaternion());
  bone.quaternion.copy(pq.invert().multiply(q.clone().multiply(wq)));
  bone.updateMatrixWorld(true);
}
const wp = (o) => o.getWorldPosition(V());
function moveWorld(bone, p) { bone.position.copy(bone.parent.worldToLocal(p.clone())); bone.updateMatrixWorld(true); }
const aim = (bone, from, to) => rotateWorld(bone, new THREE.Quaternion().setFromUnitVectors(from.clone().normalize(), to.clone().normalize()));

/** Cinemática inversa de dois ossos: leva `end()` até `target`, dobrando a junta na direção `pole`. */
function ik(upper, lower, end, target, pole) {
  const a = wp(upper), l1 = wp(lower).distanceTo(a), l2 = end().distanceTo(wp(lower));
  const d = target.clone().sub(a), L = Math.min(d.length(), (l1 + l2) * 0.999), dir = d.normalize();
  const along = (l1 * l1 - l2 * l2 + L * L) / (2 * L), h = Math.sqrt(Math.max(0, l1 * l1 - along * along));
  const side = pole.clone().addScaledVector(dir, -pole.dot(dir)).normalize();
  const joint = a.clone().addScaledVector(dir, along).addScaledVector(side, h);
  aim(upper, wp(lower).sub(a), joint.clone().sub(a));
  aim(lower, end().sub(wp(lower)), a.clone().addScaledVector(dir, L).sub(wp(lower)));
}

function buildAnimated(name, cfg, gltf) {
  const root = new THREE.Group();
  root.add(gltf.scene);
  let skin;
  gltf.scene.traverse((o) => { if (o.isSkinnedMesh) skin ??= o; });
  const sk = skin.skeleton, mixer = new THREE.AnimationMixer(gltf.scene);
  const find = (n) => {
    const c = gltf.animations.find((a) => a.name === n || a.name.endsWith(`|${cfg.prefix ?? ''}${n}`));
    if (!c) throw new Error(`${name}: animação ${n} não encontrada`);
    return c;
  };
  const tris = triangles(gltf.scene, cfg, null, null, null);
  const pose = (clip, t) => { mixer.stopAllAction(); mixer.clipAction(clip).reset().play(); mixer.setTime(t); root.updateMatrixWorld(true); };
  const skinMat = (b) => new THREE.Matrix4().multiplyMatrices(sk.bones[b].matrixWorld, sk.boneInverses[b]);
  const bounds = () => {
    const mats = sk.bones.map((_, i) => skinMat(i)), bx = new THREE.Box3(), q = V();
    for (const t of tris) for (const v of t) bx.expandByPoint(q.copy(v.p).applyMatrix4(mats[v.b0]));
    return bx;
  };
  // escala para metros, com os pés no chão, pela pose parada
  const idle = find('Idle');
  pose(idle, 0);
  let b = bounds();
  const s = cfg.height / (b.max.y - b.min.y);
  root.applyMatrix4(new THREE.Matrix4().makeScale(s, s, s).multiply(frontX).multiply(new THREE.Matrix4().makeTranslation(-(b.min.x + b.max.x) / 2, -b.min.y, cfg.kind === 'dog' ? -(b.min.z + b.max.z) / 2 : 0)));
  root.updateMatrixWorld(true);
  b = bounds();

  const used = [...new Set(tris.flat().flatMap((v) => [v.b0, v.b1]))].sort((x, y) => x - y), remap = new Map(used.map((x, i) => [x, i]));
  const frames = [], clips = {};
  const snap = () => frames.push(used.flatMap((i) => { const e = skinMat(i).elements; return [e[0], e[4], e[8], e[12], e[1], e[5], e[9], e[13], e[2], e[6], e[10], e[14]]; }));
  const B = (n) => { const o = sk.bones.find((x) => x.name === n); if (!o) throw new Error(`${name}: osso ${n}`); return o; };

  for (const [k, [src, fps, loop]] of Object.entries(CLIPS[cfg.kind])) {
    const c = find(src), n = Math.max(2, Math.round(c.duration * fps)), start = frames.length;
    let lo = Infinity, hi = -Infinity;
    const foot = cfg.kind === 'dog' ? B('FFL') : B('FootL');
    for (let i = 0; i < n; i++) {
      pose(c, Math.min(c.duration - 1e-4, (c.duration * i) / (loop ? n : n - 1)));
      const x = wp(foot).x; lo = Math.min(lo, x); hi = Math.max(hi, x);
      snap();
    }
    clips[k] = { start, n, dur: +c.duration.toFixed(3), loop };
    // passada: distância percorrida por ciclo, para o pé não patinar
    if (k === 'walk' || k === 'run') clips[k].stride = +((hi - lo) * 2 * (k === 'run' ? (cfg.kind === 'dog' ? 1.8 : 1.35) : 1)).toFixed(3);
  }

  const head = cfg.kind === 'person' ? sk.bones.indexOf(B('Head')) : -1;
  if (cfg.kind === 'person') {
    const L = (n) => ({ up: B(`UpperLeg${n}`), lo: B(`LowerLeg${n}`), foot: B(`Foot${n}`), arm: B(`UpperArm${n}`), fore: B(`LowerArm${n}`), palm: B(`Palm${n}`) });
    const R = L('R'), Lf = L('L');
    pose(idle, 0);
    const rest = sk.bones.map((x) => [x, x.position.clone(), x.quaternion.clone()]);
    const sit = (o, lean, feet) => {
      // volta à pose parada na mão: o mixer só regrava os ossos que mudaram na animação
      for (const [x, p, q] of rest) { x.position.copy(p); x.quaternion.copy(q); }
      root.updateMatrixWorld(true);
      const ankle = wp(R.foot).y; // altura do tornozelo sobre a sola
      const ends = [R, Lf].map((l) => l.lo.worldToLocal(wp(l.foot)));
      const footQ = [R, Lf].map((l) => l.foot.getWorldQuaternion(new THREE.Quaternion()));
      const body = B('Body'), rot = (a) => new THREE.Quaternion().setFromAxisAngle(Z, a);
      const drop = wp(body).y - wp(R.up).y;
      moveWorld(body, V(o.seat[0], o.seat[1] + drop, 0));
      rotateWorld(body, rot(-lean * 0.35));
      rotateWorld(B('Abdomen'), rot(-lean * 0.4));
      rotateWorld(B('Torso'), rot(-lean * 0.25));
      rotateWorld(B('Neck'), rot(lean * 0.75));
      [R, Lf].forEach((l, i) => {
        const side = i ? -1 : 1, f = feet(side);
        const at = V(f[0] - 0.09, f[1] + ankle, f[2] * side);
        ik(l.up, l.lo, () => l.lo.localToWorld(ends[i].clone()), at, V(1, 0.25, 0.12 * side));
        moveWorld(l.foot, l.lo.localToWorld(ends[i].clone()));
        l.foot.quaternion.copy(l.foot.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(footQ[i]));
        l.foot.updateMatrixWorld(true);
      });
      arms(o.hand, o.palm);
    };
    /** braços por cinemática inversa: hand = [x, y, z] espelhado nos dois lados, ou (lado) => [x, y, z] */
    const arms = (hand, palm) => [R, Lf].forEach((l, i) => {
      const side = i ? -1 : 1, h = typeof hand === 'function' ? hand(side) : [hand[0], hand[1], hand[2] * side];
      ik(l.arm, l.fore, () => wp(l.palm), V(h[0] - 0.05, h[1] - 0.005, h[2]), V(-0.5, -0.7, 0.8 * side));
      // mão segue para a frente, segurando o guidão
      const fing = B(`MiddleHand${i ? 'L' : 'R'}`);
      aim(l.palm, wp(fing).sub(wp(l.palm)), palm ? palm(side) : V(1, -0.35, 0));
    });
    const standing = () => { for (const [x, p, q] of rest) { x.position.copy(p); x.quaternion.copy(q); } root.updateMatrixWorld(true); };
    if (!cfg.noRide) {
    const m = ride.moto, k = ride.bike;
    clips.moto = { start: frames.length, n: 1, dur: 1, loop: true };
    sit(m, 0.3, () => m.peg);
    snap();
    const n = 20;
    clips.pedal = { start: frames.length, n, dur: 1, loop: true, gear: k.gear };
    for (let i = 0; i < n; i++) {
      sit(k, 0.55, (side) => { const a = k.a0 - (i / n) * Math.PI * 2 + (side < 0 ? Math.PI : 0); return [k.crank[0] + Math.cos(a) * k.r + 0.03, k.crank[1] + Math.sin(a) * k.r + 0.02, k.crank[2]]; });
      snap();
    }
    }

    // entrar no carro: origem no chão, embaixo do banco do motorista; começa do lado de fora, de frente para a porta
    const local = () => sk.bones.map((x) => [x.position.clone(), x.quaternion.clone()]);
    sit({ seat: [0, 0.34], hand: [0.46, 0.78, 0.16] }, -0.28, () => [0.64, 0.3, 0.13]);
    const seated = local(), N = 26, outer = new THREE.Group();
    outer.add(root);
    const ease = (a, b, t) => { const u = Math.min(1, Math.max(0, (t - a) / (b - a))); return u * u * (3 - 2 * u); };
    clips.enter = { start: frames.length, n: N, dur: 1.3, loop: false, side: ENTER_SIDE };
    for (let i = 0; i < N; i++) {
      const t = i / (N - 1), low = ease(0.2, 0.85, t), slide = ease(0.1, 0.9, t), spin = ease(0.15, 0.8, t);
      sk.bones.forEach((x, q) => { x.position.lerpVectors(rest[q][1], seated[q][0], low); x.quaternion.slerpQuaternions(rest[q][2], seated[q][1], low); });
      outer.position.set(0, 0, -ENTER_SIDE * (1 - slide));
      outer.rotation.y = (-Math.PI / 2) * (1 - spin); // de frente para o carro -> de frente para o volante
      outer.updateMatrixWorld(true);
      snap();
    }
    outer.remove(root);

    // ---------- bar ----------
    // sentado na cadeira (quadril a 0,55 m), mãos na mesa; "drink" leva o copo da mão direita à boca
    const chair = { seat: [-0.02, 0.55] }, feet = () => [0.42, 0, 0.15];
    const onTable = (side) => [0.36, 0.8, side * 0.2];
    sit({ ...chair, hand: onTable }, 0.08, feet);
    const hb = new THREE.Box3(), hm = skinMat(head), hq = V();
    for (const t of tris) for (const v of t) if (v.b0 === head && v.w0 > 0.9) hb.expandByPoint(hq.copy(v.p).applyMatrix4(hm));
    const mouth = V(hb.max.x + 0.02, hb.min.y + (hb.max.y - hb.min.y) * 0.3, 0);
    const smooth = (u) => u * u * (3 - 2 * u);
    const ND = 48;
    clips.drink = { start: frames.length, n: ND, dur: 6, loop: true };
    for (let f = 0; f < ND; f++) {
      const t = f / ND, up = t < 0.12 ? smooth(t / 0.12) : t < 0.3 ? 1 : t < 0.42 ? 1 - smooth((t - 0.3) / 0.12) : 0;
      const a = V(...onTable(1)), b = V(mouth.x + 0.01, mouth.y - 0.06, mouth.z + 0.05), h = a.lerp(b, up);
      sit({ ...chair, hand: (side) => (side > 0 ? h.toArray() : onTable(side)), palm: (side) => (side > 0 ? V(1 - up * 0.7, -0.35 + up * 0.2, -up * 0.9) : V(1, -0.35, 0)) }, 0.08 - up * 0.1, feet);
      snap();
    }
    // "eat": garfadas do prato à boca, mais rápidas e curtas que o gole
    const NE = 32;
    clips.eat = { start: frames.length, n: NE, dur: 3.2, loop: true };
    const plate = (side) => [0.38, 0.79, side * 0.14];
    for (let f = 0; f < NE; f++) {
      const t = f / NE, up = t < 0.18 ? smooth(t / 0.18) : t < 0.3 ? 1 : t < 0.48 ? 1 - smooth((t - 0.3) / 0.18) : 0;
      const a = V(...plate(1)), b = V(mouth.x + 0.03, mouth.y - 0.03, mouth.z + 0.04), h = a.lerp(b, up);
      sit({ ...chair, hand: (side) => (side > 0 ? h.toArray() : [0.36, 0.79, -0.18]), palm: (side) => (side > 0 ? V(1 - up * 0.6, -0.5 + up * 0.5, -up * 0.8) : V(1, -0.35, 0)) }, 0.12 - up * 0.08, feet);
      snap();
    }
    // churrasqueiro, em pé atrás da churrasqueira (grelha a ~0,95 m): a direita vira os espetos, a esquerda abana o carvão
    const NG = 24;
    clips.grill = { start: frames.length, n: NG, dur: 2.4, loop: true };
    for (let f = 0; f < NG; f++) {
      const t = f / NG, a = t * Math.PI * 2;
      standing();
      rotateWorld(B('Abdomen'), new THREE.Quaternion().setFromAxisAngle(Z, -0.18));
      arms((side) => (side > 0 ? [0.42, 1.0 + 0.03 * Math.sin(a * 2), 0.12 + 0.14 * Math.sin(a)] : [0.34, 1.05 + 0.1 * Math.sin(a * 4), -0.3]),
        (side) => (side > 0 ? V(1, -0.2, 0) : V(0.6, -0.8 * Math.cos(a * 4), 0)));
      snap();
    }
    // barbeiro, em pé atrás da cadeira (cabeça do cliente ~0,5 m à frente, a ~1,25 m): a direita corta com a tesoura, a esquerda penteia
    const NC = 24;
    clips.cut = { start: frames.length, n: NC, dur: 2.4, loop: true };
    for (let f = 0; f < NC; f++) {
      const t = f / NC, a = t * Math.PI * 2;
      standing();
      rotateWorld(B('Abdomen'), new THREE.Quaternion().setFromAxisAngle(Z, -0.22));
      arms((side) => (side > 0 ? [0.4 + 0.03 * Math.sin(a * 6), 1.3 + 0.06 * Math.sin(a), 0.1 + 0.05 * Math.cos(a)] : [0.38, 1.36 - 0.08 * Math.sin(a * 2), -0.12]),
        (side) => (side > 0 ? V(0.5, 0.4 + 0.3 * Math.sin(a * 6), 0.5) : V(0.3, -0.2, 1)));
      snap();
    }
  }

  // empunhadura da mão direita na pose de origem (espaço da malha): o taco sai do punho pelo lado do polegar,
  // perpendicular ao antebraço; assim ele acompanha a mão em todas as animações (a espada do SwordSlash vira tacada)
  let grip = null;
  if (cfg.kind === 'person') {
    const bind = (n) => new THREE.Vector3().setFromMatrixPosition(new THREE.Matrix4().copy(sk.boneInverses[sk.bones.indexOf(B(n))]).invert());
    const palm = bind('PalmR'), mid = bind('MiddleHandR'), thumb = bind('Thumb1R'), fore = bind('LowerArmR');
    const arm = palm.clone().sub(fore).normalize();
    const axis = thumb.clone().sub(palm);
    axis.addScaledVector(arm, -axis.dot(arm)).normalize();
    // metros -> unidades da malha: pela escala real do osso (malha de origem -> mundo em metros)
    const toWorld = skinMat(sk.bones.indexOf(B('PalmR')));
    const unit = 1 / new THREE.Vector3().setFromMatrixColumn(toWorld, 0).length();
    grip = { at: palm.clone().lerp(mid, 0.55), axis, bone: remap.get(sk.bones.indexOf(B('PalmR'))), unit };
  }
  for (const t of tris) for (const v of t) { v.b0 = remap.get(v.b0); v.b1 = remap.get(v.b1); }
  const data = new Uint16Array(frames.length * used.length * 12);
  frames.flat().forEach((x, i) => (data[i] = THREE.DataUtils.toHalfFloat(x)));
  const sz = b.getSize(V());
  return { tris, head: remap.get(head), grip, meta: { kind: cfg.kind, len: +sz.x.toFixed(2), wid: 0.5, hei: +sz.y.toFixed(2), clips, nBones: used.length, nFrames: frames.length, anim: put(data) } };
}

/** Motociclista = homem sem cabelo e com capacete (preso ao osso da cabeça). */
function withHelmet(tris, head) {
  const bx = new THREE.Box3();
  for (const t of tris) for (const v of t) if (v.b0 === head && v.w0 > 0.9) bx.expandByPoint(v.p);
  const c = bx.getCenter(V()), s = bx.getSize(V());
  const hair = SLOTS.indexOf('hair') + 1;
  const out = tris.filter((t) => t[0].slot !== hair && !t.every((v) => v.b0 === head && v.p.z > c.z - s.z * 0.42));
  const g = new THREE.SphereGeometry(1, 18, 11).rotateX(Math.PI / 2).toNonIndexed(), P = g.attributes.position;
  // espaço original do modelo: +Z = cima, -Y = frente
  const r = V(s.x * 0.62, s.y * 0.6, s.z * 0.58);
  for (let i = 0; i < P.count; i += 3) {
    const n = [0, 1, 2].map((k) => V().fromBufferAttribute(P, i + k)), m = n[0].clone().add(n[1]).add(n[2]).divideScalar(3);
    // decide por célula da esfera (os dois triângulos juntos), para a viseira ter borda reta
    const cell = Math.floor((Math.atan2(m.x, -m.y) / (Math.PI * 2)) * 18 + 9.5), row = Math.floor((Math.acos(m.z / m.length()) / Math.PI) * 11);
    const visor = cell >= 6 && cell <= 12 && row >= 4 && row <= 6;
    out.push(n.map((q) => ({ p: q.clone().multiply(r).add(c), n: q.clone().normalize(), c: visor ? [18, 20, 24] : [255, 255, 255], slot: visor ? 0 : SLOTS.indexOf('body') + 1, b0: head, b1: head, w0: 1 })));
  }
  return out;
}

/** Taco de beisebol de madeira, preso ao osso da mão (cabo fino, ponta grossa). */
function withBat(tris, grip) {
  const u = grip.unit; // metros -> unidades da malha original
  const out = tris.slice();
  // seção ao longo do taco: [distância a partir do punho (m), raio (m)]
  const prof = [[-0.1, 0.022], [-0.085, 0.03], [-0.075, 0.016], [0.25, 0.018], [0.5, 0.03], [0.74, 0.036], [0.78, 0.03], [0.8, 0.0]];
  const a = grip.axis, side = Math.abs(a.y) < 0.9 ? V(0, 1, 0) : V(1, 0, 0);
  const e1 = side.clone().cross(a).normalize(), e2 = a.clone().cross(e1).normalize();
  const SEG = 10, wood = [176, 122, 66], knob = [60, 44, 34];
  const ring = (d, r) => Array.from({ length: SEG }, (_, k) => {
    const t = (k / SEG) * Math.PI * 2, n = e1.clone().multiplyScalar(Math.cos(t)).addScaledVector(e2, Math.sin(t));
    return { p: grip.at.clone().addScaledVector(a, d * u).addScaledVector(n, r * u), n };
  });
  const vtx = (q, c) => ({ p: q.p, n: q.n, c, slot: 0, b0: grip.bone, b1: grip.bone, w0: 1 });
  for (let i = 0; i + 1 < prof.length; i++) {
    const A = ring(...prof[i]), Bq = ring(...prof[i + 1]), c = i < 2 ? knob : wood;
    for (let k = 0; k < SEG; k++) {
      const k2 = (k + 1) % SEG;
      out.push([vtx(A[k], c), vtx(Bq[k], c), vtx(Bq[k2], c)], [vtx(A[k], c), vtx(Bq[k2], c), vtx(A[k2], c)]);
    }
  }
  // tampa do cabo
  const cap = ring(...prof[0]), ctr = { p: grip.at.clone().addScaledVector(a, prof[0][0] * u), n: a.clone().negate() };
  for (let k = 0; k < SEG; k++) out.push([vtx(ctr, knob), vtx(cap[(k + 1) % SEG], knob), vtx(cap[k], knob)]);
  return out;
}

/**
 * Objeto de revolução preso à mão direita, ao longo do eixo do polegar (como o taco).
 * prof: [distância do punho (m), raio (m), cor do trecho até o próximo ponto]; começa e termina com raio 0.
 */
function withProp(tris, grip, prof) {
  const u = grip.unit, out = tris.slice(), a = grip.axis, side = Math.abs(a.y) < 0.9 ? V(0, 1, 0) : V(1, 0, 0);
  const e1 = side.clone().cross(a).normalize(), e2 = a.clone().cross(e1).normalize(), SEG = 10;
  const ring = (d, r, dr) => Array.from({ length: SEG }, (_, k) => {
    const t = (k / SEG) * Math.PI * 2, n = e1.clone().multiplyScalar(Math.cos(t)).addScaledVector(e2, Math.sin(t));
    return { p: grip.at.clone().addScaledVector(a, d * u).addScaledVector(n, r * u), n: r ? n.clone().addScaledVector(a, -dr).normalize() : a.clone().multiplyScalar(-dr || 1) };
  });
  const vtx = (q, c) => ({ p: q.p, n: q.n, c, slot: 0, b0: grip.bone, b1: grip.bone, w0: 1 });
  for (let i = 0; i + 1 < prof.length; i++) {
    const [d0, r0, c] = prof[i], [d1, r1] = prof[i + 1];
    if (d0 === d1 && r0 === r1) continue;
    const dr = d0 === d1 ? Math.sign(r0 - r1) : (r1 - r0) / Math.abs(d1 - d0) * 0.5; // tampa: normal ao longo do eixo
    const A = ring(d0, r0, d0 === d1 ? dr : dr), Bq = ring(d1, r1, d0 === d1 ? dr : dr);
    for (let k = 0; k < SEG; k++) {
      const k2 = (k + 1) % SEG;
      out.push([vtx(A[k], c), vtx(Bq[k], c), vtx(Bq[k2], c)], [vtx(A[k], c), vtx(Bq[k2], c), vtx(A[k2], c)]);
    }
  }
  return out;
}
// copo americano de cerveja (a espuma fica do lado do polegar, para cima)
const BEER = [220, 150, 36], FOAM = [250, 246, 232];
const CUP = [[-0.05, 0, BEER], [-0.05, 0.026, BEER], [0.028, 0.031, FOAM], [0.045, 0.032, FOAM], [0.045, 0, FOAM]];
// espeto de churrasco: palito com três pedaços de carne
const STICK = [196, 170, 120], MEAT = [120, 62, 34];
const SKEWER = [[-0.06, 0, STICK], [-0.06, 0.005, STICK],
  ...[0.12, 0.19, 0.26].flatMap((d) => [[d, 0.005, MEAT], [d, 0.022, MEAT], [d + 0.055, 0.022, STICK], [d + 0.055, 0.005, STICK]]),
  [0.4, 0.004, STICK], [0.4, 0, STICK]];

// tesoura de barbeiro: duas lâminas finas de aço
const STEEL = [200, 205, 212], RING = [30, 30, 30];
const SCISSORS = [[-0.03, 0, RING], [-0.03, 0.016, RING], [0, 0.016, STEEL], [0, 0.008, STEEL], [0.11, 0.002, STEEL], [0.11, 0, STEEL]];

// garfo: cabo fino e a ponta mais larga
const FORK = [[-0.04, 0, STEEL], [-0.04, 0.006, STEEL], [0.1, 0.004, STEEL], [0.11, 0.011, STEEL], [0.15, 0.011, STEEL], [0.15, 0, STEEL]];

// ---------- tudo ----------
const TARGET = { person: [2200, 330], dog: [2200, 300], car: [4200, 560], moto: [2200, 420], bike: [5800, 420] };
const header = { slots: SLOTS, models: {} };
const order = ['bike', 'moto', ...Object.keys(MODELS).filter((k) => k !== 'bike' && k !== 'moto')]; // poses dependem da bike e da moto
function emit(name, kind, tris, meta, farTris = tris) {
  const scale = Math.max(maxAbs(tris), maxAbs(farTris));
  let near = weld(tris, true);
  const full = near.index.length / 3;
  // de perto fica a malha original (só a picape passa do limite); sem 'Permissive', para não borrar as quinas
  if (full > TARGET[kind][0]) near = simplify(near, TARGET[kind][0], 0.01, ['Prune']).mesh;
  const far = simplify(weld(farTris, false), TARGET[kind][1], 0.08);
  header.models[name] = { ...meta, scale, lods: [putMesh(near, true, scale), putMesh(far.mesh, false, scale)] };
  console.log(name.padEnd(8), `${full} tri -> perto ${near.index.length / 3} / longe ${far.mesh.index.length / 3} (erro ${far.err.toFixed(3)})`, `${meta.len} x ${meta.wid} x ${meta.hei} m`, meta.clips ? Object.entries(meta.clips).map(([k, c]) => `${k}:${c.n}${c.stride ? `(${c.stride} m)` : ''}`).join(' ') : `${meta.bones.length} peças móveis`);
}
for (const name of order) {
  const cfg = MODELS[name], { gltf, sample } = await loadGlb(name);
  if (cfg.kind === 'person' || cfg.kind === 'dog') {
    const r = buildAnimated(name, cfg, gltf);
    emit(name, cfg.kind, r.tris, r.meta);
    if (name === 'man') {
      emit('biker', 'person', withHelmet(r.tris, r.head), r.meta);
      emit('brute', 'person', withBat(r.tris, r.grip), r.meta);
      emit('drinker', 'person', withProp(r.tris, r.grip, CUP), r.meta);
      emit('griller', 'person', withProp(r.tris, r.grip, SKEWER), r.meta);
      emit('barber', 'person', withProp(r.tris, r.grip, SCISSORS), r.meta);
      emit('eater', 'person', withProp(r.tris, r.grip, FORK), r.meta);
    }
    if (name === 'woman') {
      emit('drinkerW', 'person', withProp(r.tris, r.grip, CUP), r.meta);
      emit('eaterW', 'person', withProp(r.tris, r.grip, FORK), r.meta);
    }
  } else {
    const r = buildVehicle(name, cfg, gltf, sample);
    emit(name, cfg.kind, r.tris, r.meta, r.far);
  }
}
let js = Buffer.from(JSON.stringify(header));
js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 32)]);
const len = Buffer.alloc(4);
len.writeUInt32LE(js.length);
const out = Buffer.concat([len, js, ...chunks]);
await mkdir('public/models', { recursive: true });
await writeFile('public/models/models.bin', out);
// versão (hash do conteúdo) usada na URL do arquivo: um models.bin novo nunca vem do cache do navegador/servidor
const version = createHash('sha256').update(out).digest('hex').slice(0, 12);
await writeFile('src/modelsVersion.ts', `// Gerado por scripts/build-models.mjs: hash de public/models/models.bin (vai na URL para furar o cache).\nexport const MODELS_VERSION = '${version}';\n`);
await writeFile('public/models/CREDITS.md', ['# Modelos 3D', '', 'Baixados do [Poly Pizza](https://poly.pizza) e convertidos por `scripts/build-models.mjs` (malhas simplificadas, animações reamostradas, cores trocadas, poses de pilotar e pedalar acrescentadas).', '', '| Modelo | Autor | Licença |', '|---|---|---|', ...Object.values(MODELS).map((m) => `| [${m.title}](https://poly.pizza/m/${m.id}) | ${m.author} | ${m.licence === 'CC-BY 3.0' ? '[CC-BY 3.0](https://creativecommons.org/licenses/by/3.0/)' : m.licence} |`), ''].join('\n'));
console.log(`public/models/models.bin: ${(out.length / 1024).toFixed(0)} KB`);
