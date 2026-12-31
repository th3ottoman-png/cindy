import { describe, expect, it } from 'vitest';

import {
  isVoiceInputCustomHttpAsrProtocol,
  resolveVoiceInputCustomHttpAsrUrl,
  validateVoiceInputCustomAsrConfig,
  validateVoiceInputCustomAsrWebsocketUrl,
} from '../voiceInputCustomAsr.js';

describe('custom ASR WebSocket URL validation', () => {
  it.each(['sig', 'signature', 'password', 'X-Amz-Signature'])(
    'rejects credential query parameter %s',
    (key) => {
      expect(validateVoiceInputCustomAsrWebsocketUrl(`wss://asr.example.test/stream?${key}=secret`))
        .toContain('unsupported query parameters');
    },
  );

  it('allows known non-secret protocol and tenant routing query parameters', () => {
    expect(validateVoiceInputCustomAsrWebsocketUrl(
      'wss://asr.example.test/stream?model=qwen3-asr-flash-realtime&intent=transcription&tenant=one',
    )).toBeNull();
  });

  it('rejects unknown and signed URL query parameters', () => {
    expect(validateVoiceInputCustomAsrWebsocketUrl(
      'wss://asr.example.test/stream?X-Goog-Signature=secret',
    )).toContain('unsupported query parameters');
    expect(validateVoiceInputCustomAsrWebsocketUrl(
      'wss://asr.example.test/stream?custom-routing=value',
    )).toContain('unsupported query parameters');
  });

  it('allows loopback ws IPv6 literals', () => {
    expect(validateVoiceInputCustomAsrWebsocketUrl('ws://[::1]/stream')).toBeNull();
  });

  it('allows valid loopback IPv4 and rejects out-of-range octets', () => {
    expect(validateVoiceInputCustomAsrWebsocketUrl('ws://127.0.0.1/stream')).toBeNull();
    expect(validateVoiceInputCustomAsrWebsocketUrl('ws://127.255.255.255/stream')).toBeNull();
    expect(validateVoiceInputCustomAsrWebsocketUrl('ws://127.999.999.999/stream')).not.toBeNull();
  });
});

describe('custom HTTP ASR protocol validation and URL resolution', () => {
  it('accepts https and loopback http URLs for HTTP ASR protocols and rejects ws/non-loopback http', () => {
    expect(isVoiceInputCustomHttpAsrProtocol('qwen-http-asr')).toBe(true);
    expect(isVoiceInputCustomHttpAsrProtocol('openai-http-transcriptions')).toBe(true);
    expect(isVoiceInputCustomHttpAsrProtocol('qwen-realtime')).toBe(false);

    expect(
      validateVoiceInputCustomAsrWebsocketUrl(
        'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1',
        'qwen-http-asr',
      ),
    ).toBeNull();
    expect(
      validateVoiceInputCustomAsrWebsocketUrl('http://127.0.0.1:8000/v1', 'openai-http-transcriptions'),
    ).toBeNull();
    expect(
      validateVoiceInputCustomAsrWebsocketUrl('http://example.com/v1', 'qwen-http-asr'),
    ).toContain('https');
    expect(
      validateVoiceInputCustomAsrWebsocketUrl('wss://example.com/realtime', 'qwen-http-asr'),
    ).toContain('https');
  });

  it('appends the expected endpoint path without duplicating it', () => {
    expect(
      resolveVoiceInputCustomHttpAsrUrl({
        protocol: 'qwen-http-asr',
        websocketUrl: 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1',
        model: 'qwen-audio-3.0-asr-flash',
      }),
    ).toBe('https://token-plan.maas.qwencloudapi.com/compatible-mode/v1/chat/completions');

    expect(
      resolveVoiceInputCustomHttpAsrUrl({
        protocol: 'qwen-http-asr',
        websocketUrl: 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1/chat/completions',
        model: 'qwen-audio-3.0-asr-flash',
      }),
    ).toBe('https://token-plan.maas.qwencloudapi.com/compatible-mode/v1/chat/completions');

    expect(
      resolveVoiceInputCustomHttpAsrUrl({
        protocol: 'openai-http-transcriptions',
        websocketUrl: 'http://127.0.0.1:8000/v1/',
        model: 'whisper-1',
      }),
    ).toBe('http://127.0.0.1:8000/v1/audio/transcriptions');
  });

  it('validates complete HTTP custom ASR config objects', () => {
    expect(
      validateVoiceInputCustomAsrConfig({
        protocol: 'qwen-http-asr',
        websocketUrl: 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1',
        model: 'qwen-audio-3.0-asr-flash',
      }),
    ).toEqual({
      ok: true,
      value: {
        protocol: 'qwen-http-asr',
        websocketUrl: 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1',
        model: 'qwen-audio-3.0-asr-flash',
      },
    });
  });
});
