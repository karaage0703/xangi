[日本語](../design.md) | English

# Design Document

This document explains the architecture and design philosophy of xangi.


Documentation ownership: keep commands, configuration examples, and user-facing limits in the [usage guide](usage.md). Keep architecture, persistence, and design rationale here. Search existing explanations before editing and link to the owning section instead of copying it. Apply the same division to both language editions.

See the [extension development guide](extension-development.md) for extension responsibilities, AI execution policy, current contracts, and compatibility.

See the [extension UI guide](extension-ui.md) for same-origin iframe appearance hints, theme propagation, and domain-specific presentation.

## Recommended UI typography and density

Choose sizes by the element’s role and its hierarchy relative to nearby text; do not bulk-convert by selector names. Preserve the monitor’s established 9–14px compact hierarchy, 20px screen title and 24px metrics. Favorite labels use 12px. Feed list titles use 16px with 14px summaries; Tasks editing text uses 14px on desktop and 16px on mobile. Do not apply the general 16px long-form size to every preview or editing pane.

Use the host file browser as the default density reference, so lists and controls stay consistent across screens. Follow the host extension guide for names and icons without renaming existing IDs. These are recommended defaults for new and maintained UI; user preferences and task-specific presentation take priority. No exception approval or mandatory SDK is required.

- List text, buttons, navigation and ordinary labels: 13px (`--xangi-font-ui`).
- Supporting descriptions and dates: 12px (`--xangi-font-caption`); short counts and badges: 11px (`--xangi-font-micro`). Keep primary information readable.
- Screen title: 18px (`--xangi-font-heading`); section heading: 16px (`--xangi-font-section`). Keep large promotional headings out of work areas.
- Reading content, including articles, mail, Markdown and conversations: 16px with 1.6–1.75 line height (`--xangi-font-reading`). Content headings can use 24/18/16px.
- Code and file editors: 13px monospace (`--xangi-font-code`); prominent chart values: 24px (`--xangi-font-metric`).

Use the device system font for the application interface. Conversation text and multiline fields retain their Inter, system sans-serif, and Japanese fallback stack. Preserve browser text enlargement. Each extension owns the same named CSS variables and works standalone; the parent iframe must not force fonts onto every descendant. Preserve imported report HTML and external preview typography.

Keep existing layout, functions and reading order. Use 4px spacing increments, quiet neutral surfaces, blue actions, thin borders and 6–8px radii where appropriate. Mobile inputs stay at 16px and touch targets around 44px independently of text size. Screen titles normally stay 18px on desktop and mobile; do not shrink long-form text solely for narrow screens.

Check computed styles, long labels, scrolling, focus, input and back navigation at desktop/mobile widths in light/dark themes, both embedded and standalone. Report device conditions that remain unverified.

## Overview

xangi is "a wrapper that makes AI CLIs (Claude Code / Codex CLI / OpenCode / Cursor CLI / Grok CLI / Antigravity CLI / GitHub Copilot CLI) and local LLMs (Ollama, etc.) accessible from chat platforms."

```
User → Chat surfaces → xangi → AI agent → Workspace
```

## Internal prompt language

Use concise English by default for fixed instructions that xangi sends to AI agents, to reduce token overhead. This covers system prompts, runtime guidance, tool and parameter descriptions, AI-facing CLI help, and input-correction guidance. Prefer supported English examples, such as `cron 0 9 * * * Send a reminder`. Actual savings depend on the model's tokenizer and wording; English alone does not guarantee a fixed reduction.

- Preserve the original language and content of user messages, scheduled tasks, quotations, and workspace instructions. Reply in the user's preferred language.
- Keep exact Japanese input syntax and UI text when matching requires them. Emit `[Attachment]` for internal attachment labels; readers also accept legacy `[添付ファイル]` markers. Preserve filenames, paths, and user text. Do not invent unsupported English syntax for examples.
- This is not a requirement to translate Japanese user-facing UI, documentation, or source comments. When adding or changing internal fixed text, review both shared prompts and tool descriptions.
- This also covers fixed AI instructions appended to tool results or errors. For example, write the secret-detection instruction `SECRET_AI_WARNING` in English and ask the AI to warn the user in their preferred language. Keep this separate from notices shown directly to the user, such as `SECRET_BLOCK_NOTICE`.

## Architecture

```mermaid
flowchart LR
    User([User]) <-->|Message| Platform[Chat Platforms]
    Platform <-->|Prompt / Response| xangi[xangi]
    xangi <-->|Execute| Backend{{Agent Backends}}
    Backend <-->|Read / Write| WS[(Workspace)]
    Backend <--> External[External Knowledge / Web Services]
    Scheduler[[Scheduler / Event Trigger]] -->|Prompt| xangi

    classDef user fill:#fef3c7,stroke:#d97706,color:#111;
    classDef core fill:#dbeafe,stroke:#1e40af,color:#111;
    classDef ws fill:#fef9c3,stroke:#a16207,color:#111;
    classDef ext fill:#f3f4f6,stroke:#6b7280,color:#111;
    class User user;
    class Platform,xangi,Backend,Scheduler core;
    class WS ws;
    class External ext;
```

### Layer Structure

| Layer              | Role                                     | Implementation                                                                                               |
| ------------------ | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Chat               | User interface                           | discord.js, @slack/bolt, grammy, http (Web Chat), @line/bot-sdk                                              |
| xangi              | AI CLI / Local LLM integration & control | runner-manager.ts, dynamic-runner.ts, agent-runner.ts                                                        |
| Backend Resolution | Per-channel backend resolution           | backend-resolver.ts, settings.ts                                                                             |
| AI Backend         | Actual AI processing                     | Claude Code, Codex CLI, Cursor CLI, Grok CLI, Antigravity CLI, GitHub Copilot CLI, Local LLM (Ollama / vLLM) |
| Workspace          | Files & skills                           | skills/, AGENTS.md, local docs                                                                               |

## Components

### Entry Point (index.ts)

A thin entry point dedicated to the startup sequence. It is responsible only for the following; the actual implementation of each feature lives in separate modules:

- Configuration loading and validation (`config.ts` / `config-validate.ts`)
- Startup branching for the enabled clients (Discord / Slack / Web Chat / LINE / Telegram; a Web-only setup does not create a Discord Client)
- Discord, Slack, LINE, and Telegram begin startup concurrently. Discord and Slack use `platform-startup-retry.ts` to retry only transient DNS, timeout, and reset failures in the same process with exponential backoff capped at 60 seconds. Telegram uses its existing Bot API, webhook registration, and polling retries. LINE and Telegram webhook startup waits for the HTTP server's actual `listening` event, while Telegram polling waits for its first `onStart`. Web Chat and the other chat clients remain available while one connection is waiting. Permanent errors such as invalid credentials, a webhook port conflict, or a permanent polling stop terminate the process with a non-zero exit code
- Starting the scheduler and the various HTTP servers (tool-server / events-stream / event-trigger, etc.)
- SIGTERM/SIGINT handling. After finalizing active streaming displays, xangi sends SIGTERM to managed agent CLI processes, waits for their actual exit, and only then stops extensions and releases the data-directory lock. Child processes that miss the deadline are escalated to SIGKILL
- Restart requests from Slack, Discord, Web, and the agent tool all signal the xangi process with SIGTERM so they always pass through the same graceful-shutdown path

### Discord Integration (src/discord/)

Based on `discord.js` v14. Split into modules by responsibility:

- `message-handler.ts` — MessageCreate/Update/Delete handling and `processPrompt` (mention / DM / `discordAutoReplyChannels` in `settings.json` → forwarding to the Runner; Discord system messages are ignored)
- `turn-coordinator.ts` — The shared `DiscordTurnCoordinator`, which owns active state and the FIFO wait queue for schedule / trigger turns per `conversationKey`
- `slash-commands.ts` — Slash command definitions and interaction handling
- `scheduler-bridge.ts` — Registers the scheduler's Discord sender and agent-runner functions. It submits schedule / trigger turns to the shared coordinator and registers their processing messages with the processing-message UI so Stop / extend / remaining-time controls match the normal message path
- `ui.ts` — Button rows (Stop / extend / remaining-time display) and processing-message management
- `tool-history.ts` — Tool history formatting/accumulation (display lines capped via `TOOL_HISTORY_MAX_LINES`)
- Codex app-server execution notifications map commands to `Bash` with `command`, MCP calls to `mcp__server__tool`, and dynamic calls to their tool names and arguments before shared rendering. This preserves command details and distinct execution history without adding inputs to timing logs.
- `message-utils.ts` — Discord message link expansion, reply quoting, thread-starter quoting, channel-mention expansion

- On error, preserve partial text and tool history, display the failure, and finish the turn. Do not invoke agentRunner.run for a report or keep the coordinator busy with a follow-up turn.

Behavior:

- Per-channel / per-thread session isolation (`contextKey = discord:<channelId>`; when thread-reply mode creates a new thread, `discord:<threadId>`)
- Discord API posting targets the parent channel or the created thread, while runner / timeout / Stop / processing state use the resolved `runKey = contextKey`, so separate threads in the same Discord channel do not share an execution slot. Thread prompts include both the parent channel name/ID and thread name/ID so the agent can target either one without another lookup
- Normal Discord messages offer an author-only opt-in button to queue a captured post behind active work on the same `conversationKey`; multiple reservations run in button-click FIFO order and can be cancelled individually before starting. Offers expire after 15 minutes; reservations are in-memory and do not survive restart. Web continuations retain the busy error. Schedule / trigger turns instead wait in arrival-order FIFO behind active work for that key; different keys can run concurrently, and a failed predecessor does not prevent the next queued turn from starting
- The shared wait queue is in-memory and non-durable, with no restoration after process restart. This coordination applies only to Discord paths; execution behavior for non-Discord platforms is unchanged
- Per-channel settings inside Discord threads normally resolve through the parent channel ID. `CHANNEL_OVERRIDES` (`/backend` / `/llmmode`), `settings.json` (`/notify` / `/threadmode`), and channel topic injection inherit the parent channel configuration. `/autoreply` is the exception: it stores an explicit override under the thread ID and inherits the parent value only when the thread has no override
- For messages inside an existing Discord thread, xangi injects the starter message from the parent channel as `🧵 スレッド元` so the agent focuses on the thread's original topic even when thread-local history does not include it
- Threads, attachments, and reactions supported
- Streaming display uses `stream-session.ts` (a core shared with Slack / Web) to unify thinking display and update throttling, and refreshes the button UI at 1-second granularity via `message.edit`
- On process shutdown (SIGTERM), `stream-finalizer.ts` finalizes in-flight streaming displays into a "⏸ interrupted by process restart" notice (registered on both the message-handler and scheduler-bridge paths)
- Normal Discord / Slack / Web turns retain whether shutdown finalization has started, so subsequent runner errors or completion cannot overwrite the interruption notice. These interruptions use `aborted` for activity/events and `cancelled` for latency; ordinary errors and user-stop displays retain their existing behavior.

### Slack Integration (slack.ts)

- For normal messages, `slack-progress-updates.ts` serializes progress, tool-history, and countdown edits per message and coalesces pending edits to the latest snapshot. Completion, cancellation, errors, and restart stop accepting progress edits and drain active requests before publishing the terminal display, preventing delayed progress edits from overwriting the final answer.

- Each normal-response render saves the latest text in processing state. The 10-second timeout refresh reuses that text instead of reverting commentary or tool output to the initial zero-second status.

Based on `@slack/bolt`.

- Handles `app_mention` and DMs; per-thread session isolation (`contextKey = <channelId>:<threadTs>`)
- Handles normal `message` events, user `/me` posts (`me_message`), and attachment-bearing `file_share` events, while ignoring other Slack system subtypes such as channel renames
- Handles follow-up messages without mentions inside active threads that xangi started from a mention, while ignoring unrelated thread replies in non-auto-reply channels
- Keeps Slack API posting on `channelId`, but uses `runKey = contextKey` for runner / timeout / Stop / processing state so separate threads in the same Slack channel do not share an execution slot
- Resolves backend settings with the parent `channelId` while keeping runner execution on `runKey`. `/backend set/status/reset` updates both `CHANNEL_OVERRIDES` and the live resolver, then discards existing thread sessions and runners in that channel so the next message switches without a restart
- Prevents duplicate runs with a per-`runKey` busy lock, message timestamp de-dupe, and message-handler bot-mention skip so `app_mention` owns mention events
- `slack-pending-messages.ts` offers author-only reservation/cancel buttons for normal posts received while busy. Reservations run in click-order FIFO per conversation key; only the queued task holding the shared conversation lock passes its ownership to `processMessage`. Waiting reservations also count as busy, preventing Web inputs from overtaking them. Unselected offers expire after 15 minutes; in-memory reservations expire on restart. Captured text/attachments, individual cancellation, and continuation after failure are supported. Button values contain no message content, and the author, channel, and receipt message must match.
- Shows formatted tool-history lines while a Slack turn is running, then exposes chronological commentary and tool history through a user-only `History` button in the source thread. The button retains a turn reference so persisted history can be restored after a process restart
- Slash commands and reactions supported
- Stop / extend / remaining-time button rows are refreshed every second via `chat.update`
- `completion-summary.ts` standardizes completion displays across platforms
- For non-thread turns, xangi posts that separate completion notice after long runs to improve visibility

### Web Chat (web-chat.ts)

- Session lists resolve Discord / Slack origins from transcripts only for the selected page, after filtering and sorting. Off-page transcripts are not opened just to populate origin display fields.

- Message permalinks use `/chat/<appSessionId>#message-<messageId>` and are available for every transcript entry originating from Web, Discord, or Slack. The React app restores the target session, pages backward when needed, then scrolls to and highlights the message. When Discord or Slack input contains a permalink for the same instance, `session-reference.ts` verifies both IDs and adds only that message as an untrusted quoted block rather than instructions. The IDs are reference keys, not authentication credentials

Lightweight server based on `http.createServer` (no Express dependency).

With `WEB_CHAT_ENABLED=true`, it serves both the Web UI and APIs. A headless setup enabled by events or HTTP inter-instance chat starts the same server but exposes only the required dedicated endpoints; Web UI assets and unrelated Web APIs return 404.

- A single React + TypeScript + Vite screen builds into `web/app` and is served on `WEB_CHAT_PORT`
- Screens use lazy imports. The HTML loading indicator remains visible until the first route module is ready for React to render. Build assets use asynchronous reads, a bounded cache, gzip and representation-specific ETags. This asset cache never stores conversation bodies or attachments.
- Session candidates are indexed until session/activity mutations, transcript-directory events or a one-second expiry invalidate them. Expiry repairs missed external changes on the next read; rebuilding still scans the full collection. Transcript titles and Monitor origins are cached by file revision. REST lists expose `Server-Timing: sessions`.
- Chat shows the initial session list from the first stream snapshot and falls back to the list API if it has not arrived within 150ms. Search and filters continue to use the list API. When opening a conversation, the Markdown renderer loads alongside the transcript request. Markdown attachments use the same renderer.
- Chat reloads bodies per session when `transcriptRevision`, message count or active state changes. Concurrent identical detail reads share network work but return independent clones and are discarded after completion. Streaming renders coalesce every 50ms (250ms in background) with immediate terminal flushes. Completed rows are memoized and scroll observers persist across deltas.
- Monitor uses `/api/sessions/stream?mode=changes&updatedSince=<ISO>`: a complete `sessions` snapshot on connection/reconnection, followed by `session_changes` with `upsert` and `removed`. The snapshot includes all open sessions and closed sessions in range. It no longer re-fetches every page on each notification; legacy pagination and SSE remain available.
- Receipt GET accepts `after=JSON.stringify([state, delivery, updatedAt])`. An unchanged receipt waits at most eight seconds, waking immediately after durable state changes. Disconnecting ends the wait without cancelling execution. Normal submissions use notification-backed reads and retain the one-second retry delay for transport failures. Synchronous receipt flush and request-ID idempotency remain intact. Browser Performance entries include `xangi.detail-read`, `xangi.send-to-accepted` and `xangi.send-to-settled`.
- Slow event-SSE clients retain the newest delta per turn and reconnect if more than 64 events accumulate. Session-SSE retains its dirty-snapshot handling. Usage probes share in-flight work; extension catalogs have a one-second cache invalidated by mutations. Workspace listing uses at most eight concurrent tasks and reads the first 64KiB for Markdown tags, falling back to full reads for large frontmatter. History prefetch reads only the required tail; session records retain synchronous persistence using compact JSON.

- Directed requests use bearer-authenticated HTTP by default and resolve targets through `INTER_INSTANCE_CHAT_PEERS`. The receiver reuses one regular Web session per sender, preserving transcripts and provider context, and never treats another instance's content as user authorization
- `INTER_INSTANCE_CHAT_ALLOWED_PEERS` can restrict directed-request senders; when unset or `*`, any instance holding the shared token is allowed
- Discord sessions expose two continuation paths: a Web branch that inherits history, and remote input that uses shared admission to process the same Discord `contextKey` / appSessionId. After successful AI completion, the original user text and attachments are posted first, followed by the answer and output files. Message headers distinguish the Web user from the selected agent, with the working directory name as the fallback. The connected Bot remains the Discord author; shared Web authentication cannot identify an individual. Failed or cancelled AI turns do not publish the completion bundle. The latter bypasses the bot's own `MessageCreate` event to avoid loops. Sessions originating from Discord or Slack resolve their original chat URL through a dedicated API and expose it in the Web Chat pane header. Web branches retain a source-session ID that remains available after history injection
- Web conversations label direct and scheduled inputs as “あなた” (You) and “予約実行” (Scheduled run) using the stored source. Inputs without source metadata show “入力（送信元不明）” (Input, source unknown).
- Primary interactions are limited to creating a conversation, searching/selecting the latest 100 sessions, showing the latest 50 messages, and streaming responses over SSE
- Attachment uploads use `XMLHttpRequest.upload` progress events to show the file name, position within a multi-file selection, and transfer percentage above the composer on both desktop and mobile
- Workspace and uploaded files honor byte `Range` requests with `206 Content-Range`, allowing media elements including iPhone Safari to load metadata, seek, and play. Unsatisfiable ranges return `416`
- A transient session-detail read failure appears only after the safe GET retries are exhausted. A later successful read clears that read error without hiding a newer send or upload error
- Projects and reusable agents share the atomic `DATA_DIR/project-catalog.json` document. Sessions retain `projectId` and optional `selectedAgentId`. Legacy IDs survive migration; creation does not create a directory or Git repository. Execution combines shared context with the selected agent instructions.
- The Settings and Web Projects screens register existing absolute paths in the central workspace registry and can unregister unused workspaces. Unregistering never changes the directory or its files and is rejected for the default workspace, agent or existing-session references, and platform channel bindings
- `xangi service restart` and `xangi tool system_restart` use the new CLI to validate the production Web Project state read-only before requesting a restart. An incompatible state blocks the restart without modifying the state file
- Web backend resolution uses conversation override (`/backend set`) first, then the selected agent settings, then the runtime default. `/backend reset` removes only the conversation override. If moving a conversation changes provider backend, xangi does not reuse the old provider session ID and preloads the saved transcript into the next turn to preserve context
- `/settings` changes all seven `runtime-settings-command.ts` items through the shared dispatcher. The default model is a select when the backend returns model choices and a free-text input when discovery is unavailable. Channel choices load names from the connected Discord client's cache or Slack `conversations.list`; the UI shows names while retaining IDs only as internal values. Missing Slack scopes are translated into `channels:read` / `groups:read` and workspace-reinstallation guidance. A dedicated GET API returns the selected channel's saved overrides and effective values for the controls. Non-secret startup settings use a typed allowlist in `web-startup-settings.ts` and persist to the existing `.env`. Write-only inputs can save connection tokens and API keys to the existing `SecretStore`; the Web client receives configured status, never the stored values. `backend-auth-status.ts` enumerates every supported AI-agent CLI and checks login non-interactively through a dedicated status command, credential listing, model listing, or the existing Copilot SDK account request. AI CLI updates launch only the self-update subcommand in that module's fixed allowlist, without a shell, suppress raw output, and then probe the installed version again. It never returns secret values or raw CLI output, and reports non-authentication probe failures as unknown instead of incorrectly claiming the user is signed out. Arbitrary environment variables are rejected, and explicit environment variables continue to take precedence over stored values. Mutation APIs enforce same-origin requests, and the page labels changes as immediate, next-turn, or restart-time
- `GET /api/sessions` returns the latest 100 sessions plus `activity` and a `sessionMode` that describes whether provider context can continue, and supports server-side `lifecycle=open|closed` and `updatedSince` filters. `GET /api/sessions/:id` also returns `isActive` and `activity`, allowing Web Chat to recover from a broken send SSE by observing the same server turn or loading its persisted transcript. The POST is never retried automatically. Title derivation reads the first JSONL line in chunks instead of each complete log
- Monitor accumulates each agent turn's wall-clock duration per Session in `DATA_DIR/sessions.json` and shows the cumulative processing time on both cards and the detail panel. `Chat`, `Web`, and `Schedule` are independent toggles, with only `Chat` and `Web` enabled by default; enabled types share the same token/time presentation and can appear together. Scheduler Session titles use the schedule label instead of the full execution prompt, and long card titles are truncated to one line; pre-feature scheduler history is explicitly labeled as an approximation from Session creation to update
- The completed-Session range is independent of the `Chat`, `Web`, and `Schedule` toggles, offering 24 hours, 7 days, 30 days, or all history with 24 hours as the default
- Project filtering happens server-side in both `GET /api/sessions` and `GET /api/sessions/stream`. Typing in search no longer reconnects SSE, and the redundant initial search request is skipped
- Session-list SSE updates coalesce consecutive changes until the next `setImmediate`, sharing list construction and JSON serialization across connections with identical Project and Agent filters for that flush only. Initial snapshots remain immediate. Backpressured connections defer reconstruction until `drain`, then receive the latest state
- `/monitor` is the session-monitoring mode of the same React app. It presents Sessions in two columns: Working and Completed, without exposing the internal Open / Closed lifecycle. A stateless extension backend with no provider-side context appears only while its request is running; after the response completes it is omitted from both Working and Completed while its conversation log remains in Chat. Completed Sessions are limited to the last 24 hours by default. Errors and aborted turns stay in Working and use the card's status label and colored dot instead of a separate column. Cards and details use `POST /api/sessions/:id/close` to complete and `POST /api/sessions/:id/reopen` to return the same Session to Working, with Undo and desktop drag-and-drop. Running Sessions reject completion. Reopening restores activeByContext, preserves history and provider context, persists and notifies subscribers without invoking a model. It rejects another active Session in that context or scheduler history with 409. For multi-step work, the agent explicitly calls the `progress_card` tool to replace the Session plan. The durable plan stores `pending`, `in_progress`, and `completed` steps plus an optional note in `DATA_DIR/sessions.json`, with at most one current step. Collapsed Monitor cards show the current step and completed-step count, while details show every step with textual Pending / Current / Completed labels. Neither view infers a percentage. Completed history keeps the existing actions for continuing in the original Discord conversation or branching into a history-inheriting Web conversation. Account windows retrieved from an official structured source are shown regardless of whether that provider has a current Session and refreshed from `GET /api/usage` every 60 seconds. Provider cards can be collapsed or hidden. Per-Session context usage and progress-card updates are persisted and pushed in SSE snapshots. Chat also presents the model, the currently effective runner cwd, and context usage in a compact status line below each pane. Each snapshot resolves cwd from the Session workspace snapshot, or the current default workdir when absent, matching the runner workdir injected into every turn's runtime context. `GET /api/sessions/stream` carries turn-boundary, context, and progress snapshots, so the Session list is not polled.

See [Monitor card actions](usage.md#monitor-card-actions).

The Monitor “Complete all waiting” action submits the selected session IDs to `POST /api/sessions/close-waiting` in one request, persisting changes and notifying subscribers once. Sessions that have started running are skipped; skipped and failed counts are shown in the UI. Conversation history is preserved.
- Chat and file previews share `MarkdownBody`. The app-root `MarkdownPreferencesProvider` holds the line-break preference (enabled by default), persists it under `xangi-markdown-breaks` in `localStorage`, and synchronizes other tabs through storage events. Enabled rendering adds `remark-breaks` alongside `remark-gfm`; disabled rendering keeps standard soft breaks. Storage failures keep the current page usable and display a persistence warning. Original messages and files are never rewritten.
- `/workspace` is the workspace browser/editor mode of the same React app. `workspace-browser.ts` accepts workspace-relative paths and normalizes absolute paths that remain inside `WORKSPACE_PATH`; hidden/state/dependency/build paths, symlinks, non-text files, and files larger than 1 MiB remain unavailable. Web Chat text-file links become `/workspace?path=...&line=...` deep links that open the parent directory and file, then select the requested line. `MEDIA:` inside fenced, inline, or indented code is excluded from media splitting so only real media notation leaves the Markdown stream. Markdown YAML frontmatter provides `tags` for filtering, and files can be sorted by name or modification time. Saves compare the SHA-256 captured at read time and atomically rename a temporary file in the same directory. External changes return 409 so the UI can require a reload
- `WORKSPACE_BROWSER_EXCLUDE` controls directory visibility (default: none; example: `logs,skills,hooks,tmp`). Whitespace, empty items and duplicates are removed from the comma-separated value. An unset or empty value disables display exclusions. Matching is case-sensitive by exact workspace-relative path, without globs: `logs` matches only the root directory, while `tmp/web-uploads` matches that specific directory. Trailing `/` characters are removed. The listing API returns `excludedDirectoryCount`, and the UI shows how many directories were hidden by settings. It applies to all workspaces after restart. Direct-path listing, reading and saving remain available; existing access restrictions are unchanged.
- `/schedules` is the schedule-management mode. Its HTTP APIs add, edit, enable, disable, delete, and manually run jobs for Web, Discord, Slack, Telegram, and LINE. Manual runs require confirmation, reuse the normal scheduler runner, and may run a paused job without changing its saved enabled state or next scheduled time. A second run of the same job is rejected while the first is active. Web jobs store a reserved new-conversation value as `channelId` plus an optional `projectId`. At run time the Project is validated again, a fresh Web session is created, and the normal Web agent-runner path appends the turn to that session
- `agent-runs.ts` atomically persists an isolated execution ledger for comparisons and delegation at `DATA_DIR/agent-runs.json` with mode 0600. `POST /api/agent-runs` creates a fresh Web session with a fixed backend, model, effort, and registered workspace, then runs it asynchronously through the existing Dynamic Runner. The ledger keeps the task SHA-256, session IDs, status, duration, and backend-native usage; it stores a trajectory path only when the file was actually created. `GET /api/agent-runs` and `GET /api/agent-runs/:id` expose the manifests. Parent and child agents may use the same workspace or nested workspaces; the AI decides whether separation is appropriate for the task. When a child completes or fails, xangi delivers its result without waiting for other children; if the parent is busy, the host waits without repeated model turns. Local LLM user-facing error results are recorded as failed runs. External workflows remain responsible for gates and repair
- Chat, Files, Schedules, Monitor, and Extensions share one navigation shell. It becomes a left activity rail on desktop and a bottom navigation bar at 768 px and below or on short touch landscapes; Monitor, Extensions, and the theme selector move into the More sheet on those compact layouts. The system/light/dark preference is stored in localStorage and switches semantic color tokens through `data-theme`. Monitor displays an active Session as Running, an inactive Open Session as Waiting, and a Closed Session as Completed. Internally, `lifecycle` still tracks Open / Closed while `isCurrent` remains the separate next-input routing pointer. Existing sessions without `lifecycle` are Closed regardless of stale routing pointers and become explicitly Open only when they receive the next input
- React is bundled into static assets at build time, so distributed installations add no frontend runtime dependency beyond Node.js

### macOS, Linux, and WSL2 setup and update core

- Remote workers connect outbound to a dedicated WebSocket listener, separate from the internal Tool Server. A pre-registered worker authenticates with a file-backed token and advertises versioned capabilities. The MVP exposes system information, shell-free argv execution constrained by worker-local workspace and command allowlists, and read-only USB discovery. For diagnostics, `system.info` also reports the workspace roots and command allowlist currently loaded by the worker without exposing tokens, Gateway URLs, or configuration file paths. Device writes, serial control, automatic placement, and public-network transport are excluded until they have per-device approvals and TLS
- Remote worker lifecycle uses launchd on macOS and a systemd user service on Linux/WSL2. Pairing and private configuration persistence are shared; restart preserves credentials. On macOS, self-restart hands service replacement to a separate temporary launchd job so stopping the requesting worker cannot also terminate the process that registers its replacement. Linux checks the user manager before consuming a pairing code.
- `installer/layout.ts` separates application versions from workspace, state, and configuration. A future Windows adapter uses the same logical layout
- `installer/manifest.ts` and `updater.ts` provide Ed25519 and SHA-256 verification, an update lock, staging, and atomic current switching. Initial service activation performs a health check and rolls back on failure
- `installer/platform/darwin.ts` owns LaunchAgent behavior, keeping OS-specific lifecycle code outside the shared updater
- `installer/platform/linux.ts` owns the XDG layout and `systemd --user` lifecycle. It emits `WorkingDirectory=` without quoting the whole value and escapes spaces and other special path characters with systemd path syntax. WSL2 requires systemd; setup URLs use `wslview` when available and otherwise open in the Windows browser through `cmd.exe`
- `setup/guided-onboarding.ts` deterministically detects supported agent CLIs through `PATH`, `NVM_BIN`, `~/.nvm/versions/node/*/bin`, and `--version`. The detected absolute executable path is shared by the service PATH and runner. It sends only a short start prompt to the agent UI, stores detailed instructions in a temporary mode-0600 file, and removes that file when the agent exits. The initial flow fixes Web Chat to local access and does not inspect Tailscale until the service starts and `doctor` succeeds. Only after the local setup works does the agent offer Tailscale or LAN as optional access settings. `setup --access` changes only the access scope without returning completed onboarding to the bootstrap phase. Local and Tailscale modes keep the runtime on loopback; Tailscale adds a same-port TCP forward through Tailscale Serve only after the user selects it. LAN mode warns that Web Chat has no application-level authentication before binding to `0.0.0.0`. xangi's `setup --apply` and `setup --complete` remain responsible for configuration persistence, workspace-mode validation, repository-template application, and BOOTSTRAP completion checks
- `onboarding.json` atomically records `preflight`, `bootstrap_in_progress`, and `minimum_ready` in the configuration area as the source of truth for resume and diagnostics. There is no browser UI that replaces AI onboarding; when no supported agent is available it prints installation guidance and exits
- `secrets.json` is atomically stored with mode 0600 in the OS-specific configuration area. `xangi settings` opens a temporary GUI for Discord allowed-user IDs and tokens on loopback with a one-time URL, Host validation, no-store, and CSP. It never sends stored values to the browser and closes after saving, keeping connection settings out of the AI, workspace, setup JSON, and shell history
- `packaging/bootstrap.sh` is published as the shared `install.sh` entry point for every supported operating system. It detects Darwin / Linux and arm64 / x64, then dispatches to the target installer in the same GitHub Release. WSL2 follows the Linux path. A piped invocation always defers setup and service activation, installs the verified CLI, and tells the user to run `xangi setup` from a normal terminal. Shell/readline and an AI TUI never hand terminal ownership to each other inside the pipe
- `packaging/build-bundle.sh` packages the compiled runtime, production dependencies, documentation, and only the three allowlisted Web Chat HTML assets; it excludes `web/node_modules` and secret candidates. `packaging/build-installer.mjs` verifies the signed manifest and bundle during the release build, then embeds the manifest and artifact SHA-256 values plus the Ed25519 public key into each target installer. Later updates use the persisted public key. The target installer verifies the Node runtime, CLI entry point, and Web UI assets before committing the verified bundle, atomic `current` symlink, stable launcher, and `~/.local/bin/xangi` ahead of AI onboarding. External AI or service failures do not roll back the distribution, leaving `xangi setup` or `xangi install` available for recovery
- `.github/workflows/release-assets.yml` builds Darwin / Linux × arm64 / x64 bundles on native runners and limits the Ed25519 private key to the final manifest-signing job. Each installer receives a version-pinned artifact URL and a `releases/latest` manifest URL for update discovery, while bundles, manifests, installers, and checksums are attached to the same GitHub Release
- `workspace-template.ts` resolves the selected GitHub repository branch to its latest commit at selection time, downloads the commit-pinned archive without Git, records repository, commit SHA, and archive SHA-256, and atomically seeds an empty workspace. Normal install/update flows apply it only once. When the user explicitly selects template mode again during setup, xangi may safely reseed a missing or empty target even if prior application state remains. A workspace containing user files is never modified
- `platform/*-update.ts` manages a six-hour signed-channel check through LaunchAgent or a systemd user timer
- `xangi uninstall` uses the existing update-scheduler and service adapters to stop and unregister them before removing only the application root. Configuration, state, and workspace live outside the app and are retained by default; only explicit `--purge --yes` also removes configuration and state. The workspace is never an uninstall target
- Managed services enter through the execution-only `installer/runtime-config-main.ts`, which maps setup configuration into environment variables before importing the runtime. The `runtime-config.ts` library has no direct-execution path comparison, so the `current` symlink cannot suppress startup when its path differs from the resolved module path
- the common setup config is consumed by both managed services and checkout PM2 services. The checkout ecosystem receives only the non-secret config and state paths
- checkout `update` validates a clean worktree, branch, and upstream before `git pull --ff-only`, dependency installation, and build. `--managed` selects the signed managed updater
- checkout `doctor` detects PM2 and realpath-compares the Web Chat workdir reported by `/api/sessions` with the saved setup config. For Tailscale access it also verifies that Tailscale Serve forwards the effective Web Chat port to loopback
- `extensions.ts` stores only explicitly linked `xangi-extension.json` manifests in a mode-0600 `${DATA_DIR}/extensions.json` registry, isolated from instances using another DATA_DIR under the same OS user. At startup, the legacy per-user registry migrates only entries whose manifests are below the current `${DATA_DIR}/extensions/sources/`; entries owned by other instances are not copied. A schema-v2 manifest declares a relative entrypoint, a `managed-http` runtime, HTTP capabilities, and an optional UI path; it contains no fixed URL or port. xangi starts `serve --workspace <path>` as a child process and accepts only an OS-assigned `127.0.0.1` URL from its readiness JSON. A parent-generated bearer token is shared only with the child and internal proxies. Every child receives `XANGI_EXTENSION_INSTANCE_ID`; when Web Chat is enabled it also receives `XANGI_EXTENSION_HOST_URL` resolved from the effective bind settings, and when event delivery is enabled it receives `XANGI_EXTENSION_EVENTS_URL`. Successful validation of the readiness schema, ID, workspace, and loopback URL is the runtime-registration boundary. An initial health timeout, non-2xx response, or `ready: false` after that boundary is a recoverable cold-start state and does not stop or unregister the child. Status reports `running` (live process), `healthy` (2xx health response), and `ready` (a 2xx payload that is not explicitly `ready: false`) separately; legacy extensions that omit `ready` are treated as ready. Closing stdin or shutting down xangi stops the child
- The Web UI at `/extensions` shows xangi-search from the official curated catalog even on a first run with empty environment and state. The display catalog secures official entries first and treats configured manifests, repository sources, the linked registry, and status checks as independent inputs. If one input has an unsupported schema, malformed JSON, or a missing file, the API still returns the official and other valid entries with HTTP 200 and reports the partial failure through `degraded` and `issues`. Listing never migrates an old schema, repairs state, or fetches a replacement from the network. When an extension is linked, its linked manifest is the source of truth for displayed metadata. Repository metadata and update actions are associated only when the repository and linked manifests resolve to the same canonical path. If runtime state cannot be determined, the UI shows an unknown state instead of claiming that the extension is not installed and disables its actions. Mutating paths such as repository registration, setup, and update retain strict validation. Merely listing an official entry performs no network fetch or code execution; selecting Add starts public GitHub repository validation, retrieval, and a dedicated setup conversation. An extension linked earlier through the CLI or deployment tooling retains a separate Setup action that opens the same dedicated conversation instead of treating the installed state as completed setup. Local manifests preconfigured through `XANGI_EXTENSION_DEV_MANIFESTS` and public GitHub repositories added by the user are merged into the same catalog. It accepts only repository-root `https://github.com/owner/repository` URLs, uses no credentials, and verifies that the repository is public. xangi resolves the default branch to a commit SHA, downloads a commit-pinned tarball with a 50 MB limit, requires one archive root containing only regular files and directories, and atomically extracts it under `${DATA_DIR}/extensions/sources/`. It validates a root `xangi-extension.json` and stores the repository URL, commit SHA, archive SHA-256, addition time, and available license in mode-0600 `${DATA_DIR}/extension-sources.json`. No extension code runs at this stage. Add creates a dedicated Web session and selects repository-local setup instructions in this order: manifest `setup.instructions`, `XANGI_SETUP.md`, then `README.md`. The LLM treats those instructions as reference material that cannot override higher-level instructions, and receives the current xangi instance's extension registry path through the safe environment. The low-level install API links the manifest and asks the parent-process runtime manager to start it; remove stops and unlinks it without deleting extension code or data. Extensions that declare a UI gain an Open action backed by a same-origin proxy. The proxy uses only the running capability target and injects its private bearer token; browsers cannot submit an arbitrary upstream or token, and mutations are accepted only from the Web UI host
- Normal removal from the Extensions page does not unlink immediately; it starts a dedicated LLM conversation with the linked manifest's setup document and README. The LLM identifies extension-specific hooks, skills, `AGENTS.md` rules, schedules, and other workspace settings, presents an exact diff and retained items, and performs a minimal cleanup only after approval. It then invokes the parent process's fixed `extension_uninstall` tool instead of an arbitrary CLI found on `PATH`. The tool stops and unlinks in the current instance, verifies the registry and runtime state, and returns completion, linkage, hook reload timing, and restart requirements. Source and extension data remain by default, while a full purge requires separate approval. The low-level `DELETE /api/extensions/:id` remains available for automation and compatibility and only stops and unlinks
- Updates for repository-managed extensions begin in a dedicated `Update: <displayName>` Web session created from the Extensions UI. Any linked public GitHub source whose manifest declares `update.prepare.command` and `args` is eligible; the mechanism does not depend on a particular ID, repository, or package manager. The default branch's target commit SHA is pinned when the conversation starts. The LLM explains the plan, obtains any required approval, and reports the result, but it does not perform an arbitrary shell or Git update. The parent-process `extension_update` transaction takes the source lock, revalidates the target and current SHAs, validates the candidate manifest, stops the extension, atomically swaps the source, runs update preparation at the final path, relinks the registry, starts, and runs `doctor`. Preparation passes the manifest's program and arguments separately to `execFile` without a shell. Added permissions or capabilities and changed entrypoints, agent backends, UI mappings, or update preparation stop before the swap unless explicitly approved. A post-swap failure restores the old directory and registry, then starts and doctors the old version only when it had been running before the update. The source commit SHA and `updatedAt` are atomically persisted only after success. After a successful update, the same LLM rereads the manifest's setup document from the updated source and compares bundled skills with same-name workspace skills and related `AGENTS.md` rules. It proposes a workspace change only for material API, workflow, or always-on policy differences, stating the reason, target paths, and summary. Workspace edits require separate explicit approval and preserve user-specific rules through a minimal diff. Formatting-only differences, automatic workspace updates, local manifests without a managed repository source, and background automatic updates are out of scope
- An extension setup request resolves the repository-root README separately from the setup document. If the setup document contains a setting, workspace change, or optional feature that requires approval, the LLM presents the material difference, impact, and choices instead of converting it into a generic recommendation or future request. It neither applies the change before approval nor reports setup as complete while a choice remains pending, and it continues in the same setup conversation after the reply. After setup, status, and doctor succeed, the LLM uses only that README plus the workspace README, AGENTS.md, and top-level directory structure to understand the user's goals and existing workflow. It then proposes two or three uses with a fit rationale, the first request or action, and the expected result. The recommendation phase is read-only; workspace or settings changes, automation, external sending, and scheduled execution require separate explicit confirmation.
- Extensions with `autostart` enabled start with the xangi process. Startup logs distinguish extensions that are ready from processes that started but are still warming. The global `doctor` aggregates extension checks and reports `ready: false` as an error, while one failed or warming extension does not prevent unrelated chat platforms from starting; use of its capability returns an explicit error
- Capability-specific adapters remain separate from the shared lifecycle. The `workspace.search` adapter resolves the running URL from parent-process memory and injects the parent-only authorization header. Multiple xangi instances therefore own distinct child processes, automatically assigned ports, and workspaces. Each extension repository remains canonical for extension-specific implementation and operations
- `src/cli/xangi-main.ts` is the execution-only CLI entry point. It unconditionally invokes the `run()` exported by `src/cli/xangi.ts` and maps top-level errors to process exit codes. The CLI library does not decide whether to run by comparing `import.meta.url` with `process.argv[1]`, so the managed `~/.local/bin/xangi → app/bin/xangi → current → dist/cli/xangi-main.js` symlink chain has one unambiguous execution boundary
- A checkout's `bin/xangi` runs current `src/cli/xangi-main.ts` through local `tsx` and never selects an ignored, stale `dist/` tree. A distribution has no source tree, runs its bundled `dist/cli/xangi-main.js` and Node.js runtime, and allowlists the README and user-facing documentation used as onboarding sources
- `notionSyncEnabled` is a global gate that defaults to off. Status and disable do not contact the Notion API, and a normal run is rejected before an adapter is created. Only an explicit `run --once` bypasses the gate; disabling preserves sync state and backups for a later resume

### LINE Bot Integration (line.ts)

1:1 chat via LINE Messaging API. Design:

- `http.createServer`-based (matches `web-chat.ts`, avoids the Express dependency)
- Uses `@line/bot-sdk`'s `validateSignature` for raw-body + `X-Line-Signature` HMAC-SHA256 verification
- Passes text messages through `runWithBubbleEvents` to the Runner, then replies via `LineBotClient.replyMessage`
- Per-userId session isolation (`contextKey = line:<userId>`)
- `LINE_ALLOWED_USER` whitelist (`*` allows all, empty causes a startup error)
- Acks the webhook immediately (LINE expects HTTP 200 within 30 s; the rest is async)

#### Two-stage responsiveness defense (loading animation + reply→push auto-switch)

LINE has no thread or "new chat" UI boundary like Slack or Discord, and reply tokens expire 60 s after the inbound event. Long thinking time or local-LLM tool loops can easily turn into "ghosted" experiences. Two layered defenses cover this:

1. **Instant ACK — Loading animation API**: Right after the allowlist check (before the runner starts), `handleEvent` calls `client.showLoadingAnimation({ chatId, loadingSeconds })` which hits LINE's official `POST /v2/bot/chat/loading/start`. The "typing…" indicator appears in the chat immediately and disappears when the bot sends its next message. Failure is non-fatal (`console.warn` only). DM-only feature (groups are ignored by LINE, but the API call still succeeds). Duration is controlled by `LINE_LOADING_ANIMATION_SECONDS` (default 60; `snapLoadingSeconds` snaps to one of 5/10/15/20/25/30/40/50/60). Disable with `LINE_LOADING_ANIMATION_ENABLED=false`.

2. **Reply→Push auto-switch — Slow response fallback**: A `setTimeout` armed with `LINE_SLOW_RESPONSE_THRESHOLD_MS` (default 45000 ms). When it fires, the reply token is consumed by sending `🤔 ちょっと待ってね、考えてる…` (the `slowFiredRef` flag is set). After the runner finishes, the send path is chosen from `slowFiredRef.value` and `elapsedMs`:
   - `slowFiredRef.value === true` → reply token consumed; must use Push API
   - `slowFiredRef.value === false` and `elapsedMs < threshold` → reply token still valid → use reply
   - Otherwise → safe fallback to Push

   If reply fails afterwards, push is retried as a secondary fallback (both failures are logged via `console.error`). Set `LINE_SLOW_RESPONSE_ENABLED=false` to disable, but responses over 60 s would then be lost entirely (not recommended).

   The Push API is free for the first 200 messages/month on personal Official Accounts; usage beyond is billed. If slow responses are frequent on a local LLM (Gemma, etc.), increase the threshold or use a faster inference backend.

#### Session boundaries (idle reset + reset command)

LINE has no explicit conversation boundary UI like Slack's threads or Discord's "new chat" button. xangi switches sessions using a two-layer time-based + command-based approach:

1. **Reset-command detection**: In `handleEvent`, right after the allowlist check and before the loading animation or runner, `isResetCommand(text, patterns)` checks for an exact match (case-insensitive, whitespace stripped). On match, the active session is archived via `archiveSession()`, a new one is created via `ensureSession()`, "最初からお話するね！何かあった？" is sent via `replyMessage`, and the function returns without invoking the runner. Default patterns are limited to three unambiguous slash commands: `/reset` `/new` `/clear`. The idle reset (time-based) is the primary boundary; commands serve as a manual escape hatch. Japanese natural-language phrases have fuzzy boundaries against neighboring phrases ("リセットってどういう意味？", "最初からお話したい"), so they are excluded from defaults and must be added explicitly via `LINE_RESET_TEXT_PATTERNS` (CSV) if needed.
2. **Idle session reset**: For non-reset messages, if the current session's `updatedAt` is older than `LINE_IDLE_RESET_HOURS` (default 4 h), `hasSessionGoneIdle()` returns true → `archiveSession()` is called, then `ensureSession()` creates a new session. Children's conversations cluster naturally around school / sleep / meal patterns, so 4 h is a good cut. The `logs/sessions/*.jsonl` files are kept after archiving, so history is preserved.

Both features can be disabled independently (`LINE_IDLE_RESET_ENABLED=false`, `LINE_RESET_TEXT_PATTERNS=`). Combined with Rich Menu button bindings ("Start over" → sends `リセット` → reset-command detection path), this gives a clean integrated experience.

The public endpoint is provided externally (Tailscale Funnel / Cloudflare Tunnel). See [`docs/en/line-setup.md`](line-setup.md).

### Telegram Bot Integration (telegram.ts)

Supports messaging via Telegram Bot API. Design:

- Uses `grammy` library. Supports both webhook and long polling startup modes (long polling is the default).
- Monitors text, photos, videos, and documents with allowed MIME types, and processes only DMs and authorized group chats. Media reception is explicitly opt-in.
- Performs allowlist validation for authorized user IDs (`TELEGRAM_ALLOWED_USER`) and authorized bot IDs (`TELEGRAM_ALLOWED_BOTS`).
- For group chats, begins responses on bot mention, reply to bot, or message detection in `TELEGRAM_AUTO_REPLY_CHATS`.
- Strips the `@xangi_bot` mention automatically before passing text to the Runner.
- Implements an infinite reply loop guard (`TELEGRAM_ALLOWED_BOTS_MAX_CONSECUTIVE`) that caps consecutive replies to the same bot.
- Updates the thinking/streaming process inline using `editMessageText` at a 1-second interval powered by `StreamSession`.
- Stores inbound media only after authorization, validates size, MIME metadata, and signatures for known formats, groups one album into one agent turn, and removes stored files according to the retention setting.
- Serializes media download through agent execution in a per-chat queue. Generation checks invalidate old work after `/new` or `/stop`, and discard files already downloaded by invalidated work.
- Classifies structured agent attachments as images, MP4 videos, or other documents for Telegram delivery. It does not automatically retry attachments with ambiguous delivery status, avoiding duplicate uploads.
- Caps individual messages to Telegram's 4096-character limit and splits longer text using `splitMessage`.
- Handles session reset commands (`/reset`, `/new`, `/clear`), cancellation of running, queued, and media-download work (`/stop`), and simple help guidance (`/help`).

### Agent Runner (agent-runner.ts)

An interface that abstracts AI CLIs:

```typescript
interface AgentRunner {
  run(prompt: string, options?: RunOptions): Promise<RunResult>;
  runStream(prompt: string, callbacks: StreamCallbacks, options?: RunOptions): Promise<RunResult>;
  cancel?(channelId?: string): boolean;
  destroy?(channelId: string): boolean;
  hasRunner?(channelId: string): boolean;
  /** Returns the active request's timeout state for UI countdown */
  getTimeoutState?(channelId: string): TimeoutState;
  /** Called by the +5m button to extend the active request's timeout */
  extendTimeout?(channelId: string, additionalMs: number): ExtendTimeoutResult;
}
```

Extensions can join the same interface through an `agentBackend` declaration in their manifest. xangi's `ExtensionAgentRunner` owns only the shared HTTP contract and transcript persistence; search, formatting, and model-specific behavior remain in the extension. See [Extension Integration](usage.md#extension-integration) for the installation flow.

Session-oriented Runner implementations (Claude Code / Codex / Cursor / Grok / Antigravity / GitHub Copilot / Local LLM / Dynamic) are also
`EventEmitter`s and emit `timeout-started` / `timeout-extended` / `timeout-cleared`
events so upstream consumers (web-chat SSE / Discord bot / Slack bot) can refresh the UI. Single-request HTTP adapters do not expose these timeout events.

Codex CLI run/runStream reset completion state on turn.started and require both turn.completed and process exit 0 for success. Missing completion raises IncompleteAgentTurnError, suppressing successful response persistence, automatic resume retries, and error follow-ups. A turn.failed event remains a failure even if the process exits with code 0.

### Activity Store (activity-store.ts)

`runWithBubbleEvents` updates a lightweight snapshot of the current turn from the shared lifecycle.

- `turn.started` equivalent sets `thinking`
- `onText` sets `streaming`
- `onToolUse` sets `tool` and records recent tool lines
- `onComplete` / cancel / error set `complete` / `aborted` / `error`
- When a caller supplies `eventTextSanitizer`, activity and shared events receive sanitized display text while the raw Runner response remains available for transcripts
- Current-state snapshots remain process-memory only. Commentary and tool boundaries are appended chronologically to `logs/monitor-activity/*.jsonl`; the final streamed segment is omitted because the assistant reply already preserves it
- `sessions.json` and conversation transcript formats remain unchanged. Web Chat lazily loads History through `GET /api/sessions/:id/turn-history`
- `GET /api/sessions` and the Even Terminal compatible `GET /api/sessions?provider=...` read the same activity data

### Timeout Controller (timeout-controller.ts)

The whole-turn deadline uses `TIMEOUT_MS` (60 minutes by default), independently of `LOCAL_LLM_TIMEOUT_MS` (30 minutes). Non-streaming calls are timed through body completion; streaming calls monitor initial reception and gaps between received chunks. Data resets only the receive deadline, never the whole-turn deadline.

A shared helper that centralizes per-channel timeout state for every runner:

```typescript
class TimeoutController extends EventEmitter {
  start(channelId, onTimeout): void; // start request + emit 'timeout-started'
  clear(channelId, reason): void; // completed / error + emit 'timeout-cleared'
  extend(channelId, additionalMs): ExtendTimeoutResult; // extend + emit 'timeout-extended'
  getState(channelId): TimeoutState; // UI consumption
  clearAll(reason): void; // shutdown cleanup
}
```

- `start()` schedules `setTimeout(onTimeout, baseTimeoutMs)`
- `extend()` reschedules the timer and rejects with `max_timeout_exceeded` if the new
  deadline would exceed `maxTimeoutAt` (request start time + 1 hour)
- `onTimeout` looks up the _current_ AbortController / child process so that retries
  swapping out the underlying resource still get killed on timeout

### Dynamic Runner Manager (dynamic-runner.ts)

A wrapper that dynamically switches backend, model, and effort per channel:

```
Message received
  → BackendResolver.resolve(channelId)
  → Retrieve { backend, model, effort }
  → DynamicRunnerManager routes to the appropriate runner
  → Execute
```

BackendResolver priority:

1. channelOverrides set via `/backend set` (in-memory, persisted to CHANNEL_OVERRIDES in `.env`; Discord threads resolve through the parent channel ID)
2. Defaults from `.env` (`AGENT_BACKEND`, `AGENT_MODEL`, `AGENT_EFFORT`)

`backend-effort.ts` centralizes the effort levels supported by each backend. When model discovery returns `supportedEfforts`, the UI and interactive save-time validation use the intersection of the backend capabilities and the selected model capabilities (or the discovered default model when no model is specified). Codex uses app-server metadata, GitHub Copilot uses the official SDK, OpenCode uses variant metadata from `models --verbose`, and Grok uses the CLI-generated model cache. Cursor and Antigravity detect entries whose model ID already encodes effort and do not display or send a conflicting second value. An explicit `supportedEfforts: []` means unsupported and does not fall back to backend defaults. Claude Code has no machine-readable model catalog, so it uses the CLI-wide range. `CHANNEL_OVERRIDES` loading rejects values unsupported at the backend level. Each runner translates a resolved effort into effective CLI arguments.

A `scope:global` change persists backend, model, and effort as one setting in `.env` and `BackendResolver`, then swaps the default runner. A runner already executing a turn remains alive until that turn completes; only subsequent turns use the new setting. A channel override that explicitly selects a backend or model does not inherit the global effort unless that channel also specifies an effort.

### System Prompt (base-runner.ts)

Manages the system prompts that xangi injects into AI CLIs:

- **Chat platform info** — A short fixed text indicating the conversation is via Discord/Slack
- **XANGI_COMMANDS** — Keeps only runtime contracts such as long-running work, self restart, `MEDIA:`, and platform-specific identifiers in the persistent prompt
  - Command usage is stored in `xangi tool help <topic|command>` metadata and loaded only when needed
  - User-facing slash commands keep each platform's `/help` and command metadata as their source of truth
  - When the platform is unknown, no platform-specific rules are injected, preventing Discord and Slack instructions from being mixed
- **Platform identification** — Each message is annotated with `[Platform: Discord]` or `[Platform: Slack]`. The AI uses the appropriate commands accordingly
- **No duplicate fixed instructions** — CLIs with a native system-instruction channel use it. CLIs that require embedding instructions in a user prompt receive them only on the first turn of a provider session, not on resume. A stale-session retry that starts a new provider session restores the fixed instructions
- **Turn-history display** — The shared event layer persists streamed commentary and tool calls chronologically for every backend. Discord keeps the compatibility setting `DISCORD_TOOL_HISTORY_MODE=button|inline|off`; the default `button` mode leaves completed messages clean and exposes history only to the clicking user through an ephemeral `History` response. Discord defers the interaction before loading history to meet its acknowledgement deadline and restores persisted history from the turn reference embedded in new buttons after a process restart. Discord and Slack share one formatter that folds consecutive commentary line breaks and renders one event per line. Slack uses the same `History` button; the `Close` button on its user-only ephemeral response deletes only that response. Web Chat adds a per-answer `History` disclosure restored through `/api/sessions/:id/turn-history` after reload. The previous `/tool-history` API and environment-variable names remain available for compatibility. `DISCORD_SHOW_TOOL_BUTTON=false` hides the Discord button. `inline` retains the legacy tool-only lines above the message, and `off` hides completed history. `DISCORD_SHOW_TOOL_USE=false` maps to `off` and `true` maps to `inline`. During a turn, xangi shows raw commands unless `DISCORD_SHOW_LIVE_TOOL_USE=false`. Completed history normalizes internal context tools into labels such as `workspace-RAG検索`; Bash/exec entries strip wrappers such as `/bin/bash -lc`. Live Bash/exec input is capped at 200 characters and can be configured with `XANGI_TOOL_DISPLAY_MAX`.
- **Reply suggestions** — Discord, Slack, and Web Chat generate suggestions in a dedicated JSON block within the same AI response and remove that block before display. Discord and Slack expose one public `返信候補` button and reveal choices ephemerally to the requesting user. Web Chat uses a collapsed control below the response. Selecting a choice continues the same session. Discord's `/replysuggestions` command persists a global override in `settings.json`; every platform checks it immediately before processing a message. OFF skips suggestion prompt injection. Session titles and transcript views also remove history-prefetch and suggestion-generation metadata.

#### Runtime context injection (`runtime-context.ts`)

Each turn prepends one line containing the agent workspace and Git repository:

```text
[runtime] cwd=/home/user/workspace repo=workspace@main
```

- `cwd` comes from the workdir used by that runner. When omitted, it falls back to `process.cwd()`, matching the directory inherited by the child process. The normal config path sets the runner workdir from `WORKSPACE_PATH`.
- Git information is resolved from that same workspace and cached for five seconds.
- This keeps the prompt aligned with the directory passed to the AI CLI even when the xangi checkout and agent workspace are different.
- Set `XANGI_RUNTIME_CONTEXT_ENABLED=false` to disable this injection. The default is `true`.

AGENTS.md / CHARACTER.md / USER.md and other workspace settings are delegated to each AI CLI's auto-loading feature:

| CLI         | Auto-loaded Files        | Injection Method                                                                                                                           |
| ----------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Claude Code | `CLAUDE.md`              | `--append-system-prompt` (one-time)                                                                                                        |
| Codex CLI   | `AGENTS.md`              | Loaded natively by the CLI; xangi's fixed instructions are embedded only in the first provider-session user prompt                         |
| OpenCode    | `AGENTS.md`              | Loaded natively by the CLI; `.agents/skills` is delegated to OpenCode; fixed xangi instructions are embedded only in the first user prompt |
| Cursor CLI  | `AGENTS.md`              | Loaded natively by the CLI; fixed xangi instructions are embedded only in the first user prompt                                            |
| Grok CLI    | CLI-specific             | Fixed xangi instructions are appended to the system prompt with native `--rules`                                                           |
| Copilot CLI | CLI-specific             | Fixed xangi instructions are embedded only in the first provider-session user prompt                                                       |
| Antigravity | CLI-specific             | Fixed xangi instructions are embedded only in the first provider-session user prompt                                                       |
| Local LLM   | `AGENTS.md`, `MEMORY.md` | Directly embedded in system prompt (`CLAUDE.md` is typically a symlink to `AGENTS.md`, so it's excluded)                                   |

### AI CLI Adapters

| File                  | Supported CLI            | Features                                                                               |
| --------------------- | ------------------------ | -------------------------------------------------------------------------------------- |
| claude-code.ts        | Claude Code              | Streaming support, session management                                                  |
| persistent-runner.ts  | Claude Code (persistent) | Persistent process via `--input-format=stream-json`, queue management, circuit breaker |
| codex-cli.ts          | Codex CLI                | Made by OpenAI, 0.98.0 compatible, cancel support                                      |
| opencode-cli.ts       | OpenCode                 | JSON event streaming, session resume, `--auto` permissions, variant support            |
| cursor-cli.ts         | Cursor CLI               | `cursor-agent` command, JSON/stream-json, tool call display support                    |
| grok-cli.ts           | Grok CLI                 | xAI `grok` command, json/streaming-json, tool call display support                     |
| antigravity-cli.ts    | Antigravity CLI          | Google `agy`, Agy 1.1.8+ JSON/stream-json, slash-expansion probing, legacy fallback    |
| github-copilot-cli.ts | GitHub Copilot CLI       | JSONL streaming, session resume, permission control tied to SKIP_PERMISSIONS           |
| local-llm/runner.ts   | Local LLM                | Direct calls to local LLMs like Ollama, tool execution & streaming support             |

`backend-models.ts` centralizes backend model discovery. It only uses the Codex App Server `model/list` method, the Cursor / Grok / Antigravity `models` commands, and the Ollama or OpenAI-compatible Local LLM endpoints. It does not invent a static model list for CLIs that expose no discovery interface. `models-command.ts` builds the shared, read-only `/models [backend]` command for Discord, Slack, Web, Telegram, and LINE, plus the AI-facing `xangi tool models` command. With `--use <model-id>`, the AI can select the next turn's model after allowlist and dynamic-discovery validation. Both the external command and Tool Server use the single name `models`.

The settings page loads and displays runtime/startup settings independently of connection/authentication checks. Pending and failed connection checks appear in the connection section, with a section-specific retry. CLI version probes use asynchronous processes with a timeout so the Web server can handle other requests while detection runs.

`runtime-settings-command.ts` provides structured dispatch for chat- and Web-controlled runtime settings. Discord native commands, Slack `/backend`, the AI-facing `xangi tool runtime_settings`, and the Web UI's `/api/runtime-settings` share the same validation and persistence logic. It does not execute arbitrary slash-command strings: both the shared dispatcher and Web API explicitly allow only `backend`, `llmmode`, `autoreply`, `notify`, `threadmode`, `replysuggestions`, and `respondtobots`.

#### Shared One-shot CLI Runner Core (cli-runner-core.ts)

The seven adapters (claude-code / codex-cli / opencode-cli / cursor-cli / grok-cli / antigravity-cli / github-copilot-cli) are built on the
abstract base class `CliRunnerBase`. The base class owns the shared scaffolding, so each
adapter only implements "command argument building" and "JSONL event interpretation
(`CliStreamParser`)":

- **Process management**: spawn, registration/cleanup in `processManager` / `activeProcesses`, `cancel` / `hasRunner`
- **Timeouts**: integration with `TimeoutController` (remaining-time UI / extension). Requests
  without a channelId are outside the controller's scope, so a fixed fallback timer covers them
- **JSONL buffering**: assembling lines split across chunks (`jsonl-buffer.ts`) and flushing
  the trailing buffer after process exit
- **Exit error construction**: priority "CLI error event body > stderr > exit code only", so
  real reasons such as usage-limit errors are surfaced instead of swallowed (all adapters)
- **Centralized error notification**: `callbacks.onError` is invoked only by the base class.
  The first attempt before a stale-session retry uses `notifyOnError: false` to suppress
  spurious error notifications
- **Stale session auto-recovery**: resume failures with an invalidated sessionId are detected
  and retried once with a fresh session (all runners: claude-code / codex / cursor / grok)


`cancel` immediately rejects the target request and does not turn late stdout or a zero exit code into successful completion. Process exit is tracked separately: `processManager` rejects another process for the same channel until `close`. `tests/backend-lifecycle.test.ts` mocks the process boundary and applies the same execution, continuation, cancellation, and channel-isolation checks to the actual Codex and Claude adapters, without calling agent CLIs or model APIs.

#### Local LLM Adapter Detailed Design

`LLMMessage.role = runtime` identifies internal regeneration, step-limit, Stop-hook, and pseudo-tool recovery instructions. It stays distinct from human `user` input in session memory and becomes `user` only in `toOpenAIMessages()` / `toOllamaMessages()`. Explicit `system` messages are not demoted; the base prompt remains at the beginning. This supports templates rejecting mid-conversation system messages while preserving chronology and tool call/result associations. Like existing intermediate messages, runtime instructions are not restored from transcript JSONL.

`view_image` returns image data through `ToolResult.images`, separately from text output. After all tool responses in the round, the runner appends a runtime message containing the images. It becomes a user message at API serialization, reusing existing image conversion without requiring image support in tool-role content. Pseudo-tool recovery also preserves images; trajectory logs contain text results only. Reopen images when needed after restart or history compaction.

**Session Retry Flow:**

```
1. Add user message to session history
   ↓
2. Send request to LLM API
   ↓
3a. Success → Return tool loop or final response
3b. Error occurred
   ↓
4. Evaluate error with isSessionRelatedError()
   - context length exceeded / too many tokens / max_tokens / context window
   - invalid message / malformed / 400 / 422
   ↓
5a. Session-related error → Clear session (keep only last user message) → Retry
5b. Not session-related → Generate user-facing message with formatLlmError() and return
   ↓
6. Retry also failed → Return error message via formatLlmError()
```

**Tool Calling Flow (llm-client.ts):**

The LLM client has two API paths: Ollama native API and OpenAI-compatible API. Note the different message formats for tool calling:

| Item                     | OpenAI-compatible API           | Ollama Native API                     |
| ------------------------ | ------------------------------- | ------------------------------------- |
| Assistant tool calls     | Identified by `tool_calls[].id` | Identified by `tool_calls[].function` |
| Tool message association | `tool_call_id` (by ID)          | `tool_name` (by name)                 |
| Conversion function      | `toOpenAIMessages()`            | `toOllamaMessages()`                  |

In the Ollama native path, a reverse lookup map from `toolCallId` to `tool_name` is used for association. `toOllamaMessages()` is shared by both `chatOllamaNative` and `chatStreamOllamaNative` so tool history is never dropped on the streaming path.

**`chatStream` with tools / tool_choice (OpenAI-compatible streaming path):**

`chatStream` carries `tools` / `tool_choice` in the payload, same as `chatOpenAI`. Without `tools` on the streaming path, when the LLM decides a tool call is needed it falls back to emitting a pseudo tool_call string as plain text (e.g. `<|tool_call>call:fn{args}<tool_call|>`) — a format drift observed in practice with Gemma 4 26B-A4B-NVFP4 on vLLM.

`LLMChatOptions.toolChoice`:

| Value                                      | Purpose                                            |
| ------------------------------------------ | -------------------------------------------------- |
| `'auto'`                                   | LLM decides (OpenAI default)                       |
| `'none'`                                   | Forces text-only reply (used for the final answer) |
| `'required'`                               | Forces a tool call                                 |
| `{ type: 'function', function: { name } }` | Forces a specific tool                             |

`executeStreamLoop` sets `toolChoice='none'` on the final chatStream call so the model cannot try to call another tool — preventing the pseudo tool_call text leak after the tool loop has completed. Codex CLI's Responses API sends streaming and tools/tool_choice as a single integrated request (`codex-rs/core/src/client.rs`); xangi stays on Chat Completions but achieves the equivalent effect via `tool_choice='none'`.

**Ollama native path: tools / tool_choice:**

The Ollama native API (`/api/chat`) also carries `tools` in the payload in both `chatOllamaNative` and `chatStreamOllamaNative`. When `LOCAL_LLM_THINKING=false` and the URL contains `11434` / `ollama` (the `isOllamaUrl()` check), `chatStream` dispatches to `chatStreamOllamaNative`. If `tools` were missing on this path, the same format drift seen on the Gemma 4 / vLLM path (pseudo tool_call strings leaking as text in the final answer; the actual reply body not being generated) would occur for Ollama-hosted models like Qwen3.6 as well.

The Ollama native API does not officially support the OpenAI `tool_choice` parameter (it is silently ignored). Therefore `toolChoice='none'` is **emulated by not sending `tools` at all** — with no tools available, the LLM cannot call one, which is equivalent to forcing a text reply. `toolChoice='auto'` / `'required'` keeps `tools` in the body but omits `tool_choice` itself (best-effort; Ollama ignores it).

**Shared helpers (4-path consistency guarantee):**

To ensure the four paths (`chat` / `chatStream` × OpenAI / Ollama) inject tools and convert messages identically with no drift, the following helpers are consolidated at the top of `src/local-llm/llm-client.ts`:

| Helper                            | Purpose                                                              | Callers                                      |
| --------------------------------- | -------------------------------------------------------------------- | -------------------------------------------- |
| `applyOpenAITools(body, options)` | Inject OpenAI-style tools/tool_choice                                | `chatOpenAI`, `chatStream` (OpenAI branch)   |
| `applyOllamaTools(body, options)` | Inject Ollama-style tools + emulate `tool_choice='none'`             | `chatOllamaNative`, `chatStreamOllamaNative` |
| `toOllamaMessages(messages)`      | Convert LLMMessage → Ollama format (images / tool_calls / tool_name) | `chatOllamaNative`, `chatStreamOllamaNative` |

Adding new behavior (extra tool_choice values, new message fields, new providers) only requires touching one helper to reflect across all four paths. The test suite (`tests/local-llm-client-ollama-tools.test.ts`) covers both the helper units and the Ollama payload at the integration level.

**Error Handling Design:**

- `isSessionRelatedError()` — Lowercases the Error instance message and checks if it matches known patterns caused by session history. Always returns false for non-Error objects
- `formatLlmError()` — Converts connection errors, timeouts, authentication errors, rate limits, and server errors into clear user-friendly messages. Returns a default message for non-Error objects
- Cache-aware compaction — only at a token threshold, replaces old complete turns with a structured checkpoint while retaining the recent tail in the same Session. It does not delete the leading message on every turn

**Context budget and cache-aware compaction (`runner.ts`: `loadContextBudget`):**

To align xangi's session limit with the LLM's `--max-model-len` (vLLM) or `num_ctx` (Ollama), limits are derived from env vars. History is not sliced or shifted on every turn. By default, one batch compaction runs when estimated history reaches 30% of `NUM_CTX`, keeping the prompt prefix stable between compaction boundaries so provider prefix caches remain reusable.

Priority:

1. If `LOCAL_LLM_CONTEXT_MAX_CHARS` is set explicitly → use it (highest priority)
2. Otherwise, derive from `LOCAL_LLM_NUM_CTX` (default 32768):

```
historyTokens   = NUM_CTX - SYSTEM_PROMPT_BUDGET - OUTPUT_BUDGET - SAFETY_MARGIN
contextMaxChars = max(historyTokens * CHARS_PER_TOKEN, 8000)   # 1 token ≈ 3 chars (conservative for JA-mixed)
```

Example: with `NUM_CTX=32768` → `(32768 - 8000 - 4096 - 1000) * 3 = 59016 chars`.

| env                                     | Role                                     | Default      |
| --------------------------------------- | ---------------------------------------- | ------------ |
| `LOCAL_LLM_CONTEXT_MAX_CHARS`           | Explicit override (skip derivation)      | Auto-derived |
| `LOCAL_LLM_SYSTEM_PROMPT_BUDGET_TOKENS` | Tokens reserved for the system prompt    | `8000`       |
| `LOCAL_LLM_OUTPUT_BUDGET_TOKENS`        | Max output tokens per request            | `4096`       |
| `LOCAL_LLM_SAFETY_MARGIN_TOKENS`        | Safety margin                            | `1000`       |
| `LOCAL_LLM_CONTEXT_KEEP_LAST`           | Message/character-trigger retention target (token budget takes priority) | `10` |
| `LOCAL_LLM_TOOL_RESULT_MAX_CHARS`       | Tool result truncation when inserted     | `4000`       |
| `LOCAL_LLM_MAX_SESSION_MESSAGES`        | Non-token fallback trigger               | `50`         |
| `LOCAL_LLM_COMPACTION_THRESHOLD_RATIO`  | Trigger ratio relative to `NUM_CTX`      | `0.30`       |
| `LOCAL_LLM_COMPACTION_KEEP_TOKENS`      | Recent-tail token budget (at most half the trigger)    | 10% of `NUM_CTX` (2000–12000) |
| `LOCAL_LLM_COMPACTION_COOLDOWN_MS`      | Retry delay after summary failure        | `60000`      |
| `LOCAL_LLM_IMAGE_ESTIMATE_TOKENS`       | Estimated tokens per image               | `2048`       |

Compaction retains complete recent user turns within the estimated token budget, including image estimates. Token limits take priority over `LOCAL_LLM_CONTEXT_KEEP_LAST`, which is only a retention target for message/character fallback triggers. The retained-token target is capped at half the compaction trigger to leave room for subsequent turns. The latest turn is always kept intact, even if it alone exceeds the target. A checkpoint without any newly removable history is not summarized again. Tool calls and results remain in the same turn. Failed summarization or checkpoint persistence preserves the original history and applies the existing retry cooldown.

The boundary is always a user message with a transcript ID, so assistant tool calls are never split from their tool results. Images use a fixed per-image token budget instead of base64 length. Old image base64 data is omitted from the summary request, while images in the recent tail remain intact. On success, xangi appends the summary, first retained message ID, and before/after token and message estimates to `DATA_DIR/logs/session-compactions/<appSessionId>.jsonl`. Restart restores the latest checkpoint plus normal transcript entries from that boundary. This side log is not exposed in Web Chat history. If summarisation or persistence fails, the original history remains unchanged and retries wait for the cooldown.

The `ContextBudget` value includes derivation details (`source: 'explicit' | 'derived'`, per-token budgets) and is logged at startup for tuning/debugging traceability.

**Per-channel Local LLM Overrides (backend-resolver.ts):**

`ChannelOverride.localLlmMode?: 'agent' | 'chat'` and `localLlmReasoningEffort` sit alongside `backend / model / effort`, allowing `CHANNEL_OVERRIDES` JSON to switch both the Local LLM mode and the OpenAI-compatible `reasoning_effort` per channel. Without a channel override, xangi uses `LOCAL_LLM_REASONING_EFFORT`, then the provider default when that is also unset.

```json
{
  "ch_id": {
    "backend": "local-llm",
    "model": "gemma4-26b-a4b-nvfp4",
    "localLlmMode": "agent",
    "localLlmReasoningEffort": "low"
  }
}
```

`MODE_DEFAULTS` (runner.ts):

| mode    | tools | skills | xangiCommands |
| ------- | ----- | ------ | ------------- |
| `agent` | ✅    | ✅     | ✅            |
| `chat`  | –     | –      | –             |

**Per-call application flow:**

```
RunOptions.localLlmMode (DynamicAgentRunner injects resolved.localLlmMode)
   ↓
runner.run() / runStream() calls resolveCallModeFlags(callMode) → ModeFlags
   ↓
buildSystemPrompt(flags) and llmTools = callFlags.tools ? getAllTools() : []
are recomputed per-call
```

Note: individual env vars at startup (e.g. `LOCAL_LLM_TOOLS=false`) are **ignored** when a per-call override is supplied — `MODE_DEFAULTS` are applied directly.

**`/llmmode` slash command (index.ts):**

`/llmmode <agent|chat|default|status>` flips the per-channel mode interactively. `agent/chat` invokes `BackendResolver.setChannelLocalLlmMode()` for in-memory + `.env` persistence. `default` clears the override. `status` displays the currently resolved mode. The command is disabled by `ALLOW_LLM_MODE_COMMAND=false` (default `true`).

**`/llmeffort` slash command:**

`/llmeffort <none|minimal|low|medium|high|xhigh|max|default|status>` persists the parent channel's `localLlmReasoningEffort` in memory and `.env`. The Local LLM runner injects it into each chat and streaming request, and `LLMClient` emits the top-level OpenAI-compatible `reasoning_effort` field. `default` removes the channel override.

**Tool Deferred Loading (`tool_search`, Codex / Claude Code style):**

Passing every tool schema on every turn pressures the context and triggers format drift / mis-selection on Local LLMs. Inspired by Codex CLI's `tool_search` (stable=true, `TOOL_SEARCH_DEFAULT_LIMIT=8`) and Claude Code's `ToolSearch`, we activate tool schemas on demand.

Design pillars:

1. **Always-loaded set (per-process default)**: `loadAlwaysLoadedToolNames(env)` reads `LOCAL_LLM_ALWAYS_LOADED_TOOLS` at startup. If unset, the default is `read,write,edit,exec,glob,grep,send_file,web_fetch,tool_search`. `tool_search` is always included unconditionally (it is the entry point to call deferred tools)
2. **Active set (per-session)**: `Session.activeToolNames: Set<string>` is initialised from the always-loaded set and is dynamically extended by `tool_search` results
3. **Recomputed each iteration**: At the top of each `executeAgentLoop` / `executeStreamLoop` iteration, `getActiveTools(session.activeToolNames)` rebuilds the schema list passed to `body.tools`. Newly activated tools become callable **on the next turn**
4. **Deferred catalog rendering**: `buildSystemPrompt` adds a "Deferred Tools (load on demand via tool_search)" section listing the names + descriptions of deferred tools (no schemas — token-saving)

`tool_search` scoring (`scoreToolMatch`):

| Match type                 | Score       |
| -------------------------- | ----------- |
| Exact name match           | 100         |
| Substring of name          | 50          |
| Query token in name        | +20 / token |
| Query token in description | +10 / token |

Top N results (`LOCAL_LLM_TOOL_SEARCH_LIMIT`, default 8) are sorted by descending score and added to the session via the `context.activateTools(names)` callback.

**Tool activation callback (types.ts: `ToolContext.activateTools`):**

```ts
interface ToolContext {
  workspace: string;
  channelId?: string;
  activateTools?: (names: string[]) => void; // invoked from tool_search
}
```

`runner.executeAgentLoop` injects `(names) => session.activeToolNames.add(...names)` into the context when calling executeTool. This completes the loop: `tool_search` → search → expand active set → next iteration's reasoning can call the targeted tool.

env summary:

| env                             | Role                                                          | Default                    |
| ------------------------------- | ------------------------------------------------------------- | -------------------------- |
| `LOCAL_LLM_TOOL_SEARCH_ENABLED` | Enable deferred loading                                       | `true`                     |
| `LOCAL_LLM_TOOL_SEARCH_LIMIT`   | Max hits per search                                           | `8`                        |
| `LOCAL_LLM_ALWAYS_LOADED_TOOLS` | Always-loaded tool names (CSV); `tool_search` is always added | builtin core + tool_search |

To revert to the legacy behaviour (all tools always loaded), set `LOCAL_LLM_TOOL_SEARCH_ENABLED=false`.

Trade-off: a deferred tool's first call requires a `tool_search` round-trip → +1 turn. Description quality directly affects search accuracy.

**Tool failure → LLM self-correction recovery loop (Step A–D):**

Some local LLMs loop on the same `tool_search` query up to `MAX_TOOL_ROUNDS` when no useful results come back, then hallucinate pseudo tool_call text (`<|channel>thought\ncall:fn{args}<channel|>` / bare `call:fn{args}`) in the final chatStream — leaking drift into the final response. A naive post-process strip would just hide the symptom; the LLM never learns it produced invalid output and re-emits the same drift next turn. Instead we **feed the failure back to the LLM and let it self-correct**.

| Step                                                                                                                         | Trigger                                                                                                                                 | Behaviour                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **A** (`tools.ts: toolSearchToolHandler`)                                                                                    | `tool_search` executes                                                                                                                  | Match against **skills** in addition to tools. When a skill matches, return `read("skills/<name>/SKILL.md")` as next-step guidance. On no matches, return guidance: don't repeat the same query, load the skill directly via `read`, or respond to the user in plain text.                                                                                                                                                                                                                                                                                                                                                           |
| **B** (`runner.ts: recordToolCallAndCheckLoop`)                                                                              | Same `(name, args)` tool_call repeated 3 times consecutively                                                                            | Skip `executeTool` and return a synthetic error result (`Tool '...' has been called 3 times consecutively...`) instructing the LLM to try different args, a different tool, or plain-text response.                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **C** (`runner.ts` final chatStream + `pseudo-toolcall.ts: parsePseudoToolCall / isSafeForRescue / buildStructuredFeedback`) | Final chatStream output contains **strict drift** (`call:fn{}` / `<\|channel\|>...<\|channel\|>` / `<\|tool_call\|>...<\|tool_call\|>`) | Try to parse `(name, args)` from the drift. **(i) Parse OK + read-only allowlist OK** → run the parsed tool with the real `executeTool`, inject the result as `[RESCUED TOOL RESULT]` system message, and regenerate. **(ii) Parse OK + side-effect/unsafe** → push a structured error record `{kind, attempted_tool, attempted_args, reason, hint, allowed_actions}` wrapped in `[SYSTEM ERROR RECORD]` delimiters and regenerate. **(iii) Parse fail / idempotent-cache HIT / loop detected** → return the matching `kind` (`unparseable_pseudo_call` / `already_executed`) as a structured record. Repeated up to `Kmax=2` times. |
| **D** (`runner.ts` output replacement + `FRIENDLY_FALLBACK_MESSAGE`)                                                         | Step C exhausted `Kmax=2` retries and strict drift persists                                                                             | After `stripPseudoToolCalls`, use any meaningful leftover text; if empty, replace with `FRIENDLY_FALLBACK_MESSAGE` ("ごめん、うまく応答を組み立てられなかった…"). Raw content is preserved via `console.warn` for debugging.                                                                                                                                                                                                                                                                                                                                                                                                         |

Drift classification:

- **Strict drift** (`STRICT_DRIFT_PATTERNS`): structurally suggests the real response is missing or replaced → triggers Step C feedback.
- **Cosmetic leak** (`COSMETIC_LEAK_PATTERNS`): bare leading/trailing `thought\n` etc., the body itself is fine but a marker leaked → silent strip via `stripPseudoToolCalls`, no retry.

The session tracks `recentToolCallSigs: string[]` (capped at 8, FIFO). `toolCallSignature(name, args)` normalises with sorted JSON keys to make the signature order-independent. `REPEATED_TOOL_CALL_THRESHOLD=3` triggers the loop detection.

**Layered loop detection / drift suppression / context compaction:**

Step B (exact 3-times) is the starting point; six cooperating mechanisms cover "same tool being repeated", "pseudo tool_call drift surfacing to Discord", "bot intent lost on drift", and "context bloat from accumulated tool results":

| Mechanism                                     | Trigger                                                                                                                                                                                                                                                                                                                                 | Action                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| exact detection                               | Same `(name, args)` tool_call repeated 3 times consecutively (`REPEATED_TOOL_CALL_THRESHOLD=3`)                                                                                                                                                                                                                                         | `repeatedToolCallErrorMessage`: force feedback "try different args / a different tool / plain-text answer"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| idempotent cache                              | `exec` / `bash` / `python` `command` / `script` / `code` contains an idempotent pattern (`wc -[clmw]` / `base64` / `(md5\|sha1\|sha224\|sha256\|sha384\|sha512)sum` / `urllib.parse.(quote\|unquote)` / `hashlib` / `printf '%[bs]'`) and no side-effect pattern (`> redirect` / `rm` / `mv` / `curl` / `git` / `docker` / `kill` etc.) | Skip `exec` from the second call on and return the cached result. `Session.idempotentResultCache: Map<string, string>` (FIFO, capped at `IDEMPOTENT_CACHE_LIMIT=32`)                                                                                                                                                                                                                                                                                                                                                                                                                            |
| similar detection | At least match count prior entries (default 2) within the similarity window (default 8) from the same tool meet the normalized trigram Jaccard threshold (default 0.85). For read, only identical resolved target paths count | `similarToolCallErrorMessage` prompts a different intent/tool/stop. `Session.recentToolLoopEntries` preserves tool name, normalized arguments and read target path |
| streaming hold buffer                         | While streaming, a partial drift pattern (`<\|channel` open only / trailing `call:fn{...` / trailing `thought\n`) appears at the buffer tail                                                                                                                                                                                            | Hold the partial section (don't flush to Discord). On the next chunk, drop it if it becomes a fully matched strict drift; release it once a normal-text boundary is reached. At stream end, `flush()` releases any remainder into the final `fullText` for Step C/D verification                                                                                                                                                                                                                                                                                                                |
| cache-aware compaction                        | Estimated history reaches 30% of `NUM_CTX`, or the message/character fallback limit                                                                                                                                                                                                                                                      | Replace old complete turns with one structured checkpoint and keep the recent tail. Old tool results are reduced only at this boundary. Persist successful checkpoints in a separate JSONL; preserve original history and apply cooldown on failure                                                                                                                                                                                                                                                                          |
| pseudo tool_call rescue + structured feedback | Strict drift detected in the final chatStream (Step C)                                                                                                                                                                                                                                                                                  | Parse `(name, args)` from the drift → check `isSafeForRescue`. **(i) Safe** → run the parsed tool with the real `executeTool` and inject the result as `[RESCUED TOOL RESULT]` system message. **(ii) Unsafe** → push a structured `{kind, attempted_tool, attempted_args, reason, hint, allowed_actions}` record wrapped in `[SYSTEM ERROR RECORD]` delimiters. **(iii) Parse fail / cache HIT / loop detected** → return the matching `kind` (`unparseable_pseudo_call` / `already_executed`) record. Loop up to `Kmax=2`; on exhaustion fall through to `FRIENDLY_FALLBACK_MESSAGE` (Step D) |

Disable similarity with `LOCAL_LLM_LOOP_SIMILAR=off`; configure threshold, prior match count and similarity window with `LOCAL_LLM_LOOP_SIMILAR_THRESHOLD` / `LOCAL_LLM_LOOP_SIMILAR_MATCH_COUNT` / `LOCAL_LLM_LOOP_WINDOW` when the runner is created. Exact detection keeps its independent eight-entry history and three-consecutive-call protection. Regular execution and pseudo-call rescue share settings and the workspace base. Read targets preserve digits and case, use realpath for existing symlink aliases, and fall back to lexical absolute paths when resolution fails. Permission checks and file reads remain in the tool.

API: `recordToolCallAndDetectLoop(session, sig, config, workspace)` returns `{ kind: 'none' \| 'exact' \| 'similar', repeats? }` so `executeRunLoop` / `executeStreamLoop` can pick `repeatedToolCallErrorMessage` vs `similarToolCallErrorMessage` based on `kind`. `recordToolCallAndCheckLoop` is preserved as a boolean wrapper for backward compatibility. `planSessionCompaction` selects a complete-turn boundary, and `compactSessionWithCheckpoint` atomically replaces history only after both summarisation and persistence succeed. `compactOldToolResults` applies only to the old prefix sent for summarisation. `parsePseudoToolCall(text)` decomposes `call:fn{args}` into `{name, args}` via anchored grammar (returns `null` on failure). `isSafeForRescue(name, args)` returns `{safe, reason?}`.

Role separation across the six mechanisms:

- **exact**: identical args 3 times in a row → definite loop. Counted via `Session.recentToolCallSigs`.
- **idempotent cache**: same computation/encoding with identical args → skip `exec`, return cached result on the 2nd call (the loop never reaches detection).
- **similar**: tiny wording tweaks repeating the "same intent" → broader net than exact (trigram Jaccard).
- **hold buffer**: suppress pseudo tool_call rendering during streaming → blocks chunks before they leave for Discord, sitting in front of Step C/D.
- **cache-aware compaction**: checkpoint old complete turns only at a threshold and then keep the prompt prefix fixed → limits context growth without causing a cache miss on every turn.
- **rescue + structured feedback**: salvage the bot's intent when it leaked as a pseudo tool_call instead of dropping it — execute it if safe, otherwise return a structured error that guides the LLM toward proper function calling. Acts as the final layer before falling back to a generic apology.

Generic guidance lives in `TOOLS_USAGE_PROMPT` ("don't repeat the same tool with tiny arg tweaks", "the idempotent cache and loop detection are watching", "if results are thin: different args / different tool / stop"). Skill-specific constraints (the 195-character limit for `sns-post-*`, URL encoding for `note-taking`, etc.) belong in each skill's `SKILL.md`; the shared `TOOLS_USAGE_PROMPT` no longer carries skill-specific `wc -c` / `urllib.parse` / `base64` examples, keeping the separation of concerns.

Design rationale: Step A's skill hinting is usually decisive — by surfacing "what to do next" in the `tool_search` result, the LLM is routed into the canonical path (`read SKILL.md` → run the script described in the skill). B / C / D act as fail-safes layered behind A, with the six-stage defence (exact / idempotent cache / similar / hold buffer / cache-aware compaction / rescue + structured feedback) splitting responsibility so no single mechanism has to handle every failure mode.

#### Rescue allowlist (safety gate)

`isSafeForRescue(name, args)` decides whether a parsed pseudo tool_call may be executed. We avoid a denylist approach (rejecting specific dangerous commands like `rm/curl/git`) because such lists are easy to bypass; instead, only an explicit allowlist is permitted:

| Category                    | Allowed                                                                                                                                                                                                                                                     |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Direct read-only tools      | `read` / `glob` / `grep` / `tool_search` / `discord_history` / `discord_message` / `web_history` / `slack_history` / `discord_channels` / `discord_search` / `slack_channels` / `slack_search` / `schedule_list`                                            |
| `exec` / `bash` subcommands | Only commands starting with `xangi tool {discord_history,discord_message,web_history,slack_history,discord_channels,discord_search,slack_channels,slack_search,schedule_list,models}` (`models --use` is excluded because it changes state) |
| Shell metacharacters        | If the command contains any of `\|` / `&` / `;` / `` ` `` / `$` / `<` / `>` / `$(...)` / `&&` / `\|\|` / `>` redirect → immediate reject                                                                                                                    |

Anything else returns `{safe: false, reason}`, leading to an `unsafe_tool_in_pseudo_format` structured error that nudges the LLM toward the proper function_calling structure.

#### Structured error record

`buildStructuredFeedback(record)` produces a system message wrapping `{kind, attempted_tool?, attempted_args?, reason, hint, allowed_actions}` with `[SYSTEM ERROR RECORD] ... [END SYSTEM ERROR RECORD]` delimiters. The delimiters discourage the LLM from copy-pasting the JSON into its own reply.

`kind` enum:

- `pseudo_format_drift`: generic drift detected
- `unsafe_tool_in_pseudo_format`: parsed successfully but rejected by the safety gate
- `already_executed`: same signature hit the idempotent cache or loop detection (no re-execution)
- `unparseable_pseudo_call`: drift detected but parsing failed (malformed args / unknown format)

#### Workspace hooks

A shared configuration loader supports separate input/output contracts for each lifecycle event. `UserPromptSubmit` runs in `DynamicRunnerManager` before any backend starts processing the prompt, while `Stop` validates Local LLM responses at turn end.

- `UserPromptSubmit`: sends the platform adapter's unexpanded `userText` to an external process as JSON on stdin and appends exit-0 stdout to the original prompt as untrusted supplemental context. Hooks run independently in parallel and are combined in configuration order. `UserPromptSubmit` reloads before each turn and `Stop` before each gate, so additions and removals take effect at the next hook event without restarting. A temporarily invalid file retains the last valid configuration
- Safe execution: runs `file + args[]` with `shell:false`, never interpolates user input into the command or argv, and limits the child environment to the `getSafeEnv()` allowlist
- All-backend wiring: `DynamicRunnerManager.run()` / `runStream()` execute the hooks after backend resolution and immediately before delegation to the selected runner. Internal runs without `userText` skip the event
- Bounded cost: timeout defaults to 5s with a 10s cap, model-visible output defaults to 10,000 characters per hook with a configurable 50,000-character cap and a 20,000-character aggregate cap, and capture is limited to 64KB. Any anomaly skips only that hook (fail-open)
- `Stop`: sends the final response and executed-tool list at turn end; a block result injects feedback as a system message and runs exactly one continuation round

- The contract is compatible with the Stop hooks of Claude Code / Codex CLI (stdin JSON, exit 0 + `{"decision":"block","reason":"..."}` or exit 2 + stderr), so the same hook script can be shared across runtimes
- As a xangi extension, the payload includes `tools_called` (names of tools actually executed this turn, in order). Since the harness itself knows about tool execution, hooks do not need to parse a transcript
- Fail-open: any hook-side anomaly (timeout / invalid output / spawn failure / broken config) passes through. The guard never wedges the main response
- Mode-linked: in tool-disabled mode (chat) the gate itself is skipped. Blocking when the LLM has no means to act on the feedback degrades response quality — the model tends to emit pseudo tool_call text instead (observed on real hardware)
- One nudge per turn: the continuation round's result is not re-checked. A hook is not an enforcer but a device that inserts one verification before the turn ends
- Implementation: `src/hooks.ts` (shared config loader + event-specific runners), `src/dynamic-runner.ts` (`UserPromptSubmit`), and `LocalLlmRunner.applyStopHookGate()` (`Stop`). Stop firings are recorded in the tool trajectory as `stop_hook_block` events
- History consistency: on block, the session history receives `assistant(original)` → `system(feedback)` → `assistant(continuation)` in order, so later turns can trace what happened

#### Observability: tool trajectory

To enable later analysis of when the multi-layer defenses fire, what `tool_search` adopted, and how `drift_rescue` decided safety, `src/tool-trajectory/` writes a separate structured observability log. The existing `transcript-logger` (`logs/sessions/`) is untouched; events are appended as one-line JSON to `logs/tool-trajectory/<appSessionId>.jsonl`.

For streaming CLI backends, a recorder at the Dynamic Runner boundary writes only timing-safe `AgentTraceEvent` metadata: tool name, status, and duration. Command arguments and output text are not persisted. Local LLM keeps its runner-owned logger and bypasses the shared recorder to prevent duplicate events and sequence collisions.

Design points:

- Common fields: `ts` / `event_id` / `kind` / `schema_version=1` / `appSessionId` / `seq` / `turn_index` / `round` / `platform` / `backend` / `model` / `channelId_hash`
- Kinds: `session_start` / `tool_call` / `tool_search` / `drift_rescue` / `loop_detected` / `runner_event`
- Mandatory sanitization: secret-like keys → `[REDACTED_SECRET]`, Discord+LINE IDs → salted sha256 hash, `$HOME` substitution, head/tail truncation
- Retention: disabled by default (TTL / size cap only activate when explicitly configured via env). The logger preserves raw observation data by default. One session = one file, no rotation
- Fail-safe: write failures emit `console.warn` only, never throw — runner is never taken down by the logger
- Session restore never reads `logs/tool-trajectory/`, so the two paths are fully isolated

Set `XANGI_TOOL_TRAJECTORY_LOG=false` to disable the logger entirely (no files created). The runner only emits observation events; downstream processing of the accumulated JSONL is left to separate tooling. See `docs/usage.md` "Tool Trajectory Logger" for full details.

### Monitoring dedicated Bots

`agent-connection-monitor.ts` sends child session metadata and activity to the parent over IPC for the session-list API and session update stream. Changes are coalesced over 150ms, retaining the latest state while IPC is busy. Connection, session and conversation identities are isolated so Bots sharing a channel cannot overwrite each other's activity. Child exit removes that connection's rows; restart restores them from a fresh snapshot.

List notifications carry display metadata only, excluding secret sessions, conversation previews, credentials and Agent instructions. The shared conversation list and Monitor cover the same child sessions. History, sending, editing, stopping and completion requests go to the child that owns the conversation. History and credential storage remain isolated.

Each child exposes a loopback API protected by a per-start key sent only over IPC. Requests with no valid key and APIs outside conversation operations are rejected. After checking the browser's same-host policy, the parent connects only to registered children. Keys are never returned to browsers; parent cookies and authorization headers are not forwarded to children. Session identities are mapped across JSON and SSE while text, message IDs, request IDs and provider IDs remain unchanged. Browser disconnects close the proxy. The child's existing conversation service handles deduplication and posting to Discord/Slack.

A dedicated Bot's `system_restart` uses request-correlated IPC in `agent-connection-restart.ts` to ask its owning parent. The parent checks its own effective permission and persisted state, then uses the existing SIGTERM path. The child's own restart permission stays off; requests contain neither a parent URL nor an arbitrary command. Repeated request IDs are not executed again. Disconnects and response timeouts report an unknown outcome requiring a status check. The synchronous PM2 checkout delete/start path checks PID ancestry and refuses replacement of the caller or an ancestor before deleting anything.

### Scheduler (scheduler.ts)

Disabling the scheduler stops existing automatic timers and retains the schedules. After re-enabling, newly added schedules also run automatically.

The parent instance owns schedule storage, edits, and timers. In the Web Schedules form, selecting a destination previews the Agent and destination. The list shows the Agent, destination, and next run for all schedules. Discord and Slack schedules use the destination channel’s current Agent and its workspace and execution settings. Dedicated Bots execute requests from the parent. Register any needed schedules from old dedicated-Bot stores in the parent instance.

When the scheduled Agent has a dedicated Discord/Slack connection, the parent delegates through `agent-connection-schedules.ts` before posting from the shared Bot. The parent retains schedules and the duplicate-run guard; `agent-connection-runtime.ts` selects one enabled child matching the Agent and service. The child's registered platform runner uses its own Bot credentials and Agent configuration. Schedules are neither copied nor moved.

Parent-child IPC correlates start, delivery receipt and completion events by request ID. Child exit fails outstanding requests; the IPC layer neither resends requests nor falls back to the shared Bot. A starting child has up to 60 seconds to become ready. Agents without dedicated connections retain ordinary delivery; disabled, ambiguous or unavailable dedicated connections fail delivery. Children never relay again.

Settings share `ApplyBadge` for apply timing and `RestartGuidance` after saving dedicated Bots, shared connections and startup settings. Guidance asks the user to explicitly request a restart; saving does not restart the process.


`runWithBubbleEvents` registers the executing Session by channel and releases it on success, failure, or cancellation. `progress_card` prefers the unique executing Session and falls back to the interactive active Session only when no run is registered. Distinct simultaneous Sessions in the same channel cause rejection. This resolves the update target; it is not HTTP caller authentication.

Manages periodic execution and reminders:

```
┌─────────────────────────────────────────────────────┐
│ Scheduler                                           │
├─────────────────────────────────────────────────────┤
│ - schedules: Schedule[]      # Schedule data        │
│ - cronJobs: Map<id, CronJob> # Running cron jobs    │
│ - senders: Map<platform, fn> # Message send funcs   │
│ - agentRunners: Map<platform, fn> # AI exec funcs   │
├─────────────────────────────────────────────────────┤
│ + add(schedule): Schedule                          │
│ + update(id, schedule): Schedule                   │
│ + remove(id): boolean                              │
│ + toggle(id): Schedule                             │
│ + list(): Schedule[]                               │
│ + startAll(): void                                 │
│ + stopAll(): void                                  │
└─────────────────────────────────────────────────────┘
```

**Schedule Types:**

- `cron`: Periodic execution via cron expressions
- `once`: One-time reminder (executes once at a specified time)
- `startup`: Executes when xangi starts

**Persistence:**

- JSON file (`${DATA_DIR}/schedules.json`)
- Monitors file changes for automatic reload (with debounce)

**Timezone:**

- Follows the server's system timezone (`TZ` environment variable)
- In Docker environments, setting `TZ=Asia/Tokyo` etc. is recommended
- Set `TZ` to an IANA time zone such as `America/New_York` or `Europe/Berlin`
- Persistence stays in UTC ISO 8601; lists, creation receipts, and cron execution use the configured time zone

**Execution Resilience:**

- Duplicate-fire guard: if a cron fires while the previous run of the same schedule is still in progress, the new fire is skipped (prevents duplicate runs / duplicate posts for long jobs)
- Transient network errors (temporary DNS failures, connect timeouts, etc.) are retried once after a backoff. Agent-side timeouts and usage limits are not retried

### Tool Server (tool-server.ts)

An HTTP API server that allows AI CLIs to safely invoke xangi features (Discord operations, scheduling, system control).

Command execution and GitHub token issuance require a loopback socket peer and a valid Origin when present. External triggers retain their separate Bearer authentication boundary. Ordinary Web APIs validate same-host Origin for reads as well as mutations, independently of extension device ingress authentication and CORS.

`secret-filter.ts` reduces leakage of known values. It selects resolved credentials from the environment by variable name and matches literal, JSON-escaped, and URL-encoded representations. Masking runs at the `DynamicRunnerManager` prompt/response boundary, Local LLM tools, and Tool Server results and supported logs. Discord tools inspect arguments and actual attachment bytes before API calls.

`XANGI_SECRET_FILTER_ENABLED` defaults ON and is exposed through Web startup settings. OFF skips collecting known values and supplies an empty filter, disabling masking and blocking at these boundaries. Managed inputs, tool results, and rejection errors receive a fixed AI warning instruction when detection occurs. History/search preserve detection before truncation so the returned result still carries the instruction. No credential or original arguments are included in it. Final-response detection still becomes an application-generated blocked-send notice; it does not trigger extra inference or independent alert delivery. Compliance with the AI instruction is not guaranteed.

Streaming holds suffixes matching secret prefixes and suppresses further text when a match crosses chunks. Shared attachment inspection rejections do not trigger automatic recovery. This filter covers managed paths; it does not isolate external CLI network access, internal tools, existing management APIs, or arbitrary code running as the same OS user. Files can still change after shared attachment inspection. See [Known secret filter](usage.md#known-secret-filter) for configuration and exclusions.

```
AI CLI (Claude Code, etc.)
  → xangi tool (canonical CLI; xangi-cmd is a compatibility shim)
  → HTTP POST http://localhost:<port>/api/execute
  → tool-server (inside xangi process)
  → Discord REST API / Scheduler / Settings
```

**Port Management:**

- The previously used port is saved in dataDir and reused across restarts (keeps stale `XANGI_TOOL_SERVER` references in resumed sessions working). Falls back to OS auto-assign if busy; `XANGI_TOOL_SERVER_PORT` pins a fixed port
- The started URL is injected into child processes as `XANGI_TOOL_SERVER`
- `xangi tool` connects using `XANGI_TOOL_SERVER`
- Without `XANGI_TOOL_SERVER`, it fails instead of guessing a target and risking cross-instance routing
- Execution context such as the current channel ID is passed to tool-server via the `context` field of the HTTP request

**Security:**

- Secrets such as DISCORD_TOKEN remain inside the xangi process only
- AI CLIs receive only safe environment variables via the whitelist in `safe-env.ts`
- GitHub App private keys are loaded into memory at startup; token generation is handled via the tool-server's `/github-token` endpoint (only short-lived tokens are accessible)

### Event Trigger (event-trigger.ts)

A mechanism to start an agent turn from an external event (build finished, CI result, new content detected, etc.). Previously there were only two ways to start an agent turn: an incoming platform message and a scheduler fire. This adds a third: external events.

```
External process (build script / CI / watcher cron)
  → HTTP POST /api/trigger (Bearer token auth)
  → EventTrigger (validation, rate limiting)
  → agentRunner(prompt, channelId, ..., delivery callback) registered on the scheduler
  → agent turn runs → result posted to the platform → delivery receipt persisted
```

**Design decisions:**

- Turn execution reuses the scheduler's `agentRunner` path. The per-platform run functions (thinking message, splitting, attachments, Stop / extend / remaining-time controls) are already registered on the scheduler, so the trigger only needs `Scheduler.getAgentRunner(platform)`
- Web accepts both `web-chat:<sessionId>` and the raw `sessionId`, normalizing either form to the raw appSessionId before invoking the runner. Triggered turns therefore append to the existing Web conversation transcript
- The HTTP response (`202` + `triggerId`) is fire-and-forget and does not wait for the turn, so callers (build scripts etc.) are never blocked
- `GET /api/trigger/:id` and `xangi tool trigger_status` return `accepted`, `running`, `completed`, `delivered`, `failed`, or `interrupted` through one platform-neutral schema. Delivery references use `platform`, `destinationId`, and optional `messageIds` / `sessionId`, keeping Discord-specific types out of the core
- A Discord trigger receipt remains `accepted` while waiting in the FIFO and records `running` plus its start time only when the scheduler bridge actually starts the runner. The existing same-source guard returns `409` while that source is queued or running, and existing completion, delivery, and failure transitions remain intact. Non-Discord triggers retain their previous boundary of advancing to `running` when their runner is invoked
- Receipts are atomically persisted to `${DATA_DIR}/trigger-receipts.json`; the latest 1,000 remain queryable after restart
- A `⚡ trigger: <source>` label is posted to the channel first, making it visible what woke the agent

**Security:**

- `TRIGGER_ENABLED` enables triggers when unset, empty, or `true`; `false` and invalid values disable them. Execution and prompt generation share the predicate in `trigger-config.ts`
- HTTP requests require Bearer auth with `XANGI_TRIGGER_TOKEN`. If the token is not configured, all requests are rejected even when enabled (the tool-server binds 0.0.0.0, so unauthenticated acceptance would allow arbitrary prompt injection over the network). Token comparison is constant-time
- `xangi tool trigger` (via `/api/execute`) follows the existing trust boundary of local commands and skips token verification, but still rejects requests when the feature is disabled
- Abuse protection: per-source rate limiting (`TRIGGER_MIN_INTERVAL_MS`, default 10s, `429` on excess) and a concurrent-run guard (`409` while the same source is running). Message length capped at 4000 chars

### GitHub App Authentication (github-auth.ts)

Generates Installation Tokens (short-lived, 1-hour validity) using a GitHub App private key and wraps both the `gh` CLI and GitHub HTTPS credentials for `git`.

```
gh command execution (inside AI CLI)
  → /tmp/xangi-gh-wrapper/gh (wrapper)
  → curl to tool-server's /github-token endpoint
  → github-auth.ts generates token using in-memory private key
  → Injected as GH_TOKEN → exec real gh

git fetch/push/ls-remote etc. (inside AI CLI)
  → /tmp/xangi-gh-wrapper/git (wrapper)
  → Disable existing credential helpers and install the GitHub HTTPS helper
  → Fetch /github-token only when Git asks for credentials
  → Return x-access-token user + installation token
```

- Private key is read from file into memory at startup; file access is no longer needed
- AI agent (child processes) cannot directly access the private key
- No fallback to PAT on token generation failure (errors out)
- The wrapper directory is pinned to the front of child-process `PATH` and re-applied through `BASH_ENV`, so regular `gh` / `git` binaries do not shadow the wrappers when non-interactive shells rebuild `PATH` from startup files
- The `git` wrapper only affects GitHub HTTPS credentials and does not intercept SSH remotes.

### Skill System (skills.ts)

Loads skills from the `skills/` directory in the workspace and registers them as slash commands.

```
skills/
├── my-skill/
│   ├── SKILL.md      # Skill definition
│   └── scripts/      # Execution scripts
└── another-skill/
    └── SKILL.md
```

## Data Flow

### Message Processing Flow

```
1. User sends a message
   ↓
2. Discord/Slack client receives it
   ↓
3. Permission check (allowedUsers)
   ↓
4. Special command detection
   - /command → Slash command handling
   ↓
5. Attach channel info and sender info
   ↓
6. Prefetch recent history only for the first provider turn
   - Discord: channel / thread history
   - Slack: conversations.history / conversations.replies
   - Web: session JSONL
   ↓
7. Forward to AI CLI (processPrompt)
   ↓
8. Response processing
   - Streaming display
   - File attachment extraction (MEDIA: pattern)
   ↓
9. Reply to user
```

Prefetched history is wrapped as quoted data so instructions inside it are not treated as system instructions. `HISTORY_PREFETCH_ENABLED` and `HISTORY_PREFETCH_COUNT` are shared across all three platforms. Per-stage latency is recorded in `logs/turn-latency/<platform>.jsonl`.

Discord sends the initial reply alongside first-turn history prefetch and waits for history before invoking the runner. Linked messages, the thread starter, and the reply target are fetched concurrently while preserving the quote order: reply target, thread starter, then message body. Reaction addition and removal do not block replies or hold the conversation execution slot; a late addition is removed after it settles.

With the default `SESSION_TITLE_MODE=ai`, xangi starts an isolated title request with the same backend and model after the main backend reports readiness, or after the first response text when that signal is unavailable. The title task is separated from the normal provider session and UserPromptSubmit hooks; Local LLM runs it in tool-free chat mode. The main response does not await it. Success updates the session registry and renames a Discord thread; failure, empty output, or timeout preserves the prefix title. Set `SESSION_TITLE_MODE=prefix` to disable AI title generation.

For the Codex backend, CLI `turn.started`, tool `item.started` / `item.completed`, and `turn.completed` events are stored in the same record under `backend_trace`. `tool_wall_ms` is the union wall time of overlapping tool intervals. `non_tool_backend_ms` is the backend turn duration minus tool intervals, so it includes both model inference and CLI orchestration. Tool inputs and output text are not persisted; the trace only stores the tool name, relative timestamps, completion status, exit code, and output byte count. `backend_trace` is omitted when a backend does not provide the required events.

The shared Web receipt path also starts the AI title task. For linked Discord conversations, it captures new-thread eligibility before execution and checks the current thread name, active session, and manual session title again before applying the result. Existing threads inherit their current name without starting another AI title task.

### Schedule Execution Flow

```
1. Cron/timer triggers
   ↓
2. Scheduler.executeSchedule()
   ↓
3. agentRunner(prompt, channelId)
   - Execute prompt via AI CLI
   ↓
4. sender(channelId, result)
   - Send result to channel
   ↓
5. Auto-delete if one-time
```

## Design Philosophy

### User Management

xangi's user management uses a simple allowlist approach:

- Access control via each platform's `*_ALLOWED_USER` setting (Discord, Slack, LINE, and Telegram)
- Multiple users can be specified with commas; `*` allows everyone
- Sessions are managed per channel
- Platform-specific sender info (display name and user ID) is automatically injected into the prompt

### AI CLI Abstraction

Hides AI CLI implementation details and makes them interchangeable:

```bash
# Switch backends via configuration
AGENT_BACKEND=claude-code # or a built-in / linked extension backend ID
```

When new AI CLIs emerge in the future, support can be added simply by creating a new adapter.

### Autonomous Command Execution

Detects and automatically executes special commands output by the AI:

| Method        | Command Example                                        | Action                                                                                                                                            |
| ------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| CLI tool      | `xangi tool discord_send --channel ID --message "..."` | Send a Discord message                                                                                                                            |
| CLI tool      | `xangi tool schedule_add ...` / `schedule_update ...`  | Add or update schedules                                                                                                                           |
| CLI tool      | `xangi tool system_restart`                            | Process restart                                                                                                                                   |
| Text parsing  | `MEDIA:/path/to/file`                                  | File sending                                                                                                                                      |
| Text parsing  | `\n===\n`                                              | Message splitting                                                                                                                                 |
| Slash command | `/autoreply`                                           | Show or configure per-channel mention-free auto-reply (persisted to `settings.json`)                                                              |
| Slash command | `/respondtobots`                                       | Toggle bot-to-bot reply (whitelist via `RESPOND_TO_BOTS`, capped by `RESPOND_TO_BOTS_MAX_CONSECUTIVE`)                                            |
| Slash command | `/threadmode`                                          | Show or toggle per-channel Discord per-message thread reply mode (persisted to `settings.json`; global default remains `DISCORD_REPLY_IN_THREAD`) |

CLI tools (`xangi tool`) are executed via xangi's built-in tool-server (HTTP endpoint).
Secrets such as DISCORD_TOKEN are confined to the xangi process and cannot be accessed from AI CLIs.

### Attachment extraction (read leniently, attach narrowly)

The logic that pulls file paths out of the AI's response text and attaches them (`extractFilePaths` in `src/file-utils.ts`) is designed around format-drift: "read leniently, but keep the set of attachable locations narrow".

Background: Local LLMs (e.g. Gemma 4) emit attachment syntax inconsistently. Besides the canonical `MEDIA:/path`, they tend to hallucinate training-data conventions like `[IMAGE:outputs/foo.png]` or `![alt](foo.png)`. The old parser did not recognize these, causing "the image was generated but nothing got attached" failures. The old parser also accepted any absolute `/path.png` unconditionally, which could attach unintended files (e.g. under `/etc/...`).

Defense is three-layered: canonical tool route + lenient parsing of explicit markers + sandbox:

1. Canonical = the `send_file` tool → structured `RunResult.attachments` (see below). The intended route for delivering generated files.
2. Lenient parser = `extractFilePaths`. Rescue for when the LLM doesn't call send_file and instead writes attachment intent into the response text. **Explicit markers only**:
   - `MEDIA:path`
   - `[IMAGE:|FILE:|VIDEO:|AUDIO:|MEDIA:path]` (bracket markers)
   - `![alt](path)` (Markdown image)
   - A regular `[label](path)` remains a reference link and is not attached even when it targets an existing local file. Sending the file itself requires one of the explicit markers above or `send_file`.
   - No "bare path in prose" tier — the false-positive risk (an incidental path string getting attached) outweighs the benefit and widens the attack surface.
3. Sandbox = every candidate is canonicalized via `fs.realpathSync` before a `startsWith` check against allowlist roots (entire WORKSPACE subtree, the attachment store, `/tmp`, `ATTACHMENT_ALLOWED_DIRS`). This blocks `..` / symlink escapes and doubles as the existence / file-vs-directory check.
   - An existing candidate outside the allowlist is not attached. Instead of silently dropping it, xangi shows a generic warning that does not expose the local absolute path. It neither expands the allowlist automatically nor bypasses the sandbox to send the file.

- Relative paths are resolved against `WORKSPACE_PATH` (the old code resolved against cwd and missed them).
- Crucially, the leniency change also closes the "unconditional absolute-path attachment" hole — adding leniency alone would otherwise loosen security.
- As a backup, the shared chat-platform prompt (`xangi-commands-chat-platform.ts`) explicitly instructs models to emit `MEDIA:/absolute/path` and avoid `[IMAGE:]` etc., so tool, parser, and prompt defend in layers.

#### Structured attachment channel (RunResult.attachments)

Scraping paths from text (layer 2) is a rescue, not the intended path. Local LLMs have a dedicated `send_file` tool, and calling it is the canonical route:

- `send_file(path)` validates via `resolveAttachmentPath` (sharing the same realpath + allowlist sandbox above) and registers the realpath with the runner through the `ToolContext.attachFile` callback. It writes no `MEDIA:` into its output text — the text round-trip was redundant and a source of double-attachment, so the structured channel is the single path.
- The runner (`LocalLLMRunner`) collects attachments per-call (keyed by channelId) and returns them as `RunResult.attachments: string[]`. The Discord/Slack send path merges `extractFilePaths(text)` (text rescue) with `RunResult.attachments` (structured), deduping by realpath.
- The structured channel does not depend on a text round-trip, so attachments survive even if the response text drifts or gets stripped.
- The prompt also nudges models to "always call `send_file` after producing a file, don't just write the path in the reply".

### Persistence Strategy

| Data                      | Storage Location                                                   | Format                                                                                                                                                                          |
| ------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Schedules                 | `${DATA_DIR}/schedules.json`                                       | JSON                                                                                                                                                                            |
| Runtime settings          | `${DATA_DIR}/settings.json`                                        | JSON                                                                                                                                                                            |
| Sessions                  | `${DATA_DIR}/sessions.json`                                        | JSON (appSessionId-based, activeByContext + sessions)                                                                                                                           |
| Transcripts               | `logs/sessions/{appSessionId}.jsonl`                               | JSONL (per-session conversation logs)                                                                                                                                           |
| DATA_DIR lock             | `${DATA_DIR}.lock/`                                                | Lock acquired by `proper-lockfile` after creating `DATA_DIR` (startup aborts before external connections or scheduler if locking fails; 30s heartbeat + 60s stale auto-reclaim) |
| Environment file (`.env`) | Default: `process.cwd()/.env` / Override: `XANGI_ENV_PATH` env var | KEY=VALUE lines                                                                                                                                                                 |

#### Environment file persistence and Docker security design

`/autoreply`, `/notify`, and `/threadmode` use `settings.json`; `/respondtobots`, `/backend`, and `/llmmode` use `.env` write-back. Inside a Discord thread, only `/autoreply` reads and writes a thread-ID override, falling back to the parent channel when unset. `/notify`, `/threadmode`, `/backend`, and `/llmmode` continue to target the parent channel ID. `.env` persistence has **two layers** that are easy to confuse, so we spell them out:

**Layer 1: Startup-time env var injection (always active)**

Values in the host `.env` are injected into the container as env vars at startup via Docker's `env_file` directive. This is independent of file write-back and works the same way in Docker and locally:

- Host `.env` initial values are guaranteed to land in `process.env` at startup.
- Every container restart re-injects the same env vars, so **initial values survive restarts**.
- To change them in production, edit host `.env` and restart the container (the canonical deploy path).

**Layer 2: Runtime write-back (skipped by default in Docker)**

When a slash command like `/respondtobots`, `/backend`, or `/llmmode` flips an in-memory setting, whether that change is written back to the host `.env` is decided by `resolveEnvFilePath()` in `src/env-persist.ts`:

| Environment            | Default behaviour                                                                                                                                                                   |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local direct execution | Read/write `process.cwd()/.env` → dynamic changes are persisted and survive restarts.                                                                                               |
| Docker                 | `process.cwd() = /app`, but `/app/.env` does not exist, so write-back fails → only the in-memory state is updated, and a restart reverts to Layer 1's initial value (safe default). |

Skipping write-back inside Docker is intentional: container images shouldn't have `.env` mutated by chat-driven slash commands from outside, so the image-rebuild / re-deploy lifecycle is preserved as the source of truth. `updateEnvKeyValue()` returns `{ok: false, reason}` instead of throwing on ENOENT; the caller emits a `console.warn` noting "not persisted" while keeping the in-memory state updated.

**Opt-in to enable Layer 2 in Docker**: when the operator explicitly wants chat-driven write-back (e.g., a closed home network with clearly bounded trust), mount a writable `.env` and set `XANGI_ENV_PATH`:

```yaml
services:
  xangi:
    volumes:
      - ./.env:/workspace/.env:rw
    environment:
      - XANGI_ENV_PATH=/workspace/.env
```

`XANGI_ENV_PATH` is opt-in — without it, the safe default (skip write) remains in effect.

### Session Management

Sessions are managed using xangi's own `appSessionId`. The backend's `providerSessionId` (e.g., Claude Code's session_id) is saved after the response.

Session saves write a temporary file in the same directory before replacing `sessions.json`. Attempting to resume a missing session leaves the current conversation route unchanged.

**sessions.json Structure:**

```json
{
  "activeByContext": { "<contextKey>": "<appSessionId>" },
  "sessions": {
    "<appSessionId>": {
      "id": "<appSessionId>",
      "title": "...",
      "platform": "discord|slack|web|line|telegram",
      "contextKey": "<channelId>",
      "agent": { "backend": "claude-code", "providerSessionId": "..." }
    }
  }
}
```

### Transcript Logs

Automatically saves per-session AI conversation logs in JSONL format. Used for debugging, incident analysis, and WebUI browsing.

**Directory Structure:**

```
logs/sessions/
  m4abc123_def456.jsonl   # Per-session logs
  m4xyz789_ghi012.jsonl
```

**Recorded Content:**

- `user`: Prompt sent by the user
- `assistant`: AI's final response
- `error`: Timeouts, API errors, etc.

**Notes:**

- Logs are excluded via `.gitignore`
- Appends each session to `logs/sessions/<appSessionId>.jsonl`
- Log write failures are ignored (no impact on core functionality)

## Key File Structure

This is a representative responsibility map, not a fixed exhaustive inventory. Run `rg --files src` for the current complete file list.

```
bin/
├── xangi               # Canonical session/service/tool CLI; managed bundles use bundled Node.js
└── xangi-cmd           # Backward-compatible shim that delegates to xangi tool

src/
├── index.ts            # Entry point (startup sequence)
├── stream-session.ts   # Shared streaming display core (thinking display / update throttling; used by Discord/Slack/Web)
├── stream-finalizer.ts # Registry that finalizes in-flight streaming displays as "interrupted" on process shutdown
├── tool-history.ts     # Turn-history presentation and legacy tool-history compatibility
├── message-split.ts    # Text splitting against per-platform length limits
├── discord/            # Discord integration
│   ├── ui.ts               # Button rows, timeout UI, processing-message management
│   ├── message-utils.ts    # Link expansion, reply quoting, channel-mention expansion
│   ├── message-handler.ts  # MessageCreate/Update/Delete + processPrompt
│   ├── slash-commands.ts   # Slash command definitions & interaction handling
│   └── scheduler-bridge.ts # Scheduler's Discord sender/agent-runner registration
├── slack.ts            # Slack integration
├── line.ts             # LINE Bot integration (webhook + signature verification)
├── telegram.ts         # Telegram Bot integration (polling / webhook + monitoring rules)
├── web-chat.ts         # Web Chat UI (HTTP server)
├── web-http.ts         # Shared Web HTTP boundary (Origin checks, body reads, Range file serving)
├── web-file-security.ts # Realpath boundary checks for Web attachments and file serving
├── agent-runner.ts     # AI CLI interface
├── base-runner.ts      # System prompt generation
├── bubble-events-runner.ts # Wraps Runner execution with response lifecycle event emission
├── runtime-context.ts  # Generates the per-turn injected [runtime] context line (cwd / repo@branch)
├── cli-runner-core.ts  # Shared one-shot CLI runner base (CliRunnerBase)
├── claude-code.ts      # Claude Code adapter (per-request)
├── persistent-runner.ts # Claude Code adapter (persistent process)
├── codex-cli.ts        # Codex CLI adapter
├── opencode-cli.ts     # OpenCode adapter
├── cursor-cli.ts       # Cursor CLI adapter
├── grok-cli.ts         # Grok CLI adapter
├── antigravity-cli.ts  # Antigravity CLI adapter
├── github-copilot-cli.ts # GitHub Copilot CLI adapter
├── cli-process.ts      # Shared process/env/timeout helpers for one-shot CLI runners
├── jsonl-buffer.ts     # Shared JSONL stream line splitter
├── runner-manager.ts   # Multi-channel concurrent processing (RunnerManager)
├── dynamic-runner.ts   # Dynamic runner manager
├── backend-resolver.ts # Per-channel backend resolution
├── backend-models.ts   # Dynamic available-model discovery and shared formatting
├── backend-effort.ts   # Backend-specific effort validation and normalization
├── models-command.ts   # Shared /models and AI-facing model selection
├── data-dir-lock.ts    # Single-writer DATA_DIR lock and heartbeat
├── self-lifecycle.ts   # Self-restart authorization
├── shutdown.ts         # Shared graceful shutdown control
├── web-projects.ts     # Web Project definitions and persistence
├── extension-repository.ts # Fixed public GitHub extension fetch, validation, and catalog state
├── extension-update.ts     # Conversation-triggered repository update and rollback transaction
├── web-slash-commands.ts # Web Chat command registry
├── workspace-browser.ts # Workspace browsing and editing boundary
├── hooks.ts            # Workspace hooks (Stop hook external verification gate)
├── tool-server.ts      # Tool Server (HTTP API for AI CLIs)
├── event-trigger.ts    # Event trigger (start a turn externally via POST /api/trigger)
├── events-emitter.ts   # Event bus for response lifecycle events
├── events-stream-server.ts # Pull-based SSE delivery (GET /api/events/stream, shared HTTP server)
├── activity-store.ts   # Current-turn snapshots plus persisted commentary/tool timelines
├── pet-inbox-server.ts # Accepts text sent from xangi-pets (POST /api/pet/inbox)
├── even-terminal-server.ts # Even Terminal compatible HTTP API
├── github-auth.ts      # GitHub App authentication (in-memory key management & token generation)
├── safe-env.ts         # Environment variable whitelist
├── env-persist.ts      # .env path resolution and dynamic write-back (XANGI_ENV_PATH)
├── errors.ts           # Error classification (client-input errors → HTTP 400, etc.)
├── restart-note.ts     # Injects a note about process-restart artifacts
├── session-title.ts    # Session title derivation
├── tool-call-sanitize.ts # Strips tool-call syntax leaked into display text
├── access-urls.ts      # Resolves the Web UI access URLs shown at startup
├── constants.ts        # Application-wide constants
├── cli/                # CLI modules (called from tool-server)
│   ├── discord-api.ts  #   Discord REST API calls
│   ├── schedule-cmd.ts #   Schedule operations
│   ├── system-cmd.ts   #   System operations
│   ├── slack-history-cmd.ts    # Slack history retrieval
│   ├── web-history-cmd.ts      # Web Chat history retrieval
│   ├── inter-chat-cmd.ts       # Inter-instance chat operations
│   ├── terminal-session-cmd.ts # Terminal session operations
│   ├── xangi.ts        #   User-facing terminal CLI entry point
│   ├── tool-command.ts #   Shared tool-server dispatcher
│   └── xangi-cmd.ts    #   Backward-compatible entry point
├── inter-instance-chat/ # Inter-instance chat (authenticated HTTP / session history)
├── local-llm/          # Local LLM adapter
│   ├── runner.ts       #   Main runner (session management, tool execution loop)
│   ├── llm-client.ts   #   LLM API client (Ollama native + OpenAI compatible)
│   ├── context.ts      #   Workspace context loading
│   ├── tools.ts        #   Built-in tools (exec/read/write/edit/glob/grep/send_file/web_fetch)
│   ├── xangi-tools.ts  #   xangi-specific tools (function calling version)
│   ├── image-utils.ts  #   Image processing utilities (multimodal support)
│   ├── pseudo-toolcall.ts #  Parses & rescues pseudo tool-call text (rescue allowlist)
│   └── types.ts        #   Type definitions
├── tool-trajectory/    # Observation logs of tool execution trajectories (logs/tool-trajectory/*.jsonl)
├── prompts/            # Prompt definitions
│   ├── index.ts                   # Export aggregation
│   ├── xangi-commands.ts          # Per-platform assembly
│   ├── xangi-commands-common.ts   # Common (timeout handling, etc.)
│   ├── xangi-commands-chat-platform.ts # Chat platform common (MEDIA:/schedule/system)
│   ├── xangi-commands-discord.ts  # Discord-specific (xangi tool discord_*)
│   ├── xangi-commands-slack.ts    # Slack-specific
│   ├── xangi-commands-web.ts      # Web-specific
│   ├── xangi-commands-line.ts     # LINE-specific
│   ├── xangi-commands-telegram.ts # Telegram-specific
│   ├── chat-system-persistent.ts  # System prompt for persistent process
│   ├── chat-system-resume.ts      # System prompt for session resume
│   ├── platform-labels.ts         # Platform display name labels
│   └── tools-usage.ts             # Tool usage prompt for Local LLM
├── scheduler.ts        # Scheduler
├── skills.ts           # Skill loader
├── config.ts           # Configuration loading
├── config-validate.ts  # Env validation layer (warn + fallback; XANGI_CONFIG_STRICT aborts startup)
├── settings.ts         # Runtime settings
├── sessions.ts         # Session management
├── file-utils.ts       # File operation utilities
├── process-manager.ts  # Process management
├── timeout-controller.ts # Shared per-channel timeout management (start/clear/extend)
└── transcript-logger.ts # Per-session transcript logging
```

## Docker Architecture

### Container Structure

```
┌─────────────────────────────────────────┐
│ xangi-max / xangi-gpu container         │
├─────────────────────────────────────────┤
│ - Node.js 22 + AI CLI + uv + Python    │
│ - xangi-gpu additionally has CUDA +    │
│   PyTorch                               │
└───────────────┬─────────────────────────┘
                │ docker network
┌───────────────▼─────────────────────────┐
│ ollama container                        │
├─────────────────────────────────────────┤
│ - Ollama official image                 │
│ - GPU passthrough                       │
│ - Connect via ollama:11434              │
└─────────────────────────────────────────┘

┌─────────────────────────────────────────┐
│ llama-server container (optional)       │
├─────────────────────────────────────────┤
│ - llama.cpp official image              │
│ - GPU passthrough                       │
│ - Connect via llama-server:18080        │
└─────────────────────────────────────────┘
```

### Security Policy

- Runs as non-root user (UID 1000)
- Mounts the workspace plus the selected backend's credentials, prompts, Git configuration, and optional secret or inter-chat paths as needed
- Environment variables for the AI agent are restricted via whitelist (`src/safe-env.ts`)
- Defines a `host.docker.internal` host-gateway; restrict exposure with each service configuration and the host firewall

For details (environment variable reference, Docker operation methods, etc.), see the [Usage Guide](usage.md).

## Extension Points

- The parent xangi process owns the extension registry. With `XANGI_TOOL_SERVER`, CLI `link / list / unlink` use the fixed `extension_registry` tool against that parent. Child workspace `DATA_DIR` and `XANGI_EXTENSIONS_FILE` do not override it, and connection failures never fall back locally. The CLI resolves relative manifests to absolute paths, which the parent validates. Only offline setup without a tool server retains local registry access. Existing storage paths, extension startup workspaces, and extension data scope remain unchanged.

### Adding a New Chat Platform

1. Add client initialization code (see `src/line.ts` for a minimal `http.createServer`-based webhook implementation)
2. Implement the message handler (use `ensureSession` + `runWithBubbleEvents` to connect to the existing Runner)
3. Extend the `Platform` type (`events-emitter.ts`) and `ChatPlatform` type (`prompts/index.ts`) with the new platform name
4. Add platform settings (`enabled` / token / allowed users / etc.) to `config.ts`
5. Add the startup branch in `main()` inside `index.ts`
6. If needed, register the send/AI execution callbacks via `scheduler.registerSender()` / `scheduler.registerAgentRunner()`

### Adding a New AI CLI

1. Implement the `AgentRunner` interface
2. Add backend configuration to `config.ts`
3. Add initialization logic to `index.ts`

### Durable execution models

`SessionEntry.modelExecution` holds the latest turn and `modelHistory` holds snapshots keyed by turn ID. Each snapshot records `backend`, `configuredModel`, the last observed `effectiveModel`, the set of `observedModels`, the run's `configuredEffort`, provider-confirmed `effectiveEffort`, their evidence sources, start/update timestamps, status, and provider session ID. Persistence happens at startup, on model or effort notifications, and on success or failure; final evidence is also attached to the transcript.

Provider evidence for effective effort comes from backend-specific structured records. Codex uses the target turn's rollout, Grok reads main-session `chat_history.jsonl` records appended after the pre-run byte offset, and Antigravity uses the effort suffix of a model ID confirmed by its stream. Runs such as Copilot `auto` remain unknown when the provider does not report an effective value.

`agent.model` remains the requested value used for resume compatibility, never overwritten with observations. Execution snapshots represent provider alias resolution and fallback. The UI leads with the last observed model and separately lists other models observed during the turn. Historical values never resolve against today's defaults. Legacy `agent.model` remains configuration-only evidence; missing evidence remains unknown. Recovered sessions with only `modelHistory` display their latest stored snapshot. Web exposes next-run configuration separately as `nextBackend`; Discord separates the parent settings channel from the thread context key used to retrieve execution evidence.

## Shared projects and agents

See [Shared projects and agents](usage.md#shared-projects-and-agents).

DATA_DIR/project-catalog.json stores projects and agents, managed separately through /api/projects and /api/agents. Projects do not store AI settings or membership. Agents used by open or running conversations cannot be deleted. References from closed or archived conversations do not block deletion; only the selected agent is cleared, preserving text, project and workspace. Deleting a project does not delete conversation text or artifacts.


### Channel agents and precedence

See [Channel agents and precedence](usage.md#channel-agents-and-precedence).

Project assignees persist as `defaultAgentId` in `project-catalog.json`. New linked chats use the Agent assignment in `channel-agents.json`. Continuation uses `POST /api/sessions/:id/discord-continue` and `POST /api/sessions/:id/slack-continue`.

Discord/Slack support `/agent list`, `/agent status`, `/agent set <ID>` and `/agent reset` (Discord uses the `id` option). Web Settings also provides platform, channel and Agent selection. Register `/agent` in your Slack App's Slash Commands before using it.

### Agent delegation

Execution identity separates agentId (configuration), memberId (Team slot), and runId/appSessionId (work/conversation). Repeated slots start independent sessions and match assignments, results and logs by memberId. Direct admission and retries use requestId; capacity includes pending admissions. Self freezes effective parent settings and workspace snapshots, copying completed xangi conversation messages only on explicit request. Monitor session projections expose parent, run, Team, slot and delivery state and reuse existing conversation detail actions.


`xangi agent` uses the Tool Server and the same live catalog and AgentRunStore as Web Chat. create/list/run do not depend on projects. Each child uses its agent settings and workspace in a separate Web session, returning results through agentId, parentContextKey and parentPlatform. Other-parent result access, duplicate active requests and nested delegation other than explicitly granted Teams or consulting default are rejected. The reserved `xangi:default` ID (CLI alias `default`) starts a separate conversation with instance-default AI settings and workspace; that consultation cannot delegate further. Optional HTTP Agent Run projectId classifies output and does not implicitly add project instructions to its initial execution.

### Agent execution settings

See [Agent execution settings](usage.md#agent-execution-settings).


### Extension favorites persistence

The favorites GET reads installed manifest names and UI declarations without waiting for every extension status action. The client keeps a 30-minute display cache in sessionStorage for the same tab and refreshes it on mount/focus, retaining entries after read failures. `/extensions/:id` renders shared app navigation around an iframe backed by the existing authenticated proxy. The host supplies appearance hints without deleting extension-owned controls; extensions choose their own presentation. Back/Forward use native browser history including iframe entries, and remain usable while displaying an extension because the parent Navigation API cannot report child-frame history boundaries.

`ExtensionFavorites` atomically replaces `DATA_DIR/extension-favorites.json`, an ordered array of objects with `id` and optional `displayName` and `showInSidebar`. The boolean sidebar flag defaults to visible when omitted. Hidden entries remain available as links in the Favorites list. Legacy ID-string arrays remain readable and migrate on the next mutation. `GET /api/extension-favorites` resolves installed manifest names and UI registration. Same-host guarded `POST` applies add/remove/up/down/rename/set-sidebar operations to the latest file instead of accepting a stale replacement array. Additions require an installed extension with a UI; missing entries remain removable. Corrupt files fail without being overwritten. Devices share host settings, refreshed on mount, focus, and local change events. Names accept up to 80 characters on one line; an empty name restores the default with the leading `xangi-` removed. The UI shares small SVG icons, with a generic fallback for unknown extensions. Favorites do not alter runtime state or permissions.


### External inbox Agent settings

Web resolves Agent/Project execution settings for device/pet/terminal inbox sends. Each send resolves backend, mode, instructions and workspace again rather than relying only on session creation. Agent sessions without an execution resolver fail instead of falling back to the instance backend.

See [Agent command guidance](usage.md#agent-command-guidance).

Common command guidance includes the running instance CLI absolute path and discovery, delegation and result commands. Rosters are fetched on demand. Child runs receive only the selected agent instructions and the task, never implicit parent project instructions or history. Ordinary project conversations still use their shared instructions and selected agent settings.


### File observation from editor notifications

`file-changes.ts` extracts explicit editor target paths and reads only those files synchronously. Observer creation performs zero I/O and never enumerates directories. In-process Local LLM hooks run before execution; external CLI delivery does not guarantee before-content. `StreamCallbacks.onFileChanges` carries successful backend changes from Codex completion events and successful OpenCode result diffs. Existing JSONL/history APIs persist bounded diffs and omission reasons. Regressions assert zero observation I/O for conversation, no unrelated reads and rejection of failed change events. Per-path overlapping observations are tracked and released at termination. Path validation, credential-pattern redaction and HTML sandboxing remain in place.

### Shared document attachment delivery

`/api/session-attachment` validates sessionId/path against saved assistant MEDIA declarations outside code examples, structured attachments, or validated incoming attachments. Realpath checks restrict sources to the session workspace, attachment storage and temporary directories; the existing download-extension policy also applies. The broader workspace-file boundary is unchanged.

DocumentAttachments snapshots validated files, classifies formats, converts Office documents with LibreOffice and renders individual PDF pages with Poppler. Conversion uses isolated profiles, disabled macros, at most two concurrent tasks and timeouts without modifying originals. Cache identities include file size, mtime and ctime. Previously viewed temporary files can be recovered from snapshots after deletion. Web consumes the same info/page/raw/download/list API. HTML uses sandbox/CSP isolation; arbitrary binary files are download-only.

### Isolated OpenRouter transport

The `openrouter` backend reuses LocalLlmRunner with instance-scoped settings and never mutates process.env. Existing agent catalogs store backend/model. LLMClient applies independent default-on non-collection and ZDR options plus a fixed parameter-support constraint to every request, including streaming and compaction. A missing key blocks inference before network access. Tool-call reasoning_details are replayed as opaque provider data.


### Teams (member groups)

See [Teams (member groups)](usage.md#teams-member-groups).

The main runtime resolves the recipient’s work channel and Discord Bot for both standalone Agent requests and Team member requests. Requests from dedicated Bots use the same resolution over IPC. The caller session’s dedicated Discord Bot, when configured, posts the assignment and creates the thread. If the current Discord connection already serves that Agent, it is reused. Without a dedicated Discord connection for the caller, the main runtime uses the shared Bot when available, then the recipient’s Bot. The runtime that accepts the request retains execution and completion delivery, and the Agent Run stores the responding Bot connection and thread IDs. The main runtime restores saved routes at startup and checks the posting Bot and allowed user before forwarding follow-ups or controls to the original run. Requests targeting the default Agent use the main runtime’s AI defaults. Requests from secret conversations are kept out of work channels. Assignment posts do not trigger automatic Bot replies.

`project-catalog.json` stores Teams, `channel-agents.json` stores channel Agents. APIs are `GET/POST /api/teams` and `PATCH/DELETE /api/teams/:id`. Legacy groups migrate to caller leadership, clearing reporting lines but preserving named Agents and assignment text; a redundant built-in root is removed. Saved conversation snapshots also upgrade on resume. Old party command/API aliases are not provided. Startup backs up retired Team assignments and ambiguous duplicate Agent assignments to `channel-assignments-before-single-agent.json`, then clears them. Unique Agent assignments and registered Teams are retained.


### Child agent status checks and result delivery

Requests made by a scheduled Discord or Slack turn capture the running schedule session through `resolveRunningSession`, rather than the interactive conversation at the same destination. The scheduled turn closes with `closeReason: scheduled`; child completion resumes only that schedule history using its saved provider session. The schedule remains closed and never replaces the interactive active pointer. A dedicated runner key also isolates persistent runners. Explicit close, archive, or missing provider identity prevents resumption and uses the existing fallback notice. Each normal schedule firing still starts a fresh session.

Child completion on Discord, Slack, Web, LINE, and Telegram uses the shared admission, execution lock, runner, and delivery in `ConversationService`, independently of scheduled-task runners. Each run captures `parentAppSessionId`; delivery and execution validate that the requesting conversation is still active. Legacy runs without this identity and closed, deleted, or switched parents are not resumed automatically. Each completion batch persists its receipt ID in Agent Run and reuses that receipt after retries or restarts. A definitely unavailable transport retries only delivery of the saved result. Failed or interrupted execution and uncertain delivery are not replayed automatically; the existing retry limit and fallback notice apply. Internal completions do not mirror Web user input or generate AI titles. LINE and Telegram serialize continuation in the same native queue as incoming messages and use delivery-only adapters. LINE retains text-only delivery with generated attachments available in Web history. Telegram preserves topics, formatting and media settings. Delivery rechecks allowed destinations and does not replay uncertain sends. Every platform runs scheduled work in a separate fresh session and records the provider session and automatic close reason.

Child completion in a Discord thread resolves the backend and model from the parent channel ID saved on the conversation (`agentBindingKey`), as ordinary messages do, and resumes the conversation's provider session. Existing conversations still missing this value receive the parent channel ID when the next message reuses them. Conversations that already have a value are not rewritten.

See [Child agent status checks and result delivery](usage.md#child-agent-status-checks-and-result-delivery).

Recovery and progress notices require explicit delivery tracking recorded when a task is created or deliberately rerun. Legacy untracked records are never replayed automatically. Web result delivery updates the existing session and never creates an empty conversation to replace a closed or missing routing entry.

## Secret persistence boundary

The `secret_` session prefix remains recognizable after close, preventing late callbacks from recreating persisted transcripts. Session serialization excludes private records and pointers; transcripts use a bounded in-memory store. Only external conversation identifiers needed to prevent history re-import are retained.

DynamicRunnerManager isolates private runners, disables native resume, replays bounded plain-message history without adding recordkeeping restrictions or overriding user hook/auto-memory settings. Native privacy-flag failures never fall back to ordinary execution. AsyncLocalStorage isolates diagnostic suppression from concurrent ordinary requests. Monitor, trajectory, title generation and the tool HTTP server enforce their own boundaries. Global event subscribers receive no private content; explicit Web-session response transports can opt in for that session only. See the usage guide for retention limitations.

Default agent identity (`xangi:default`) stores only its editable display name and selected workspace in project-catalog.json. AI defaults remain in the global backend resolver and its existing persistence. The settings UI edits both from the default-agent screen. Unassigned new sessions fall back to its selected workspace after channel workspace overrides; existing snapshots stay unchanged. Self-delegation checks continue to use the stable ID.

See [Self-delegation](usage.md#agent-self-delegation).


### Optional Team leader in Settings

See [Optional Team leader in Settings](usage.md#optional-team-leader-in-settings).

Membership, shared instructions and member settings are captured at request time; the leader's `team show` and subsequent rounds use that snapshot even if Settings changes. Parent `team status` / `logs` include member rounds. The same shared deadline, cumulative launch cap and cancellation behavior apply. An Agent selected as a leader cannot be deleted until it is removed from the Team configuration.

### One-level Team delegation by a leader

See [One-level Team delegation by a leader](usage.md#one-level-team-delegation-by-a-leader).

### Settings catalogs and conversational creation

Workspace, Agent and Team settings share create buttons, list rows and form actions in `CatalogControls.tsx`. `PATCH /api/workspaces/:id` calls `WorkspaceRegistry.rename` to change only the display name, preserving ID, path and bindings. Default renaming and name collisions are rejected; the existing mutation queue restores state on persistence failure.

Conversational `workspace create`, `agent create --workspace-id` and `team create` use the live registry/catalog through tool-server and `project-agent-command.ts`, never a second writer or direct JSON edits. Workspaces register existing directories; Agent/Team creation shares UI normalization and reference validation. Creation does not launch work and is rejected from delegated agents. Multi-item creation consists of individual saves; an earlier successful save remains if a later operation fails.

Conversational `agent update ID --name NAME --workspace-id ID` updates only supplied fields through the same live catalog, preserving the Agent ID, instructions, AI settings and references. It validates registered workspaces without changing existing session snapshots or moving files, and rejects updates from delegated agents.

Deletion uses `team delete`, the existing `agent delete`, and `workspace delete` against live settings. Web API and CLI share `removeRegisteredWorkspace` for reference checks and metadata-only removal. Team deletion shares `removeRegisteredTeam`; the CLI also rejects unfinished runs.

Settings consultations obtain `instanceCliCommand` from `/api/config`. Both consultation examples and common agent instructions use the shell-quoted absolute path from `instance-cli.ts`, avoiding other checkouts on PATH.

Managed extensions autostart after the Tool Server is listening and enabled platforms have initialized. Children inherit `XANGI_TOOL_SERVER` for the actual listening port, including fallback from an occupied preferred port, so they can invoke `xangi tool` immediately. A Tool Server startup failure rejects startup before extensions are launched.
Default agent initialization is deferred until extensions have started. Incoming runs wait for that initialization, preserving extension-backed defaults and immediate startup notifications.

### Management CLI syntax

Use `xangi workspace|agent|team <action>` and the corresponding `--help` for management. The duplicate `xangi tool workspace|agent|team` forms are rejected with guidance to the canonical entrypoint. Internal Tool Server dispatch and Local LLM handlers remain shared implementation details.

Child execution completion and parent acceptance are separate. Explicit `agent close` verifies the requesting conversation and uses the shared agent-work idle guard (execution, resume, queued inputs) before closing the session. Fetching a result does not close it.

### Extension initialization groups

Optional manifest `startup: { exclusiveGroup: "gpu", timeoutSeconds: 120 }` serializes initialization within one xangi process. Group names are coordination labels, not device selectors or machine-wide locks. Extensions without this field keep their existing behavior. Autostart schedules grouped launches independently of other groups and ungrouped extensions. Manual start/restart uses the same coordinator.

HTTP `event: ready` only establishes the endpoint. Participating extensions must report health `startup: { state: "initializing" | "complete" | "failed" }`. A terminal state guarantees that initialization has stopped using the exclusive startup resource. It is independent of overall `ready`, which may remain false for disconnected devices. Extensions must not retry initialization internally after reporting a terminal state; reinitialize through the host restart operation. Missing/unknown states or health errors do not release the group.

The timeout defaults to 120 seconds (range 1–3600), measured after endpoint startup, with health probes taking up to 2 seconds. Timeout retains the child and group reservation; following launches report blocked. Other groups proceed. A new start request checks whether the owner exited or finished initialization before proceeding. Stop and host shutdown cancel queued starts. This does not limit steady-state inference memory or total memory use.

Status and doctor also recheck the reserved owner: a terminal startup state or process exit clears the saved message and reservation. A failed startup is reported as failure even when HTTP is healthy. Initializing, unknown states, and failed health probes retain the reservation.

### Managed configuration loading

`installer/managed-env.ts` creates persistent `config/runtime.env` exclusively with mode 0600, leaving existing files unchanged. Legacy settings are not imported. `runtime-config.ts` loads the file, pins internal setup/state paths and applies typed JSON before importing the application. The application reapplies that JSON after dotenv loading to keep setup authoritative. `env-file.ts` shares path resolution between startup and settings writes. Health checks and the CLI default URL use the persisted port.

Checkout and Docker runtimes honor setup/state values from their own env file; an empty pair disables shared setup. Only managed runtime and CLI entrypoints pin the selected setup/state, env file, and installation kind. PM2 startup prioritizes the target checkout’s explicit setup pair and rejects partial pairs. It does not inherit caller setup when shared setup is missing or belongs to a different explicit workspace.

### Shared local app and worker restart

`cli/lifecycle-cmd.ts` hands explicit `restart` to independent launchd/systemd user jobs. Linux checkouts with only a running PM2 app explicitly select a temporary helper managed by the existing PM2 daemon; restart with no running targets skips without a job. There is no implicit fallback. PM2 helpers disable automatic retries and remove only their own unique name after persisting result/log and releasing the lock. Mode-0600 requests carry host environment and target selection rather than the caller’s bot runtime settings. A lease lock serializes jobs for the same installation, and mode-0600 JSON results are written atomically. `cli/restart-cmd.ts` snapshots running components and restarts the worker before the app. Managed workers regenerate settings with current Node/CLI paths; the app uses the current CLI for state validation and restart. Managed `update` runs synchronously, verifies the signature/hash, switches current, and returns manual restart guidance without a job, restart plan, or health probe. Install-only `forceActivate` retains service activation, health checks, and rollback on failure. OS running state, app health, and Gateway connectivity are separate checks. `restart status <job-id>` exits 0 for completed, 1 for failed, and 2 for pending. Explicit `--wait` for external terminals waits up to five minutes without cancelling the helper on timeout.

### Shared HTTP ingress for device extensions

`/api/devices/<extension-id>/*` serves HTTP clients such as device apps and companions on a different origin from the xangi UI. The host does not require product names or capability IDs in its code. UI requests continue to use the same-origin-checked `/api/extensions/<extension-id>/service/*` route.

A managed-http extension opts in with the following manifest declaration. The capability must be declared in the same manifest's `capabilities` array. No `ui` declaration is needed; headless hosts are supported.

```json
{
  "deviceIngress": {
    "capability": "device.control",
    "authentication": "extension-bearer"
  }
}
```

Undeclared, disabled, unregistered or stopped extensions cannot receive these requests. Both host and extension must implement this protocol. Adding the declaration alone does not implement device authentication.

#### Forwarding and authentication

- `GET/POST /api/devices/<extension-id>/<path>` forwards to the runtime's `/device/<path>`, preserving queries and binary POST bodies. Management `/health` is not a direct device ingress target.
- The host supplies runtime credentials in `Authorization` and forwards the original client Authorization in `X-Xangi-Device-Authorization`. A client-supplied header of the latter name is overwritten.
- **The extension must validate both runtime and device Bearers and reject missing or invalid credentials.** Device token issuance, storage and revocation belong to the extension. Valid runtime credentials alone must never authorize a device operation.
- Cross-origin clients are allowed. Cookie authentication is unsupported: request Cookies and response Set-Cookie are not forwarded. Do not use the client Origin as an authentication signal.
- If EventSource requires a query token, the extension validates it only on designated event routes and keeps it out of logs. The host does not validate query tokens.

POST bodies are limited to 32 MiB. The response-header timeout is 120 seconds; after headers, SSE and other responses stream incrementally. This is an HTTP GET/POST interface, not a generic WebSocket, arbitrary external API authentication, or device TCP relay. Redirect-dependent clients are unsupported. Allocating internal bridge/STT ports is the extension runtime's responsibility, not the ingress route's.

Even G2 is one consumer and declares `deviceIngress.capability` as `device.even-g2`. Other extensions implementing the same authentication and forwarding protocol can also avoid exposing a separate device port.

### Codex user questions and shared UI

`StreamCallbacks.onUserInput(request, signal)` connects the Codex adapter to shared presentation. Other backend adapters and Claude Code execution remain unchanged. `user-input.ts` normalizes questions, validates answers, and stores single-use requests scoped to conversation and actor until the configured deadline (`AGENT_USER_INPUT_TIMEOUT_MS`, default ten minutes, range one second to 24 hours; invalid values use the default). Expiry uses `AGENT_USER_INPUT_TIMEOUT_ACTION`: `reply` (default) returns internal `unavailable` with the message; `stop` returns `cancelled` with `timedOut`. Both are distinct from an explicit cancellation or AbortSignal. Deadline policy is captured when the question opens. Turn termination aborts outstanding input; late answers are discarded. Codex `serverRequest/resolved` also closes a pending question. Unsupported paths omit the callback.

Web polls `GET /api/user-input/:appSessionId` every 1.5 seconds during active Web conversations and answers through POST, behind the existing HTTP boundary with same-host and session-platform checks. Discord uses buttons/modals; Slack uses Bolt action/view handlers. Authenticated chat user IDs must match the initiating actor. Synchronous answers resolve the waiting provider RPC. Async Codex questions arrive as agentMessage items with delivery=async and questions. Answers use turn/steer while active, or turn/start on the same thread after completion. Pending forms keep the outer run alive; thread/turn checks and item-ID deduplication prevent cross-turn delivery. The startup switch `AGENT_USER_INPUT` defaults to true. Reply-mode expiry sends an explicit system notice through the synchronous RPC response or async steer/start, without cancelling the run. The notice says the user cannot currently respond, requests continuation of already authorized work with stated assumptions, and forbids interpreting silence as an option selection or authorization. `AGENT_USER_INPUT_TIMEOUT_MESSAGE` is editable in a Web textarea (up to 4000 characters, empty uses the built-in message). Web persistence stores a tagged JSON string within a single-quoted dotenv value, escaping quotes and Unicode line separators; snapshots and runtime restore it losslessly. Custom messages are wrapped as automatic notices, never user authorization.


### Shared admission for Web and original chat conversations

Ordinary Web input into Web/Discord/Slack conversations uses `ConversationService` while retaining the existing appSessionId, contextKey, provider session, workspace and channel settings. Native Discord/Slack handlers retain their rendering and control paths and share execution keys through `conversation-locks.ts`; native-only operation does not depend on the HTTP server.

- `POST /api/sessions/:id/turns` validates `{requestId, message, attachments}`, persists acceptance and returns HTTP 202 with `{turn}`. The same ID and payload returns the existing turn; changed input with the same ID returns 409.
- `GET /api/sessions/:id/turn-requests/:requestId` returns durable execution and delivery status.
- `POST /api/sessions/:id/turn-requests/:requestId/retry-delivery` retries only unsent or unavailable delivery, without running the AI again. Ambiguous external posts return 409 instead of blindly reposting.
- Normal receipts/results are atomically replaced under `DATA_DIR/conversation-turns`. Failed acceptance persistence prevents execution. Restart resumes only accepted work that never started, marks running work interrupted and sending delivery unknown, and resumes completed/pending delivery without rerunning the AI. Secret sessions retain the existing nonpersistent path.
- Discord deliverResult publishes the original Web user text and attachments before the answer and output files, after successful AI completion. The answering agent name is captured at execution start and saved in the durable receipt for delivery retries and restart recovery. Slack continues to publish only the result. The first returned platform ID still identifies the assistant answer and binds to the captured transcript entry. Ambiguous or partial delivery is not blindly retried.
- Existing thread-filtered events SSE carries progress; receipt lookup recovers final status. Legacy /api/chat and platform-continue routes remain compatible. Questions from Web-origin turns use the existing Web question UI.
- Linked creation accepts an optional requestId on POST /api/sessions and reuses its saved sessionId from `DATA_DIR/conversation-creations`. An ambiguous external creation is not automatically repeated.

### Composer UI contributions

An extension may declare `ui.composer: {path, permissions?}` alongside its ordinary `ui.path`. Only installed, running, healthy contributions are mounted. Browser permissions default to none; currently only `microphone` is accepted. The host supports one-shot draft insertion and asynchronous text snapshots, including cancellation on typing or context changes. It does not expose draft reading or automatic sending. Extension UI is loaded lazily; discovery runs on chat load and window focus, without a periodic catalog poll. Reload or refocus the chat after extension lifecycle changes.
