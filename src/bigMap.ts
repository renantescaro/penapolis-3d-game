import type { Pt } from './roadGraph';

export interface BigMapState {
  car: Pt;
  heading: Pt; // direção da frente do carro
  route: Pt[];
  dest: Pt | null;
}

/**
 * Mapa em tela cheia (tecla M). Reaproveita a imagem pré-desenhada do minimapa.
 * Roda do mouse = zoom, arrastar = mover, clique = marcar destino, botão direito = limpar.
 */
export class BigMap {
  open = false;
  private root = document.getElementById('bigmap')!;
  private canvas = this.root.querySelector('canvas')!;
  private ctx = this.canvas.getContext('2d')!;
  private label = document.getElementById('bigmap-street')!;
  private cx = 0;
  private cz = 0;
  private scale = 1; // pixels de tela por metro
  private drag: { x: number; y: number; moved: boolean } | null = null;
  private mouse: { x: number; y: number } | null = null;

  constructor(
    private image: HTMLCanvasElement,
    private pxPerM: number,
    private radius: number,
    private streetAt: (x: number, z: number) => string,
    private onPick: (x: number, z: number) => void,
    private onClear: () => void,
  ) {
    const c = this.canvas;
    c.style.touchAction = 'none';
    const zoomAt = (sx: number, sy: number, factor: number) => {
      const before = this.toWorld(sx, sy);
      this.scale = Math.min(4, Math.max(0.12, this.scale * factor));
      const after = this.toWorld(sx, sy);
      this.cx += before.x - after.x; // zoom em volta do ponto
      this.cz += before.z - after.z;
    };
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      zoomAt(e.offsetX, e.offsetY, Math.exp(-e.deltaY * 0.0015));
    }, { passive: false });

    // ponteiros (mouse e toque): 1 dedo arrasta / toca para marcar; 2 dedos = pinça (zoom)
    const pts = new Map<number, { x: number; y: number }>();
    let pinch: number | null = null;
    const local = (e: PointerEvent) => { const r = c.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    c.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      c.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, local(e));
      if (pts.size === 1) this.drag = { x: e.clientX, y: e.clientY, moved: false };
      else { this.drag = null; const [p1, p2] = [...pts.values()]; pinch = Math.hypot(p1.x - p2.x, p1.y - p2.y); }
    });
    c.addEventListener('pointermove', (e) => {
      const l = local(e);
      this.mouse = e.pointerType === 'mouse' ? l : null;
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, l);
      if (pts.size >= 2 && pinch) {
        const [p1, p2] = [...pts.values()];
        const d = Math.hypot(p1.x - p2.x, p1.y - p2.y);
        zoomAt((p1.x + p2.x) / 2, (p1.y + p2.y) / 2, d / pinch);
        pinch = d;
        return;
      }
      if (!this.drag) return;
      const dx = e.clientX - this.drag.x, dy = e.clientY - this.drag.y;
      if (Math.abs(dx) + Math.abs(dy) > (e.pointerType === 'mouse' ? 4 : 10)) this.drag.moved = true;
      if (this.drag.moved) {
        this.cx -= dx / this.scale;
        this.cz -= dy / this.scale;
        this.drag.x = e.clientX;
        this.drag.y = e.clientY;
      }
    });
    const end = (e: PointerEvent) => {
      if (!pts.has(e.pointerId)) return;
      if (this.drag && !this.drag.moved && pts.size === 1 && e.type === 'pointerup') {
        const l = local(e);
        const w = this.toWorld(l.x, l.y);
        this.onPick(w.x, w.z);
      }
      pts.delete(e.pointerId);
      if (pts.size < 2) pinch = null;
      this.drag = null;
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      this.onClear();
    });
    document.getElementById('bigmap-clear')?.addEventListener('click', () => this.onClear());
  }

  toggle(car: Pt) {
    this.open = !this.open;
    this.root.style.display = this.open ? 'block' : 'none';
    if (this.open) {
      this.cx = car.x;
      this.cz = car.z;
      this.resize();
      this.scale = Math.min(this.canvas.width, this.canvas.height) / 1400; // ~1,4 km na tela
    }
  }

  private resize() {
    this.canvas.width = innerWidth;
    this.canvas.height = innerHeight;
  }

  private toScreen(x: number, z: number) {
    return { x: (x - this.cx) * this.scale + this.canvas.width / 2, y: (z - this.cz) * this.scale + this.canvas.height / 2 };
  }

  private toWorld(sx: number, sy: number): Pt {
    return { x: (sx - this.canvas.width / 2) / this.scale + this.cx, z: (sy - this.canvas.height / 2) / this.scale + this.cz };
  }

  draw(s: BigMapState) {
    if (!this.open) return;
    if (this.canvas.width !== innerWidth || this.canvas.height !== innerHeight) this.resize();
    const { ctx, canvas } = this;
    const W = canvas.width, H = canvas.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#1e261c';
    ctx.fillRect(0, 0, W, H);

    // imagem do mapa: pixel p da imagem = mundo (p / pxPerM - radius)
    const k = this.scale / this.pxPerM;
    ctx.setTransform(k, 0, 0, k, (-this.radius - this.cx) * this.scale + W / 2, (-this.radius - this.cz) * this.scale + H / 2);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.image, 0, 0);
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    // rota
    if (s.route.length > 1) {
      ctx.lineCap = ctx.lineJoin = 'round';
      for (const [color, width] of [['#2a0a3a', 9], ['#c04dff', 5]] as const) {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.beginPath();
        s.route.forEach((p, i) => {
          const q = this.toScreen(p.x, p.z);
          if (i) ctx.lineTo(q.x, q.y);
          else ctx.moveTo(q.x, q.y);
        });
        ctx.stroke();
      }
    }

    if (s.dest) drawPin(ctx, this.toScreen(s.dest.x, s.dest.z));

    // carro
    const c = this.toScreen(s.car.x, s.car.z);
    ctx.save();
    ctx.translate(c.x, c.y);
    ctx.rotate(Math.atan2(s.heading.z, s.heading.x) + Math.PI / 2);
    drawArrow(ctx, 11);
    ctx.restore();

    // nome da rua sob o cursor
    if (this.mouse) {
      const w = this.toWorld(this.mouse.x, this.mouse.y);
      const name = this.streetAt(w.x, w.z);
      this.label.textContent = name;
      this.label.style.display = name ? 'block' : 'none';
      this.label.style.transform = `translate(${this.mouse.x + 16}px, ${this.mouse.y + 12}px)`;
    }
  }
}

export function drawArrow(ctx: CanvasRenderingContext2D, size: number) {
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, -size);
  ctx.lineTo(size * 0.78, size * 0.78);
  ctx.lineTo(0, size * 0.33);
  ctx.lineTo(-size * 0.78, size * 0.78);
  ctx.closePath();
  ctx.stroke();
  ctx.fill();
}

export function drawPin(ctx: CanvasRenderingContext2D, p: { x: number; y: number }, r = 9) {
  ctx.fillStyle = '#c04dff';
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.arc(p.x, p.y - r * 1.6, r, Math.PI * 0.85, Math.PI * 2.15);
  ctx.lineTo(p.x, p.y);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#fff';
  ctx.beginPath();
  ctx.arc(p.x, p.y - r * 1.6, r * 0.38, 0, Math.PI * 2);
  ctx.fill();
}
