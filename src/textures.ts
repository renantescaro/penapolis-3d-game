import * as THREE from 'three';

// Texturas CC0 do Poly Haven (baixadas por scripts/fetch-textures.mjs para public/textures/).
//
// Cada textura de cor é usada como "detalhe": no shader ela é dividida pela própria cor média,
// então o tom final continua vindo da cor por vértice (a paleta de cada casa, rua etc.)
// e a imagem só acrescenta granulado, rejunte, telhas, manchas...

export interface DetailTex {
  map: THREE.Texture;
  /** cor média da textura em espaço linear (para normalizar o detalhe) */
  avg: THREE.Vector3;
  /** tamanho em metros que uma repetição da textura cobre */
  meters: number;
}

export interface Textures {
  asphalt: DetailTex;
  asphaltNormal: THREE.Texture;
  sidewalk: DetailTex;
  sidewalkNormal: THREE.Texture;
  wall: DetailTex;
  roof: DetailTex;
  slab: DetailTex;
  grass: DetailTex;
  metal: DetailTex;
}

const SIZES = { asphalt: 4, sidewalk: 2.4, wall: 3, roof: 3, slab: 4, grass: 4, metal: 3 };

const srgbToLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

function averageLinear(img: CanvasImageSource) {
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const g = c.getContext('2d')!;
  g.drawImage(img, 0, 0, 32, 32);
  const d = g.getImageData(0, 0, 32, 32).data;
  const sum = [0, 0, 0];
  for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) sum[k] += srgbToLinear(d[i + k] / 255);
  const n = d.length / 4;
  return new THREE.Vector3(sum[0] / n, sum[1] / n, sum[2] / n);
}

export async function loadTextures(renderer: THREE.WebGLRenderer): Promise<Textures> {
  const loader = new THREE.TextureLoader();
  const base = `${import.meta.env.BASE_URL}textures/`;
  const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const load = async (file: string, color: boolean) => {
    const t = await loader.loadAsync(base + file);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = aniso;
    t.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    return t;
  };
  const detail = async (name: keyof typeof SIZES): Promise<DetailTex> => {
    const map = await load(`${name}_color.jpg`, true);
    return { map, avg: averageLinear(map.image as CanvasImageSource), meters: SIZES[name] };
  };
  const [asphalt, asphaltNormal, sidewalk, sidewalkNormal, wall, roof, slab, grass, metal] = await Promise.all([
    detail('asphalt'), load('asphalt_normal.jpg', false), detail('sidewalk'), load('sidewalk_normal.jpg', false),
    detail('wall'), detail('roof'), detail('slab'), detail('grass'), detail('metal'),
  ]);
  return { asphalt, asphaltNormal, sidewalk, sidewalkNormal, wall, roof, slab, grass, metal };
}

/**
 * Faz um material com `map` usar a textura como detalhe normalizado (cor / média),
 * multiplicando a cor por vértice em vez de substituí-la.
 */
export function useDetailMap(m: THREE.Material, avg: THREE.Vector3) {
  m.onBeforeCompile = (s) => {
    s.uniforms.uAvg = { value: avg };
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uAvg;')
      .replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
          diffuseColor.rgb *= texture2D(map, vMapUv).rgb / uAvg;
        #endif`,
      );
  };
}
