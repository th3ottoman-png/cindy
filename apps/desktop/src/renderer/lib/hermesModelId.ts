/**
 * Model ids left in Hermes slots by other engines (Claude Code, Codex, Pi). They name a
 * subscription model Hermes cannot run, so they read as "follow the home default".
 *
 * Only the other engines' own spellings count. A picked id starts with its endpoint
 * (`tokenhub/gpt-5`, `openrouter/x-ai/grok-4`), so any model a provider offers stays usable.
 */
export function isForeignHermesModelId(modelId: string | null | undefined): boolean {
  if (typeof modelId !== 'string') return false;
  return (
    modelId.startsWith('xai/') ||
    modelId.startsWith('claude-') ||
    modelId.startsWith('gpt-') ||
    modelId.startsWith('chatgpt/') ||
    modelId.startsWith('grok')
  );
}
