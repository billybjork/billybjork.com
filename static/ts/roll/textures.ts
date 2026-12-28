import {
  CanvasTexture, DataTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, RGBAFormat, SRGBColorSpace,
} from 'three';
import { breathe } from '../core/breathe';
import { CORE_RADIUS } from './layout';

/** Sheet widths one repeat of each surface covers. */
export const RELIEF_TILE = 0.25;
export const CREASE_TILE = 1.9;
export const PLASTER_TILE = 0.8;
/** The roll's end fills its texture out to this radius. */
export const END_REACH = 0.38;

const unpainted: (() => void)[] = [];

/**
 * Fills in every texture made so far. They are made blank, so that shaders can compile for them while this runs,
 * and must not be drawn with until it is done. It lets the page answer a hand between one step and the next.
 */
export async function paintTextures(): Promise<void> {
  for (const paint of unpainted.splice(0)) {
    paint();
    await breathe();
  }
}

type Height = (x: number, y: number) => number;

function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smooth noise from 0 to 1 over a unit square whose edges meet, `cells` features across. */
function noise(cells: number, seed: number): Height {
  const random = randomFrom(seed);
  const lattice = Float32Array.from({ length: cells * cells }, random);
  const soft = (t: number): number => t * t * (3 - 2 * t);
  return (x, y) => {
    const column = Math.floor(x * cells), row = Math.floor(y * cells);
    const across = soft(x * cells - column), down = soft(y * cells - row);
    const right = (column + 1) % cells, below = ((row + 1) % cells) * cells;
    const here = (row % cells) * cells;
    const top = lattice[here + column % cells]! * (1 - across) + lattice[here + right]! * across;
    const bottom = lattice[below + column % cells]! * (1 - across) + lattice[below + right]! * across;
    return top * (1 - down) + bottom * down;
  };
}

/** Adds hairs lying every which way to a square of heights whose edges meet. */
function strewFibres(heights: Float32Array, size: number, count: number, longest: number, seed: number): void {
  const random = randomFrom(seed);
  for (let i = 0; i < count; i += 1) {
    let x = random() * size, y = random() * size, heading = random() * Math.PI * 2;
    const bend = (random() - 0.5) * 0.12;
    const strength = (random() - 0.35) * 0.5;
    for (let step = random() * longest; step > 0; step -= 1) {
      const at = (Math.floor(y + size) % size) * size + (Math.floor(x + size) % size);
      heights[at] = heights[at]! + strength;
      x = (x + Math.cos(heading) + size) % size;
      y = (y + Math.sin(heading) + size) % size;
      heading += bend;
    }
  }
}

/** Writes a normal map of `heights`, which are in texels, with `tone` from 0 to 1 in its alpha. */
function writeRelief(data: Uint8Array, heights: Float32Array, tone: Float32Array, size: number): void {
  for (let y = 0; y < size; y += 1) {
    const up = ((y + 1) % size) * size, down = ((y + size - 1) % size) * size;
    for (let x = 0; x < size; x += 1) {
      const at = y * size + x;
      const dx = (heights[y * size + (x + size - 1) % size]! - heights[y * size + (x + 1) % size]!) / 2;
      const dy = (heights[down + x]! - heights[up + x]!) / 2;
      const length = Math.hypot(dx, dy, 1);
      data[at * 4] = (dx / length) * 127.5 + 127.5;
      data[at * 4 + 1] = (dy / length) * 127.5 + 127.5;
      data[at * 4 + 2] = 127.5 / length + 127.5;
      data[at * 4 + 3] = Math.min(1, Math.max(0, tone[at]!)) * 255;
    }
  }
}

function reliefTexture(size: number, shape: (heights: Float32Array, tone: Float32Array) => void): DataTexture {
  const data = new Uint8Array(size * size * 4);
  const heights = new Float32Array(size * size), tone = new Float32Array(size * size);
  unpainted.push(() => shape(heights, tone), () => writeRelief(data, heights, tone, size));
  const texture = new DataTexture(data, size, size, RGBAFormat);
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

/** The face of the paper: fibres, and the dimples pressed into it. Alpha is how thick the fibre lies. */
export function paperRelief(): DataTexture {
  const size = 512;
  return reliefTexture(size, (heights, tone) => {
    const dimples = 12;
    const fibres = new Float32Array(size * size);
    strewFibres(fibres, size, 5200, 70, 11);
    const clumps = noise(40, 3), cloud = noise(9, 5);
    const pitch = size / dimples;
    for (let y = 0; y < size; y += 1) {
      const row = Math.floor(y / pitch);
      const down = y / pitch - row - 0.5;
      for (let x = 0; x < size; x += 1) {
        const at = y * size + x;
        const along = x / pitch + (row % 2 ? 0.5 : 0);
        const across = along - Math.floor(along) - 0.5;
        const u = x / size, v = y / size;
        const matted = clumps(u, v) * 0.6 + cloud(u, v) * 0.4;
        heights[at] = fibres[at]! * 0.8 + matted * 2.2 - Math.exp(-(across * across + down * down) * 34) * 3.4;
        tone[at] = matted * 0.75 + 0.12 + fibres[at]! * 0.16;
      }
    }
  });
}

/** Paper that has been wound, pulled and handled: slow swells and soft rumples. */
export function creaseRelief(): DataTexture {
  const size = 256;
  return reliefTexture(size, (heights, tone) => {
    const swell = noise(5, 21), wander = noise(7, 22), rumple = noise(17, 23), fine = noise(64, 24);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const at = y * size + x;
        const u = x / size, v = y / size;
        heights[at] = swell(u, v) * 9 + wander(u, v) * 5 + rumple(u, v) * 1.6;
        tone[at] = fine(u, v) * 0.65 + rumple(u, v) * 0.35;
      }
    }
  });
}

/** Painted plaster: the orange peel a roller leaves, over a trowelled wall. */
export function plasterRelief(): DataTexture {
  const size = 512;
  return reliefTexture(size, (heights, tone) => {
    const trowel = noise(6, 31), peel = noise(90, 32), grit = noise(150, 33);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const at = y * size + x;
        const u = x / size, v = y / size;
        heights[at] = trowel(u, v) * 6 + peel(u, v) * 0.5 + grit(u, v) * 0.42;
        tone[at] = trowel(u, v);
      }
    }
  });
}

function canvasTexture(width: number, height: number, draw: (c: CanvasRenderingContext2D) => void): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  unpainted.push(() => draw(canvas.getContext('2d')!));
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 16;
  return texture;
}

/** The roll's end: hundreds of cut edges, wound tighter in some places than in others. */
export function layersTexture(): CanvasTexture {
  const size = 2048;
  const middle = size / 2;
  const scale = middle / END_REACH;
  return canvasTexture(size, size, (c) => {
    const random = randomFrom(41);
    c.fillStyle = '#f6f3ec';
    c.fillRect(0, 0, size, size);
    let tension = 0.5;
    for (let radius = CORE_RADIUS * scale; radius < middle; radius += 2.3 + random() * 1.6) {
      tension = Math.min(1, Math.max(0, tension + (random() - 0.5) * 0.35));
      // An edge standing a little proud, then the gap to the next.
      const lean = random() * Math.PI * 2;
      c.lineWidth = 1.5;
      c.strokeStyle = `rgba(255, 253, 246, ${0.15 + random() * 0.4})`;
      c.beginPath();
      c.arc(middle, middle, radius, 0, Math.PI * 2);
      c.stroke();
      c.lineWidth = 0.9 + random() * 0.8;
      c.strokeStyle = `rgba(70, 64, 55, ${0.1 + tension * 0.3})`;
      c.beginPath();
      c.arc(middle, middle, radius + 1.6, lean, lean + Math.PI * (1.1 + random() * 0.9));
      c.stroke();
    }
    // Here and there two layers have parted.
    for (let gap = 0; gap < 16; gap += 1) {
      const radius = (CORE_RADIUS + 0.01 + random() * 0.2) * scale;
      const from = random() * Math.PI * 2;
      c.lineCap = 'round';
      c.lineWidth = 1.6 + random() * 1.8;
      c.strokeStyle = `rgba(48, 40, 30, ${0.25 + random() * 0.3})`;
      c.beginPath();
      c.arc(middle, middle, radius, from, from + 0.4 + random() * 1.7);
      c.stroke();
    }
    // The blade that cut it left the face unevenly bright.
    const cut = c.createLinearGradient(0, size * 0.2, size, size * 0.8);
    [0, 0.21, 0.38, 0.55, 0.72, 1].forEach((stop, i) => cut.addColorStop(stop, i % 2 ? 'rgba(90, 80, 62, 0.13)' : 'rgba(255, 252, 244, 0.1)'));
    c.fillStyle = cut;
    c.fillRect(0, 0, size, size);
    const core = c.createRadialGradient(middle, middle, CORE_RADIUS * scale, middle, middle, (CORE_RADIUS + 0.03) * scale);
    core.addColorStop(0, 'rgba(60, 48, 34, 0.5)');
    core.addColorStop(1, 'rgba(60, 48, 34, 0)');
    c.fillStyle = core;
    c.fillRect(0, 0, size, size);
  });
}

/** Grey-brown board, wound on the slant. Its left and right edges meet around the tube. */
export function boardTexture(): CanvasTexture {
  const width = 1024, height = 1024;
  return canvasTexture(width, height, (c) => {
    const random = randomFrom(51);
    c.fillStyle = '#b08d64';
    c.fillRect(0, 0, width, height);
    for (let i = 0; i < 9000; i += 1) {
      const x = random() * width, y = random() * height;
      const length = 5 + random() * 22;
      const lean = (random() - 0.5) * 1.1;
      c.strokeStyle = random() < 0.5
        ? `rgba(84, 58, 32, ${random() * 0.22})`
        : `rgba(232, 208, 170, ${random() * 0.24})`;
      c.lineWidth = 0.7 + random() * 0.9;
      c.beginPath();
      c.moveTo(x, y);
      c.lineTo(x + Math.cos(lean) * length, y + Math.sin(lean) * length);
      c.stroke();
    }
    [-1, 0, 1, 2].forEach((turn) => {
      const y = turn * (height / 2);
      ([['rgba(52, 34, 18, 0.6)', 5, 0], ['rgba(240, 214, 174, 0.35)', 4, 5]] as const).forEach(([colour, thick, below]) => {
        c.strokeStyle = colour;
        c.lineWidth = thick;
        c.beginPath();
        c.moveTo(0, y + below);
        c.lineTo(width, y + height / 2 + below);
        c.stroke();
      });
    });
  });
}

/** A pool of light that is the page's own background by its edges. */
export function wallTexture(): CanvasTexture {
  return canvasTexture(1024, 1024, (c) => {
    const pool = c.createRadialGradient(512, 512, 0, 512, 512, 512);
    pool.addColorStop(0, '#67635e');
    pool.addColorStop(0.3, '#3a3835');
    pool.addColorStop(0.7, '#100f0f');
    pool.addColorStop(1, '#0a0a0a');
    c.fillStyle = pool;
    c.fillRect(0, 0, 1024, 1024);
  });
}

/** What the roll keeps the room's light from reaching on the wall behind it. */
export function occlusionTexture(): CanvasTexture {
  return canvasTexture(256, 256, (c) => {
    const dark = c.createRadialGradient(128, 128, 0, 128, 128, 128);
    dark.addColorStop(0, 'rgba(0, 0, 0, 0.7)');
    dark.addColorStop(0.45, 'rgba(0, 0, 0, 0.5)');
    dark.addColorStop(0.75, 'rgba(0, 0, 0, 0.15)');
    dark.addColorStop(1, 'rgba(0, 0, 0, 0)');
    c.fillStyle = dark;
    c.fillRect(0, 0, 256, 256);
  });
}
