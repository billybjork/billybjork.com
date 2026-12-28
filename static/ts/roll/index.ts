import '../project/styles.css';
import './styles.css';
import { isNextLookKey, showView } from '../core/homepage-view';
import { projectSlugFromPath } from '../core/project-path';
import { risen } from '../core/rise';
import { withShowDrafts } from '../core/show-drafts';
import { videoAllowedSound } from '../project/detail-runtime';
import { initProjectInteractions } from '../project/interactions';
import { swipeToClose } from '../project/swipe-close';
import { FlyingCaption, quadOf, textRect, underPicture, type Edge, type Point, type Quad } from './caption';
import { Detail } from './detail';
import type { Project } from './print';
import { RollScene, type FlyingSheet } from './scene';
import { Stack } from './stack';
import { Tray } from './tray';

/** The words follow the sheet in, and are there when it lands. */
const READ_DELAY_MS = 480;

function readProjects(links: HTMLAnchorElement[]): Project[] {
  return links.map((link) => {
    const { slug, date, poster, hlsUrl, aspect, rgbd } = link.dataset;
    const sprite = rgbd ? JSON.parse(rgbd) : null;
    return {
      slug: slug!,
      name: link.textContent!.trim(),
      date: date ?? '',
      poster: poster ?? '',
      hlsUrl: hlsUrl ?? '',
      aspect: Number(aspect),
      moving: sprite && {
        url: `${sprite.base_url}/${sprite.rgb_file}`,
        frames: sprite.frames,
        columns: sprite.columns,
        width: sprite.frame_width,
        height: sprite.frame_height,
      },
    };
  });
}

async function start(page: HTMLElement): Promise<void> {
  const find = <T extends HTMLElement>(selector: string): T => page.querySelector<T>(selector)!;
  const links = [...page.querySelectorAll<HTMLAnchorElement>('.roll-index a')];
  const projects = readProjects(links);
  const pile = find<HTMLButtonElement>('.roll-pile');
  const stack = new Stack(page, pile, ticket);
  let open: number | null = null;
  /** Until this clears, the URL is what remembers what was asked for: see `followUrl`. */
  let busy = true;
  /** The open project was picked from the torn sheets, and goes back there. */
  let fromTray = false;
  const indexList = find('.roll-index');

  const detail = new Detail(find('.roll-detail'), () => void closeProject(true));
  if (page.classList.contains('is-opening')) {
    open = projects.findIndex(({ slug }) => slug === projectSlugFromPath(location.pathname));
    document.body.classList.add('is-reading');
    indexList.inert = pile.inert = true;
    detail.adopt(projects[open]!);
  }
  // Hanging the roll holds the page up, so what is already in it is painted first.
  await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));

  const scene = new RollScene(find<HTMLCanvasElement>('.roll-canvas'), projects, {
    onOpen: (index) => void openProject(index, true),
    onPressed: (index) => detail.loader.prefetch(projects[index]!.slug, projects[index]!.hlsUrl),
    onEmpty: (empty) => {
      const words = find('.roll-empty');
      if (empty) words.hidden = false;
      else words.animate({ opacity: 0 }, { duration: 180 }).onfinish = () => { words.hidden = true; };
    },
    onVeil: (part) => page.style.setProperty('--veil', String(part)),
    onLetGo: (index) => stack.receive(index),
  }, open);
  scene.extendAbove(risen());
  const tray = new Tray({
    dialog: find<HTMLDialogElement>('.roll-tray'),
    pile,
    ticket,
    caption: detail.caption,
    onPick: (index) => void openProject(index, true),
  });

  swipeToClose({
    area: find('.roll-detail'),
    scroller: () => find('.roll-detail'),
    sheet: () => (busy ? null : detail.pullable),
    onClose: () => void closeProject(true),
  });

  function ticket(index: number): HTMLElement {
    const project = projects[index]!;
    const element = document.createElement('span');
    element.className = 'roll-ticket paper-sheet';
    // The same scatter each time, so a sheet does not shuffle when another lands on it.
    element.style.setProperty('--lean', `${((index * 37) % 13) - 6}deg`);
    const image = document.createElement('img');
    image.src = project.poster;
    image.alt = '';
    const name = document.createElement('span');
    name.className = 'roll-ticket-name';
    name.textContent = project.name;
    const date = document.createElement('span');
    date.className = 'roll-ticket-date';
    date.textContent = project.date;
    element.append(image, name, date);
    return element;
  }

  /** The title and date go with the sheet, between their places on the paper and on the page. */
  function flyCaption(hero: DOMRect): { follow(sheet: FlyingSheet): void; land(): void } {
    const { title, date, shift } = detail.caption;
    const pages = [title, date].map((element) => {
      if (!element.textContent) return new DOMRect(0, 0, 1, 1);
      const { x, y, width, height } = textRect(element);
      return new DOMRect(x, y + shift, width, height);
    });
    let caption: FlyingCaption | null = null;
    return {
      follow: ({ part, lines, picture, onScreen, onRoll, outline }) => {
        if (!caption) {
          caption = new FlyingCaption(page, lines.map(({ text, seen }, i) => (
            { text, ink: seen, like: [title, date][i]!, page: pages[i]! }
          )));
          detail.carry(true);
        }
        const under = picture.y + picture.height;
        const lowerEdge = (at: (x: number, y: number) => Point): Edge => (
          { from: at(picture.x, under), to: at(picture.x + picture.width, under) }
        );
        const [, , to, from] = quadOf(hero);
        const edge = { onRoll: lowerEdge(onRoll), now: lowerEdge(onScreen), page: { from, to } };
        caption.place(lines.map(({ x, y, width, height }, i): Quad => underPicture(
          [onRoll(x, y), onRoll(x + width, y), onRoll(x + width, y + height), onRoll(x, y + height)],
          quadOf(pages[i]!), part, edge
        )));
        caption.paper(outline());
      },
      land: () => {
        caption?.remove();
        detail.carry(false);
      },
    };
  }

  /** The torn sheets wind back on the roll, and it hangs whole again. */
  async function rewind(): Promise<void> {
    if (busy) return;
    busy = true;
    scene.landAll();
    await scene.rewind(stack.unstack());
    busy = false;
    followUrl();
  }

  async function openProject(index: number, push: boolean): Promise<void> {
    if (busy || open === index) return;
    busy = true;
    open = index;
    const project = projects[index]!;
    if (push) history.pushState(null, '', withShowDrafts(`/${encodeURIComponent(project.slug)}`));
    document.title = `Billy Bjork | ${project.name}`;
    document.body.classList.add('is-reading');
    indexList.inert = pile.inert = true;
    const target = detail.prepare(project, push && project.hlsUrl ? videoAllowedSound() : null);
    fromTray = tray.open;
    if (fromTray) {
      await tray.lift(index, target);
      detail.land(null);
      detail.read();
      tray.leave();
      void scene.fly(index, target, true);
    } else {
      const caption = flyCaption(target);
      const flight = scene.fly(index, target, true, caption.follow);
      detail.read(READ_DELAY_MS);
      const flew = await flight;
      detail.land(flew ? scene.still(index) : null);
      caption.land();
      if (!flew) await detail.fade(true);
    }
    scene.pause();
    busy = false;
    followUrl();
  }

  async function closeProject(push: boolean): Promise<void> {
    if (open === null) return;
    if (push) history.pushState(null, '', withShowDrafts('/'));
    // Asked while it is still opening, it closes once it has: the URL is read again then.
    if (busy) return;
    busy = true;
    const index = open;
    open = null;
    document.title = 'Billy Bjork';
    const { rect, still } = detail.leave();
    const caption = flyCaption(rect);
    const flight = scene.fly(index, rect, false, caption.follow, still);
    if (fromTray) {
      const landing = tray.land(stack.torn, index, rect, still);
      detail.clear();
      await landing;
      document.body.classList.remove('is-reading');
    } else {
      // The scene draws first in a frame, so its sheet is under the page's picture before that goes.
      await new Promise(requestAnimationFrame);
      detail.release();
      document.body.classList.remove('is-reading');
      if (!(await flight)) await detail.fade(false);
      caption.land();
      detail.clear();
    }
    indexList.inert = pile.inert = false;
    busy = false;
    followUrl();
  }

  /** The URL says what is open. */
  function followUrl(): void {
    const slug = projectSlugFromPath(location.pathname);
    const wanted = projects.findIndex((project) => project.slug === slug);
    if (wanted === (open ?? -1)) return;
    if (open !== null) void closeProject(false);
    else void openProject(wanted, false);
  }

  links.forEach((link, index) => {
    link.addEventListener('focus', () => scene.bring(index));
    link.addEventListener('click', (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey) return;
      event.preventDefault();
      void openProject(index, true);
    });
  });

  pile.addEventListener('click', () => {
    if (busy) return;
    scene.landAll();
    tray.spread(stack.torn);
  });
  find('.roll-rewind').addEventListener('click', () => void rewind());

  window.addEventListener('popstate', followUrl);
  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || tray.open) return;
    if (open !== null) {
      if (event.key === 'Escape') void closeProject(true);
      return;
    }
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
    if (step) scene.bring(Math.max(scene.paper.first, Math.min(projects.length - 1, scene.current + step)));
    else if (event.key === 'Enter' && document.activeElement === document.body) void openProject(scene.current, true);
    else if (isNextLookKey(event) && !busy) showView('clouds');
    else if (event.key === 'Backspace' || event.key === 'Delete') scene.tearCurrent();
    else return;
    event.preventDefault();
  });

  if (open !== null) page.classList.add('is-hung');
  page.classList.remove('is-opening');
  void scene.hang().then(() => page.classList.add('is-hung'));
  busy = false;
  followUrl();
}

const page = document.querySelector<HTMLElement>('.roll-page')!;
initProjectInteractions();
start(page).catch((error: unknown) => {
  // The clouds page has posters to show without WebGL.
  console.error('The roll did not start:', error);
  showView('clouds');
});
