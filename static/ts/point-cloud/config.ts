/** How the clouds look and move. "Edge" values apply far from the viewport's centre, "center" ones at it. */
export interface Settings {
  /** Points per texel of the reference frame along each axis; 1 is one point per texel. */
  readonly pointDensity: number;
  /** In units of POINT_SIZE_UNIT_PX, whatever the card's size. Unused where `pointOverlap` is set. */
  readonly pointSize: number;
  /** Above 0, each point is this many times as wide as the gap to the next, so a small card keeps its texture. */
  readonly pointOverlap: number;
  /** Points this close in depth blend instead of hiding each other. Above 0, smooth surfaces show no contours. */
  readonly blendDepth: number;
  readonly maxPixelRatio: number;
  readonly depthAmount: number;
  readonly depthAmountCenter: number;
  readonly tiltRange: number;
  readonly mouseParallax: number;
  readonly edgeScatter: number;
  readonly edgeScatterCenter: number;
  readonly edgeThreshold: number;
  readonly opacity: number;
  readonly opacityEdge: number;
  /** Below 1 widens the coherent zone around the centre, above 1 narrows it. */
  readonly transitionCurve: number;
  readonly ambientWaveStrength: number;
  readonly ambientWaveFrequency: number;
  readonly ambientWaveSpeed: number;
  readonly ambientWaveDepthInfluence: number;
  readonly ambientWaveLateral: number;
}

const DEFAULT_SETTINGS: Settings = {
  pointDensity: 0.4,
  pointSize: 1.5,
  pointOverlap: 0,
  blendDepth: 0,
  maxPixelRatio: 2,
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

/**
 * On a phone a card is half as wide, so it gets half the points each way. They
 * come out the size they are on a desktop, at a quarter of the work.
 */
const PHONE_SETTINGS: Partial<Settings> = {
  pointDensity: 0.25,
  pointOverlap: 1.4,
  blendDepth: 3,
  maxPixelRatio: 3,
};
const PHONE_SCREEN_WIDTH = 640;

export function settingsForDevice(): Settings {
  const { width, height } = window.screen;
  const phone = window.matchMedia('(pointer: coarse)').matches && Math.min(width, height) <= PHONE_SCREEN_WIDTH;
  return { ...DEFAULT_SETTINGS, ...(phone ? PHONE_SETTINGS : {}) };
}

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
/** Canvas pixels across for a `pointSize` of 1, at the plane the clouds sit on. */
export const POINT_SIZE_UNIT_PX = 3;
/** The share of its card a cloud fills, leaving room for depth and scatter. */
export const CLOUD_FILL_FACTOR = 0.96;
/** Points this many times as wide as the gap to the next close up into a picture. */
export const PICTURE_POINT_OVERLAP = 1.8;
/** The hero slot's `border-radius`, which the cloud takes on as it becomes the player. */
export const PLAYER_CORNER_RADIUS_PX = 8;
/**
 * How far the canvas reaches past the viewport, above and below. The browser
 * scrolls ahead of the script, and this is how far ahead it can get before an
 * undrawn part shows.
 */
export const CANVAS_OVERSCAN_PX = 320;
