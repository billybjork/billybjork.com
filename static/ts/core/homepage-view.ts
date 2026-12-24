import { isEditingActive } from './edit-state';

/** The homepage is the roll. `clouds` is an easter egg: the same projects as point clouds, on a page of their own. */
const PARAM = 'view';
const CLOUDS = 'clouds';

/** This page's URL in the other view. */
export function urlInView(view: 'roll' | 'clouds', href = window.location.href): string {
  const url = new URL(href);
  if (view === 'clouds') url.searchParams.set(PARAM, CLOUDS);
  else url.searchParams.delete(PARAM);
  return url.toString();
}

/** Takes a URL on this site into whichever view the page is in. */
export function inThisView(url: string): string {
  const here = new URLSearchParams(window.location.search).get(PARAM);
  return here === CLOUDS ? urlInView('clouds', url) : url;
}

/** Leaves the back button where it was: a change of view is not a step to go back over. */
export function showView(view: 'roll' | 'clouds'): void {
  window.location.replace(urlInView(view));
}

/** `1` goes to the next look. Not while typing: the header's dialogs take digits too. */
export function isNextLookKey(event: KeyboardEvent): boolean {
  if (event.key !== '1' || event.repeat || event.metaKey || event.ctrlKey || event.altKey || isEditingActive()) return false;
  return !(event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]'));
}
