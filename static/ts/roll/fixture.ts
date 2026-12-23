import {
  BackSide, BoxGeometry, BufferAttribute, Color, CurvePath, CylinderGeometry, DoubleSide, Group, LatheGeometry, LineCurve3,
  Mesh, MeshBasicMaterial, MeshStandardMaterial, PMREMGenerator, QuadraticBezierCurve3, RingGeometry, Scene,
  TubeGeometry, Vector2, Vector3, type Texture, type WebGLRenderer,
} from 'three';
import { CORE_RADIUS } from './layout';
import { boardTexture } from './textures';

const BORE = CORE_RADIUS - 0.011;
const ROD = 0.04;
/** The tube hangs on the rod, so the rod is at the top of its bore. */
const ROD_HEIGHT = BORE - ROD;

/** The cardboard the paper is wound on. Its axis is x. */
export function tube(): Group {
  const group = new Group();
  const map = boardTexture();
  const outside = new Mesh(
    new CylinderGeometry(CORE_RADIUS, CORE_RADIUS, 1.012, 64, 1, true),
    new MeshStandardMaterial({ map, roughness: 0.9 })
  );
  const bore = new CylinderGeometry(BORE, BORE, 1.012, 64, 12, true);
  const along = bore.getAttribute('position');
  const shade = new Float32Array(along.count * 3);
  for (let i = 0; i < along.count; i += 1) {
    // Little light gets far into a tube.
    const depth = 0.506 - Math.abs(along.getY(i));
    shade.fill(0.1 + 0.75 * Math.exp(-depth / 0.12), i * 3, i * 3 + 3);
  }
  bore.setAttribute('color', new BufferAttribute(shade, 3));
  const inside = new Mesh(bore, new MeshStandardMaterial({ map, roughness: 0.9, side: BackSide, vertexColors: true }));
  outside.rotation.z = Math.PI / 2;
  inside.rotation.z = Math.PI / 2;
  outside.castShadow = true;
  const rims = [-0.506, 0.506].map((x) => {
    const rim = new Mesh(
      new RingGeometry(BORE, CORE_RADIUS, 64, 1),
      new MeshStandardMaterial({ color: '#c3a47c', roughness: 0.95, side: DoubleSide })
    );
    rim.rotation.y = Math.PI / 2;
    rim.position.x = x;
    return rim;
  });
  [outside, inside, ...rims].forEach((mesh) => {
    mesh.receiveShadow = true;
    group.add(mesh);
  });
  return group;
}

/** A bent steel rod, from a plate on the wall `behind` the roll, which is turned by `turn`. */
export function holder(turn: number, behind: number): Group {
  const group = new Group();
  const steel = new MeshStandardMaterial({ color: '#c9c5be', metalness: 1, roughness: 0.3 });
  const left = -0.63;
  const wallward = (behind + left * Math.sin(turn)) / Math.cos(turn);
  const bend = 0.09;
  const path = new CurvePath<Vector3>();
  const at = (x: number, z: number): Vector3 => new Vector3(x, ROD_HEIGHT, z);
  path.add(new LineCurve3(at(left, wallward), at(left, -bend)));
  path.add(new QuadraticBezierCurve3(at(left, -bend), at(left, 0), at(left + bend, 0)));
  path.add(new LineCurve3(at(left + bend, 0), at(0.55, 0)));
  const rod = new Mesh(new TubeGeometry(path, 90, ROD, 28), steel);
  // A turned stop on the end, its corners rounded.
  const stop = new Mesh(new LatheGeometry([
    [0, 0.034], [0.03, 0.034], [0.042, 0.032], [0.048, 0.027], [0.05, 0.02], [0.05, 0.004], [0.047, -0.001], [0.038, -0.002],
  ].map(([radius, along]) => new Vector2(radius, along)), 48), steel);
  stop.material.side = DoubleSide;
  stop.rotation.z = -Math.PI / 2;
  stop.position.set(0.55, ROD_HEIGHT, 0);
  const plate = new Mesh(new CylinderGeometry(0.115, 0.125, 0.025, 48), steel);
  plate.position.copy(at(left, wallward));
  plate.rotation.set(Math.PI / 2, 0, turn);
  // Steel shows the room, not the shadows on it.
  [rod, stop, plate].forEach((mesh) => {
    mesh.castShadow = true;
    group.add(mesh);
  });
  return group;
}

/** The room the roll hangs in: dim, with a window up to the left and a pale wall to the right. */
export function roomLight(renderer: WebGLRenderer): Texture {
  const room = new Scene();
  const glow = (level: number, tint: string, size: [number, number, number], at: [number, number, number], side: typeof BackSide | typeof DoubleSide = DoubleSide): void => {
    const mesh = new Mesh(new BoxGeometry(...size), new MeshBasicMaterial({ color: new Color(tint).multiplyScalar(level), side }));
    mesh.position.set(...at);
    room.add(mesh);
  };
  glow(0.16, '#fff8f0', [20, 12, 20], [0, 0, 0], BackSide);
  glow(0.5, '#fffaf4', [18, 0.1, 18], [0, 5.8, 0]);
  glow(0.05, '#ffeedd', [18, 0.1, 18], [0, -5.8, 0]);
  glow(7, '#f4f7ff', [0.1, 5, 4], [-8, 3, 4]);
  glow(3.2, '#fff9f1', [4, 5, 0.1], [-3, 2.5, 9]);
  glow(5, '#fffaf4', [0.1, 6, 5], [9, 0.5, 3]);
  const generator = new PMREMGenerator(renderer);
  const { texture } = generator.fromScene(room, 0.02);
  generator.dispose();
  room.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    object.geometry.dispose();
    object.material.dispose();
  });
  return texture;
}
