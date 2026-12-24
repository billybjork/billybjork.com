export interface HomepageRuntimeApi {
  /** The project that is open or opening. */
  getOpenProjectSlug(): string | null;
  /** Settles when nothing is opening or closing: with the slug if that project is open, otherwise null. */
  waitForProjectReady(slug: string): Promise<string | null>;
  /** Moves the URL to a project's new slug. Editing ends in a navigation, so nothing else needs to follow. */
  renameProjectSlug(nextSlug: string): void;
}

declare global {
  interface Window {
    __bbHomepageRuntime?: HomepageRuntimeApi;
  }
}

/**
 * point-cloud.js and edit.js are separate bundles, each with its own copy of this module, so the
 * runtime travels through `window`. Both are deferred, point-cloud.js first, so edit.js finds it
 * registered on any page that has one. The roll has none: projects are edited in the clouds page.
 */
export function registerHomepageRuntime(runtime: HomepageRuntimeApi): void {
  window.__bbHomepageRuntime = runtime;
}

export function getHomepageRuntime(): HomepageRuntimeApi | null {
  return window.__bbHomepageRuntime ?? null;
}
