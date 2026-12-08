import * as THREE from 'three';

/**
 * Tone mapping "Neutral" (Khronos PBR Neutral) reescrito sem desvios e protegido contra NaN/divisão por zero,
 * instalado como THREE.CustomToneMapping. Motivação: a cena ficava amarela em algumas GPUs de celular
 * (Samsung Xclipse, Galaxy S25 FE). ?tm=none|aces|neutral no jogo troca, para diagnóstico.
 */
export function installCustomToneMapping() {
  const CUSTOM_TM_STUB = 'vec3 CustomToneMapping( vec3 color ) { return color; }';
  if (!THREE.ShaderChunk.tonemapping_pars_fragment.includes(CUSTOM_TM_STUB)) console.warn('tone mapping: trecho do three mudou, usando o padrão');
  THREE.ShaderChunk.tonemapping_pars_fragment = THREE.ShaderChunk.tonemapping_pars_fragment.replace(
    CUSTOM_TM_STUB,
    `vec3 CustomToneMapping( vec3 color ) {
      const float S = 0.76;
      const float D = 0.15;
      vec3 c = max( color * toneMappingExposure, vec3( 0.0 ) );
      float x = min( c.r, min( c.g, c.b ) );
      float offset = mix( x - 6.25 * x * x, 0.04, step( 0.08, x ) );
      c -= offset;
      float peak = max( max( c.r, max( c.g, c.b ) ), 1e-4 );
      float d = 1.0 - S;
      float newPeak = 1.0 - d * d / max( peak + d - S, 1e-4 );
      float g = 1.0 - 1.0 / ( D * max( peak - newPeak, 0.0 ) + 1.0 );
      vec3 compressed = mix( c * ( newPeak / peak ), vec3( newPeak ), g );
      return clamp( mix( c, compressed, step( S, peak ) ), 0.0, 1.0 );
    }`,
  );
}
