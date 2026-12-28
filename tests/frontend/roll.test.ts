import { readFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { between, matrixOver, quadOf, underPicture, type Quad } from '../../static/ts/roll/caption';
import { eachOverlap, type Surface } from '../../static/ts/roll/contact';
import { Feed, ripsFromLeft, tears } from '../../static/ts/roll/feed';
import { Journey } from '../../static/ts/roll/journey';
import { layoutSheets, leastFed, presentedAt, rollRadius } from '../../static/ts/roll/layout';
import { COLUMNS, Paper, STEP_SECONDS } from '../../static/ts/roll/paper';
import { drawsInSoftware } from '../../static/ts/roll/software';
import { Winding, woundSheets } from '../../static/ts/roll/winding';

const sheets = layoutSheets([16 / 9, 9 / 16, 4 / 3, 16 / 9]);
const last = sheets[sheets.length - 1]!;
const total = last.offset + last.height;

function run(paper: Paper, fed: number, seconds: number): void {
  for (let t = 0; t < seconds; t += STEP_SECONDS) paper.step(fed, rollRadius(fed, total));
}

function lowest(at: Float32Array): number {
  return Math.min(...at.filter((_, i) => i % 3 === 1));
}

describe('the roll', () => {
  it('lays sheets end to end and thins as they come off', () => {
    sheets.slice(1).forEach((sheet, i) => expect(sheet.offset).toBeCloseTo(sheets[i]!.offset + sheets[i]!.height));
    expect(rollRadius(0, total)).toBeGreaterThan(rollRadius(total / 2, total));
    expect(rollRadius(total / 2, total)).toBeGreaterThan(rollRadius(total, total));
  });

  it('hangs paper at its own length, however long it is left', () => {
    const paper = new Paper(sheets, () => {});
    const fed = presentedAt(sheets[1]!, total);
    run(paper, fed, 2);
    expect(lowest(paper.sheets[0]!.at)).toBeCloseTo(-fed, 1);
    expect([...paper.sheets[0]!.at].every(Number.isFinite)).toBe(true);
  });

  it('comes to rest within a few seconds, so that it need not be drawn, until it is disturbed', () => {
    const paper = new Paper(sheets, () => {});
    const feed = new Feed();
    feed.fed = sheets[0]!.height * 0.3;
    const pull = (sheet: number, seconds: number): void => {
      feed.easeTo(presentedAt(sheets[sheet]!, total), 26);
      for (let t = 0; t < seconds; t += STEP_SECONDS) {
        feed.step(STEP_SECONDS, leastFed(sheets, paper.first, total), total);
        paper.step(feed.fed, rollRadius(feed.fed, total));
      }
    };
    pull(0, 0.5);
    expect(paper.still).toBe(false);
    pull(0, 4.5);
    expect(paper.still).toBe(true);
    pull(1, 0.2);
    expect(paper.still).toBe(false);
    pull(1, 6);
    expect(paper.still).toBe(true);
    paper.tear(0, true);
    expect(paper.still).toBe(false);
  });

  it('tears a sheet and what hangs from it, and keeps the rest', () => {
    const torn: number[][] = [];
    const paper = new Paper(sheets, (indexes) => torn.push(indexes));
    const fed = presentedAt(sheets[1]!, total);
    run(paper, fed, 0.5);
    paper.tear(1, true);
    run(paper, fed, 2.5);
    expect(torn).toEqual([[0, 1]]);
    expect(paper.first).toBe(2);
    expect(paper.sheets.map(({ state }) => state)).toEqual(['gone', 'gone', 'attached', 'attached']);
  });

  it('keeps a sheet that is let go until it is taken off, however far it falls', () => {
    const paper = new Paper(sheets, () => {});
    const fed = presentedAt(sheets[0]!, total);
    run(paper, fed, 0.3);
    expect(paper.letGo(0)).toBe(false);
    paper.tear(0, true);
    run(paper, fed, 0.4);
    expect(paper.letGo(0)).toBe(true);
    run(paper, fed, 2);
    expect(paper.sheets[0]).toMatchObject({ state: 'leaving', live: true });
    paper.remove(0);
    expect(paper.sheets[0]).toMatchObject({ state: 'gone', live: false });
  });

  it('spins on to the next sheet after a tear without a jump, and without crumpling it', () => {
    const feed = new Feed();
    feed.fed = presentedAt(sheets[1]!, total);
    const paper = new Paper(sheets, () => feed.easeTo(presentedAt(sheets[2]!, total), 34, 0.72));
    run(paper, feed.fed, 0.5);
    paper.tear(1, true);
    const { at, rows, layout } = paper.sheets[2]!;
    const spacing = layout.height / (rows - 1);
    let furthest = 0, sharpest = 0;
    for (let t = 0; t < 1.2; t += STEP_SECONDS) {
      const before = feed.fed;
      feed.step(STEP_SECONDS, leastFed(sheets, paper.first, total), total);
      furthest = Math.max(furthest, feed.fed - before);
      paper.step(feed.fed, rollRadius(feed.fed, total));
      for (let i = COLUMNS * 3; i < at.length - COLUMNS * 3; i += 3) {
        const bend = Math.hypot(...[0, 1, 2].map((axis) => at[i + axis - COLUMNS * 3]! + at[i + axis + COLUMNS * 3]! - 2 * at[i + axis]!));
        sharpest = Math.max(sharpest, bend / spacing ** 2);
      }
    }
    expect(feed.fed).toBeCloseTo(presentedAt(sheets[2]!, total), 1);
    expect(furthest).toBeLessThan(0.05);
    // Wound on this small a roll it is about 4. Crumpled it is over 40.
    expect(sharpest).toBeLessThan(12);
  });

  it('rips from the edge the pull stretches', () => {
    expect(ripsFromLeft(0.5, 0, 0, 1)).toBe(true);
    expect(ripsFromLeft(-0.5, 0, 0, 1)).toBe(false);
    expect(ripsFromLeft(0, 0.8, -0.3, 1)).toBe(true);
    expect(ripsFromLeft(0, 0.8, 0.3, 1)).toBe(false);
  });

  it('tears the last sheet off the tube, and starts again whole', () => {
    const paper = new Paper(sheets, () => {});
    run(paper, total, 0.3);
    paper.tear(sheets.length - 1, false);
    run(paper, total, 0.3);
    expect(paper.first).toBe(sheets.length);
    expect(leastFed(sheets, paper.first, total)).toBe(total);
    paper.reset();
    expect(paper.first).toBe(0);
    expect(paper.sheets[0]!.at).toHaveLength(paper.sheets[0]!.rows * COLUMNS * 3);
  });

  // Hand paths that swing the sheet round beside the hanging one and back, barely in front of it.
  it.each([[5, 7, 4], [8, 6, 1], [6.5, 9, 1]])('carries a torn sheet across the hanging one without passing through it (%d, %d, %d)', (acrossPace, upPace, column) => {
    const paper = new Paper(sheets, () => {});
    let fed = presentedAt(sheets[0]!, total);
    run(paper, fed, 0.3);
    const radius = rollRadius(fed, total);
    const held = paper.sheets[0]!;
    paper.grab = { sheet: 0, row: Math.floor(held.rows / 2), column, x: 0, y: -0.5, z: radius + 0.06 };
    paper.tear(0, true);
    run(paper, fed, 0.3);
    const surface = (index: number): Surface => {
      const { at, rows, layout } = paper.sheets[index]!;
      return { at, columns: COLUMNS, pinned: rows, facing: rows, offset: layout.offset, spacing: layout.height / (rows - 1) };
    };
    let met = 0;
    let deepest = 0;
    for (let t = 0; t < 2.5; t += STEP_SECONDS) {
      fed = Math.min(presentedAt(sheets[1]!, total), fed + 4 * STEP_SECONDS);
      Object.assign(paper.grab, { x: Math.sin(t * acrossPace) * 0.9, y: -0.6 + Math.sin(t * upPace) * 0.5 });
      paper.step(fed, rollRadius(fed, total));
      if (t < 0.5) continue;
      eachOverlap(surface(0), surface(1), 1, (z, hit) => {
        met += 1;
        deepest = Math.max(deepest, hit.z - z);
      });
    }
    expect(met).toBeGreaterThan(1000);
    expect(deepest).toBeLessThan(0.02);
    expect([...held.at, ...paper.sheets[1]!.at].every(Number.isFinite)).toBe(true);
  });

  it('tears under a finger only when pulled across, and under a mouse when yanked too', () => {
    expect(tears(true, 0.1, 1.4, 1)).toBe(false);
    expect(tears(true, 0.6, 1.2, 0.5)).toBe(false);
    expect(tears(true, -0.6, 0.2, 0)).toBe(true);
    expect(tears(false, 0.1, 1.4, 0.3)).toBe(true);
    expect(tears(false, 0.6, 1.2, 0)).toBe(true);
    expect(tears(false, 0.1, 0.4, 0.1)).toBe(false);
  });

  it('falls behind a yank and keeps up with a slow pull', () => {
    const strainAfter = (speed: number): number => {
      const feed = new Feed();
      let most = 0;
      for (let t = 0; t < 0.25; t += STEP_SECONDS) {
        feed.hold(speed * t);
        feed.step(STEP_SECONDS, 0, 10, 1.5);
        most = Math.max(most, feed.strain);
      }
      return most;
    };
    expect(strainAfter(0.8)).toBeLessThan(0.15);
    expect(strainAfter(4)).toBeGreaterThan(0.4);
  });
});

describe('a sheet on its way to the stack', () => {
  const columns = 5, rows = 7;
  /** A sheet turned on its side and rolled up a little, where a hand let it go. */
  const inHand = (): Float32Array => Float32Array.from({ length: rows * columns * 3 }, (_, i) => {
    const point = Math.floor(i / 3), across = (point % columns) / (columns - 1) - 0.5, up = Math.floor(point / columns) / (rows - 1) - 0.5;
    return [1 - up, 0.5 + across, 0.6 + up * up * 0.5][i % 3]!;
  });
  const rest = { middle: new Vector3(-1.4, -0.9, -0.6), right: new Vector3(0.3, 0.02, 0), up: new Vector3(-0.015, 0.225, 0) };

  it('leaves from where it was and lies flat in its place', () => {
    const journey = new Journey(new Vector3(0, -2, 0), 0, 0);
    const at = inHand();
    journey.carry(at, columns, rest, 0);
    at.forEach((value, i) => expect(value).toBeCloseTo(inHand()[i]!, 4));
    const landed = inHand();
    journey.carry(landed, columns, rest, 5000);
    expect(journey.part).toBe(1);
    const topRight = new Vector3().fromArray(landed, landed.length - 3);
    expect(topRight.distanceTo(rest.middle.clone().addScaledVector(rest.right, 0.5).addScaledVector(rest.up, 0.5))).toBeLessThan(1e-3);
  });

  it('goes toward the stack all the way, with no turning back', () => {
    const journey = new Journey(new Vector3(0, 0, 0), 0, 0);
    let last = Infinity;
    for (let now = 0; now <= 800; now += 16) {
      const at = inHand();
      journey.carry(at, columns, rest, now);
      const middle = new Vector3();
      for (let i = 0; i < at.length; i += 3) middle.add(new Vector3().fromArray(at, i));
      const left = Math.hypot(middle.x / (rows * columns) - rest.middle.x, middle.y / (rows * columns) - rest.middle.y);
      expect(left).toBeLessThanOrEqual(last + 1e-6);
      last = left;
    }
    expect(last).toBeLessThan(1e-3);
  });
});

describe('winding the torn sheets back on', () => {
  const lying = { foot: new Vector3(-1.2, -1.6, -0.5), right: new Vector3(0.3, 0, 0), up: new Vector3(0, 0.25, 0) };
  const strip = layoutSheets(Array.from({ length: 30 }, () => 16 / 9));
  const length = strip[29]!.offset + strip[29]!.height;
  const wind = () => {
    const paper = new Paper(strip, () => {});
    const winding = new Winding(woundSheets(30).map((index) => paper.sheets[index]!), length, lying);
    return { paper, winding };
  };

  it('only ever takes paper in, and thickens, as the stack goes down to nothing', () => {
    const { winding } = wind();
    const seen = [[winding.fed, -winding.radius, winding.left]];
    while (!winding.done) {
      winding.advance(1 / 60, lying);
      seen.push([winding.fed, -winding.radius, winding.left]);
    }
    seen.slice(1).forEach((now, i) => now.forEach((value, k) => expect(value).toBeLessThanOrEqual(seen[i]![k]! + 1e-9)));
    expect(winding.left).toBe(0);
  });

  it('leaves the first sheets hanging for the cloth to take over without a jump', () => {
    const { paper, winding } = wind();
    while (!winding.done) winding.advance(1 / 60, lying);
    expect(winding.radius).toBeCloseTo(rollRadius(winding.fed, length));
    expect(lowest(paper.sheets[0]!.at)).toBeCloseTo(-winding.fed);
    const feed = new Feed();
    Object.assign(feed, { fed: winding.fed, speed: winding.speed });
    const rest = presentedAt(strip[0]!, length);
    feed.easeTo(rest, winding.stiffness);
    for (let t = 0; t < 2; t += STEP_SECONDS) {
      const before = paper.sheets[0]!.at.slice();
      feed.step(STEP_SECONDS, leastFed(strip, 0, length), length);
      paper.step(feed.fed, rollRadius(feed.fed, length));
      expect(feed.fed).toBeGreaterThan(rest - 0.02);
      expect(Math.max(...before.map((value, i) => Math.abs(value - paper.sheets[0]!.at[i]!)))).toBeLessThan(0.2);
    }
    expect(feed.fed).toBeCloseTo(rest, 2);
  });

  it('shows a short roll whole, and only the two ends of a long one', () => {
    expect(woundSheets(3)).toEqual([0, 1, 2]);
    expect(woundSheets(68)).toEqual([0, 1, 2, 3, 4, 5, 63, 64, 65, 66, 67]);
  });
});

describe('the flying caption', () => {
  const onPaper: Quad = [{ x: 40, y: 480 }, { x: 260, y: 492 }, { x: 258, y: 512 }, { x: 41, y: 499 }];

  function corners(width: number, height: number, transform: string): number[][] {
    const m = transform.slice('matrix3d('.length, -1).split(',').map(Number);
    return [[0, 0], [width, 0], [width, height], [0, height]].map(([x, y]) => {
      const w = m[3]! * x! + m[7]! * y! + m[15]!;
      return [(m[0]! * x! + m[4]! * y! + m[12]!) / w, (m[1]! * x! + m[5]! * y! + m[13]!) / w];
    });
  }

  it('lies exactly over its place on the paper', () => {
    corners(330, 29, matrixOver(330, 29, onPaper)).forEach(([x, y], i) => {
      expect(x).toBeCloseTo(onPaper[i]!.x, 1);
      expect(y).toBeCloseTo(onPaper[i]!.y, 1);
    });
  });

  it('ends exactly over its place on the page, unscaled', () => {
    const page = { x: 16, y: 300.5, width: 330, height: 29 } as DOMRect;
    const transform = matrixOver(330, 29, between(onPaper, quadOf(page), 1));
    expect(transform.slice(9, -1).split(',').map(Number)).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 16, 300.5, 0, 1]);
  });

  it('goes from its printed size to its page size without swelling with the paper', () => {
    const page = quadOf({ x: 16, y: 300, width: 330, height: 29 } as DOMRect);
    const edge = (y: number, width: number) => ({ from: { x: 20, y }, to: { x: 20 + width, y } });
    const widths = [0, 0.25, 0.5, 0.75, 1].map((part) => {
      // The picture overshoots its final width halfway.
      const now = edge(470 - 194 * part, 220 + 900 * Math.sin(part * Math.PI) + 110 * part);
      const quad = underPicture(onPaper, page, part, { onRoll: edge(470, 220), now, page: edge(276, 330) });
      return quad[1].x - quad[0].x;
    });
    expect(widths).toEqual([...widths].sort((a, b) => a - b));
    expect(widths[0]).toBeCloseTo(220);
    expect(widths[4]).toBeCloseTo(330);
  });
});

describe('a browser without graphics hardware', () => {
  const named = (renderer: string) => ({
    RENDERER: 1, getExtension: () => ({ UNMASKED_RENDERER_WEBGL: 2 }), getParameter: (name: number) => (name === 2 ? renderer : 'WebKit WebGL'),
  }) as unknown as WebGLRenderingContext;

  it.each([
    ['ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0) (0x0000C0DE)), SwiftShader driver)', true],
    ['ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0)', true],
    ['llvmpipe (LLVM 15.0.7, 256 bits)', true],
    ['ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Max, Unspecified Version)', false],
    ['Adreno (TM) 619', false],
    ['Apple GPU', false],
  ])('is told by its renderer: %s', (renderer, software) => {
    expect(drawsInSoftware(named(renderer))).toBe(software);
  });
});

describe('the roll page on an iPhone', () => {
  it('has no fixed layer over the whole window, which Safari would block out behind its toolbar', () => {
    const css = readFileSync('static/ts/roll/styles.css', 'utf-8');
    const rules = css.match(/[^{}]+\{[^{}]*\}/g)!;
    const fixed = rules.filter((rule) => /position:\s*fixed/.test(rule));
    expect(fixed.length).toBeGreaterThan(0);
    expect(fixed.filter((rule) => /inset:\s*0\s*;|height:\s*100/.test(rule))).toEqual([]);
  });
});
