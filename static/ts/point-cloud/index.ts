import '../project/styles.css';
import './styles.css';
import { registerHomepageRuntime } from '../core/runtime-registry';
import { initProjectInteractions } from '../project/interactions';
import { settingsForDevice } from './config';
import { initControls } from './controls';
import { PointCloudScene } from './scene';
import { initStats } from './stats';

const settings = settingsForDevice();
const listScene = document.getElementById('pc-list-scene')!;
const canvas = document.getElementById('shared-depth-canvas') as HTMLCanvasElement;
const panel = document.getElementById('controls-panel');

const scene = new PointCloudScene(listScene, settings);
initProjectInteractions();
if (panel) {
  initControls(panel, settings, () => scene.applySettings());
}
registerHomepageRuntime(scene.projects);
scene.init(canvas);
if (new URLSearchParams(window.location.search).get('stats') === '1') initStats(scene, settings);
