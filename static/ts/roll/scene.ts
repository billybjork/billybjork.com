import {
  AmbientLight, BufferAttribute, BufferGeometry, CanvasTexture, CylinderGeometry, DirectionalLight, DoubleSide,
  Group, Mesh, MeshBasicMaterial, MeshLambertMaterial, PCFShadowMap, PerspectiveCamera, PlaneGeometry,
  Raycaster, RingGeometry, Scene, SRGBColorSpace, Vector2, Vector3, Vector4, WebGLRenderer,
} from 'three';
import { watchReducedMotion } from '../core/reduced-motion';
import { Feed } from './feed';
import { CORE_RADIUS, layoutSheets, leastFed, presentedAt, rollRadius, type SheetLayout } from './layout';
import { COLUMNS, Paper, STEP_SECONDS } from './paper';
import { PAPER, Print, type Project } from './print';

const FIELD_OF_VIEW = 26;
const TURN = -0.4;
/** From the canvas top to the roll, clear of the page header. */
const HEADER_PIXELS = 84;
const MAX_STEPS_PER_FRAME = 5;
/** Sheet widths the roll may lag the hand before the perforation gives. */
const TEAR_STRAIN = 0.26;
const TEAR_SIDEWAYS = 0.5;
/**
 * The roll is heavy: a hand faster than this leaves it behind, and the paper takes the strain.
 * A finger has no wheel to unroll with, so it may pull faster before it tears.
 */
const HELD_SPEED = { mouse: 1.2, touch: 3 };
/** A sheet in the hand comes this far toward the viewer, over whatever hangs. */
const HAND_LIFT = { attached: 0.06, torn: 0.24 };
const CLICK_PIXELS = 7;
const REST_MS = 320;
const FLY_MS = 760;
const PRINTS_KEPT = 12;

interface Drawn {
  mesh: Mesh<BufferGeometry, MeshLambertMaterial>;
  print: Print;
  usedAt: number;
}

interface Hand {
  id: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  lift: number;
  fedAtStart: number;
  worldStart: Vector3;
  sheet: number;
  heldSpeed: number;
  moved: boolean;
  torn: boolean;
}

interface Flight {
  mesh: Mesh<BufferGeometry, MeshLambertMaterial>;
  from: Float32Array;
  to: Float32Array;
  startedAt: number;
  opening: boolean;
  done: (flew: boolean) => void;
}

export interface SceneEvents {
  onOpen(index: number): void;
  onTorn(indexes: number[]): void;
  /** The last sheet has gone, or the roll is back. */
  onEmpty(empty: boolean): void;
  /** The pointer went down on a sheet, which it may be about to open. */
  onPressed(index: number): void;
}

const ease = (t: number): number => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
/** The margins are trimmed away while the sheet is on its way, so what lands is only the picture. */
const trimmed = (out: number): number => ease(clamp01((out - 0.3) / 0.5));
const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

export class RollScene {
  readonly paper: Paper;
  readonly feed = new Feed();
  private readonly layouts: SheetLayout[];
  private readonly total: number;
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(FIELD_OF_VIEW, 1, 0.1, 60);
  private readonly roll = new Group();
  private readonly spinner = new Group();
  private readonly body: Mesh;
  private readonly end: Mesh<RingGeometry, MeshLambertMaterial>;
  private readonly wall: Mesh<PlaneGeometry, MeshLambertMaterial>;
  private readonly veil: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly light = new DirectionalLight(0xffffff, Math.PI * 0.62);
  private readonly drawn = new Map<number, Drawn>();
  private readonly raycaster = new Raycaster();
  private readonly emboss = embossTexture();
  /** Worn by the one sheet in flight. Made ahead, so the first flight does not wait for its shader. */
  private flying: MeshLambertMaterial | null = null;
  private hand: Hand | null = null;
  private flight: Flight | null = null;
  private openSheet: number | null = null;
  private paused = false;
  private reducedMotion = false;
  /** Which way the wheel unrolls. The first turn decides: at the start there is nothing to wind back. */
  private wheelSign = 0;
  private restlessUntil = 0;
  private owed = 0;
  private lastFrame = 0;
  private pixelsPerSheet = 400;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly projects: Project[],
    private readonly events: SceneEvents
  ) {
    this.layouts = layoutSheets(projects.map(({ aspect }) => aspect));
    const last = this.layouts[this.layouts.length - 1];
    this.total = last ? last.offset + last.height : 0;
    this.paper = new Paper(this.layouts, (torn) => this.torn(torn));

    this.renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));

    const board = new MeshLambertMaterial({ color: '#c39a6b', side: DoubleSide });
    const core = new Mesh(new CylinderGeometry(CORE_RADIUS, CORE_RADIUS, 1.012, 64, 1, true), board);
    const wound = new MeshLambertMaterial({ color: PAPER });
    this.body = new Mesh(new CylinderGeometry(1, 1, 0.998, 96, 1, true), wound);
    this.end = new Mesh(
      new RingGeometry(CORE_RADIUS, 1, 96, 1),
      new MeshLambertMaterial({ map: layersTexture() })
    );
    this.end.rotation.y = Math.PI / 2;
    this.end.position.x = 0.499;
    [core, this.body].forEach((mesh) => {
      mesh.rotation.z = Math.PI / 2;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
    });
    this.end.receiveShadow = true;
    this.spinner.add(core, this.body, this.end);
    this.roll.add(this.spinner, holder());
    this.roll.rotation.y = TURN;

    this.wall = new Mesh(new PlaneGeometry(1, 1), new MeshLambertMaterial({ map: wallTexture() }));
    this.wall.receiveShadow = true;
    this.veil = new Mesh(
      new PlaneGeometry(1, 1),
      new MeshBasicMaterial({ color: '#0a0a0a', transparent: true, opacity: 0, depthTest: false, depthWrite: false })
    );
    this.veil.renderOrder = 5;
    this.veil.visible = false;

    this.light.castShadow = true;
    this.light.shadow.mapSize.set(2048, 2048);
    this.light.shadow.radius = 5;
    this.light.shadow.bias = -0.0006;
    this.light.shadow.normalBias = 0.012;
    this.scene.add(this.roll, this.wall, this.veil, this.light, this.light.target, new AmbientLight(0xffffff, Math.PI * 0.46));

    watchReducedMotion((reduced) => {
      this.reducedMotion = reduced;
    });
    this.resize();
    this.listen();
    this.unrollFirst();
    this.prepareFlight();
    requestAnimationFrame((now) => this.frame(now));
  }

  /** The sheet hanging in full under the roll, or the nearest to it. */
  get current(): number {
    let best = this.paper.first;
    let nearest = Infinity;
    for (let index = this.paper.first; index < this.layouts.length; index += 1) {
      const away = Math.abs(presentedAt(this.layouts[index]!, this.total) - this.feed.fed);
      if (away < nearest) {
        nearest = away;
        best = index;
      }
    }
    return best;
  }

  bring(index: number): void {
    const sheet = this.layouts[index];
    if (!sheet || index < this.paper.first) return;
    this.feed.easeTo(presentedAt(sheet, this.total));
    this.restlessUntil = performance.now() + REST_MS;
  }

  tearCurrent(): void {
    this.paper.tear(this.current, true);
  }

  reset(): void {
    this.paper.reset();
    this.events.onEmpty(false);
    this.unrollFirst();
  }

  /** The picture on a sheet as it is now, if it is on show. */
  still(index: number): HTMLCanvasElement | null {
    return this.drawn.get(index)?.print.snapshot() ?? null;
  }

  /**
   * Takes a sheet off the roll and lays it flat over `target`, in canvas pixels, or puts it back
   * with `carried` in its picture. False if the sheet had nowhere to fly from.
   */
  fly(index: number, target: DOMRect, opening: boolean, carried: HTMLCanvasElement | null = null): Promise<boolean> {
    this.paused = false;
    this.openSheet = index;
    const sheet = this.paper.sheets[index]!;
    if (this.reducedMotion || !sheet.live || sheet.state !== 'attached') {
      if (!opening) this.openSheet = null;
      this.veil.visible = opening;
      this.veil.material.opacity = 1;
      if (opening) this.unrollTo(index);
      return Promise.resolve(false);
    }
    this.endFlight();
    const { print } = this.draw(index);
    if (carried) print.carry(carried, performance.now() / 1000);
    const { picture, height } = sheet.layout;
    const material = this.flying!;
    material.map = print.texture;
    material.userData.bare.value = trimmed(opening ? 0 : 1);
    material.userData.picture.value.set(
      picture.x, 1 - (picture.y + picture.height) / height, picture.x + picture.width, 1 - picture.y / height
    );
    const mesh = new Mesh(sheetGeometry(sheet.rows), material);
    mesh.renderOrder = 6;
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    const from = this.worldPositions(index);
    const to = this.flatOver(sheet.rows, sheet.layout, target);
    this.veil.visible = true;
    return new Promise((done) => {
      this.flight = { mesh, from, to, startedAt: performance.now(), opening, done };
    });
  }

  /** The project covers everything, so there is nothing to draw. */
  pause(): void {
    this.paused = true;
  }

  private prepareFlight(): void {
    if (this.layouts.length === 0) return;
    const { print } = this.draw(0);
    this.flying = paperMaterial(print.texture, this.emboss);
    Object.assign(this.flying, { transparent: true, depthTest: false });
    this.renderer.compile(new Mesh(sheetGeometry(2), this.flying), this.camera, this.scene);
  }

  /** Out of sight behind the page, so that closing it finds the sheet hanging. */
  private unrollTo(index: number): void {
    if (index < this.paper.first) return;
    this.feed.fed = presentedAt(this.layouts[index]!, this.total);
    this.feed.speed = 0;
    this.feed.easeTo(this.feed.fed);
    for (let i = 0; i < 40; i += 1) this.step();
  }

  private unrollFirst(): void {
    const first = this.layouts[0];
    if (!first) return;
    this.feed.fed = this.reducedMotion ? presentedAt(first, this.total) : first.height * 0.3;
    this.feed.speed = 0;
    this.feed.easeTo(presentedAt(first, this.total), 22);
    this.restlessUntil = performance.now() + 900;
  }

  private torn(indexes: number[]): void {
    this.events.onTorn(indexes);
    const next = this.layouts[this.paper.first];
    if (next) {
      // The jerk spins the roll on to the next sheet.
      this.feed.easeTo(Math.max(this.feed.fed, presentedAt(next, this.total)), 30);
      this.restlessUntil = performance.now() + 700;
    } else {
      this.feed.coast();
      this.events.onEmpty(true);
    }
  }

  private listen(): void {
    const { canvas } = this;
    window.addEventListener('resize', () => this.resize());
    canvas.addEventListener('pointerdown', (event) => this.onDown(event));
    canvas.addEventListener('pointermove', (event) => this.onMove(event));
    canvas.addEventListener('pointerup', (event) => this.onUp(event, true));
    canvas.addEventListener('pointercancel', (event) => this.onUp(event, false));
    canvas.addEventListener('wheel', (event) => this.onWheel(event), { passive: false });
  }

  private onWheel(event: WheelEvent): void {
    if (event.ctrlKey) return;
    event.preventDefault();
    if (this.openSheet !== null || this.hand) return;
    const pixels = event.deltaMode === 0 ? event.deltaY : event.deltaY * 30;
    if (pixels === 0) return;
    this.wheelSign ||= Math.sign(pixels);
    const least = leastFed(this.layouts, this.paper.first, this.total);
    const from = this.feed.target ?? this.feed.fed;
    const target = from + (pixels * this.wheelSign) / this.pixelsPerSheet;
    this.feed.easeTo(Math.min(this.total, Math.max(least, target)), 130);
    this.restlessUntil = performance.now() + REST_MS;
  }

  private onDown(event: PointerEvent): void {
    if (this.hand || this.openSheet !== null || event.button !== 0) return;
    const point = this.pick(event.clientX, event.clientY);
    if (!point) return;
    this.canvas.setPointerCapture(event.pointerId);
    this.events.onPressed(point.sheet);
    this.hand = {
      id: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      lift: 0,
      fedAtStart: this.feed.fed,
      worldStart: this.onPaperPlane(event.clientX, event.clientY),
      sheet: point.sheet,
      heldSpeed: event.pointerType === 'mouse' ? HELD_SPEED.mouse : HELD_SPEED.touch,
      moved: false,
      torn: false,
    };
    this.feed.hold(this.feed.fed);
    this.paper.grab = { ...point, ...this.particle(point.sheet, point.row, point.column) };
    this.canvas.classList.add('is-held');
  }

  private onMove(event: PointerEvent): void {
    const { hand } = this;
    if (!hand) {
      if (event.pointerType === 'mouse' && this.openSheet === null) {
        this.canvas.classList.toggle('is-over', this.pick(event.clientX, event.clientY) !== null);
      }
      return;
    }
    if (event.pointerId !== hand.id) return;
    if (!hand.moved && Math.hypot(event.clientX - hand.startX, event.clientY - hand.startY) < CLICK_PIXELS) return;
    hand.moved = true;
    const at = this.onPaperPlane(event.clientX, event.clientY);
    hand.x = event.clientX;
    hand.y = event.clientY;
    if (hand.torn) return;
    this.feed.hold(hand.fedAtStart + hand.worldStart.y - at.y);
    this.tearIfStrained(hand, at.x - hand.worldStart.x);
  }

  /** Keeps the paper under the pointer as the hand lifts it. */
  private carry(hand: Hand): void {
    const { grab } = this.paper;
    if (!grab || !hand.moved) return;
    const lift = hand.torn && !this.paper.ripping ? HAND_LIFT.torn : HAND_LIFT.attached;
    hand.lift += (lift - hand.lift) * 0.12;
    Object.assign(grab, this.onPaperPlane(hand.x, hand.y, hand.lift));
  }

  private tearIfStrained(hand: Hand, sideways: number): void {
    if (hand.torn || !hand.moved || !this.isOffRoll(hand.sheet)) return;
    if (this.feed.strain < TEAR_STRAIN && Math.abs(sideways) < TEAR_SIDEWAYS) return;
    hand.torn = true;
    this.paper.tear(hand.sheet, sideways < 0);
    this.feed.easeTo(this.feed.fed, 80);
  }

  private isOffRoll(index: number): boolean {
    const { offset, height } = this.layouts[index]!;
    return offset + height <= this.feed.fed + 0.02;
  }

  private onUp(event: PointerEvent, clicks: boolean): void {
    const { hand } = this;
    if (!hand || event.pointerId !== hand.id) return;
    this.hand = null;
    this.paper.grab = null;
    this.canvas.classList.remove('is-held');
    this.restlessUntil = performance.now() + REST_MS;
    if (!hand.torn) this.feed.coast();
    if (!hand.moved && clicks) this.events.onOpen(hand.sheet);
  }

  private step(): void {
    const { feed, paper, hand } = this;
    const now = performance.now();
    if (feed.target === null && Math.abs(feed.speed) > 0.25) this.restlessUntil = now + 120;
    // On its way somewhere, it is not at rest yet.
    if (Math.abs(feed.strain) > 0.02) this.restlessUntil = Math.max(this.restlessUntil, now + REST_MS);
    if (!hand && this.openSheet === null && now > this.restlessUntil && paper.first < this.layouts.length) {
      // Left alone, the roll settles with one sheet in full view.
      feed.easeTo(presentedAt(this.layouts[this.current]!, this.total), 26);
      this.restlessUntil = Infinity;
    }
    const strained = hand && !hand.torn && this.isOffRoll(hand.sheet);
    feed.step(STEP_SECONDS, leastFed(this.layouts, paper.first, this.total), this.total, strained ? hand.heldSpeed : undefined);
    if (hand) {
      this.carry(hand);
      this.tearIfStrained(hand, this.onPaperPlane(hand.x, hand.y).x - hand.worldStart.x);
    }
    paper.step(feed.fed, this.radius);
  }

  private get radius(): number {
    return rollRadius(this.feed.fed, this.total);
  }

  private frame(now: number): void {
    requestAnimationFrame((next) => this.frame(next));
    const elapsed = Math.min(0.1, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    if (this.paused) return;

    this.owed = Math.min(this.owed + elapsed, STEP_SECONDS * MAX_STEPS_PER_FRAME);
    while (this.owed >= STEP_SECONDS) {
      this.step();
      this.owed -= STEP_SECONDS;
    }
    this.placeRoll();
    this.placeSheets(now);
    this.advanceFlight(now);
    this.renderer.render(this.scene, this.camera);
  }

  private placeRoll(): void {
    const { radius } = this;
    const empty = this.paper.first >= this.layouts.length;
    const inside = Math.max(CORE_RADIUS + 0.002, radius - 0.022);
    this.body.visible = !empty;
    this.end.visible = !empty;
    this.body.scale.set(inside, 1, inside);
    const ring = this.end.geometry.getAttribute('position') as BufferAttribute;
    const uv = this.end.geometry.getAttribute('uv') as BufferAttribute;
    const outer = Math.max(CORE_RADIUS + 0.003, radius - 0.002);
    const segments = ring.count / 2;
    for (let i = 0; i < segments; i += 1) {
      const angle = (i / (segments - 1)) * Math.PI * 2;
      ring.setXY(segments + i, Math.cos(angle) * outer, Math.sin(angle) * outer);
      uv.setXY(i, 0.5 + Math.cos(angle) * CORE_RADIUS, 0.5 + Math.sin(angle) * CORE_RADIUS);
      uv.setXY(segments + i, 0.5 + Math.cos(angle) * outer, 0.5 + Math.sin(angle) * outer);
    }
    ring.needsUpdate = true;
    uv.needsUpdate = true;
    this.spinner.rotation.x += (this.feed.speed / radius) * STEP_SECONDS;
  }

  private placeSheets(now: number): void {
    const resting = !this.hand && Math.abs(this.feed.speed) < 0.4 && !this.reducedMotion;
    const { current } = this;
    this.paper.sheets.forEach((sheet) => {
      const existing = this.drawn.get(sheet.index);
      if (!sheet.live) {
        if (existing) existing.mesh.visible = false;
        return;
      }
      const { mesh, print } = this.draw(sheet.index);
      mesh.visible = sheet.index !== this.openSheet;
      const position = mesh.geometry.getAttribute('position') as BufferAttribute;
      (position.array as Float32Array).set(sheet.at);
      position.needsUpdate = true;
      mesh.geometry.computeVertexNormals();
      print.settle(now / 1000);
      if (resting && sheet.index === current) print.play(now / 1000);
    });
    this.dropOldPrints();
  }

  private draw(index: number): Drawn {
    let drawn = this.drawn.get(index);
    if (!drawn) {
      const { rows, layout } = this.paper.sheets[index]!;
      const number = `${String(index + 1).padStart(2, '0')} / ${this.projects.length}`;
      const print = new Print(this.projects[index]!, layout, number, this.renderer.capabilities.getMaxAnisotropy());
      const mesh = new Mesh(sheetGeometry(rows), paperMaterial(print.texture, this.emboss));
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      this.roll.add(mesh);
      drawn = { mesh, print, usedAt: 0 };
      this.drawn.set(index, drawn);
    }
    drawn.usedAt = performance.now();
    return drawn;
  }

  private dropOldPrints(): void {
    if (this.drawn.size <= PRINTS_KEPT) return;
    const idle = [...this.drawn].filter(([index]) => !this.paper.sheets[index]!.live && index !== this.openSheet);
    idle.sort(([, a], [, b]) => a.usedAt - b.usedAt);
    idle.slice(0, this.drawn.size - PRINTS_KEPT).forEach(([index, { mesh, print }]) => {
      this.roll.remove(mesh);
      mesh.geometry.dispose();
      mesh.material.dispose();
      print.dispose();
      this.drawn.delete(index);
    });
  }

  private advanceFlight(now: number): void {
    const { flight } = this;
    if (!flight) return;
    const t = clamp01((now - flight.startedAt) / FLY_MS);
    const out = flight.opening ? t : 1 - t;
    // The roll's own sheet is still swinging, so a sheet on its way back has to follow it.
    if (!flight.opening && this.openSheet !== null) flight.from.set(this.worldPositions(this.openSheet));
    const position = flight.mesh.geometry.getAttribute('position') as BufferAttribute;
    const at = position.array as Float32Array;
    const rows = at.length / 3 / COLUMNS;
    for (let row = 0; row < rows; row += 1) {
      // The free edge leads and the torn edge trails, so it peels rather than slides.
      const lag = (row / (rows - 1)) * 0.12;
      const part = ease(clamp01((out - lag) / 0.88));
      const lift = Math.sin(part * Math.PI) * 0.35;
      for (let column = 0; column < COLUMNS; column += 1) {
        const i = (row * COLUMNS + column) * 3;
        for (let axis = 0; axis < 3; axis += 1) {
          at[i + axis] = flight.from[i + axis]! + (flight.to[i + axis]! - flight.from[i + axis]!) * part;
        }
        at[i + 2] = at[i + 2]! + lift;
      }
    }
    position.needsUpdate = true;
    flight.mesh.geometry.computeVertexNormals();
    flight.mesh.material.userData.bare.value = trimmed(out);

    // The room is back to full light by the time the sheet is.
    this.veil.material.opacity = clamp01(ease(out) * 1.25);
    if (t < 1) return;
    if (!flight.opening) this.endFlight();
    else this.flight = null;
    // An opened sheet stays until the page has faded in over it.
    if (flight.opening) this.landed = flight.mesh;
    flight.done(true);
  }

  private landed: Flight['mesh'] | null = null;

  private endFlight(): void {
    [this.flight?.mesh, this.landed].forEach((mesh) => {
      if (!mesh) return;
      this.scene.remove(mesh);
      mesh.geometry.dispose();
    });
    const wasClosing = this.flight && !this.flight.opening;
    this.flight = null;
    this.landed = null;
    if (wasClosing) {
      this.openSheet = null;
      this.veil.visible = false;
      this.restlessUntil = performance.now() + REST_MS;
    }
  }

  private worldPositions(index: number): Float32Array {
    const world = this.paper.sheets[index]!.at.slice();
    const point = new Vector3();
    for (let i = 0; i < world.length; i += 3) {
      point.fromArray(world, i);
      this.roll.localToWorld(point).toArray(world, i);
    }
    return world;
  }

  /** A flat sheet facing the camera, with its picture exactly over a rectangle on screen. */
  private flatOver(rows: number, layout: SheetLayout, target: DOMRect): Float32Array {
    const positions = new Float32Array(rows * COLUMNS * 3);
    const { picture, height } = layout;
    const scale = target.width / picture.width;
    const point = new Vector3();
    const ahead = this.camera.getWorldDirection(new Vector3());
    const distance = this.camera.position.length() * 0.8;
    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < COLUMNS; column += 1) {
        const x = target.left + (column / (COLUMNS - 1) - picture.x) * scale;
        const y = target.top + (height * (1 - row / (rows - 1)) - picture.y) * scale;
        this.toDevice(x, y, point).unproject(this.camera).sub(this.camera.position);
        point.multiplyScalar(distance / point.dot(ahead)).add(this.camera.position);
        point.toArray(positions, (row * COLUMNS + column) * 3);
      }
    }
    return positions;
  }

  private toDevice(x: number, y: number, into: Vector3): Vector3 {
    return into.set((x / window.innerWidth) * 2 - 1, 1 - (y / window.innerHeight) * 2, 0.5);
  }

  /** The pointer on the plane hanging paper lies in, or `lift` in front of it, in the roll's own space. */
  private onPaperPlane(x: number, y: number, lift = 0): Vector3 {
    const device = this.toDevice(x, y, new Vector3());
    this.raycaster.setFromCamera(new Vector2(device.x, device.y), this.camera);
    const origin = this.roll.worldToLocal(this.raycaster.ray.origin.clone());
    const direction = this.raycaster.ray.direction.clone().applyQuaternion(this.roll.quaternion.clone().invert());
    return origin.addScaledVector(direction, (this.radius + lift - origin.z) / direction.z);
  }

  private pick(x: number, y: number): { sheet: number; row: number; column: number } | null {
    const point = new Vector3();
    let best: { sheet: number; row: number; column: number } | null = null;
    let nearest = this.pixelsPerSheet * 0.085;
    this.paper.sheets.forEach((sheet) => {
      if (!sheet.live || sheet.state !== 'attached') return;
      for (let i = 0; i < sheet.at.length; i += 3) {
        // The back of the roll projects onto its front.
        if (sheet.at[i + 1]! > 0 && sheet.at[i + 2]! < 0) continue;
        this.roll.localToWorld(point.fromArray(sheet.at, i)).project(this.camera);
        const away = Math.hypot(((point.x + 1) / 2) * window.innerWidth - x, ((1 - point.y) / 2) * window.innerHeight - y);
        if (away < nearest) {
          nearest = away;
          const particle = i / 3;
          best = { sheet: sheet.index, row: Math.floor(particle / COLUMNS), column: particle % COLUMNS };
        }
      }
    });
    return best;
  }

  private particle(sheet: number, row: number, column: number): { x: number; y: number; z: number } {
    const { at } = this.paper.sheets[sheet]!;
    const i = (row * COLUMNS + column) * 3;
    return { x: at[i]!, y: at[i + 1]!, z: at[i + 2]! };
  }

  private resize(): void {
    const width = window.innerWidth;
    const height = window.innerHeight;
    this.renderer.setSize(width, height, false);
    this.pixelsPerSheet = Math.min(width * 0.74, height * 0.5, 620);
    const tall = height / this.pixelsPerSheet;
    const distance = tall / 2 / Math.tan((FIELD_OF_VIEW * Math.PI) / 360);
    this.camera.aspect = width / height;
    // Level with a point above the middle, the camera sees over the top of the roll.
    this.camera.position.set(0, tall * 0.1, distance);
    this.camera.lookAt(0, 0, 0);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();

    const centre = tall / 2 - HEADER_PIXELS / this.pixelsPerSheet - 0.36;
    this.roll.position.set(0, centre, 0);
    this.paper.floor = -(tall / 2 + centre) - 0.7;

    this.wall.position.z = -0.62;
    const span = Math.max(tall, width / this.pixelsPerSheet) * 1.7;
    this.wall.scale.set(span, span, 1);
    this.wall.position.y = centre - 0.5;
    this.veil.position.copy(this.camera.position).multiplyScalar(0.75);
    this.veil.quaternion.copy(this.camera.quaternion);
    this.veil.scale.set(span * 2, span * 2, 1);

    this.light.position.set(-1.5, centre + 1.9, 4.2);
    this.light.target.position.set(0, centre - 0.5, 0);
    const shadow = this.light.shadow.camera;
    Object.assign(shadow, { left: -tall, right: tall, top: tall, bottom: -tall, near: 0.5, far: 14 });
    shadow.updateProjectionMatrix();
    this.scene.updateMatrixWorld(true);
  }
}

function sheetGeometry(rows: number): BufferGeometry {
  const geometry = new BufferGeometry();
  const uv = new Float32Array(rows * COLUMNS * 2);
  const faces: number[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < COLUMNS; column += 1) {
      const i = row * COLUMNS + column;
      uv[i * 2] = column / (COLUMNS - 1);
      uv[i * 2 + 1] = row / (rows - 1);
      if (row < rows - 1 && column < COLUMNS - 1) faces.push(i, i + 1, i + COLUMNS, i + 1, i + COLUMNS + 1, i + COLUMNS);
    }
  }
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(rows * COLUMNS * 3), 3));
  geometry.setAttribute('uv', new BufferAttribute(uv, 2));
  geometry.setIndex(faces);
  return geometry;
}

/** Printed on one side. `bare` trims the paper down to the picture, for a sheet turning into a page. */
function paperMaterial(map: CanvasTexture, emboss: CanvasTexture): MeshLambertMaterial {
  const material = new MeshLambertMaterial({ map, bumpMap: emboss, bumpScale: 0.6, side: DoubleSide, alphaTest: 0.5 });
  material.userData = { bare: { value: 0 }, picture: { value: new Vector4(0, 0, 1, 1) } };
  material.onBeforeCompile = function onBeforeCompile(this: MeshLambertMaterial, shader) {
    shader.uniforms.uBare = this.userData.bare;
    shader.uniforms.uPicture = this.userData.picture;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uBare;\nuniform vec4 uPicture;')
      .replace('#include <alphatest_fragment>', `#include <alphatest_fragment>
        if (!gl_FrontFacing) diffuseColor.rgb = vec3(0.86, 0.84, 0.79);
        if (uBare > 0.0) {
          vec2 inside = min(vMapUv - uPicture.xy * uBare, mix(vec2(1.0), uPicture.zw, uBare) - vMapUv) / fwidth(vMapUv);
          diffuseColor.a *= clamp(min(inside.x, inside.y) + 0.5, 0.0, 1.0);
        }`)
      // Off the wall and in front of the page, a sheet loses the room's light.
      .replace('#include <opaque_fragment>', 'outgoingLight = mix(outgoingLight, diffuseColor.rgb, uBare);\n#include <opaque_fragment>');
  };
  return material;
}

function canvasTexture(width: number, height: number, draw: (c: CanvasRenderingContext2D) => void): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  draw(canvas.getContext('2d')!);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

/** The quilting pressed into the paper. */
function embossTexture(): CanvasTexture {
  const texture = canvasTexture(1024, 1024, (c) => {
    c.fillStyle = '#808080';
    c.fillRect(0, 0, 1024, 1024);
    c.fillStyle = '#6f6f6f';
    const pitch = 1024 / 48;
    for (let row = 0; row < 48; row += 1) {
      for (let column = 0; column < 48; column += 1) {
        c.beginPath();
        c.arc((column + (row % 2 ? 0.75 : 0.25)) * pitch, (row + 0.5) * pitch, 3.2, 0, Math.PI * 2);
        c.fill();
      }
    }
  });
  texture.colorSpace = '';
  return texture;
}

/** The roll's end: hundreds of edges of paper. */
function layersTexture(): CanvasTexture {
  return canvasTexture(1024, 1024, (c) => {
    c.fillStyle = '#e9e5db';
    c.fillRect(0, 0, 1024, 1024);
    for (let radius = 130; radius < 400; radius += 3.4) {
      c.strokeStyle = `rgba(90, 82, 66, ${0.1 + 0.2 * Math.abs(Math.sin(radius * 12.9898))})`;
      c.lineWidth = 1.1;
      c.beginPath();
      c.arc(512 + Math.sin(radius) * 1.2, 512 + Math.cos(radius * 1.7) * 1.2, radius, 0, Math.PI * 2);
      c.stroke();
    }
  });
}

/** A pool of light that is the page's own background by its edges. */
function wallTexture(): CanvasTexture {
  return canvasTexture(1024, 1024, (c) => {
    const pool = c.createRadialGradient(512, 512, 0, 512, 512, 512);
    pool.addColorStop(0, '#57534d');
    pool.addColorStop(0.35, '#35322f');
    pool.addColorStop(0.75, '#131211');
    pool.addColorStop(1, '#0a0a0a');
    c.fillStyle = pool;
    c.fillRect(0, 0, 1024, 1024);
  });
}

function holder(): Group {
  const group = new Group();
  const metal = new MeshLambertMaterial({ color: '#8b8883' });
  const rod = new Mesh(new CylinderGeometry(0.035, 0.035, 1.16, 24), metal);
  rod.rotation.z = Math.PI / 2;
  rod.position.x = -0.02;
  const arm = new Mesh(new CylinderGeometry(0.035, 0.035, 0.75, 24), metal);
  arm.rotation.x = Math.PI / 2;
  arm.position.set(-0.6, 0, -0.375);
  const knob = new Mesh(new CylinderGeometry(0.06, 0.06, 0.03, 32), metal);
  knob.rotation.z = Math.PI / 2;
  knob.position.x = 0.56;
  [rod, arm, knob].forEach((mesh) => {
    mesh.castShadow = true;
    group.add(mesh);
  });
  return group;
}
