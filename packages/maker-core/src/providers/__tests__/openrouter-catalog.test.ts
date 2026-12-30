import { describe, expect, it, vi } from 'vitest';

import {
  fetchOpenRouterCatalog,
  formatContextLength,
  formatPricePerMillion,
  formatRelativeDays,
  parseOpenRouterModelsResponse,
} from '../openrouter-catalog.js';

describe('openrouter-catalog', () => {
  it('parses OpenRouter /api/v1/models entries with per-million pricing and capabilities', () => {
    const models = parseOpenRouterModelsResponse({
      data: [
        {
          id: 'tencent/hy4-flash',
          name: 'Tencent: Hy4 flash',
          created: 1794838706,
          context_length: 1048576,
          architecture: {
            modality: 'text+image->text',
            input_modalities: ['text', 'image'],
          },
          pricing: {
            prompt: '0.000000035',
            completion: '0.0000001405',
          },
          supported_parameters: ['temperature', 'tools'],
        },
        {
          id: 'inclusionai/ling-3.2-flash:free',
          name: 'inclusionAI: Ling 3.2 Flash (free)',
          created: 1794579506,
          context_length: 1048576,
          architecture: {
            modality: 'text->text',
            input_modalities: ['text'],
          },
          pricing: {
            prompt: '0',
            completion: '0',
          },
          supported_parameters: ['tools'],
        },
      ],
    });

    expect(models).toHaveLength(2);
    expect(models[0]).toMatchObject({
      id: 'tencent/hy4-flash',
      name: 'Tencent: Hy4 flash',
      contextLength: 1048576,
      promptPerMillion: 0.035,
      completionPerMillion: 0.1405,
      isFree: false,
      supportsTools: true,
      supportsVision: true,
    });
    expect(models[1]).toMatchObject({
      id: 'inclusionai/ling-3.2-flash:free',
      promptPerMillion: 0,
      completionPerMillion: 0,
      isFree: true,
      supportsTools: true,
      supportsVision: false,
    });
  });

  it('formats prices, context lengths, and relative days cleanly', () => {
    expect(formatPricePerMillion(0)).toBe('$0');
    expect(formatPricePerMillion(0.035)).toBe('$0.035');
    expect(formatPricePerMillion(1.425)).toBe('$1.425');
    expect(formatPricePerMillion(null)).toBe('—');
    expect(formatContextLength(1048576)).toBe('1,048,576');
    expect(formatContextLength(null)).toBe('—');
    expect(formatRelativeDays(1000, 1000 * 1000 + 3 * 86_400_000)).toBe('3d ago');
  });

  it('fetches catalog on demand and surfaces HTTP errors without throwing', async () => {
    const okFetch = vi.fn(async () =>
      new Response(JSON.stringify({ data: [{ id: 'a/b', name: 'A B', pricing: { prompt: '0', completion: '0' } }] }), {
        status: 200,
      }),
    ) as unknown as typeof fetch;
    const okRes = await fetchOpenRouterCatalog(okFetch);
    expect(okRes.error).toBeUndefined();
    expect(okRes.models).toHaveLength(1);

    const errFetch = vi.fn(async () => new Response('rate limited', { status: 429 })) as unknown as typeof fetch;
    const errRes = await fetchOpenRouterCatalog(errFetch);
    expect(errRes.models).toEqual([]);
    expect(errRes.error).toContain('429');
  });
});
