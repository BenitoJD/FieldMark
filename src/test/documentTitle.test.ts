import { afterEach, describe, expect, it } from 'vitest';
import {
  APP_TITLE, composeDocumentTitle, getDocumentTitleState, resetDocumentTitleState,
  setDocumentTitlePage, setDocumentTitleSignedOut, setDocumentTitleUnread,
} from '../utils/documentTitle';

afterEach(() => {
  resetDocumentTitleState();
  document.title = '';
});

describe('composeDocumentTitle', () => {
  it('prefixes unread counts', () => {
    expect(composeDocumentTitle('Dashboard', 3)).toBe('(3) Dashboard — Grace Wood Industry HR');
    expect(composeDocumentTitle('Notifications', 1)).toBe('(1) Notifications — Grace Wood Industry HR');
  });

  it('caps the prefix at 99+', () => {
    expect(composeDocumentTitle('Dashboard', 120)).toBe('(99+) Dashboard — Grace Wood Industry HR');
  });

  it('omits the prefix at zero unread', () => {
    expect(composeDocumentTitle('Dashboard', 0)).toBe('Dashboard — Grace Wood Industry HR');
  });

  it('handles missing and default page labels', () => {
    expect(composeDocumentTitle(null, 0)).toBe(APP_TITLE);
    expect(composeDocumentTitle(null, 2)).toBe('(2) ' + APP_TITLE);
    expect(composeDocumentTitle(APP_TITLE, 0)).toBe(APP_TITLE);
  });
});

describe('document title store', () => {
  it('combines the page label and unread prefix on every write', () => {
    setDocumentTitlePage('Dashboard');
    setDocumentTitleUnread(4);
    expect(document.title).toBe('(4) Dashboard — Grace Wood Industry HR');

    setDocumentTitlePage('Notifications');
    expect(document.title).toBe('(4) Notifications — Grace Wood Industry HR');

    setDocumentTitleUnread(0);
    expect(document.title).toBe('Notifications — Grace Wood Industry HR');
  });

  it('restores the sign-in title when signed out', () => {
    setDocumentTitlePage('Dashboard');
    setDocumentTitleUnread(7);
    setDocumentTitleSignedOut(true);
    expect(document.title).toBe('Sign In — Grace Wood Industry HR');
  });

  it('tracks state for tests', () => {
    setDocumentTitlePage('Reports');
    setDocumentTitleUnread(2);
    expect(getDocumentTitleState()).toEqual({ pageLabel: 'Reports', unread: 2, signedOut: false });
  });
});
