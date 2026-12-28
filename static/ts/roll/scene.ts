import {
  BufferAttribute, CylinderGeometry, DirectionalLight, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, PCFShadowMap,
  PerspectiveCamera, PlaneGeometry, Raycaster, RingGeometry, Scene, Vector2, Vector3, WebGLRenderer, type BufferGeometry,
} from 'three';
import { breathe } from '../core/breathe';
import { watchReducedMotion } from '../core/reduced-motion';
import { DRAWN_COLUMNS, drape, drawnRows, sheetGeometry, smooth } from './drape';
import { Feed, ripsFromLeft, tears } from './feed';
import { holder, roomLight, tube } from './fixture';
import { Journey } from './journey';
import { CORE_RADIUS, layoutSheets, leastFed, presentedAt, rollRadius, type Picture, type SheetLayout } from './layout';
import { Surfaces, type PaperMaterial } from './materials';
import { COLUMNS, Paper, STEP_SECONDS, type Sheet } from './paper';
import type { Point, Quad } from './caption';
import { PAPER, Print, type Line, type Project } from './print';
import { drawsInSoftware } from './software';
import type { Arrival } from './stack';
import { END_REACH, layersTexture, occlusionTexture, paintTextures, PLASTER_TILE } from './textures';
import { Winding, woundSheets, type Lying } from './winding';

const FIELD_OF_VIEW = 26;
const TURN = -0.4;
const WALL = -0.62;
/** From the canvas top to the roll, clear of the page header. */
const HEADER_PIXELS = 112;
const MAX_STEPS_PER_FRAME = 5;
const MOST_SETTLING_STEPS = 480;
const STEPS_PER_TASK = 10;
/** The roll is heavy: a mouse faster than this leaves it behind, and the paper takes the strain. */
const HELD_SPEED = 1.2;
/** A sheet in the hand comes this far toward the viewer, over whatever hangs. */
const HAND_LIFT = { attached: 0.06, torn: 0.24 };
const CLICK_PIXELS = 7;
const REST_MS = 320;
/** In sheet widths, and in sheet widths a second. Neither can be seen. */
const STILL_FEED = 1e-4;
const FLY_MS = 760;
const PRINTS_KEPT = 12;
/** In sheet widths a second. */
const STILL_SPEED = 0.02;
/** The page's `--background-color`. */
const PAGE = '#1c1b19';
/** The roll is hung with its first pictures on it, or without them if they take longer than this. */
const PICTURES_MS = 2500;
const OUTLINE_STEPS = 6;
/** The stack lies against the wall. */
const STACK = WALL + 0.03;

interface Drawn {
  mesh: Mesh<BufferGeometry, PaperMaterial>;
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
  touch: boolean;
  moved: boolean;
  torn: boolean;
  /** What came away in it. */
  strip: number[];
}

interface Flight {
  mesh: Mesh<BufferGeometry, PaperMaterial>;
  from: Float32Array;
  to: Float32Array;
  startedAt: number;
  opening: boolean;
  follow: Follow | null;
  done: (flew: boolean) => void;
}

/** A sheet in flight. Places on it are in sheet widths from its top left. */
export interface FlyingSheet {
  /** How far its picture's lower edge is on its way: 0 on the roll, 1 on the page. */
  part: number;
  /** Its title and date, which it does not show itself. */
  lines: [Line, Line];
  picture: Picture;
  onScreen(x: number, y: number): Point;
  /** Where that place is on the roll. */
  onRoll(x: number, y: number): Point;
  /** What is left of the paper. */
  outline(): Point[];
}

/** The stack, as the sheets on it go back on the roll. */
export interface Unstacking {
  /** Where its bottom sheet lies, in window pixels. */
  place(): Quad;
  /** This much of it is still there, from 1 to 0. */
  left(part: number): void;
}

export type Follow = (sheet: FlyingSheet) => void;

export interface SceneEvents {
  onOpen(index: number): void;
  /** A torn sheet has left the hand for the stack. */
  onLetGo(index: number): Arrival;
  /** The last sheet has been let go, or the roll is back. */
  onEmpty(empty: boolean): void;
  /** The room is this much hidden behind the page, from 0 to 1, while a sheet flies. */
  onVeil(part: number): void;
  /** The pointer went down on a sheet, which it may be about to open. */
  onPressed(index: number): void;
}

const ease = (t: number): number => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
/** The margins are trimmed away while the sheet is on its way, so what lands is only the picture. */
const trimmed = (out: number): number => ease(clamp01((out - 0.2) / 0.5));
/** How far a row is on its way, by its height on the sheet. The free edge leads and the torn edge trails, so it peels rather than slides. */
const partOf = (out: number, up: number): number => ease(clamp01((out - up * 0.12) / 0.88));
/** Where a point on the roll's end is on its texture. */
const onEnd = (at: number): number => 0.5 + at / END_REACH / 2;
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
  private readonly end: Mesh<RingGeometry, MeshStandardMaterial>;
  private readonly wall: Mesh<PlaneGeometry, MeshStandardMaterial>;
  private readonly occlusion: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly veil: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly light = new DirectionalLight('#fffaf4', Math.PI * 0.74);
  private readonly drawn = new Map<number, Drawn>();
  private readonly raycaster = new Raycaster();
  private readonly surfaces: Surfaces;
  /** Worn by the one sheet in flight. */
  private flying: PaperMaterial | null = null;
  /** The room and the first sheets can be drawn. */
  private readonly drawable: Promise<unknown>;
  private readonly painted: Promise<void>;
  private isPainted = false;
  private hand: Hand | null = null;
  /** The sheet the last press ended on without pulling it. */
  private pressed: number | null = null;
  private flight: Flight | null = null;
  private readonly journeys = new Map<number, { journey: Journey; arrival: Arrival }>();
  private winding: { winding: Winding; stack: Unstacking; done: () => void } | null = null;
  private openSheet: number | null = null;
  private paused = true;
  /** The next frame, as a timer or an animation frame, if there is to be one. */
  private nextFrame: { cancel: () => void; soon: boolean } | null = null;
  /** Something other than the paper and its pictures changed since the last frame was drawn. */
  private stale = true;
  /** So did a picture. */
  private reprinted = false;
  /** Asked for, or all that a browser with no graphics hardware can do. */
  private reducedMotion = false;
  private readonly unaided: boolean;
  /** Which way the wheel unrolls. The first turn decides: at the start there is nothing to wind back. */
  private wheelSign = 0;
  private restlessUntil = 0;
  private owed = 0;
  private lastFrame = 0;
  private pixelsPerSheet = 400;
  /** How far the canvas starts above the window's top, in pixels, and how tall it is in all. */
  private above = 0;
  private tallest = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly projects: Project[],
    private readonly events: SceneEvents,
    /** The project whose page is already open over the roll. */
    opening: number | null = null
  ) {
    this.layouts = layoutSheets(projects.map(({ aspect }) => aspect));
    const last = this.layouts[this.layouts.length - 1];
    this.total = last ? last.offset + last.height : 0;
    this.paper = new Paper(this.layouts, (torn) => this.torn(torn));

    this.renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.unaided = drawsInSoftware(this.renderer.getContext());
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.renderer.setPixelRatio(this.unaided ? 1 : Math.min(2, window.devicePixelRatio || 1));

    this.surfaces = new Surfaces(this.renderer.capabilities.getMaxAnisotropy());
    this.scene.environment = roomLight(this.renderer);
    this.scene.environmentIntensity = 0.62;

    this.body = new Mesh(new CylinderGeometry(1, 1, 1, 96, 1, true), this.surfaces.wound(PAPER));
    this.body.rotation.z = Math.PI / 2;
    this.body.castShadow = true;
    this.body.receiveShadow = true;
    this.end = new Mesh(
      new RingGeometry(CORE_RADIUS, 1, 96, 1),
      new MeshStandardMaterial({ map: layersTexture(), roughness: 1 })
    );
    this.end.rotation.y = Math.PI / 2;
    this.end.position.x = 0.499;
    this.end.receiveShadow = true;
    this.spinner.add(tube(), this.body, this.end);
    this.roll.add(this.spinner, holder(TURN, WALL));
    this.roll.rotation.y = TURN;

    this.wall = new Mesh(new PlaneGeometry(1, 1), this.surfaces.wall());
    this.wall.receiveShadow = true;
    this.occlusion = new Mesh(
      new PlaneGeometry(1, 1),
      new MeshBasicMaterial({ map: occlusionTexture(), transparent: true, depthWrite: false })
    );
    this.veil = new Mesh(
      new PlaneGeometry(1, 1),
      new MeshBasicMaterial({ color: PAGE, transparent: true, opacity: 0, depthTest: false, depthWrite: false })
    );
    this.veil.renderOrder = 5;
    this.veil.visible = false;

    this.light.castShadow = true;
    this.light.shadow.mapSize.set(2048, 2048);
    this.light.shadow.radius = 7;
    this.light.shadow.bias = -0.0006;
    this.light.shadow.normalBias = 0.012;
    this.scene.add(this.roll, this.wall, this.occlusion, this.veil, this.light, this.light.target);

    watchReducedMotion((reduced) => {
      this.reducedMotion = reduced || this.unaided;
      this.wake();
    });
    this.resize();
    this.listen();
    this.unrollFirst();
    if (opening === null) this.firstSheets.forEach((index) => this.draw(index));
    // The graphics driver works on the shaders while the textures are painted.
    const compiled = this.renderer.compileAsync(this.scene, this.camera);
    this.painted = paintTextures().then(() => {
      this.isPainted = true;
      this.wake();
    });
    this.drawable = Promise.all([compiled, this.painted]).then(() => {
      // Unseen, but it leaves the first frame that is seen little to do beyond its pictures.
      if (this.paused) this.drawAll(performance.now());
    });
    if (opening !== null) this.hangBehind(opening);
  }

  private get firstSheets(): number[] {
    return this.layouts.slice(0, 2).map((_, index) => index);
  }

  /** Starts the roll turning, once its first sheets are printed. By the time this resolves it has been drawn. */
  async hang(): Promise<void> {
    await this.painted;
    if (this.openSheet === null) {
      if (this.reducedMotion) await this.settle();
      const prints = this.firstSheets.map((index) => this.draw(index).print.ready);
      await Promise.race([Promise.all([this.drawable, ...prints]), new Promise((resolve) => setTimeout(resolve, PICTURES_MS))]);
      // A project opened meanwhile has started it, and pauses it once it covers it.
      if (this.openSheet === null) {
        if (!this.reducedMotion) this.restlessUntil = performance.now() + 900;
        this.paused = false;
        this.wake();
      }
    }
    for (let drawn = 0; drawn < 2; drawn += 1) await new Promise(requestAnimationFrame);
    void this.prepareFlight();
  }

  /** Lets the paper come to rest unseen. */
  private async settle(): Promise<void> {
    this.restlessUntil = Infinity;
    for (let steps = 0; steps < MOST_SETTLING_STEPS && !this.paper.still; steps += 1) {
      this.step();
      if (steps % STEPS_PER_TASK === STEPS_PER_TASK - 1) await breathe();
    }
  }

  /** The canvas now starts this far above the window: see `rise`. The view through the window stays the same. */
  extendAbove(pixels: number): void {
    this.above = pixels;
    this.resize();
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
    if (!sheet || index < this.paper.first || this.winding) return;
    this.feed.easeTo(presentedAt(sheet, this.total));
    this.restlessUntil = performance.now() + REST_MS;
    this.wake();
  }

  tearCurrent(): void {
    if (this.winding) return;
    this.paper.tear(this.current, true);
    this.wake();
  }

  /** The roll is full again. The torn sheets wind back on it from the stack, or with reduced motion are just there. */
  rewind(stack: Unstacking): Promise<void> {
    this.wake();
    this.landAll();
    if (this.hand) this.hand.strip = [];
    this.drawn.forEach(({ mesh }) => this.roll.add(mesh));
    this.paper.reset();
    this.events.onEmpty(false);
    if (this.reducedMotion) {
      stack.left(0);
      this.unrollFirst();
      return Promise.resolve();
    }
    const sheets = woundSheets(this.layouts.length).map((index) => this.paper.sheets[index]!);
    const winding = new Winding(sheets, this.total, this.lying(stack.place()));
    return new Promise((done) => {
      this.winding = { winding, stack, done };
    });
  }

  private wind(elapsed: number): void {
    const { winding, stack, done } = this.winding!;
    const { fed } = winding;
    winding.advance(elapsed, this.lying(stack.place()));
    stack.left(winding.left);
    this.spinner.rotation.x += (winding.fed - fed) / winding.radius;
    this.feed.fed = winding.fed;
    this.feed.speed = winding.speed;
    if (!winding.done) return;
    this.winding = null;
    this.owed = 0;
    this.feed.easeTo(presentedAt(this.layouts[0]!, this.total), winding.stiffness);
    this.restlessUntil = performance.now() + 900;
    done();
  }

  private lying(place: Quad): Lying {
    const [a, b, c, d] = place.map(({ x, y }) => this.roll.worldToLocal(this.atDepth(x, y, STACK))) as
      [Vector3, Vector3, Vector3, Vector3];
    return { foot: c.clone().add(d).divideScalar(2), right: b.sub(a), up: a.clone().sub(d) };
  }

  /** Prints what a rewind shows, a sheet at a time, so that it does not wait for them. */
  private async prepareWinding(): Promise<void> {
    for (const index of woundSheets(this.layouts.length)) {
      const { print } = this.draw(index);
      await print.ready;
      if (this.paper.first < this.layouts.length) return;
      this.renderer.initTexture(print.texture);
    }
  }

  /** The picture on a sheet as it is now, if it is on show. */
  still(index: number): HTMLCanvasElement | null {
    return this.drawn.get(index)?.print.snapshot() ?? null;
  }

  /**
   * Takes a sheet off the roll and lays it flat over `target`, in canvas pixels, or puts it back
   * with `carried` in its picture. `follow` takes its title and date along, each frame. False if the
   * sheet had nowhere to fly from.
   */
  fly(
    index: number, target: DOMRect, opening: boolean, follow: Follow | null = null, carried: HTMLCanvasElement | null = null
  ): Promise<boolean> {
    this.paused = false;
    this.wake();
    this.openSheet = index;
    const sheet = this.paper.sheets[index]!;
    if (this.reducedMotion || !sheet.live || sheet.state !== 'attached') {
      this.events.onVeil(0);
      if (opening) {
        this.hangBehind(index);
      } else {
        this.openSheet = null;
        this.veil.visible = false;
      }
      return Promise.resolve(false);
    }
    this.endFlight();
    const { print, mesh: hanging } = this.draw(index);
    if (carried) print.carry(carried, performance.now() / 1000);
    if (follow) print.lend(true);
    const { picture, height } = sheet.layout;
    const material = this.flying ??= this.surfaces.paper(print.texture, sheet.layout, true);
    material.map = print.texture;
    material.userData.bare.value = trimmed(opening ? 0 : 1);
    material.userData.span.value.copy(hanging.material.userData.span.value);
    material.userData.torn.value.copy(hanging.material.userData.torn.value);
    material.userData.picture.value.set(
      picture.x, 1 - (picture.y + picture.height) / height, picture.x + picture.width, 1 - picture.y / height
    );
    const mesh = new Mesh(sheetGeometry(sheet.rows, sheet.layout), material);
    mesh.castShadow = true;
    mesh.renderOrder = 6;
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    const from = this.worldPositions(index);
    const to = this.flatOver(drawnRows(sheet.rows), sheet.layout, target);
    this.veil.visible = true;
    return new Promise((done) => {
      this.flight = { mesh, from, to, startedAt: performance.now(), opening, follow, done };
    });
  }

  /** The project covers everything, so there is nothing to draw. */
  pause(): void {
    this.landAll();
    this.paused = true;
  }

  /** Behind an open project, with that project's sheet off the roll. */
  private hangBehind(index: number): void {
    this.openSheet = index;
    this.veil.visible = true;
    this.veil.material.opacity = 1;
    this.unrollTo(index);
  }

  /** Gets the first flight's shader ready, so that it does not wait for it. */
  private async prepareFlight(): Promise<void> {
    if (this.layouts.length === 0 || this.reducedMotion) return;
    const { print } = this.draw(this.openSheet ?? 0);
    const speck = new Mesh(sheetGeometry(2, this.layouts[0]!), this.flying ??= this.surfaces.paper(print.texture, this.layouts[0]!, true));
    speck.castShadow = true;
    speck.frustumCulled = false;
    await this.renderer.compileAsync(speck, this.camera, this.scene);
    // Finishing it holds a frame up, which shows only while the paper moves. A hand on it may be about to open it.
    while (!this.paused && !this.hand && this.flight === null && Math.abs(this.feed.speed) > STILL_SPEED) {
      await new Promise(requestAnimationFrame);
    }
    if (this.flight) return;
    // The graphics driver only finishes a shader when something is drawn with it, if only an unseen speck.
    this.scene.add(speck);
    const { visible } = this.veil;
    this.veil.visible = true;
    this.renderer.render(this.scene, this.camera);
    this.veil.visible = visible;
    this.scene.remove(speck);
    speck.geometry.dispose();
    this.renderer.render(this.scene, this.camera);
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
    const { hand } = this;
    if (hand && indexes.includes(hand.sheet)) Object.assign(hand, { torn: true, strip: indexes });
    else this.letGo(indexes);
    const next = this.layouts[this.paper.first];
    if (next) {
      // The jerk spins the roll on to the next sheet.
      this.feed.easeTo(Math.max(this.feed.fed, presentedAt(next, this.total)), 34, 0.72);
      this.restlessUntil = performance.now() + 700;
    } else {
      this.feed.coast();
    }
  }

  /** Torn sheets are in the hand, on their way, or on the stack, and never in two of those. */
  private letGo(indexes: number[]): void {
    const now = performance.now();
    const seen = indexes.filter((index) => this.paper.letGo(index));
    indexes.forEach((index) => {
      const arrival = this.events.onLetGo(index);
      if (this.paused || this.reducedMotion || !seen.includes(index)) {
        this.paper.remove(index);
        arrival.land();
        return;
      }
      const speed = new Vector3(...this.paper.speedOf(this.paper.sheets[index]!)).applyQuaternion(this.roll.quaternion);
      this.journeys.set(index, { journey: new Journey(speed, seen.indexOf(index), now), arrival });
      // From here it is placed in the world, not on the roll.
      this.scene.add(this.draw(index).mesh);
    });
    if (this.paper.first < this.layouts.length) return;
    this.events.onEmpty(true);
    void this.prepareWinding();
  }

  private land(index: number): void {
    this.journeys.get(index)?.arrival.land();
    this.journeys.delete(index);
    this.paper.remove(index);
    const drawn = this.drawn.get(index);
    if (drawn) drawn.mesh.visible = false;
  }

  /** Whatever is on its way to the stack is there. */
  landAll(): void {
    [...this.journeys.keys()].forEach((index) => this.land(index));
  }

  private advanceJourneys(now: number): void {
    this.journeys.forEach(({ journey, arrival }, index) => {
      const { geometry } = this.draw(index).mesh;
      const at = geometry.getAttribute('position').array as Float32Array;
      this.toWorld(at);
      const [a, b, c, d] = arrival.place.map(({ x, y }) => this.atDepth(x, y, STACK)) as [Vector3, Vector3, Vector3, Vector3];
      const right = b.clone().add(c).sub(a).sub(d).divideScalar(2);
      const up = a.clone().add(b).sub(c).sub(d).divideScalar(2);
      journey.carry(at, DRAWN_COLUMNS, { middle: a.add(b).add(c).add(d).divideScalar(4), right, up }, now);
      smooth(geometry);
      const top = at.length / 3 - DRAWN_COLUMNS;
      const corners = [top, top + DRAWN_COLUMNS - 1, DRAWN_COLUMNS - 1, 0]
        .map((i) => this.toWindow(new Vector3().fromArray(at, i * 3))) as Quad;
      arrival.follow(corners, journey.part);
      if (journey.part === 1) this.land(index);
    });
  }

  /** The place at this depth that is seen at a window pixel. */
  private atDepth(x: number, y: number, z: number): Vector3 {
    const { position } = this.camera;
    const ray = this.toDevice(x, y, new Vector3()).unproject(this.camera).sub(position);
    return ray.multiplyScalar((z - position.z) / ray.z).add(position);
  }

  private toWorld(at: Float32Array): void {
    const point = new Vector3();
    for (let i = 0; i < at.length; i += 3) this.roll.localToWorld(point.fromArray(at, i)).toArray(at, i);
  }

  private listen(): void {
    const { canvas } = this;
    window.addEventListener('resize', () => this.resize());
    // What was drawn can be lost with the graphics driver, or while the page was out of sight.
    canvas.addEventListener('webglcontextrestored', () => this.wake());
    document.addEventListener('visibilitychange', () => this.wake());
    // Safari settles how tall a page is after it has started, and says nothing to the window.
    new ResizeObserver(() => {
      if (canvas.clientHeight > 0 && canvas.clientHeight !== this.tallest) this.resize();
    }).observe(canvas);
    canvas.addEventListener('pointerdown', (event) => this.onDown(event));
    canvas.addEventListener('pointermove', (event) => this.onMove(event));
    canvas.addEventListener('pointerup', (event) => this.onUp(event, true));
    canvas.addEventListener('pointercancel', (event) => this.onUp(event, false));
    canvas.addEventListener('click', () => this.onClick());
    canvas.addEventListener('wheel', (event) => this.onWheel(event), { passive: false });
  }

  private onWheel(event: WheelEvent): void {
    if (event.ctrlKey) return;
    event.preventDefault();
    if (this.openSheet !== null || this.hand || this.winding) return;
    const pixels = event.deltaMode === 0 ? event.deltaY : event.deltaY * 30;
    if (pixels === 0) return;
    this.wheelSign ||= Math.sign(pixels);
    const least = leastFed(this.layouts, this.paper.first, this.total);
    const from = this.feed.target ?? this.feed.fed;
    const target = from + (pixels * this.wheelSign) / this.pixelsPerSheet;
    this.feed.easeTo(Math.min(this.total, Math.max(least, target)), 130);
    this.restlessUntil = performance.now() + REST_MS;
    this.wake();
  }

  private onDown(event: PointerEvent): void {
    if (this.hand || this.openSheet !== null || this.winding || event.button !== 0) return;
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
      touch: event.pointerType !== 'mouse',
      moved: false,
      torn: false,
      strip: [],
    };
    this.feed.hold(this.feed.fed);
    this.paper.grab = { ...point, ...this.particle(point.sheet, point.row, point.column) };
    this.canvas.classList.add('is-held');
    this.wake();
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
    this.tearIfStrained(hand, at);
  }

  /** Keeps the paper under the pointer as the hand lifts it. */
  private carry(hand: Hand): void {
    const { grab } = this.paper;
    if (!grab || !hand.moved) return;
    const lift = hand.torn && !this.paper.ripping ? HAND_LIFT.torn : HAND_LIFT.attached;
    hand.lift += (lift - hand.lift) * 0.12;
    Object.assign(grab, this.onPaperPlane(hand.x, hand.y, hand.lift));
  }

  private tearIfStrained(hand: Hand, at: Vector3): void {
    if (hand.torn || !hand.moved || !this.isOffRoll(hand.sheet)) return;
    const sideways = at.x - hand.worldStart.x;
    if (!tears(hand.touch, sideways, hand.worldStart.y - at.y, this.feed.strain)) return;
    hand.torn = true;
    this.paper.tear(hand.sheet, ripsFromLeft(sideways, hand.worldStart.y - at.y, hand.worldStart.x, this.belowPerforation(hand)));
    this.feed.easeTo(this.feed.fed, 80);
  }

  /** From the perforation a hand would tear down to where it holds the sheet. */
  private belowPerforation({ sheet }: Hand): number {
    const { height } = this.layouts[sheet]!;
    const { row } = this.paper.grab!;
    return height * (1 - row / (this.paper.sheets[sheet]!.rows - 1));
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
    if (hand.strip.length > 0) this.letGo(hand.strip);
    this.pressed = !hand.moved && clicks ? hand.sheet : null;
  }

  /** Follows a press that stayed put. Safari allows a video sound from a click, and from no other event of the press. */
  private onClick(): void {
    const { pressed } = this;
    this.pressed = null;
    if (pressed !== null) this.events.onOpen(pressed);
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
    feed.step(STEP_SECONDS, leastFed(this.layouts, paper.first, this.total), this.total, strained && !hand.touch ? HELD_SPEED : undefined);
    if (hand) {
      this.carry(hand);
      this.tearIfStrained(hand, this.onPaperPlane(hand.x, hand.y));
    }
    paper.step(feed.fed, this.radius);
    this.spinner.rotation.x += (feed.speed / this.radius) * STEP_SECONDS;
  }

  private get radius(): number {
    return this.winding?.winding.radius ?? rollRadius(this.feed.fed, this.total);
  }

  /** Draws again, after something changed. A roll that hangs still draws nothing until this is called. */
  private wake(): void {
    this.stale = true;
    this.schedule(0);
  }

  private schedule(delay: number): void {
    if (this.paused || !this.isPainted || this.nextFrame?.soon) return;
    this.nextFrame?.cancel();
    if (delay > 0) {
      const timer = setTimeout(() => {
        this.nextFrame = null;
        this.schedule(0);
      }, delay);
      this.nextFrame = { cancel: () => clearTimeout(timer), soon: false };
      return;
    }
    const request = requestAnimationFrame((now) => {
      this.nextFrame = null;
      this.frame(now);
    });
    this.nextFrame = { cancel: () => cancelAnimationFrame(request), soon: true };
  }

  /** Nothing moves, and nothing is about to. */
  private get resting(): boolean {
    const busy = this.hand || this.flight || this.winding || this.openSheet !== null || this.journeys.size > 0;
    const settling = this.paper.first < this.layouts.length && this.restlessUntil !== Infinity;
    return !busy && !settling && this.paper.still && Math.abs(this.feed.speed) < STILL_FEED && Math.abs(this.feed.strain) < STILL_FEED;
  }

  private frame(now: number): void {
    const elapsed = Math.min(0.1, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    if (this.paused) return;

    if (this.resting) {
      this.owed = 0;
      if (this.stale) this.drawAll(now);
      else this.drawPictures(now);
      const { playing } = this;
      const next = playing === null ? null : this.drawn.get(playing)?.print.untilNextFrame(now / 1000);
      if (next) this.schedule(next);
      return;
    }
    this.schedule(0);
    if (this.winding) this.wind(elapsed);
    else this.owed = Math.min(this.owed + elapsed, STEP_SECONDS * MAX_STEPS_PER_FRAME);
    while (this.owed >= STEP_SECONDS) {
      this.step();
      this.owed -= STEP_SECONDS;
    }
    this.drawAll(now);
  }

  private drawAll(now: number): void {
    this.placeRoll();
    this.placeSheets(now);
    this.advanceJourneys(now);
    this.advanceFlight(now);
    this.stale = false;
    this.reprinted = false;
    this.renderer.render(this.scene, this.camera);
  }

  /** Draws a roll at rest again if a picture on it has changed. Nothing has moved, and neither have the shadows. */
  private drawPictures(now: number): void {
    this.settlePrints(now);
    if (!this.reprinted) return;
    this.reprinted = false;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.render(this.scene, this.camera);
    this.renderer.shadowMap.autoUpdate = true;
  }

  private placeRoll(): void {
    const { radius } = this;
    const bare = this.winding ? !this.winding.winding.covered : this.paper.first >= this.layouts.length;
    const inside = Math.max(CORE_RADIUS + 0.002, radius - 0.014);
    this.body.visible = !bare;
    this.end.visible = !bare;
    this.body.scale.set(inside, 1, inside);
    this.occlusion.scale.set(1.9, 0.42 + radius * 3, 1);
    const ring = this.end.geometry.getAttribute('position') as BufferAttribute;
    const uv = this.end.geometry.getAttribute('uv') as BufferAttribute;
    const outer = Math.max(CORE_RADIUS + 0.003, radius - 0.002);
    const segments = ring.count / 2;
    for (let i = 0; i < segments; i += 1) {
      const angle = (i / (segments - 1)) * Math.PI * 2;
      ring.setXY(segments + i, Math.cos(angle) * outer, Math.sin(angle) * outer);
      uv.setXY(i, onEnd(Math.cos(angle) * CORE_RADIUS), onEnd(Math.sin(angle) * CORE_RADIUS));
      uv.setXY(segments + i, onEnd(Math.cos(angle) * outer), onEnd(Math.sin(angle) * outer));
    }
    ring.needsUpdate = true;
    uv.needsUpdate = true;
  }

  private placeSheets(now: number): void {
    this.paper.sheets.forEach((sheet) => {
      const existing = this.drawn.get(sheet.index);
      if (!sheet.live) {
        if (existing) existing.mesh.visible = false;
        return;
      }
      const { mesh } = this.draw(sheet.index);
      mesh.visible = sheet.index !== this.openSheet;
      drape(mesh.geometry, sheet.at, sheet.layout);
      mesh.material.userData.torn.value.fromArray(this.tornEdges(sheet));
    });
    this.settlePrints(now);
    this.dropOldPrints();
  }

  /** Moves the pictures along. The sheet in full view plays its clip while the roll is quiet. */
  private settlePrints(now: number): void {
    const { playing } = this;
    this.paper.sheets.forEach(({ index, live }) => {
      const print = live && this.drawn.get(index)?.print;
      if (!print) return;
      print.settle(now / 1000);
      if (index === playing) print.play(now / 1000);
    });
  }

  private get playing(): number | null {
    return !this.hand && Math.abs(this.feed.speed) < 0.4 && !this.reducedMotion ? this.current : null;
  }

  /** 1 for the bottom and the top edge if it has been torn from its neighbour. */
  private tornEdges({ index, strip }: Sheet): [number, number] {
    const { sheets } = this.paper;
    const below = sheets[index - 1], above = sheets[index + 1];
    return [below?.strip === strip ? 0 : 1, (above ? above.strip === strip : strip === 0) ? 0 : 1];
  }

  private draw(index: number): Drawn {
    let drawn = this.drawn.get(index);
    if (!drawn) {
      const { rows, layout } = this.paper.sheets[index]!;
      const print = new Print(this.projects[index]!, layout, this.renderer.capabilities.getMaxAnisotropy(), () => {
        this.reprinted = true;
        this.schedule(0);
      });
      const mesh = new Mesh(sheetGeometry(rows, layout), this.surfaces.paper(print.texture, layout));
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
      mesh.removeFromParent();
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
    const rows = at.length / 3 / DRAWN_COLUMNS;
    for (let row = 0; row < rows; row += 1) {
      const part = partOf(out, row / (rows - 1));
      for (let column = 0; column < DRAWN_COLUMNS; column += 1) {
        const i = (row * DRAWN_COLUMNS + column) * 3;
        for (let axis = 0; axis < 3; axis += 1) {
          at[i + axis] = flight.from[i + axis]! + (flight.to[i + axis]! - flight.from[i + axis]!) * part;
        }
      }
    }
    position.needsUpdate = true;
    smooth(flight.mesh.geometry);
    flight.mesh.material.userData.bare.value = trimmed(out);

    flight.follow?.(this.onTheWay(flight, out));

    // The room is back to full light by the time the sheet is.
    this.veil.material.opacity = clamp01(ease(out) * 1.25);
    this.events.onVeil(this.veil.material.opacity);
    if (t < 1) return;
    if (!flight.opening) this.endFlight();
    else this.flight = null;
    // An opened sheet stays until the page has faded in over it.
    if (flight.opening) this.landed = flight.mesh;
    flight.done(true);
  }

  private onTheWay({ mesh, from }: Flight, out: number): FlyingSheet {
    const { layout } = this.paper.sheets[this.openSheet!]!;
    const { picture, height } = layout;
    const now = mesh.geometry.getAttribute('position').array as Float32Array;
    const rows = now.length / 3 / DRAWN_COLUMNS;
    const point = new Vector3();
    const near = new Vector3();
    const locate = (at: Float32Array, x: number, y: number): Point => {
      const column = clamp01(x) * (DRAWN_COLUMNS - 1), row = clamp01(1 - y / height) * (rows - 1);
      const left = Math.min(DRAWN_COLUMNS - 2, Math.floor(column)), below = Math.min(rows - 2, Math.floor(row));
      const across = column - left, up = row - below;
      point.set(0, 0, 0);
      for (const [r, c, weight] of [
        [0, 0, (1 - up) * (1 - across)], [0, 1, (1 - up) * across], [1, 0, up * (1 - across)], [1, 1, up * across],
      ] as const) point.addScaledVector(near.fromArray(at, ((below + r) * DRAWN_COLUMNS + left + c) * 3), weight);
      return this.toWindow(point);
    };
    const onScreen = (x: number, y: number): Point => locate(now, x, y);
    const bare = trimmed(out);
    const left = picture.x * bare, right = 1 - (1 - picture.x - picture.width) * bare;
    const top = picture.y * bare, bottom = height - (height - picture.y - picture.height) * bare;
    const corners = [[left, top], [right, top], [right, bottom], [left, bottom]] as const;
    return {
      part: partOf(out, 1 - (picture.y + picture.height) / height),
      picture,
      onRoll: (x, y) => locate(from, x, y),
      lines: this.drawn.get(this.openSheet!)!.print.lines,
      onScreen,
      outline: () => corners.flatMap(([x, y], i) => {
        const [toX, toY] = corners[(i + 1) % 4]!;
        return Array.from({ length: OUTLINE_STEPS }, (_, step) => {
          const part = step / OUTLINE_STEPS;
          return onScreen(x + (toX - x) * part, y + (toY - y) * part);
        });
      }),
    };
  }

  /** In window pixels. */
  private toWindow(world: Vector3): Point {
    world.project(this.camera);
    return { x: ((world.x + 1) / 2) * window.innerWidth, y: ((1 - world.y) / 2) * this.tallest - this.above };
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
      // Hidden earlier this frame, while its double was still in the air.
      const hanging = this.openSheet === null ? null : this.drawn.get(this.openSheet);
      if (hanging) {
        hanging.mesh.visible = true;
        hanging.print.lend(false);
      }
      this.openSheet = null;
      this.veil.visible = false;
      this.restlessUntil = performance.now() + REST_MS;
    }
  }

  private worldPositions(index: number): Float32Array {
    const { at, layout } = this.paper.sheets[index]!;
    const { geometry } = this.draw(index).mesh;
    drape(geometry, at, layout);
    const world = (geometry.getAttribute('position').array as Float32Array).slice();
    this.toWorld(world);
    return world;
  }

  /** A flat sheet facing the camera, with its picture exactly over a rectangle on screen. */
  private flatOver(rows: number, layout: SheetLayout, target: DOMRect): Float32Array {
    const positions = new Float32Array(rows * DRAWN_COLUMNS * 3);
    const { picture, height } = layout;
    const scale = target.width / picture.width;
    const point = new Vector3();
    const ahead = this.camera.getWorldDirection(new Vector3());
    const distance = this.camera.position.length() * 0.8;
    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < DRAWN_COLUMNS; column += 1) {
        const x = target.left + (column / (DRAWN_COLUMNS - 1) - picture.x) * scale;
        const y = target.top + (height * (1 - row / (rows - 1)) - picture.y) * scale;
        this.toDevice(x, y, point).unproject(this.camera).sub(this.camera.position);
        point.multiplyScalar(distance / point.dot(ahead)).add(this.camera.position);
        point.toArray(positions, (row * DRAWN_COLUMNS + column) * 3);
      }
    }
    return positions;
  }

  private toDevice(x: number, y: number, into: Vector3): Vector3 {
    return into.set((x / window.innerWidth) * 2 - 1, 1 - ((y + this.above) / this.tallest) * 2, 0.5);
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
    const reach = this.pixelsPerSheet * 0.085;
    let nearest = Infinity;
    this.paper.sheets.forEach((sheet) => {
      if (!sheet.live || sheet.state !== 'attached') return;
      for (let i = 0; i < sheet.at.length; i += 3) {
        // Paper round the back of the roll is out of sight.
        const ahead = sheet.at[i + 2]!;
        if (ahead < 0) continue;
        const at = this.toWindow(this.roll.localToWorld(point.fromArray(sheet.at, i)));
        const away = Math.hypot(at.x - x, at.y - y);
        // What hangs in front hides what is wound behind it.
        const behind = away - ahead * this.pixelsPerSheet * 0.5;
        if (away < reach && behind < nearest) {
          nearest = behind;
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
    // On an iPhone the canvas runs on behind Safari's bars.
    this.tallest = Math.max(height, this.canvas.clientHeight);
    this.renderer.setSize(width, this.tallest, false);
    this.pixelsPerSheet = Math.min(width * 0.74, height * 0.5, 620);
    const tall = height / this.pixelsPerSheet;
    const distance = tall / 2 / Math.tan((FIELD_OF_VIEW * Math.PI) / 360);
    this.camera.setViewOffset(width, height, 0, -this.above, width, this.tallest);
    // Level with a point above the middle, the camera sees over the top of the roll.
    this.camera.position.set(0, tall * 0.1, distance);
    this.camera.lookAt(0, 0, 0);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();

    const centre = tall / 2 - HEADER_PIXELS / this.pixelsPerSheet - 0.36;
    this.roll.position.set(0, centre, 0);
    this.paper.floor = -(tall / 2 + centre) - 0.7;

    this.wall.position.z = WALL;
    const span = Math.max(this.tallest, width) / this.pixelsPerSheet * 1.7;
    this.wall.scale.set(span, span, 1);
    this.wall.position.y = centre - 0.5;
    this.wall.material.normalMap!.repeat.setScalar(span / PLASTER_TILE);
    this.occlusion.position.set(0, centre - 0.05, WALL + 0.002);
    this.veil.position.copy(this.camera.position).multiplyScalar(0.75);
    this.veil.quaternion.copy(this.camera.quaternion);
    this.veil.scale.set(span * 2, span * 2, 1);

    this.light.position.set(-2.1, centre + 2.2, 3.7);
    this.light.target.position.set(0, centre - 0.5, 0);
    const shadow = this.light.shadow.camera;
    Object.assign(shadow, { left: -tall, right: tall, top: tall, bottom: -tall, near: 0.5, far: 14 });
    shadow.updateProjectionMatrix();
    this.scene.updateMatrixWorld(true);
    this.wake();
  }
}
