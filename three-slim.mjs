import { readFile } from 'fs/promises';
import { fileURLToPath } from 'url';

/** What the roll's materials never turn on. Turning one on fails the shader with `LEFT_OUT`. */
const OFF = [
  'USE_ANISOTROPY', 'USE_BATCHING', 'USE_BUMPMAP', 'USE_CLEARCOAT', 'USE_DISPERSION', 'USE_DISPLACEMENTMAP', 'USE_FOG',
  'USE_INSTANCING', 'USE_INSTANCING_COLOR', 'USE_INSTANCING_MORPH', 'USE_IRIDESCENCE', 'USE_LIGHT_PROBES', 'USE_LIGHT_PROBES_GRID',
  'USE_LOGARITHMIC_DEPTH_BUFFER', 'USE_MORPHTARGETS', 'USE_SHEEN', 'USE_SKINNING', 'USE_TRANSMISSION',
];
/** Whole shaders for materials, backgrounds and lights the roll does not have. */
const UNUSED = /\/(meshlambert|meshphong|meshtoon|meshmatcap|meshnormal|linedashed|points|sprite|shadow|background|backgroundCube|equirect|distance|vsm)\.glsl\.js$/;

const LEFT_OUT = '#error three-slim.mjs leaves this out';

const NO_XR = `
export class WebXRManager {
  enabled = false;
  isPresenting = false;
  getEnvironmentBlendMode() {}
  addEventListener() {}
  removeEventListener() {}
  setAnimationLoop() {}
  dispose() {}
}`;

/** Drops the blocks that only an `OFF` define would compile, and the comments and indentation. */
export function slimShader(glsl) {
  const open = [];
  const kept = [];
  const lines = glsl.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((line) => line.replace(/\/\/.*$/, '').trim());
  for (const line of lines) {
    if (!line) continue;
    const dropping = open.some(({ drops }) => drops);
    if (/^#\s*if/.test(line)) {
      const name = /^#\s*(?:ifdef\s+(\w+)|if\s+defined\(\s*(\w+)\s*\))$/.exec(line);
      const cut = Boolean(name) && OFF.includes(name[1] ?? name[2]);
      open.push({ cut, drops: cut });
      if (cut || dropping) continue;
    } else if (/^#\s*(else|elif)/.test(line)) {
      const block = open.at(-1);
      if (block.cut) {
        if (!/^#\s*else$/.test(line)) throw new Error(`Cannot cut a block with "${line}"`);
        block.drops = false;
        continue;
      }
      if (dropping) continue;
    } else if (/^#\s*endif/.test(line)) {
      if (open.pop().cut || dropping) continue;
    } else if (dropping) continue;
    kept.push(line);
  }
  return kept.join('\n');
}

/** three.js without what the paper roll never uses, which is over a third of what it downloads. */
export const threeSlim = {
  name: 'three-slim',
  setup(build) {
    const entry = fileURLToPath(new URL('./node_modules/three/src/Three.js', import.meta.url));
    build.onResolve({ filter: /^three$/ }, () => ({ path: entry, sideEffects: false }));
    build.onLoad({ filter: /three\/src\/renderers\/webxr\/WebXRManager\.js$/ }, () => ({ contents: NO_XR }));
    build.onLoad({ filter: /three\/src\/.*\.glsl\.js$/ }, async ({ path }) => {
      const source = await readFile(path, 'utf8');
      return {
        contents: source.replace(/\/\* glsl \*\/\s*`([^`]*)`/g, (_, glsl) => {
          if (UNUSED.test(path)) return `\`${LEFT_OUT}\``;
          const guard = path.endsWith('/common.glsl.js')
            ? `#if ${OFF.map((name) => `defined(${name})`).join('||')}\n${LEFT_OUT}\n#endif\n`
            : '';
          return `\`${guard}${slimShader(glsl)}\n\``;
        }),
      };
    });
  },
};
