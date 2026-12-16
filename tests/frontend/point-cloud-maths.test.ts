import { describe, expect, it, vi } from 'vitest';

import { loadAtlas } from '../../static/ts/point-cloud/atlas';
import { pointUvs } from '../../static/ts/point-cloud/cloud';
import { ease, naturalCoherence, viewportPosition, wrapFrame } from '../../static/ts/point-cloud/math';
import { isColorModeKey } from '../../static/ts/point-cloud/scene';
import { atlasUrl, chooseResolution, gradientStep, pointStride, readRgbdSprite, type RgbdSprite } from '../../static/ts/point-cloud/sprites';
import { projectSlugFromSceneUrl, sceneUrl } from '../../static/ts/point-cloud/url';

function resolution(width: number) {
  return {
    frame_width: width,
    frame_height: width * 0.75,
    sheet_width: width * 6,
    sheet_height: width * 6.75,
    rgb_file: `rgb_${width}.webp`,
    depth_file: `depth_${width}.webp`,
  };
}

const SPRITE: RgbdSprite = {
  base_url: '/sprites/surf',
  frames: 53,
  columns: 6,
  rows: 9,
  aspect_ratio: 4 / 3,
  atlas_version: 7,
  resolutions: { large: resolution(640), small: resolution(320) },
};
const DESKTOP = { density: 0.5, viewportWidth: 1440, maxTextureSize: 16384 };

describe('choosing an atlas', () => {
  it('takes the smallest with a texel for every point', () => {
    expect(chooseResolution(SPRITE, DESKTOP)?.frame_width).toBe(320);
    expect(chooseResolution(SPRITE, { ...DESKTOP, density: 0.55 })?.frame_width).toBe(640);
  });

  it('takes the smallest on a small screen at any density', () => {
    expect(chooseResolution(SPRITE, { ...DESKTOP, density: 1, viewportWidth: 390 })?.frame_width).toBe(320);
  });

  it('never takes one the GPU cannot hold', () => {
    expect(chooseResolution(SPRITE, { ...DESKTOP, density: 1, maxTextureSize: 4096 })?.frame_width).toBe(320);
    expect(chooseResolution(SPRITE, { ...DESKTOP, maxTextureSize: 1024 })).toBeNull();
  });

  it('spaces points the same from either atlas', () => {
    expect(pointStride(resolution(640), 0.5)).toBe(2);
    expect(pointStride(resolution(320), 0.5)).toBe(1);
    expect(pointUvs(640, 480, 2).length).toBe(pointUvs(320, 240, 1).length);
  });

  it('treats a portrait frame as a landscape one on its side', () => {
    const turned = (width: number) => {
      const { frame_width, frame_height, ...rest } = resolution(width);
      return { ...rest, frame_width: frame_height, frame_height: frame_width };
    };
    const portrait = { ...SPRITE, resolutions: { large: turned(640), small: turned(320) } };
    expect(chooseResolution(portrait, DESKTOP)?.frame_height).toBe(320);
    expect(chooseResolution(portrait, { ...DESKTOP, density: 0.55 })?.frame_height).toBe(640);
    expect(pointStride(turned(640), 0.5)).toBe(2);
    expect(gradientStep(resolution(320))).toEqual([1 / 640, 1 / 480]);
    expect(gradientStep(turned(320))).toEqual([1 / 480, 1 / 640]);
  });

  it('puts points on texel centres', () => {
    expect(Array.from(pointUvs(4, 2, 2))).toEqual([0.125, 0.25, 0.625, 0.25]);
  });

  it('versions atlas URLs and refuses metadata it cannot use', () => {
    expect(atlasUrl(SPRITE, 'rgb.webp')).toBe('/sprites/surf/rgb.webp?v=7');
    expect(readRgbdSprite(undefined)).toBeNull();
    expect(readRgbdSprite('{"frames": 3}')).toBeNull();
    expect(readRgbdSprite(JSON.stringify(SPRITE))).toEqual(SPRITE);
  });

  it('rejects when an atlas is missing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404 })));
    await expect(loadAtlas(SPRITE, SPRITE.resolutions.small!, new AbortController().signal)).rejects.toThrow('404');
  });
});

describe('motion', () => {
  it('eases the same distance over the same time at any refresh rate', () => {
    let at120 = 0;
    for (let frame = 0; frame < 12; frame += 1) at120 = ease(at120, 1, 0.1, 1 / 120);
    let at60 = 0;
    for (let frame = 0; frame < 6; frame += 1) at60 = ease(at60, 1, 0.1, 1 / 60);
    expect(at60).toBeCloseTo(at120, 10);
    expect(ease(0, 1, 0.1, 1 / 120)).toBeCloseTo(0.1, 10);
  });

  it('is coherent at the centre of the viewport and not at its edges', () => {
    const position = (top: number) => viewportPosition({ top, height: 200 }, 1000);
    expect(naturalCoherence(position(400), 0.6)).toBe(1);
    expect(naturalCoherence(position(-100), 0.6)).toBe(0);
    expect(naturalCoherence(position(900), 0.6)).toBe(0);
    expect(naturalCoherence(position(5000), 0.6)).toBe(0);
  });

  it('wraps sprite frames in both directions', () => {
    expect([0, 2.9, 3, -0.5, -4].map((progress) => wrapFrame(progress, 3))).toEqual([0, 2, 0, 2, 2]);
  });
});

describe('scene URLs', () => {
  it('names a project by path, under whatever base the page has', () => {
    expect(projectSlugFromSceneUrl('/test/surf?controls=1', '/test')).toBe('surf');
    expect(projectSlugFromSceneUrl('/surf', '')).toBe('surf');
    expect(projectSlugFromSceneUrl('/', '')).toBeNull();
    expect(projectSlugFromSceneUrl('/test/lead-me-home', '/test')).toBe('lead-me-home');
    expect(projectSlugFromSceneUrl('/test', '/test')).toBeNull();
    expect(projectSlugFromSceneUrl('/testing/surf', '/test')).toBeNull();
  });

  it('keeps the panel switch and the drafts view', () => {
    window.history.replaceState(null, '', '/test?controls=1&show_drafts=true&utm=x');
    expect(sceneUrl('surf', '/test')).toBe('http://localhost/test/surf?show_drafts=true&controls=1');
  });
});

describe('the colour mode key', () => {
  it('is a bare 1, and not one being typed', () => {
    const answers: boolean[] = [];
    const listen = (event: KeyboardEvent) => answers.push(isColorModeKey(event));
    document.addEventListener('keydown', listen);
    document.body.innerHTML = '<input>';
    const press = (target: Element, init: KeyboardEventInit) => (
      target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }))
    );
    press(document.body, { key: '1' });
    press(document.body, { key: '2' });
    press(document.body, { key: '1', metaKey: true });
    press(document.querySelector('input')!, { key: '1' });
    document.removeEventListener('keydown', listen);
    expect(answers).toEqual([true, false, false, false]);
  });
});
