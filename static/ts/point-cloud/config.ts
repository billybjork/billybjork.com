/** What the controls panel can change. "Edge" values apply far from the viewport's centre, "center" ones at it. */
export interface Settings {
  /** Points per texel of the reference frame along each axis; 1 is one point per texel. */
  pointDensity: number;
  pointSize: number;
  depthAmount: number;
  depthAmountCenter: number;
  tiltRange: number;
  mouseParallax: number;
  edgeScatter: number;
  edgeScatterCenter: number;
  edgeThreshold: number;
  opacity: number;
  opacityEdge: number;
  /** Below 1 widens the coherent zone around the centre, above 1 narrows it. */
  transitionCurve: number;
  ambientWaveStrength: number;
  ambientWaveFrequency: number;
  ambientWaveSpeed: number;
  ambientWaveDepthInfluence: number;
  ambientWaveLateral: number;
}

export const DEFAULT_SETTINGS: Readonly<Settings> = {
  pointDensity: 0.4,
  pointSize: 1.5,
  depthAmount: 60,
  depthAmountCenter: 5,
  tiltRange: 25,
  mouseParallax: 8,
  edgeScatter: 1,
  edgeScatterCenter: 0,
  edgeThreshold: 0.2,
  opacity: 1,
  opacityEdge: 0.85,
  transitionCurve: 1.5,
  ambientWaveStrength: 0.49,
  ambientWaveFrequency: 9.5,
  ambientWaveSpeed: 0.85,
  ambientWaveDepthInfluence: 0.25,
  ambientWaveLateral: 0.65,
};

/** The same cloud, holding still: flat, whole, and with nothing that follows scroll, pointer or time. */
export function withoutMotion(settings: Settings): Settings {
  return {
    ...settings,
    tiltRange: 0,
    mouseParallax: 0,
    edgeScatter: 0,
    edgeScatterCenter: 0,
    depthAmount: settings.depthAmountCenter,
    ambientWaveStrength: 0,
    opacityEdge: settings.opacity,
  };
}

/** What the points show: the picture, its depth, or which way each surface faces. The `1` key goes through them. */
export const COLOR_MODES = ['original', 'depth', 'normal'] as const;

export const CAMERA_FOV = 50;
export const CAMERA_Z = 100;
export const PLANE_HEIGHT = 45;
/** The share of its card a cloud fills, leaving room for depth and scatter. */
export const CLOUD_FILL_FACTOR = 0.96;
export const MAX_PIXEL_RATIO = 2;
