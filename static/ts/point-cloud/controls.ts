import type { Settings } from './config';

/** Dragging a slider rebuilds geometry and may fetch another atlas, so let it rest first. */
const APPLY_DELAY_MS = 120;

type SettingInput = HTMLInputElement | HTMLSelectElement;

function isCheckbox(input: SettingInput): input is HTMLInputElement {
  return input instanceof HTMLInputElement && input.type === 'checkbox';
}

/**
 * The tuning panel. Each input names its setting in `data-setting`, starts from
 * that setting's value, and shows it in the label's `<output>`.
 */
export function initControls(
  panel: HTMLElement,
  settings: Settings,
  options: { onChange: () => void; titles: { shown: boolean; show: (shown: boolean) => void } }
): void {
  const inputs = Array.from(panel.querySelectorAll<SettingInput>('[data-setting]'));
  const values = settings as unknown as Record<string, number | boolean>;

  const show = (input: SettingInput): void => {
    const value = values[input.dataset.setting!]!;
    if (isCheckbox(input)) {
      input.checked = value === true;
      return;
    }
    input.value = String(value);
    const output = input.closest('label')?.querySelector('output');
    if (output) output.textContent = Number(value).toFixed(Number(input.dataset.digits ?? 0));
  };
  inputs.forEach(show);

  let applyTimer: number | undefined;
  inputs.forEach((input) => input.addEventListener('input', () => {
    const group = input.dataset.oneOf;
    if (group && isCheckbox(input) && input.checked) {
      inputs.filter((other) => other !== input && other.dataset.oneOf === group).forEach((other) => {
        values[other.dataset.setting!] = false;
        show(other);
      });
    }
    values[input.dataset.setting!] = isCheckbox(input) ? input.checked : Number(input.value);
    show(input);
    window.clearTimeout(applyTimer);
    applyTimer = window.setTimeout(options.onChange, APPLY_DELAY_MS);
  }));

  const titles = panel.querySelector<HTMLInputElement>('#show-titles');
  if (titles) {
    titles.checked = options.titles.shown;
    titles.addEventListener('change', () => options.titles.show(titles.checked));
  }

  const toggle = panel.querySelector<HTMLButtonElement>('#controls-toggle');
  toggle?.addEventListener('click', () => {
    const collapsed = panel.classList.toggle('collapsed');
    toggle.textContent = collapsed ? '☰' : '×';
    toggle.title = collapsed ? 'Show controls' : 'Hide controls';
  });

  const copy = panel.querySelector<HTMLButtonElement>('#controls-copy');
  copy?.addEventListener('click', () => {
    const json = JSON.stringify({ ...settings, titles: titles?.checked ?? false }, null, 2);
    navigator.clipboard.writeText(json).then(
      () => { copy.textContent = 'Copied'; },
      () => { copy.textContent = 'Copy failed'; }
    );
    window.setTimeout(() => { copy.textContent = 'Copy settings'; }, 1500);
  });
}
