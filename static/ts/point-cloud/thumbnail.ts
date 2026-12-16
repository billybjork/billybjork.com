import { Group, MathUtils, PerspectiveCamera, Vector3 } from 'three';
import type { PointCloud } from './cloud';
import { CAMERA_FOV, CAMERA_Z, CLOUD_FILL_FACTOR, PLANE_HEIGHT, POINT_SIZE_UNIT_PX, type Settings } from './config';
import { clamp, ease, naturalCoherence, viewportPosition, wrapFrame } from './math';
import { pixelsPerWorld, type SharedRenderer } from './renderer';
import { lerp, tween, type Easing } from './tween';

/**
 * What a project transition can take over. Left alone, coherence follows the
 * card's place in the viewport and the rest sit at `rest`.
 */
export type Channel = 'coherence' | 'opacity' | 'scatterBackBias' | 'zPush' | 'scatterDepthBoost';

interface ChannelSpec {
  rest: number;
  min: number;
  max: number;
  /** How fast it returns once a transition lets go. */
  rate: number;
}

const CHANNELS: Record<Channel, ChannelSpec> = {
  // Below 0 scatters beyond what the viewport's edge does.
  coherence: { rest: 0, min: -1, max: 1, rate: 0.1 },
  opacity: { rest: 1, min: 0, max: 1, rate: 0.15 },
  scatterBackBias: { rest: 0, min: 0, max: 1, rate: 0.14 },
  zPush: { rest: 0, min: -120, max: 40, rate: 0.16 },
  scatterDepthBoost: { rest: 0, min: 0, max: 1, rate: 0.12 },
};
const CHANNEL_NAMES = Object.keys(CHANNELS) as Channel[];

const TILT_RATE = 0.12;
const PAN_RATE = 0.15;
const FROZEN_MOTION_RATE = 0.25;
/** A cloud that has just loaded fades in as its poster fades out. */
const REVEAL_RATE = 0.04;

export interface SceneFrame {
  progress: number;
  time: number;
  deltaSeconds: number;
  /** -1 to 1 across the viewport. */
  pointerX: number;
  pointerY: number;
  settings: Settings;
  /** An index into COLOR_MODES. */
  colorMode: number;
  reducedMotion: boolean;
}

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** One card's cloud: where it is, how it moves, and how scattered it is. It exists with or without a loaded cloud. */
export class Thumbnail {
  rect: Rect | null = null;
  private cloud: PointCloud | null = null;
  private readonly group = new Group();
  private readonly motion = new Group();
  private readonly virtualCamera = new PerspectiveCamera(CAMERA_FOV, 1, 0.1, 2000);
  private readonly lookTarget = new Vector3();
  private readonly values: Record<Channel, number> = {
    coherence: 0, opacity: 1, scatterBackBias: 0, zPush: 0, scatterDepthBoost: 0,
  };
  private readonly held = new Set<Channel>();
  private frameIndex = 0;
  private frozenFrame = false;
  private motionFrozen = false;
  private tilt = 0;
  private panX = 0;
  private panY = 0;
  private reveal = 0;
  private suppressed = false;

  constructor(readonly container: HTMLElement) {
    this.group.visible = false;
    this.motion.matrixAutoUpdate = false;
    this.group.add(this.motion);
  }

  get hasCloud(): boolean {
    return this.cloud !== null;
  }

  get isDrawn(): boolean {
    return this.group.visible;
  }

  get canDraw(): boolean {
    return this.cloud !== null && !this.suppressed;
  }

  attachCloud(cloud: PointCloud, renderer: SharedRenderer): void {
    this.detachCloud();
    this.cloud = cloud;
    this.reveal = 0;
    this.motion.add(cloud.object);
    renderer.scene.add(this.group);
  }

  detachCloud(): void {
    if (!this.cloud) return;
    this.group.visible = false;
    this.group.removeFromParent();
    this.cloud.object.removeFromParent();
    this.cloud.dispose();
    this.cloud = null;
  }

  get pointCount(): number {
    return this.cloud?.pointCount ?? 0;
  }

  /** The hero video is in front, so there is nothing to draw. */
  setSuppressed(suppressed: boolean): void {
    this.suppressed = suppressed;
    if (suppressed) this.hide();
  }

  hide(): void {
    this.group.visible = false;
  }

  /** Takes a channel over at `value` until `release`. */
  hold(channel: Channel, value: number): void {
    const { min, max } = CHANNELS[channel];
    this.held.add(channel);
    this.values[channel] = clamp(value, min, max);
  }

  /** Moves a channel to `target` and keeps it there until `release`. */
  async drive(
    channel: Channel,
    target: number,
    options: { durationMs: number; signal: AbortSignal; easing?: Easing }
  ): Promise<void> {
    const from = this.values[channel];
    await tween((progress) => this.hold(channel, lerp(from, target, progress)), options);
  }

  /** Hands every channel back; each eases from where it is to its resting place. */
  release(): void {
    this.held.clear();
    this.frozenFrame = false;
    this.motionFrozen = false;
  }

  coherenceAt(rect: Rect, transitionCurve: number): number {
    return naturalCoherence(viewportPosition(rect, window.innerHeight), transitionCurve);
  }

  /** Holds the sprite on its current frame. */
  freezeFrame(): void {
    this.frozenFrame = true;
  }

  unfreezeFrame(): void {
    this.frozenFrame = false;
  }

  /** Faces the cloud straight on, as the hero will be, ignoring scroll and pointer. */
  setMotionFrozen(frozen: boolean): void {
    this.motionFrozen = frozen;
  }

  update(frame: SceneFrame, rect: Rect, renderer: SharedRenderer): void {
    const { cloud } = this;
    if (!cloud) return;
    const { settings, reducedMotion, deltaSeconds } = frame;
    const approach = (current: number, target: number, rate: number): number => (
      reducedMotion ? target : ease(current, target, rate, deltaSeconds)
    );

    const position = viewportPosition(rect, window.innerHeight);
    CHANNEL_NAMES.forEach((channel) => {
      if (this.held.has(channel)) return;
      const target = channel !== 'coherence'
        ? CHANNELS[channel].rest
        : reducedMotion ? 1 : naturalCoherence(position, settings.transitionCurve);
      this.values[channel] = approach(this.values[channel], target, CHANNELS[channel].rate);
    });
    this.reveal = approach(this.reveal, 1, REVEAL_RATE);

    const frozen = this.motionFrozen;
    this.tilt = approach(this.tilt, frozen ? 0 : (position - 0.5) * 2 * settings.tiltRange, frozen ? FROZEN_MOTION_RATE : TILT_RATE);
    const panRate = frozen ? FROZEN_MOTION_RATE : PAN_RATE;
    this.panX = approach(this.panX, frozen ? 0 : frame.pointerX * settings.mouseParallax, panRate);
    this.panY = approach(this.panY, frozen ? 0 : -frame.pointerY * settings.mouseParallax * 0.6, panRate);

    if (!this.frozenFrame) {
      this.frameIndex = wrapFrame(frame.progress, cloud.frames);
    }

    this.placeOver(rect, cloud.planeWidth, renderer);
    const { coherence } = this.values;
    // Only scatter follows coherence below 0: depth doing so would pull the cloud at the camera.
    const coherent = clamp(coherence, 0, 1);
    const depthAmount = lerp(settings.depthAmount, settings.depthAmountCenter, coherent);
    cloud.update({
      frameIndex: this.frameIndex,
      depthAmount,
      edgeScatter: lerp(settings.edgeScatter, settings.edgeScatterCenter, coherence),
      scatterBackBias: this.values.scatterBackBias,
      scatterDepthBoost: this.values.scatterDepthBoost,
      ambientWaveStrength: settings.ambientWaveStrength * lerp(1, 0.45, coherent),
      opacity: lerp(settings.opacityEdge, settings.opacity, coherent) * this.values.opacity * this.reveal,
      time: frame.time,
      colorMode: frame.colorMode,
    }, {
      size: this.pointSize(rect, cloud, settings, renderer),
      blendDepth: settings.blendDepth * this.group.scale.z,
    }, settings);

    this.group.visible = true;
    this.orient(depthAmount, renderer);
  }

  /** In the units of `pointSize`. */
  private pointSize(rect: Rect, cloud: PointCloud, settings: Settings, renderer: SharedRenderer): number {
    if (settings.pointOverlap <= 0) return settings.pointSize;
    const spacing = (rect.width * CLOUD_FILL_FACTOR * renderer.pixelRatio) / cloud.pointsAcross;
    return (spacing * settings.pointOverlap) / POINT_SIZE_UNIT_PX;
  }

  private placeOver(rect: Rect, planeWidth: number, renderer: SharedRenderer): void {
    const scale = pixelsPerWorld(renderer.height);
    const scaleX = (rect.width * CLOUD_FILL_FACTOR) / (planeWidth * scale);
    const scaleY = (rect.height * CLOUD_FILL_FACTOR) / (PLANE_HEIGHT * scale);
    this.group.position.set(
      (rect.left + rect.width / 2 - renderer.width / 2) / scale,
      (renderer.height / 2 - (rect.top + rect.height / 2)) / scale,
      this.values.zPush
    );
    this.group.scale.set(scaleX, scaleY, (scaleX + scaleY) / 2);
  }

  /**
   * Every cloud tilts and pans as if it had a camera of its own orbiting it.
   * They share one, so that orbit becomes a transform of the points instead.
   */
  private orient(depthAmount: number, renderer: SharedRenderer): void {
    const { virtualCamera } = this;
    const tilt = MathUtils.degToRad(this.tilt);
    virtualCamera.position.set(
      this.panX,
      Math.sin(tilt) * CAMERA_Z + this.panY * 0.25,
      Math.cos(tilt) * CAMERA_Z
    );
    this.lookTarget.set(this.panX * 0.3, this.panY * 0.15, depthAmount / 2);
    virtualCamera.lookAt(this.lookTarget);
    virtualCamera.updateMatrixWorld(true);

    this.motion.matrix.copy(renderer.camera.matrixWorld).multiply(virtualCamera.matrixWorldInverse);
    this.motion.matrixWorldNeedsUpdate = true;
  }
}
