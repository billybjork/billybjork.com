import { describe, expect, it } from 'vitest';
import { between, matrixOver, quadOf, underPicture, type Quad } from '../../static/ts/roll/caption';
import { eachOverlap, type Surface } from '../../static/ts/roll/contact';
import { Feed, tears } from '../../static/ts/roll/feed';
import { layoutSheets, leastFed, presentedAt, rollRadius } from '../../static/ts/roll/layout';
import { COLUMNS, Paper, STEP_SECONDS } from '../../static/ts/roll/paper';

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

  it('carries a torn sheet across the hanging one without passing through it', () => {
    const paper = new Paper(sheets, () => {});
    let fed = presentedAt(sheets[0]!, total);
    run(paper, fed, 0.5);
    const radius = rollRadius(fed, total);
    const held = paper.sheets[0]!;
    paper.grab = { sheet: 0, row: Math.floor(held.rows / 2), column: 4, x: 0, y: -0.5, z: radius + 0.06 };
    paper.tear(0, true);
    run(paper, fed, 0.2);
    fed = presentedAt(sheets[1]!, total);
    const surface = (index: number): Surface => {
      const { at, rows, layout } = paper.sheets[index]!;
      return { id: index, at, columns: COLUMNS, pinned: rows, facing: rows, offset: layout.offset, spacing: layout.height / (rows - 1) };
    };
    let met = 0;
    let deepest = 0;
    for (let t = 0; t < 4; t += STEP_SECONDS) {
      // Up, down and side to side over the hanging sheet, with the hand barely in front of it.
      Object.assign(paper.grab, { x: Math.sin(t * 5) * 0.9, y: -0.6 + Math.sin(t * 7) * 0.5 });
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
