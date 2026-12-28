import { beforeEach, describe, expect, it } from 'vitest';
import { recoverFromChunkFailure } from '../utils/lazyWithReload';

describe('recoverFromChunkFailure', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it('refuses a second automatic reload inside the cooldown window', () => {
    sessionStorage.setItem('openhr_chunk_reload_at', String(Date.now()));
    expect(recoverFromChunkFailure()).toBe(false);
  });
});
