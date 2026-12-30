import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  formatContextLength,
  formatPricePerMillion,
  formatRelativeDays,
  OPENROUTER_BASE_URL,
  type OpenRouterCatalogModel,
} from '@cindy/maker-core/openrouter-catalog';
import { Check, RefreshCw, Search, X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { invalidateHermesModelCatalog } from '@/hooks/useHermesModelCatalog';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';

type CatalogFilter = 'all' | 'free' | 'tools' | 'vision';
type CatalogSort = 'newest' | 'cheapest' | 'context' | 'name';

export function filterAndSortOpenRouterModels(
  models: readonly OpenRouterCatalogModel[],
  opts: { query: string; filter: CatalogFilter; sort: CatalogSort },
): OpenRouterCatalogModel[] {
  const q = opts.query.trim().toLowerCase();
  const filtered = models.filter((m) => {
    if (opts.filter === 'free' && !m.isFree) return false;
    if (opts.filter === 'tools' && !m.supportsTools) return false;
    if (opts.filter === 'vision' && !m.supportsVision) return false;
    if (q && !m.name.toLowerCase().includes(q) && !m.id.toLowerCase().includes(q)) {
      return false;
    }
    return true;
  });

  return [...filtered].sort((a, b) => {
    if (opts.sort === 'newest') {
      return (b.created ?? 0) - (a.created ?? 0) || a.name.localeCompare(b.name);
    }
    if (opts.sort === 'cheapest') {
      const pa = a.promptPerMillion ?? Number.POSITIVE_INFINITY;
      const pb = b.promptPerMillion ?? Number.POSITIVE_INFINITY;
      if (pa !== pb) return pa - pb;
      const ca = a.completionPerMillion ?? Number.POSITIVE_INFINITY;
      const cb = b.completionPerMillion ?? Number.POSITIVE_INFINITY;
      return ca - cb || a.name.localeCompare(b.name);
    }
    if (opts.sort === 'context') {
      return (b.contextLength ?? 0) - (a.contextLength ?? 0) || a.name.localeCompare(b.name);
    }
    return a.name.localeCompare(b.name);
  });
}

export function OpenRouterModelsDialog({
  open,
  onClose,
  onApplied,
}: {
  open: boolean;
  onClose: () => void;
  onApplied?: (modelId: string) => void;
}) {
  const [models, setModels] = useState<OpenRouterCatalogModel[]>([]);
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<CatalogFilter>('all');
  const [sort, setSort] = useState<CatalogSort>('newest');
  const [openRouterRegistered, setOpenRouterRegistered] = useState<boolean | null>(null);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [activeModelId, setActiveModelId] = useState<string | null>(null);

  const loadCatalog = useCallback(async () => {
    const providersApi = window.electronAPI?.maker?.providers;
    if (!providersApi?.openRouterCatalog) return;
    setLoading(true);
    setError(null);
    try {
      const [catalog, listRes] = await Promise.all([
        providersApi.openRouterCatalog(),
        providersApi.list().catch(() => ({ providers: [], issues: [] })),
      ]);
      if (catalog.error) {
        setError(catalog.error);
      }
      setModels(catalog.models ?? []);
      setFetchedAt(catalog.fetchedAt);
      setOpenRouterRegistered((listRes.providers ?? []).some((p) => p.id === 'openrouter'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load OpenRouter models');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void loadCatalog();
  }, [open, loadCatalog]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const counts = useMemo(() => {
    let free = 0;
    let tools = 0;
    let vision = 0;
    for (const m of models) {
      if (m.isFree) free++;
      if (m.supportsTools) tools++;
      if (m.supportsVision) vision++;
    }
    return { all: models.length, free, tools, vision };
  }, [models]);

  const visibleModels = useMemo(
    () => filterAndSortOpenRouterModels(models, { query, filter, sort }),
    [models, query, filter, sort],
  );

  const ensureOpenRouterRegistered = async (): Promise<boolean> => {
    const providersApi = window.electronAPI?.maker?.providers;
    if (!providersApi?.upsert) return false;
    const res = await providersApi.upsert({
      id: 'openrouter',
      kind: 'openai-compatible',
      baseUrl: OPENROUTER_BASE_URL,
      keyEnv: 'OPENROUTER_API_KEY',
      capabilities: { tools: true, vision: true },
    });
    if (res.issues.length > 0) {
      toast.error(res.issues[0]?.message ?? 'Failed to register OpenRouter');
      return false;
    }
    setOpenRouterRegistered(true);
    return true;
  };

  const handleUseModel = async (model: OpenRouterCatalogModel) => {
    setApplyingId(model.id);
    try {
      if (!openRouterRegistered) {
        const ok = await ensureOpenRouterRegistered();
        if (!ok) return;
      }
      await window.electronAPI.maker.hermesConfig.setDefaultRoute({
        model: model.id,
        provider: 'openrouter',
        baseUrl: OPENROUTER_BASE_URL,
      });
      invalidateHermesModelCatalog();
      setActiveModelId(model.id);
      toast.success(
        `Hermes default set to ${model.id} via openrouter (requires OPENROUTER_API_KEY in ~/.hermes-cindy/.env)`,
      );
      onApplied?.(model.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to set OpenRouter model');
    } finally {
      setApplyingId(null);
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="OpenRouter Models"
        onClick={(e) => e.stopPropagation()}
        className="flex h-[82vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-[var(--settings-theme-card-border)] bg-[var(--settings-bg)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[var(--settings-theme-card-border)] px-5 py-3.5">
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex items-center gap-2">
              <h2 className="text-16 font-medium text-[var(--text-primary)]">
                OpenRouter Models
              </h2>
              {models.length > 0 ? (
                <span className="rounded-full border border-[var(--settings-theme-card-border)] bg-[var(--settings-menu-bg)] px-2 py-0.5 text-11 text-[var(--text-secondary)]">
                  {models.length}
                </span>
              ) : null}
            </div>
            <span className="text-12 text-[var(--text-tertiary)]">
              Live pricing ($ / 1M tokens) and context windows from openrouter.ai
              {fetchedAt ? ` · updated ${new Date(fetchedAt).toLocaleTimeString()}` : ''}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {openRouterRegistered === false ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void ensureOpenRouterRegistered()}
                className="h-8 text-12"
              >
                Register OpenRouter
              </Button>
            ) : null}
            <Button
              variant="secondary"
              tone="quiet"
              size="sm"
              onClick={() => void loadCatalog()}
              disabled={loading}
              className="h-8 gap-1.5 text-12"
            >
              <RefreshCw size={13} className={cn(loading && 'animate-spin')} />
              Refresh
            </Button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close OpenRouter Models"
              className="rounded-lg p-1.5 text-[var(--text-tertiary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Search, Filter & Sort bar */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[var(--settings-theme-card-border)] px-5 py-3">
          <div className="relative min-w-[220px] flex-1">
            <Search
              size={14}
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]"
            />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search models..."
              className="h-8 w-full rounded-lg border border-[var(--settings-theme-card-border)] bg-[var(--settings-menu-bg)] pl-8 pr-3 text-12 text-[var(--text-primary)] placeholder:text-[var(--text-placeholder)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
            />
          </div>

          <div className="flex items-center gap-1">
            {(
              [
                ['all', `All (${counts.all})`],
                ['free', `Free (${counts.free})`],
                ['tools', `Tools (${counts.tools})`],
                ['vision', `Vision (${counts.vision})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={cn(
                  'rounded-lg px-2.5 py-1 text-12 transition-colors',
                  filter === key
                    ? 'bg-[var(--bg-card)] font-medium text-[var(--text-primary)] border border-[var(--settings-theme-card-border)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                )}
              >
                {label}
              </button>
            ))}
          </div>

          <select
            aria-label="Sort OpenRouter models"
            value={sort}
            onChange={(e) => setSort(e.target.value as CatalogSort)}
            className="h-8 rounded-lg border border-[var(--settings-theme-card-border)] bg-[var(--settings-menu-bg)] px-2.5 text-12 text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]"
          >
            <option value="newest">Newest</option>
            <option value="cheapest">Price: Low to High</option>
            <option value="context">Context: High to Low</option>
            <option value="name">Name (A-Z)</option>
          </select>
        </div>

        {/* Table body */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-2">
          {error ? (
            <div className="my-3 rounded-lg border border-[var(--settings-theme-card-border)] bg-[var(--settings-menu-bg)] px-3 py-2 text-12 text-red-500">
              {error}
            </div>
          ) : null}

          {loading && models.length === 0 ? (
            <div className="flex h-48 items-center justify-center gap-2 text-13 text-[var(--text-secondary)]">
              <Spinner size="sm" />
              Loading live OpenRouter models…
            </div>
          ) : visibleModels.length === 0 ? (
            <div className="flex h-48 items-center justify-center text-13 text-[var(--text-tertiary)]">
              No models match your filter.
            </div>
          ) : (
            <table className="w-full border-collapse text-left text-12">
              <thead className="sticky top-0 bg-[var(--settings-bg)] text-11 font-medium text-[var(--text-tertiary)]">
                <tr className="border-b border-[var(--settings-theme-card-border)]">
                  <th className="py-2 pr-3 font-medium">Model Name</th>
                  <th className="py-2 px-3 text-right font-medium">Input / 1M</th>
                  <th className="py-2 px-3 text-right font-medium">Output / 1M</th>
                  <th className="py-2 px-3 text-right font-medium">Context</th>
                  <th className="py-2 px-3 text-right font-medium">Released</th>
                  <th className="py-2 pl-3 text-right font-medium" />
                </tr>
              </thead>
              <tbody>
                {visibleModels.map((m) => {
                  const isApplying = applyingId === m.id;
                  const isActive = activeModelId === m.id;
                  return (
                    <tr
                      key={m.id}
                      className="border-b border-[var(--settings-theme-card-border)]/60 hover:bg-[var(--surface-hover)]"
                    >
                      <td className="py-2.5 pr-3">
                        <div className="flex flex-col gap-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-[var(--text-primary)]">
                              {m.name}
                            </span>
                            {m.isFree ? (
                              <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-10 font-medium text-emerald-500">
                                Free
                              </span>
                            ) : null}
                            {m.supportsTools ? (
                              <span className="rounded border border-[var(--settings-theme-card-border)] px-1.5 py-0.5 text-10 text-[var(--text-tertiary)]">
                                tools
                              </span>
                            ) : null}
                            {m.supportsVision ? (
                              <span className="rounded border border-[var(--settings-theme-card-border)] px-1.5 py-0.5 text-10 text-[var(--text-tertiary)]">
                                vision
                              </span>
                            ) : null}
                          </div>
                          <span className="font-mono text-11 text-[var(--text-tertiary)]">
                            {m.id}
                          </span>
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono text-[var(--text-secondary)]">
                        {formatPricePerMillion(m.promptPerMillion)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono text-[var(--text-secondary)]">
                        {formatPricePerMillion(m.completionPerMillion)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono text-[var(--text-secondary)]">
                        {formatContextLength(m.contextLength)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right text-[var(--text-tertiary)]">
                        {formatRelativeDays(m.created)}
                      </td>
                      <td className="whitespace-nowrap py-2.5 pl-3 text-right">
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={isApplying}
                          onClick={() => void handleUseModel(m)}
                          className="h-7 gap-1 px-2.5 text-11"
                        >
                          {isActive ? <Check size={12} /> : null}
                          {isApplying ? 'Applying…' : isActive ? 'Selected' : 'Use in Hermes'}
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
