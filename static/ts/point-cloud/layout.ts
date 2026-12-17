/** Past the stylesheet's smooth scrolling. */
export function jumpTo(top: number): void {
  window.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
}

function isOnScreen({ top, bottom, height }: DOMRect): boolean {
  return height > 0 && bottom > 0 && top < window.innerHeight;
}

/**
 * Holds whichever elements are on screen exactly where they are, out of the
 * layout, so the page around them can change and scroll without moving them.
 * Returns what puts them back.
 */
export function pinOnScreen(elements: Iterable<HTMLElement>): () => void {
  const pinned = [...elements]
    .map((element) => ({ element, rect: element.getBoundingClientRect() }))
    .filter(({ rect }) => isOnScreen(rect));
  pinned.forEach(({ element, rect }) => {
    element.classList.add('pc-pinned');
    Object.assign(element.style, {
      left: `${rect.left}px`,
      top: `${rect.top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
    });
  });
  return () => {
    pinned.splice(0).forEach(({ element }) => {
      element.classList.remove('pc-pinned');
      ['left', 'top', 'width', 'height'].forEach((property) => element.style.removeProperty(property));
    });
  };
}
