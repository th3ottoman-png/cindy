// @vitest-environment jsdom

/**
 * Hermes draft slot: one model, no effort, and only a permission mode the
 * HermesAgent actually implements (its capabilities reject 'auto').
 */

import { beforeEach, describe, expect, it } from 'vitest';

import {
  __resetForTest,
  __STORAGE_KEY,
  getDraft,
  patchVendorPrefs,
  resetHermesDraftModel,
  setNewMakerDraftOwner,
  switchVendor,
} from '@/state/newMakerDraft';

beforeEach(() => {
  __resetForTest();
});

describe('newMakerDraft hermes defaults', () => {
  it('seeds the single hermes model without inventing effort or routing', () => {
    expect(getDraft().lastByVendor.hermes).toMatchObject({
      model: 'hermes-default',
      effort: '',
      permissionMode: 'default',
      planMode: false,
      providerId: null,
    });
  });

  it('accepts hermes as the active vendor', () => {
    switchVendor('hermes');
    expect(getDraft().vendor).toBe('hermes');
  });

  it('keeps a picked model through the second write of the same click', () => {
    switchVendor('hermes');
    // One menu click: the model is stored first, then its effort.
    patchVendorPrefs('hermes', { model: 'tokenhub/hy4-flash' });
    patchVendorPrefs('hermes', { effort: 'low' });
    expect(getDraft().lastByVendor.hermes.model).toBe('tokenhub/hy4-flash');
    switchVendor('hermes');
    patchVendorPrefs('hermes', { permissionMode: 'auto' });
    expect(getDraft().lastByVendor.hermes.model).toBe('tokenhub/hy4-flash');
  });

  it('keeps any model a provider offers, whatever its name', () => {
    for (const model of ['openrouter/x-ai/grok-4', 'tokenhub/gpt-5', 'cline/anthropic/claude-opus-5.6']) {
      patchVendorPrefs('hermes', { model });
      patchVendorPrefs('hermes', { effort: 'low' });
      expect(getDraft().lastByVendor.hermes.model).toBe(model);
    }
  });

  it('starts the next draft on the home default: after a task is created and on load', () => {
    patchVendorPrefs('hermes', { model: 'tokenhub/hy4-flash' });
    resetHermesDraftModel();
    expect(getDraft().lastByVendor.hermes.model).toBe('hermes-default');
    patchVendorPrefs('hermes', { permissionMode: 'auto' });
    expect(getDraft().lastByVendor.hermes.model).toBe('hermes-default');

    window.localStorage.setItem(
      `${__STORAGE_KEY}:owner-b`,
      JSON.stringify({ lastByVendor: { hermes: { model: 'tokenhub/hy4-flash', providerId: 'x' } } }),
    );
    setNewMakerDraftOwner('owner-b');
    expect(getDraft().lastByVendor.hermes).toMatchObject({ model: 'hermes-default', providerId: null });
  });
});
