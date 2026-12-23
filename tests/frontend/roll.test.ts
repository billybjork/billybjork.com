import { describe, expect, it } from 'vitest';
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
