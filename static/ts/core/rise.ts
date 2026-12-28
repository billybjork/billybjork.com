/** More than any iPhone's status bar. */
const RISE_PIXELS = 80;

/**
 * iPhone Safari draws a page behind its status bar only where the document has
 * been scrolled past: nothing above its top, and no fixed layer. So the
 * document is made `--rise` taller and held scrolled by that much, and the page
 * draws on up into it (`html.is-risen`). For a page whose document never scrolls.
 * The page runs this inline, ahead of its first paint: see `rise-inline.ts`.
 */
export function rise(): void {
  if (!CSS.supports('-webkit-touch-callout', 'none')) return;
  const { documentElement } = document;
  documentElement.style.setProperty('--rise', `${RISE_PIXELS}px`);
  documentElement.classList.add('is-risen');
  const hold = (): void => {
    // A pinched page pans where the fingers take it.
    if ((window.visualViewport?.scale ?? 1) > 1.01) return;
    if (window.scrollY !== RISE_PIXELS) window.scrollTo({ top: RISE_PIXELS, behavior: 'instant' });
  };
  history.scrollRestoration = 'manual';
  hold();
  ['scroll', 'resize', 'pageshow', 'load'].forEach((type) => window.addEventListener(type, hold));
}

/** The pixels the page rose by: none on any other browser. */
export function risen(): number {
  return parseFloat(document.documentElement.style.getPropertyValue('--rise')) || 0;
}
