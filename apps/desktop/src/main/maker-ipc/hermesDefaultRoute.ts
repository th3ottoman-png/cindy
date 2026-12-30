/**
 * The Hermes home default (`model:` in config.yaml) as written for a picked model.
 *
 * Hermes only knows its own built-in provider names, so an endpoint from providers.yaml is
 * written as `custom` + base_url + key_env. Writing the endpoint id there (or the previous
 * provider next to a new model) gives a default that no turn can run on.
 */

import type { ResolvedModelRoute } from '@cindy/maker-core/model-route-resolver';

export interface HermesDefaultRouteInput {
  model: string;
  provider?: string;
  baseUrl?: string;
}

export interface HermesDefaultRouteWrite {
  model: string;
  provider: string;
  baseUrl?: string;
  keyEnv?: string;
}

export function resolveHermesDefaultRouteWrite(
  input: HermesDefaultRouteInput,
  current: { provider?: string; baseUrl?: string; keyEnv?: string },
  resolve: (model: string) => ResolvedModelRoute | null,
): HermesDefaultRouteWrite | null {
  const route = resolve(input.provider ? `${input.provider}/${input.model}` : input.model);
  if (route) {
    return {
      model: route.model,
      provider: route.provider,
      baseUrl: route.baseUrl,
      ...(route.keyEnv ? { keyEnv: route.keyEnv } : {}),
    };
  }
  if (input.provider) {
    // A provider Hermes knows itself (deepseek, nous, ...).
    return {
      model: input.model,
      provider: input.provider,
      ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
    };
  }
  // A bare id from the home provider's own list stays on that provider.
  if (!current.provider) return null;
  return {
    model: input.model,
    provider: current.provider,
    ...(current.baseUrl ? { baseUrl: current.baseUrl } : {}),
    ...(current.keyEnv ? { keyEnv: current.keyEnv } : {}),
  };
}
