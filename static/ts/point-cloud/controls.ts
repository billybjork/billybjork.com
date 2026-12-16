import type { Settings } from './config';

/** Dragging a slider rebuilds geometry and may fetch another atlas, so let it rest first. */
const APPLY_DELAY_MS = 120;

/**
 * The tuning panel. Each input names its setting in `data-setting`, starts from
 * that setting's value, and shows it in the label's `<output>`.
 */
export function initControls(panel: HTMLElement, settings: Settings, onChange: () => void): void {
  const inputs = Array.from(panel.querySelectorAll<HTMLInputElement>('[data-setting]'));
  const values = settings as unknown as Record<string, number>;

  const show = (input: HTMLInputElement): void => {
    const value = values[input.dataset.setting!]!;
    input.value = String(value);
    const output = input.closest('label')?.querySelector('output');
    if (output) output.textContent = value.toFixed(Number(input.dataset.digits ?? 0));
  };
  inputs.forEach(show);

  let applyTimer: number | undefined;
  inputs.forEach((input) => input.addEventListener('input', () => {
    values[input.dataset.setting!] = Number(input.value);
    show(input);
    window.clearTimeout(applyTimer);
    applyTimer = window.setTimeout(onChange, APPLY_DELAY_MS);
  }));

  const toggle = panel.querySelector<HTMLButtonElement>('#controls-toggle');
  toggle?.addEventListener('click', () => {
    const collapsed = panel.classList.toggle('collapsed');
    toggle.textContent = collapsed ? '☰' : '×';
    toggle.title = collapsed ? 'Show controls' : 'Hide controls';
  });

  const copy = panel.querySelector<HTMLButtonElement>('#controls-copy');
  copy?.addEventListener('click', () => {
    const json = JSON.stringify(settings, null, 2);
    navigator.clipboard.writeText(json).then(
      () => { copy.textContent = 'Copied'; },
      () => { copy.textContent = 'Copy failed'; }
    );
    window.setTimeout(() => { copy.textContent = 'Copy settings'; }, 1500);
  });
}
