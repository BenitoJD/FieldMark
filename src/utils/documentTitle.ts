/**
 * Document title composition: page label + unread prefix.
 *
 * The app is hash-routed with a single document.title effect in App.tsx and a
 * live unread count in the notification provider. Neither owns the title
 * alone, so they write into this tiny module which composes both:
 *
 *   (3) Dashboard — Grace Wood Industry HR
 *   Dashboard — Grace Wood Industry HR        (no unread)
 *   Sign In — Grace Wood Industry HR          (logged out)
 *
 * The pure compose function is separated from the DOM writes for unit tests.
 */

export const APP_TITLE = 'Grace Wood Industry HR';

export const composeDocumentTitle = (
  pageLabel: string | null | undefined,
  unread: number,
  appTitle: string = APP_TITLE,
): string => {
  const prefix = unread > 0 ? '(' + (unread > 99 ? '99+' : String(unread)) + ') ' : '';
  const base = pageLabel && pageLabel.trim() ? pageLabel.trim() : appTitle;
  return base === appTitle ? prefix + appTitle : prefix + base + ' — ' + appTitle;
};

const state = {
  pageLabel: null as string | null,
  unread: 0,
  signedOut: false,
};

const canUseDom = (): boolean => typeof document !== 'undefined';

export const applyDocumentTitle = (): void => {
  if (!canUseDom()) return;
  document.title = state.signedOut
    ? 'Sign In — ' + APP_TITLE
    : composeDocumentTitle(state.pageLabel, state.unread);
};

export const setDocumentTitlePage = (pageLabel: string | null | undefined): void => {
  state.pageLabel = pageLabel && pageLabel.trim() ? pageLabel.trim() : null;
  state.signedOut = false;
  applyDocumentTitle();
};

export const setDocumentTitleUnread = (unread: number): void => {
  state.unread = Number.isFinite(unread) ? Math.max(0, Math.floor(unread)) : 0;
  applyDocumentTitle();
};

export const setDocumentTitleSignedOut = (signedOut: boolean): void => {
  state.signedOut = signedOut;
  applyDocumentTitle();
};

/** Test helper — reset module state without touching document.title. */
export const resetDocumentTitleState = (): void => {
  state.pageLabel = null;
  state.unread = 0;
  state.signedOut = false;
};

export const getDocumentTitleState = () => ({ ...state });
