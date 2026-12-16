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
  /** 0 soft, 1 circle, 2 square. */
  pointShape: number;
  sizeAttenuation: boolean;
  depthSizing: number;
  depthOpacity: boolean;
  ambientWaveStrength: number;
  ambientWaveFrequency: number;
  ambientWaveSpeed: number;
  ambientWaveDepthInfluence: number;
  ambientWaveLateral: number;
  dofEnable: boolean;
  dofFocal: number;
  dofStrength: number;
  /** 0 original, 1 depth, 2 normal, 3 blend. */
  colorMode: number;
  showDepth: boolean;
  showEdges: boolean;
  showDensity: boolean;
}

export const DEFAULT_SETTINGS: Readonly<Settings> = {
  pointDensity: 0.5,
  pointSize: 2,
  depthAmount: 25,
  depthAmountCenter: 8,
  tiltRange: 20,
  mouseParallax: 12,
  edgeScatter: 0.8,
  edgeScatterCenter: 0,
  edgeThreshold: 0.15,
  opacity: 1,
  opacityEdge: 0.85,
  transitionCurve: 0.6,
  pointShape: 0,
  sizeAttenuation: true,
  depthSizing: 1.2,
  depthOpacity: false,
  ambientWaveStrength: 0.22,
  ambientWaveFrequency: 13,
  ambientWaveSpeed: 0.7,
  ambientWaveDepthInfluence: 0.085,
  ambientWaveLateral: 0.25,
  dofEnable: false,
  dofFocal: 0.5,
  dofStrength: 1,
  colorMode: 0,
  showDepth: false,
  showEdges: false,
  showDensity: false,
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

export const CAMERA_FOV = 50;
export const CAMERA_Z = 100;
export const PLANE_HEIGHT = 45;
/** The share of its card a cloud fills, leaving room for depth and scatter. */
export const CLOUD_FILL_FACTOR = 0.96;
export const MAX_PIXEL_RATIO = 2;
