import { describe, expect, it } from 'vitest';
// @ts-expect-error A build script, without types.
import { slimShader } from '../../three-slim.mjs';

describe('the shaders the build slims', () => {
  it('drops comments, indentation and what a feature left out would compile', () => {
    expect(slimShader(`
      /* About
         it. */
      uniform float a; // why
      #ifdef USE_FOG
        fog();
        #if defined( USE_MAP )
          map();
        #else
          none();
        #endif
      #else
        clear();
      #endif
      #if defined( USE_CLEARCOAT )
        coat();
      #endif
    `)).toBe('uniform float a;\nclear();');
  });

  it('keeps every other condition as it is', () => {
    const kept = '#ifdef USE_MAP\nmap();\n#elif defined( USE_FOG ) || defined( USE_UV )\nuv();\n#endif\n#ifndef USE_FOG\nclear();\n#endif';
    expect(slimShader(kept)).toBe(kept);
  });
});
