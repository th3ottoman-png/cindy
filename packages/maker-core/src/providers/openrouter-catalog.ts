/**
 * On-demand OpenRouter public model catalog (`https://openrouter.ai/api/v1/models`).
 *
 * Pure parser, formatter, and explicit-fetch helper. Never runs in the background or on
 * startup — only invoked when the owner opens or refreshes the OpenRouter Models browser.
 */

export const OPENROUTER_MODELS_ENDPOINT = 'https://openrouter.ai/api/v1/models';
export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

export interface OpenRouterCatalogModel {
  id: string;
  name: string;
  created: number | null;
  contextLength: number | null;
  promptPerMillion: number | null;
  completionPerMillion: number | null;
  isFree: boolean;
  supportsTools: boolean;
  supportsVision: boolean;
  modality: string | null;
  description: string | null;
}

export interface OpenRouterCatalogResult {
  models: OpenRouterCatalogModel[];
  fetchedAt: number;
  error?: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function toPerMillionUsd(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num) || num < 0) return null;
  // OpenRouter prices are USD per token; multiply by 1M and round away FP noise.
  return Math.round(num * 1_000_000 * 1_000_000) / 1_000_000;
}

function toPositiveInt(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null;
  return Math.floor(raw);
}

/** Parse the `GET /api/v1/models` payload from OpenRouter. Never throws. */
export function parseOpenRouterModelsResponse(body: unknown): OpenRouterCatalogModel[] {
  if (!isRecord(body) || !Array.isArray(body.data)) return [];
  const out: OpenRouterCatalogModel[] = [];
  const seen = new Set<string>();

  for (const item of body.data) {
    if (!isRecord(item)) continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : id;
    const created = typeof item.created === 'number' && Number.isFinite(item.created) ? item.created : null;
    const topProvider = isRecord(item.top_provider) ? item.top_provider : null;
    const contextLength =
      toPositiveInt(item.context_length) ?? toPositiveInt(topProvider?.context_length);

    const pricing = isRecord(item.pricing) ? item.pricing : null;
    const promptPerMillion = toPerMillionUsd(pricing?.prompt);
    const completionPerMillion = toPerMillionUsd(pricing?.completion);
    const isFree =
      (promptPerMillion === 0 && completionPerMillion === 0) || id.endsWith(':free');

    const arch = isRecord(item.architecture) ? item.architecture : null;
    const inputMods = Array.isArray(arch?.input_modalities)
      ? arch.input_modalities.filter((m): m is string => typeof m === 'string')
      : [];
    const modality = typeof arch?.modality === 'string' ? arch.modality : null;
    const supportsVision = inputMods.includes('image');

    const supportedParams = Array.isArray(item.supported_parameters)
      ? item.supported_parameters.filter((p): p is string => typeof p === 'string')
      : [];
    const supportsTools = supportedParams.includes('tools');
    const description =
      typeof item.description === 'string' && item.description.trim()
        ? item.description.trim()
        : null;

    out.push({
      id,
      name,
      created,
      contextLength,
      promptPerMillion,
      completionPerMillion,
      isFree,
      supportsTools,
      supportsVision,
      modality,
      description,
    });
  }

  return out;
}

/** Format a per-1M-token USD price for table display. */
export function formatPricePerMillion(usdPerMillion: number | null): string {
  if (usdPerMillion === null) return '—';
  if (usdPerMillion === 0) return '$0';
  if (usdPerMillion >= 10) return `$${usdPerMillion.toFixed(2).replace(/\.?0+$/, '')}`;
  if (usdPerMillion >= 0.01) return `$${usdPerMillion.toFixed(4).replace(/\.?0+$/, '')}`;
  return `$${usdPerMillion.toFixed(6).replace(/\.?0+$/, '')}`;
}

/** Format a Unix-seconds `created` timestamp as `Nd ago`. */
export function formatRelativeDays(createdSec: number | null, nowMs = Date.now()): string {
  if (createdSec === null) return '—';
  const diffDays = Math.max(0, Math.floor((nowMs - createdSec * 1000) / 86_400_000));
  return `${diffDays}d ago`;
}

/** Format context window token count with thousands separators. */
export function formatContextLength(tokens: number | null): string {
  if (tokens === null) return '—';
  return tokens.toLocaleString('en-US');
}

/** Fetch the live public OpenRouter models catalog on demand. */
export async function fetchOpenRouterCatalog(
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 12_000,
): Promise<OpenRouterCatalogResult> {
  const fetchedAt = Date.now();
  try {
    const response = await fetchImpl(OPENROUTER_MODELS_ENDPOINT, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      return { models: [], fetchedAt, error: `OpenRouter returned HTTP ${response.status}` };
    }
    const body: unknown = await response.json();
    return { models: parseOpenRouterModelsResponse(body), fetchedAt };
  } catch (error) {
    return {
      models: [],
      fetchedAt,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
