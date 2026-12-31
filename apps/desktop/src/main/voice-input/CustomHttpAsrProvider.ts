import type { AsrEvent, AsrProvider } from '@cindy/voice-input-core';

import type { VoiceInputCustomHttpAsrProtocol } from '../../shared/voiceInputCustomAsr.js';
import { outboundFetch } from '../maker-host/outbound-fetch.js';
import { elevenLabsLanguageCode } from './language.js';

export type CustomHttpAsrProviderOptions = {
  protocol: VoiceInputCustomHttpAsrProtocol;
  endpointUrl: string;
  model: string;
  apiKey: string;
  sourceLanguage?: string;
  probeOnStart?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
};

type QwenHttpStrategy =
  | 'dashscope-native-input-audio'
  | 'dashscope-native-audio'
  | 'chat-data-uri'
  | 'chat-raw-format';

const DEFAULT_HTTP_ASR_TIMEOUT_MS = 30_000;
const PROBE_DURATION_SEC = 0.5;
const PCM_SAMPLE_RATE = 16_000;

const cachedQwenStrategyByTarget = new Map<string, QwenHttpStrategy>();

export function clearCustomHttpAsrStrategyCache(): void {
  cachedQwenStrategyByTarget.clear();
}

/**
 * Custom HTTP batch ASR provider for endpoints that do not expose a realtime
 * WebSocket API:
 *   - `qwen-http-asr`: Supports DashScope native multimodal-generation
 *     (`/api/v1/services/aigc/multimodal-generation/generation`, used by
 *     QwenCloud Token Plan `qwen-audio-3.0-asr-flash`) as well as OpenAI-
 *     compatible `/chat/completions` with `input_audio`. When given a
 *     `/compatible-mode/v1` base URL and `/chat/completions` returns HTTP 400,
 *     automatically probes the OpenAI raw+format schema and the same-origin
 *     DashScope native endpoint, caching the working strategy per target.
 *   - `openai-http-transcriptions`: OpenAI-compatible `POST /audio/transcriptions`
 *     multipart WAV upload (used by OpenAI/Groq Whisper and local STT servers
 *     such as mlx-audio, whisper.cpp, and speaches).
 */
export class CustomHttpAsrProvider implements AsrProvider {
  private readonly protocol: VoiceInputCustomHttpAsrProtocol;
  private readonly endpointUrl: string;
  private readonly model: string;
  private readonly apiKey: string;
  private readonly sourceLanguage: string;
  private readonly probeOnStart: boolean;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private chunks: Buffer[] = [];
  private callback: (event: AsrEvent) => void = () => {};
  private started = false;

  constructor(options: CustomHttpAsrProviderOptions) {
    this.protocol = options.protocol;
    this.endpointUrl = options.endpointUrl;
    this.model = options.model;
    this.apiKey = options.apiKey;
    this.sourceLanguage = options.sourceLanguage ?? 'auto';
    this.probeOnStart = options.probeOnStart === true;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_HTTP_ASR_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? outboundFetch;
  }

  onEvent(callback: (event: AsrEvent) => void): void {
    this.callback = callback;
  }

  async start(): Promise<void> {
    if (!this.apiKey) throw new Error('API key is required for custom HTTP ASR.');
    if (!this.endpointUrl) throw new Error('Configure the custom ASR endpoint URL, model, protocol, and API key.');
    if (!this.model) throw new Error('Configure the custom ASR endpoint URL, model, protocol, and API key.');
    if (this.probeOnStart) {
      const probePcm = makeQuietTonePcm16(PCM_SAMPLE_RATE, PROBE_DURATION_SEC);
      const wav = makePcm16Wav(probePcm, PCM_SAMPLE_RATE);
      await this.transcribeWav(wav);
    }
    this.started = true;
    this.chunks = [];
    this.callback({ type: 'connected', at: Date.now() });
  }

  appendAudio(chunk: ArrayBuffer): void {
    if (!this.started) return;
    this.chunks.push(Buffer.from(chunk));
  }

  async flushAudio(): Promise<void> {
    if (!this.started || this.chunks.length === 0) return;
    const pcm = Buffer.concat(this.chunks);
    if (pcm.length === 0) return;
    const wav = makePcm16Wav(pcm, PCM_SAMPLE_RATE);
    const transcript = await this.transcribeWav(wav).catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      this.callback({ type: 'error', message, at: Date.now() });
      throw error;
    });
    if (transcript) {
      this.callback({ type: 'stable', text: transcript, at: Date.now() });
    }
  }

  async stop(): Promise<void> {
    this.started = false;
    this.chunks = [];
    this.callback({ type: 'disconnected', at: Date.now() });
  }

  private async transcribeWav(wav: Buffer): Promise<string> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      if (this.protocol === 'openai-http-transcriptions') {
        const response = await this.sendOpenAiTranscriptions(wav, controller.signal);
        const { parsed, raw } = await readResponseBody(response);
        if (!response.ok) {
          throw new Error(httpAsrErrorMessage(parsed, raw, response.status));
        }
        return extractOpenAiTranscript(parsed, raw);
      }

      return await this.transcribeQwenWav(wav, controller.signal);
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error(`Custom HTTP ASR request timed out after ${this.timeoutMs}ms`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  private async transcribeQwenWav(wav: Buffer, signal: AbortSignal): Promise<string> {
    const cacheKey = `${this.endpointUrl}::${this.model}`;
    const strategies = this.qwenStrategyOrder(cacheKey);
    let lastError: Error | null = null;

    for (const strategy of strategies) {
      const response = await this.sendQwenRequest(strategy, wav, signal);
      const { parsed, raw } = await readResponseBody(response);
      if (response.ok) {
        cachedQwenStrategyByTarget.set(cacheKey, strategy);
        return extractQwenTranscript(parsed);
      }
      lastError = new Error(httpAsrErrorMessage(parsed, raw, response.status));
      // Only fall through to alternate payload/endpoint shapes on HTTP 400/404/422.
      if (response.status !== 400 && response.status !== 404 && response.status !== 422) {
        throw lastError;
      }
    }

    throw lastError ?? new Error('Qwen HTTP ASR request failed');
  }

  private qwenStrategyOrder(cacheKey: string): QwenHttpStrategy[] {
    const nativeUrl = isDashScopeNativeUrl(this.endpointUrl);
    if (nativeUrl) {
      const nativeStrategies: QwenHttpStrategy[] = [
        'dashscope-native-input-audio',
        'dashscope-native-audio',
      ];
      const cached = cachedQwenStrategyByTarget.get(cacheKey);
      if (cached && nativeStrategies.includes(cached)) {
        return [cached, ...nativeStrategies.filter((item) => item !== cached)];
      }
      return nativeStrategies;
    }
    const siblingNative = deriveSiblingDashScopeNativeUrl(this.endpointUrl);
    const preferNativeFirst = Boolean(siblingNative) && /^qwen-audio-/i.test(this.model);
    const defaults: QwenHttpStrategy[] = siblingNative
      ? preferNativeFirst
        ? ['dashscope-native-input-audio', 'dashscope-native-audio', 'chat-data-uri', 'chat-raw-format']
        : ['chat-data-uri', 'chat-raw-format', 'dashscope-native-input-audio', 'dashscope-native-audio']
      : ['chat-data-uri', 'chat-raw-format'];
    const cached = cachedQwenStrategyByTarget.get(cacheKey);
    if (cached && defaults.includes(cached)) {
      return [cached, ...defaults.filter((item) => item !== cached)];
    }
    return defaults;
  }

  private sendQwenRequest(
    strategy: QwenHttpStrategy,
    wav: Buffer,
    signal: AbortSignal,
  ): Promise<Response> {
    const base64 = wav.toString('base64');
    const dataUri = `data:audio/wav;base64,${base64}`;
    if (strategy === 'dashscope-native-input-audio' || strategy === 'dashscope-native-audio') {
      const targetUrl = isDashScopeNativeUrl(this.endpointUrl)
        ? this.endpointUrl
        : (deriveSiblingDashScopeNativeUrl(this.endpointUrl) ?? this.endpointUrl);
      const content = strategy === 'dashscope-native-input-audio'
        ? [{ type: 'input_audio', input_audio: { data: dataUri } }]
        : [{ audio: dataUri }];
      const language = elevenLabsLanguageCode(this.sourceLanguage);
      const parameters = strategy === 'dashscope-native-input-audio'
        ? {
            format: 'wav',
            sample_rate: String(PCM_SAMPLE_RATE),
            ...(language ? { language_hints: [language] } : {}),
          }
        : {
            asr_options: {
              enable_itn: true,
              ...(language ? { language } : {}),
            },
          };
      return this.fetchImpl(targetUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
          'X-DashScope-SSE': 'disable',
        },
        body: JSON.stringify({
          model: this.model,
          input: {
            messages: [
              {
                role: 'user',
                content,
              },
            ],
          },
          parameters,
        }),
        signal,
      });
    }

    const inputAudio = strategy === 'chat-raw-format'
      ? { data: base64, format: 'wav' }
      : { data: dataUri };
    return this.fetchImpl(this.endpointUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: this.model,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'input_audio',
                input_audio: inputAudio,
              },
            ],
          },
        ],
        stream: false,
      }),
      signal,
    });
  }

  private sendOpenAiTranscriptions(wav: Buffer, signal: AbortSignal): Promise<Response> {
    const exact = wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength) as ArrayBuffer;
    const form = new FormData();
    form.set('model', this.model);
    const language = elevenLabsLanguageCode(this.sourceLanguage);
    if (language) form.set('language', language);
    form.set('file', new Blob([exact], { type: 'audio/wav' }), 'dictation.wav');
    return this.fetchImpl(this.endpointUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: form,
      signal,
    });
  }
}

function isDashScopeNativeUrl(endpointUrl: string): boolean {
  try {
    return new URL(endpointUrl).pathname.includes('/services/aigc/multimodal-generation/generation');
  } catch {
    return false;
  }
}

function deriveSiblingDashScopeNativeUrl(endpointUrl: string): string | null {
  try {
    const parsed = new URL(endpointUrl);
    if (!parsed.pathname.includes('/compatible-mode/v1')) return null;
    parsed.pathname = '/api/v1/services/aigc/multimodal-generation/generation';
    parsed.search = '';
    return parsed.toString();
  } catch {
    return null;
  }
}

async function readResponseBody(response: Response): Promise<{ parsed: unknown; raw: string }> {
  const raw = await response.text();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  return { parsed, raw };
}

function makeQuietTonePcm16(sampleRate: number, durationSec: number): Buffer {
  const samples = Math.round(sampleRate * durationSec);
  const pcm = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) {
    const sample = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 200);
    pcm.writeInt16LE(sample, i * 2);
  }
  return pcm;
}

function makePcm16Wav(pcm: Buffer, sampleRate: number): Buffer {
  const channels = 1;
  const bitsPerSample = 16;
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);
  const header = Buffer.alloc(44);

  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);

  return Buffer.concat([header, pcm]);
}

function extractMessageContent(message: unknown): string {
  if (!isRecord(message)) return '';
  const content = message.content;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => (isRecord(part) && typeof part.text === 'string' ? part.text : ''))
      .join('')
      .trim();
  }
  return '';
}

function extractQwenTranscript(parsed: unknown): string {
  if (!isRecord(parsed)) return '';
  // OpenAI-compatible chat/completions response
  if (Array.isArray(parsed.choices)) {
    const first = parsed.choices[0];
    if (isRecord(first)) {
      const text = extractMessageContent(first.message);
      if (text) return text;
    }
  }
  // DashScope native multimodal-generation response (qwen-audio-3.0-asr-flash / qwen3-asr-flash)
  if (isRecord(parsed.output)) {
    if (typeof parsed.output.text === 'string' && parsed.output.text.trim()) {
      return parsed.output.text.trim();
    }
    if (isRecord(parsed.output.sentence) && typeof parsed.output.sentence.text === 'string' && parsed.output.sentence.text.trim()) {
      return parsed.output.sentence.text.trim();
    }
    if (Array.isArray(parsed.output.choices)) {
      const first = parsed.output.choices[0];
      if (isRecord(first)) {
        const text = extractMessageContent(first.message);
        if (text) return text;
      }
    }
  }
  // Top-level text (e.g. qwen-audio-4-asr)
  if (typeof parsed.text === 'string' && parsed.text.trim()) {
    return parsed.text.trim();
  }
  return '';
}

function extractOpenAiTranscript(parsed: unknown, raw: string): string {
  if (isRecord(parsed) && typeof parsed.text === 'string') {
    return parsed.text.trim();
  }
  if (parsed === null && raw.trim().length > 0) {
    return raw.trim();
  }
  return '';
}

function httpAsrErrorMessage(parsed: unknown, raw: string, status: number): string {
  if (isRecord(parsed)) {
    if (typeof parsed.detail === 'string' && parsed.detail.trim()) {
      return `HTTP ${status}: ${parsed.detail.trim()}`;
    }
    if (isRecord(parsed.error) && typeof parsed.error.message === 'string' && parsed.error.message.trim()) {
      return `HTTP ${status}: ${parsed.error.message.trim()}`;
    }
    if (typeof parsed.message === 'string' && parsed.message.trim()) {
      return `HTTP ${status}: ${parsed.message.trim()}`;
    }
  }
  const snippet = raw.trim().slice(0, 200);
  return snippet ? `HTTP ${status}: ${snippet}` : `Transcription failed with HTTP ${status}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
