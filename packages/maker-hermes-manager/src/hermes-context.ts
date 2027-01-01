/**
 * Context size of a Hermes turn, read from the turn's HERMES_HOME.
 *
 * Hermes's stream-json `result.tokens.input` is the sum of every API call's
 * prompt in the session (cache reads included), so it grows with every tool
 * call and every turn; it is not how full the context is. The only place
 * Hermes 0.22.5 records a single call's prompt size is `logs/agent.log`:
 *
 *   … INFO [<session>] agent.conversation_loop: API call #7: model=deepseek-v4-pro
 *   provider=deepseek in=24510 out=262 total=24772 … cache=17536/24510 (72%) …
 *
 * `in=` is the full prompt (cached part included). The model's window comes
 * from the models.dev cache Hermes keeps in the same home. Both are best
 * effort: any missing or unreadable piece yields null/undefined, never a throw.
 * Re-verify the log format on every Hermes upgrade (HANDOVER §Versions).
 */

import * as fs from 'node:fs';
import * as nodePath from 'node:path';

import { parseHermesCustomProviders, parseHermesDefaultRoute } from './hermes-config.js';

export interface HermesApiCallUsage {
  promptTokens: number;
  model?: string;
  provider?: string;
}

export interface HermesTurnContextUsage extends HermesApiCallUsage {
  contextWindow?: number;
}

/** Enough for many turns of call lines; the log itself can grow to megabytes. */
const LOG_TAIL_BYTES = 256 * 1024;
const API_CALL_MARKER = '] agent.conversation_loop: API call #';

function field(line: string, name: string): string | undefined {
  const match = new RegExp(`(?:^|\\s)${name}=(\\S+)`).exec(line);
  return match?.[1];
}

/** The session's last `API call #N` line in `logText`, or null. */
export function parseLastApiCall(logText: string, hermesSessionId: string): HermesApiCallUsage | null {
  if (!hermesSessionId) return null;
  const prefix = `[${hermesSessionId}${API_CALL_MARKER}`;
  const lines = logText.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    const at = line.indexOf(prefix);
    if (at < 0) continue;
    const rest = line.slice(at + prefix.length);
    const promptTokens = Number(field(rest, 'in'));
    if (!Number.isFinite(promptTokens) || promptTokens < 0) return null;
    const model = field(rest, 'model');
    const provider = field(rest, 'provider');
    return {
      promptTokens,
      ...(model ? { model } : {}),
      ...(provider ? { provider } : {}),
    };
  }
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function normalizeUrl(url?: string): string | undefined {
  const trimmed = url?.trim().replace(/\/+$/, '').toLowerCase();
  return trimmed || undefined;
}

function stripFreeSuffix(model: string): string {
  return model.replace(/:free$/i, '');
}

function lookupModelInProviderEntry(
  providerEntry: Record<string, unknown> | undefined,
  model: string,
): number | undefined {
  const models = asRecord(providerEntry?.models);
  if (!models) return undefined;
  const candidates = [model];
  const stripped = stripFreeSuffix(model);
  if (stripped !== model) {
    candidates.push(stripped);
  } else {
    candidates.push(`${model}:free`);
  }
  for (const candidate of candidates) {
    const entry = asRecord(models[candidate]);
    const context = asRecord(entry?.limit)?.context;
    if (typeof context === 'number' && Number.isFinite(context) && context > 0) {
      return context;
    }
  }
  return undefined;
}

/**
 * `limit.context` of `<provider>.models.<model>` in a parsed models.dev cache.
 * When `provider` is `'custom'` (or does not match a top-level key) and `baseUrl`
 * is known, matches the provider entry whose `api` URL matches `baseUrl` (e.g.
 * `https://openrouter.ai/api/v1` → `openrouter`). Also tolerates `:free` suffix
 * differences between the configured model id and the models.dev entry.
 */
export function lookupModelsDevContextWindow(
  cache: unknown,
  provider: string,
  model: string,
  baseUrl?: string,
): number | undefined {
  const root = asRecord(cache);
  if (!root || !model) return undefined;
  if (provider) {
    const direct = lookupModelInProviderEntry(asRecord(root[provider]), model);
    if (direct !== undefined) return direct;
  }
  const normalizedBase = normalizeUrl(baseUrl);
  if (normalizedBase) {
    for (const value of Object.values(root)) {
      const entry = asRecord(value);
      if (!entry) continue;
      if (typeof entry.api === 'string' && normalizeUrl(entry.api) === normalizedBase) {
        const hit = lookupModelInProviderEntry(entry, model);
        if (hit !== undefined) return hit;
      }
    }
  }
  return undefined;
}

function readTail(file: string, bytes: number): string | null {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const length = Math.min(size, bytes);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, size - length);
    return buffer.toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

// models_dev_cache.json is ~6 MB; parse it once per file version.
const modelsDevCache = new Map<string, { mtimeMs: number; size: number; data: unknown }>();

function readModelsDevCacheFile(file: string): unknown {
  try {
    const stat = fs.statSync(file);
    const cached = modelsDevCache.get(file);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.data;
    const data: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    modelsDevCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, data });
    return data;
  } catch {
    return undefined;
  }
}

function readModelsDevCache(home: string): unknown {
  return (
    readModelsDevCacheFile(nodePath.join(home, 'models_dev_cache.json')) ??
    readModelsDevCacheFile(nodePath.join(home, '..', '..', 'models_dev_cache.json'))
  );
}

const WARMED_CONTEXT_RE = /Model context warmed:\s+(\S+)\s+->\s+(\d+)\s+tokens\b/g;

function parseWarmedContextWindow(tail: string, model?: string): number | undefined {
  if (!model) return undefined;
  const normalizedModel = stripFreeSuffix(model);
  let match: RegExpExecArray | null;
  let exactFound: number | undefined;
  let baseFound: number | undefined;
  WARMED_CONTEXT_RE.lastIndex = 0;
  while ((match = WARMED_CONTEXT_RE.exec(tail)) !== null) {
    const n = Number(match[2]);
    if (!Number.isFinite(n) || n <= 0) continue;
    if (match[1] === model) {
      exactFound = n;
    } else if (stripFreeSuffix(match[1]) === normalizedModel) {
      baseFound = n;
    }
  }
  return exactFound ?? baseFound;
}

function readHomeConfigYaml(home: string): string | null {
  for (const candidate of [
    nodePath.join(home, 'config.yaml'),
    nodePath.join(home, '..', 'config.yaml'),
    nodePath.join(home, '..', '..', 'config.yaml'),
  ]) {
    try {
      if (fs.existsSync(candidate)) {
        return fs.readFileSync(candidate, 'utf8');
      }
    } catch {
      // keep trying parent candidates
    }
  }
  return null;
}

/**
 * Context length from custom_providers in config.yaml when models.dev does not describe the model/provider.
 *
 * Never borrows an unrelated `custom_providers[0]` (such as a 65k local LM Studio entry)
 * when the call targets a different `baseUrl` (such as OpenRouter).
 */
export function lookupCustomProviderContextWindow(
  home: string,
  provider?: string,
  _model?: string,
  baseUrl?: string,
): number | undefined {
  try {
    const configYaml = readHomeConfigYaml(home);
    if (!configYaml) return undefined;
    const entries = parseHermesCustomProviders(configYaml);
    if (entries.length === 0) return undefined;

    if (provider && provider !== 'custom') {
      const match = entries.find((e) => e.name === provider);
      return match?.contextLength;
    }
    const effectiveBaseUrl = normalizeUrl(baseUrl) ?? normalizeUrl(parseHermesDefaultRoute(configYaml).baseUrl);
    if (effectiveBaseUrl) {
      const match = entries.find((e) => normalizeUrl(e.baseUrl) === effectiveBaseUrl);
      return match?.contextLength;
    }
    if (entries.length === 1 && entries[0]?.contextLength) {
      return entries[0].contextLength;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export interface ReadTurnContextUsageOptions {
  /** Session endpoint URL (e.g. `https://openrouter.ai/api/v1`) for resolving `provider=custom`. */
  baseUrl?: string;
  /** Session provider name if known before safe-mode rewriting to `custom`. */
  provider?: string;
}

/**
 * The last API call's prompt size for `hermesSessionId` in `home`, with the
 * model's window when models.dev or custom_providers in config.yaml knows it.
 * Synchronous on purpose: the daemon calls it while forwarding the `result` event,
 * so the context-usage event it builds lands before that result without reordering the stream.
 */
export function readTurnContextUsage(
  home: string,
  hermesSessionId: string,
  options?: ReadTurnContextUsageOptions,
): HermesTurnContextUsage | null {
  const tail = readTail(nodePath.join(home, 'logs', 'agent.log'), LOG_TAIL_BYTES);
  if (tail === null) return null;
  const call = parseLastApiCall(tail, hermesSessionId);
  if (!call) return null;
  const configYaml = readHomeConfigYaml(home);
  const effectiveBaseUrl = options?.baseUrl ?? (configYaml ? parseHermesDefaultRoute(configYaml).baseUrl : undefined);
  const cache = call.model ? readModelsDevCache(home) : undefined;
  const modelsDevWindow =
    call.model
      ? (call.provider
          ? lookupModelsDevContextWindow(cache, call.provider, call.model, effectiveBaseUrl)
          : undefined) ??
        (options?.provider && options.provider !== call.provider
          ? lookupModelsDevContextWindow(cache, options.provider, call.model, effectiveBaseUrl)
          : undefined)
      : undefined;
  const warmedWindow = parseWarmedContextWindow(tail, call.model);
  const contextWindow =
    modelsDevWindow ??
    warmedWindow ??
    lookupCustomProviderContextWindow(home, call.provider, call.model, effectiveBaseUrl);
  return { ...call, ...(contextWindow !== undefined ? { contextWindow } : {}) };
}

// ── Auto compression (ROADMAP 1.11, ADR 0010) ───────────────────────────────
//
// Hermes compresses a long context on its own, mid-turn, and only logs it:
//
//   … INFO agent.conversation_compression: context compression started: session=<id> messages=57 tokens=~56,110 …
//   … INFO agent.conversation_compression: context compression done: session=<id> messages=57->29 rough_tokens=~42,244 …
//
// Nothing reaches stream-json, so the daemon follows agent.log while a turn runs.

export interface HermesCompressionLine {
  phase: 'started' | 'done';
  /** `<session>@<log timestamp>`: stable across re-reads of the same line. */
  id: string;
  tokens: number;
}

export interface HermesCompressionEvent {
  phase: 'started' | 'done';
  id: string;
  /** Context size before compressing (from the `started` line). */
  preTokens?: number;
  /** Estimated size after (from the `done` line). */
  postTokens?: number;
}

const COMPRESSION_LINE = /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d,\d{3}) .*agent\.conversation_compression: context compression (started|done): session=(\S+) .*?(?:^|\s)(?:tokens|rough_tokens)=~?([\d,]+)/;

/**
 * One compression line, or null. With no `hermesSessionId` (a fresh session whose
 * id is not bound yet) any session matches: each Cindy session has its own home.
 */
export function parseCompressionLine(line: string, hermesSessionId?: string): HermesCompressionLine | null {
  const match = COMPRESSION_LINE.exec(line);
  if (!match) return null;
  const [, at, phase, session, rawTokens] = match;
  if (hermesSessionId && session !== hermesSessionId) return null;
  const tokens = Number(rawTokens.replace(/,/g, ''));
  if (!Number.isFinite(tokens)) return null;
  return { phase: phase as 'started' | 'done', id: `${session}@${at}`, tokens };
}

export interface CompressionWatcher {
  /** Compression events in lines appended since the last poll (or since creation). */
  poll(hermesSessionId?: string): HermesCompressionEvent[];
}

/**
 * Follows `<home>/logs/agent.log` from its size at creation. Best effort: a
 * missing or unreadable log yields no events, never a throw.
 */
export function createCompressionWatcher(home: string): CompressionWatcher {
  const file = nodePath.join(home, 'logs', 'agent.log');
  const sizeOf = (): number | null => {
    try {
      return fs.statSync(file).size;
    } catch {
      return null;
    }
  };
  let offset = sizeOf() ?? 0;
  let partial = '';
  let startedTokens: number | undefined;

  const readNew = (): string => {
    const size = sizeOf();
    if (size === null) return '';
    if (size < offset) {
      // Rotated or truncated: start over on the new file.
      offset = 0;
      partial = '';
    }
    if (size === offset) return '';
    let from = offset;
    if (size - from > LOG_TAIL_BYTES) {
      from = size - LOG_TAIL_BYTES;
      partial = '';
    }
    let fd: number | undefined;
    try {
      fd = fs.openSync(file, 'r');
      const buffer = Buffer.alloc(size - from);
      fs.readSync(fd, buffer, 0, buffer.length, from);
      offset = size;
      return buffer.toString('utf8');
    } catch {
      return '';
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  };

  return {
    poll(hermesSessionId?: string): HermesCompressionEvent[] {
      const text = partial + readNew();
      const end = text.lastIndexOf('\n');
      partial = end < 0 ? text : text.slice(end + 1);
      if (end < 0) return [];
      const events: HermesCompressionEvent[] = [];
      for (const line of text.slice(0, end).split('\n')) {
        const parsed = parseCompressionLine(line, hermesSessionId);
        if (!parsed) continue;
        if (parsed.phase === 'started') {
          startedTokens = parsed.tokens;
          events.push({ phase: 'started', id: parsed.id, preTokens: parsed.tokens });
        } else {
          events.push({
            phase: 'done',
            id: parsed.id,
            ...(startedTokens !== undefined ? { preTokens: startedTokens } : {}),
            postTokens: parsed.tokens,
          });
          startedTokens = undefined;
        }
      }
      return events;
    },
  };
}
