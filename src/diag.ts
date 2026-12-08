import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { installCustomToneMapping } from './tonemap';

/**
 * Página de diagnóstico de cor (abrir com ?diag). Renderiza cenas mínimas — um plano de frente para a câmera —
 * variando uma coisa por vez (luz, material, cor por vértice, névoa, sombra, tone mapping) e mostra a cor lida
 * em cada uma. Serve para achar defeitos de driver em GPUs de celular sem depurar no aparelho.
 */
interface Test {
  name: string;
  mat: () => THREE.Material;
  sun?: boolean;
  /** sol de frente para o plano (pixel bem claro, entra na compressão do tone mapping) */
  front?: boolean;
  hemi?: boolean;
  fog?: boolean;
  shadow?: boolean;
  vcolor?: boolean;
  tm?: THREE.ToneMapping;
  /** lê a cor linear crua num render target float (mostra NaN/Inf) */
  raw?: boolean;
  /** mapa de ambiente: PMREM do céu (como no jogo), com ou sem o disco do sol */
  env?: 'disco' | 'semdisco';
}

const RED = '#c0392b';

export async function runDiag() {
  installCustomToneMapping();
  document.getElementById('loading')?.remove();
  document.getElementById('hud')?.remove();
  document.body.style.cssText = 'overflow:auto;background:#111;color:#eee;font:13px system-ui;padding:10px';

  const SIZE = 32;
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(1);
  renderer.setSize(SIZE, SIZE);
  renderer.toneMappingExposure = 0.9;
  const gl = renderer.getContext();
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : '?';
  const hp = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT);
  const floatRT = !!gl.getExtension('EXT_color_buffer_float');

  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
  camera.position.set(0, 0, 5);
  const geo = new THREE.PlaneGeometry(10, 10);
  const vgeo = geo.clone();
  const c = new THREE.Color(RED);
  vgeo.setAttribute('color', new THREE.Float32BufferAttribute(Array.from({ length: 4 }, () => [c.r, c.g, c.b]).flat(), 3));

  const lambert = (color = RED) => () => new THREE.MeshLambertMaterial({ color });
  const tests: Test[] = [
    { name: 'Basic vermelho (sem luz)', mat: () => new THREE.MeshBasicMaterial({ color: RED }) },
    { name: 'Lambert, só hemisfério', mat: lambert(), hemi: true },
    { name: 'Lambert + sol, sem TM', mat: lambert(), hemi: true, sun: true },
    { name: 'Lambert + sol, Neutral', mat: lambert(), hemi: true, sun: true, tm: THREE.NeutralToneMapping },
    { name: 'Lambert + sol, Custom (jogo)', mat: lambert(), hemi: true, sun: true, tm: THREE.CustomToneMapping },
    { name: 'Lambert + sol, ACES', mat: lambert(), hemi: true, sun: true, tm: THREE.ACESFilmicToneMapping },
    { name: 'Lambert cinza + sol, Custom', mat: lambert('#808080'), hemi: true, sun: true, tm: THREE.CustomToneMapping },
    { name: 'Lambert cor/vértice + sol, Custom', mat: () => new THREE.MeshLambertMaterial({ vertexColors: true }), hemi: true, sun: true, vcolor: true, tm: THREE.CustomToneMapping },
    { name: 'Lambert + sol + névoa, Custom', mat: lambert(), hemi: true, sun: true, fog: true, tm: THREE.CustomToneMapping },
    { name: 'Lambert + sol + sombra, Custom', mat: lambert(), hemi: true, sun: true, shadow: true, tm: THREE.CustomToneMapping },
    { name: 'Standard + sol, Custom', mat: () => new THREE.MeshStandardMaterial({ color: RED, roughness: 0.8 }), hemi: true, sun: true, tm: THREE.CustomToneMapping },
    { name: 'Phong + sol, Custom', mat: () => new THREE.MeshPhongMaterial({ color: RED }), hemi: true, sun: true, tm: THREE.CustomToneMapping },
    { name: 'Claro: Lambert bege + sol de frente, sem TM', mat: lambert('#d8cfb8'), hemi: true, sun: true, front: true },
    { name: 'Claro: Lambert bege + sol de frente, Neutral', mat: lambert('#d8cfb8'), hemi: true, sun: true, front: true, tm: THREE.NeutralToneMapping },
    { name: 'Claro: Lambert bege + sol de frente, Custom', mat: lambert('#d8cfb8'), hemi: true, sun: true, front: true, tm: THREE.CustomToneMapping },
    { name: 'Claro: Lambert bege + sol de frente, ACES', mat: lambert('#d8cfb8'), hemi: true, sun: true, front: true, tm: THREE.ACESFilmicToneMapping },
    { name: 'Claro: Lambert vermelho + sol de frente, Custom', mat: lambert(), hemi: true, sun: true, front: true, tm: THREE.CustomToneMapping },
    { name: 'Claro: Standard bege + sol de frente, Custom', mat: () => new THREE.MeshStandardMaterial({ color: '#d8cfb8', roughness: 0.8 }), hemi: true, sun: true, front: true, tm: THREE.CustomToneMapping },
    { name: 'Ambiente céu COM disco, Lambert, Custom', mat: lambert(), hemi: true, sun: true, env: 'disco', tm: THREE.CustomToneMapping },
    { name: 'Ambiente céu SEM disco, Lambert, Custom', mat: lambert(), hemi: true, sun: true, env: 'semdisco', tm: THREE.CustomToneMapping },
    { name: 'CRU ambiente céu COM disco, Lambert', mat: lambert(), hemi: true, sun: true, env: 'disco', raw: true },
    { name: 'CRU ambiente céu SEM disco, Lambert', mat: lambert(), hemi: true, sun: true, env: 'semdisco', raw: true },
    { name: 'CRU Lambert bege + sol de frente', mat: lambert('#d8cfb8'), hemi: true, sun: true, front: true, raw: true },
    { name: 'CRU Lambert só hemisfério', mat: lambert(), hemi: true, raw: true },
    { name: 'CRU Lambert + sol', mat: lambert(), hemi: true, sun: true, raw: true },
    { name: 'CRU Lambert cinza + sol', mat: lambert('#808080'), hemi: true, sun: true, raw: true },
  ];

  const envs: Record<string, THREE.Texture> = {};
  const pmrem = new THREE.PMREMGenerator(renderer);
  for (const k of ['disco', 'semdisco'] as const) {
    const sky = new Sky();
    sky.scale.setScalar(1000);
    const u = sky.material.uniforms;
    u.turbidity.value = 3.5;
    u.rayleigh.value = 1.1;
    u.mieCoefficient.value = 0.004;
    u.mieDirectionalG.value = 0.85;
    u.sunPosition.value.set(-0.55, 0.85, 0.4).normalize();
    u.showSunDisc.value = k === 'disco' ? 1 : 0;
    const es = new THREE.Scene();
    es.add(sky);
    envs[k] = pmrem.fromScene(es).texture;
  }

  const rows: string[] = [];
  for (const t of tests) {
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#000000');
    if (t.hemi) scene.add(new THREE.HemisphereLight('#cfe2ff', '#5b4a30', 0.55));
    if (t.sun) {
      const sun = new THREE.DirectionalLight('#fff0d2', 2.6);
      if (t.front) sun.position.set(0, 0, 5);
      else sun.position.set(-1.5, 2.5, 4);
      if (t.shadow) {
        sun.castShadow = true;
        sun.shadow.mapSize.set(512, 512);
        Object.assign(sun.shadow.camera, { left: -10, right: 10, top: 10, bottom: -10, near: 0.1, far: 50 });
      }
      scene.add(sun);
    }
    if (t.env) { scene.environment = envs[t.env]; scene.environmentIntensity = 0.2; }
    if (t.fog) scene.fog = new THREE.Fog('#c3d3e0', 50, 100);
    renderer.shadowMap.enabled = !!t.shadow;
    renderer.toneMapping = t.tm ?? THREE.NoToneMapping;
    const mesh = new THREE.Mesh(t.vcolor ? vgeo : geo, t.mat());
    mesh.receiveShadow = !!t.shadow;
    scene.add(mesh);

    let out: string;
    if (t.raw) {
      if (!floatRT) { rows.push(`<tr><td>${t.name}</td><td colspan=2>sem float RT</td></tr>`); continue; }
      const rt = new THREE.WebGLRenderTarget(SIZE, SIZE, { type: THREE.FloatType });
      renderer.setRenderTarget(rt);
      renderer.render(scene, camera);
      const px = new Float32Array(SIZE * SIZE * 4);
      renderer.readRenderTargetPixels(rt, 0, 0, SIZE, SIZE, px);
      renderer.setRenderTarget(null);
      const i = ((SIZE / 2) * SIZE + SIZE / 2) * 4;
      out = `linear ${[px[i], px[i + 1], px[i + 2]].map((v) => (Number.isFinite(v) ? v.toFixed(3) : String(v))).join(', ')}`;
      rt.dispose();
      rows.push(`<tr><td>${t.name}</td><td></td><td>${out}</td></tr>`);
    } else {
      renderer.render(scene, camera);
      const px = new Uint8Array(4);
      gl.readPixels(SIZE / 2, SIZE / 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      out = `${px[0]}, ${px[1]}, ${px[2]}`;
      rows.push(`<tr><td>${t.name}</td><td><span style="display:inline-block;width:38px;height:18px;border:1px solid #555;background:rgb(${px[0]},${px[1]},${px[2]})"></span></td><td>${out}</td></tr>`);
    }
    (mesh.material as THREE.Material).dispose();
  }

  document.body.innerHTML = `
    <h2 style="margin:4px 0">Diagnóstico de cor</h2>
    <div>GPU: <b>${gpu}</b></div>
    <div>highp fragment: ${hp ? `${hp.precision} bits` : '?'} · float RT: ${floatRT} · three r${THREE.REVISION}</div>
    <table style="border-collapse:collapse;margin-top:8px" cellpadding="4">${rows.join('')}</table>`;
  renderer.dispose();
}
