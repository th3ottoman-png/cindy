import { describe, expect, it } from 'vitest';

import { resolveHermesDefaultRouteWrite } from '../hermesDefaultRoute';

const home = { provider: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1' };
const tokenhub = {
  model: 'hy4-flash',
  provider: 'custom',
  baseUrl: 'https://tokenhub.example/v1',
  keyEnv: 'TOKENHUB_API_KEY',
};
const resolve = (id: string) => (id === 'tokenhub/hy4-flash' ? tokenhub : null);

describe('resolveHermesDefaultRouteWrite', () => {
  it('writes a picked endpoint model with its own endpoint, not the old provider', () => {
    expect(resolveHermesDefaultRouteWrite({ model: 'tokenhub/hy4-flash' }, home, resolve)).toEqual(tokenhub);
  });

  it('treats a providers.yaml id from Settings the same way', () => {
    expect(
      resolveHermesDefaultRouteWrite({ model: 'hy4-flash', provider: 'tokenhub' }, home, resolve),
    ).toEqual(tokenhub);
  });

  it('never carries the resolved key', () => {
    const withKey = () => ({ ...tokenhub, apiKey: 'sk-secret' });
    expect(JSON.stringify(resolveHermesDefaultRouteWrite({ model: 'x' }, home, withKey))).not.toContain('sk-secret');
  });

  it('keeps a built-in Hermes provider and a bare id of the home provider', () => {
    expect(
      resolveHermesDefaultRouteWrite({ model: 'deepseek-chat', provider: 'deepseek' }, home, resolve),
    ).toEqual({ model: 'deepseek-chat', provider: 'deepseek' });
    expect(resolveHermesDefaultRouteWrite({ model: 'some/model' }, home, resolve)).toEqual({
      model: 'some/model',
      ...home,
    });
    expect(resolveHermesDefaultRouteWrite({ model: 'some/model' }, {}, resolve)).toBeNull();
  });
});
