import '../project/styles.css';
import './styles.css';
import { rise } from '../core/rise';
import { videoAllowedSound } from '../project/detail-runtime';
import { initProjectInteractions } from '../project/interactions';
import { swipeToClose } from '../project/swipe-close';
import { FlyingCaption, quadOf, textRect, underPicture, type Edge, type Point, type Quad } from './caption';
import { Detail } from './detail';
import type { Project } from './print';
import { RollScene, type FlyingSheet } from './scene';
import { Tray } from './tray';

/** The words follow the sheet in, and are there when it lands. */
const READ_DELAY_MS = 480;
const REWIND_MS = 480;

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

function start(page: HTMLElement): void {
  const find = <T extends HTMLElement>(selector: string): T => page.querySelector<T>(selector)!;
  const links = [...page.querySelectorAll<HTMLAnchorElement>('.roll-index a')];
  const projects = readProjects(links);
  const pile = find<HTMLButtonElement>('.roll-pile');
  const pileSheets = find('.roll-pile-sheets');
  const torn: number[] = [];
  let open: number | null = null;
  let busy = false;
  /** The open project was picked from the torn sheets, and goes back there. */
  let fromTray = false;
  const indexList = find('.roll-index');

  const scene = new RollScene(find<HTMLCanvasElement>('.roll-canvas'), projects, {
    onOpen: (index) => void openProject(index, true),
    onPressed: (index) => detail.loader.prefetch(projects[index]!.slug, projects[index]!.hlsUrl),
    onEmpty: (empty) => {
      find('.roll-empty').hidden = !empty;
    },
    onTorn: (indexes) => {
      torn.push(...indexes);
      showPile();
    },
  });
  scene.extendAbove(rise());
  const detail = new Detail(find('.roll-detail'), () => void closeProject(true));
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

  function showPile(): void {
    pile.hidden = torn.length === 0;
    pileSheets.replaceChildren(...torn.slice(-4).map(ticket));
    pile.setAttribute('aria-label', torn.length === 1 ? 'See the sheet you tore off' : `See the ${torn.length} sheets you tore off`);
  }

  /** The torn sheets go back up to the roll, and it hangs whole again. */
  async function rewind(): Promise<void> {
    if (busy) return;
    busy = true;
    if (!pile.hidden && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const box = pile.getBoundingClientRect();
      const x = window.innerWidth / 2 - (box.left + box.width / 2);
      const y = window.innerHeight * 0.2 - (box.top + box.height / 2);
      await pile.animate(
        { transform: ['none', `translate(${x}px, ${y}px) scale(0.5) rotate(-200deg)`], opacity: [1, 1, 0] },
        { duration: REWIND_MS, easing: 'cubic-bezier(0.5, 0, 0.3, 1)' }
      ).finished;
    }
    torn.length = 0;
    showPile();
    scene.reset();
    busy = false;
    followUrl();
  }

  async function openProject(index: number, push: boolean): Promise<void> {
    if (busy || open === index) return;
    busy = true;
    open = index;
    const project = projects[index]!;
    if (push) history.pushState(null, '', `#${project.slug}`);
    document.title = `Billy Bjork | ${project.name}`;
    document.body.classList.add('is-reading');
    indexList.inert = true;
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
    if (push) history.pushState(null, '', location.pathname);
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
      const landing = tray.land(torn, index, rect, still);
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
    indexList.inert = false;
    busy = false;
    followUrl();
  }

  /** The URL says what is open. */
  function followUrl(): void {
    const slug = decodeURIComponent(location.hash.slice(1));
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

  pile.addEventListener('click', () => tray.spread(torn));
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
    else if (event.key === 'Backspace' || event.key === 'Delete') scene.tearCurrent();
    else return;
    event.preventDefault();
  });

  followUrl();
  if (open !== null) page.classList.add('is-hung');
  void scene.hang().then(() => page.classList.add('is-hung'));
}

const page = document.querySelector<HTMLElement>('.roll-page')!;
initProjectInteractions();
try {
  start(page);
  page.classList.add('is-ready');
} catch (error) {
  // Without WebGL the list of links is the page.
  console.error('The roll did not start:', error);
  page.classList.add('is-plain');
}
