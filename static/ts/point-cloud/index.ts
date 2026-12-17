import '../project/styles.css';
import './styles.css';
import { registerHomepageRuntime } from '../core/runtime-registry';
import { initProjectInteractions } from '../project/interactions';
import { PointCloudScene } from './scene';

const scene = new PointCloudScene(document.getElementById('pc-list-scene')!);
initProjectInteractions();
registerHomepageRuntime(scene.projects);
scene.init(document.getElementById('shared-depth-canvas') as HTMLCanvasElement);
