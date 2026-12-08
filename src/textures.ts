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

/**
 * Cor média (linear) de cada textura, medida de antemão. Antes era lida em tempo de execução com
 * getImageData, mas alguns navegadores de celular devolvem valores alterados (proteção contra
 * fingerprint, decodificação diferente), e como o detalhe é dividido por essa média — que tem
 * canais muito pequenos (azul da grama ≈ 0,008) — a cena inteira estourava para amarelo.
 */
const AVG: Record<keyof typeof SIZES, [number, number, number]> = {
  asphalt: [0.2394, 0.2228, 0.2116], sidewalk: [0.2085, 0.1391, 0.0865], wall: [0.6819, 0.6515, 0.6307],
  roof: [0.3089, 0.0858, 0.0269], slab: [0.0931, 0.094, 0.0891], grass: [0.0813, 0.0484, 0.0083], metal: [0.4037, 0.4508, 0.4295],
};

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
    return { map, avg: new THREE.Vector3(...AVG[name]), meters: SIZES[name] };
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
          diffuseColor.rgb *= clamp(texture2D(map, vMapUv).rgb / uAvg, 0.0, 2.5);
        #endif`,
      );
  };
}
