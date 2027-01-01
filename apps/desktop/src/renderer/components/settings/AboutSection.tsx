/**
 * AboutSection — Settings → About tab content.
 *
 * 版本号:
 *   - 应用版本号:仅国内版显示,值由 window.electronAPI.appDisplayVersion 同步注入
 *   - Claude Code / Codex 版本号: spawn 当前应用使用的 binary `--version`,再比较当前通道的
 *     线上版本;菜单样式与 Pi 共用 HarnessVersionMenuRow,更新仍是重启后由启动流程安装
 *   - Pi 版本号与内核更新由 PiKernelVersionRow 管理
 *
 * 卡片样式与 NotificationSection / FeishuBotSection 同级 (rounded-xl / Board border)。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink } from 'lucide-react';

import { cn } from '@/lib/utils';
import { toast } from '@/lib/toast';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { useConfirmDialog } from '@/components/ui/confirm-dialog-provider';
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu';
import { useExperimentalFlag } from '@/hooks/useExperimentalFeatures';
import { OpenLogsRow } from '@/components/log-support/LogSupportActions';
import { PiKernelVersionRow } from './PiKernelVersionRow';
import { HARNESS_MENU_ITEM_CLASS, HarnessMenuFootnote, HarnessVersionMenuItem, HarnessVersionMenuRow } from './HarnessVersionMenuRow';
import { LEGAL_LINKS } from '../../../shared/legalLinks';

type UpdatableAgentKind = 'claude-code' | 'codex';

interface AgentVersionState {
  loading: boolean;
  version: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  checking: boolean;
  checkFailed: boolean;
  /** This build has no update channel at all (dev / endpoint blank): not an error. */
  checkUnavailable: boolean;
  /** Last successful online comparison (renderer clock); a failed check keeps the previous one. */
  checkedAt: number | null;
  error?: string;
}

const INITIAL: AgentVersionState = {
  loading: true,
  version: null,
  latestVersion: null,
  updateAvailable: false,
  checking: false,
  checkFailed: false,
  checkUnavailable: false,
  checkedAt: null,
};

function useAgentBinaryVersion(kind: UpdatableAgentKind): { state: AgentVersionState; check: () => void } {
  const [state, setState] = useState<AgentVersionState>(INITIAL);
  const mounted = useRef(false);
  const checkPending = useRef(false);

  const check = useCallback(() => {
    if (checkPending.current) return;
    checkPending.current = true;
    setState((prev) => ({ ...prev, checking: true }));
    void window.electronAPI.maker.agent
      .getBinaryVersion(kind, { checkLatest: true })
      .then(
        (latest) => {
          if (!mounted.current) return;
          const failed = latest.latestCheckFailed;
          setState((prev) => ({
            ...prev,
            loading: false,
            version: latest.version,
            error: latest.error,
            // Keep the last known channel version and check time so the menu
            // still shows what we last saw. Do not keep Update enabled: a
            // harness relaunch re-checks the manifest, so a stale
            // updateAvailable can confirm a version that is not installable
            // while offline.
            latestVersion: failed ? prev.latestVersion : latest.latestVersion,
            updateAvailable: failed ? false : latest.updateAvailable,
            checkFailed: failed,
            checkUnavailable: latest.latestCheckUnavailable,
            checkedAt: failed ? prev.checkedAt : Date.now(),
            checking: false,
          }));
        },
        () => {
          if (mounted.current) {
            setState((prev) => ({ ...prev, checking: false, checkFailed: true, checkUnavailable: false, updateAvailable: false }));
          }
        },
      )
      .finally(() => {
        checkPending.current = false;
      });
  }, [kind]);

  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    // Local first so the version shows immediately even offline; the online
    // comparison follows and only ever adds the update action.
    void window.electronAPI.maker.agent
      .getBinaryVersion(kind)
      .then(
        (res) => {
          if (cancelled) return;
          setState((prev) => ({ ...prev, loading: false, version: res.version, error: res.error }));
        },
        (err: unknown) => {
          if (cancelled) return;
          const message = err instanceof Error ? err.message : String(err);
          setState((prev) => ({ ...prev, loading: false, version: null, error: message }));
        },
      )
      .then(() => {
        if (!cancelled) check();
      });
    return () => {
      cancelled = true;
      mounted.current = false;
    };
  }, [kind, check]);

  return { state, check };
}

const SEMVER_RE = /\d+\.\d+\.\d+(?:[-+.\w]*)?/;

function extractSemver(raw: string): string {
  return SEMVER_RE.exec(raw)?.[0] ?? raw;
}

function renderVersion(state: AgentVersionState, t: (key: string) => string): string {
  if (state.loading) return t('settings.about.version.loading');
  if (state.version) return extractSemver(state.version);
  if (state.error === 'binary_not_ready') return t('settings.about.version.notReady');
  return t('settings.about.version.unknown');
}

export function AgentVersionsRows() {
  const { t } = useTranslation();
  const claudeCode = useAgentBinaryVersion('claude-code');
  const codex = useAgentBinaryVersion('codex');

  return (
    <>
      <AgentVersionRow
        kind="claude-code"
        name="Claude Code"
        label={t('settings.about.claudeCodeVersionLabel')}
        state={claudeCode.state}
        onCheck={claudeCode.check}
      />
      <Divider />
      <AgentVersionRow
        kind="codex"
        name="Codex"
        label={t('settings.about.codexVersionLabel')}
        state={codex.state}
        onCheck={codex.check}
      />
      <Divider />
      <PiKernelVersionRow />
      <Divider />
      <HermesVersionRow />
      <Divider />
    </>
  );
}

function HermesVersionRow() {
  const { t, i18n } = useTranslation();
  const { confirm } = useConfirmDialog();
  const [loading, setLoading] = useState(true);
  const [updating, setUpdating] = useState(false);
  const [version, setVersion] = useState<string | null>(null);
  const [pinnedVersion, setPinnedVersion] = useState<string | null>(null);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | undefined>(undefined);

  const load = useCallback(async () => {
    const runtimesApi = window.electronAPI?.maker?.runtimes;
    if (!runtimesApi?.list) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const { runtimes } = await runtimesApi.list();
      const hermes = runtimes.find((r) => r.id === 'hermes');
      setVersion(hermes?.version ?? null);
      setPinnedVersion(hermes?.pinned ?? null);
      setError(hermes?.health === 'missing' ? 'binary_not_ready' : hermes?.detail);
      setCheckedAt(Date.now());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleUpdate = async () => {
    const updateHermes = window.electronAPI?.maker?.runtimes?.updateHermes;
    if (!updateHermes || updating) return;
    const confirmed = await confirm({
      title: 'Update Hermes',
      description: `Run \`hermes update\`${version ? ` (current: ${extractSemver(version)})` : ''}?`,
      confirmText: 'Update Hermes',
      cancelText: t('settings.about.harnessUpdateCancel'),
      autoFocusConfirm: true,
    });
    if (!confirmed) return;

    setUpdating(true);
    try {
      const res = await updateHermes();
      if (res.version) setVersion(res.version);
      setCheckedAt(Date.now());
      if (res.ok) {
        toast.success(
          res.version
            ? `Hermes updated (${extractSemver(res.version)})`
            : 'Hermes update finished',
        );
      } else {
        toast.error(res.error ?? 'Hermes update failed');
      }
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Hermes update failed');
    } finally {
      setUpdating(false);
    }
  };

  const versionLabel = loading
    ? t('settings.about.version.loading')
    : version
      ? extractSemver(version)
      : error === 'binary_not_ready'
        ? t('settings.about.version.notReady')
        : t('settings.about.version.unknown');

  const statusText = updating ? 'Updating…' : loading ? t('settings.about.harnessChecking') : '';

  return (
    <HarnessVersionMenuRow
      label="Hermes version"
      manageLabel={t('settings.about.harnessManage', { name: 'Hermes' })}
      version={versionLabel}
      status={statusText}
      pending={loading || updating}
    >
      <HarnessVersionMenuItem
        label={updating ? 'Updating Hermes…' : 'Update Hermes'}
        version={null}
        disabled={updating || !version || !window.electronAPI?.maker?.runtimes?.updateHermes}
        onSelect={() => void handleUpdate()}
      />
      <DropdownMenuSeparator />
      <DropdownMenuItem
        className={HARNESS_MENU_ITEM_CLASS}
        disabled={loading || updating}
        onSelect={() => void load()}
      >
        {loading ? t('settings.about.harnessChecking') : t('settings.about.harnessCheck')}
      </DropdownMenuItem>
      {(pinnedVersion || checkedAt) && (
        <HarnessMenuFootnote>
          {[
            pinnedVersion ? `Pinned: ${pinnedVersion}` : null,
            checkedAt
              ? t('settings.about.harnessCheckedAt', {
                  time: new Date(checkedAt).toLocaleString(i18n.language),
                })
              : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        </HarnessMenuFootnote>
      )}
    </HarnessVersionMenuRow>
  );
}

function AgentVersionRow({
  kind,
  name,
  label,
  state,
  onCheck,
}: {
  kind: UpdatableAgentKind;
  /** Product name for actions and dialogs; `label` is the row label ("<name> version"). */
  name: string;
  label: string;
  state: AgentVersionState;
  onCheck: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { confirm } = useConfirmDialog();
  const stateRef = useRef(state);
  stateRef.current = state;
  const currentVersion = state.version ? extractSemver(state.version) : null;
  const latestVersion = state.latestVersion ? extractSemver(state.latestVersion) : null;
  // Main decides with the installer's semver ordering: a newer local build never offers a no-op relaunch.
  const updateAvailable = Boolean(state.updateAvailable && currentVersion && latestVersion);
  // A later check keeps the last channel version in the menu, but Update must not
  // confirm a stale result while that check is still in flight.
  const canUpdate = () => {
    const next = stateRef.current;
    return Boolean(
      !next.checking &&
        next.updateAvailable &&
        next.version &&
        next.latestVersion &&
        extractSemver(next.version) &&
        extractSemver(next.latestVersion),
    );
  };
  const status = state.checking
    ? t('settings.about.harnessChecking')
    : state.checkUnavailable
      ? t('settings.about.harnessCheckUnavailable')
      : state.checkFailed
        ? t('settings.about.harnessCheckFailed')
        : updateAvailable
          ? t('settings.about.harnessUpdateAvailable')
          : '';

  const handleUpdate = async () => {
    if (!canUpdate() || !currentVersion || !latestVersion) return;
    const confirmed = await confirm({
      title: t('settings.about.harnessUpdateTitle', { name }),
      description: t('settings.about.harnessUpdateDescription', {
        name,
        currentVersion,
        latestVersion,
      }),
      confirmText: t('settings.about.harnessUpdateConfirm', { name }),
      cancelText: t('settings.about.harnessUpdateCancel'),
      autoFocusConfirm: true,
    });
    if (!confirmed) return;
    if (!canUpdate()) return;

    // Same gate as the app-update banner and the beta-channel restart: a logical
    // turn, Claude background activity, or Ghost card action must not be killed
    // by a generic confirmation. A failed probe means we cannot tell, so fail
    // closed into the interruption warning instead of relaunching.
    let hasInFlight = true;
    try {
      hasInFlight = await window.electronAPI.anyActivityBlockingRelaunch();
    } catch {
      hasInFlight = true;
    }
    if (hasInFlight) {
      const interrupt = await confirm({
        title: t('settings.about.harnessUpdateTitle', { name }),
        description: t('settings.about.harnessUpdateBusyDescription', { name }),
        confirmText: t('settings.about.harnessUpdateConfirm', { name }),
        cancelText: t('settings.about.harnessUpdateCancel'),
      });
      if (!interrupt) return;
    }
    if (!canUpdate()) return;

    try {
      await window.electronAPI.relaunchForHarnessUpdate(kind);
    } catch {
      toast.error(t('settings.about.harnessUpdateFailed'));
    }
  };

  return (
    <HarnessVersionMenuRow
      label={label}
      manageLabel={t('settings.about.harnessManage', { name })}
      version={renderVersion(state, t)}
      status={status}
      pending={state.checking}
    >
      <HarnessVersionMenuItem
        label={t('settings.about.harnessUpdateButton', { name })}
        version={latestVersion}
        disabled={!updateAvailable || state.checking}
        onSelect={() => void handleUpdate()}
      />
      <DropdownMenuSeparator />
      {!state.checkUnavailable && (
        <DropdownMenuItem className={HARNESS_MENU_ITEM_CLASS} disabled={state.checking} onSelect={onCheck}>
          {state.checking ? t('settings.about.harnessChecking') : t('settings.about.harnessCheck')}
        </DropdownMenuItem>
      )}
      {state.checkedAt && (
        <HarnessMenuFootnote>
          {t('settings.about.harnessCheckedAt', { time: new Date(state.checkedAt).toLocaleString(i18n.language) })}
        </HarnessMenuFootnote>
      )}
    </HarnessVersionMenuRow>
  );
}

export function AboutSection() {
  const { t } = useTranslation();

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 className="text-16 font-medium leading-[1.2] text-[var(--settings-section-title)]">
          {t('settings.about.title')}
        </h2>
        <p className="text-13 leading-[1.5] text-[var(--settings-section-desc)]">
          {t('settings.about.description')}
        </p>
      </div>

      {/* Info Card */}
      <div id="settings-search-settings-about-appVersionLabel"
        className={cn(
          'flex flex-col rounded-xl',
          'bg-[var(--settings-theme-card-bg)]',
          'border border-[var(--settings-theme-card-border)]',
        )}
      >
        <InfoRow
          label={t('settings.about.appVersionLabel')}
          value={window.electronAPI.appDisplayVersion}
          title={window.electronAPI.appDisplayVersionDetail}
        />
        <Divider />
        {/* 无 CDN 端点的构建没有应用自动更新与版本对比通道:不渲染死开关,
            harness 行自带「此构建无法检查更新」的说明。 */}
        <AgentVersionsRows />
        <DebugLogToggleRow />
        <Divider />
        <div id="settings-search-settings-about-logsDirLabel">
          <OpenLogsRow />
        </div>
        <Divider />
        <LegalLinksRows />
      </div>
    </div>
  );
}

export function LegalLinksRows() {
  const { t } = useTranslation();

  return (
    <>
      <LegalLinkRow
        label={t('settings.about.legal.termsOfServiceLabel')}
        url={LEGAL_LINKS.termsOfService}
      />
      <Divider />
      <LegalLinkRow
        label={t('settings.about.legal.privacyPolicyLabel')}
        url={LEGAL_LINKS.privacyPolicy}
      />
    </>
  );
}

function LegalLinkRow({ label, url }: { label: string; url: string }) {
  const { t } = useTranslation();

  const handleOpen = async () => {
    try {
      const result = await window.electronAPI.openExternal(url);
      if (!result.success) {
        toast.error(t('settings.about.legal.openFailed'));
      }
    } catch {
      toast.error(t('settings.about.legal.openFailed'));
    }
  };

  return (
    <div className="flex items-center justify-between gap-3 px-[18px] py-4">
      <span className="select-none text-13 text-[var(--settings-section-sublabel)]">{label}</span>
      <Button
        variant="secondary"
        size="lg"
        aria-label={t('settings.about.legal.viewDocument', { document: label })}
        className="-mr-1 select-none"
        onClick={() => void handleOpen()}
        title={url}
        type="button"
      >
        {t('settings.about.legal.viewDocument', { document: label })}
        <ExternalLink aria-hidden size={13} strokeWidth={1.7} />
      </Button>
    </div>
  );
}

/**
 * 使用统计(TapDB)开关。
 *
 * 语义是 opt-out:用户在登录页同意《隐私政策》后默认开启,这里可以随时关掉。
 * 关掉即时生效(main 广播 → tapdbClient 走 SDK optOutTracking,连 autoTrack 的
 * 自动事件也会停),不需要重启。
 *
 * 「恢复默认」只删掉开关这条 override,让它重新跟随版本默认值;同意状态是事实记录、
 * 不是配置项,不会被它清掉(configuration-and-overrides §4)。没有这个入口的话,
 * 用户把开关拨回当前默认值写入的是一个显式 true,此后再也跟不上默认值的变化。
 */
/**
 * Debug 日志开关。
 *
 * 之前挂在 admin-only 的 ExperimentalSection 下，普通用户看不见也用不上;
 * 排查问题时只能让对方手改 localStorage。搬到 About (所有人可见) 后:
 *   - localStorage key 仍是 'experimental.debug-network',已开启的用户无感迁移
 *   - dev 模式下 main 侧硬开 (bootstrap-electron.ts), UI 同步锁死 on+disabled,
 *     避免开发者点了 toggle 看似关掉但日志还在写的诡异体验
 *   - main-side 副作用 (process.env.XDT_CC_DEBUG_NET) 通过 ccSetDebugNet IPC
 *     在 mount 时同步一次,toggle 变化时立即同步
 */
function DebugLogToggleRow() {
  const { t } = useTranslation();
  const { enabled, setEnabled } = useExperimentalFlag('debug-network');
  const lockedOn = import.meta.env.DEV;
  const effectiveEnabled = lockedOn ? true : enabled;

  useEffect(() => {
    void window.electronAPI?.ccSetDebugNet?.(effectiveEnabled);
  }, [effectiveEnabled]);

  return (
    <div className="flex flex-col gap-1.5 px-[18px] py-4">
      <div className="flex items-center justify-between gap-3">
        <span id="settings-search-settings-about-debugLogLabel" className="text-13 text-[var(--settings-section-sublabel)]">
          {t('settings.about.debugLogLabel')}
        </span>
        <Switch
          checked={effectiveEnabled}
          disabled={lockedOn}
          onCheckedChange={setEnabled}
          aria-label={t('settings.about.debugLogLabel')}
        />
      </div>
      <p className="text-12 leading-[1.4] text-[var(--text-secondary)] pr-12">
        {t('settings.about.debugLogDescription')}
      </p>
    </div>
  );
}

function InfoRow({
  label,
  value,
  title = value,
  dim = false,
}: {
  label: string;
  value: string;
  title?: string;
  dim?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-3 px-[18px] py-4" title={title}>
      <span className="text-13 text-[var(--settings-section-sublabel)]">{label}</span>
      <span
        className={cn(
          'truncate text-13 font-medium',
          dim
            ? 'text-[var(--text-secondary)]'
            : 'text-[var(--settings-section-title)]',
        )}
      >
        {value}
      </span>
    </div>
  );
}

function Divider() {
  return (
    <div
      aria-hidden
      className="h-px w-full"
      style={{ background: 'var(--settings-theme-card-border)' }}
    />
  );
}
