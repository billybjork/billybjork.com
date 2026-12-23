/** Moves focus for the keyboard and screen readers, without a ring for someone who did not ask where it went. */
export function focusQuietly(element: HTMLElement): void {
  hushFocus(element);
  element.focus({ preventScroll: true });
}

/** The same for focus the browser is about to move, or to put back. */
export function hushFocus(element: HTMLElement): void {
  element.classList.add('quiet-focus');
  element.addEventListener('blur', () => element.classList.remove('quiet-focus'), { once: true });
}
