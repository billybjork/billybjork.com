import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { initProjectInteractions } from '../../static/ts/project/interactions';
import type { ProjectTransitions } from '../../static/ts/point-cloud/projects';
import { flushAsyncWork, openHomepage, openSlugs, pressEscape, stubDetailFetch } from './homepage-fixture';

const DETAIL_WITH_IMAGE = '<section class="project-content"><img id="shot" src="/shot.webp" alt=""><a id="jump" href="#later">Later</a><h2 id="later">Later</h2></section>';

async function openProject(): Promise<ProjectTransitions> {
  stubDetailFetch(DETAIL_WITH_IMAGE);
  const projects = openHomepage('/one');
  await flushAsyncWork();
  return projects;
}

beforeAll(() => {
  initProjectInteractions();
});

afterEach(() => {
  document.querySelector('.image-lightbox')?.dispatchEvent(new Event('transitionend'));
});

describe('project interactions on an open project', () => {
  it('Escape closes the lightbox first and leaves the project open; the next Escape closes the project', async () => {
    const projects = await openProject();

    document.getElementById('shot')?.click();
    const overlay = document.querySelector('.image-lightbox');
    expect(overlay).not.toBeNull();

    pressEscape();
    await flushAsyncWork();
    overlay?.dispatchEvent(new Event('transitionend'));
    expect(document.querySelector('.image-lightbox')).toBeNull();
    expect(openSlugs()).toEqual(['one']);
    expect(window.location.pathname).toBe('/one');

    pressEscape();
    await flushAsyncWork();
    expect(openSlugs()).toEqual([]);

    projects.destroy();
  });

  it('leaves Escape to the editor while editing', async () => {
    const projects = await openProject();
    document.body.classList.add('editing');

    pressEscape();
    await flushAsyncWork();

    expect(openSlugs()).toEqual(['one']);
    projects.destroy();
  });

  it('follows an in-page link to its target and records it in the URL', async () => {
    const projects = await openProject();
    const scrollSpy = vi.spyOn(HTMLElement.prototype, 'scrollIntoView');

    document.getElementById('jump')?.click();

    expect(window.location.hash).toBe('#later');
    expect(scrollSpy.mock.contexts).toContain(document.getElementById('later'));
    projects.destroy();
  });

  it('copies the share link and confirms it', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    document.body.innerHTML = '<button class="copy-text-link" data-copy-text="https://x.test/p" data-notification-message="Copied"></button>';

    document.querySelector<HTMLElement>('.copy-text-link')?.click();
    await flushAsyncWork();

    expect(writeText).toHaveBeenCalledWith('https://x.test/p');
    expect(document.querySelector('.copy-notification')?.textContent).toBe('Copied');
  });
});
