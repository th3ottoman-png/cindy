import { useCallback, useEffect, useState } from 'react';
import {
  PROVIDER_FILE_KINDS,
  projectProviderFileEndpoints,
  type ProviderFileEndpointView,
  type ProviderFileIssue,
  type ProviderFileKind,
} from '@cindy/model-providers';
import { Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { invalidateHermesModelCatalog } from '@/hooks/useHermesModelCatalog';
import { cn } from '@/lib/utils';
import {
  SETTINGS_ROW_CLASS,
  SETTINGS_ROW_HINT_CLASS,
  SETTINGS_ROW_LABEL_CLASS,
} from './settingsRowClasses';

export interface ProviderUpsertInput {
  id: string;
  kind: ProviderFileKind;
  baseUrl: string;
  keyEnv?: string;
  capabilities: {
    tools: boolean;
    vision: boolean;
    contextLength?: number;
  };
}

interface ProviderFormState {
  mode: 'add' | 'edit';
  id: string;
  kind: ProviderFileKind;
  baseUrl: string;
  keyEnv: string;
  tools: boolean;
  vision: boolean;
  contextLength: string;
}

function emptyForm(): ProviderFormState {
  return {
    mode: 'add',
    id: '',
    kind: 'openai-compatible',
    baseUrl: '',
    keyEnv: '',
    tools: true,
    vision: false,
    contextLength: '',
  };
}

function formFromEndpoint(ep: ProviderFileEndpointView): ProviderFormState {
  return {
    mode: 'edit',
    id: ep.id,
    kind: ep.kind,
    baseUrl: ep.baseUrl,
    keyEnv: ep.keyEnv ?? '',
    tools: ep.capabilities.tools,
    vision: ep.capabilities.vision,
    contextLength:
      typeof ep.capabilities.contextLength === 'number'
        ? String(ep.capabilities.contextLength)
        : '',
  };
}

export function formatEndpointCapabilities(
  capabilities: ProviderFileEndpointView['capabilities'],
): string {
  const parts: string[] = [];
  if (capabilities.tools) parts.push('tools');
  if (capabilities.vision) parts.push('vision');
  if (typeof capabilities.contextLength === 'number' && capabilities.contextLength > 0) {
    const k = Math.round(capabilities.contextLength / 1024);
    parts.push(
      capabilities.contextLength % 1024 === 0 ? `ctx ${k}k` : `ctx ${capabilities.contextLength}`,
    );
  }
  return parts.length > 0 ? parts.join(' · ') : 'text only';
}

/**
 * Pure presentational view for `~/.cindy-harness/providers.yaml` endpoints and
 * discovery status (ROADMAP 2.1b / 2.2b).
 */
export function HarnessProvidersCardView({
  endpoints,
  issues,
  loading = false,
  onRefresh,
  onUpsert,
  onRemove,
  onSelectModel,
}: {
  endpoints: readonly ProviderFileEndpointView[];
  issues: readonly ProviderFileIssue[];
  loading?: boolean;
  onRefresh?: () => void;
  onUpsert?: (entry: ProviderUpsertInput) => Promise<{ ok: boolean; error?: string }>;
  onRemove?: (id: string) => Promise<void>;
  onSelectModel?: (ep: ProviderFileEndpointView, modelId: string) => void;
}) {
  const [form, setForm] = useState<ProviderFormState | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [expandedModels, setExpandedModels] = useState<Record<string, boolean>>({});
  const [modelFilter, setModelFilter] = useState<Record<string, string>>({});

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form || !onUpsert) return;
    setFormError(null);
    const trimmedCtx = form.contextLength.trim();
    let contextLength: number | undefined;
    if (trimmedCtx) {
      const parsed = Number(trimmedCtx);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        setFormError('Context length must be a positive integer.');
        return;
      }
      contextLength = parsed;
    }
    setSaving(true);
    try {
      const res = await onUpsert({
        id: form.id.trim(),
        kind: form.kind,
        baseUrl: form.baseUrl.trim(),
        ...(form.keyEnv.trim() ? { keyEnv: form.keyEnv.trim() } : {}),
        capabilities: {
          tools: form.tools,
          vision: form.vision,
          ...(contextLength !== undefined ? { contextLength } : {}),
        },
      });
      if (res.ok) {
        setForm(null);
      } else {
        setFormError(res.error ?? 'Failed to save provider.');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      data-testid="harness-providers-card"
      className={cn(SETTINGS_ROW_CLASS, 'flex-col items-start gap-3')}
    >
      <div className="flex w-full items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex items-center gap-1.5">
            <span className={SETTINGS_ROW_LABEL_CLASS}>Provider Registry</span>
            <span className="text-11 text-[var(--text-tertiary)]">
              ({endpoints.length})
            </span>
          </div>
          <span className={SETTINGS_ROW_HINT_CLASS}>
            Configured endpoints from{' '}
            <code className="font-mono">~/.cindy-harness/providers.yaml</code>
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {onRefresh ? (
            <Button
              variant="secondary"
              tone="quiet"
              size="sm"
              onClick={onRefresh}
              disabled={loading}
              className="h-8 shrink-0 gap-1.5 px-2 text-12 text-[var(--settings-section-desc)]"
            >
              <RefreshCw size={13} className={cn(loading && 'animate-spin')} />
              Probe
            </Button>
          ) : null}
          {onUpsert ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setFormError(null);
                setForm(form?.mode === 'add' ? null : emptyForm());
              }}
              className="h-8 shrink-0 gap-1.5 text-12"
            >
              {form?.mode === 'add' ? <X size={13} /> : <Plus size={13} />}
              {form?.mode === 'add' ? 'Cancel' : 'Add Provider'}
            </Button>
          ) : null}
        </div>
      </div>

      {form && onUpsert ? (
        <form
          data-testid="harness-provider-form"
          onSubmit={(e) => void handleSubmit(e)}
          className="flex w-full flex-col gap-2.5 rounded-lg border border-[var(--settings-theme-card-border)] bg-[var(--settings-menu-bg)] p-3 text-12"
        >
          <div className="flex items-center justify-between">
            <span className="font-medium text-[var(--text-primary)]">
              {form.mode === 'add' ? 'Add Provider' : `Edit ${form.id}`}
            </span>
            <button
              type="button"
              onClick={() => {
                setForm(null);
                setFormError(null);
              }}
              className="text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
              aria-label="Close form"
            >
              <X size={14} />
            </button>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="flex flex-col gap-1">
              <span className="text-11 text-[var(--text-secondary)]">Provider ID</span>
              <input
                type="text"
                value={form.id}
                disabled={form.mode === 'edit'}
                onChange={(e) => setForm({ ...form, id: e.target.value })}
                placeholder="e.g. openrouter, lmstudio-local"
                className="h-8 rounded-lg border border-[var(--settings-theme-card-border)] bg-[var(--bg-card)] px-2.5 font-mono text-12 text-[var(--text-primary)] placeholder:text-[var(--text-placeholder)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)] disabled:opacity-60"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-11 text-[var(--text-secondary)]">Kind</span>
              <select
                value={form.kind}
                onChange={(e) => setForm({ ...form, kind: e.target.value as ProviderFileKind })}
                className="h-8 rounded-lg border border-[var(--settings-theme-card-border)] bg-[var(--bg-card)] px-2.5 text-12 text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
              >
                {PROVIDER_FILE_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {kind}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1 sm:col-span-2">
              <span className="text-11 text-[var(--text-secondary)]">Base URL</span>
              <input
                type="text"
                value={form.baseUrl}
                onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
                placeholder="https://api.example.com/v1 or http://127.0.0.1:1234"
                className="h-8 rounded-lg border border-[var(--settings-theme-card-border)] bg-[var(--bg-card)] px-2.5 font-mono text-12 text-[var(--text-primary)] placeholder:text-[var(--text-placeholder)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-11 text-[var(--text-secondary)]">
                API Key Env Var (optional)
              </span>
              <input
                type="text"
                value={form.keyEnv}
                onChange={(e) => setForm({ ...form, keyEnv: e.target.value })}
                placeholder="e.g. TOKENHUB_API_KEY"
                className="h-8 rounded-lg border border-[var(--settings-theme-card-border)] bg-[var(--bg-card)] px-2.5 font-mono text-12 text-[var(--text-primary)] placeholder:text-[var(--text-placeholder)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
              />
              <span className="text-10 text-[var(--text-tertiary)]">
                Env var name in <code className="font-mono">~/.hermes-cindy/.env</code> or shell (never the key itself).
              </span>
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-11 text-[var(--text-secondary)]">
                Context Length (optional)
              </span>
              <input
                type="text"
                inputMode="numeric"
                value={form.contextLength}
                onChange={(e) => setForm({ ...form, contextLength: e.target.value })}
                placeholder="e.g. 131072"
                className="h-8 rounded-lg border border-[var(--settings-theme-card-border)] bg-[var(--bg-card)] px-2.5 font-mono text-12 text-[var(--text-primary)] placeholder:text-[var(--text-placeholder)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex items-center gap-4">
              <label className="inline-flex items-center gap-1.5 text-12 text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={form.tools}
                  onChange={(e) => setForm({ ...form, tools: e.target.checked })}
                />
                Tools
              </label>
              <label className="inline-flex items-center gap-1.5 text-12 text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={form.vision}
                  onChange={(e) => setForm({ ...form, vision: e.target.checked })}
                />
                Vision
              </label>
            </div>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                tone="quiet"
                size="sm"
                onClick={() => {
                  setForm(null);
                  setFormError(null);
                }}
                className="h-8 text-12"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={saving || !form.id.trim() || !form.baseUrl.trim()}
                className="h-8 text-12"
              >
                {saving ? 'Saving…' : form.mode === 'add' ? 'Add Provider' : 'Save Changes'}
              </Button>
            </div>
          </div>

          {formError ? (
            <div className="text-11 text-red-500" role="alert">
              {formError}
            </div>
          ) : null}
        </form>
      ) : null}

      {endpoints.length > 0 ? (
        <div className="flex w-full flex-col gap-2">
          {endpoints.map((ep) => {
            const capText = formatEndpointCapabilities(ep.capabilities);
            const authText = ep.keyEnv ? `env: ${ep.keyEnv}` : 'keyless';
            const isExpanded = !!expandedModels[ep.id];
            const filter = (modelFilter[ep.id] ?? '').trim().toLowerCase();
            const filteredModels = filter
              ? ep.models.filter((m) => m.toLowerCase().includes(filter))
              : ep.models;

            return (
              <div
                key={ep.id}
                data-testid="harness-provider-row"
                className="flex flex-col gap-1.5 border border-[var(--settings-theme-card-border)] bg-[var(--settings-menu-bg)] px-3 py-2 text-12"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="font-medium text-[var(--text-primary)]">{ep.id}</span>
                    <span className="border border-[var(--settings-theme-card-border)] bg-[var(--bg-card)] px-1.5 py-0.5 font-mono text-10 text-[var(--text-secondary)]">
                      {ep.kind}
                    </span>
                    <span className="text-10 text-[var(--text-tertiary)]">
                      {ep.local ? 'local' : 'remote'}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span
                      data-testid={`harness-provider-status-${ep.id}`}
                      className="font-mono text-11 text-[var(--text-secondary)]"
                    >
                      {ep.status}
                    </span>
                    {onUpsert ? (
                      <button
                        type="button"
                        onClick={() => {
                          setFormError(null);
                          setConfirmRemoveId(null);
                          setForm(formFromEndpoint(ep));
                        }}
                        className="rounded p-1 text-[var(--text-tertiary)] hover:bg-[var(--bg-card)] hover:text-[var(--text-primary)]"
                        title={`Edit ${ep.id}`}
                        aria-label={`Edit ${ep.id}`}
                      >
                        <Pencil size={12} />
                      </button>
                    ) : null}
                    {onRemove ? (
                      confirmRemoveId === ep.id ? (
                        <span className="inline-flex items-center gap-1 text-11">
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmRemoveId(null);
                              void onRemove(ep.id);
                            }}
                            className="rounded bg-red-500/15 px-1.5 py-0.5 font-medium text-red-500 hover:bg-red-500/25"
                          >
                            Remove
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmRemoveId(null)}
                            className="rounded px-1 py-0.5 text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                          >
                            Cancel
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmRemoveId(ep.id)}
                          className="rounded p-1 text-[var(--text-tertiary)] hover:bg-[var(--bg-card)] hover:text-red-500"
                          title={`Remove ${ep.id}`}
                          aria-label={`Remove ${ep.id}`}
                        >
                          <Trash2 size={12} />
                        </button>
                      )
                    ) : null}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-11 text-[var(--text-tertiary)]">
                  <span className="truncate font-mono">{ep.baseUrl}</span>
                  <span>
                    {authText} · {capText}
                  </span>
                </div>

                {ep.status === 'online' && ep.models.length > 0 ? (
                  ep.models.length <= 5 ? (
                    <div
                      data-testid={`harness-provider-models-${ep.id}`}
                      className="font-mono text-11 text-[var(--text-secondary)]"
                    >
                      Models: {ep.models.join(', ')}
                    </div>
                  ) : (
                    <div
                      data-testid={`harness-provider-models-${ep.id}`}
                      className="flex flex-col gap-1.5 pt-0.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-11 text-[var(--text-secondary)]">
                          {ep.models.length} models available
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedModels((prev) => ({ ...prev, [ep.id]: !isExpanded }))
                          }
                          className="text-11 text-[var(--text-secondary)] underline-offset-2 hover:text-[var(--text-primary)] hover:underline"
                        >
                          {isExpanded ? 'Hide models' : 'Show models'}
                        </button>
                      </div>
                      {isExpanded ? (
                        <div className="flex flex-col gap-1.5 rounded border border-[var(--settings-theme-card-border)] bg-[var(--bg-card)] p-2">
                          <input
                            type="text"
                            value={modelFilter[ep.id] ?? ''}
                            onChange={(e) =>
                              setModelFilter((prev) => ({ ...prev, [ep.id]: e.target.value }))
                            }
                            placeholder="Filter models..."
                            className="h-7 rounded border border-[var(--settings-theme-card-border)] bg-[var(--settings-menu-bg)] px-2 font-mono text-11 text-[var(--text-primary)] placeholder:text-[var(--text-placeholder)] focus:outline-none focus:ring-1 focus:ring-[var(--focus-ring)]"
                          />
                          <div className="flex max-h-36 flex-wrap gap-1 overflow-y-auto">
                            {filteredModels.map((modelId) =>
                              onSelectModel ? (
                                <button
                                  key={modelId}
                                  type="button"
                                  onClick={() => onSelectModel(ep, modelId)}
                                  title={`Use ${modelId} as Home Default Model`}
                                  className="rounded border border-[var(--settings-theme-card-border)] bg-[var(--settings-menu-bg)] px-1.5 py-0.5 font-mono text-11 text-[var(--text-secondary)] hover:border-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                                >
                                  {modelId}
                                </button>
                              ) : (
                                <span
                                  key={modelId}
                                  className="rounded border border-[var(--settings-theme-card-border)] bg-[var(--settings-menu-bg)] px-1.5 py-0.5 font-mono text-11 text-[var(--text-secondary)]"
                                >
                                  {modelId}
                                </span>
                              ),
                            )}
                            {filteredModels.length === 0 ? (
                              <span className="text-11 text-[var(--text-tertiary)]">
                                No models match "{modelFilter[ep.id]}"
                              </span>
                            ) : null}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  )
                ) : null}

                {ep.status !== 'online' && ep.error ? (
                  <div
                    data-testid={`harness-provider-error-${ep.id}`}
                    className="text-11 text-[var(--text-tertiary)]"
                  >
                    {ep.error}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="flex w-full items-center justify-between border border-dashed border-[var(--settings-theme-card-border)] px-3 py-2.5 text-12 text-[var(--text-tertiary)]">
          <span>
            No endpoints configured in ~/.cindy-harness/providers.yaml.
          </span>
        </div>
      )}

      {issues.length > 0 ? (
        <div
          data-testid="harness-provider-issues"
          className="flex w-full flex-col gap-1 border border-[var(--settings-theme-card-border)] bg-[var(--settings-menu-bg)] px-3 py-2 text-11 text-[var(--text-secondary)]"
        >
          {issues.map((issue, idx) => (
            <div key={`${issue.entry}-${idx}`} data-testid="harness-provider-issue">
              <span className="font-mono font-medium text-[var(--text-primary)]">
                {issue.entry}:
              </span>{' '}
              <span>{issue.message}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function HarnessProvidersCard({
  onEndpointsChange,
  onSelectModel,
}: {
  onEndpointsChange?: (endpoints: ProviderFileEndpointView[]) => void;
  onSelectModel?: (ep: ProviderFileEndpointView, modelId: string) => void;
} = {}) {
  const [endpoints, setEndpoints] = useState<ProviderFileEndpointView[]>([]);
  const [issues, setIssues] = useState<ProviderFileIssue[]>([]);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    const api = window.electronAPI?.maker?.providers;
    if (!api) return;
    setLoading(true);
    try {
      const [fileResult, probes] = await Promise.all([
        api.list(),
        api.discover().catch(() => []),
      ]);
      const projected = projectProviderFileEndpoints(fileResult.providers ?? [], probes);
      setEndpoints(projected);
      setIssues(fileResult.issues ?? []);
      onEndpointsChange?.(projected);
    } catch {
      // Keep existing state when IPC is unavailable.
    } finally {
      setLoading(false);
    }
  }, [onEndpointsChange]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleUpsert = useCallback(
    async (entry: ProviderUpsertInput): Promise<{ ok: boolean; error?: string }> => {
      const api = window.electronAPI?.maker?.providers;
      if (!api?.upsert) return { ok: false, error: 'Provider API unavailable.' };
      const res = await api.upsert(entry);
      if (res.issues.length > 0) {
        return { ok: false, error: res.issues[0]?.message ?? 'Invalid provider configuration.' };
      }
      invalidateHermesModelCatalog();
      await refresh();
      return { ok: true };
    },
    [refresh],
  );

  const handleRemove = useCallback(
    async (id: string) => {
      const api = window.electronAPI?.maker?.providers;
      if (!api?.remove) return;
      await api.remove(id);
      invalidateHermesModelCatalog();
      await refresh();
    },
    [refresh],
  );

  return (
    <HarnessProvidersCardView
      endpoints={endpoints}
      issues={issues}
      loading={loading}
      onRefresh={() => void refresh()}
      onUpsert={handleUpsert}
      onRemove={handleRemove}
      onSelectModel={onSelectModel}
    />
  );
}
