import {
  BufferAttribute,
  BufferGeometry,
  Group,
  NoBlending,
  NormalBlending,
  Points,
  ShaderMaterial,
  Vector2,
} from 'three';
import { disposeAtlas, type Atlas } from './atlas';
import { CAMERA_Z, PLANE_HEIGHT, type Settings } from './config';
import { depthPrepassFragmentShader, fragmentShader, vertexShader } from './shaders';
import { pointStride, REFERENCE_FRAME_WIDTH } from './sprites';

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
export function pointUvs(frameWidth: number, frameHeight: number, stride: number): Float32Array {
  const across = Math.ceil(frameWidth / stride);
  const down = Math.ceil(frameHeight / stride);
  const uvs = new Float32Array(across * down * 2);
  let index = 0;
  for (let y = 0; y < down; y += 1) {
    for (let x = 0; x < across; x += 1) {
      uvs[index++] = (x * stride + 0.5) / frameWidth;
      uvs[index++] = (y * stride + 0.5) / frameHeight;
    }
  }
  return uvs;
}

function acquireGeometry(key: string, frameWidth: number, frameHeight: number, stride: number): BufferGeometry {
  let shared = sharedGeometries.get(key);
  if (!shared) {
    const uvs = new BufferAttribute(pointUvs(frameWidth, frameHeight, stride), 2);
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

/** What a thumbnail's motion decides each frame, on top of the settings. */
export interface CloudFrame {
  frameIndex: number;
  depthAmount: number;
  edgeScatter: number;
  scatterBackBias: number;
  scatterDepthBoost: number;
  ambientWaveStrength: number;
  opacity: number;
  time: number;
}

type CloudUniforms = ReturnType<typeof createUniforms>;

function createUniforms({ sprite, resolution, rgb, depth }: Atlas, planeWidth: number) {
  const aspectRatio = resolution.frame_width / resolution.frame_height;
  return {
    rgbAtlas: { value: rgb },
    depthAtlas: { value: depth },
    atlasSize: { value: new Vector2(resolution.sheet_width, resolution.sheet_height) },
    frameSize: { value: new Vector2(resolution.frame_width, resolution.frame_height) },
    // In reference texels, not this atlas's, so the edges that scatter are the same from either.
    gradientStep: { value: new Vector2(1 / REFERENCE_FRAME_WIDTH, aspectRatio / REFERENCE_FRAME_WIDTH) },
    planeSize: { value: new Vector2(planeWidth, PLANE_HEIGHT) },
    columns: { value: sprite.columns },
    attenuationBase: { value: CAMERA_Z / 100 },
    colorGain: { value: COLOR_GAIN },
    opacityBoost: { value: OPACITY_BOOST },
    alphaClip: { value: ALPHA_CLIP },
    prepassRadius: { value: PREPASS_RADIUS },
    frameIndex: { value: 0 },
    depthAmount: { value: 0 },
    edgeScatter: { value: 0 },
    scatterBackBias: { value: 0 },
    scatterDepthBoost: { value: 0 },
    ambientWaveStrength: { value: 0 },
    opacity: { value: 0 },
    time: { value: 0 },
    pointSize: { value: 0 },
    depthSizing: { value: 0 },
    sizeAttenuation: { value: true },
    edgeThreshold: { value: 0 },
    ambientWaveFrequency: { value: 0 },
    ambientWaveSpeed: { value: 0 },
    ambientWaveDepthInfluence: { value: 0 },
    ambientWaveLateral: { value: 0 },
    depthOpacity: { value: false },
    pointShape: { value: 0 },
    colorMode: { value: 0 },
    showDepth: { value: false },
    showEdges: { value: false },
    showDensity: { value: false },
    dofEnable: { value: false },
    dofFocal: { value: 0 },
    dofStrength: { value: 0 },
  };
}

/** One project's points on the GPU. Owns its atlas, and frees everything on dispose. */
export class PointCloud {
  readonly object = new Group();
  readonly planeWidth: number;
  private readonly uniforms: CloudUniforms;
  private readonly materials: ShaderMaterial[];
  private readonly points: Points<BufferGeometry, ShaderMaterial>[];
  private geometryKey = '';

  constructor(readonly atlas: Atlas, density: number) {
    const { frame_width: width, frame_height: height } = atlas.resolution;
    this.planeWidth = PLANE_HEIGHT * (width / height);
    this.uniforms = createUniforms(atlas, this.planeWidth);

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
    this.points = this.materials.map((material) => new Points(new BufferGeometry(), material));
    this.points.forEach((points, order) => {
      points.frustumCulled = false;
      points.renderOrder = order;
      this.object.add(points);
    });
    this.setDensity(density);
  }

  setDensity(density: number): void {
    const { frame_width: width, frame_height: height } = this.atlas.resolution;
    const stride = pointStride(width, density);
    const key = `${width}x${height}@${stride}`;
    if (key === this.geometryKey) return;

    const geometry = acquireGeometry(key, width, height, stride);
    this.points.forEach((points) => {
      points.geometry = geometry;
    });
    releaseGeometry(this.geometryKey);
    this.geometryKey = key;
  }

  update(frame: CloudFrame, settings: Settings): void {
    const u = this.uniforms;
    u.frameIndex.value = frame.frameIndex;
    u.depthAmount.value = frame.depthAmount;
    u.edgeScatter.value = frame.edgeScatter;
    u.scatterBackBias.value = frame.scatterBackBias;
    u.scatterDepthBoost.value = frame.scatterDepthBoost;
    u.ambientWaveStrength.value = frame.ambientWaveStrength;
    u.opacity.value = frame.opacity;
    u.time.value = frame.time;
    u.pointSize.value = settings.pointSize;
    u.depthSizing.value = settings.depthSizing;
    u.sizeAttenuation.value = settings.sizeAttenuation;
    u.edgeThreshold.value = settings.edgeThreshold;
    u.ambientWaveFrequency.value = settings.ambientWaveFrequency;
    u.ambientWaveSpeed.value = settings.ambientWaveSpeed;
    u.ambientWaveDepthInfluence.value = settings.ambientWaveDepthInfluence;
    u.ambientWaveLateral.value = settings.ambientWaveLateral;
    u.depthOpacity.value = settings.depthOpacity;
    u.pointShape.value = settings.pointShape;
    u.colorMode.value = settings.colorMode;
    u.showDepth.value = settings.showDepth;
    u.showEdges.value = settings.showEdges;
    u.showDensity.value = settings.showDensity;
    u.dofEnable.value = settings.dofEnable;
    u.dofFocal.value = settings.dofFocal;
    u.dofStrength.value = settings.dofStrength;
  }

  dispose(): void {
    this.materials.forEach((material) => material.dispose());
    releaseGeometry(this.geometryKey);
    this.geometryKey = '';
    disposeAtlas(this.atlas);
  }
}
