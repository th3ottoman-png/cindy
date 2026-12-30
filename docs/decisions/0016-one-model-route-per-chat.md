# ADR 0016 — One model route per chat, owned by Cindy

- **Status:** Accepted (2026-12-30), from the owner's report "I can't change the model".
- **Supersedes:** the `/model` switch of ROADMAP 1.8d.

## Context

A picked model passed through several places that each decided on their own where it runs: the
picker (keys from the Hermes home's `.env`), the chat (keys from `process.env`), `config.yaml`
(built-in provider names only) and Hermes's own `/model`. They disagreed:

- The picker listed models a chat could not run: no key reached the endpoint (HTTP 401).
- Rows carried a bare model id. A model on two providers was shown once, and which provider it
  ran on depended on an in-memory discovery list.
- "Set as default" wrote the new model next to the old provider.
- Hermes 1.1.2 answers `/model <x>` by moving the session to another provider, then refuses the next
  resume. A resume also keeps the old model after `config.yaml` changed.

## Decision

1. A picked id is `<providers.yaml id>/<model>`. The id alone says where the model runs.
2. `resolveModelRoute` is the only place that turns an id into endpoint and key, always against
   `hermesRouteEnv()` (process.env plus the Hermes home's `.env`).
3. Hermes never switches a session. `hermesRouteKey` identifies the route a session was launched
   with; if it differs (model, provider, endpoint, key, or home default) the next turn starts a fresh
   Hermes session, and Cindy sends the conversation along (`query/freshReason`,
   `resolveHermesHistoryHandoff`). The chat says so in one line.
4. An endpoint is written to `config.yaml` as `provider: custom` + `base_url` + `key_env`.
5. API keys live in memory only; `sessions.json` holds a short hash inside the route key.

## Consequences

- A switch re-sends a bounded summary of the chat instead of Hermes's full context.
- A chat opened before this change starts one fresh Hermes session on its next message.
- `fallback_model` still works, but the chat now names both the model that failed and the backup.
