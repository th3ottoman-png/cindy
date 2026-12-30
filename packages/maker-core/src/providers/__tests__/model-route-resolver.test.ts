import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { normalizeBaseUrl, resolveModelRoute } from '../model-route-resolver.js';

describe('model-route-resolver', () => {
  it('normalizes base URLs to include /v1 without trailing slash', () => {
    expect(normalizeBaseUrl('http://127.0.0.1:1234')).toBe('http://127.0.0.1:1234/v1');
    expect(normalizeBaseUrl('http://127.0.0.1:1234/')).toBe('http://127.0.0.1:1234/v1');
    expect(normalizeBaseUrl('http://127.0.0.1:1234/v1')).toBe('http://127.0.0.1:1234/v1');
    expect(normalizeBaseUrl('http://127.0.0.1:1234/v1/')).toBe('http://127.0.0.1:1234/v1');
  });

  it('returns null for empty, undefined, or hermes-default sentinel', () => {
    expect(resolveModelRoute(undefined)).toBeNull();
    expect(resolveModelRoute('')).toBeNull();
    expect(resolveModelRoute('hermes-default')).toBeNull();
  });

  it('resolves a route name and model defined in routing.yaml and providers.yaml', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-route-test-'));
    try {
      fs.writeFileSync(
        path.join(tmpDir, 'providers.yaml'),
        `providers:
  - id: lmstudio-local
    kind: lmstudio
    baseUrl: http://127.0.0.1:1234
    capabilities:
      contextLength: 65536
`,
      );
      fs.writeFileSync(
        path.join(tmpDir, 'routing.yaml'),
        `routes:
  local-small: { provider: lmstudio-local, model: qwen3-8b }
rules:
  title: local-small
`,
      );

      // Resolve by route name
      const routeByName = resolveModelRoute('local-small', { harnessDir: tmpDir });
      expect(routeByName).toEqual({
        model: 'qwen3-8b',
        provider: 'custom',
        baseUrl: 'http://127.0.0.1:1234/v1',
        providerId: 'lmstudio-local',
        contextLength: 65536,
      });

      // Resolve by model name matching the route
      const routeByModel = resolveModelRoute('qwen3-8b', { harnessDir: tmpDir });
      expect(routeByModel).toEqual({
        model: 'qwen3-8b',
        provider: 'custom',
        baseUrl: 'http://127.0.0.1:1234/v1',
        providerId: 'lmstudio-local',
        contextLength: 65536,
      });

      // Resolve by provider/model prefix (including slash in model name)
      const routeByPrefix = resolveModelRoute('lmstudio-local/other-model', { harnessDir: tmpDir });
      expect(routeByPrefix).toEqual({
        model: 'other-model',
        provider: 'custom',
        baseUrl: 'http://127.0.0.1:1234/v1',
        providerId: 'lmstudio-local',
        contextLength: 65536,
      });

      const routeWithSlashInModel = resolveModelRoute('lmstudio-local/google/gemma-4-26b-a4b-qat', { harnessDir: tmpDir });
      expect(routeWithSlashInModel).toEqual({
        model: 'google/gemma-4-26b-a4b-qat',
        provider: 'custom',
        baseUrl: 'http://127.0.0.1:1234/v1',
        providerId: 'lmstudio-local',
        contextLength: 65536,
      });

      // Resolve by discovered endpoint models without provider prefix
      const routeByDiscovery = resolveModelRoute('google/gemma-4-26b-a4b-qat', {
        harnessDir: tmpDir,
        endpointModels: new Map([['lmstudio-local', ['google/gemma-4-26b-a4b-qat']]]),
      });
      expect(routeByDiscovery).toEqual({
        model: 'google/gemma-4-26b-a4b-qat',
        provider: 'custom',
        baseUrl: 'http://127.0.0.1:1234/v1',
        providerId: 'lmstudio-local',
        contextLength: 65536,
      });

      // Unmatched model returns null (home default)
      expect(resolveModelRoute('deepseek-flash', { harnessDir: tmpDir })).toBeNull();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('runs a picked `<endpoint>/<model>` id on that endpoint, with the key the caller supplies', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-route-key-'));
    try {
      const entry = (id: string) => `  - id: ${id}
    kind: openai-compatible
    baseUrl: https://${id}.example/v1
    keyEnv: ${id.toUpperCase()}_KEY
    capabilities: { tools: true }
`;
      // `qwen` is an endpoint here and also a vendor prefix on OpenRouter.
      fs.writeFileSync(
        path.join(tmpDir, 'providers.yaml'),
        `providers:\n${entry('openrouter')}${entry('qwen')}`,
      );
      const env = { OPENROUTER_KEY: 'sk-or', QWEN_KEY: 'sk-qwen' };
      expect(resolveModelRoute('openrouter/qwen/qwen3.7-max', { harnessDir: tmpDir, env })).toEqual({
        model: 'qwen/qwen3.7-max',
        provider: 'custom',
        baseUrl: 'https://openrouter.example/v1',
        apiKey: 'sk-or',
        keyEnv: 'OPENROUTER_KEY',
        providerId: 'openrouter',
      });
      expect(resolveModelRoute('qwen/qwen3.7-max', { harnessDir: tmpDir, env })).toMatchObject({
        model: 'qwen3.7-max',
        apiKey: 'sk-qwen',
        providerId: 'qwen',
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
