import {
  DoubleSide, MeshStandardMaterial, ShaderChunk, Vector2, Vector4, type CanvasTexture, type DataTexture, type IUniform,
} from 'three';
import type { SheetLayout } from './layout';
import { CREASE_TILE, creaseRelief, paperRelief, plasterRelief, RELIEF_TILE, wallTexture } from './textures';

export interface PaperUniforms {
  /** Trims the paper down to the picture and takes the room's light off it, for a sheet turning into a page. */
  bare: IUniform<number>;
  /** The picture's left, bottom, right and top on the print. */
  picture: IUniform<Vector4>;
  /** Where the sheet starts and ends on the strip. */
  span: IUniform<Vector2>;
  /** Whether its bottom and its top edge have been torn. */
  torn: IUniform<Vector2>;
}

export type PaperMaterial = MeshStandardMaterial & { userData: PaperUniforms };

const PAPER_PARAMETERS = /* glsl */`
uniform float uBare;
uniform vec4 uPicture;
uniform vec2 uSpan;
uniform vec2 uTorn;
uniform sampler2D uCrease;
varying vec2 vStrip;
`;

/** Ink creeps along the fibres it lands on and misses the ones standing proud, and a tear follows them. */
const PAPER_INK = /* glsl */`
float inRoom = 1.0 - uBare;
float fibre = texture2D(normalMap, vNormalMapUv).a;
float crossFibre = texture2D(normalMap, vNormalMapUv * 1.37 + 0.31).a;
vec2 inkUv = vMapUv + (vec2(fibre, crossFibre) - 0.5) * 0.0032 * inRoom;
${ShaderChunk.map_fragment.replaceAll('vMapUv', 'inkUv')}
float ink = 1.0 - smoothstep(0.35, 0.85, dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722)));
float missed = 0.035 + 0.2 * smoothstep(0.6, 0.85, fibre);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.83, 0.76), ink * missed * inRoom);
diffuseColor.rgb *= 1.0 - (0.5 - fibre) * 0.16 * inRoom;

vec2 fromEdge = vec2(vStrip.y - uSpan.x, uSpan.y - vStrip.y);
float ragged = texture2D(uCrease, vec2(vStrip.x * 1.9, uSpan.x * 0.37)).a * 0.7 + fibre * 0.5;
vec2 frayed = (fromEdge - (ragged - 0.25) * 0.013) / 0.0022;
vec2 kept = mix(vec2(1.0), clamp(frayed, 0.0, 1.0), uTorn);
diffuseColor.a *= min(kept.x, kept.y);
`;

const PAPER_BACK = /* glsl */`
// The print shows faintly through the back.
if (!gl_FrontFacing) diffuseColor.rgb = mix(vec3(0.84, 0.81, 0.74), diffuseColor.rgb, 0.14);
`;

const PAPER_TRIM = /* glsl */`
if (uBare > 0.0) {
  vec2 inside = min(vMapUv - uPicture.xy * uBare, mix(vec2(1.0), uPicture.zw, uBare) - vMapUv) / fwidth(vMapUv);
  diffuseColor.a *= clamp(min(inside.x, inside.y) + 0.5, 0.0, 1.0);
}
`;

/** Creases lie under the fibres, and the paper dips toward a perforation. */
const PAPER_RELIEF = ShaderChunk.normal_fragment_maps.replace('mapN.xy *= normalScale;', /* glsl */`
mapN.xy *= normalScale;
mapN.xy += (texture2D(uCrease, vStrip / ${CREASE_TILE.toFixed(3)}).xy * 2.0 - 1.0) * 0.7;
vec2 dip = exp(-max(fromEdge, 0.0) / 0.006) * 0.3;
mapN.y += dip.y - dip.x;
`);

const PAPER_LIGHT = /* glsl */`
#include <lights_fragment_end>
// Thin enough that the room behind it glows through.
reflectedLight.indirectDiffuse += getIBLIrradiance(-normal) * diffuseColor.rgb * RECIPROCAL_PI * 0.22;
reflectedLight.directDiffuse += directionalLights[0].color * saturate(-dot(normal, directionalLights[0].direction)) * diffuseColor.rgb * RECIPROCAL_PI * 0.3;
`;

/** Everything the scene's surfaces are made of that is costly to make twice. */
export class Surfaces {
  private readonly relief = paperRelief();
  private readonly crease = creaseRelief();
  private readonly face: DataTexture;

  constructor(private readonly anisotropy: number) {
    this.relief.anisotropy = anisotropy;
    this.face = this.relief.clone();
    this.face.channel = 1;
    this.face.repeat.set(1 / RELIEF_TILE, 1 / RELIEF_TILE);
  }

  /** Printed on one side. */
  paper(map: CanvasTexture, layout: SheetLayout, inFlight = false): PaperMaterial {
    const uniforms: PaperUniforms = {
      bare: { value: 0 },
      picture: { value: new Vector4(0, 0, 1, 1) },
      span: { value: new Vector2(layout.offset, layout.offset + layout.height) },
      torn: { value: new Vector2() },
    };
    const material = new MeshStandardMaterial({
      map, normalMap: this.face, roughness: 0.94, side: DoubleSide, alphaTest: 0.5,
      // A sheet in flight lies over the page, and the edges of the rest are smoothed by the screen's own samples.
      ...(inFlight ? { transparent: true, depthTest: false } : { alphaToCoverage: true }),
    });
    material.normalScale.set(0.75, 0.75);
    material.userData = uniforms;
    const { crease } = this;
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, {
        uBare: uniforms.bare, uPicture: uniforms.picture, uSpan: uniforms.span, uTorn: uniforms.torn, uCrease: { value: crease },
      });
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vStrip;')
        .replace('#include <uv_vertex>', '#include <uv_vertex>\nvStrip = uv1;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${PAPER_PARAMETERS}`)
        .replace('#include <map_fragment>', PAPER_INK)
        .replace('#include <alphatest_fragment>', `#include <alphatest_fragment>\n${PAPER_BACK}\n${PAPER_TRIM}`)
        .replace('#include <normal_fragment_maps>', PAPER_RELIEF)
        .replace('#include <lights_fragment_end>', PAPER_LIGHT)
        // Off the wall and in front of the page, a sheet loses the room's light.
        .replace('#include <opaque_fragment>', 'outgoingLight = mix(outgoingLight, diffuseColor.rgb, uBare);\n#include <opaque_fragment>');
    };
    return material as PaperMaterial;
  }

  /** The blank layers under the sheets, around a tube this far round and one sheet long. */
  wound(color: string): MeshStandardMaterial {
    const normalMap = this.relief.clone();
    normalMap.repeat.set(9, 1 / RELIEF_TILE);
    return new MeshStandardMaterial({ color, normalMap, roughness: 0.94 });
  }

  /** A wall far enough behind the paper that every shadow on it is soft. */
  wall(): MeshStandardMaterial {
    const normalMap = plasterRelief();
    normalMap.anisotropy = this.anisotropy;
    const material = new MeshStandardMaterial({ map: wallTexture(), normalMap, roughness: 1, envMapIntensity: 0.6, dithering: true });
    material.normalScale.set(0.55, 0.55);
    material.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <shadowmap_pars_fragment>', /* glsl */`
#include <shadowmap_pars_fragment>
#ifdef USE_SHADOWMAP
float softShadow(sampler2DShadow shadowMap, vec2 size, float intensity, float bias, float radius, vec4 coord) {
  vec3 at = coord.xyz / coord.w;
  at.z += bias;
  float turn = interleavedGradientNoise(gl_FragCoord.xy) * PI2;
  float lit = 0.0;
  for (int i = 0; i < SOFT_TAPS; i ++) {
    lit += texture(shadowMap, vec3(at.xy + vogelDiskSample(i, SOFT_TAPS, turn) * SOFT_REACH, at.z));
  }
  return mix(1.0, lit / float(SOFT_TAPS), intensity);
}
#define getShadow softShadow
#endif`);
    };
    material.defines = { ...material.defines, SOFT_TAPS: 20, SOFT_REACH: '0.017' };
    return material;
  }
}
