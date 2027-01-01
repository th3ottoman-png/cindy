import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AsrEvent } from '@cindy/voice-input-core';

import { clearCustomHttpAsrStrategyCache, CustomHttpAsrProvider } from '../CustomHttpAsrProvider.js';
import { classifyVoiceInputConnectionTestError } from '../voiceInputConnectionTest.js';

describe('CustomHttpAsrProvider', () => {
  beforeEach(() => {
    clearCustomHttpAsrStrategyCache();
  });

  it('sends WAV base64 input_audio to chat/completions for qwen-http-asr', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(
      JSON.stringify({
        choices: [{ message: { content: 'Hello from Qwen ASR.' } }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ));
    const events: AsrEvent[] = [];
    const provider = new CustomHttpAsrProvider({
      protocol: 'qwen-http-asr',
      endpointUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions',
      model: 'qwen3-asr-flash',
      apiKey: 'sk-sp-test',
      fetchImpl: fetchMock,
    });
    provider.onEvent((event) => events.push(event));

    await provider.start();
    expect(fetchMock).not.toHaveBeenCalled();

    const pcm = new Int16Array(1600).buffer;
    provider.appendAudio(pcm);
    await provider.flushAudio();
    await provider.stop();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions');
    expect(init?.method).toBe('POST');
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer sk-sp-test');
    const body = JSON.parse(String(init?.body)) as {
      model: string;
      stream: boolean;
      messages: Array<{ role: string; content: Array<{ type: string; input_audio: { data: string } }> }>;
    };
    expect(body.model).toBe('qwen3-asr-flash');
    expect(body.stream).toBe(false);
    expect(body.messages[0].content[0].type).toBe('input_audio');
    expect(body.messages[0].content[0].input_audio.data).toMatch(/^data:audio\/wav;base64,/);

    expect(events.some((e) => e.type === 'stable' && e.text === 'Hello from Qwen ASR.')).toBe(true);
  });

  it('sends multipart WAV upload for openai-http-transcriptions', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(
      JSON.stringify({ text: 'Local whisper transcript.' }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ));
    const events: AsrEvent[] = [];
    const provider = new CustomHttpAsrProvider({
      protocol: 'openai-http-transcriptions',
      endpointUrl: 'http://127.0.0.1:8000/v1/audio/transcriptions',
      model: 'whisper-large-v3-turbo',
      apiKey: 'local',
      sourceLanguage: 'en',
      fetchImpl: fetchMock,
    });
    provider.onEvent((event) => events.push(event));

    await provider.start();
    provider.appendAudio(new Int16Array(1600).buffer);
    await provider.flushAudio();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0];
    expect(init?.body).toBeInstanceOf(FormData);
    const form = init?.body as FormData;
    expect(form.get('model')).toBe('whisper-large-v3-turbo');
    expect(form.get('language')).toBe('en');
    expect(form.get('file')).toBeTruthy();
    expect(events.some((e) => e.type === 'stable' && e.text === 'Local whisper transcript.')).toBe(true);
  });

  it('probes on start when probeOnStart is true and surfaces classified HTTP errors', async () => {
    const okFetch = vi.fn<typeof fetch>(async () => new Response(
      JSON.stringify({ choices: [{ message: { content: '' } }] }),
      { status: 200 },
    ));
    const okProvider = new CustomHttpAsrProvider({
      protocol: 'qwen-http-asr',
      endpointUrl: 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1/chat/completions',
      model: 'qwen-audio-3.0-asr-flash',
      apiKey: 'sk-sp-test',
      probeOnStart: true,
      fetchImpl: okFetch,
    });
    await expect(okProvider.start()).resolves.toBeUndefined();
    expect(okFetch).toHaveBeenCalledTimes(1);

    const authFailFetch = vi.fn<typeof fetch>(async () => new Response(
      JSON.stringify({ error: { message: 'Invalid API key' } }),
      { status: 401 },
    ));
    const failProvider = new CustomHttpAsrProvider({
      protocol: 'qwen-http-asr',
      endpointUrl: 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1/chat/completions',
      model: 'qwen-audio-3.0-asr-flash',
      apiKey: 'bad-key',
      probeOnStart: true,
      fetchImpl: authFailFetch,
    });
    await expect(failProvider.start()).rejects.toThrow('HTTP 401: Invalid API key');
    expect(classifyVoiceInputConnectionTestError(new Error('HTTP 401: Invalid API key'))).toBe(
      'authentication-failed',
    );
  });

  it('routes qwen-audio-3.0-asr-flash to DashScope native multimodal-generation with input_audio and falls back to audio content if needed', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe(
        'https://token-plan.maas.qwencloudapi.com/api/v1/services/aigc/multimodal-generation/generation',
      );
      expect((init?.headers as Record<string, string>)['X-DashScope-SSE']).toBe('disable');
      const body = JSON.parse(String(init?.body)) as {
        input: { messages: Array<{ content: Array<Record<string, unknown>> }> };
        parameters: { format: string; sample_rate: string };
      };
      // Simulate first attempt (type: input_audio + required parameters.format) succeeding directly
      expect(body.input.messages[0].content[0].type).toBe('input_audio');
      expect(body.parameters).toEqual({ format: 'wav', sample_rate: '16000' });
      return new Response(
        JSON.stringify({
          output: {
            text: 'Transcribed via DashScope native.',
          },
        }),
        { status: 200 },
      );
    });
    const events: AsrEvent[] = [];
    const provider = new CustomHttpAsrProvider({
      protocol: 'qwen-http-asr',
      endpointUrl: 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1/chat/completions',
      model: 'qwen-audio-3.0-asr-flash',
      apiKey: 'sk-sp-test',
      fetchImpl: fetchMock,
    });
    provider.onEvent((event) => events.push(event));

    await provider.start();
    provider.appendAudio(new Int16Array(1600).buffer);
    await provider.flushAudio();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(events.some((e) => e.type === 'stable' && e.text === 'Transcribed via DashScope native.')).toBe(true);

    // Second call uses the cached DashScope native strategy in 1 request.
    fetchMock.mockClear();
    provider.appendAudio(new Int16Array(1600).buffer);
    await provider.flushAudio();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
