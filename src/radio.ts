/**
 * Rádio do carro, no estilo GTA: Q/E trocam de emissora, com chiado de sintonia entre uma e outra.
 * As emissoras são rádios reais de Penápolis tocando ao vivo pelo stream público delas
 * (o jogo só aponta para o stream; nada é copiado ou hospedado aqui).
 */
export interface Station { name: string; freq: string; genre: string; url: string; color: string }

export const STATIONS: Station[] = [
  { name: 'Difusora de Penápolis', freq: '88,3 FM', genre: 'Notícias e variedades', url: 'https://shout35.crossradio.com.br:18020/1', color: '#1e6fd9' },
  { name: 'Rede Show FM', freq: '93,5 FM', genre: 'Eclética', url: 'https://live8.livemus.com.br:28124/stream', color: '#e0452b' },
  { name: 'Sertaneja FM Penápolis', freq: 'Web', genre: 'Sertanejo raiz', url: 'https://stream.zeno.fm/mvu6q1ex2tzuv', color: '#c89a2c' },
];

const KEY = 'penapolis.radio';

export class Radio {
  /** -1 = desligado */
  index = -1;
  private audio = new Audio();
  private ctx: AudioContext | null = null;
  private noise: { src: AudioBufferSourceNode; gain: GainNode } | null = null;
  private hideTimer = 0;
  private readonly el: HTMLElement;
  volume = 0.8;

  constructor() {
    this.audio.preload = 'none';
    this.el = document.getElementById('radio')!;
    this.audio.addEventListener('playing', () => { this.stopStatic(); this.render('ao vivo'); });
    this.audio.addEventListener('error', () => { if (this.index >= 0) { this.render('sem sinal'); this.startStatic(0.05); } });
    this.audio.addEventListener('waiting', () => { if (this.index >= 0) this.render('sintonizando...'); });
    const saved = Number(localStorage.getItem(KEY) ?? '0');
    this.index = Number.isFinite(saved) ? Math.max(-1, Math.min(STATIONS.length - 1, saved)) : 0;
    this.render('Q / E para trocar de rádio');
  }

  /** O navegador só deixa tocar áudio depois de uma interação: chamado na primeira tecla. */
  unlock() {
    if (this.ctx) {
      // retoma o que o navegador bloqueou (no celular o primeiro toque não vale como interação)
      if (this.ctx.state !== 'running') void this.ctx.resume();
      if (this.index >= 0 && this.audio.paused && this.audio.src && !this.audio.error) this.audio.play().catch(() => {});
      return;
    }
    this.ctx = new AudioContext();
    if (this.ctx.state !== 'running') void this.ctx.resume();
    if (this.index >= 0) this.tune(this.index);
  }

  next(dir: 1 | -1) {
    this.unlock();
    // ciclo: desligado -> 0 -> 1 -> ... -> desligado
    let i = this.index + dir;
    if (i >= STATIONS.length) i = -1;
    if (i < -1) i = STATIONS.length - 1;
    this.tune(i);
  }

  private tune(i: number) {
    this.index = i;
    localStorage.setItem(KEY, String(i));
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    if (i < 0) {
      this.stopStatic();
      this.render('');
      return;
    }
    this.startStatic(0.18);
    this.audio.src = STATIONS[i].url;
    this.audio.volume = this.volume;
    this.audio.play().catch(() => this.render('toque uma tecla para ouvir'));
    this.render('sintonizando...');
  }

  /** Abaixa o rádio (ex.: mapa aberto). */
  duck(on: boolean) {
    this.audio.volume = on ? this.volume * 0.35 : this.volume;
  }

  private startStatic(level: number) {
    if (!this.ctx) return;
    this.stopStatic();
    const ctx = this.ctx;
    const buf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let k = 0; k < d.length; k++) d[k] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 1800;
    band.Q.value = 0.6;
    const gain = ctx.createGain();
    gain.gain.value = level;
    src.connect(band).connect(gain).connect(ctx.destination);
    src.start();
    this.noise = { src, gain };
    // chiado curto de troca de estação; some sozinho se o stream demorar
    setTimeout(() => { if (this.noise?.src === src) gain.gain.setTargetAtTime(level * 0.25, ctx.currentTime, 0.2); }, 450);
    setTimeout(() => { if (this.noise?.src === src) this.stopStatic(); }, 4000);
  }

  private stopStatic() {
    if (!this.noise || !this.ctx) return;
    const { src, gain } = this.noise;
    gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
    src.stop(this.ctx.currentTime + 0.3);
    this.noise = null;
  }

  /** Painel no topo da tela: emissora atual e as vizinhas, como a roda de rádios do GTA. */
  private render(status: string) {
    const st = STATIONS[this.index];
    const dots = [-1, ...STATIONS.map((_, i) => i)]
      .map((i) => `<span class="dot${i === this.index ? ' on' : ''}" style="background:${i < 0 ? '#777' : STATIONS[i].color}"></span>`)
      .join('');
    this.el.innerHTML = st
      ? `<div class="name" style="color:${st.color}">${st.name}</div><div class="meta">${st.freq} · ${st.genre}${status ? ' · ' + status : ''}</div><div class="dots">${dots}</div>`
      : `<div class="name">Rádio desligado</div><div class="meta">${status || 'Q / E liga'}</div><div class="dots">${dots}</div>`;
    this.el.style.opacity = '1';
    clearTimeout(this.hideTimer);
    this.hideTimer = window.setTimeout(() => (this.el.style.opacity = '0'), 3500);
  }
}
