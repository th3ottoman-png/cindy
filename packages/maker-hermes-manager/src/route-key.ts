/**
 * Identity of the model route a Hermes session runs on.
 *
 * Hermes binds a session to the model, provider and API key it was launched with:
 * a resume with other flags is refused, and (probed on 1.1.2, 2026-12-30) `/model <x>`
 * may move the session to a different provider, while a resume without flags keeps
 * the old model after config.yaml changed. Comparing this key is therefore the one
 * test for "can this session be resumed, or does it need a fresh one".
 */

import { createHash } from 'node:crypto';

import type { HermesDefaultRoute } from './hermes-config.js';

export interface SessionRouteFields {
  model?: string;
  provider?: string;
  baseUrl?: string;
  apiKey?: string;
}

/** Short one-way id, so a rotated key is noticed without storing the key itself. */
function keyId(apiKey: string | undefined): string {
  return apiKey ? createHash('sha256').update(apiKey).digest('hex').slice(0, 12) : '';
}

export function hermesRouteKey(session: SessionRouteFields, home: HermesDefaultRoute): string {
  if (!session.model) {
    return JSON.stringify(['home', home.model ?? '', home.provider ?? '', home.baseUrl ?? '']);
  }
  // A model without its own provider runs on the home's provider.
  const provider = session.provider ?? home.provider ?? '';
  const baseUrl = session.provider ? session.baseUrl ?? '' : session.baseUrl ?? home.baseUrl ?? '';
  return JSON.stringify(['session', session.model, provider, baseUrl, keyId(session.apiKey)]);
}
