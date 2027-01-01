# Cindy — Full Code Review (2026-11-15)

Skill: code-review-and-quality (five-axis: correctness, readability, architecture, security, performance).
Reviewer: Qwen Code session, inline review (specialist reviewer subagents 404 in this harness).

## Scope & method

The fork diff vs the upstream freeze (`7c5bd270c9`) is **1,203 files, +167,755/−10,292 lines** — a
line-by-line review of all of it is not achievable in one session. This review covers, in depth, the
fork-owned runtime surfaces that carry the daily driver and the safety story:

- `packages/maker-hermes-manager/src`: hermes-manager.ts (all 1,687 lines), hermes-run.ts,
  hermes-config.ts (all 867), session-home.ts, session-registry.ts, auto-review-gate.ts (all 440),
  guard-hook.ts, web-budget.ts, shell-limits.ts, hermes-models.ts, guardrails.ts + risk-paths.ts (rules).
- `packages/maker-core/src/doctor`: redact.ts, incident-bundle.ts, fix-runner.ts, snapshots.ts
  (restore containment / rollback plan), types.ts risk vocabulary.
- `packages/maker-core/src/agents/hermes`: agent.ts start/setModel paths, translator.ts surface,
  model-route-resolver.ts; `packages/model-providers/src/routingFile.ts` (13.8 workers allowlist).
- Outbound-call sweep: skills.ts / skillsDesktop.ts (git clone), routed-auxiliary.ts (redirect refusal),
  `shell:true` / `eval` / `exec(` greps across packages, `~/.hermes` reference sweep.

**Not reviewed line-by-line:** renderer UI, mobile, Orca/bot services, upstream-frozen surfaces,
doctor pack check bodies (config.ts 1,618 lines — structure only), guardrails regex exhaustiveness.
Findings below are code-path evidence; file:line refs are at HEAD `55fb1b3a25`.

## Verification (gates, Node 22)

Run in background during the review (`~/cindy-review-2026-11-15/gates.log`):

| Leg | Result |
|---|---|
| `pnpm typecheck` | **exit 0** |
| `pnpm test:runner` | **exit 0** |
| `pnpm check:test-hygiene` | **exit 0** |
| `pnpm test:unit:related` | exit 1 on the first run — **every workspace leg PASS except `apps/desktop unit`**, which double-crashed with the parked worker SIGSEGV (original + single auto-retry, 218.8 s); no assertion failed anywhere. **Standalone desktop rerun: `PASS apps/desktop unit (321.1s)`, exit 0, no crash** (`~/cindy-review-2026-11-15/desktop-rerun.log`). Per the parked-debt rule the tier counts as **green**. |

One live check (whether `sessions.json` on disk currently carries key values) was **blocked by
execution policy**; CRITICAL-1 is proven from the code path alone, not from disk state.

---

## CRITICAL

### C1. Provider API keys are persisted in plaintext to `sessions.json` (and returned over `session/list`)

**Path (all verified at HEAD):**
1. `model-route-resolver.ts:131` — `apiKey = entry.keyEnv ? env[entry.keyEnv] : undefined`
   (providers.yaml forbids literal keys; the value comes from the desktop process env).
2. `agents/hermes/agent.ts:446` (`query/start`) and `:1261` (`query/set-model`) send it as the
   `apiKey` RPC param.
3. `hermes-manager.ts` QUERY_START puts it in `startFields` → `registry.create/update`;
   QUERY_SET_MODEL writes `apiKey` directly; `startTurn` freezes `launch.apiKey` with the comment
   *"Never undefined, so the key survives the sessions.json round-trip."*
4. `session-registry.ts persist()` writes `JSON.stringify(this.list())` — **no field stripping** —
   to `<HERMES_HOME>/hermes-mgr/sessions.json`, tmp file written **without a mode** (umask-default,
   typically 0644). `SESSION_LIST` also returns the full records, `apiKey` included.

**Why it matters:** contradicts AGENTS.md §3 (*"Persist provider credentials nowhere… keys travel
per-session, in memory"*) and the code's own comment at QUERY_START (*"the registry file on disk must
never contain secrets"*). The in-memory `sessionEnv` path is correct; the `apiKey` param path is the
leak. The file survives restarts, is a candidate for `backup:create`, and any initialized socket
client can read the key back via `session/list`.

**Remedy (needs a ROADMAP row + mutation-checked regression test):**
- Strip `apiKey` and `launch.apiKey` in `persist()` and `list()` (sanitize-on-serialize; keep the
  in-memory record intact).
- Re-resolve the launch key at spawn time from `sessionEnv` / home `.env` — the desktop already
  re-sends `query/start` with env after a daemon restart (documented recovery path), so resume
  replay keeps working without a persisted key.
- Write the registry tmp with mode 0600 regardless.
- Owner decision: rotate any routed provider key that may already have been written to disk.

---

## REQUIRED

### R1. `permissionMode` is accepted unvalidated at the RPC boundary
`hermes-manager.ts` QUERY_SET_PERMISSION_MODE: `registry.update(..., { permissionMode: p.mode as never })`;
QUERY_START likewise never checks `p.permissionMode`. Unknown strings fall through
`permissionModeToFlags` to `--safe-mode` (fail-safe direction, so not Critical), but the `as never`
cast defeats the typed boundary and a malformed mode silently changes session semantics.
**Fix:** whitelist `default | ask | auto | bypassPermissions` (per protocol.ts), throw INVALID_PARAMS.

### R2. MCP server write/remove match server headers at *any* indent → config corruption on name collision
`hermes-config.ts`: `writeHermesMcpServer` and `removeHermesMcpServer` locate the target with
`new RegExp('^(\\s+)' + name + '\\s*:')` across the whole `mcp_servers:` block. If a server name
collides with a nested `env:`/`headers:` key of another server (e.g. server `bar` vs `foo.env.bar`),
the match lands on the nested line and the splice corrupts the other server's entry — silently
rewriting the owner's config, which this module's contract promises byte-for-byte preservation for.
**Fix:** derive the server indent from the block's first content line, exactly as
`filterDisabledMcpServers` (same file) already does — reuse that logic instead of the near-duplicate.
Add a collision regression test.

### R3. `writeFileAtomic` in hermes-config.ts drops the file mode
Tmp is written with no `mode`, so after any Cindy edit `config.yaml` becomes umask-default (0644).
The file can carry MCP `headers:`/`env:` secrets. `session-home.ts` already writes its config 0600 —
the canonical pattern exists. **Fix:** stat the target and preserve its mode, or write 0600.
(Actual exposure depends on the home dir's mode — not verified.)

### R4. (Performance, hot path) `registry.persist()` runs a synchronous full-file write on **every streamed event**
`appendEvent` → `persist()` → `fs.writeFileSync` + `renameSync` of the whole sessions.json for each
NDJSON event, including token deltas — dozens of blocking writes per second on the daemon's event
loop during a fast turn. Per-event durability buys nothing: the replay ring is memory-only and
restart replay is `replayLossy` anyway. **Fix:** persist on structural changes only
(create/update/bind/remove/running) and throttle `lastSeq/lastEventAt` flushes (e.g. ≤1/s + on close).

---

## CONSIDER

1. **fix-runner rollback asymmetry & reporting.** Header promises "any fail rolls back automatically";
   `shouldRollBack` only fires for `risk === 'moves-files'` (vocabulary is `moves-files | kills-process`).
   A killed process cannot be restored — fine — but the comment overpromises, and
   `rolledBack = restored || Boolean(preFixSnapshotStamp)` reports `true` when nothing was actually
   restored (a snapshot is a recovery point, not a rollback). Also `restoreTouchFileBackups` on the
   recheck-fail path does not consult `hasAnyBackupDiverged`, so it can overwrite a concurrent owner
   edit. Align comment + semantics; check divergence before restoring.
2. **shell-limits indent edge.** `setTerminalTimeout` matches only `^ {2}timeout:`. An owner config
   with 4-space indent under `terminal:` gets a second `timeout:` key; YAML last-wins means the
   owner's value silently beats Cindy's limit. Match any indent inside the block.
3. **applyWorkersBlock broken-block accumulation.** BEGIN present but END missing → a second managed
   block is appended and the broken `workers:` mapping stays (duplicate YAML keys). Parsing fails
   closed (choice disabled) so it is safe, but the file accrues garbage. Refuse loudly or replace.
4. **query/start env cap silently drops.** >32 env entries are ignored without error; the turn then
   fails auth with no cause. Throw INVALID_PARAMS instead.
5. **Redaction pattern gaps (defense-in-depth).** `redact.ts` has no AKIA…/AIza…/xox… patterns and
   `SECRET_CONFIG_KEY_PATTERN` misses `credential`/`passphrase` key names. The knownSecrets harvest
   (.env + env, raw RHS tokens) is the primary net and is well done; add the common cloud patterns as
   a second layer.
6. **File size / drift.** `hermes-manager.ts` 1,686 and `doctor/packs/config.ts` 1,618 lines exceed the
   800-line ceiling — extract the config-RPC handlers and the turn orchestrator when next touched.
   `register.ts` (26,865 lines, upstream) grew **+1,201 fork lines**; keep extracting fork-owned
   handlers into modules (the established skills/recap/council pattern) instead of normalizing drift.

## NIT

- `hermes-run.ts`: `killed` is set but never read (`void killed; // reserved`) — dead artifact; remove.
- `AutoReviewGate.start`: `chmod(0600).catch(() => {})` — log the failure instead of swallowing.
- `session-home.ts` expert-skill `symlink(...).catch(() => {})` — a skill can go silently missing; log.
- `SessionRegistry.get()` shallow copy shares the `launch` object by reference (immutability rule).
- `registry.persist()` swallows every error with no log; a one-time warn would help Doctor diagnose
  a read-only home.

## FYI

- API key rides argv (`--api-key`) and is visible in `ps` while a turn runs — inherent to the Hermes
  CLI; logs are masked via `redactHermesArgsForLog`. Prefer env delivery if Hermes ever supports it.
- `ReviewHold`: concurrent identical retries share one owner approval (same review key). Acceptable —
  it is literally the same call — but worth knowing.
- `~/.hermes` appears only as a *refusal guard* (`session-home.ts:80`, `bin/hermes-mgr.ts:121`) —
  consistent with the isolation rule's intent.
- `image-resizer.ts` `eval('require')` is an ESM/CJS interop trick (upstream pattern), not user-input eval.

---

## Five-axis summary

| Axis | Verdict |
|---|---|
| Correctness | Strong. Resume/replay, ReviewHold timing, web-budget reserve/release, workers fail-closed all check out. R2 is the one real corruption edge. |
| Readability | Excellent comments — they carry the *why* (probe results, ROADMAP refs, invariants). Minor comment-accuracy drift in fix-runner. |
| Architecture | Clean plugin-ish seams (guard → guardrails → risk → review ordering is deliberate and documented). Size/drift concerns in CONSIDER-6. |
| Security | Fail-closed nearly everywhere (hooks exit 2, broken configs arm defaults, symlink-safe deletes, pid identity checks, layered redaction, redirect refusal, argv-safe git clone). **C1 is the outstanding violation**; R1/R3 are boundary hygiene. |
| Performance | R4 (sync persist per event) is the only hot-path issue found. |

**What is genuinely good:** the auto-review hook chain (0600 credentials, per-turn tokens, 24 s hold +
one-time grants), session-home isolation (credentials shared by symlink, never copied; daily-home
refusal; gateway pid identity checks before kill), doctor's 7-step fix protocol with confirmation and
pre-fix snapshots, incident-bundle redaction (known-secret harvest + final whole-document pass), and
the deterministic guardrail/blast-radius layers that never consult a model.

## Verdict

**Request changes** on C1 (credential persistence) before the next task that touches the daemon;
R1–R4 are small, surgical fixes. Everything else is optional polish. The reviewed surfaces otherwise
improve code health and match the repo's conventions.

## Suggested next steps

1. Open a ROADMAP row (Phase 14 debt or 1.x follow-up): "daemon registry must never persist or list
   API keys" — C1 + R3 + R4 fit one small task with a mutation-checked test.
2. R1/R2 as a second tiny task (boundary validation + MCP writer indent fix + collision test).
3. ~~Append the desktop rerun result~~ — done: standalone rerun PASS (321.1 s, exit 0). All four
   Tier 2 legs are green; no code was changed by this review.
