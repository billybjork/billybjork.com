import '../project/styles.css';
import './styles.css';
import { registerHomepageRuntime } from '../core/runtime-registry';
import { initProjectInteractions } from '../project/interactions';
import { DEFAULT_SETTINGS } from './config';
import { initControls } from './controls';
import { PointCloudScene } from './scene';

const settings = { ...DEFAULT_SETTINGS };
const listScene = document.getElementById('pc-list-scene')!;
const canvas = document.getElementById('shared-depth-canvas') as HTMLCanvasElement;
const panel = document.getElementById('controls-panel');

const showTitles = (shown: boolean): void => {
  listScene.classList.toggle('pc-show-titles', shown);
};
const titlesShown = new URLSearchParams(window.location.search).get('titles') === '1';
showTitles(titlesShown);

const scene = new PointCloudScene(listScene, settings);
initProjectInteractions();
if (panel) {
  initControls(panel, settings, {
    onChange: () => scene.applySettings(),
    titles: { shown: titlesShown, show: showTitles },
  });
}
registerHomepageRuntime(scene.projects);
scene.init(canvas);
