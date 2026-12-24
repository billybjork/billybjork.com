import { readRgbdSprite, type RgbdSprite } from './sprites';
import { Thumbnail } from './thumbnail';

/** A project on the page, parsed once from the markup `clouds.html` renders. */
export interface Card {
  slug: string;
  item: HTMLElement;
  /** The box the cloud is drawn over, or the poster sits in. Leaves the stage for the body while it flies. */
  container: HTMLElement;
  stage: HTMLElement;
  heroSlot: HTMLElement;
  main: HTMLElement;
  details: HTMLElement;
  toolbar: HTMLElement;
  closeButton: HTMLButtonElement;
  link: HTMLAnchorElement;
  hlsUrl: string;
  /** Null for a project without point-cloud sprites: it shows its poster. */
  sprite: RgbdSprite | null;
  thumbnail: Thumbnail;
}

function readCard(item: HTMLElement): Card | null {
  const { slug } = item.dataset;
  const find = <T extends HTMLElement>(selector: string): T | null => item.querySelector<T>(selector);
  const container = find('.pc-thumbnail-container');
  const stage = find('.pc-stage');
  const heroSlot = find('.pc-hero-slot');
  const main = find('.pc-project-main');
  const details = find('.pc-project-details');
  const toolbar = find('.pc-stage-toolbar');
  const closeButton = find<HTMLButtonElement>('.pc-close-project');
  const link = find<HTMLAnchorElement>('.pc-card-link');
  if (!slug || !container || !stage || !heroSlot || !main || !details || !toolbar || !closeButton || !link) return null;

  return {
    slug,
    item,
    container,
    stage,
    heroSlot,
    main,
    details,
    toolbar,
    closeButton,
    link,
    hlsUrl: item.dataset.hlsUrl ?? '',
    sprite: readRgbdSprite(item.dataset.rgbd),
    thumbnail: new Thumbnail(container),
  };
}

export function readCards(root: ParentNode): Card[] {
  return Array.from(root.querySelectorAll<HTMLElement>('.pc-project[data-slug]'))
    .map(readCard)
    .filter((card): card is Card => card !== null);
}

/** For a card whose cloud cannot come. The markup keeps its poster in a `<noscript>`, so it downloads only here. */
export function showPoster({ container }: Card): void {
  const spare = container.querySelector('noscript');
  if (spare && !container.querySelector('.pc-poster')) spare.insertAdjacentHTML('afterend', spare.textContent ?? '');
}

/** A cloud may come after all, and it arrives on an empty card. */
export function hidePoster({ container }: Card): void {
  container.querySelector('.pc-poster')?.remove();
}
