import { describe, expect, it } from 'vitest';

import { AtlasLoader } from '../../static/ts/point-cloud/atlas';
import type { FromWorker, ToWorker } from '../../static/ts/point-cloud/atlas-worker';
import { pointUvs } from '../../static/ts/point-cloud/cloud';
import { ease, naturalCoherence, viewportPosition, wrapFrame } from '../../static/ts/point-cloud/math';
import { packAtlas, packedLayout } from '../../static/ts/point-cloud/pack';
import { anchorShift } from '../../static/ts/point-cloud/renderer';
import { isNextLookKey, urlInView } from '../../static/ts/core/homepage-view';
import { atlasUrl, fitsTexture, gradientStep, pointStride, readRgbdSprite, type RgbdSprite } from '../../static/ts/point-cloud/sprites';
import { sceneUrl } from '../../static/ts/point-cloud/url';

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
  atlas_version: 7,
  ...resolution(320),
};

describe('using the card atlas', () => {
  it('rejects sheets too large for the GPU, in either orientation', () => {
    expect(fitsTexture(SPRITE, 4096)).toBe(true);
    expect(fitsTexture(SPRITE, 2048)).toBe(false);
    expect(fitsTexture({ ...SPRITE, sheet_width: 2160, sheet_height: 1920 }, 2048)).toBe(false);
    expect(fitsTexture({ ...SPRITE, ...resolution(640) }, 4096)).toBe(false);
  });

  it('samples every texel on desktop and every second one on phones', () => {
    expect(pointStride(SPRITE, 0.4)).toBe(1);
    expect(pointStride(SPRITE, 0.25)).toBe(2);
  });

  it('spaces points the same from either atlas', () => {
    expect(pointStride(resolution(640), 0.5)).toBe(2);
    expect(pointStride(resolution(320), 0.5)).toBe(1);
  });

  it('treats a portrait frame as a landscape one on its side', () => {
    const turned = (width: number) => {
      const { frame_width, frame_height, ...rest } = resolution(width);
      return { ...rest, frame_width: frame_height, frame_height: frame_width };
    };
    expect(pointStride(turned(320), 0.4)).toBe(1);
    expect(pointStride(turned(320), 0.25)).toBe(2);
    expect(pointStride(turned(640), 0.5)).toBe(2);
    expect(gradientStep(320, 240)).toEqual([1 / 640, 1 / 480]);
    expect(gradientStep(240, 320)).toEqual([1 / 480, 1 / 640]);
  });

  it('puts points on texel centres', () => {
    expect(Array.from(pointUvs(2, 1))).toEqual([0.25, 0.5, 0.75, 0.5]);
  });

  it('versions atlas URLs and refuses metadata it cannot use', () => {
    expect(atlasUrl(SPRITE, 'rgb.webp')).toBe('/sprites/surf/rgb.webp?v=7');
    expect(readRgbdSprite(undefined)).toBeNull();
    expect(readRgbdSprite('{"frames": 3}')).toBeNull();
    expect(readRgbdSprite(JSON.stringify(SPRITE))).toEqual(SPRITE);
  });

});

describe('loading an atlas', () => {
  class FakeWorker extends EventTarget {
    readonly sent: ToWorker[] = [];
    postMessage(message: ToWorker): void { this.sent.push(message); }
    answer(data: FromWorker): void { this.dispatchEvent(new MessageEvent('message', { data })); }
  }
  const setUp = () => {
    const worker = new FakeWorker();
    const request = new AbortController();
    const loading = new AtlasLoader(worker as unknown as Worker)
      .load(SPRITE, 2, request.signal);
    return { worker, request, loading };
  };

  it('resolves with a texel per point', async () => {
    const { worker, loading } = setUp();
    worker.answer({ id: 0, texels: new Uint8Array(4) });
    expect((await loading).layout).toEqual({ frameWidth: 160, frameHeight: 120, sheetWidth: 960, sheetHeight: 1080 });
  });

  it('falls back for current and future cards when the worker script fails', async () => {
    const worker = new FakeWorker();
    const loader = new AtlasLoader(worker as unknown as Worker);
    const load = () => loader.load(SPRITE, 1, new AbortController().signal);
    const first = load();
    worker.dispatchEvent(new ErrorEvent('error', { message: 'script failed' }));
    await expect(first).rejects.toThrow('script failed');
    await expect(load()).rejects.toThrow('script failed');
    expect(worker.sent).toHaveLength(1);
  });

  it('rejects when one is missing', async () => {
    const { worker, loading } = setUp();
    worker.answer({ id: 0, error: 'HTTP 404' });
    await expect(loading).rejects.toThrow('404');
  });

  it('tells the worker to stop when the card has gone', async () => {
    const { worker, request, loading } = setUp();
    request.abort();
    await expect(loading).rejects.toThrow();
    expect(worker.sent.at(-1)).toEqual({ cancel: 0 });
  });
});

describe('packing an atlas', () => {
  const rgba = (values: number[]) => new Uint8ClampedArray(values.flatMap((value) => [value, value, value, 255]));

  it('puts depth in alpha, and changes nothing at a point per texel', () => {
    const sheet = { frameWidth: 2, frameHeight: 1, sheetWidth: 2, sheetHeight: 1 };
    expect(Array.from(packAtlas(rgba([10, 20]), rgba([30, 40]), sheet, 1))).toEqual([10, 10, 10, 30, 20, 20, 20, 40]);
  });

  it('averages the nearest surface under a point, and never across frames', () => {
    const sheet = { frameWidth: 3, frameHeight: 1, sheetWidth: 6, sheetHeight: 1 };
    expect(packedLayout(sheet, 2)).toEqual({ frameWidth: 2, frameHeight: 1, sheetWidth: 4, sheetHeight: 1 });
    const packed = packAtlas(rgba([10, 20, 30, 40, 50, 60]), rgba([100, 104, 7, 200, 10, 9]), sheet, 2);
    const texel = (index: number) => [packed[index * 4], packed[index * 4 + 3]];
    expect([0, 1, 2, 3].map(texel)).toEqual([[15, 102], [30, 7], [40, 200], [60, 9]]);
  });
});

describe('the canvas in the page', () => {
  it('stays put until the page has gone far enough, then moves by whole pixels to surround the viewport', () => {
    expect(anchorShift(-320)).toBe(0);
    expect(anchorShift(-390)).toBe(0);
    expect(anchorShift(-500.4)).toBe(180);
    expect(anchorShift(-100)).toBe(-220);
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
  it('keeps the drafts view, and the heading only of the project the URL names', () => {
    window.history.replaceState(null, '', '/surf?show_drafts=true&utm=x#waves');
    expect(sceneUrl('surf')).toBe('http://localhost/surf?show_drafts=true#waves');
    expect(sceneUrl('lead-me-home')).toBe('http://localhost/lead-me-home?show_drafts=true');
    expect(sceneUrl(null)).toBe('http://localhost/?show_drafts=true');
  });

  it('stays in the clouds until asked for the roll, which keeps its address clean', () => {
    window.history.replaceState(null, '', '/?view=clouds');
    expect(sceneUrl('surf')).toBe('http://localhost/surf?view=clouds');
    expect(urlInView('roll')).toBe('http://localhost/');
    window.history.replaceState(null, '', '/surf');
    expect(sceneUrl(null)).toBe('http://localhost/');
    expect(urlInView('clouds')).toBe('http://localhost/surf?view=clouds');
  });
});

describe('the key for the next look', () => {
  it('is a bare 1, and not one being typed', () => {
    const answers: boolean[] = [];
    const listen = (event: KeyboardEvent) => answers.push(isNextLookKey(event));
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
