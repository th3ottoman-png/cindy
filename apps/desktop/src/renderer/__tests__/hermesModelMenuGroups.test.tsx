// @vitest-environment jsdom
/**
 * Hermes model menu: models sit in one collapsed group per provider, and a background refresh of
 * the catalog never takes the list back from where the owner scrolled it.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/contexts/AuthContext', () => ({ useOptionalAuthUser: () => null }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string, options?: Record<string, string>) => options?.defaultValue ?? key,
  }),
}));
vi.mock('@/lib/scrollbarAutoHide', () => ({ flashScrollbar: vi.fn() }));
vi.mock('@/hooks/useAgentCapabilities', () => ({
  evictDeviceCapabilities: vi.fn(),
  prefetchDeviceCapabilities: vi.fn(async () => {}),
  useAgentCapabilities: () => ({ capabilities: null, loading: false, error: null }),
}));
vi.mock('@/hooks/useApiKey', () => ({ useApiKey: () => ({ hasSavedKey: true }) }));
vi.mock('@/hooks/useConnectedSource', () => ({
  useConnectedSource: () => ({ hasConnectedSource: true, loading: false }),
}));
vi.mock('@/hooks/useModelPricing', () => ({
  useGatewayModelPricing: () => null,
  useReferenceModelPricing: () => null,
}));
// A new array on every render, as the real hook returns while it has no snapshot.
vi.mock('@/hooks/useProviders', () => ({
  useProviders: () => ({ providers: [], providerOrder: [] }),
}));

const catalog = vi.hoisted(() => ({ state: null as unknown }));
vi.mock('@/hooks/useHermesModelCatalog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useHermesModelCatalog')>()),
  useHermesModelCatalog: () => catalog.state,
}));

import { ModelSelectorContent } from '@/components/new-chat/ModelSelector';
import {
  buildDiscoveredEndpointDescriptors,
  buildHermesDescriptors,
} from '@/hooks/useHermesModelCatalog';

const endpoint = (id: string, models: string[], status: 'online' | 'offline' = 'online') => ({
  id,
  kind: 'openai-compatible' as const,
  baseUrl: `https://${id}.example/v1`,
  local: false,
  capabilities: { tools: true, vision: false },
  status,
  models,
});

function setCatalog(openrouterModels: string[]) {
  const discovered = buildDiscoveredEndpointDescriptors([
    endpoint('openrouter', openrouterModels),
    endpoint('tokenhub', ['hy4-flash']),
    endpoint('ollama', [], 'offline'),
  ]);
  catalog.state = {
    ...discovered,
    descriptors: [...buildHermesDescriptors({ model: 'glm' }, []), ...discovered.descriptors],
    homeModel: 'glm',
    provider: 'custom',
    loading: false,
    error: null,
  };
}

const onModelChange = vi.fn();
function menu(modelId = 'hermes-default') {
  return React.createElement(ModelSelectorContent, {
    modelId,
    effort: 'high',
    onModelChange,
    onEffortChange: vi.fn(),
    vendorKey: 'hermes',
  } as React.ComponentProps<typeof ModelSelectorContent>);
}

const frame = () =>
  act(async () => {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
const group = (id: string) => screen.getByTestId(`hermes-picker-endpoint-${id}`);
const row = (name: string) => screen.queryByRole('option', { name });

beforeEach(() => {
  onModelChange.mockClear();
  setCatalog(['ernie', 'glm-5.3']);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Hermes model menu scrolling', () => {
  /** The selected row sits above the visible part of the list, which the owner scrolled to 500. */
  async function scrolledMenu() {
    const view = render(menu());
    await frame();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const top = this.dataset.modelSelected === 'true' ? -500 : 0;
      return { top, bottom: top + 36, left: 0, right: 300, width: 300, height: 36 } as DOMRect;
    });
    const list = screen.getByRole('listbox');
    list.scrollTop = 500;
    fireEvent.scroll(list);
    return { view, list };
  }

  it('stays where the owner scrolled when a refresh changes the catalog', async () => {
    const { view, list } = await scrolledMenu();
    setCatalog(['ernie', 'glm-5.3', 'new-model']);
    view.rerender(menu());
    await frame();
    expect(list.scrollTop).toBe(500);
  });

  it('stays where the owner scrolled when the menu merely redraws', async () => {
    const { view, list } = await scrolledMenu();
    view.rerender(menu());
    await frame();
    expect(list.scrollTop).toBe(500);
  });
});

describe('Hermes model menu groups', () => {
  it('starts with closed providers and the home default ready to pick', () => {
    render(menu());
    expect(row('Hermes home default (glm)')).not.toBeNull();
    expect(group('openrouter').getAttribute('aria-expanded')).toBe('false');
    expect(row('ernie')).toBeNull();
    expect(row('hy4-flash')).toBeNull();
  });

  it('opens one provider at a time and picks the model on that provider', () => {
    render(menu());
    fireEvent.click(group('openrouter'));
    expect(row('ernie')).not.toBeNull();
    fireEvent.click(group('tokenhub'));
    expect(row('ernie')).toBeNull();
    fireEvent.click(row('hy4-flash')!);
    expect(onModelChange).toHaveBeenCalledWith('tokenhub/hy4-flash');
  });

  it('closes an open provider on a second click', () => {
    render(menu());
    fireEvent.click(group('openrouter'));
    fireEvent.click(group('openrouter'));
    expect(row('ernie')).toBeNull();
  });

  it('names the current model on its closed provider', () => {
    render(menu('openrouter/ernie'));
    expect(group('openrouter').textContent).toContain('ernie');
    expect(group('tokenhub').textContent).not.toContain('ernie');
  });

  it('shows an offline provider without letting it open', () => {
    render(menu());
    expect(group('ollama').textContent).toContain('offline');
    expect((group('ollama') as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows matches from every provider while searching', () => {
    render(menu());
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'hy4' } });
    expect(row('hy4-flash')).not.toBeNull();
    expect(screen.queryByTestId('hermes-picker-endpoint-openrouter')).toBeNull();
  });
});
