/**
 * Shared pure constants and types for expert drafts (no Node built-ins).
 * Kept separate from `expert-draft.ts` so browser/renderer bundles that
 * transitively import `imported-agents.ts` do not pull in `node:crypto`.
 */

export const EXPERT_DRAFT_LIMITS = {
  name: 80,
  description: 300,
  model: 120,
  tags: 10,
  tag: 40,
  prompt: 20_000,
} as const;

export interface ExpertDraft {
  slug: string;
  name: string;
  description: string;
  /** Route name from routing.yaml, or a model id. Omitted: runs on whatever model the session uses. */
  model?: string;
  tags: string[];
  memory: boolean;
  /** The system prompt (body of expert.md). */
  prompt: string;
}
