import {
  BufferAttribute,
  BufferGeometry,
  Group,
  NoBlending,
  NormalBlending,
  Points,
  ShaderMaterial,
  Vector2,
  type Texture,
} from 'three';
import type { AtlasPixels } from './atlas';
import { CAMERA_Z, DEPTH_PIVOT, PLANE_HEIGHT, type Settings } from './config';
import { depthPrepassFragmentShader, fragmentShader, vertexShader } from './shaders';
import { gradientStep } from './sprites';
import { lerp } from './tween';

/** Makes up for the darkening of soft points drawn over a strict depth pass. */
const COLOR_GAIN = 1.18;
const OPACITY_BOOST = 1.22;
/** Below this opacity a cloud stops hiding what is behind it. */
const ALPHA_CLIP = 0.05;
/** A soft point's footprint in the depth pass. */
const PREPASS_RADIUS = 0.48;

interface SharedGeometry {
  geometry: BufferGeometry;
  users: number;
}

const sharedGeometries = new Map<string, SharedGeometry>();

/** One UV per point, on a texel centre so neighbouring texels never blend. */
export function pointUvs(frameWidth: number, frameHeight: number): Float32Array {
  const uvs = new Float32Array(frameWidth * frameHeight * 2);
  let index = 0;
  for (let y = 0; y < frameHeight; y += 1) {
    for (let x = 0; x < frameWidth; x += 1) {
      uvs[index++] = (x + 0.5) / frameWidth;
      uvs[index++] = (y + 0.5) / frameHeight;
    }
  }
  return uvs;
}

function acquireGeometry(key: string, frameWidth: number, frameHeight: number): BufferGeometry {
  let shared = sharedGeometries.get(key);
  if (!shared) {
    const uvs = new BufferAttribute(pointUvs(frameWidth, frameHeight), 2);
    const geometry = new BufferGeometry();
    geometry.setAttribute('pixelUV', uvs);
    // Positions come from the shader, so the point count has to be said outright.
    geometry.setDrawRange(0, uvs.count);
    shared = { geometry, users: 0 };
    sharedGeometries.set(key, shared);
  }
  shared.users += 1;
  return shared.geometry;
}

function releaseGeometry(key: string): void {
  const shared = sharedGeometries.get(key);
  if (!shared) return;
  shared.users -= 1;
  if (shared.users === 0) {
    shared.geometry.dispose();
    sharedGeometries.delete(key);
  }
}

/** A thumbnail's points, sized and spaced for the card they are drawn over. */
export interface PointFit {
  size: number;
  blendDepth: number;
}

/** What a thumbnail's motion decides each frame, on top of the settings. */
export interface CloudFrame {
  frameIndex: number;
  depthAmount: number;
  edgeScatter: number;
  /** At 1 the points between two surfaces go. At 0 they stay, and are the ones that scatter. */
  edgeTrim: number;
  scatterBackBias: number;
  scatterDepthBoost: number;
  ambientWaveStrength: number;
  opacity: number;
  time: number;
  colorMode: number;
  /** 0 is a cloud, 1 a flat picture in its true colours. */
  picture: number;
  /** In plane units. */
  cornerRadius: number;
}

type CloudUniforms = ReturnType<typeof createUniforms>;

function createUniforms({ sprite, layout }: AtlasPixels, texture: Texture, planeWidth: number) {
  return {
    atlas: { value: texture },
    atlasSize: { value: new Vector2(layout.sheetWidth, layout.sheetHeight) },
    frameSize: { value: new Vector2(layout.frameWidth, layout.frameHeight) },
    gradientStep: { value: new Vector2(...gradientStep(layout.frameWidth, layout.frameHeight)) },
    planeSize: { value: new Vector2(planeWidth, PLANE_HEIGHT) },
    columns: { value: sprite.columns },
    cameraDistance: { value: CAMERA_Z },
    depthPivot: { value: DEPTH_PIVOT },
    colorGain: { value: COLOR_GAIN },
    opacityBoost: { value: OPACITY_BOOST },
    alphaClip: { value: ALPHA_CLIP },
    prepassRadius: { value: PREPASS_RADIUS },
    frameIndex: { value: 0 },
    depthAmount: { value: 0 },
    edgeScatter: { value: 0 },
    edgeTrim: { value: 0 },
    scatterBackBias: { value: 0 },
    scatterDepthBoost: { value: 0 },
    ambientWaveStrength: { value: 0 },
    opacity: { value: 0 },
    time: { value: 0 },
    colorMode: { value: 0 },
    cornerRadius: { value: 0 },
    inFront: { value: false },
    pointSize: { value: 0 },
    blendDepth: { value: 0 },
    edgeThreshold: { value: 0 },
    ambientWaveFrequency: { value: 0 },
    ambientWaveSpeed: { value: 0 },
    ambientWaveDepthInfluence: { value: 0 },
    ambientWaveLateral: { value: 0 },
  };
}

/** One project's points on the GPU. Owns its texture, and frees everything on dispose. */
export class PointCloud {
  readonly object = new Group();
  readonly planeWidth: number;
  readonly frames: number;
  readonly pointsAcross: number;
  private readonly uniforms: CloudUniforms;
  private readonly materials: ShaderMaterial[];
  private readonly geometryKey: string;

  constructor(atlas: AtlasPixels, private readonly texture: Texture) {
    const { frameWidth: width, frameHeight: height } = atlas.layout;
    this.frames = atlas.sprite.frames;
    this.pointsAcross = width;
    this.planeWidth = PLANE_HEIGHT * (width / height);
    this.uniforms = createUniforms(atlas, texture, this.planeWidth);
    this.geometryKey = `${width}x${height}`;
    const geometry = acquireGeometry(this.geometryKey, width, height);

    const depthPass = new ShaderMaterial({
      vertexShader,
      fragmentShader: depthPrepassFragmentShader,
      uniforms: this.uniforms,
      defines: { DEPTH_PREPASS: '' },
      colorWrite: false,
      blending: NoBlending,
    });
    const colorPass = new ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      blending: NormalBlending,
    });
    this.materials = [depthPass, colorPass];
    this.materials.forEach((material, order) => {
      const points = new Points(geometry, material);
      points.frustumCulled = false;
      points.renderOrder = order;
      this.object.add(points);
    });
  }

  update(frame: CloudFrame, fit: PointFit, settings: Settings): void {
    const u = this.uniforms;
    u.frameIndex.value = frame.frameIndex;
    u.depthAmount.value = frame.depthAmount;
    u.edgeScatter.value = frame.edgeScatter;
    u.edgeTrim.value = frame.edgeTrim;
    u.scatterBackBias.value = frame.scatterBackBias;
    u.scatterDepthBoost.value = frame.scatterDepthBoost;
    u.ambientWaveStrength.value = frame.ambientWaveStrength;
    u.opacity.value = frame.opacity;
    u.time.value = frame.time;
    u.colorMode.value = frame.colorMode;
    // The gaps between points are gone long before they are flat.
    u.colorGain.value = lerp(COLOR_GAIN, 1, Math.min(1, frame.picture * 3));
    // Points stop hiding their neighbours little by little, or the gaps would all close in one frame.
    u.prepassRadius.value = PREPASS_RADIUS * (1 - frame.picture);
    u.cornerRadius.value = frame.cornerRadius;
    u.pointSize.value = fit.size;
    u.blendDepth.value = fit.blendDepth;
    u.edgeThreshold.value = settings.edgeThreshold;
    u.ambientWaveFrequency.value = settings.ambientWaveFrequency;
    u.ambientWaveSpeed.value = settings.ambientWaveSpeed;
    u.ambientWaveDepthInfluence.value = settings.ambientWaveDepthInfluence;
    u.ambientWaveLateral.value = settings.ambientWaveLateral;
  }

  /** Draws over every other cloud, whatever their depths. */
  setInFront(inFront: boolean): void {
    this.uniforms.inFront.value = inFront;
    this.object.children.forEach((points, pass) => {
      points.renderOrder = pass + (inFront ? this.materials.length : 0);
    });
  }

  dispose(): void {
    this.materials.forEach((material) => material.dispose());
    releaseGeometry(this.geometryKey);
    this.texture.dispose();
  }
}
