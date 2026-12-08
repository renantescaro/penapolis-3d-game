import type { MapData } from './mapTypes';
import type { Pt } from './roadGraph';
import { drawArrow, drawPin } from './bigMap';

export const PX_PER_M = 0.6; // resolução do mapa pré-desenhado
const ZOOM = 0.9; // pixels de tela por pixel do mapa

/** Minimapa circular que gira com o carro (frente sempre para cima). */
export class Minimap {
  /** Mapa inteiro pré-desenhado (também usado pelo mapa em tela cheia). */
  readonly off = document.createElement('canvas');
  private ctx: CanvasRenderingContext2D;

  constructor(private canvas: HTMLCanvasElement, private map: MapData) {
    this.ctx = canvas.getContext('2d')!;
    const R = map.radius;
    const size = Math.ceil(R * 2 * PX_PER_M);
    this.off.width = this.off.height = size;
    const g = this.off.getContext('2d')!;
    const tx = (v: number) => (v + R) * PX_PER_M;
    const path = (p: number[], close: boolean) => {
      g.beginPath();
      for (let i = 0; i < p.length; i += 2) (i ? g.lineTo : g.moveTo).call(g, tx(p[i]), tx(p[i + 1]));
      if (close) g.closePath();
    };

    g.fillStyle = '#2e3a2a';
    g.fillRect(0, 0, size, size);
    for (const a of map.areas) {
      g.fillStyle = a.k === 'water' ? '#2f5d80' : a.k === 'farm' ? '#4b4f32' : '#3f6236';
      path(a.p, true);
      g.fill();
    }
    g.fillStyle = '#5a5e5a';
    for (const b of map.buildings) { path(b.p, true); g.fill(); }
    g.lineCap = g.lineJoin = 'round';
    g.strokeStyle = '#2f5d80';
    for (const w of map.waterways) { g.lineWidth = Math.max(2, w.tw * 2 * PX_PER_M); path(w.p, false); g.stroke(); }
    for (const pass of ['minor', 'major'] as const) {
      for (const r of map.roads) {
        const major = ['primary', 'secondary', 'tertiary'].includes(r.t);
        if ((pass === 'major') !== major) continue;
        g.strokeStyle = major ? '#e8c860' : '#d8d8d0';
        g.lineWidth = Math.max(2, r.w * PX_PER_M);
        path(r.p, false);
        g.stroke();
      }
    }
  }

  draw(x: number, z: number, fx: number, fz: number, route: Pt[] = [], dest: Pt | null = null) {
    const { ctx, canvas } = this;
    const S = canvas.width;
    const R = this.map.radius;
    const theta = -Math.PI / 2 - Math.atan2(fz, fx);
    ctx.clearRect(0, 0, S, S);
    ctx.save();
    ctx.beginPath();
    ctx.arc(S / 2, S / 2, S / 2 - 2, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = '#1e261c';
    ctx.fillRect(0, 0, S, S);
    ctx.translate(S / 2, S / 2);
    ctx.rotate(theta);
    ctx.scale(ZOOM, ZOOM);
    ctx.drawImage(this.off, -(x + R) * PX_PER_M, -(z + R) * PX_PER_M);

    // rota do GPS
    if (route.length > 1) {
      ctx.lineCap = ctx.lineJoin = 'round';
      for (const [color, width] of [['#2a0a3a', 9], ['#c04dff', 5]] as const) {
        ctx.strokeStyle = color;
        ctx.lineWidth = width / ZOOM;
        ctx.beginPath();
        route.forEach((p, i) => {
          const sx = (p.x - x) * PX_PER_M, sy = (p.z - z) * PX_PER_M;
          if (i) ctx.lineTo(sx, sy);
          else ctx.moveTo(sx, sy);
        });
        ctx.stroke();
      }
    }
    ctx.restore();

    // destino: preso na borda quando está fora do minimapa
    if (dest) {
      const vx = (dest.x - x) * PX_PER_M * ZOOM, vy = (dest.z - z) * PX_PER_M * ZOOM;
      let dx = vx * Math.cos(theta) - vy * Math.sin(theta);
      let dy = vx * Math.sin(theta) + vy * Math.cos(theta);
      const maxR = S / 2 - 16, len = Math.hypot(dx, dy);
      if (len > maxR) { dx *= maxR / len; dy *= maxR / len; }
      drawPin(ctx, { x: S / 2 + dx, y: S / 2 + dy + 8 }, 7);
    }

    // jogador
    ctx.save();
    ctx.translate(S / 2, S / 2);
    drawArrow(ctx, 9);
    ctx.restore();

    // indicador de Norte na borda
    const nx = S / 2 + Math.cos(theta - Math.PI / 2) * (S / 2 - 14);
    const ny = S / 2 + Math.sin(theta - Math.PI / 2) * (S / 2 - 14);
    ctx.fillStyle = '#e04040';
    ctx.beginPath();
    ctx.arc(nx, ny, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 11px system-ui';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', nx, ny + 0.5);
  }
}
