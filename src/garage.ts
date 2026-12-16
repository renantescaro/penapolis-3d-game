// Oficinas mecânicas: uma vaga marcada no chão em frente à porta de cada oficina do mapa.
// Parando o carro na vaga, ele "entra" na oficina (a tela escurece) e abre o menu de compras:
// com os pontos (ciclistas e motoqueiros acertados) dá para comprar o turbo, que leva o carro a 200 km/h.
import * as THREE from 'three';
import type { Place } from './mapTypes';
import type { Car } from './car';

type H = (x: number, z: number) => number;

/** preço do turbo, em pontos */
export const TURBO_PRICE = 5;
/** tamanho da vaga: largura e comprimento (m), a partir da porta */
const PAD_W = 3.4, PAD_L = 5.6;
/** parado (m/s) para entrar */
const STOP = 1.5;

interface Shop { name: string; x: number; z: number; nx: number; nz: number }

export class Garages {
  private readonly shops: Shop[] = [];
  private open: Shop | null = null;
  /** a oficina de onde o carro acabou de sair: só abre de novo depois que ele deixar a vaga */
  private left: Shop | null = null;
  private readonly el = document.getElementById('garage')!;
  private readonly nameEl = document.getElementById('garage-name')!;
  private readonly ptsEl = document.getElementById('garage-pts')!;
  private readonly buyEl = document.getElementById('garage-buy') as HTMLButtonElement;
  private readonly msgEl = document.getElementById('garage-msg')!;

  /** pontos atuais e como gastá-los (main.ts) */
  points = () => 0;
  spend: (n: number) => void = () => {};
  /** turbo instalado agora (para o velocímetro) */
  onTurbo: (() => void) | null = null;

  constructor(scene: THREE.Scene, places: Place[], H: H, private car: () => Car) {
    for (const p of places) {
      if (p.t !== 4 || p.s) continue; // oficina com fachada (porta de enrolar)
      this.shops.push({ name: p.n, x: p.x, z: p.z, nx: Math.sin(p.a), nz: Math.cos(p.a) });
    }
    // vagas: um retângulo azul com "OFICINA" por oficina, num único InstancedMesh
    const mesh = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(PAD_W, PAD_L).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: padTexture(), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 }),
      Math.max(1, this.shops.length),
    );
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1);
    this.shops.forEach((s, i) => {
      const cx = s.x + s.nx * (PAD_L / 2 + 0.3), cz = s.z + s.nz * (PAD_L / 2 + 0.3);
      // acima do ponto mais alto embaixo da vaga (calçada, meio-fio)
      let y = -Infinity;
      for (const [a, b] of [[0, 0], [1, 1], [1, -1], [-1, 1], [-1, -1]])
        y = Math.max(y, H(cx + s.nx * a * PAD_L * 0.45 + s.nz * b * PAD_W * 0.45, cz + s.nz * a * PAD_L * 0.45 - s.nx * b * PAD_W * 0.45));
      // o "para cima" da textura aponta para a porta: dá para ler chegando de frente
      q.setFromAxisAngle(up, Math.atan2(s.nx, s.nz));
      mesh.setMatrixAt(i, m4.compose(new THREE.Vector3(cx, y + 0.2, cz), q, one));
    });
    mesh.count = this.shops.length;
    mesh.renderOrder = 5;
    mesh.computeBoundingSphere();
    scene.add(mesh);

    this.buyEl.addEventListener('click', () => this.buy());
    document.getElementById('garage-exit')!.addEventListener('click', () => this.close());
    addEventListener('keydown', (e) => {
      if (!this.open) return;
      if (e.code === 'Enter' || e.code === 'KeyT') this.buy();
      else if (e.code === 'Escape' || e.code === 'KeyF') this.close();
      e.stopImmediatePropagation();
    }, true);
  }

  get isOpen() { return !!this.open; }

  /** Vaga em que o carro está (ou null): na frente da porta, até PAD_L dela. */
  private at(x: number, z: number) {
    for (const s of this.shops) {
      const dx = x - s.x, dz = z - s.z;
      if (Math.abs(dx) > 9 || Math.abs(dz) > 9) continue;
      const along = dx * s.nx + dz * s.nz, side = dx * s.nz - dz * s.nx;
      if (along > 0 && along < PAD_L + 1 && Math.abs(side) < PAD_W / 2 + 0.5) return s;
    }
    return null;
  }

  /** A cada quadro, com o jogador dirigindo: parou na vaga → entra na oficina. */
  update(driving: boolean) {
    if (this.open) return;
    const car = this.car(), p = car.body.translation();
    const s = driving ? this.at(p.x, p.z) : null;
    if (s !== this.left) this.left = null;
    if (!s || s === this.left || Math.abs(car.speed) > STOP) return;
    this.open = s;
    car.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    car.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.nameEl.textContent = s.name;
    this.msgEl.textContent = '';
    this.refresh();
    this.el.classList.add('show');
  }

  private refresh() {
    const pts = this.points(), car = this.car();
    this.ptsEl.textContent = String(pts);
    this.buyEl.disabled = car.turbo;
    this.buyEl.classList.toggle('short', pts < TURBO_PRICE);
    this.buyEl.textContent = car.turbo ? 'Instalado ✓' : `Comprar · ${TURBO_PRICE} pontos`;
  }

  private buy() {
    const car = this.car();
    if (car.turbo) return;
    if (this.points() < TURBO_PRICE) {
      this.msgEl.textContent = `Faltam ${TURBO_PRICE - this.points()} pontos. Acerte ciclistas e motoqueiros!`;
      return;
    }
    this.spend(TURBO_PRICE);
    car.turbo = true;
    this.msgEl.textContent = 'Turbo instalado! Agora este carro chega a 200 km/h.';
    this.onTurbo?.();
    this.refresh();
  }

  close() {
    if (!this.open) return;
    this.left = this.open;
    this.open = null;
    this.el.classList.remove('show');
  }
}

/** Textura da vaga: fundo azul translúcido, borda tracejada, chave inglesa e "OFICINA". */
function padTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 420;
  const g = c.getContext('2d')!;
  g.fillStyle = 'rgba(30, 110, 230, 0.45)';
  g.fillRect(0, 0, c.width, c.height);
  g.strokeStyle = '#ffffff';
  g.lineWidth = 14;
  g.setLineDash([34, 20]);
  g.strokeRect(10, 10, c.width - 20, c.height - 20);
  g.setLineDash([]);
  g.fillStyle = '#ffffff';
  g.font = 'bold 50px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('OFICINA', c.width / 2, 110);
  // chave inglesa
  g.save();
  g.translate(c.width / 2, 250);
  g.rotate(-Math.PI / 4);
  g.fillRect(-12, -70, 24, 140);
  g.beginPath();
  g.arc(0, -80, 34, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = 'rgba(30, 110, 230, 1)';
  g.fillRect(-12, -122, 24, 46);
  g.restore();
  g.fillStyle = '#ffffff';
  g.font = 'bold 30px system-ui, sans-serif';
  g.fillText('PARE AQUI', c.width / 2, 370);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
