[日本語](../usage.md) | English

# Usage Guide

Detailed usage guide for xangi.

## Table of Contents

- [AI Service Terms](#ai-service-terms)
- [Basic Usage](#basic-usage)
- [Platform-specific message handling](#platform-specific-message-handling)
- [Channel Topic Injection](#channel-topic-injection)
- [Timestamp Injection](#timestamp-injection)
- [Session Management](#session-management)
- [Scheduler](#scheduler)
- [Terminal CLI (xangi)](#terminal-cli-xangi)
- [Chat Operations (xangi tool)](#chat-operations-xangi-tool)
- [Event Trigger](#event-trigger)
- [Runtime Settings](#runtime-settings)
- [Autonomous AI Operations](#autonomous-ai-operations)
- [Docker Deployment](#docker-deployment)
- [Extension Integration](#extension-integration)
- [Remote Platform Adapter](#remote-platform-adapter)
- [Local LLM](#local-llm)
- [Workspace Hooks](#workspace-hooks)
- [Tool Trajectory Logger](#tool-trajectory-logger)
- [Security](#security)
- [Environment Variables Reference](#environment-variables-reference)
- [Running Multiple Instances](#running-multiple-instances)
- [Session Retention](#session-retention)
- [Options](#options)
- [Troubleshooting](#troubleshooting)

## AI Service Terms

AI service terms vary by provider, service, subscription plan, and authentication method (such as a subscription login or an API key). Before using a service through xangi, check that your intended use, including integration with external tools and automated execution, complies with the latest terms and official guidance. These can change, so review them as needed after setup as well.

Examples of official reference pages are listed below. Check the terms and policies that apply to the service you use.

- [Anthropic: Legal center](https://www.anthropic.com/legal)
- [OpenAI: Terms & policies](https://openai.com/policies/)
- Google Antigravity: [Terms of Service](https://antigravity.google/terms) / [FAQ](https://antigravity.google/docs/faq)
- [Google: Gemini API Additional Terms of Service](https://ai.google.dev/gemini-api/terms)

## Basic Usage

### Mention to Invoke

```
@xangi your question here
```

### Dedicated Channels

Channels enabled with `/autoreply` will respond without requiring a mention. The setting is persisted in `settings.json`.

### Continuing after an error

Discord does not automatically invoke the agent again after displaying an error. It preserves streamed text and tool history, ends the turn, and accepts the next instruction. This prevents a reporting prompt from restarting edits or other tools. Existing file changes and external sends are not rolled back; inspect the results before asking to continue.

`TIMEOUT_MS` limits the whole turn (default 3600000 ms, 60 minutes). Independent `LOCAL_LLM_TIMEOUT_MS` limits model communication (default 1800000 ms, 30 minutes): total time through body completion for non-streaming requests, or the initial response wait and gaps between received data for streaming. Received data resets only the streaming timer. Tool selection uses non-streaming requests; ordinary text has a streaming path. Timeout and user cancellation are reported separately.

Existing `TIMEOUT_MS` overrides continue to control the whole turn but no longer control model communication. Set `LOCAL_LLM_TIMEOUT_MS` explicitly if you previously used the shared setting to tune model waits. Stream activity does not extend the whole-turn deadline.

### Incomplete Codex CLI turns

A zero process exit code is insufficient for success: the Codex CLI must also emit `turn.completed`. Progress messages and completed individual tools do not confirm that the entire turn finished. Missing completion events produce a warning without automatic retries or error follow-ups. Check existing file changes and external sends before continuing, since side effects may already have occurred. xangi does not rewrite conversation history or silently switch sessions to recover.

## Platform-specific message handling

Message queuing, conversation boundaries, and media handling vary by platform.

### Discord / Slack

In Discord and Slack, additional posts during processing receive only a “完了後に送信” (send after completion) button. The author can opt in within 15 minutes to process that post, including attachments, after the current turn. Multiple posts run one at a time in button-click order. After selection, the button changes to “予約をキャンセル” (cancel reservation), allowing the author to cancel each waiting post individually; use the processing message's `Stop` button after execution starts. If the conversation is already idle when the send button is clicked, processing starts immediately.

When the parent automatically reviews child agent results, Discord shows 🔒 in the original conversation and updates the same post to 🔓 when the review ends. If the parent turn has ended, a child running separately does not block new requests.

Discord shows the reason at the time of queuing (such as a child agent result review) and how long ago you queued the post. For waits of at least one second, the start and completion messages retain the wait duration.

Reservations are held in memory and expire on restart. They use the original post's content; cancel and repost to send edited content. Failed processing is not automatically retried.

Discord threads and Slack threads are handled as separate sessions.

See [Session Management](#session-management) for the `New`, in-thread `Close`, and `History` controls shown after a response.

### Telegram

#### Groups, topics, and messages during processing

In groups, xangi posts the initial processing message and edits it once with the final answer; it does not publish intermediate streaming updates. It also ignores messages containing a mention of another bot username (a username ending in `bot`). Messages from an allowed bot are processed in groups only when they explicitly mention xangi; replies and unmentioned bot messages are ignored.

Loop counters are scoped by group chat ID and sender bot ID, expire after five minutes, and reset on any human message in that group. xangi's own posts, scheduled posts, and DMs do not increment these counters.

xangi uses Telegram mention entities to match the destination username exactly, so similar usernames and plain code examples do not trigger it. In topic-enabled supergroups and DMs, conversation history, processing queues, `/new`, and `/stop` are isolated by `message_thread_id`. Additional messages received during processing are queued within the same chat or topic and handled in arrival order.

#### Commands

| Command                  | Action                                         |
| ------------------------ | ---------------------------------------------- |
| `/new` `/reset` `/clear` | Reset the session and start a new conversation |
| `/stop`                  | Stop the currently running task                |
| `/help`                  | Show usage instructions                        |

#### Images and videos

Set `TELEGRAM_MEDIA_ENABLED=true` to receive photos, videos, and documents whose MIME type is allowed in DMs and groups. A caption becomes the instruction; without one, xangi asks the agent to inspect the attachment. Items in the same Telegram album are collected for 750ms by default and processed in one agent turn.

An album reserves its position in the per-chat queue as soon as its first item arrives. Text received while the album is being collected therefore cannot overtake it.

Files are downloaded only after the sender, chat allowlists, and group trigger rules pass. They are stored under `.xangi/media/attachments/telegram`. The default and maximum download size is 20MB, matching the Telegram Bot API `getFile` limit. Files are removed after 24 hours by default; set `TELEGRAM_MEDIA_RETENTION_HOURS=0` to disable automatic cleanup.

`TELEGRAM_MEDIA_ALLOWED_MIME` checks sender-declared MIME metadata reported by Telegram. After download, xangi also verifies the leading file signature for JPEG, PNG, WebP, MP4, PDF, and ZIP files and does not pass mismatches to the agent. Custom MIME types do not receive content verification, so enable them only for trusted allowlisted senders.

When the agent returns an image, MP4 video, or another file as an attachment, xangi sends it as a Telegram photo, video, or document. A failed attachment is not retried because Telegram may already have accepted the upload and retrying could create duplicates. For multiple attachments, xangi still attempts later unsent files and reports how many results could not be confirmed. If final text delivery fails, generated attachments that have not yet been attempted are still attempted once independently.

If you send `/stop` while media is downloading or waiting in the per-chat queue, xangi invalidates that work, discards files it already downloaded, and does not start the agent. The conversation session itself remains active.

Videos are passed directly to the agent. No keyframe extraction or audio transcription is performed, so the selected agent backend must support video input.

### LINE

#### Codex app-server

When using Codex for LINE conversations, set `CODEX_LINE_TRANSPORT=app-server` in `.env` to reuse the Codex process across turns. Skipping CLI startup can speed up follow-up replies, but keeping a process for each conversation uses memory even while idle. The default `exec` starts the CLI for each message. This setting applies only to regular LINE conversations, not scheduled deliveries or other platforms. Restart xangi after changing it.

#### Response indicators and reply-to-push fallback

LINE has no Slack- or Discord-style threads, and reply tokens expire after 60 seconds. xangi handles longer turns in two stages:

1. Immediately after receiving the webhook, xangi calls the Loading animation API and displays "typing…" in a 1:1 chat. The indicator disappears when the bot sends its next message. LINE ignores it in groups and rooms. Set `LINE_LOADING_ANIMATION_ENABLED=false` to disable it or use `LINE_LOADING_ANIMATION_SECONDS` to select a supported duration from 5 to 60 seconds.
2. After `LINE_SLOW_RESPONSE_THRESHOLD_MS` (45 seconds by default), xangi uses the reply token for a waiting notice and sends the final answer later through the Push API. Set `LINE_SLOW_RESPONSE_ENABLED=false` to disable this fallback, but responses that take longer than 60 seconds may be lost.

Push API sends count toward the LINE Official Account message quota. If fallback happens frequently, adjust the threshold or use a faster inference backend.

#### Consecutive messages

When another message arrives from the same user while a turn is running, it is queued and processed after the current turn finishes.

- Serialization is per `line:<userId>`; other users are not blocked
- `/reset`, `/new`, and `/clear` bypass the queue and reply immediately; a reset invalidates queued turns
- Queueing increases elapsed time, so the Push API fallback may be used more often
- A queued turn displays the loading animation again when its own processing begins

#### Session boundaries

Because LINE has no explicit thread boundary, xangi starts fresh sessions through time-based and command-based rules.

- When the next message arrives after `LINE_IDLE_RESET_HOURS` (four hours by default) of inactivity, xangi archives the active session and creates a new one while preserving its conversation log. Decimal values are supported; set `LINE_IDLE_RESET_ENABLED=false` to disable this behavior
- Exact matches for `/reset`, `/new`, or `/clear` switch sessions without starting the agent. Matching is case-insensitive after trimming surrounding whitespace, so partial matches such as `/reset please` do not trigger a reset
- Add localized or custom patterns as CSV in `LINE_RESET_TEXT_PATTERNS`. Set it to an empty string to disable command detection

A Rich Menu button can also send text that matches a reset pattern.

#### Images sent together

When multiple images are sent together on LINE, each image arrives as a separate webhook event. xangi collects events with the same `imageSet.id`, processes them as one turn after all `total` images arrive, and sends one reply.

- Images are fetched on arrival and passed to the LLM in `index` order
- If the set remains incomplete for `LINE_SLOW_RESPONSE_THRESHOLD_MS` (default 45 seconds) after the latest arrival, xangi sends one waiting notice
- If another message arrives before completion, the fetched images join that turn
- If an interrupted upload is resent, LINE may treat the remaining images as a separate send that cannot rejoin the original set
- Idle reset and reset commands such as `/new` discard incomplete sets and fetched files

## Channel Topic Injection

When a Discord channel has a topic (description) set, its content is automatically injected into the prompt.

This allows you to provide different context or instructions to the AI for each channel.
Messages inside Discord threads inherit the parent channel topic. The conversation session and run lock still use the thread ID, but prompt instructions come from the parent channel.

### How to Configure

Go to Discord channel settings and write natural language instructions in the "Topic" field.

### Examples

- `Always read ~/project/README.md before starting work`
- `Respond in English in this channel`
- `Always search memory-RAG before responding`

If the topic is empty, nothing is injected.

## Timestamp Injection

The current time (JST) is automatically injected at the beginning of the prompt. This helps the AI recognize the passage of time and make time-related decisions more accurately.

Enabled by default. To disable:

```bash
INJECT_TIMESTAMP=false
```

Injection format: `[Current time: 2026/3/8 12:34:56]`

## Session Management

| Command               | Description                                                                    |
| --------------------- | ------------------------------------------------------------------------------ |
| `/new`, `!new`, `new` | Start a new session                                                            |
| `/retitle`            | Regenerate the current Web conversation or Discord thread title using AI      |

### Discord Button Controls

Buttons are displayed on response messages.

- **During processing**: `Stop` / `延長` (Extend) / `⏱ MM:SS` buttons
  - `Stop` — equivalent to `/stop`. Interrupts the task
  - `延長` (Extend) — **doubles the remaining time** (adds residual to the deadline, capped at `TIMEOUT_MAX_MS`)
  - `⏱ MM:SS` — remaining time badge (click does nothing, turns red under 30s)
- **After completion**: `New` resets sessions outside threads. Inside a thread, both Discord and Slack show a leftmost `Close` button that closes the current session. On Slack, it also adds a ✅ reaction to the parent message. `History` shows chronological commentary and tool calls only to the user who clicked it; on Slack, `Close` inside the History view removes only that ephemeral display
- **`Close` in a Discord thread**: closes the current session into history, then removes only the user who clicked it from the thread and from that user's sidebar. The conversation log and Discord thread itself are not deleted. The bot requires the Discord Manage Threads permission

Set `DISCORD_SHOW_BUTTONS=false` to hide buttons.

Reply suggestions are disabled by default. When enabled, Discord and Slack completed messages show only one `返信候補` button. Opening it reveals suggestions and number buttons only to that user; selecting one continues the same session. Web Chat provides the same collapsed control below each response. Discord's `/settings item:replysuggestions value:on|off|status|default` switches the feature globally. OFF skips prompt injection, so no extra suggestion tokens or generation latency are incurred. Set the platform-specific `*_REPLY_SUGGESTIONS=true` variables to enable the feature at startup, and use `*_REPLY_SUGGESTIONS_COUNT` to change the default count of 3.

### Dynamic Timeout Extension

Long-running tasks (code generation, deep research, etc.) can be extended via
the `延長` button before the initial timeout (`TIMEOUT_MS`, default 60 minutes)
fires. The button **doubles the remaining time** at the moment of the click.

- Initial timeout: `TIMEOUT_MS` (default 60 minutes)
- Extension behavior: adds the current remaining time to the deadline → remaining time becomes **2x**
  - e.g. 3 min remaining → click → 6 min remaining
  - e.g. 30 sec remaining → click → 1 min remaining (last-resort recovery)
- Absolute cap: `TIMEOUT_MAX_MS` (default 36000000ms = 10 hours)
  - Adjust it via `TIMEOUT_MAX_MS` to allow longer runs or enforce a tighter cap (e.g. `TIMEOUT_MAX_MS=3600000` = 1h)
- On/off: `TIMEOUT_EXTEND_ENABLED` (default `true`)
  - When `false`, the `延長` button is hidden and `extendTimeout` API returns `unsupported`
- UI:
  - Web Chat — `[延長][⏱ MM:SS]` shown next to the `⏹` button in the composer (only while sending)
  - Discord — `[Stop][延長][⏱ MM:SS]` row on the "Thinking…" message, including turns started by schedules / triggers
  - Slack — same buttons in the Block Kit actions block, including turns started by schedules / triggers
- Display turns red + pulses when under 30 seconds remain
- `延長` is disabled / hidden once the cap is reached

Supported backends: Claude Code (persistent-runner), Codex CLI, Cursor CLI,
Grok CLI, Antigravity CLI, Local LLM, Dynamic Runner (forwards to inner runner).

Programmatic API:

- `GET /api/sessions/:id/timeout` — current state `{active, timeoutAt, maxTimeoutAt, remainingMs, timeoutMs}`
- `POST /api/sessions/:id/timeout/extend` — `{additionalMs?: number}`; when omitted, adds the current remaining time (doubling it)
- `POST /api/sessions/:id/close` — Mark the Session Closed, detach its next-input routing pointer, and destroy its runner while preserving conversation history. The Web UI exposes it from Monitor cards and details; running Sessions require explicit confirmation
- Monitor can show completed Sessions from the last 24 hours, 7 days, 30 days, or all history. This defaults to 24 hours and is independent of the `Chat`, `Web`, and `Schedule` toggles

Monitor groups Sessions into `Working` and `Completed` without exposing the internal Open / Closed lifecycle. A stateless extension backend with no provider-side context appears only while its request is running and leaves Monitor after the response completes; its conversation log remains available in Chat. Completed Sessions are limited to the last 24 hours by default. Errors and aborted turns stay in Working and are identified by their status label and colored dot. A completed Session can still continue in its original Discord conversation or branch into a new Web conversation that inherits its history. For conversations originating in Discord or Slack, the platform label in the Chat pane header opens the original channel or thread in the browser. This link remains available after branching into Web. Existing Sessions without an explicit lifecycle are treated as completed until they receive the next input. In Discord threads, `Close` combines completing the Session with removing the requesting user from the thread.

Chat also shows “元に戻す” (Undo) after completing an ordinary conversation. It undoes the most recent completion and redisplays the same conversation if completion from its header closed the pane. When opening a completed conversation later, use “作業中に戻す” near the composer to reopen it in place. “Web会話として分岐” remains available to create a separate Web conversation. Reopening does not run the AI, restart interrupted work, or automatically send queued messages. If another session occupies the same conversation destination, the reason is displayed. Scheduler run history and secret conversations discarded on completion cannot be reopened.

Monitor combines running and input-waiting conversations in Working, with a separate activity label on each card. Complete / Back to working buttons and desktop drag-and-drop switch the same Session between columns; Undo reverses the latest individual change. Mobile uses large tap controls. Running Sessions cannot be completed. Reopening (`POST /api/sessions/:id/reopen`) preserves the Session and history without starting a model turn. It rejects missing Sessions (404), scheduler runs (409), and another active Session in the same context (409), rather than replacing that conversation. Scheduler history has no manual status controls.

<a id="monitor-card-actions"></a>

Monitor completion and reopening are handled per card, so other cards remain actionable. Successful changes appear immediately; background list refreshes are coalesced. Duplicate operations on the same card and simultaneous bulk completion are prevented.

Completing a running Session with `{ "force": true }` at `POST /api/sessions/:id/close` cancels its context before destroying the runner, only when that Session is current. This also aborts legacy `/api/chat` Local LLM requests and prevents turns still preparing, or late completion callbacks, from saving a normal answer or provider ID. Completing an older Session does not stop a newer Session on the same context. Reopening is immediate, but new submissions return 409 until the old turn has unwound. A 200 close response confirms Session completion, not GPU release on the inference server.

The Monitor “Complete all waiting” action submits the selected session IDs to `POST /api/sessions/close-waiting` in one request, persisting changes and notifying subscribers once. Sessions that have started running are skipped; skipped and failed counts are shown in the UI. Conversation history is preserved.

For long, multi-step work, the agent updates a durable plan with the `progress_card` tool. Monitor list cards show the current step and completed-step count; selecting the Session shows every step with textual Pending / Current / Completed states plus an optional note. The card survives page reloads and xangi restarts, and xangi does not infer a percentage. For manual use, check the current contract with `xangi tool help progress_card` instead of guessing flags.

During a scheduled run, progress is saved to that reservation Session without changing the normal conversation plan. If multiple Sessions execute simultaneously and the target is ambiguous, the update returns an error.

Each Monitor card and its detail panel also show the cumulative wall-clock time spent running agent turns in that Session. The value is persisted with the Session across xangi restarts. `Chat`, `Web`, and `Schedule` are independent toggles, with only `Chat` and `Web` enabled by default. Enabling `Schedule` adds scheduled-run Sessions alongside the other enabled types with the same token and processing-time format. New scheduled-run Sessions use the schedule label instead of the full execution prompt as their title, while long card titles are truncated to one line.

### Agent Run API

Use the Agent Run API to create an isolated Web session when comparing the same task across backends and models. Omitting `workspaceId` selects the default workspace. POST returns HTTP 202 immediately after accepting the run; poll the individual resource until it reaches a terminal state.

```http
POST /api/agent-runs
Content-Type: application/json

{
  "task": "Implement the change and pass the targeted tests",
  "backend": "codex",
  "model": "gpt-5.6-sol",
  "effort": "high",
  "workspaceId": "default"
}
```

- `GET /api/agent-runs` — list runs
- `GET /api/agent-runs/:id` — retrieve a manifest with status, task hash, session IDs, duration, and usage. `trajectoryPath` is included only when the log file was actually created
- Status values are `queued`, `running`, `succeeded`, and `failed`
- The first version does not run acceptance gates, automatic repairs, or aggregate multiple runs

## Scheduler

Set up periodic tasks and reminders. Ask the AI in natural language, and it calls `xangi tool schedule_add` etc. on your behalf.
Scheduled results show elapsed time on both success and failure. Discord, Slack, Telegram, and LINE use a result footer, while Web shows it in the message header.

In Web UI Schedules, select Discord and Slack destinations by channel name. Discord also shows the server name; IDs distinguish channels with the same name. Choose “IDを直接指定（スレッドなど）” to enter a destination missing from the list, including Discord thread IDs and Slack `channelId:thread_ts` destinations. Direct ID entry remains available when loading the list fails, and editing preserves existing IDs that are absent from the list.

### How to Operate

| Entry point                 | Description                                                    |
| --------------------------- | -------------------------------------------------------------- |
| `/schedule` (Discord slash) | Add / list / remove / toggle schedules via GUI                 |
| Web UI Schedules            | Add, edit, pause, and delete jobs for every supported platform |
| `xangi tool schedule_*`     | Operate from AI or CLI (see below)                             |
| Natural language            | Say e.g. "remind me at 9am every day" and the AI registers it  |

### Time Specification Formats

#### One-time Reminders

```
30 minutes later, remind me about XX
1 hour later, prepare for the meeting
15:30 notify at 3:30 PM today
```

#### Recurring (Natural Language)

```
Every day 9:00 morning greeting
Every day 18:00 write daily report
Every Monday 10:00 weekly report
Every Friday 17:00 check weekend plans
```

#### Cron Expressions

For more fine-grained control, cron expressions are also supported:

```
0 9 * * * Every day at 9:00
0 */2 * * * Every 2 hours
30 8 * * 1-5 Weekdays at 8:30
0 0 1 * * 1st of every month
```

| Field       | Value | Description             |
| ----------- | ----- | ----------------------- |
| Minute      | 0-59  |                         |
| Hour        | 0-23  |                         |
| Day         | 1-31  |                         |
| Month       | 1-12  |                         |
| Day of Week | 0-6   | 0=Sunday, 1=Monday, ... |

### `xangi tool schedule_*`

Operate schedules directly from the AI or shell. `schedule_add` may omit `--channel` when the schedule targets the current conversation; the destination of that turn is used. Pass `--channel` explicitly for any other destination. The platform is resolved in this order: explicit `--platform`, `XANGI_PLATFORM`, inference from the destination, then `discord`. For Web Chat, also pass `--platform web` and the Web session ID. For LINE, pass `--platform line` and the LINE user ID.

```bash
# Add a schedule (natural language)
# Omitting the destination targets the current conversation
xangi tool schedule_add --input "Every day 9:00 good morning"
xangi tool schedule_add --input "Every day 9:00 good morning" --channel <channelId>
xangi tool schedule_add --input "30 minutes later, meeting" --channel <channelId>
xangi tool schedule_add --input "15:00 review" --channel <channelId>
xangi tool schedule_add --input "Every Monday 10:00 weekly MTG" --channel <channelId>
xangi tool schedule_add --input "cron 0 9 * * * good morning" --channel <channelId>

# Send to a Web session
xangi tool schedule_add --input "Every day 9:00 status check" --platform web --channel <sessionId>

# Send to LINE
xangi tool schedule_add --input "Every day 7:00 today's plan" --platform line --channel <LINE userId>

# List schedules
xangi tool schedule_list

# Update only the prompt while preserving the ID, timing, destination, and enabled state
xangi tool schedule_update --id <scheduleId> --message "updated task"

# Update timing, type, and prompt together
xangi tool schedule_update --id <scheduleId> --input "startup updated task"

# Change platform and destination together
xangi tool schedule_update --id <scheduleId> --platform slack --channel <channelId>

# Remove by ID
xangi tool schedule_remove --id <scheduleId>

# Enable/disable toggle
xangi tool schedule_toggle --id <scheduleId>
```

--input replaces both the schedule and its message. To change only the time, include the existing message: `--input "cron 0 9 * * * existing task"`. A bare cron expression or a time alone is not supported.

`schedule_update` preserves omitted fields. `--input` and `--message` cannot be used together. Use `schedule_toggle` to change the enabled state.

### Data Storage

Schedule data is saved in `${DATA_DIR}/schedules.json`.

- Default: `<WORKSPACE_PATH or process startup directory>/.xangi/schedules.json` (`/workspace/.xangi/schedules.json` in Docker)
- Configurable via the `DATA_DIR` environment variable

## First install without Git

Use the same command on macOS, Linux, and WSL2:

```bash
curl -fsSL https://github.com/karaage0703/xangi/releases/latest/download/install.sh | bash
```

The common `install.sh` detects the operating system and CPU, then selects a target installer from the same GitHub Release. WSL2 follows the Linux path. A `curl ... | bash` invocation installs the verified xangi CLI but always defers AI setup and service activation. After the installer exits, run the printed `xangi setup` command from a normal terminal. Keeping interactive AI TUIs out of the pipe avoids platform-specific terminal initialization failures. A managed install creates `~/.local/bin/xangi`; when that directory is not on PATH, the installer adds it idempotently to the bash or zsh startup files and also prints an `export PATH=...` command for the current shell.

During installation, `[1/6]` through `[6/6]` identify manifest download and verification, bundle download, size and SHA-256 verification, archive safety checks, extraction, and CLI installation. In a terminal, downloads show transferred bytes, percentage, speed, and estimated time remaining; other long stages report elapsed time every five seconds. When progress output is redirected to a file, stage names and elapsed time are recorded as ordinary lines. Each completed stage reports its duration, and application installation completion is shown separately from AI setup and service activation. Stage numbers are not an overall percentage.

## Terminal CLI (xangi)

`xangi --help` / `xangi -h` and command-level `--help` / `-h` display help before executing actions. `xangi settings --help` does not open the GUI; help also skips startup, updates and deletion. `xangi tool --help` is equivalent to `xangi tool help`, and `xangi tool <operation> --help` to `xangi tool help <operation>`. Detailed tool, agent, team and workspace help still requires the connected tool server.

`xangi` is a thin terminal client for humans to connect to xangi Web sessions. It consumes the existing Even Terminal compatible API (`/api/sessions`, `/api/prompt`, `/api/messages`, `/api/status`) and does not spawn Claude Code, Codex CLI, or other backends directly. The actual backend / model is resolved by the xangi server or the `XANGI_EVEN_TERMINAL_BACKEND` settings.

`xangi` is the canonical CLI for session, service, and agent-facing tool operations. Agents and integration scripts use `xangi tool <operation>`.

```bash
# Put the development xangi command on PATH
cd ~/xangi-dev
npm link

# Without npm link, for a single clone
mkdir -p ~/.local/bin
ln -sf ~/xangi-dev/bin/xangi ~/.local/bin/xangi

# For multiple clones, prefer named symlinks
ln -sf ~/xangi-dev/bin/xangi ~/.local/bin/xangi-dev
ln -sf ~/xangi-prod/bin/xangi ~/.local/bin/xangi-prod

# List sessions
xangi sessions --url http://127.0.0.1:18888

# Send to a new session and wait for the response
xangi send "Check this repository state"

# Send from stdin
git diff | xangi send -

# Send to an existing session and wait for the response
xangi send --session <sessionId> "Please continue"

# Send only and return the session ID
xangi send --detach "Queue this task for later"

# Interactive REPL
xangi chat --session <sessionId>

# Initial macOS, Linux, or WSL2 setup
xangi setup

# Diagnose config and service health without printing secrets
xangi doctor

# Ask an AI agent independent of the xangi service to investigate, repair, and verify errors
# The agent asks about the symptom first, then prioritizes that path after your reply
xangi rescue

# Print Web UI URLs, bind settings, and Chat/Workspace reachability for the running instance as JSON
# Dedicated Discord and Slack connections query the parent instance, including matching Tailscale Serve HTTPS URLs.
xangi tool web_status

# Print the active release or checkout version
xangi --version

# Update from the signed release channel saved by the installer
xangi update

# Restart the running local app and worker without updating
xangi restart

# Remove the managed app while retaining workspace, settings, tokens, and history
xangi uninstall

# Also remove settings, tokens, and history while retaining the workspace
xangi uninstall --purge --yes

```

When GitHub Copilot CLI is selected, `setup` and `rescue` pass the initial prompt with `copilot -i "<prompt>"` and keep the session interactive.

`xangi setup` first detects Codex, OpenCode, Claude Code, Cursor Agent, Grok CLI, and Antigravity on `PATH` using deterministic executable and `--version` checks. It asks which detected agent to use, or points to the independent AI tool setup and exits when none are available. Local LLM remains available for normal xangi use, but is not selected to perform the file-editing first-run onboarding.

To set up only an AI coding tool without installing xangi, run this one-liner:

```bash
bash <(curl -fsSL https://github.com/karaage0703/xangi/releases/latest/download/setup-ai-tools.sh) codex
```

Replace the last argument with `codex`, `claude-code`, `cursor`, `grok`, `antigravity`, `github-copilot`, or `opencode`. Use `check` for a read-only status check. Codex uses [OpenAI's official standalone installer](https://learn.chatgpt.com/docs/codex/cli#getting-started) and does not require Node.js or npm. If the Node.js and npm prerequisites for GitHub Copilot CLI are missing, the script displays the nvm installation guide.

For OpenCode, `setup-ai-tools.sh opencode` installs the official CLI and opens OpenCode's authentication flow. The subsequent `xangi setup` lets you keep the existing OpenCode configuration and credentials or configure a local OpenAI-compatible endpoint. The local option stores a private, xangi-owned `opencode.json` without overwriting the normal OpenCode configuration, then applies it through `OPENCODE_CONFIG` and `AGENT_MODEL` only when xangi runs.

The selected agent starts interactively in Japanese and asks one question at a time. Initial setup fixes Web Chat to `local` (loopback only) and does not inspect or modify Tailscale until the minimum workspace setup, service start, and `doctor` checks for config, workspace, backend, service, health, and runtime workspace all succeed. Only after the local setup works does the agent offer `tailscale` (a same-port Tailscale Serve TCP forward inside the tailnet) or `lan` (`0.0.0.0`, after warning that Web Chat has no application-level authentication) as optional settings. `setup --access <local|tailscale|lan>` changes only the Web Chat scope without returning completed onboarding to the bootstrap phase. The Tailscale path configures `tailscale serve --bg --tcp=<PORT> tcp://127.0.0.1:<PORT>` and applies `setup --access tailscale` only after the forward is verified. A failure in this optional step leaves the working local setup intact. Only a short start message appears in the agent UI; the agent reads detailed instructions from a temporary mode-0600 file that is removed when it exits. When no known workspace exists, xangi recommends `ai-assistant-workspace` first. If selected, xangi resolves the GitHub repository's latest `main` commit and downloads that commit's archive without Git. Other blank workspaces and existing workspaces at absolute paths remain available. The agent invokes `xangi setup --apply` with local access after the user decides, but xangi itself validates the absolute path, backend, workspace mode, and Web Chat access; atomically writes the mode-0600 configuration; applies the repository template; and creates a starter BOOTSTRAP.md for a blank workspace. `xangi setup --complete` refuses completion while BOOTSTRAP.md remains. After basic setup, the agent asks whether to start using xangi or continue with optional Web Chat access, Discord, other platforms, schedules, and skills. For these xangi settings it does not search the workspace; it uses xangi's bundled README, `docs/usage.md`, and platform documentation as the source of truth. A checkout runs `service start` and then `doctor`; a managed distribution relies on the installer to activate the OS service and uses `doctor` for verification. Template state records repository, commit SHA, archive SHA-256, and application time; later updates never overwrite the workspace.

There is no browser UI that replaces AI onboarding. Token entry alone uses the local `xangi settings` GUI. When no supported agent is available setup prints the standalone setup command and exits, so rerun `xangi setup` after installing an agent. Linux follows the XDG Base Directory layout and uses a `systemd --user` service. WSL2 requires systemd.

`setup`, `update`, and `doctor` work in both managed distributions and Git checkouts. The common configuration saved by checkout `setup` is loaded by the PM2 service, so `WORKSPACE_PATH` does not need to be duplicated in `.env`. `doctor` checks PM2, Web Chat health, and the actual workspace reported by `/api/sessions`; it exits with an error when that workspace differs from the saved setup.

In a checkout, `./bin/xangi update` first refuses uncommitted changes, detached HEAD, and a branch without an upstream, then runs `git pull --ff-only`, `npm ci`, and `npm run build`. Use `./bin/xangi update --managed` to explicitly invoke the signed managed updater from a checkout.

Managed `xangi update` verifies the signed release and artifact hash, switches current, and completes synchronously. It never automatically restarts the app or worker, and tells you to run `xangi restart` to apply the update. It also explains that you can tell xangi “restart now” in the conversation; the guidance itself does not authorize a restart. An already-current release is reported as unchanged without claiming a new update. It also prints the managed launcher’s absolute path so a checkout caller can restart the correct installation. Update requires no OS job, service/worker status inspection, or running app health probe. Older versions are retained because running processes may still reference them. Service activation, health checks, and rollback on activation failure remain exclusive to `xangi install`.

`xangi restart` targets the managed app, or only the invoking checkout’s PM2 app, plus the locally installed worker. Missing or stopped components are skipped and remain stopped. It does not control other checkout apps, other machines, or external services. Managed worker launch settings use Node and CLI paths under `app/current`, avoiding a pin to `versions/<version>`. Pairing credentials are retained.

`restart` hands off to an independent helper. macOS uses launchd. Linux/WSL2 managed restarts and running systemd workers use `systemd-run --user`. A Linux checkout with only a running PM2 app registers a uniquely named temporary helper with its existing PM2 daemon, without adding a systemd user manager requirement. Restart skips without creating a job when every target is stopped or absent. Receipts show the supervisor and selection reason. Submission failures never silently fall back; an uninspectable worker is also rejected.

The PM2 daemon manages the helper as a separate app, rather than a detached child of the target. Automatic retries are disabled and app replacement targets only the app name. The helper persists result/log and releases its lock before deleting only its own unique name. If cleanup fails, inspect the log and `pm2 delete` only that stopped helper. Avoid `pm2 save` while the helper is running. Recovery across a PM2 daemon shutdown or host reboot is outside this job's scope.

For restart, `accepted (not completed)` and exit 0 mean acceptance only. Use the printed `xangi restart status <job-id>` command (with `--managed` for managed operations) using the same installation/checkout launcher to see state and failure details. Status exits 0 for completed, 1 for failed, and 2 for accepted/running. From an external terminal, `xangi restart --wait` or `xangi restart status <job-id> --wait` waits up to five minutes and returns the final exit code. A wait timeout returns 2 without cancelling the helper. App/worker child callers must use the default receipt because restart may terminate them. TTY detection cannot establish parent ownership, so waiting is explicit. Update has no `--wait` option.

Restart final state also persists in `result.json` (`state`: `accepted`, `running`, `completed`, `failed`; `exitCode`) and `output.log`. Submission failures make the calling CLI exit nonzero; failures after acceptance produce a failed helper result. OS running state, application health, and Gateway reconnection are separate checks. Use `xangi worker status` and Gateway `remote_worker --action list`; connection status without a heartbeat is unknown.

After a successful build, checkout update tells you to run `xangi restart` to apply the update; it never invokes restart, including through the updated launcher. At unchanged HEAD it still retries dependency installation/build for recovery, reports that HEAD is unchanged and dependencies/build were refreshed, and suggests manual restart only if those changes need applying. Pull, dependency, or build failures print no success guidance. Checkout HEAD is not automatically rolled back, allowing a retry from the failed state. `xangi update --help` (or `-h`) describes these behaviors and options. App-only `service restart` and worker-only `worker restart` remain available.

`xangi --version` (`xangi -V` and `xangi version` are aliases) prints the active signed release for a managed installation, or the Git tag or commit for a checkout.

For a managed installation, `xangi uninstall` removes scheduled updates, the OS service, and the xangi application in that order. It retains the workspace, settings, tokens, and history, so rerunning the printed install command restores the application with the previous configuration. Use `xangi uninstall --purge --yes` only when settings, tokens, and history should also be removed. Without `--yes`, `--purge` exits before deleting anything. Neither mode removes the workspace.

Before deleting anything, uninstall checks the real paths of configured and registered workspaces, including historical session snapshots. If a deletion target contains a workspace, it refuses before stopping services. Move that workspace outside managed app/config/state directories first. New setup also rejects workspaces inside those directories.

Managed updates without activation defer old-version cleanup to preserve assets used by running processes. Update locks use heartbeats; a lease not refreshed for at least 60 seconds can be recovered by the next update. Legacy single-file `update.lock` files cannot prove ownership and are never removed automatically. Confirm that no updater is running before moving aside that legacy file and retrying.

In a development checkout, `./bin/xangi` starts current source through the local `tsx` installed by `npm ci`, preventing an ignored, stale `dist/` tree from surviving a `git pull`. A distribution contains no source tree and uses its bundled `dist` and Node.js runtime; it also bundles the README and user-facing documentation consumed during onboarding.

Enter Discord allowed user IDs, Discord / Slack / LINE / Telegram tokens, and optional AI-provider API keys through `xangi settings`. The temporary GUI binds only to `127.0.0.1`, uses a one-time URL plus Host validation, never returns stored values to the browser, and closes after saving. xangi atomically stores values with mode 0600 in the OS-specific config directory's `secrets.json`. Users do not need to assemble `read` or `printf` commands or paste tokens into an AI conversation. Explicit environment variables remain supported and take precedence.

GitHub Releases publish the common entry point as `install.sh`. `packaging/bootstrap.sh` detects the operating system and CPU, then selects `xangi-installer-<darwin|linux>-<arm64|x64>.sh` from the same release. For a piped invocation it passes `XANGI_INSTALL_DEFER_SETUP=1`, installs only the verified CLI, and separates AI setup plus service activation into a later `xangi setup` command. Each target installer is generated by `packaging/build-installer.mjs` and verifies xangi's Ed25519-signed manifest and artifact. It never extracts an archive before verification and stores the public key plus `releases/latest` update-manifest URL outside versioned application files before committing the verified bundle, `current`, launcher, and `~/.local/bin/xangi`. Setup or service-activation failures keep xangi installed so recovery can continue with `xangi setup` or `xangi install`. Artifact URLs stay pinned to a release version; updates verify the latest manifest signature before downloading a newer artifact. The `setup-ai-tools.sh` release asset installs and authenticates an AI coding tool independently of xangi. Interactive onboarding runs only after the user starts `xangi setup` from a normal terminal, and starts the service after setup completes. A LaunchAgent or systemd user timer then runs `xangi update` every six hours. The workspace template resolves the repository's latest commit when selected, is applied only to an empty workspace once, and is never updated, merged, or overwritten afterward.

Main options:

| Option            | Description                                                                                                                      |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `--version`, `-V` | Print the active release version or the Git tag or commit for a checkout                                                         |
| `--url`           | xangi Web Chat URL. Resolution order: `XANGI_URL`, `XANGI_CLI_URL`, `~/.config/xangi/config.json`, then `http://127.0.0.1:18888` |
| `--token`         | Even Terminal compatible API token. Falls back to `.env`, `XANGI_TOKEN`, `XANGI_EVEN_TERMINAL_TOKEN`, then config                |
| `--provider`      | Even Terminal compatibility label (`claude` / `codex`), not a direct backend selector                                            |
| `--session`       | Web session ID to attach to                                                                                                      |
| `--detach`, `-d`  | Return after sending the prompt and printing the session ID                                                                      |

`send` polls `/api/messages` and prints the final response by default. Use `--detach` only when the command should return immediately.

On startup, the CLI also reads `XANGI_ENV_PATH`, `XANGI_DIR/.env`, and the current directory's `.env`. When running from `~/xangi-dev`, you normally do not need to pass `--token` manually.

If `~/.local/bin` is not on PATH, add `export PATH="$HOME/.local/bin:$PATH"` to your shell config.

Example config:

```json
{
  "url": "http://127.0.0.1:18888",
  "token": "your-token",
  "provider": "codex",
  "sessionId": "optional-default-session"
}
```

## Chat Operations (xangi tool)

The AI performs Discord / Slack operations via the `xangi tool` CLI tool. Because it routes through xangi's built-in tool-server (HTTP API), secrets like `DISCORD_TOKEN` / `SLACK_BOT_TOKEN` are never accessible to the AI CLI.

The persistent system prompt does not embed every command example. When the AI needs current syntax, it uses `xangi tool help`, `xangi tool help <topic>`, or `xangi tool help <command>`. Topics are `discord`, `slack`, `web`, `schedule`, `models`, `trigger`, `system`, and `local`. Each platform's `/help` remains the source of truth for user-facing slash commands.

| Command                                                                          | Description                                                                                                                 |
| -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `xangi tool discord_history --channel <ID> [--count N] [--offset M]`             | Get channel history                                                                                                         |
| `xangi tool discord_message --channel <ID> --message-id <ID>`                    | Get one message without truncating its content                                                                              |
| `xangi tool web_history [--session <id>] [--count N]`                            | Web Chat current pane history (auto-resolves from `XANGI_CHANNEL_ID=web-chat:<id>`)                                         |
| `xangi tool web_status`                                                          | Get Web UI URLs, bind/port settings, and Chat/Workspace HTTP status for the running instance as JSON                        |
| `xangi tool slack_history [--channel <id>] [--count N]`                          | Slack current channel history (auto-resolves from `XANGI_CHANNEL_ID=<channel>`)                                             |
| `xangi tool discord_send --channel <ID> --message "text" [--reply-to <message-id>]` | Send a message or reply                                                                                                     |
| `xangi tool discord_channels --guild <ID>`                                       | List channels                                                                                                               |
| `xangi tool discord_search --channel <ID> --keyword "text"`                      | Search messages                                                                                                             |
| `xangi tool discord_edit --channel <ID> --message-id <ID> --content "text"`      | Edit a message                                                                                                              |
| `xangi tool discord_delete --channel <ID> --message-id <ID>`                     | Delete a message                                                                                                            |
| `xangi tool discord_thread_rename --name "title" [--channel <ID>]` | Rename a thread to the specified title; defaults to the current thread. Non-thread channels are rejected. |
| `xangi tool discord_thread_leave --user <ID> [--channel <ID>]`                   | Remove a user from a thread = drop it from that user's sidebar (defaults to the current thread when `--channel` is omitted) |
| `xangi tool media_send --channel <ID> --file /path/to/file`                      | Send a file                                                                                                                 |
| `xangi tool slack_send --channel <id> [--as bot\|user] --message "text" [--thread-ts <ts>]`       | Send a Slack message                                                                                                        |
| `xangi tool slack_channels [--types public_channel,private_channel] [--limit N]` | List Slack channels                                                                                                         |
| `xangi tool slack_search --channel <id> --keyword "text" [--count N]`            | Search Slack messages                                                                                                       |
| `xangi tool slack_edit --channel <id> [--as bot\|user] --message-ts <ts> --content "text"`        | Edit a Slack message                                                                                                        |
| `xangi tool slack_delete --channel <id> [--as bot\|user] --message-ts <ts>`                       | Delete a Slack message                                                                                                      |

On Slack, when `SLACK_REACTION_DELETE_ENABLED=true` (default) and the Slack App subscribes to the `reaction_added` event with the `reactions:read` scope, an allowed user can delete a bot message by adding a `:wastebasket:` or `:x:` reaction. Customize the reaction names with `SLACK_DELETE_REACTIONS=wastebasket,x`.

### Examples

```bash
# Get channel history
xangi tool discord_history --count 10
xangi tool discord_history --channel 1234567890 --count 10
xangi tool discord_history --channel 1234567890 --count 30 --offset 30  # scroll back
xangi tool discord_message --channel 1234567890 --message-id 111222333  # get the full message selected from history

# Send a message to another channel
xangi tool discord_send --channel 1234567890 --message "Work completed!"

# Reply to an existing message (use the original channel or thread ID)
xangi tool discord_send --channel 123456789012345678 --message "Thank you!" --reply-to 234567890123456789

# List channels
xangi tool discord_channels --guild 9876543210

# Search messages
xangi tool discord_search --channel 1234567890 --keyword "PR"

# Slack operations
xangi tool slack_send --channel C01234567 --message "Work completed!"
xangi tool slack_send --channel C01234567 --thread-ts 1719876543.000100 --message "Thread reply"
xangi tool slack_channels --types public_channel,private_channel --limit 100
xangi tool slack_search --channel C01234567 --keyword "PR" --count 15
```

`discord_send` requires `--channel`. To reply, the bot needs permission to read message history and to send messages in the target channel or thread. A missing reply target causes an error. For long messages sent in chunks, the first chunk carries the reply.

For commands where `--channel` is optional, such as history, xangi uses the current channel when the flag is omitted. When running the CLI standalone, `--channel` is required.

```bash
# Edit and delete messages
xangi tool discord_edit --channel 1234567890 --message-id 111222333 --content "updated content"
xangi tool discord_delete --channel 1234567890 --message-id 111222333

# Remove a user from a thread = drop it from that user's sidebar (omit --channel to target the current thread)
xangi tool discord_thread_leave --user 111222333
xangi tool discord_thread_leave --user 111222333 --channel 1234567890
xangi tool slack_edit --channel C01234567 --message-ts 1719876543.000100 --content "updated content"
xangi tool slack_delete --channel C01234567 --message-ts 1719876543.000100
```

Use `--as user` only for actions requested by the token owner. See [Slack setup](slack-setup.md#post-as-yourself-optional) for user OAuth configuration and limitations.

### Tool Server

`xangi tool` relays requests to the tool-server (HTTP API) running inside the xangi process.

- Port is assigned automatically by the OS (no conflicts when running multiple instances)
- xangi injects `XANGI_TOOL_SERVER` into child processes at startup
- `xangi tool` uses `XANGI_TOOL_SERVER` to resolve the connection endpoint
- If `XANGI_TOOL_SERVER` is missing, the command fails instead of guessing a target instance
- Runtime context such as the current channel ID is passed to the tool-server as `context`

Multiple instances on the same machine remain isolated because each xangi process injects its own `XANGI_TOOL_SERVER` into its child processes. External scripts must explicitly provide the endpoint of the intended instance.

## Event Trigger

You can start an agent turn from an external event (build finished, CI result, new content detected, etc.). This replaces polling (periodic schedule checks) with push (wake only when something happened), improving responsiveness and eliminating wasted turns.

### Enabling

Triggers are enabled by default for registered Discord, Slack, Telegram, Web, and LINE runners. An unset or empty `TRIGGER_ENABLED` enables them; `false` disables them. Invalid values also disable them. Configure a token in `.env` for HTTP access:

```bash
# TRIGGER_ENABLED=false                  # Disable both local and HTTP triggers
XANGI_TRIGGER_TOKEN=<long random string>   # e.g. openssl rand -hex 32
# TRIGGER_MIN_INTERVAL_MS=10000            # minimum interval per source (default: 10s)
```

The token is mandatory. If `XANGI_TRIGGER_TOKEN` is not set, all HTTP requests are rejected even with `TRIGGER_ENABLED=true` (the tool-server is exposed on the network, so accepting unauthenticated requests would allow arbitrary prompt injection).

### Firing via HTTP

```bash
curl -X POST "$XANGI_TOOL_SERVER/api/trigger" \
  -H "Authorization: Bearer $XANGI_TRIGGER_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "channel": "<channel ID>",
    "message": "docker build finished. Check the result and report.",
    "source": "docker-build"
  }'
```

- `channel` (required): channel ID where the turn runs and results are posted
- `message` (required): instruction for the agent (max 4000 chars)
- `source` (optional): identifier of the event origin (alphanumerics plus `_.:-`, max 64 chars). Used as the display label and the rate-limit key
- `platform` (optional): `discord` (default), `slack`, `telegram`, `web`, or `line`

On success it returns `202 { "ok": true, "triggerId": "trg_..." }` immediately (it does not wait for the turn to finish). Discord, Slack, and Telegram receive a `⚡ trigger: <source>` label followed by the agent response. Web accepts either `web-chat:<sessionId>` or the raw `sessionId` and appends a new turn to that Web conversation.

The returned ID can be used to query a platform-neutral execution and delivery receipt. `status` is one of `accepted`, `running`, `completed` (turn completed without a delivery reference), `delivered`, `failed`, or `interrupted` (xangi restarted before completion). Delivered receipts contain Discord / Slack / Telegram message IDs or a Web session ID in `delivery`. The latest 1,000 receipts are stored in `${DATA_DIR}/trigger-receipts.json` and remain queryable after restart.

```bash
curl "$XANGI_TOOL_SERVER/api/trigger/<triggerId>" \
  -H "Authorization: Bearer $XANGI_TRIGGER_TOKEN"
```

### Firing via xangi tool

Local scripts can also fire a trigger via `xangi tool` (no token needed; unavailable with `TRIGGER_ENABLED=false`):

```bash
xangi tool trigger --channel <channel ID> --message "Build finished. Report the result." --source build
xangi tool trigger_status --id <triggerId>
```

Only when triggers are enabled, system prompts on all supported platforms instruct the agent to persist exit status and logs, notify on both success and failure, and verify delivery. When disabled, prompts omit trigger guidance and recommend scheduled checks instead. Detailed arguments come from `xangi tool help trigger`, while each workspace remains the source of truth for its launch and verification method.

### Abuse protection

- Repeated fires from the same `source` within `TRIGGER_MIN_INTERVAL_MS` (default 10s) are rejected (`429`)
- While a turn for the same `source` is running, new fires are rejected (`409`)

## Runtime Settings

Runtime settings are saved in `${DATA_DIR}/settings.json` (default: `${WORKSPACE_PATH}/.xangi/settings.json`).

```json
{
  "discordAutoReplyChannels": {
    "123456789012345678": true
  },
  "slackAutoReplyChannels": {
    "C01234567": true
  },
  "discordCompletionNotifyChannels": {
    "123456789012345678": "mention"
  },
  "discordThreadModeChannels": {
    "123456789012345678": true
  }
}
```

| Setting                           | Description                                                                   | Default |
| --------------------------------- | ----------------------------------------------------------------------------- | ------- |
| `discordAutoReplyChannels`        | Per-channel mention-free auto-reply settings (`true` / `false`)               | none    |
| `slackAutoReplyChannels`          | Per-Slack-channel mention-free auto-reply settings (`true` / `false`)         | none    |
| `discordCompletionNotifyChannels` | Per-channel completion notification overrides (`off` / `message` / `mention`) | none    |
| `slackThreadModeChannels` | Per-Slack-channel thread reply overrides (`true` / `false`) | none |
| `discordThreadModeChannels`       | Per-channel Discord thread reply overrides (`true` / `false`)                 | none    |

### Viewing and Changing Settings

Discord, Web, and Slack generate commands, arguments, and help from a shared catalog. `/help` lists currently enabled commands.

| Command | Purpose |
| --- | --- |
| `/secret on\|off\|status` | Start, end, or inspect a secret conversation |
| `/new` / `/stop` / `/retitle` | Start, stop, or retitle a conversation |
| `/skill [name] [args]` / `/<skill-name> [args]` | List or run skills in the current conversation's Workspace |
| `/agent list\|status\|set <id>\|reset` | Inspect or change the conversation's Agent; separate from delegated `agent run` work |
| `/workspace status\|list\|use <name>\|set <name> <path>\|reset` | Inspect or change the working directory |
| `/backend status\|models\|set\|reset` | Inspect or change backend, model, and effort |
| `/schedule add\|list\|remove\|toggle` | Manage scheduled work |
| `/settings [item] [value]` | Show settings or inspect/change a specific setting |
| `/help` | Show enabled commands |
| `/autoreply <status\|on\|off\|default>` | Discord/Slack mention-free replies, when enabled |
| `/threadmode <status\|on\|off\|default>` | Discord/Slack thread replies, when enabled |

Manage notifications, reply suggestions, bot responses and Local LLM mode and effort with `/settings`. Examples: Discord `/settings item:notify value:mention`, Web `/settings llmmode chat`. Items are `notify`, `replysuggestions`, `respondtobots`, `llmmode`, and `llmeffort`; omit the value for status or use `default` to reset. Notifications apply to the selected Discord channel, reply suggestions apply globally, bot responses apply to Discord globally, and Local LLM options apply to the current conversation/channel. The settings screen also allows channel-specific changes. View and edit Teams in Web settings.

`/models` becomes `/backend models [type]`. Discord and Web share `/secret on|off|status`; `/restart` is no longer listed. Use the administrative CLI for restarting and the running-task button for extending time. The secret feature and stored settings are retained.

Switching a Web Agent or Workspace creates a new conversation and keeps the old one intact. Switching is rejected while running. An assigned Agent owns its Workspace; use `/agent reset` before choosing an independent Workspace. `/new` retains the current Agent, Workspace, and backend override. Discord Workspace bindings still take effect on the next `/new`.

Skill discovery and execution use the current conversation's Workspace. Direct names normalize to lowercase ASCII letters, digits, and hyphens. Reserved or ambiguous names remain available through `/skill`. Discord collects skills from registered Workspaces at startup and registers direct commands up to its command limit. Newly added or omitted skills remain available through `/skill`.

In the Web UI, use the `/` button in the composer to open the picker and select a skill. You can click Run with optional arguments left blank. For a linked Discord or Slack conversation, the picker shows skills from that conversation's Workspace. Running a skill keeps the same conversation and delivers the input and result to the original chat.

Slack accepts the same shared catalog as Discord, except `/retitle` because Slack has no independent thread title. Its 12 commands include `/autoreply` and `/threadmode`, which immediately affect Slack reply routing. Native commands require Slack App registrations: remove `/models`, `/restart`, and `/delete` and follow the [Slack setup list](slack-setup.md). Without registrations, ordinary mentions and natural-language requests remain available. Existing Telegram and LINE commands are unchanged.

### Backend Dynamic Switching

You can switch the backend, model, and effort level per channel.

| Command                                          | Description                               |
| ------------------------------------------------ | ----------------------------------------- |
| `/backend status`                                  | Show the current backend and model        |
| `/backend set claude-code`                       | Switch to Claude Code                     |
| `/backend set cursor`                            | Switch to Cursor CLI                      |
| `/backend set grok`                              | Switch to Grok CLI                        |
| `/backend set local-llm --model nemotron-3-nano` | Switch to Local LLM with a specific model |
| `/backend set claude-code --effort high`         | Switch with a specific effort level       |
| `/backend set codex --effort max`                | Run Codex with max effort                 |
| `/backend set grok --effort max`                 | Run Grok with max effort                  |
| `/backend set antigravity --effort high`         | Run Antigravity with high effort          |
| `/backend set github-copilot --effort high`      | Run GitHub Copilot CLI with high effort   |
| `/backend reset`                                 | Reset to the default (.env settings)      |
| `/backend status scope:global`                     | Show the process-wide backend/model/effort default |
| `/backend set codex model:gpt-5.6-sol effort:medium scope:global` | Change the process-wide default for subsequent turns |
| `/backend reset scope:global`                    | Clear the explicit process-wide model and effort |

Switching always starts a new session (conversation history is not carried over).
It is available on both Discord and Slack. For Slack, register `/backend` in the app settings
with the Usage Hint `status|set <backend> [--model <model>] [--effort <effort>] [--scope channel|global]|reset`.
The setting is persisted in `CHANNEL_OVERRIDES` by channel ID and applies to threads in that
channel from the next message without restarting xangi.
`scope:global` (`--scope global` on Slack) updates `AGENT_BACKEND` / `AGENT_MODEL` / `AGENT_EFFORT` and the live default runner together. An effort is saved only when the selected model supports it. Active turns finish on their previous runner; subsequent turns use the new default. Explicit channel overrides remain unchanged.

**Codex and Claude Code accounts**

In Web Settings, open Connections and API keys → AI accounts. Check the login identifier or rename a display label, including the default login. Renaming preserves the ID and existing channel selections.

To add an account, enter an ID, run the displayed command as the OS user running xangi, then check the identifier. Keep credentials out of the Web form. The new option is available immediately in Web Chat. Restart xangi once to register the first account selector on Discord.

Use Change registration ID for a registered login. Its directory, display label, conversations and channel bindings are preserved. Earlier IDs can be restored but cannot be assigned to another login on the same service. For `default`, only the label can be changed.

Web settings require a writable `.env`. Profiles use `XANGI_ACCOUNTS`, labels use `XANGI_ACCOUNT_LABELS`, and new directories are created under `~/.xangi-accounts/`.

For manual registration, as the OS user running xangi, create private directories for each login. For Codex, set `cli_auth_credentials_store = "file"` in each directory's `config.toml` and protect the credential files. You can add a Claude Code login even with `CLAUDE_CODE_BARE=true`. The default login keeps API-key authentication. Both one-shot and persistent runs for named accounts use their own `CLAUDE_CONFIG_DIR` without `--bare` or the default `ANTHROPIC_API_KEY`.

For SSH or headless Codex login, open the displayed URL on another device and enter the code. Enable device code login in ChatGPT security settings if needed. If you have a local browser, you can omit `--device-auth` and keep the same `CODEX_HOME`.

```sh
CODEX_HOME=/srv/ai/codex-01 codex login --device-auth
CLAUDE_CONFIG_DIR=/srv/ai/claude-01 claude auth login
```

Load the following line from the instance's `.env` at startup. Register up to 24 profiles with absolute paths and names of 1–32 letters, numbers, hyphens or underscores. The name `default` is reserved.

```dotenv
XANGI_ACCOUNTS=[{"backend":"codex","id":"A","home":"/srv/ai/codex-01"},{"backend":"claude-code","id":"A","home":"/srv/ai/claude-01"}]
```

- Use `/backend set type:codex account:A` on Discord for the channel and its threads. In Web Chat use `/backend set claude-code --account=A` per conversation. Global settings and the default agent do not support this selector.
- To configure a custom agent, edit it under Settings → Agents, select Codex or Claude Code, and save the AI account. New conversations use the selection. Dedicated bots load Web edits after xangi restarts.
- In the assigned Discord work channel, run `/backend set type:codex account:A` to update the agent itself. This also works through its dedicated bot and applies on the next turn. Existing Project and secret conversations keep their original settings.
- Omitting the name keeps the selection on the same backend. Choose `account:default` to return to the default login. Specify the name again when changing backends. Missing profiles block execution. There is no automatic failover.
- Settings → AI accounts lists the default and registered Codex and Claude Code logins. Refresh to check the CLI login again. Email addresses appear by default here, in Monitor usage, and in private Discord `/backend status` replies. Choose “Hide email addresses” to show identifiers instead on shared screens. Existing replies remain unchanged.
- Refresh the channel list from channel settings or the agent editor's work channel section without changing existing bindings.
- `/backend status` shows the name and the first 12 hex characters of SHA-256 of the lowercased login email when available. Accounts sharing an email produce the same identifier. After checking the login, optionally add `"fingerprint":"<12 hex digits>"` to the profile to block execution if the identifier changes or cannot be read. Without this field xangi only selects the directory.
- Monitor shows usage and remaining capacity by profile. Unavailable readings are marked separately.
- Profile names and usage are visible on shared screens. Anyone allowed to switch backends can select registered profiles. Provider sessions are separated by profile, but history, files and tool permissions can still be shared. Use separate environments for isolation.

Discord and Web use `/backend models [type]`; Slack also uses `/backend models [type]`; Telegram and LINE retain `/models [backend]`. Without an argument it checks every backend in `ALLOWED_BACKENDS`; with an argument it checks only that backend. It is read-only and does not change the current backend or model.

Model discovery dynamically reads the models available to the current account from each CLI's official discovery interface. It uses Codex `app-server model/list`, `cursor-agent models`, `grok models`, `opencode models`, and Agy 1.1.12 or later `agy --output-format json models`. If an older Agy explicitly rejects `--output-format`, xangi falls back to `agy models` and accepts both tab-delimited and legacy one-column output. Local LLM discovery uses Ollama `/api/tags` or the OpenAI-compatible `/v1/models` endpoint. Claude Code reads model choices from the `stream-json` initialization response without sending a prompt. When a description starts with the model name and version, Web and Discord show both. For example, choosing `Opus 5.6 (opus)` passes `opus` and does not pin the version. Other versions are selectable when the CLI lists them separately. Discovery failures do not add hard-coded choices.

In the Web slash-command palette, selecting a backend for `/backend set` loads model choices from the same dynamic discovery result. Selecting a model then shows the effort choices supported by that backend/model combination. Web Project settings use the same model and effort discovery.

Discord `/backend set` also displays model and effort as autocomplete choices. Model choices use the selected backend's dynamic discovery result; effort choices include only values supported by both the selected backend and model.

When a user asks about model availability in natural language, the system prompt also instructs the agent to measure it first through this read-only command:

```bash
xangi tool models --backend codex
xangi tool models --backend codex --use gpt-5.4 --effort high
```

Use `status` to check settings and `list` to see registered entries. View Team details in Web settings or with `xangi team show`.

For natural-language setting changes, the agent uses `runtime_settings` rather than executing an arbitrary slash-command string. It accepts structured and validated `status` / `set` / `reset` actions for `backend`, `llmmode`, `autoreply`, `notify`, `threadmode`, `replysuggestions`, and `respondtobots`, then writes through the same persistence path as the native commands. In a Discord thread, pass the parent channel ID via `--channel`.

```bash
xangi tool runtime_settings --name autoreply --action set --value on
xangi tool runtime_settings --name backend --action set --backend codex --model gpt-5.4 --effort high
xangi tool runtime_settings --name backend --action set --backend codex --model gpt-5.6-sol --effort medium --scope global
xangi tool runtime_settings --name llmmode --action set --value chat
```

Lifecycle and arbitrary-execution commands such as `/restart`, `/stop`, `/new`, `/schedule`, and `/skill` are intentionally excluded. After changing the backend, model, or effort, the next turn does not reuse a provider session created under the previous configuration.

#### Restricting via Environment Variables

```bash
# Allowed backends for switching (if unset, all backends are allowed)
ALLOWED_BACKENDS=claude-code,codex,cursor,grok,antigravity,github-copilot,opencode,local-llm

# Per-channel backend overrides (JSON)
CHANNEL_OVERRIDES={"channelId":{"backend":"local-llm","model":"nemotron-3-nano"}}
```

#### Persistence

Settings changed with `/backend set` are automatically saved to `CHANNEL_OVERRIDES` in `.env` and persist across restarts.
Inside Discord threads, `/backend`, `/llmmode`, and `/llmeffort` read and write the parent channel's `CHANNEL_OVERRIDES`. Conversation sessions and run locks remain isolated by thread ID; only backend/model settings inherit from the parent channel.

In a Docker environment, `.env` lives outside the container and cannot be modified by the AI (Claude Code, etc.).

### Per-channel workspaces

On Discord, `/workspace status` also shows the selected agent and its workspace path. The current session refers only to the channel or thread where the command is invoked. An unassigned session in the parent channel does not mean that its threads have no workspace; check each thread for its session path.

In Settings → Channels, select a Discord or Slack channel and save a registered workspace. Choose “既定のワークスペースを継承” to clear the channel override. With no Agent assigned, changes apply after the next `/new`. With an Agent assigned, the channel setting updates the Agent’s workspace and applies from the next normal turn in the channel and its threads.

Discord and Slack can select a working directory per channel. Threads inherit the parent channel binding. A turn in progress keeps the workspace selected when it started.

| Command                                 | Description                                            |
| --------------------------------------- | ------------------------------------------------------ |
| `/workspace status`                       | Show the channel binding and current session workspace (including paths on Discord) |
| `/workspace list`                       | List registered workspaces                             |
| `/workspace set <name> <absolute-path>` | Register an absolute path and bind it to the channel   |
| `/workspace use <name>`                 | Bind an existing workspace to the channel              |
| `/workspace reset`                      | Return to the startup `WORKSPACE_PATH`                  |

Discord exposes the arguments as slash-command fields. The `name` field of `/workspace use` suggests up to 25 registered names (including `default`), filtered by the text you enter. Names longer than 100 characters are omitted from suggestions; enter them manually. For new registrations with `/workspace set`, enter the name and absolute path directly. Add a `/workspace` Slash Command to the Slack App configuration as well. Any existing absolute path accessible to the xangi process can be registered. Paths are canonicalized and the xangi state directory is rejected. Docker can switch only to container paths that were mounted in advance; an unmounted host path is not accessible.

In the Web UI, use the Workspace section in Settings to register an existing absolute path accessible to the xangi process. On the Settings screen, you can enter a path or use `Browse…` to choose a directory on the machine running xangi. It cannot select a local directory on the device running the browser. Unregistering removes only the registry entry and never deletes its directory or files. The default workspace and any workspace referenced by a Project, an existing conversation, or a Discord, Slack, or other channel binding cannot be unregistered.

Agents select a registered workspace. Both new conversations and delegated tasks use the selected agent’s workspace. Changing the agent workspace affects subsequent execution. The Workspace browser and editor resolve paths relative to the conversation’s agent workspace.

#### effort Option

Effort choices are the intersection of the backend CLI range and any discovered model-specific metadata. Codex uses app-server `supportedReasoningEfforts`, GitHub Copilot uses the same metadata from its official SDK, OpenCode uses the variants returned by `models --verbose`, and Grok uses the CLI-generated model cache. When a Cursor or Antigravity model ID already includes `low`, `medium`, `high`, `xhigh`, `max`, or another standard effort, xangi offers only that value and does not send a duplicate CLI override. Cursor `auto` cannot have an effort. Claude Code uses `supportedEffortLevels` from initialization and hides effort choices for models with `supportsEffort: false`.

When model-specific metadata is unavailable, xangi falls back to the backend range. Codex supports `low`, `medium`, `high`, `xhigh`, `max`, and `ultra`; OpenCode and Cursor use the superset `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, and `max`; Grok and GitHub Copilot use `low`, `medium`, `high`, `xhigh`, and `max`; and Antigravity uses `low`, `medium`, and `high`. OpenCode variant names depend on the model, provider, and user configuration, so models with verbose metadata expose only standard effort names that actually exist. Local LLM reasoning effort is separate from CLI backend effort and is configured with `/llmeffort`; xangi sends it as the top-level OpenAI-compatible `reasoning_effort` field. Supported values are `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, and `max`, and the selected endpoint must implement the value. `default` removes the channel override and falls back to `LOCAL_LLM_REASONING_EFFORT` or the provider default. Because Claude Code persistent mode requires a process restart, switching resets the session.

## Autonomous AI Operations

### Configuration Changes (Local Execution Only)

The AI can edit the `.env` file to change settings:

```
"Please respond in this channel too"
→ AI saves the equivalent `/autoreply` setting to `settings.json`
```

Use `/autoreply mode:on|off|default|status` to inspect or configure mention-free auto-reply for this channel while the bot is running (no restart needed, persisted to `settings.json`). `default` removes the channel setting and falls back to OFF normally, or to the parent channel value inside a thread.
When run inside a thread, it targets that thread instead of the parent channel. A thread without its own setting inherits the parent channel value, so you can keep a channel OFF while turning a single thread ON, or the other way around.
To disable this command, set `ALLOW_AUTOREPLY_COMMAND=false` in `.env` (default: enabled).

Use `/threadmode mode:on|off|default|status` to inspect or toggle this channel's Discord per-message thread reply mode while the bot is running (no restart needed, persisted to `settings.json`). `default` removes the channel override and falls back to the global `DISCORD_REPLY_IN_THREAD` default.
For messages received inside an existing Discord thread, xangi automatically injects the thread starter message as `🧵 スレッド元`. This keeps the original parent-channel starter message available even when thread-local history does not include it.
Thread prompts always include both the parent channel name/ID and thread name/ID, allowing the agent to distinguish and target either destination without another lookup.
Inside Discord threads, `/notify`, `/threadmode`, and channel topic injection target the parent channel settings. `/autoreply` is configured per thread and falls back to the parent channel value only when the thread has no setting of its own.
To disable this command, set `ALLOW_THREAD_MODE_COMMAND=false` in `.env` (default: enabled).

Use `/notify` to configure separate completion notifications for long Discord turns per channel. `DISCORD_COMPLETION_NOTIFY` is the startup default, while channel overrides are stored in `settings.json`. This applies only to normal Discord message turns; scheduler-triggered turns do not send completion notifications.

Every platform uses the same `✅ 完了（⏱ 1分01秒）` completion display. Elapsed time can be hidden in settings. Normal LINE and Telegram turns use a 10-second default threshold, Discord and Slack keep their platform thresholds, and Web and scheduled runs show the value with each result.

### Responding to Other Bots (A/B Comparison)

By default, messages from other bots are ignored. Set the whitelist in `RESPOND_TO_BOTS` and toggle the feature with `RESPOND_TO_BOTS_ENABLED` or the `/respondtobots` command.

```
# Whitelist (preset)
RESPOND_TO_BOTS=*                       # all bots
RESPOND_TO_BOTS=1469919453155164160     # specific bot only

# Feature ON/OFF
RESPOND_TO_BOTS_ENABLED=true            # ON
RESPOND_TO_BOTS_ENABLED=false           # OFF (default)

# Consecutive-reply cap (default 3, 0 to disable)
RESPOND_TO_BOTS_MAX_CONSECUTIVE=3
```

The bot's own ID is always excluded (infinite-loop prevention). Messages from allowed bots bypass the `DISCORD_ALLOWED_USER` check.

Consecutive replies to the same bot are capped at `RESPOND_TO_BOTS_MAX_CONSECUTIVE` (default 3). The counter resets when a human or a different bot posts. This is a safety net against runaway bot-to-bot loops.

`/respondtobots` toggles the feature ON/OFF dynamically and persists to `.env`. To disable this command, set `ALLOW_RESPOND_TO_BOTS_COMMAND=false` in `.env` (default: enabled).

Use case: run multiple xangi instances (e.g. xangi-prod=Claude / xangi-dev=Local LLM) in the same channel and compare their responses to the same prompt side-by-side.

#### Constraints / Known Limitations

- Responding to bot messages still requires the normal gate: **mention / DM / channel enabled via `/autoreply`**. Whitelisting a bot via `RESPOND_TO_BOTS` does not make it reply across all channels. To test bot-to-bot replies, enable `/autoreply` in the test channel.
- `xangi tool discord_send` leaves `allowed_mentions.parse` empty to suppress mentions in the message body and also suppresses the reply's author mention. As a result, mentions (`<@user_id>` / `<@&role_id>` / `@everyone`) embedded in messages sent via `xangi tool` are _not_ parsed into `message.mentions` on the receiving side (Discord-spec behaviour). Mention-based triggers from another bot using `xangi tool discord_send` will therefore not fire.
- Lifting that mention suppression would require an opt-in flag on `xangi tool discord_send` (out of scope of this feature).

### Message Split Separator

When the AI's response text contains `\n===\n` (i.e. `===` surrounded by newlines), the response is split and sent as separate messages. This works not only for scheduler-triggered responses but also for direct Discord and Slack messages. It is useful when you want to generate multiple independent posts from a single LLM response.

```
Post explanation 1
> Post content...

===
Post explanation 2
> Post content...
```

The above response is sent as two separate messages to Discord or Slack. When action buttons are enabled, they appear only on the final message.

### Restart Mechanism

`xangi service start|stop|restart|status` and `xangi service autostart enable|disable` have the same actions in managed and checkout installations. Managed installations control the OS service, while checkouts control PM2. `stop` temporarily stops the service without removing an existing automatic-start registration, and `start` runs it again. `autostart enable` registers startup after login or reboot, while `autostart disable` removes that registration without stopping the currently running xangi process. `xangi install` and `service start` never enable it implicitly. In a checkout, the target is the process named by `XANGI_PROCESS_NAME` in that clone's `.env`.

`xangi service restart` and `xangi tool system_restart` use the new CLI to validate the production Web Project state read-only before requesting a restart. If an unavailable backend or another incompatible state would cause a problem after restart, the command blocks the restart without modifying the state file. At startup, one invalid Project is isolated instead: unavailable backend/model/effort settings are disabled and the remaining Projects and xangi continue starting.

`/restart` and `xangi tool system_restart` are low-level operations that ask the running xangi process to gracefully shut down. The external supervisor, such as Docker, pm2, or systemd, is responsible for starting xangi again.

To restart only the app handling the current conversation, call `xangi tool system_restart` directly. To restart both the app and local worker, use `xangi restart`. A successful response means that the restart request was accepted; confirm completion from the new process status, start time, and startup log. To operate a different clone, run that clone's `./bin/xangi service restart` directly and wait for completion.

A dedicated Bot's `system_restart` requests a restart of its main instance over the existing parent-child IPC channel. The child's own restart permission remains disabled; the parent checks its own `XANGI_SELF_LIFECYCLE` permission and persisted state before accepting. Restarting the parent temporarily disconnects its dedicated Bots too. The response confirms acceptance, not recovery. An IPC disconnect or timeout reports an unknown outcome and asks for a status check without retrying automatically. For PM2 checkouts, `service start/restart` deletes and recreates an existing registration, so it refuses to replace the caller itself or an ancestor process before deleting anything. It also stops if target PIDs or caller ancestry cannot be verified. Calls from an independent administrator terminal and the independent job used by `xangi restart` remain supported.

Self restart permission is configured by the administrator in `.env` with `XANGI_SELF_LIFECYCLE`. It is not a runtime setting that the AI changes. Shutdown cannot be guaranteed from inside xangi itself, so stopping xangi is handled by the external lifecycle manager such as Docker, pm2, or systemd.

```mermaid
flowchart TD
  User[User or AI] --> Service[xangi service]
  Service --> Supervisor[Docker / pm2 / systemd]
  User --> Cmd[system_restart or /restart]
  Cmd --> Gate{XANGI_SELF_LIFECYCLE}
  Gate -->|off| Deny[Deny]
  Gate -->|restart-only| Graceful[Graceful shutdown]
  Graceful --> Supervisor
  Supervisor --> Start[Start xangi again]
```

- `off`: deny xangi-initiated restart
- `restart-only`: allow xangi-initiated restart only
- Self shutdown is handled by the external supervisor / lifecycle manager, not by xangi itself
- **Docker**: Automatically recovers with `restart: always`
- **Local**: Requires a process manager like pm2
- Changing `.env` requires restarting the xangi process

```bash
# Example with pm2
./bin/xangi service start
./bin/xangi service status
./bin/xangi service restart
./bin/xangi service stop
```

To start xangi automatically after login or an OS reboot, explicitly run the following once. Use `xangi` for a managed installation or the target clone's `./bin/xangi` for a checkout:

```bash
xangi service start
xangi service autostart enable
```

Run `xangi service autostart disable` to remove automatic startup. In managed installations this only adds or removes the macOS LaunchAgent or Linux systemd user-service startup registration. In checkouts, enabling runs `pm2 save` and `pm2 startup`, while disabling runs `pm2 unstartup`. If PM2 prints a `sudo ...` command, run it once.

When running multiple clones, run `./bin/xangi service ...` from the target clone. If you want commands on PATH, prefer named symlinks such as `xangi-dev` / `xangi-prod` instead of one generic `xangi` symlink.

```bash
ln -sf /home/user/xangi-dev/bin/xangi ~/.local/bin/xangi-dev
ln -sf /home/user/xangi-prod/bin/xangi ~/.local/bin/xangi-prod

xangi-dev service status
xangi-prod service restart
```

`--dir <xangi-dir>` is an escape hatch for controlling another clone from a PATH-level `xangi`. For day-to-day operations, use the target clone's `./bin/xangi` or a named symlink.

`ecosystem.config.cjs` is a PM2 app definition file. It uses `.env`'s `XANGI_PROCESS_NAME` as the PM2 process name, falling back to `XANGI_INSTANCE_ID` and then the directory name. It also defines the script and `node --env-file=.env` arguments. `./bin/xangi service start` uses this config to ask PM2 to start xangi. The `.cjs` extension keeps the PM2 config in CommonJS (`module.exports`) even though this package uses ESM (`"type": "module"`).

### Changing Environment Variables with pm2

Checkout `service start/restart` reads the target clone's `.env`, without inheriting application settings, tokens, or unset settings from the caller. Only host facilities such as PATH, HOME, locale, PM2_HOME, XDG directories, proxies, and CA certificates are inherited. Move application settings previously supplied via shell `export` into the target `.env`. An explicit `--dir` selects a checkout even from a managed installation. Without it, the CLI uses its own checkout rather than the caller's `XANGI_DIR`. Process names resolve from `--name`, the target `.env`'s `XANGI_PROCESS_NAME`, `XANGI_INSTANCE_ID`, then the directory name.

`service start/restart` recreates the PM2 registration, removing previously injected values and settings deleted from `.env`. The autostart snapshot is separate: if autostart is already configured, refresh it with `pm2 save` after recovery. Resurrecting an old dump restores its old environment. Direct `pm2 start/restart` and `--update-env` bypass this isolation; use `xangi service` for startup and configuration changes.

xangi loads environment variables via `node --env-file=.env`. To change environment variables, **edit the `.env` file and then run `./bin/xangi service restart`**.

```bash
# Correct method: edit .env then restart
vim .env  # Add TIMEOUT_MS=60000
./bin/xangi service restart
```

> **Warning: Do not use `pm2 restart --update-env`!**
> `--update-env` saves all shell environment variables to pm2. If you're running multiple xangi instances, another instance's `DISCORD_TOKEN` etc. may leak in, causing dual login with the same bot token.
> `node --env-file=.env` does not overwrite existing variables. Even when the application reloads `.env`, settings absent from that file remain inherited and can enable another instance's features.

## Docker Deployment

Run in a container-isolated environment. Three containers are available:

| Container   | Dockerfile       | Purpose                                                                     |
| ----------- | ---------------- | --------------------------------------------------------------------------- |
| `xangi`     | `Dockerfile`     | Lightweight (Claude Code / Codex / Cursor CLI / Grok CLI / Antigravity CLI) |
| `xangi-max` | `Dockerfile.max` | Full version (uv + Python support, for Local LLM)                           |
| `xangi-gpu` | `Dockerfile.gpu` | GPU version (CUDA + PyTorch, for image generation / audio processing)       |

### Claude Code Backend

```bash
docker compose up xangi -d --build

# Claude Code authentication
docker compose exec xangi claude
```

`docker-compose.yml` sets `restart: unless-stopped`. Unless you explicitly stop the service with `docker compose stop` / `docker compose down`, the xangi container will be restored when the Docker daemon starts. To start xangi after an OS reboot, enable auto-start for the Docker daemon on the host.

To run Claude Code with Anthropic API-key billing, set `ANTHROPIC_API_KEY` in `.env`.
This value is passed only to the Claude Code child process and is not part of the general safe environment whitelist.
For the default Claude Code login, set `CLAUDE_CODE_BARE=true` when you want to force API-key auth instead of OAuth/keychain auth.
Set `CLAUDE_CODE_MAX_BUDGET_USD` to cap API spend for each Claude Code print-mode run.

```env
AGENT_BACKEND=claude-code
ANTHROPIC_API_KEY=sk-ant-...
CLAUDE_CODE_BARE=true
CLAUDE_CODE_MAX_BUDGET_USD=0.25
```

### Local LLM Backend (Ollama)

An Ollama container is included, so there's no need to install Ollama on the host.

```bash
# Configure .env
AGENT_BACKEND=local-llm
LOCAL_LLM_MODEL=nemotron-3-nano

# Start (ollama + xangi-max)
docker compose up ollama xangi-max -d --build
```

### GPU Version (CUDA + Python + PyTorch)

PyTorch (CUDA-enabled) is available and also works on DGX Spark (ARM64).

```bash
# Start (xangi-gpu + ollama)
docker compose up xangi-gpu -d --build

# Claude Code authentication
docker compose exec xangi-gpu claude

# Verify GPU
docker compose exec xangi-gpu python3 -c "import torch; print(torch.cuda.is_available())"
```

> **Tip**: `xangi-gpu` is a superset of `xangi-max`. Use this when you need skills that require GPU/PyTorch (speech transcription, image generation, etc.).

### Docker Operations

```bash
# Stop
docker compose down

# Restart (e.g. after .env changes)
docker compose up xangi-max -d --force-recreate

# Check logs
docker compose logs -f xangi-max
```

`docker compose down` explicitly stops and removes the container, so it will not come back until you run `docker compose up ... -d` again. If you only want to pause it, use `docker compose stop`; resume with `docker compose start`.

### Workspace Mounting

| Environment | Variable          | Description                                                  |
| ----------- | ----------------- | ------------------------------------------------------------ |
| Local       | `WORKSPACE_PATH`  | Path used directly by the agent                              |
| Docker      | `XANGI_WORKSPACE` | Host-side path (mapped to `/workspace` inside the container) |

For Docker deployment, set `XANGI_WORKSPACE` in `.env`:

```bash
XANGI_WORKSPACE=/home/user/my-workspace
```

> **Warning: Do not use `WORKSPACE_PATH`.** It may conflict with host shell environment variables.

### Security

- Containers do **not have direct access** to the host network
- The Ollama container is isolated within the same docker network
- Environment variables passed to the AI agent are restricted via a whitelist (e.g. `DISCORD_TOKEN` is not accessible)

## Extension Integration

Extension registration, lifecycle, and authentication belong to a xangi instance. Workspaces and agents under the same xangi use its shared extensions. When `XANGI_TOOL_SERVER` is present, `extension link / list / unlink` target the same parent xangi as `start / status`; they never read or write the calling workspace registry. For dedicated Discord and Slack bots, the child process's tool server forwards extension commands, including registry, lifecycle, and API requests, to the parent process. Relative manifest paths are resolved against the caller's current directory. Connection or operation failures never fall back to a local registry.

Without `XANGI_TOOL_SERVER`, shell `link / list / unlink` retain local registry access for offline setup. The path is selected from `XANGI_EXTENSIONS_FILE`, `DATA_DIR/extensions.json`, `WORKSPACE_PATH/.xangi/extensions.json`, then the OS default configuration location. Use the tool server supplied by the parent to manage a running instance. No existing registry or extension data needs moving. Extension startup continues to use the parent xangi's default workspace. Data scope, such as search roots or task storage, follows each extension's configuration; it does not automatically switch to the calling workspace.

Use `extension create` to obtain the bundled AI development guide and separate template publication target (or local path in a dev checkout). The current conversational AI reads it and selects UI, device ingress, and AI execution features as needed. The command itself creates neither files nor conversations. See the [development guide](extension-development.md#development-command-entry-point).

To build an extension, read the [extension development guide](extension-development.md) for design principles, development with AI, current contracts, and compatibility. This section covers operation and usage.

Extension browser UIs, HTTP APIs, WebSockets and SSE can share the host Web UI port. The entry is `/api/extensions/<id>/ui`; service requests use `/api/extensions/<id>/service/`. Bind internal services to automatically allocated loopback ports and use relative asset/API/WebSocket URLs. Existing single-HTML UIs remain supported. A separate app can return `location.replace(new URL('./service/', location.href).href)` from its declared UI entry and serve the app at its service root.

The proxy supports GET/HEAD/POST/PUT/PATCH/DELETE, binary request bodies up to 32 MiB, and streamed responses. Response headers have a 30-second deadline and WebSocket handshakes have a 10-second deadline; SSE duration is unlimited. The browser origin is checked before the host supplies the extension bearer token. Host credentials and identity headers are not forwarded. Cookies are namespaced and scoped per extension, and same-upstream redirects are rewritten under the service path; redirects to another origin are rejected. WebSockets require a same-host Origin. Restrict host access to intended users. Microphone and screen capture still require HTTPS or localhost on the host; device and external inference/voice connections remain separate.


Add and manage external extensions from Extensions in the Web UI. Expand `GitHubリポジトリから追加` to enter a public repository URL. Installation, configuration, stored data, standalone UI, and update instructions remain canonical in each extension repository instead of being duplicated in xangi documentation.

`xangi extension restart --help` (or `-h`) prints help without taking action. `start`, `stop`, and `restart` require an extension ID. Use explicit `--all` only when every linked extension should be affected (for example, `xangi extension restart xangi-search` or `xangi extension restart --all`). The same guard applies to `xangi tool extension_runtime`.

Managed extension status reports `running`, `healthy`, and `ready` separately. `running` means the child process is alive, `healthy` means its health endpoint returned 2xx, and `ready` means that 2xx payload did not explicitly contain `ready: false`. Legacy extensions that omit `ready` are treated as ready. If the initial health probe times out, returns non-2xx, or reports `ready: false` during a cold start, xangi keeps the validated child running so later `status` / `doctor` calls can observe recovery. `doctor` does not succeed until the extension is ready.

Every managed child receives the parent xangi `XANGI_EXTENSION_INSTANCE_ID`. When Web Chat is enabled it also receives `XANGI_EXTENSION_HOST_URL`, and when event delivery is enabled it receives `XANGI_EXTENSION_EVENTS_URL`. Event-consuming extensions can therefore connect to the current instance without guessing its port or bind host. URLs for unavailable endpoints are omitted. These values are parent-owned runtime context, not user-configurable `.env` settings.

xangi-search, xangi-stackchan, xangi-even-g2, xangi-avatar, xangi-terminal, and xangi-dots are visible in the official catalog on a first run. Listing the entry does not fetch or execute its repository; after Add is selected, xangi pins and validates the public repository and starts a dedicated setup conversation. Users may still enter any public GitHub repository URL or configure trusted local development manifests.

Open Community extensions to see GitHub repositories and links to their approved commits. Start setup checks the repository, extension ID, and commit against the fixed public catalog and downloads that exact commit. xangi opens the setup conversation after verifying the manifest ID. The official catalog and manual repository entry remain available if the community catalog cannot be loaded.

An extension linked earlier through the CLI or deployment tooling still shows Setup while it is available. Selecting it opens the dedicated conversation from the repository setup document without stopping or reinstalling the extension. When the setup document contains a setting, workspace change, or optional feature that requires approval, the LLM presents the material difference, impact, and choices instead of deferring them to a generic recommendation or future request. It does not make the change before approval or report setup as complete while a choice remains pending. After setup, status, and doctor checks succeed, the LLM reads the extension README and relevant signals from the current workspace README, AGENTS.md, and top-level directory structure. It then proposes two or three uses matched to the user's goals and existing workflow. Each proposal includes why it fits, the first request or action to try, and the expected result. Recommendations alone do not modify the workspace or settings, and automation, external sending, or scheduled execution still requires separate confirmation.

Selecting Remove on the Extensions page opens a dedicated `Remove: <displayName>` conversation instead of stopping and unlinking immediately. The LLM reads the repository setup document and README, then inspects the current workspace for extension-specific hooks, skills, `AGENTS.md` rules, schedules, and other settings. Before changing anything, it presents the exact paths or IDs, what would be removed or retained, and the impact. The user chooses whether to remove confirmed workspace integrations or retain workspace changes and only stop and unlink the extension. Only after approval does the LLM apply a minimal workspace diff and invoke a fixed tool owned by the current xangi parent process. The tool stops and unlinks the extension, verifies the registry and runtime state, and returns completion, hook reload timing, and restart requirements without using an arbitrary CLI from `PATH`. Downloaded source, extension-owned data, indexes, settings, and facts remain in place during a normal removal; a full purge requires a separate explicit confirmation. The low-level `DELETE /api/extensions/:id` remains available for automation and compatibility and only stops and unlinks.

Extensions added from a public GitHub repository show Check for updates when their manifest declares `update.prepare`. For extensions added from the official list or by URL, the check resolves the latest default-branch commit. For extensions added from the community catalog, it checks the currently listed commit. When the target differs from the installed commit, xangi opens a dedicated `Update: <displayName>` conversation. The conversation explains the installed and target commits, then invokes a fixed update tool owned by the xangi parent process. The tool revalidates the target commit, stops the extension, swaps the source, runs its update preparation, relinks, starts, and runs `doctor`. On failure it restores the previous source and, if the extension was running before the update, restarts and doctors that version. Added permissions or capabilities and changed entrypoints, agent backends, UI mappings, or update preparation commands require an additional explicit approval. After a successful update, the same conversation has the LLM compare the updated setup document and bundled skills with same-name workspace skills and related `AGENTS.md` rules. It proposes changes only for material API or workflow differences and includes the reason, target paths, and summary. Approval of the extension update does not authorize workspace edits, so skills and `AGENTS.md` remain unchanged until separately approved. Local manifests have no managed repository target and are therefore excluded; background automatic updates are also out of scope.

Update preparation declares a program and arguments separately instead of a shell command string. xangi runs it without a shell, using the new source's final directory as the working directory.

```json
{
  "update": {
    "prepare": {
      "command": "uv",
      "args": ["sync", "--frozen", "--extra", "vector"]
    }
  }
}
```

- xangi-search: [README](https://github.com/karaage0703/xangi-search/blob/main/README.md) / [Setup](https://github.com/karaage0703/xangi-search/blob/main/XANGI_SETUP.en.md)

See [.env.example](../../.env.example) only for settings owned by xangi itself.

## Remote Platform Adapter

The Remote Platform Adapter is an experimental internal API that lets a host gateway retain Discord or Slack credentials while xangi owns normal sessions, agent execution, and shared lifecycle events. It is not a public Internet API.

```text
Discord / Slack
  ⇅
host Platform Gateway (credentials, API I/O, coarse allowlist)
  ⇅ authenticated SSE
xangi Remote Platform Adapter (sessions, agents, shared events)
```

Enable it with these environment variables:

```dotenv
WEB_CHAT_ENABLED=false
XANGI_REMOTE_PLATFORM_ENABLED=true
XANGI_REMOTE_PLATFORM_TOKEN=<long-random-value>
WEB_CHAT_HOST=127.0.0.1
```

Send requests to `POST /api/remote-platform/turn` with `Authorization: Bearer ...`. The required fields are `platform`, `contextKey`, `settingsChannelId`, `channelId`, `messageId`, `userId`, `userName`, and `text`. The response streams `started`, `text`, `tool`, `error`, and `done` SSE events. Concurrent turns for the same xangi session are rejected with `409 Session is busy`.

The adapter token is not a platform credential, but it authorizes callers to inject arbitrary turns. An unset token makes the endpoint return `503`, and a mismatch returns `401`. Share it only between the host gateway and xangi. Never pass raw Discord or Slack tokens to xangi or its agent process.

## Local LLM

xangi's Local LLM backend uses the OpenAI-compatible API (`/v1/chat/completions`). It supports Ollama, vLLM, and other OpenAI-compatible servers (LM Studio, llama.cpp, etc.).

### Token usage

For non-streaming requests, xangi reads the input and output token counts from the inference server's response. For streaming requests, it reads those counts from a usage event in the stream. Both paths use the same format in the conversation log.

When a turn receives multiple responses, such as after a tool call or regeneration, xangi adds their counts together. If any response lacks either count, xangi leaves the turn's token counts unset and analytics treats them as unmeasured. A zero reported by the inference server is recorded as measured usage.

### Stopping a running task

Stop actions on each platform apply to the shared Local LLM runner. After cancellation, it starts no further tools or LLM requests and signals supported operations already in progress to stop. Some tools may need to finish; stopping descendant processes or work on external servers is not guaranteed. Completed changes and sends are not undone.

### Local Execution (Ollama)

```bash
# Configure .env
AGENT_BACKEND=local-llm
LOCAL_LLM_MODEL=gpt-oss:20b
# LOCAL_LLM_BASE_URL=http://localhost:11434  # default
```

Works as-is if Ollama is running.

### vLLM (OpenAI-compatible High-Performance Server)

vLLM is a high-performance inference server that provides an OpenAI-compatible API. It's well-suited for serious deployments — large models, long contexts, and MTP (Multi-Token Prediction) drafters — that go beyond what Ollama covers.

#### Launch Example (Gemma 4 26B-A4B-NVFP4 + MTP)

```bash
vllm serve nvidia/Gemma-4-26B-A4B-NVFP4 \
  --host 0.0.0.0 --port 8001 \
  --served-model-name gemma-4-26b-a4b \
  --max-num-batched-tokens 131072 \
  --max-model-len 131072 \
  --gpu-memory-utilization 0.85 \
  --kv-cache-dtype fp8 \
  --enable-auto-tool-choice --tool-call-parser gemma4 \
  --speculative-config '{"method":"mtp","num_speculative_tokens":2,"model":"google/gemma-4-26B-A4B-it-assistant"}'
```

#### Connection Settings (.env)

```bash
AGENT_BACKEND=local-llm
LOCAL_LLM_BASE_URL=http://localhost:8001
# From Docker: http://host.docker.internal:8001
LOCAL_LLM_MODEL=gemma-4-26b-a4b
LOCAL_LLM_NUM_CTX=131072  # Match vLLM's --max-model-len
```

#### Tuning Guide

| Option                                                   | Recommended               | Notes                                                                                                                          |
| -------------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `--max-model-len`                                        | `131072`                  | Stable handling of long prompts such as full arxiv papers (~70k tokens) or site-patrol. 65536 isn't enough to fit a full paper |
| `--kv-cache-dtype`                                       | `fp8`                     | Context-wide expansion enlarges the KV cache; fp8 compression absorbs this. Plenty of headroom on a GB10 80GiB-class GPU       |
| `--gpu-memory-utilization`                               | `0.85`                    | 0.6 starves the KV cache; 0.85 is stable                                                                                       |
| `--max-num-batched-tokens`                               | Same as `--max-model-len` | Batching cap                                                                                                                   |
| `--enable-auto-tool-choice` `--tool-call-parser <model>` | Model-dependent           | Enables tool calling. Gemma 4 uses the `gemma4` parser                                                                         |
| `--speculative-config` (MTP)                             | Model-dependent           | Specify when using an MTP drafter. Improves response latency                                                                   |

`LOCAL_LLM_NUM_CTX` is the client-side cap on the xangi side. If it doesn't match vLLM's `--max-model-len`, xangi will truncate the prompt first and you'll lose the benefit of the wider window.

#### Verifying

```bash
# Model list (vLLM)
curl -s http://localhost:8001/v1/models | jq '.data[] | {id, max_model_len}'

# From Discord
/models local-llm  # Shows the server-side model list (supports Ollama and vLLM)
/backend status  # Shows detailed Local LLM settings for the current channel
```

### Logs

All backends save per-session transcript logs (`logs/sessions/<appSessionId>.jsonl`). Prompts, responses, and errors are recorded in per-session JSONL files.

For Docker deployment, see the [Docker Deployment](#docker-deployment) section.

### Individual Feature Control

Each Local LLM feature can be toggled independently via environment variables.

```bash
# .env — Example: disable only tools
LOCAL_LLM_TOOLS=false

# Example: chat-only bot (all off)
LOCAL_LLM_TOOLS=false
LOCAL_LLM_SKILLS=false
LOCAL_LLM_XANGI_COMMANDS=false

```

| Variable                   | Description                                                         | Default |
| -------------------------- | ------------------------------------------------------------------- | ------- |
| `LOCAL_LLM_TOOLS`          | Tool execution (exec/read/write/edit/glob/grep/send_file/web_fetch) | `true`  |
| `LOCAL_LLM_SKILLS`         | Skill list injection                                                | `true`  |
| `LOCAL_LLM_XANGI_COMMANDS` | XANGI_COMMANDS injection                                            | `true`  |

Local LLM and OpenRouter file tools (`read`, `view_image`, `write`, `edit`, `glob`, and `grep`) follow the shared `SKIP_PERMISSIONS` setting. In the default `true` mode, they use the xangi process's OS filesystem permissions, like Codex and Claude Code in their permission-bypass modes. They support other workspaces, external symlinks, absolute paths, relative `..` paths, new directories and files, overwrites, and edits without additional path allowlists. This behavior is shared by Discord, Slack, Web, LINE, and Telegram.

With `SKIP_PERMISSIONS=false`, file tools are limited to the workspace and directly specified system temporary directory (`/tmp` on Linux); external workspace symlinks are rejected. Per-call permission overrides take priority over runner settings. These path checks do not sandbox `exec`; use Docker read-only mounts or OS filesystem permissions when enforced isolation is required.

`glob` and `grep` validate nested symlinks with the same policy and skip invalid links and cycles. Searches are limited to 10,000 entries, depth 64, and 5 seconds; `grep` also limits total input to 32 MiB. Results include `[truncated]` when a budget is reached. The time check is cooperative and cannot interrupt an individual synchronous I/O or regular-expression operation.

`LOCAL_LLM_MODE` presets are also available (individual settings take priority subject to the restriction below):

- `agent` (default) — tools / skills / xangi_commands ON
- `chat` — All off by default. When `chat` applies to a turn through startup or conversation settings, tools cannot run even with `LOCAL_LLM_TOOLS=true`. This covers structured calls and pseudo-calls in the response text, with or without streaming.

For external inputs such as mail, choose an agent with `textOnlyV1: true` from `GET /api/agents`, create its web session, and send `appSessionId`, `agentId`, `model` and `message` to `POST /api/text-only/chat`. The server rechecks the explicit local model and chat mode, bypasses conversation history, workspace and hooks, and returns a single SSE `done` event. Close the session afterwards.

Workspace context (AGENTS.md, etc.) is always injected regardless of settings.

### Multimodal (Image Input)

The Local LLM backend supports image input. When you send a message with an image attachment via Discord/Slack/Web Chat, the image content is passed to the LLM for analysis and description.

#### Supported Image Formats

JPEG (.jpg, .jpeg), PNG (.png), GIF (.gif), WebP (.webp)

Local LLM agents can use `view_image(path)` to inspect reference photos and generated screenshots during a task. Supply the image path in the task so the model can open it with this tool. An image-capable model is required. JPEG/PNG/GIF/WebP files under the workspace or system temporary directory are supported (up to 10 MiB). Read failures return tool errors. Images are included in the next model request, without storing image bytes in tool logs.

#### Supported LLM Servers

- **Ollama** — Sends images via the `images` field (base64 format) in `/api/chat`
- **OpenAI-compatible API (vLLM, etc.)** — Sends images via array format (`text` + `image_url`) in `messages[].content`

If the endpoint URL contains port `11434` or `ollama`, Ollama format is used; otherwise, OpenAI-compatible format is used.

#### Example

```
@xangi Describe this image
(attach an image)
```

Non-image files (PDF, text, etc.) are still passed as file paths to the prompt as before.

Missing files or paths outside the allowed roots do not prevent later valid images in the attachment list from being sent. Unreadable and non-image attachments remain in the prompt, along with instructions following the attachments.

Images uploaded through Web Chat can be previewed and downloaded even when the conversation uses a different workspace. Only files attached to that conversation can be retrieved.

#### Notes

- A multimodal-capable model (e.g. `llava`, `llama3.2-vision`, etc.) is required
- Images are sent as-is in base64 encoding (no resizing)
- When no image is present, it works with text only as before (backward compatible)

### Session Management and Auto-Retry

The Local LLM backend maintains sessions (conversation history) per channel. When errors caused by session history occur (e.g. context length exceeded, malformed message format), the session is automatically cleared and retried with only the last user message.

### Error Handling

| Error                       | Message                                                                   |
| --------------------------- | ------------------------------------------------------------------------- |
| ECONNREFUSED / fetch failed | Could not connect to the LLM server. Please verify the server is running. |
| timeout / aborted           | LLM response timed out. Please try again later.                           |
| 401 / 403                   | Authentication to the LLM server failed. Please check your API key.       |
| 429                         | LLM server rate limit reached. Please try again later.                    |
| 500 / 502 / 503             | An internal error occurred on the LLM server. Please try again later.     |
| Other                       | LLM error: (original error message)                                       |

### Example Models

| Model              | Size  | Features                             | Notes                 |
| ------------------ | ----- | ------------------------------------ | --------------------- |
| `gpt-oss:20b`      | 13GB  | MoE, high quality, tool call support | Recommended           |
| `gpt-oss:120b`     | 65GB  | MoE (active 12B), highest quality    | Requires large memory |
| `nemotron-3-nano`  | 24GB  | Mamba hybrid, fast                   |                       |
| `nemotron-3-super` | 86GB  | Mamba hybrid, high accuracy          | Requires large memory |
| `qwen3.5:9b`       | 6.6GB | Lightweight, Thinking support        |                       |
| `Qwen3.5-27B-FP8`  | 29GB  | High-precision tool calls, ~6 tok/s  | vLLM recommended      |

Other models available via Ollama/vLLM are also supported.

## Workspace Hooks

A mechanism for running external processes at agent-loop lifecycle points. A single configuration file supports event-specific dynamic context before any backend starts (`UserPromptSubmit`) and final-response validation for Local LLM (`Stop`).

- `UserPromptSubmit`: all backends; fires after prompt submission and before the LLM starts processing it
- `Stop`: Local LLM only; validates the final response and can request one continuation round

### Configuration

Hooks are enabled by default. Just place `hooks/hooks.json` in your workspace and it works (no-op if absent) — the same "place it and it works" convention as skills.

`UserPromptSubmit` configuration is reevaluated before every turn and `Stop` before every gate. Adding or removing hooks takes effect at the next hook event without restarting xangi, while a temporarily invalid JSON file retains the last valid configuration.

```bash
# Only if you want to temporarily disable hooks (kill switch)
# XANGI_HOOKS_ENABLED=false
# Only if you want to relocate the config file (default: <workspace>/hooks/hooks.json)
# XANGI_HOOKS_FILE=/path/to/hooks.json
```

Place `hooks/hooks.json` in your workspace:

```json
{
  "hooks": {
    "UserPromptSubmit": [
      {
        "id": "workspace-search",
        "exec": {
          "file": "/absolute/path/to/context-adapter",
          "args": []
        },
        "timeoutMs": 5000,
        "maxOutputChars": 12000
      }
    ],
    "Stop": [{ "command": "python3 hooks/check-promise/hook.py", "timeoutMs": 10000 }]
  }
}
```

### UserPromptSubmit Contract

The hook executes `exec.file` with fixed `exec.args` and no shell. It receives the platform adapter's unexpanded user text as JSON on stdin. User input is never interpolated into the command string or argv.

```json
{
  "hook_event_name": "UserPromptSubmit",
  "session_id": "...",
  "cwd": "/path/to/workspace",
  "prompt": "the original user text",
  "channel_id": "...",
  "platform": "discord"
}
```

On exit 0, stdout is appended to the original prompt as supplemental context. Plain text and the Claude Code / Gemini CLI structured JSON form are accepted:

```json
{
  "hookSpecificOutput": {
    "additionalContext": "supplemental context for the LLM"
  }
}
```

- Hooks run independently in parallel; contexts are combined in configuration order
- Output is delimited as untrusted supplemental data and cannot replace the system or original prompt
- Timeout, non-zero exit, empty output, and spawn failures skip only that hook (fail-open)
- Timeout defaults to 5s with a 10s cap; model-visible output defaults to 10,000 characters per hook with a configurable 50,000-character cap and a 20,000-character aggregate cap; stdout capture is capped at 64KB
- Internal runs without `RunOptions.userText` do not fire the event

### Stop Hook Contract (Claude Code Compatible)

The hook is executed as a command at turn end (cwd = workspace) and receives JSON on stdin:

```json
{
  "hook_event_name": "Stop",
  "session_id": "...",
  "cwd": "/path/to/workspace",
  "stop_hook_active": false,
  "last_assistant_message": "(final response text of this turn)",
  "channel_id": "...",
  "tools_called": ["exec", "schedule_add"]
}
```

`channel_id` / `tools_called` are xangi extensions. The hook can directly check "which tools were actually executed this turn" without parsing a transcript.

Ways to block (either works):

- exit 0 + stdout `{"decision": "block", "reason": "..."}` (reason required)
- exit 2 + reason text on stderr

Anything else (no output / non-JSON / other exit codes / timeout / spawn failure) passes through (fail-open). Hook failures never stall the main response.

### What Happens When Blocked

1. The hook's reason is injected into the LLM as a system message tagged `[STOP HOOK FEEDBACK]`
2. One (and only one) continuation round runs in the same session (tool calls allowed — e.g. the model can call `schedule_add` here to make its promise real)
3. The final response returned to the user is the original response concatenated with the continuation round's response
4. The continuation round's result is not re-checked (one nudge per turn, preventing block loops)

### Environment Variables

| Variable              | Default                        | Description                                              |
| --------------------- | ------------------------------ | -------------------------------------------------------- |
| `XANGI_HOOKS_ENABLED` | `true`                         | Set `false` to disable the hooks mechanism (kill switch) |
| `XANGI_HOOKS_FILE`    | `<workspace>/hooks/hooks.json` | Path to the hooks config file                            |

### Enabling / Disabling

- Global: `XANGI_HOOKS_ENABLED` (default `true`; set `false` as a kill switch to pause hooks while keeping `hooks.json` in place)
- Mode-linked: in tool-disabled mode (`chat`), the gate itself is skipped automatically, because the LLM has no means (tool calls such as `schedule_add`) to act on the feedback in the continuation round
- Per channel: switching a channel to `chat` via `CHANNEL_OVERRIDES`' `localLlmMode` or `/llmmode` disables hooks for that channel only

### Limitations

- Supported events are `UserPromptSubmit` and `Stop` (`PreToolUse` etc. are future extensions)
- `UserPromptSubmit` works with every backend; `Stop` remains Local LLM only
- Multiple `Stop` hooks run sequentially in registration order; the first block wins
- Existing `Stop.command` remains a shell command for compatibility. `UserPromptSubmit`, which receives user input, only accepts safe `exec.file + exec.args[]`

## Tool Trajectory Logger

Structured observability log of Local LLM tool usage (drift / loop / tool_search adoption mistakes). Runs independently from the existing `transcript-logger` (conversation source of truth) and is fully isolated from session restore.

### Output Location

```
logs/tool-trajectory/<appSessionId>.jsonl
```

For CLI backends, the shared recorder stores only tool name, status, and duration. It does not persist command arguments or output text. Local LLM continues to write its more detailed runner-owned trajectory.

One line per event. Lives alongside but separate from `logs/sessions/<appSessionId>.jsonl` (transcript), so the two never interfere.

### Event Kinds

| kind            | what's recorded                                                                     |
| --------------- | ----------------------------------------------------------------------------------- |
| `session_start` | backend / model / baseUrl / features / logger config (once per appSession)          |
| `tool_call`     | tool_name / args_sanitized / result_truncated / duration_ms / status / round        |
| `tool_search`   | query / candidates_top5 / activated_tools / activated_skills                        |
| `drift_rescue`  | raw_text_head / parsed_name / safety_verdict / executed                             |
| `loop_detected` | loop_kind (exact / similar / idempotent_cache_hit) / signature / action             |
| `runner_event`  | streaming_hold_buffer_drop / context_prune / session_retry / idempotent_cache_store |

Common fields on every event: `ts` / `event_id` / `kind` / `schema_version=1` / `appSessionId` / `seq` / `turn_index` / `round` / `platform` / `backend` / `model` / `channelId_hash`.

### Mandatory Sanitization

Designed so the logs remain safe to publish (OSS):

- Secret-like keys (`token` / `apiKey` / `bearer` / `cookie` / `authorization` / `password` etc.) → replaced with literal `[REDACTED_SECRET]`
- Discord channelId / userId / LINE userId → salted sha256 hash (12 chars, `h_` prefix)
- Absolute home-prefix paths → replaced with `$HOME`
- URL query values matching secret-like keys → redacted
- Long args / results → head/tail truncation (defaults: args 8KB, result 16KB, drift raw 2KB)

### Retention

- Disabled by default — pruning only happens when TTL or size cap is explicitly set via env
- The logger preserves raw observation data by default; auto-deletion is opt-in
- When TTL days is set via env, files older than that are pruned at startup
- When size cap MB is set via env, oldest files are removed once total exceeds the cap
- One session = one file (no rotation)

### Configuration

| env                                    | default              | description                                                                                             |
| -------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------- |
| `XANGI_TOOL_TRAJECTORY_LOG`            | `true`               | `false` disables the logger entirely (no files created)                                                 |
| `TOOL_TRAJECTORY_LOG_HASH_SALT`        | (random per startup) | Fixed salt for Discord/LINE ID hashing. Specify only if you need ID correlation across process restarts |
| `TOOL_TRAJECTORY_LOG_MAX_ARGS_CHARS`   | `8192`               | Args truncation limit                                                                                   |
| `TOOL_TRAJECTORY_LOG_MAX_RESULT_CHARS` | `16384`              | Tool result truncation limit                                                                            |
| `TOOL_TRAJECTORY_LOG_RETENTION_DAYS`   | (unset)              | No pruning. When set, acts as TTL in days                                                               |
| `TOOL_TRAJECTORY_LOG_SIZE_CAP_MB`      | (unset)              | No size cap. When set, total size cap (MB) for pruning                                                  |

### Fail-safe

Writes that fail are reported via `console.warn` only — the logger never throws. JSONL corruption, full disk, etc. won't crash the runner. Session restore never reads `logs/tool-trajectory/`, so logger-side failures cannot affect conversation continuity.

### Design Intent

- Target: how the multi-layer defense (loop / idempotent cache / streaming hold buffer / pseudo tool_call rescue / cache-aware compaction — the 5+1 mechanisms) fires for Local LLM, tool_search adoption results, and the breakdown of drift_rescue safety verdicts.
- The runner itself only emits observation events; any dataset conversion or downstream analysis is left to separate tooling that consumes this JSONL.

## Security

### Known secret filter

`XANGI_SECRET_FILTER_ENABLED` defaults to `true` (ON). Set it to `false` to disable this known-value filter's masking, send blocking, and AI warning instructions. It is also available under Settings → Security → Known secret filter in the Web UI (Japanese label: 既知の秘密情報フィルタ). Saved changes apply after restart.

The filter matches exact secret values already loaded into the environment, including their JSON-escaped and URL-encoded representations. It includes variables named `TOKEN`, `PASSWORD`, `PASSWD`, `SECRET`, `API_KEY`, or `PRIVATE_KEY`, and names ending in an underscore followed by one of those suffixes. Empty values are excluded. Register custom names with `XANGI_SECRET_FILTER_ENV_KEYS=DATABASE_URL,MY_CREDENTIAL`; list names, never secret values.

- Prompts, userText, hook-added context at the common runner boundary, and Local LLM tool results are masked with `[REDACTED_SECRET]`. Local LLM tool arguments containing known values are rejected before execution.
- A common-runner response containing a known value becomes a blocked-send notice and loses its structured attachments. Streaming holds possible secret prefixes across chunks. Previously delivered ordinary text is not recalled.
- Discord tools inspect original arguments, request bodies, and actual attachment bytes before API calls. Authentication headers are intentionally excluded. History and search previews mask the full original message body before shortening it to 200 characters.
- The shared attachment-result builder checks filenames and UTF-8 file contents, blocking unreadable files too. Security rejections do not trigger attachment recovery.
- `/api/execute` results/errors, common-runner tool displays/questions, `privacyConsole` diagnostics, and supported trajectory fields are also masked.

When managed input or tool results are masked, or a tool operation is blocked, the AI receives a fixed instruction to warn the user, avoid reproducing the secret or original text, and avoid resending through encoding, splitting, or another route. This is advisory: it does not guarantee user notification and is not an independent application alert. If the final response itself contains a secret, the application still replaces it with the blocked-send notice. No extra LLM request is made solely to deliver a warning.

This reduces leakage only on covered paths. It does not guarantee detection of unknown secrets, partial disclosure, arbitrary encoding/splitting, images, or compressed files. Entropy and ML behavior detection are not included. External CLI file access, internal tool results, CLI-owned logs/history, direct network traffic, existing management APIs, and secrets outside the loaded environment are not covered. Files can change after shared attachment inspection; `media_send` instead uploads the same bytes it inspected. This is not isolation against arbitrary code running as the same OS user. Restrict unmonitored egress separately. Short values also match exactly and can cause false blocks; avoid non-secret values in automatically detected credential variables.

### Environment Variable Whitelist

Environment variables passed to the AI agent (CLI spawn / Local LLM exec) are managed in `src/safe-env.ts`. Only variables listed in the whitelist are passed; secrets like `DISCORD_TOKEN` are not accessible to the AI.

**Allowed variables:** `PATH`, `HOME`, `USER`, `SHELL`, `LANG`, `LC_*`, `TERM`, `TMPDIR`, `TZ`, `NODE_ENV`, `NODE_PATH`, `WORKSPACE_PATH`, `AGENT_BACKEND`, `AGENT_MODEL`, `SKIP_PERMISSIONS`, `OPENCODE_CONFIG`, `DATA_DIR`, `XANGI_TOOL_SERVER`, `XANGI_CHANNEL_ID`

`ANTHROPIC_API_KEY`, `CURSOR_API_KEY`, and `XAI_API_KEY` are not part of the general whitelist. They are passed only to Claude Code, Cursor CLI, and Grok CLI child processes respectively.

**Not passed (examples):** `DISCORD_TOKEN`, `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN`, `LOCAL_LLM_API_KEY`, `GH_TOKEN`

To modify the whitelist, edit `ALLOWED_ENV_KEYS` in `src/safe-env.ts`.

## Environment Variables Reference

This section groups the key settings by purpose. See [`.env.example`](../../.env.example) for an annotated configuration sample.

### Session titles

| Variable             | Description                                                | Default  |
| -------------------- | ---------------------------------------------------------- | -------- |
| `SESSION_TITLE_MODE` | `prefix`: first-message prefix; `ai`: concise AI-generated title | `ai`     |
| `DISCORD_SESSION_TITLE_AI_ONCE` | Allow an AI title only for the first turn of a Discord thread created by xangi; `false` restores per-session AI naming | `true` |

Quotation marks and brackets in AI-generated titles are preserved. For example, `"fetch failed" error` keeps its opening quotation mark.

In `ai` mode, xangi uses the same backend and model selected for the first turn. Title generation starts as an isolated internal task after the main backend reports readiness, or after the first response text for backends without that signal. The main response never waits for it. With a single-concurrency Local LLM, the main request claims the slot first and title generation follows it. Failure, empty output, or a 60-second timeout preserves the prefix title. Web and Slack update the session name shown in Web Chat. Discord creates the thread immediately with the prefix and renames it after the AI title is ready.

By default, AI updates are limited to the first turn of a thread created by xangi. Existing threads, manually renamed threads, and new internal sessions created after `/new` keep the Discord thread name unchanged. When an internal session is created inside an existing thread, its internal title inherits the current Discord thread name. Set `DISCORD_SESSION_TITLE_AI_ONCE=false` to restore AI naming for every session.

Ordinary and linked Discord/Slack conversations sent from Web use the same first-turn AI title generation. Receipt acceptance, response completion, and delivery do not wait for the title task. Manual renames and `/new` session switches during generation are preserved.

### First-turn history prefetch (Discord / Slack / Web)

| Variable                   | Description                                            | Default |
| -------------------------- | ------------------------------------------------------ | ------- |
| `HISTORY_PREFETCH_ENABLED` | Prefetch recent history before the first provider turn | `true`  |
| `HISTORY_PREFETCH_COUNT`   | Number of messages to prefetch (`1` to `100`)          | `10`    |

Prefetch runs only when no provider session ID exists. Continuing turns use the provider session's existing context. When disabled, xangi does not inject first-turn history.

- Discord channel: the latest messages before the current message
- New Discord thread: zero prior messages; the current message is the thread starter
- Existing Discord thread: recent thread messages plus the separately injected parent-channel starter
- Slack channel: recent messages from `conversations.history`
- New Slack thread: zero prior messages
- Existing Slack thread: the root and recent replies from `conversations.replies`, excluding the current message
- Web Chat: recent messages from the current pane's session JSONL; a new pane has zero prior messages

### Discord

| Variable                             | Description                                                                                      | Default      |
| ------------------------------------ | ------------------------------------------------------------------------------------------------ | ------------ |
| `DISCORD_TOKEN`                      | Discord Bot Token                                                                                | **Required** |
| `DISCORD_ALLOWED_USER`               | Allowed user ID (comma-separated for multiple, `*` to allow all)                                 | **Required** |
| `DISCORD_REPLY_IN_THREAD`            | Post replies into a per-message thread instead of the channel                                    | `false`      |
| `DISCORD_STREAMING`                  | Streaming output                                                                                 | `true`       |
| `DISCORD_SHOW_THINKING`              | Show thinking process                                                                            | `true`       |
| `DISCORD_SHOW_BUTTONS`               | Show Stop/New/History buttons                                                                    | `true`       |
| `DISCORD_REPLY_SUGGESTIONS`          | Show a user-only `返信候補` button for reply suggestions                                         | `false`      |
| `DISCORD_REPLY_SUGGESTIONS_COUNT`    | Number of reply suggestions (1-5)                                                                | `3`          |
| `DISCORD_TOOL_HISTORY_MODE`          | Turn History display (`button` / `inline` / `off`; env name kept for compatibility)              | `button`     |
| `DISCORD_SHOW_TOOL_BUTTON`           | Show the History button (commentary + tools) in `button` mode                                    | `true`       |
| `DISCORD_SHOW_LIVE_TOOL_USE`         | Show raw tool history while running                                                              | `true`       |
| `TOOL_HISTORY_MAX_LINES`             | Max tool lines in live and legacy `inline` displays (`0` or less for unlimited)                  | `10`         |
| `DISCORD_SHOW_TOOL_USE`              | Compatibility setting. `false` maps to `off`, `true` maps to `inline`                            | -            |
| `DISCORD_COMPLETION_NOTIFY`          | Send a separate completion notification after long Discord turns (`off` / `message` / `mention`) | `message`    |
| `DISCORD_COMPLETION_NOTIFY_AFTER_MS` | Minimum elapsed time before sending a completion notification (ms)                               | `10000`      |
| `ALLOW_AUTOREPLY_COMMAND`            | Enable `/autoreply` command                                                                      | `true`       |
| `XANGI_SELF_LIFECYCLE`               | Allow xangi to request its own restart (`off` / `restart-only`)                                  | `off`        |
| `BACKEND_SWITCHING_ENABLED`           | Enable backend/model listing and switching                                                       | `true`       |
| `RUNTIME_SETTINGS_ENABLED`            | Enable runtime settings display and mutation                                                     | `true`       |
| `WORKSPACE_SWITCHING_ENABLED`          | Enable workspace display, switching, and Web workspace APIs                                      | `true`       |
| `RESPOND_TO_BOTS`                    | Whitelist of bot IDs to respond to (`*` for all bots)                                            | -            |
| `RESPOND_TO_BOTS_ENABLED`            | Toggle bot-to-bot reply ON/OFF (`/respondtobots` switches at runtime)                            | `false`      |
| `RESPOND_TO_BOTS_MAX_CONSECUTIVE`    | Max consecutive replies to the same bot (0 = unlimited)                                          | `3`          |
| `ALLOW_RESPOND_TO_BOTS_COMMAND`      | Enable `/respondtobots` command                                                                  | `true`       |
| `ALLOW_THREAD_MODE_COMMAND`          | Enable `/threadmode` command                                                                     | `true`       |
| `ALLOW_LLM_MODE_COMMAND`             | Enable `/llmmode` command (Local LLM mode switcher)                                              | `true`       |
| `INJECT_CHANNEL_TOPIC`               | Inject channel topic into prompt                                                                 | `true`       |
| `INJECT_TIMESTAMP`                   | Inject current time into prompt                                                                  | `true`       |

Shared completion-display settings:

| Variable                     | Description                                                        | Default |
| ---------------------------- | ------------------------------------------------------------------ | ------- |
| `COMPLETION_SHOW_ELAPSED`    | Include elapsed time in completion metadata                        | `true`  |
| `COMPLETION_NOTIFY_AFTER_MS` | Minimum duration for normal LINE / Telegram completion summaries   | `10000` |

### AI Agent

| Variable                        | Description                                                                                                                    | Default                   |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------- |
| `AGENT_BACKEND`                 | Built-in backend ID or an ID declared by a linked extension                                                                    | `claude-code`             |
| `AGENT_MODEL`                   | Model to use                                                                                                                   | -                         |
| `AGENT_EFFORT`                  | Global default effort supported by the selected backend and model                                                              | -                         |
| `WORKSPACE_PATH`                | Working directory (local execution)                                                                                            | process startup directory |
| `XANGI_WORKSPACE`               | Host-side workspace path (Docker execution)                                                                                    | `./workspace`             |
| `SKIP_PERMISSIONS`              | Skip permissions by default (avoids deadlocks for non-interactive chat platforms)                                              | `true`                    |
| `TIMEOUT_MS`                    | Initial request timeout (milliseconds)                                                                                         | `3600000`                 |
| `LOCAL_LLM_TIMEOUT_MS` | Local LLM request deadline; receive-idle timeout while streaming (ms) | `1800000` |
| `XANGI_TOOL_SERVER_PORT`        | Fixed port for the internal tool server. When unset, the previous port is reused (auto-assign if busy)                         | reuse last port           |
| `XANGI_REMOTE_WORKERS_CONFIG`   | Absolute path to the registered remote-worker JSON file; enabled only with a worker port                                      | unset                     |
| `XANGI_REMOTE_WORKER_HOST`      | Dedicated remote-worker WebSocket bind host; explicitly use `0.0.0.0` for Tailnet access                                     | `127.0.0.1`               |
| `XANGI_REMOTE_WORKER_PORT`      | Dedicated remote-worker WebSocket port, separate from the internal Tool Server                                                | unset                     |
| `XANGI_CONFIG_STRICT`           | Escalate invalid env values (non-numeric, out of range, enum typos) to startup errors. Default is warn + fall back to defaults | `false`                   |
| `TIMEOUT_MAX_MS`                | Absolute upper limit for timeout extension (milliseconds)                                                                      | `36000000`                |
| `TIMEOUT_EXTEND_ENABLED`        | Enable / disable the `延長` button                                                                                             | `true`                    |
| `ALLOWED_BACKENDS`              | Allowed backends for `/backend` switching (comma-separated). If unset, all backends are allowed                                | all backends              |
| `CHANNEL_OVERRIDES`             | Per-channel backend settings (JSON). Discord threads inherit the parent channel's entry                                        | -                         |
| `EXTENSION_BACKEND_TIMEOUT_MS`  | HTTP timeout for extension-backed agent requests                                                                               | `5000`                    |
| `XANGI_PUBLIC_WEB_URL`          | Externally reachable Web Chat base URL passed to extensions                                                                    | unset                     |
| `XANGI_EXTENSIONS_FILE`         | Absolute extension registry path (normally resolved automatically)                                                             | `${DATA_DIR}/extensions.json` |
| `XANGI_EXTENSION_DEV_MANIFESTS` | Trusted local manifests shown at `/extensions`, as a JSON array or OS path-delimited list                                      | unset                     |
| `ANTHROPIC_API_KEY`             | Anthropic API key passed only to the Claude Code backend                                                                       | -                         |
| `CLAUDE_CODE_BARE`              | Pass `--bare` to the default Claude Code login and force API-key auth instead of OAuth/keychain auth                                             | `false`                   |
| `COPILOT_PERMISSION_MODE`       | Copilot tool scope (`read-only` / `workspace-write`) when `SKIP_PERMISSIONS=false`                                             | `read-only`               |
| `COPILOT_MAX_AI_CREDITS`        | Optional per-session AI credit limit passed to Copilot CLI (minimum 30)                                                        | -                         |
| `CLAUDE_CODE_MAX_BUDGET_USD`    | Pass `--max-budget-usd` to Claude Code to cap API spend                                                                        | -                         |
| `OPENCODE_CONFIG`               | Absolute custom-provider configuration path passed to OpenCode                                                                 | -                         |
| `CURSOR_API_KEY`                | API key passed only to the Cursor CLI backend                                                                                  | -                         |
| `CURSOR_FORCE`                  | Pass `--force` to Cursor CLI unless explicitly set to `false`                                                                  | `true`                    |
| `CURSOR_TRUST_WORKSPACE`        | Pass `--trust` to Cursor CLI unless explicitly set to `false`                                                                  | `true`                    |
| `XAI_API_KEY`                   | API key passed only to the Grok CLI backend (not required when `grok login` is already configured)                             | -                         |
| `PERSISTENT_MODE`               | Persistent process mode                                                                                                        | `true`                    |
| `MAX_PROCESSES`                 | Maximum concurrent processes                                                                                                   | `10`                      |
| `IDLE_TIMEOUT_MS`               | Auto-terminate idle processes after                                                                                            | `1800000`                 |
| `DATA_DIR`                      | Data storage directory (schedules, sessions, etc.)                                                                             | `WORKSPACE_PATH/.xangi`   |
| `GH_TOKEN`                      | GitHub CLI token                                                                                                               | -                         |

### Workspace Hooks

| Variable              | Description                                                                                              | Default                        |
| --------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `XANGI_HOOKS_ENABLED` | Workspace hooks (see [Workspace Hooks](#workspace-hooks)). `false` is a kill switch                    | `true`                         |
| `XANGI_HOOKS_FILE`    | Path to the hooks config file                                                                            | `<workspace>/hooks/hooks.json` |

### Web Chat UI

<p>
  <img src="../images/chat-desktop.png" width="640" alt="Desktop Web Chat discussing a fictional notes app, with conversation history on the left and messages and composer on the right">
</p>

<p>
  <img src="../images/chat-mobile.png" width="320" alt="Mobile Web Chat discussing a fictional notes app in Japanese">
</p>

These screenshots show the Web Chat UI with a fictional notes app discussion in Japanese. The messages, history, and reply suggestions are dummy data. On mobile, use the bottom navigation to switch between features. See the [capture instructions](../readme-screenshots.md) to reproduce the screenshots.

Ordinary Web UI/API reads and mutations reject foreign Origin headers and do not advertise wildcard CORS. Clients that omit Origin, such as the CLI, continue to work. Extension device ingress retains cross-origin access under its separate Bearer authentication contract. Tool Server command execution and GitHub token issuance are restricted to loopback clients; do not expose these local-only APIs through an external proxy.

Explicit global backend/model/effort changes made through settings survive restart and override the initial setup choice. Arbitrary startup environment values do not override setup. The internal persisted `XANGI_GLOBAL_BACKEND_OVERRIDE` flag distinguishes an explicit settings change.

The composer grows with the message and returns to a single-line height after sending. Its height also updates when text changes programmatically, such as when inserting a suggestion. On desktop, Enter sends and Shift+Enter inserts a newline. On iPhone, iPad, and Android, Enter inserts a newline; use the send button to send. Resizing or rotating the screen does not change these controls. Ctrl+Enter or Cmd+Enter also sends, including with an external iPad keyboard. Confirming an active IME composition does not send.

You can type and attach files during a response. Select **完了後に送信** (send after completion) to queue inputs in order while this pane remains open. Each queued input can be cancelled individually. Stopping a turn or a send error pauses the remaining queue; select **待機中の送信を再開** to resume. Automatic dispatch preserves your current draft. Queued inputs are held only in the pane and are lost on reload or when the pane is closed.

`/settings` exposes all seven settings supported by the shared `runtime_settings` dispatcher (backend, llmmode, autoreply, notify, threadmode, replysuggestions, and respondtobots), plus allowlisted non-secret startup settings used in normal operation. For a channel override, choose the platform and then select a channel by the name loaded from that connection; xangi retains the corresponding channel ID as the saved value. Each control shows the selected channel's saved setting and currently effective value. Every item is labeled as applying immediately, on the next turn, or after restart.

Use the links at the top to jump to Display, Workspaces, Agents, Teams, Connections and API Keys, or Startup Settings. Select a startup group heading to expand its settings.

The startup settings API validates each allowlisted field and writes it to the existing `.env` file without mutating the running process. Write-only inputs can save connection tokens, allowed-user values, and AI-provider API keys to the existing `SecretStore`. Stored secret values are never returned to or redisplayed by the Web UI; it receives only configured/not-configured status. Restart xangi after saving. Explicit environment variables continue to take precedence, and arbitrary environment variable names are rejected.

Connections and API Keys always lists Codex, OpenCode, Claude Code, Cursor Agent, Grok CLI, Antigravity, and GitHub Copilot CLI. Each entry is labeled signed in, API key configured, not authenticated, unknown, or not installed, with its CLI version when available. Probes use non-interactive commands that do not generate model responses or the existing SDK account request. Account names, raw CLI output, and credentials are never returned to the Web client. Network failures and unsupported output are reported as unknown rather than incorrectly claiming that the user is signed out. An installed CLI can run its official self-update command after a confirmation dialog. The server accepts no arbitrary command: it launches only the fixed executable and arguments allowlisted for that CLI, without a shell, and never returns raw command output to the Web client. The updated CLI is used by subsequent runs; xangi itself is not restarted automatically.

Loading Slack channel names requires the `channels:read` (public) and `groups:read` (private) Bot Token Scopes. When either scope is missing, Settings names the required scope and explains that the Slack App must be reinstalled to the workspace.

Use “View channels with individual settings” to list only channels with saved backend, model, effort, or mode overrides for the selected Discord/Slack platform. The overview is fetched only on demand, never as part of the initial Settings load. Reopening reuses the snapshot; Refresh fetches it again. Saved entries remain visible by ID when names are unavailable. Select a row to edit the channel. This overview shows saved backend overrides, not effective Agent or Team configuration.

Settings joins Chat, Files, Schedules, Monitor, and Extensions in the shared navigation. On mobile, it appears in the More sheet.

Channel backend, model, Effort, and operation mode are saved together and apply from the next turn. OpenRouter Effort choices follow the selected model; unknown or unsupported explicit values are rejected. Changing the model resets Effort to its default. Saving the inherit option clears the channel backend overrides.

Self-contained HTML attached to a response is previewed inline in a sandbox that blocks network and form submissions, while the original file remains available to save.

Conversation attachments open their previews by default. Images and audio players appear without pressing a preview button; previews can still be collapsed. Audio and video do not autoplay.

While an attachment is transferring, desktop and mobile show its name, position in a multi-file selection, and upload percentage above the composer. Audio and video use byte-range delivery so mobile browsers can load metadata, seek, and play.

| Variable                   | Description                                                                                                                                                                                             | Default        |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `WEB_CHAT_ENABLED`         | Enable Web Chat UI. `true` exposes `http://localhost:<WEB_CHAT_PORT>`                                                                                                                                   | `false`        |
| `WEB_CHAT_PORT`            | Web Chat UI port                                                                                                                                                                                        | `18888`        |
| `WEB_CHAT_HOST`            | Bind host. `127.0.0.1` is reachable only from the same device; remote access requires SSH port forwarding or Tailscale Serve. `0.0.0.0` exposes all interfaces. The Web UI itself has no authentication | `0.0.0.0`      |
| `WEB_CHAT_UPLOAD_ACCEPT`   | HTML `accept` list for uploads; `.ext` entries are also enforced by the server                                                                                                                          | all types      |
| `WEB_CHAT_UPLOAD_MAX_MB`   | Maximum MiB per Web Chat upload request, including multipart headers                                                                                                                                    | `64`           |
| `WEB_CHAT_DOWNLOAD_ACCEPT` | Allowed download extensions as a comma-separated `.ext` list                                                                                                                                            | all extensions |

Web Chat uses React + Vite and supports new conversations, paged session search, up to eight restored panes, paged history, Markdown, edit/delete/copy actions, attachments, stop and timeout extension, reply suggestions, and the slash-command/skill GUI. Both user messages and xangi replies are rendered as Markdown; editing and copying use the original text. When a Web or Discord conversation is stopped during a response, the partial response is retained in the conversation history. A compact status line below each pane shows the current model, the currently effective runner cwd for that Session, and context usage from the last completed turn. The cwd matches the workdir injected into each turn's runtime context; a `cd` performed only inside a one-off shell is not persistent. Unavailable values are omitted, and the path is truncated on narrow screens. Its shared navigation is Chat / Files / Schedules / Monitor; `/schedules` creates, edits, pauses, and deletes jobs for Web, Discord, Slack, and Telegram. Each Web run starts a fresh conversation and can be assigned to an optional Project. Clicking a session title opens it in the current pane; after adding an empty pane with `＋ Pane`, the same action displays a session there. Every message originating from Web, Discord, or Slack has a `/chat/<appSessionId>#message-<messageId>` link action. Opening it scrolls to and highlights that message. Pasting it into Discord or Slack connected to the same xangi instance quotes only that one message as untrusted data rather than instructions. HTTP directed requests store history and provider context in one regular Web session per source instance. For a Discord session, selecting `このDiscordで続ける` submits Web input directly to the shared execution service using the same conversation and provider context. After successful AI completion, the user text and attachments are posted to the original Discord channel or thread, followed by the answer and output files. Message headers distinguish `👤 ユーザー（Web）` (Web user) from `🤖 AI：<agent name>`. Without a selected agent, the working directory name is used. The connected Bot account remains the author; Web-only commands are unavailable. `Web会話として分岐` creates a separate Web session that inherits the source history. Slack sessions also support continuation in the original conversation using `このSlackで続ける`.

Single Markdown line endings render as line breaks by default. Toggle **Markdownの改行をそのまま表示** (Preserve Markdown line breaks) in the file list’s **表示** (Display) menu. Turn it off to restore standard soft-break rendering. This preference is saved for the same browser and origin, shared by chat (both user and AI messages) and file Markdown previews, and synchronized with other open tabs. Code blocks, explicit hard breaks, and original text used for editing and copying are preserved. If browser storage is blocked, a message explains that the change applies only to the current page.

Directed requests use bearer-authenticated HTTP to URLs registered in `INTER_INSTANCE_CHAT_PEERS` by default. `INTER_INSTANCE_CHAT_ALLOWED_PEERS` accepts a comma-separated inbound allowlist; when unset or `*`, any instance holding the shared token is allowed.

For Web Project settings, see [Shared projects and agents](#shared-projects-and-agents).

The same server exposes a browser/editor for the configured `WORKSPACE_PATH` at `http://localhost:<WEB_CHAT_PORT>/workspace`. It browses directories and edits files up to 1 MiB, including Markdown, text, JSON/JSONL/YAML/TOML, common C/C++, Rust, Go, Astro, Vue, Svelte, and Sass-family source formats, plus logs, diffs, patches, TSV, and CFG files. Relative file links in Markdown previews resolve from the document’s folder and retain the selected workspace. Markdown can switch between editing and preview, and `Ctrl/Cmd+S` saves. Choose the workspace in the labeled top bar. The `表示` menu provides sorting by name or modification time and filtering by Markdown frontmatter `tags`. In the two-column layout, including on iPad, use the same top-bar `☰` button as Chat to hide or show the file list without losing edits or its width. The file list width can be changed with dragging or arrow keys; on phones, the file list and editor switch as full-screen views. Text-file references in Web Chat answers open this screen through `/workspace?path=...`; a `:12` or `#L12` location opens edit mode and selects that line. Edit mode shows line numbers by default. The `行番号` (line numbers) checkbox in the header toggles them and remembers the preference in the same browser. With line numbers enabled, long lines scroll horizontally instead of wrapping; disabling them restores wrapping. Markdown and HTML previews do not show line numbers. The `Open raw` header action keeps the direct-file response available. `MEDIA:` inside fenced or inline code remains explanatory text instead of becoming media.

The Files view shows the absolute workspace path and Copy button beside the workspace selector, including on phones. Tap the path or the name of the open file to reveal its full absolute path. The adjacent Copy button copies the entire absolute path even when the display is truncated.

Set `WORKSPACE_BROWSER_EXCLUDE=logs,skills,hooks,tmp/web-uploads` to hide directories from the list by exact workspace-relative path. `hooks` matches only the root directory (`src/hooks` remains visible); a trailing `/` is optional. Unset or empty means no exclusions. The list shows the number of directories hidden by settings. Direct links still allow viewing and editing. Changes apply to all workspaces after restart.

Chat, Files, Schedules, Monitor, and Extensions share one navigation shell. It uses a left rail on desktop and bottom navigation on mobile, where Monitor, Extensions, and Display are available from More. The system, light, or dark choice is stored in the browser.

- Hidden paths, `.git`, `.xangi`, `.workspace_rag`, dependencies, and build/coverage outputs are rejected for listing, reading, and saving
- Symbolic links show their target and status. Internal visible files and directories can be opened, and internal files can be saved; exclusion rules also apply to targets. External targets are displayed but cannot be opened or saved in the Web UI. Broken, looping, and unavailable links cannot be opened.
- The UI does not create, delete, rename, or run Git operations; it saves existing viewable files only
- Saves compare the SHA-256 version captured at read time and stop with HTTP 409 after an external update. Successful writes use an atomic rename from a temporary file in the same directory
- The Web UI has no application-level authentication. Binding `WEB_CHAT_HOST=0.0.0.0` exposes Workspace reads and writes to the same LAN scope

Workspace API:

- `GET /api/workspace/entries?path=<relative-directory>` — safe immediate child directories/files
- `GET /api/workspace/file?path=<relative-file>` — `{path, content, version, size, mtimeMs}`
- `PUT /api/workspace/file` — `{path, content, version}`; returns 409 on conflict

The same server exposes a session monitor with status controls at `http://localhost:<WEB_CHAT_PORT>/monitor`. It automatically groups Sessions into Working and Completed columns, with All / Chat / Web filters. Errors and aborted turns remain in Working and use the card's status label and colored dot. When a Session has a progress card, its list card shows the current step and completed-step count, while its details show every step with textual Pending / Current / Completed labels plus the optional note. The AI usage area includes every provider whose quota was retrieved from an official structured source, even when that provider has no current Session. Supported sources are Codex app-server, the GitHub Copilot SDK, Antigravity statusline JSON, and the Claude Code CLI. Account windows refresh every 60 seconds and provider cards can be collapsed or hidden with the preference saved in the browser. Selecting a card first opens its details. Backend, model, effort, and the last confirmed context usage are shown in the detail panel; unavailable values are not estimated. State, Discord or Slack destination, completed turn count, update time, and event history remain visible. Channel, thread, session, and other internal IDs stay collapsed until requested. The Open conversation action then navigates to `/chat/<appSessionId>`. Completed Sessions remain visible for 24 hours and can be resumed or branched from history. Claude Code context comes from its CLI result event, and its account usage comes from the CLI's standard stream-json control request (`get_usage`). No TUI scraping or statusline setup is required, and calling it does not invoke a model (so it does not consume quota). The CLI marks this response shape Experimental, so a format change may cause the Claude Code window to stop appearing. Account windows are unavailable, and therefore not shown, when using an API key, Bedrock, or Vertex. After the initial fetch, `GET /api/sessions/stream` carries turn start, progress-card, completion, and context-update snapshots instead of polling the Session list.

For Codex CLI (`exec`), xangi checks context usage after both streamed and non-streamed responses in regular conversations. If the lookup fails, Chat and Monitor keep the last confirmed value. Usage remains unavailable until the first successful lookup.

The same server exposes schedule management at `http://localhost:<WEB_CHAT_PORT>/schedules`. Expand `予定を追加` to create a schedule or select `編集` on an existing schedule to open its editor. `GET /api/schedules` returns every platform's schedules and scheduler state, while `POST /api/schedules` creates Web, Discord, Slack, or Telegram jobs. Web jobs may include an optional `projectId` and create a fresh Web conversation when they run. `PATCH /api/schedules/:id` changes the job contents or enabled state, and `DELETE /api/schedules/:id` removes a schedule.

AI usage note: Each account window uses a filled bar for actual usage. When an official source supplies the window duration, as Codex does, or the window definition fixes it, as Claude Code's five-hour and weekly windows do, a dashed marker shows expected pace calculated from elapsed time. For Claude Code, xangi shows only the five-hour, weekly, and per-model weekly windows; it does not show extra credit balances or other dollar amounts. Antigravity groups the five-hour and weekly windows under Gemini and third-party models. It does not supply a duration, and an unused bucket may report a moving reset time, so xangi does not estimate pace for Antigravity. Configure Antigravity once with `/statusline "/path/to/xangi/bin/xangi-antigravity-statusline" --data-dir "/absolute/path/to/state"`; the helper atomically stores the official JSON payload in `DATA_DIR/antigravity-status.json` and retains the last official quota when an update omits quota. When Agy reports an estimated session `cost`, the Session detail shows that provider-reported value without xangi estimating an amount or currency.

### External Event Stream and Device Input

xangi exposes response lifecycle events through pull SSE (`GET /api/events/stream`) and small write endpoints for external UI clients (`POST /api/pet/inbox`, `/api/device/inbox`, `/api/terminal/inbox`). When Web reply suggestions are enabled, inbox responses expose generated suggestions through `GET /api/sessions/:id`. See [External Event Stream](events.md) for schemas and examples.

External client messages, including Avatar, resolve the selected Agent (or the Project default Agent) on every send: backend, model, reasoning settings, Local LLM mode, instructions, and workspace. The Agent’s chat mode disables tools.

To connect a desktop companion without enabling the browser UI, set `XANGI_EVENTS_SERVER_ENABLED=true`. The shared server then exposes only health, event streaming, session reads, and inbox routes; Web UI assets and unrelated Web APIs remain unavailable.

| Variable                     | Description                                                                         | Default |
| ---------------------------- | ----------------------------------------------------------------------------------- | ------- |
| `XANGI_EVENTS_SERVER_ENABLED` | Run the companion API without serving the Web UI                                   | `false` |
| `XANGI_EVENTS_ENABLED`       | Set to `false` to disable SSE event streaming (connections return 503)              | `true`  |
| `XANGI_INSTANCE_ID`          | Stable instance identifier. Auto-derived from hostname + `DATA_DIR` hash when unset | `auto`  |
| `XANGI_PET_INBOX_ENABLED`    | Set to `false` to disable pet/device inbox writes                                   | `true`  |
| `XANGI_PET_INBOX_TOKEN`      | Fallback bearer token for pet/device/terminal inbox routes                          | (unset) |
| `XANGI_DEVICE_INBOX_ENABLED` | Set to `false` to disable `/api/device/inbox` and `/api/terminal/inbox`             | `true`  |
| `XANGI_DEVICE_INBOX_TOKEN`   | Bearer token for device/terminal routes; falls back to `XANGI_PET_INBOX_TOKEN`      | (unset) |

### Even Terminal Compatibility API

xangi can also act as a host server for Even G2 Terminal mode (`@evenrealities/even-terminal` compatible). It exposes `/api/prompt`, `/api/events`, `/api/messages`, and related endpoints on the same Web Chat HTTP server. See [External Event Stream#Even Terminal Compatibility API](events.md#even-terminal-compatibility-api).

The Even UI only offers `claude` and `codex` provider labels. xangi accepts those labels for protocol compatibility, but the actual backend is still selected by `AGENT_BACKEND`. To use a different backend / model / Local LLM mode only for Even Terminal traffic, set `XANGI_EVEN_TERMINAL_BACKEND`, `XANGI_EVEN_TERMINAL_MODEL`, and `XANGI_EVEN_TERMINAL_LOCAL_LLM_MODE`. Per-session `CHANNEL_OVERRIDES` entries for `web-chat:<appSessionId>` take precedence over these Even Terminal defaults.

| Variable                             | Description                                                                                                                                | Default                         |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------- |
| `XANGI_EVEN_TERMINAL_TOKEN`          | Dedicated token for the Even Terminal compatibility API. Falls back to `XANGI_DEVICE_INBOX_TOKEN`, then `XANGI_PET_INBOX_TOKEN` when unset | (unset)                         |
| `XANGI_EVEN_TERMINAL_BACKEND`        | Backend default used only for Even Terminal traffic (built-in or linked extension backend ID)                                              | `AGENT_BACKEND`                 |
| `XANGI_EVEN_TERMINAL_MODEL`          | Model default used only for Even Terminal traffic                                                                                          | `AGENT_MODEL` / backend default |
| `XANGI_EVEN_TERMINAL_LOCAL_LLM_MODE` | Local LLM mode default used only for Even Terminal traffic (`agent` / `chat`)                                                              | `LOCAL_LLM_MODE` / `agent`      |
| `XANGI_EVEN_TERMINAL_MAX_CHARS`      | Maximum plain-text response length prepared for the G2 display                                                                             | `400`                           |

### Terminal / Device Sessions (`xangi tool terminal_session`)

`xangi tool terminal_session` creates a Web Chat session and prints inbox and thread-filtered event URLs for an external device or terminal. `xangi tool g2_session` is an alias for Even G2.

```bash
xangi tool terminal_session --base-url http://127.0.0.1:18888 --title "Terminal Session"
xangi tool g2_session --base-url http://127.0.0.1:18888 --title "Even G2 Terminal"
```

### Scheduler

| Variable            | Description          | Default |
| ------------------- | -------------------- | ------- |
| `SCHEDULER_ENABLED` | Enable scheduler     | `true`  |
| `STARTUP_ENABLED`   | Enable startup tasks | `true`  |

`SCHEDULER_ENABLED=false` disables execution and all list/add/update/remove entry points without deleting `schedules.json`. Setting it back to `true` and restarting resumes saved enabled schedules.

### GitHub App Authentication (Optional)

When GitHub App settings are configured, installation tokens are auto-generated on each `gh` CLI execution. No PAT or `gh auth login` needed.

| Variable                      | Description           |
| ----------------------------- | --------------------- |
| `GITHUB_APP_ID`               | GitHub App ID         |
| `GITHUB_APP_INSTALLATION_ID`  | Installation ID       |
| `GITHUB_APP_PRIVATE_KEY_PATH` | Private key file path |

Without these settings, existing `gh` authentication (`gh auth login` / `GH_TOKEN`) is used as-is.

**Docker:** The private key is auto-mounted to `/secrets/github-app.pem`. Set the host-side path in `.env`.

**`gh` / `git` wrappers:** When GitHub App authentication is enabled, xangi generates `/tmp/xangi-gh-wrapper/gh` and `/tmp/xangi-gh-wrapper/git`, then pins that directory to the front of the `PATH` passed to AI agents. It also re-applies the same setting through `BASH_ENV`, so non-interactive shells are less likely to rebuild `PATH` back to the regular `gh` / `git`.

The `gh` wrapper fetches a short-lived installation token from `/github-token` on each run and passes it to the real `gh` as `GH_TOKEN`. The `git` wrapper bypasses the existing `gh auth git-credential` helper and returns an installation token from `/github-token` as the `x-access-token` user only when Git asks for GitHub HTTPS credentials. SSH remotes are not affected.

**Runtime check:**

```bash
curl -i "$XANGI_TOOL_SERVER/github-token"
```

- `200 OK`: GitHub App authentication is enabled
- `404 {"error":"GitHub App is not configured"}`: this is a configuration or restart issue, not a missing implementation. Set `GITHUB_APP_*` in `.env`, then restart xangi
- `500`: token generation failed due to the private key, App ID, Installation ID, or GitHub API call

**Security:**

- The private key is loaded into memory at startup and is not directly accessible as a file by the AI agent
- Token generation is performed via the tool-server's HTTP endpoint (`/github-token`), and the AI agent can only obtain short-lived installation tokens (valid for 1 hour)
- If token generation fails, it does NOT fall back to PAT — it errors out

### OpenCode (when `AGENT_BACKEND=opencode`)

The OpenCode backend runs `opencode run --format json --agent build` and translates its JSON events into xangi streaming output and tool history. With the default `SKIP_PERMISSIONS=true`, xangi passes `--auto` for unattended execution. Set `SKIP_PERMISSIONS=false` for untrusted workspaces.

`AGENT_MODEL` is passed to `--model` in OpenCode's `provider/model` form. Per-channel effort is passed through `--variant` using the standard `none|minimal|low|medium|high|xhigh|max` names that actually exist for the selected model, and the provider session is passed through `--session`, so later turns in the same xangi session resume the OpenCode conversation. For a custom provider, define model variants whose names match the effort values you intend to use. xangi also treats an OpenCode JSON `error` event as failure even when the process exits with status 0.

OpenCode itself loads workspace `AGENTS.md` files and `.agents/skills`. For a custom provider or OpenAI-compatible endpoint, set `OPENCODE_CONFIG` to the absolute path of its configuration file. When you select a local OpenAI-compatible endpoint in `xangi setup`, xangi generates this config together with `low`, `medium`, `high`, and `max` variants.

### Cursor CLI (when `AGENT_BACKEND=cursor`)

The Cursor CLI backend uses the `cursor-agent` command. Non-interactive runs use `cursor-agent -p ... --output-format json`; streaming uses `--output-format stream-json --stream-partial-output`.

Set `CURSOR_API_KEY` when Cursor CLI automation needs API-key authentication. This value is passed only to the Cursor CLI child process.

The Cursor CLI backend passes `--trust` by default so non-interactive xangi runs do not stop on a workspace trust prompt. Set `CURSOR_TRUST_WORKSPACE=false` when running in an untrusted workspace.

The Cursor CLI backend also passes `--force` by default, matching xangi's default `SKIP_PERMISSIONS=true` behavior for Codex / Claude Code and avoiding permission waits in non-interactive chat runs. Set `CURSOR_FORCE=false` for interactive use or untrusted workspaces.

### Grok CLI (when `AGENT_BACKEND=grok`)

The Grok CLI backend uses xAI's `grok` command. Non-interactive runs use `grok --no-auto-update -p ... --output-format json`; streaming uses `--output-format streaming-json`.

Authentication depends on a local `grok login` session or `XAI_API_KEY`. `XAI_API_KEY` is passed only to the Grok CLI child process.

When `SKIP_PERMISSIONS=true` (the default), xangi passes `--always-approve` to avoid tool approval prompts in non-interactive chat runs. This is intended for personal use in trusted workspaces.

### Antigravity CLI (`AGENT_BACKEND=antigravity`)

To use a Google AI Studio key, set `GEMINI_API_KEY` in xangi's `.env`, Connections and API Keys, or `xangi settings`, then restart xangi. Without an effective key, Agy keeps its existing authentication behavior. To override a key saved in the settings UI, explicitly set `GEMINI_API_KEY=` in the environment or `.env` and restart xangi. With a key, xangi passes it as an environment variable and selects the Gemini provider for regular replies, streaming, and model discovery using the session-only `--settings '{"modelProvider":"gemini"}'`. This requires an Agy version that supports both that option and Gemini API key authentication. xangi does not modify persistent Agy settings or fall back to account sign-in after an authentication failure. [Official Agy authentication guide](https://antigravity.google/docs/install#using-a-gemini-api-key)

Guided setup and `xangi rescue` also load the saved key and use the same authentication selection. The CLI gives the `.env` value precedence, including an explicit blank that disables the saved key.

To choose an API model, set a Gemini API model ID such as `ANTIGRAVITY_API_MODEL=gemini-3.5-flash-lite` in `.env`. When a key is effective, xangi registers this model for the Agy session and explicitly selects it by default for regular replies, streaming, setup, and rescue. A model selected for the conversation takes precedence. No shared Agy settings file or executable adapter is required. Leaving this variable unset preserves Agy's existing model selection. Starting with Agy 1.6.2, the Gemini API key default is the top recommended Gemini model. Pin an available model ID to avoid changes in behavior and cost when the recommendation changes.

The configured model appears in model discovery and is prioritized before Discord's 25-choice limit. Type part of a model name to filter other choices. A free API key does not grant access to every model: check [model pricing](https://aistudio.google.com/docs/pricing) and your project's rate limits. Registering a key does not make a model with zero free-tier quota usable.

An inherited shell `GEMINI_API_KEY` also opts in. xangi reports the Agy authentication mode at startup when a key takes effect or Antigravity is the default backend. Connections and API Keys shows when an explicitly empty environment value overrides a saved key.

Usage and billing belong to the Gemini API project. With a key configured, Monitor does not fetch Agy account quotas or display old statusline quota snapshots. Removing the key restores the previous behavior. If Agy cannot find a previous conversation (for example, after switching authentication) and xangi can confirm that the turn never started, xangi retries the request once without the old conversation history and notes the switch in the reply. If resuming fails for another reason, start a new conversation. Check the [official FAQ](https://antigravity.google/docs/faq) and applicable terms before using any authentication method.

Starting with Agy 1.5.7, headless runs without a saved agent mode start in Auto where available. To retain Default, leave `ANTIGRAVITY_MODE` unset and select Default under Agent Mode in Agy's `/config` as the same OS user that runs xangi. This saves `agentMode: ""`. After upgrading, check permissions with a representative unattended task. `SKIP_PERMISSIONS=true` does not bypass protected commands or administrator approval policies.

When `/models antigravity` shows “モデルIDで指定” (select by model ID), choose the listed ID and leave effort unset. Examples observed on Agy 1.6.0 include Gemini 4 Neon (`gemini-4-neon-xhigh`) and Hydrogen (`gemini-4-hydrogen-xhigh`). You can also select Low, Medium or High by choosing the corresponding model ID (for example, `gemini-4-neon-high`) and leaving effort unset. The `none`, `xhigh` and `max` values in `agy --help` are not guaranteed for every model, so xangi limits independent Antigravity effort settings to `low`, `medium` and `high`.

In [Agy 1.6.4](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.6.4), Show Headless Sessions (`showHeadlessSessions`, on by default) controls whether `/resume` and `agy agentview` list non-interactive sessions. Exact resume by ID still works. New headless runs remain hidden from conversation search, ACP `session/list` and Remote Control lists and notifications until you send a turn in the interactive CLI or ACP. xangi resumes by ID; no setting change is required.

In 1.6.0, `--server` is for interactive local sessions only and is rejected with `-p`. No server startup or shared settings changes are needed for xangi. On macOS or Linux, this optional test checks the explicit rejection and server status after JSON and stream-json output for `off`, `attach` and `auto-start`. It uses the built-in `/config` command with a temporary HOME and dummy key, without prompting a model.

The following test requires **Agy 1.6.0 or later**.

```sh
XANGI_TEST_AGY_SHARED_SERVER="$(command -v agy)" npx vitest run tests/antigravity-shared-server.test.ts
```

Shared timeout error notifications stay short and exclude the partial answer. Ordinary Discord replies explicitly include it, adding an omission marker when the combined message exceeds 2,000 characters. Ordinary Telegram replies split the partial answer into messages. Scheduled runs and other commands using shared error notifications show only the short notice. Partial answers and raw JSON output are excluded from ordinary Error inspection and JSON serialization. Unknown stderr `AGY_ERROR.reason` values remain diagnostic-only and do not impose a termination reason or prohibit retry.

Agy 1.5.0 print timeouts exit with code 3 and remain failures without automatic retries. xangi distinguishes `finished_reason: print_timeout`, displays the returned partial response with an unfinished-turn notice, and retains streamed text when the final response is empty. Validated `AGY_ERROR` diagnostics, including `reason` and task names present in the error text, are retained. Chat display limits still apply. A failed conversation ID is diagnostic only; it does not automatically establish a new channel binding or resume work.

Although 1.5.0 removes the hidden 30-minute limit when no timeout is specified, xangi still supplies `--print-timeout` and enforces its own execution deadline. Older exit-0 `SUCCESS` partial responses retain their existing compatibility behavior.

The default print-timeout margin allows time for startup and shutdown but does not guarantee delivery of partial output. If MCP initialization or other startup work exceeds this margin, shorten `ANTIGRAVITY_PRINT_TIMEOUT` further. An explicitly configured value is used unchanged.

Agy 1.1.28 may return partial output with exit code 0 and `SUCCESS` when its print timeout expires. At process exit, xangi checks stderr for `[agy] print timeout after ... with turn in progress; returning partial output`, preserves the answer and conversation ID, and adds an unfinished-answer notice, including when the answer is empty. Nonzero exits, ordinary errors, and missing final result events remain errors. Request continuation in the same conversation; xangi does not automatically resend the task.

URL fetching requires approval by default starting with 1.1.28. If unattended execution reports denied actions, grant access to the required URL through Agy's interactive permission settings or approval prompt, then request the task again. xangi does not automatically bypass permissions. Verify access with a read-only request for the intended URL under the same operating-system user and working directory.

Agy 1.1.28 retries transient API errors for longer. If time limits are insufficient, check both xangi's `TIMEOUT_MS` and Agy's `ANTIGRAVITY_PRINT_TIMEOUT`; the latter defaults to the former minus 30 seconds, capped at 10% of the total budget for short requests. If xangi's deadline fires first it terminates the process. To allow Agy to return partial output, give it a shorter deadline and leave time for shutdown, for example `TIMEOUT_MS=1800000` and `ANTIGRAVITY_PRINT_TIMEOUT=1740s`. Adjust this margin for the environment.

When an Agy 1.1.27+ JSON or stream-json final result contains `denied_actions`, xangi appends a notice naming the operations that permissions prevented. A `SUCCESS` result with an empty response returns this notice as the answer. This does not retry the task or change permissions. Older versions without the field retain their existing behavior.

For personal sign-in, Agy 1.5.28 and later support `agy login --status`. Over SSH (for example, on a Raspberry Pi), run `agy login --no-browser` on the remote host, open the displayed URL in your local browser and paste the authorization code into the remote terminal. xangi checks `agy login --status` first and uses `agy models` only when an older CLI rejects the command or flag. API key mode skips the personal login check.

Chat and Monitor sum the input, output and cache counts in statusline `current_usage` and show the percentage of raw model capacity. The separate `Agy 50%` figure is reported by Agy. Since 1.5.30 it uses the auto-compaction ceiling, so the percentages can differ. xangi never infers token counts from a percentage alone. With personal sign-in on Agy 1.x starting at 1.5.31, completed conversations without a fresh measurement use ACP `/usage` in the background. This does not replay history or call the model. Unsupported versions and failed probes leave the display unchanged. API key mode and secret conversations skip this check.
When only a percentage is available, older Monitor versions on connected instances show the conversation’s context usage as unavailable.

The Chat progress bar matches the first percentage: the share of raw model capacity when token counts are available, otherwise [the percentage reported by Agy](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.30).

The statusline `conversation_title` is stored as supplemental information on the latest Antigravity session matching `conversation_id`. Monitor details display it as the provider conversation name without replacing the xangi title. It refreshes during usage retrieval using the existing statusline configuration. When there is no execution evidence, Monitor can also show the model reported by the statusline (`model.display_name` and `model.id`). Since 1.6.4 the ID may differ from the label. This is not proof of which model served a turn under Auto. It never replaces execution history.

Monitor reads account quota without starting a conversation using `agy usage --output-format json` (Agy 1.5.22 or later). It uses `agy --print /usage --output-format json` only when an older Agy rejects the `usage` subcommand as unsupported. If live quota is unavailable, Monitor falls back to the saved statusline snapshot. All paths identify the shared Gemini quota, Gemini 4 Argon quota, and shared Claude/GPT quota by bucket ID rather than display name. The `gemini-argon-wtu-weekly` bucket verified in Agy 1.4.0 appears as a dedicated Argon quota with its weekly usage and reset time; no five-hour bucket is invented. The official response describes Argon as a separate quota on Pro and part of the larger Gemini quota on Ultra. xangi displays only the buckets actually returned, without inferring them from the plan name, and preserves unknown buckets.

The temporary model consultation syntax `/model <name> <prompt>` added in 1.1.27 is for the interactive CLI. Testing `agy -p '/model <name> <prompt>' --output-format json` on 1.1.27 returned `/model takes no arguments` with exit code 2, so xangi does not support it through headless execution. The default `--disable-slash-commands` behavior remains enabled.

The Antigravity backend uses Google's `agy` command. Install it with `curl -fsSL https://antigravity.google/cli/install.sh | bash` and complete the first-run `agy` authentication flow.

Non-interactive execution uses `agy --print-timeout <timeout> --output-format json -p ...`. Structured output became an official Agy CLI feature in 1.1.8, and xangi is also verified against real 1.1.12 output. xangi reads `status`, `response`, and `conversation_id` from the final JSON and returns `conversation_id` as the provider session. Set `ANTIGRAVITY_PRINT_TIMEOUT` to control agy's own print-mode timeout. When unset, it reserves up to 30 seconds (at most 10% of the total budget) before xangi's execution timeout, normally producing `1770s`. xangi passes `--model` when `AGENT_MODEL` is set and `--conversation` when a provider session id is available. When a workdir is configured, it also passes `--add-dir .` for that same child-process cwd.

For streaming, xangi uses `--output-format stream-json`. It emits `step_update.text_delta` incrementally and retains the `conversation_id` from `init` and `result` as the provider session. Tool `ACTIVE` events are reported as progress. A tool-level `ERROR` does not immediately fail the conversation because the agent may recover; xangi waits for the final `result` event. `tool_info.output` and `subagent_info` are accepted for schema compatibility, but xangi does not copy potentially large or sensitive tool output directly into chat or replace the root session with a child conversation ID.

The earlier structured-output implementations in Agy CLI 1.1.2 through 1.1.7 remain supported for compatibility. If 1.1.2 ignores `stream-json` and returns plain text, xangi uses that output as the final response without executing the prompt again. If an even older agy explicitly reports that `--output-format` is unsupported, xangi retries once in legacy plain-output mode. The detected capabilities are cached for the runner. xangi does not retry ordinary execution errors such as timeouts, authentication or quota errors, or an invalid model.

Agy CLI 1.1.9 and later expand slash commands and skills in print mode. To keep each xangi platform's command parser authoritative, xangi probes `agy --help` and passes `--disable-slash-commands` when supported. Confirmed supported or unsupported results are retained by the runner. The help probe stops after five seconds; after a timeout, spawn failure, or abnormal exit, the current execution continues without the flag and the next request probes again. If the user presses Stop during the probe, xangi cancels the current execution without starting the real prompt. xangi never resends a real prompt to detect this capability. Set `ANTIGRAVITY_DISABLE_SLASH_COMMANDS=false` to leave expansion behavior to Agy.

After a five-second help timeout, xangi sends SIGTERM and escalates to SIGKILL one second later. If the parent exited before the timeout while descendants retained its pipes, xangi also treats it as exited. Once the parent exits, xangi destroys its stdout/stderr readers even if descendants keep the pipes open. If exit is still unconfirmed one second after SIGKILL, xangi fails without retrying help or starting the real prompt, avoiding overlapping processes.

Headless Agy waits for MCP initialization before emitting the `init` event. If execution remains between the `Streaming` log and `init`, inspect the Agy log and MCP server startup state.

Set `ANTIGRAVITY_MODE=accept-edits|auto|plan` to choose Agy's execution mode explicitly; leaving it unset inherits Agy's settings. Configuration is validated and normalized at startup regardless of the selected backend. Invalid values warn and are treated as unset, or fail startup with `XANGI_CONFIG_STRICT=true`. The existing help probe also checks for `--mode`. A transient failure retries only the help probe once within the same request. Each probe has a five-second deadline, and a timed-out process is stopped before retrying. Confirmed unsupported CLIs, two failed probes, and cancellation prevent the real prompt from starting. The task itself is never resent for detection. Since Agy 1.3.2, `--dangerously-skip-permissions` skips only tool approvals and no longer approves implementation plans. Use `ANTIGRAVITY_MODE=accept-edits` to avoid plan review in unattended runs. `auto` can still request approval, while `plan` follows the Artifact Review setting. Also set `SKIP_PERMISSIONS=false` to use Auto's tool review. Leaving it `true` passes the skip-approval flag, but Agy 1.5.2+ still enforces protected-command checks and administrator policies.

Agy 1.4.3 fixes ordinary file writes and edits rejected because of blank artifact details, along with failures to create empty files. xangi retains its workspace-write guidance and one-time recovery for older versions and other artifact-path errors.

To validate workspace writes with an installed and authenticated Agy, run the following from the repository root. Regular tests skip this check. Before any model turn, the test checks `--version` using the same executable as the runner. Versions below 1.4.3, failed checks, and unrecognized version formats fail with an explanation without calling the model. It consumes AI quota and may leave conversations in Agy's history. It uses your existing Agy authentication, plugins, and MCP configuration, so run it in a trusted test environment. Using `accept-edits` and skipped tool approvals, it checks creation, editing, and empty-file creation in a temporary directory through both JSON and stream-json, and verifies that xangi's write recovery did not run. Only the test's temporary directory is removed; Agy conversation history, logs, and other provider data are not deleted. `DATA_DIR` redirects statusline helpers that use the inherited value, but does not override helpers with an explicit destination or isolate already-imported xangi modules. This is not a sandbox that disables plugins or MCP servers.

```bash
agy --version
XANGI_TEST_AGY_LIVE=true npx vitest run tests/antigravity-workspace.integration.test.ts
```

On Agy 1.4.3, the observed `agy --version` stdout is just `1.4.3` followed by a newline; a captured fixture verifies this format. Live tests target stable releases and intentionally reject prereleases, including newer release lines such as `1.5.0-beta`.

If agy exits successfully with empty stdout, xangi surfaces timeout, quota, authentication, or other details written to stderr as the error message.

If Agy 1.6.6 or later explicitly reports that authentication is required in headless mode, run `agy login` as the account running xangi or check `GEMINI_API_KEY` in API key mode. An authentication timeout alone does not imply missing credentials. xangi reports Agy 1.6.7 content safety blocks in Japanese without automatically resending the request.

Agy 1.2.6 and later may write a structured `AGY_ERROR: { ... }` line to stderr and exit with code 3. When stdout has no usable error, xangi uses the validated `short_error` and retains `status`, `code_kind`, `error_code`, `retryable`, and `error_id` as nested Antigravity diagnostic metadata. A useful stdout error still takes precedence. Malformed markers and older plain stderr keep the previous fallback behavior.

For scheduled tasks, `retryable: false` prevents a network retry. A true or absent flag leaves the existing network checks in place; the flag alone never triggers a retry. Regardless of the flag, xangi does not replay a stream after observing a tool call or response text, retry failed workspace recovery, or retry explicitly terminated turns such as timeouts and interruptions. In the Agy 1.6.4 proxy connection refusal test, `finished_reason: "error"` prevents a retry even with `retryable: true`.

When `SKIP_PERMISSIONS=true` (the default), xangi passes `--dangerously-skip-permissions` to avoid blocking on permission prompts in non-interactive chat operation. Use this only for trusted personal workspaces.

### GitHub Copilot CLI (`AGENT_BACKEND=github-copilot`)

Install GitHub's official `copilot` command separately, then authenticate with `/login` in the interactive CLI or `COPILOT_GITHUB_TOKEN`. xangi does not bundle the CLI. It consumes `--output-format json --stream on` JSONL and resumes conversations with `result.sessionId`.

When `SKIP_PERMISSIONS=true` (the default), xangi passes `--yolo` for the same non-interactive agent behavior as the other CLI backends, allowing all tools, paths, and URLs. Use this only for trusted personal workspaces. With `SKIP_PERMISSIONS=false`, `COPILOT_PERMISSION_MODE` applies: `read-only` exposes only `view`, `glob`, and `grep`, while `workspace-write` additionally exposes `edit` and `create`. Neither restricted mode exposes shell, URL, or MCP tools, and both disallow the system temp directory. When set, `COPILOT_MAX_AI_CREDITS` is passed as a per-session soft limit (minimum 30); it is omitted when unset.

### Local LLM (when `AGENT_BACKEND=local-llm`)

| Variable                                | Description                                                                            | Default                                                          |
| --------------------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `LOCAL_LLM_BASE_URL`                    | LLM server URL                                                                         | `http://localhost:11434`                                         |
| `LOCAL_LLM_MODE`                        | Preset (`agent` / `chat`)                                                              | `agent`                                                          |
| `LOCAL_LLM_TOOLS`                       | Tool execution                                                                         | `true`                                                           |
| `LOCAL_LLM_SKILLS`                      | Skill list injection                                                                   | `true`                                                           |
| `LOCAL_LLM_XANGI_COMMANDS`              | XANGI_COMMANDS injection                                                               | `true`                                                           |
| `LOCAL_LLM_MODEL`                       | Model name                                                                             | -                                                                |
| `LOCAL_LLM_API_KEY`                     | API key (if required by vLLM, etc.)                                                    | -                                                                |
| `LOCAL_LLM_THINKING`                    | Enable thinking model reasoning                                                        | `false`                                                           |
| `LOCAL_LLM_REASONING_EFFORT`            | Default OpenAI-compatible `reasoning_effort` (overridden per channel)                   | unset (provider default)                                         |
| `LOCAL_LLM_MAX_TOKENS`                  | Maximum tokens (per-request `max_tokens`)                                              | `8192`                                                           |
| `LOCAL_LLM_NUM_CTX`                     | Context window size (Ollama; also used as the basis for context budget calculation)    | Model default                                                    |
| `LOCAL_LLM_TEMPERATURE`                 | Sampling temperature (0 for deterministic; useful to suppress agent-mode format drift) | Model default                                                    |
| `LOCAL_LLM_CONTEXT_MAX_CHARS`           | Maximum history characters (explicit; auto-derived from `LOCAL_LLM_NUM_CTX` if unset)  | Auto-derived                                                     |
| `LOCAL_LLM_SYSTEM_PROMPT_BUDGET_TOKENS` | Tokens reserved for the system prompt (used in derivation)                             | `8000`                                                           |
| `LOCAL_LLM_OUTPUT_BUDGET_TOKENS`        | Tokens reserved for one response (used in derivation)                                  | `4096`                                                           |
| `LOCAL_LLM_SAFETY_MARGIN_TOKENS`        | Safety margin tokens (used in derivation)                                              | `1000`                                                           |
| `LOCAL_LLM_CONTEXT_KEEP_LAST`           | Recent-message target for message/character triggers; token budget takes priority                                      | `10`                                                             |
| `LOCAL_LLM_TOOL_RESULT_MAX_CHARS`       | Max chars for tool results when inserted                                               | `4000`                                                           |
| `LOCAL_LLM_MAX_SESSION_MESSAGES`        | Non-token fallback trigger for compaction                                               | `50`                                                             |
| `LOCAL_LLM_COMPACTION_THRESHOLD_RATIO`  | Batch-compaction trigger ratio relative to `LOCAL_LLM_NUM_CTX`                         | `0.30`                                                           |
| `LOCAL_LLM_COMPACTION_KEEP_TOKENS`      | Recent-history token budget, capped at half the trigger; latest turn stays intact                              | 10% of `NUM_CTX` (2000–12000)                                   |
| `LOCAL_LLM_COMPACTION_COOLDOWN_MS`      | Retry delay after summary or checkpoint persistence failure                            | `60000`                                                          |
| `LOCAL_LLM_IMAGE_ESTIMATE_TOKENS`       | Estimated tokens per image for compaction planning                                     | `2048`                                                           |
| `LOCAL_LLM_TOOL_SEARCH_ENABLED`         | Enable tool deferred loading (`tool_search`)                                           | `true`                                                           |
| `LOCAL_LLM_TOOL_SEARCH_LIMIT`           | Max tools returned per `tool_search` call                                              | `8`                                                              |
| `LOCAL_LLM_ALWAYS_LOADED_TOOLS`         | Always-loaded tool names (comma-separated). Tools not listed are deferred              | `read,write,edit,exec,glob,grep,send_file,web_fetch,tool_search` |
| `LOCAL_LLM_LOOP_SIMILAR` | Similar-loop detection (`on` / `off`); three consecutive identical calls are always blocked | `on` |
| `LOCAL_LLM_LOOP_SIMILAR_THRESHOLD` | Similarity threshold (greater than 0 and at most 1) | `0.85` |
| `LOCAL_LLM_LOOP_SIMILAR_MATCH_COUNT` | Prior similar matches before blocking (positive integer, excludes current call) | `2` |
| `LOCAL_LLM_LOOP_WINDOW` | Similarity history only (at least match count, at most 1024) | `8` |
| `EXEC_TIMEOUT_MS`                       | Exec tool timeout (milliseconds)                                                       | `120000`                                                         |
| `WEB_FETCH_TIMEOUT_MS`                  | web_fetch tool timeout (milliseconds)                                                  | `15000`                                                          |
| `LOCAL_LLM_READ_MAX_BYTES`              | read tool file size limit (bytes)                                                      | `524288` (512KB)                                                 |
| `LOCAL_LLM_READ_JSON_MAX_BYTES`         | read tool JSON file size limit (bytes)                                                 | `5120` (5KB)                                                     |
| `LOCAL_LLM_WRITE_MAX_BYTES`             | write tool content size limit (bytes)                                                  | `524288` (512KB)                                                 |

Loop settings are read when the runner is created. Invalid numbers or a window smaller than the match count reset all three numeric settings to defaults while preserving `off`. Empty values use their individual defaults; any value other than `off` enables `LOCAL_LLM_LOOP_SIMILAR`. Comparisons stay within the same tool. For `read`, only matching target paths resolved against the workspace count as similar. Existing symlink aliases resolve to the same target; path digits and case are preserved rather than uniformly normalized away. Sequential reads of different files are allowed. `exec` retains similarity checks on the entire command; use `LOCAL_LLM_LOOP_SIMILAR=off` to work around false positives when changing target files. Three consecutive identical calls remain blocked, and successful write/edit calls still reset history.

For hybrid Qwen3 models on local OpenAI-compatible servers (vLLM/SGLang), `LOCAL_LLM_THINKING` is sent as `chat_template_kwargs.enable_thinking` for both streaming and non-streaming requests. Explicit `reasoning_effort` takes priority: `none` disables thinking, other values enable it. Channel/per-call effort overrides the environment default. This extension applies to model names beginning with `qwen3` (optionally after a namespace), excluding names containing `thinking`; arbitrary aliases require server-side configuration. OpenRouter, Ollama and other model families retain their existing behavior. Thinking consumes the same output token budget as the answer; test with an adequate budget before enabling it.


### Slack

| Variable | Description |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------- |
| `SLACK_BOT_TOKEN` | Slack Bot Token (xoxb-...) |
| `SLACK_USER_TOKEN` | Optional user OAuth access token for explicit `--as user` operations |
| `SLACK_APP_TOKEN` | Slack App Token (xapp-...) |
| `SLACK_ALLOWED_USER` | Allowed user ID |
| `SLACK_AUTO_REPLY_CHANNELS` | Channel IDs to respond without mention |
| `SLACK_REPLY_IN_THREAD` | Reply in threads (default: `true`) |
| `SLACK_REPLY_IN_CHANNELS` | Channel IDs to post replies directly in the channel even when thread replies are enabled (comma-separated) |
| `SLACK_COMPLETION_NOTIFY_AFTER_MS` | Minimum elapsed time before sending a completion notice for non-thread Slack turns (ms) | `10000` |
| `SLACK_REPLY_SUGGESTIONS` | Show a user-only `返信候補` button for reply suggestions | `false` |
| `SLACK_REPLY_SUGGESTIONS_COUNT` | Number of reply suggestions (1-5) | `3` |

## Running Multiple Instances

The Gitless managed distribution currently supports one instance per OS user. Re-running the installer as the same user updates and reconfigures the existing instance instead of creating a second one. Separate computers or separate OS users have independent home, configuration, state, workspace, and service locations and can each run the normal install command. Named managed instances within one OS user are not supported yet.

The guidance below is for developers running multiple Git source checkouts, PM2 processes, or Docker containers. Do not apply it directly to the Gitless managed distribution.

If you run multiple xangi instances on the same machine (e.g. one for production and one for development), **always give each instance its own `DATA_DIR`**. The default is `${WORKSPACE_PATH}/.xangi/`; sharing this between instances causes `sessions.json` to be overwritten back and forth, which can silently wipe out newly created sessions (because a long-running process keeps the stale in-memory list and writes it back).

If you run multiple instances under PM2, also give each instance a unique `XANGI_PROCESS_NAME`. `DATA_DIR` is the internal state namespace, `XANGI_INSTANCE_ID` is the logical ID for events and inter-instance-chat, and `XANGI_PROCESS_NAME` is the external name used by PM2 / service commands. In normal deployments, `XANGI_PROCESS_NAME` can be the same value as `XANGI_INSTANCE_ID`.

### Recommended layout

```bash
# Production
WORKSPACE_PATH=/home/user/ai-assistant-workspace
XANGI_INSTANCE_ID=xangi-prod
XANGI_PROCESS_NAME=xangi-prod
# DATA_DIR omitted → /home/user/ai-assistant-workspace/.xangi/

# Development (xangi-dev)
WORKSPACE_PATH=/home/user/ai-assistant-workspace
XANGI_INSTANCE_ID=xangi-dev
XANGI_PROCESS_NAME=xangi-dev
DATA_DIR=/home/user/xangi-dev/.xangi   # ← isolated explicitly
```

Sharing `WORKSPACE_PATH` itself is fine (you may want skills/memory in one place). **Separating `DATA_DIR` and `XANGI_PROCESS_NAME`** avoids collisions in both state files and PM2 operations.

### Startup locking

At startup, xangi creates `DATA_DIR` when necessary and then acquires an exclusive `proper-lockfile` lock. If another process already holds the same `DATA_DIR`, or if permissions or another error prevent locking, xangi aborts startup to protect sessions and settings.

```
Error: Another xangi process is using the same dataDir: /path/to/.xangi. Stop the other process or set a separate DATA_DIR.
```

When you see this message, stop one of the instances or separate `DATA_DIR` and restart. xangi does not start external connections or the scheduler without the lock.

The lock heartbeat updates the mtime every 30 seconds. Locks that haven't been updated for 60 seconds are treated as stale and the next startup forcibly takes them over, so locks left behind by crashes or SIGKILL are auto-reclaimed — no manual cleanup is required.

## Main data locations

Unless set explicitly, `DATA_DIR` below is `<WORKSPACE_PATH>/.xangi`. Use the corresponding `DATA_DIR` for each instance. A registered workspace is where the AI works; it is not where conversation history or agent settings are stored.

| Data | Location | Contents |
| --- | --- | --- |
| Workspace registry | `DATA_DIR/workspaces.json` | Names, actual directory paths, the default workspace, and channel bindings |
| Project and agent settings | `DATA_DIR/project-catalog.json` | Shared instructions and each agent's basic instructions, AI settings, and workspace ID. Both collections share one file |
| Session index and associations | `DATA_DIR/sessions.json` | Conversation ID, platform, selected agent, project, workspace, and other metadata. It does not contain the conversation text |
| Conversation transcripts | `DATA_DIR/logs/sessions/<appSessionId>.jsonl` | Requests, replies, and errors for each parent or child session. A child has its own Web session |
| Local LLM history compaction | `DATA_DIR/logs/session-compactions/<appSessionId>.jsonl` | Recovery checkpoints when history is compacted; not shown in the normal chat view |
| Child agent and Agent Run records | `DATA_DIR/agent-runs.json` | Run ID, task, agent, status, result, `appSessionId`, execution workspace, and other run metadata |
| Tool trajectory | `<execution workspace>/logs/tool-trajectory/<appSessionId>.jsonl` | Tool events when logging is enabled and a file was actually created. Separate from the transcript |
| Schedules and triggers | `DATA_DIR/schedules.json`, `DATA_DIR/trigger-receipts.json` | Schedule definitions and trigger delivery receipts |
| Web and chat runtime settings | `DATA_DIR/settings.json` | Reply suggestions, per-channel options, and other runtime settings |
| Extensions | `DATA_DIR/extensions.json`, `DATA_DIR/extension-sources.json`, `DATA_DIR/extension-favorites.json` | Linked extensions, sources, and sidebar favorites |
| Antigravity usage | `DATA_DIR/antigravity-status.json` | Usage snapshot when statusline integration is configured |
| Received attachments | `DATA_DIR/media/attachments/` | Stored attachments; contents depend on the platform and retention settings |

To inspect a delegated run, find its run ID in `agent-runs.json`, read its `appSessionId`, then open `logs/sessions/<appSessionId>.jsonl`. Parent and child conversations are separate files. A run has a `trajectoryPath` only when the tool trajectory file exists. The parent's full conversation is not automatically shared with the child.

Files in a registered workspace, such as `AGENTS.md`, `skills/`, and AI-created outputs, remain in that workspace directory. Check each extension's documentation for its own artifacts and state. Startup configuration and credentials are separate from the table: a source checkout uses `.env`, while a managed installation uses its config directory. For backups, check the running instance's `DATA_DIR`, the relevant workspaces, and startup configuration separately.

## Session Retention

By default, **all session history is kept** (each `sessions.json` entry is only a few hundred bytes, so long-term growth is negligible).

If you want to clean up old sessions, set `XANGI_SESSION_RETENTION_DAYS` to a number of days; sessions older than that (based on `updatedAt`) are pruned at startup.

```bash
XANGI_SESSION_RETENTION_DAYS=90    # prune sessions older than 90 days at startup
XANGI_SESSION_RETENTION_DAYS=0     # never prune (same as default)
```

Note: conversation transcripts (`logs/sessions/`) and tool trajectory logs (`logs/tool-trajectory/`, managed separately via `TOOL_TRAJECTORY_LOG_RETENTION_DAYS`) are not affected by this setting.

## Options

### AI CLI Permissions

xangi **skips permission confirmations by default** (`SKIP_PERMISSIONS=true`). Because Discord/Slack/Web chat invocations are non-interactive, there's no human to answer permission prompts; tasks would hang otherwise.

`SKIP_PERMISSIONS` is controlled by the administrator in `.env`. Chat users cannot override it per message; `!skip` and `/skip` are not available.

> **⚠️ Security note:** In untrusted workspaces or multi-user environments, set `SKIP_PERMISSIONS=false` and review the sandbox and permission controls provided by the selected AI CLI.

## Troubleshooting

### "Prompt is too long" Error

**Symptom:** All messages in a specific channel return "Error occurred: Prompt is too long".

**Cause:** The session conversation history has exceeded the Claude Code (Agent SDK) context limit. Normally, the Agent SDK automatically compresses context, but if a session terminates abnormally, the state can become corrupted and unrecoverable.

**Solution:**

1. Run the `/new` command in the affected channel to reset the session
2. If that doesn't resolve it, restart xangi (`./bin/xangi service restart`)

Remote workers support `xangi worker install --pair`, `restart`, and `status` on macOS and Linux/WSL2. Linux/WSL2 requires a systemd user manager. See [remote workers](remote-workers.md).

### Execution model and history

`runtime_settings backend --action status` and Web Chat `/backend status` distinguish the settings for the next run from the current conversation's most recent execution evidence. The latest execution shows effort state for every backend: a provider-confirmed effective value when available, an unconfirmed value explicitly supplied by xangi, or delegated/unknown when neither is available. A configured name or alias alone does not confirm the model or effort actually used.

Every backend records configured and provider-reported model and effort values, evidence sources, start/update times, and completion or failure for each turn. Provider-reported values are confirmed; configuration-only values remain unconfirmed; unavailable values remain unknown. Multiple models reported during one run are retained.

Codex obtains effective effort from the target turn's rollout, Grok from its main-session history, and Antigravity from an effort-bearing model ID confirmed by the stream. If the provider does not report an effective value, as with Copilot `auto`, xangi leaves it unknown instead of estimating it.

Open **モデル実行履歴** (model execution history) in the Web Chat conversation or Monitor details to inspect individual turns. Historical sessions without evidence remain unknown and never inherit today's defaults. This does not automatically reconstruct runs made before this feature was installed.

For historical Codex runs with retained rollout files, run `npx tsx scripts/recover-codex-model-history.ts --sessions /data/sessions.json --transcripts /data/logs/sessions --session APP_SESSION_ID` to inspect recovery candidates as JSON (dry-run by default; use `--codex-home DIR` for a custom location). Evidence must match the original workspace path, provider session, and timestamps. Stop the target xangi runtime before adding `--apply-offline`. Application uses a backup and atomic rename to update only `modelHistory`, leaving session timestamps, titles, activity, and transcripts unchanged. Runs without matching evidence remain unknown.

The normal execution summary shows the model and a short server-local timestamp (for example, `2026/09/09 00:24`), without confirmation/completion labels or a channel ID. Configuration-only values remain explicitly unconfirmed.

Grok reads native primary-turn model evidence matched to the exact session, working directory and execution interval. GitHub Copilot also reads response-message model metadata. When Cursor reports Auto without disclosing the underlying model, selection is stored and shown as Auto with the underlying model unknown. Historical settings or cached model hints are never substituted for actual model evidence.

### Optional: Antigravity usage setup in installed builds

Use the bundled `current/bin/xangi-antigravity-statusline` helper with `--data-dir` set to the running xangi instance's actual `DATA_DIR` (an absolute path, quoted when it contains spaces). This path remains valid across updates. The helper prefers the bundled Node runtime. Do not overwrite an existing Antigravity statusline without checking it first. After configuring `/statusline`, run an Antigravity session until quota is received and confirm Monitor shows it. This integration is optional and only needed to show usage in xangi Monitor. Antigravity works without it; unconfigured usage cards stay hidden. Enabling Antigravity’s built-in status line alone does not save this snapshot. Bundling the helper saves interested users a separate download.

## Shared projects and agents

Select a project in the chat sidebar to show its conversations, or select “All conversations” to clear the project filter. Use “+” beside the Projects heading to create a project and the row’s “…” to open settings directly and edit its name, shared instructions, and default agent. Click the Projects heading to hide or show the entire list; the collapsed state persists across reloads in the same browser. Collapsing keeps the selected project and conversation filter; use “All conversations” to clear the filter. With more than five projects, expand the list with “Show all”. Open app-wide settings from the bottom of the sidebar.

Select an agent above Projects to filter the conversation list. “New conversation” starts a conversation with that agent, and the gear on the agent row opens its settings directly. Choose an image under Avatar to show it in the sidebar and full agent list. Without a custom avatar, the UI shows a still frame of the agent’s pet when available, or the agent’s initial. The still frame is available even if conversation pet display is off. Resetting restores this display.

“Show pet in conversations” is saved per agent and on by default. When an agent has a pet, its sprite appears in the center of the conversation header and reacts to idle, thinking and responding states. Reduced-motion preferences show a still frame. If an agent has no pet, “Request creation” opens a Web conversation with that agent and asks xangi to create a compatible sprite. The Web UI looks for `assets/xangi-pets/<URL-encoded agent ID>/pet.json` in the workspace first, then uses the shared xangi-pets location `assets/xangi-pets/pet.json`.

Use “Conversation status” below “All conversations” to filter by All (the default), Incomplete, or Completed. The filter combines with project, agent, search, and source filters. Reloading resets the status filter to All.

On desktop, drag the right edge of the chat sidebar to resize it; the width persists across reloads in the same browser. Focus the divider to use Left/Right (Shift for larger steps) or Home/End. Double-click to restore the default width, or press Escape during a drag to cancel. Narrowing the window keeps your saved width. Mobile keeps the existing drawer controls.

Projects group conversations. Use shared instructions for reference notes and URLs. Choose a default Agent or Team for new conversations. Moving a conversation to another project preserves its assignee. Clear the assigned Agent before changing individual AI settings.

See [Shared projects and agents](design.md#shared-projects-and-agents).

The Agents section in Settings supports creating, editing and deleting agents and shows their names, basic instructions and models. The Projects screen links directly to the Agents and Workspace sections in Settings. The new-conversation selector always offers every registered agent. Agents used by open or running conversations cannot be deleted; closed conversations do not block deletion.

If deleting an agent fails, the confirmation dialog stays open and displays the reason. Remove agents used as Team leaders or members from the Team settings first. You can cancel or retry from the confirmation dialog.


### Channel agents and precedence

In Agent Settings, choose one Discord or Slack work channel per Agent. If the selected Agent has a work channel, New conversation shows the destination in the composer, and the first message creates a thread there. If no Agent is selected, the conversation starts on the Web without an assignee, including within a Project. Conversations with an Agent that has no work channel also start on the Web.

Continue the same thread from Web or Discord/Slack. Web input appears in the thread, and text and attachments are supported. When an Agent has a dedicated Bot or App for that service, its account lists the available channels, creates the thread, and handles replies. Check the connection if the dedicated Bot is unavailable, disabled, or more than one connection is enabled.

Choose a secret conversation from the dropdown beside New. Secret conversations stay in Web and do not inherit the Project's default assignee. Use End and discard to finish them.

Team and child-agent conversations appear in the same Project as their parent. Use Open in another pane in the session list to view them beside the parent conversation.


Discord/Slack support `/agent list`, `/agent status`, `/agent set <ID>` and `/agent reset` (Discord uses the `id` option, with live choices searchable by agent name or ID). Web Settings also provides platform, channel and Agent selection. Register `/agent` in your Slack App's Slash Commands before using it.

A selected Agent supplies the complete backend/model/reasoning/workspace bundle. Individual channel settings remain stored but inactive; clearing the Agent restores them. Missing values use instance or backend defaults, never a model belonging to another backend. On a channel with an assigned Agent, changes to backend, model, reasoning, Local LLM mode, and workspace are saved to the Agent. The next normal turn starts a new session with the updated settings and preserves the previous conversation history. In-flight turns, secret chats, existing Project conversations, and follow-ups in existing Agent work threads retain their snapshots. Notifications, auto-reply, and thread mode remain channel settings. Edit the default Agent’s AI in the global settings. A dedicated Discord Bot also accepts `/backend set` in its assigned work channel.

Changing or clearing an Agent is rejected during processing and starts a new session on the next message, preserving messages and files. Discord threads use their parent channel's Agent; Slack threads use their channel's Agent. Per-thread Agent overrides are outside this version. External sessions snapshot Agent settings at creation. Edits made directly in Agent Settings apply to new sessions. Scheduled runs also use Agent instructions and workspace.

`xangi agent delete <ID>` shares Web deletion rules. Channel bindings and open/running conversations block deletion and are identified in the error. After unbinding and closing conversations, deleting an Agent preserves conversation text and workspace files.

Bindings persist in `DATA_DIR/channel-agents.json`. Agent management shares Web Chat's catalog and requires its HTTP server. The CLI setting is `xangi tool runtime_settings --name agent --action status --platform discord --channel CHANNEL_ID`; use `--action set --value AGENT_ID` or `--action reset` to change it. A running AI cannot change its own Agent while busy; use a Slash Command or Web Settings.

### Delete settings from conversation or CLI

The existing `xangi agent delete AGENT_ID` command is joined by `xangi team delete NAME_OR_ID` and `xangi workspace delete WORKSPACE_ID`. Identify targets with `team list/show`, `agent list`, and `workspace list` before deletion; prefer IDs. Team names must match exactly and ambiguous names require an ID.

Team deletion retains its Agents, Workspaces, and files. Workspace deletion only unregisters the directory; it never deletes files. The default Workspace and Workspaces referenced by Agents, conversations, or channel bindings cannot be removed. In-use Teams and Agents are also protected. Intentionally resolve references and remove only unwanted registrations in Team → Agent → Workspace order. Delegated workers cannot delete settings.

### Create settings in conversation

Consultation commands use the running server’s shell-quoted absolute CLI path, independent of other xangi versions on PATH. If the CLI cannot be obtained, the UI shows an error without starting a consultation.

The consultation includes list/create commands and post-save verification steps. Before choosing a workspace, the AI is instructed to inspect instruction files (such as AGENTS.md) in the candidate and ancestor directories, symlink targets, and Git roots. Registration does not isolate inherited instructions. Independent work should use a location outside existing workspaces; intentional inheritance should be explained and confirmed. This is AI guidance, not an API-level ban or isolation mechanism.

In Settings, choose “AIと相談して作成” in the Workspace, Agent, or Team list to open a new regular chat and automatically send a creation consultation, using the same handoff as extension setup. Discuss the purpose, name, workspace, and composition before creation. “＋ 作成” still opens the manual form.

You can ask the AI, for example: “Register /absolute/path/to/docs as Writing, create a writer using it, and create a team with that writer and the default agent.” The AI checks existing settings and asks for missing names, paths or members. Saved settings appear in Settings. Creating a team does not run it.

```bash
xangi workspace list
xangi workspace create --name Writing --path /absolute/path/to/docs
xangi workspace set-path WORKSPACE_ID --path /absolute/path/to/new-docs
xangi agent create --name Writer --workspace-id WORKSPACE_ID --prompt "Cite sources"
xangi agent update AGENT_ID --name "Reader" --workspace-id WORKSPACE_ID
xangi agent list
xangi team create --name Documents --members-json '[{"agentId":"AGENT_ID","role":"Writing"},{"agentId":"xangi:default","role":"Review"}]' --prompt "Check sources"
xangi team show Documents
```

Use the IDs returned by the preceding commands. An optional `--leader-agent-id ID` selects a separate leader; the same Agent may also fill independent member slots. `--max-concurrency` (default 16) and `--serialize-workspaces true|false` (default false) match the UI settings. These commands run inside an xangi conversation, through its live tool server. Delegated workers cannot create these settings. If a later creation fails, already saved items remain; reuse their IDs rather than creating duplicates.

`agent update AGENT_ID --name NAME --workspace-id WORKSPACE_ID` changes only the supplied name and/or workspace assignment; either option can be used alone. It preserves the ID, instructions, AI settings and ID references from Teams and extensions. Use `default` or `xangi:default` for the default agent. Delegated workers cannot update settings. Choose an existing registered ID from `workspace list`. New sessions and runs use the updated workspace; saved sessions retain their workspace snapshots. No files are moved.

`workspace set-path` changes a non-default workspace path while preserving its ID, Agent references and channel bindings. New sessions use the new path; saved sessions keep their original path, so start a new session to work in the new location. The target must already exist and pass the registration path checks. Files and Git worktrees are not moved or repaired. Configure the default workspace with `WORKSPACE_PATH`.

Workspace creation registers an existing accessible directory outside the xangi state directory. It does not create, move or delete folders. In Settings, all three lists use “＋ 作成”, explicit edit actions and “キャンセル → 作成/保存” form actions. Workspace editing changes only its display name and preserves IDs, paths and bindings. “登録解除” removes only the registration, leaving files intact; default and in-use registrations remain protected. If workspace unregistration or team deletion fails, the confirmation dialog displays the reason and allows cancellation or retry, just as agent deletion does. Agent work-channel changes are still saved immediately, separately from the form.

### Agent delegation

The parent agent can register a worker after choosing an existing workspace directory. When concurrent edits could conflict, prepare a task-specific Git worktree and branch as needed, and make its `AGENTS.md` and required skills available there. Shared and nested workspaces are allowed; the AI chooses whether separation suits the task.

```bash
xangi agent create --name Developer --workspace /absolute/path/to/worktree --role "Implement and test code"
```

`create` registers an existing workspace directory and saves the agent, without creating or joining a project. Use its Agent ID with `xangi agent run AGENT_ID --task "..."`. The parent prepares the Git worktree and skills. Separate parent and child workspaces are optional; separate directories are not an OS-level filesystem sandbox.

`xangi agent list` returns every agent registered on the connected instance. From any conversation, use `xangi agent run AGENT_ID --task "request and necessary context"`. There are no `--project` or `--project-name` options. Keep the run ID and continue other work or end the turn. Completion returns results to the original conversation; finished child results are delivered without waiting for other children, batching results that are pending at the same time. Use `status --id RUN_ID` for inspection and `wait --id RUN_ID` only for synchronous work. The running instance Tool Server and Web Chat are required.

`run` returns a run ID after acceptance. `wait` waits up to 25 seconds: repeat with the same ID until `succeeded` or `failed`; do not resubmit a running task. `status --id RUN_ID` reads immediately. Children receive project instructions, their agent instructions and the task, not the parent's full conversation. Results return to the requesting parent through these commands. Without a Team grant, children may only consult default, with no further delegation; a default of 16 active requests per parent, configurable from 1 to 64 with `AGENT_MAX_CONCURRENT_REQUESTS`.

Project forms contain a name, shared instructions, and a default Agent or Team. Agent forms contain a name, workspace, basic instructions and AI settings.

A project groups instructions, conversations and artifacts. Avatar owns appearance and voice and uses agent-only conversations. Sessions retain their selected agent, and delegated work runs in the selected agent’s own workspace. Runs without an agent and self runs with --workspace-id accept a caller-selected workspace.

### Asking the default agent

Settings → Agents lists the default agent with a default badge. Its editor contains name, workspace, work-channel and global AI/model/effort settings. Renaming preserves the reserved xangi:default ID and channel bindings. The selected workspace applies to new default and unassigned conversations; existing sessions retain their workspace snapshots and individual channel overrides remain effective. Default cannot be deleted. Bind one Discord/Slack work channel to receive request threads.

`xangi agent list` includes the reserved `xangi:default` target. Use `xangi agent run default --task "question and necessary background"` (or `run xangi:default`) to ask it. It uses the instance's default workspace and AI settings in a new conversation, not the caller's settings or an existing parent's conversation history. Results return through the existing completion delivery and `status` / `wait` commands. Answers are information, not user authorization.

A delegated worker may consult default and retrieve its own answer. It must use `wait` to receive and incorporate the answer before completing its own task. The default consultation cannot delegate further; other nested delegation requires an explicit Team grant. Different jobs may use the same Agent concurrently; the concurrency cap includes pending admissions. `inter_chat_ask` remains for other xangi instances and requires no changes for this feature.

Use `agent run self --task TEXT` to start a new session using the parent Agent instructions, effective AI settings and saved workspace. Different jobs may run the same Agent concurrently. The default `--context fresh` passes only instructions and the task. Explicit `--context history` copies at most 200 recent xangi user/assistant entries through the last completed answer; omissions of older messages are labeled and copies over 48000 characters are rejected. It excludes the unfinished turn and provider tool/reasoning state, is not a native fork, and does not synchronize subsequent parent changes. `default` retains its instance-default behavior. Use registered isolated worktrees via self's `--workspace-id ID` for concurrent file editing.

Use a distinct `--request-id KEY` per intended job. Retrying the exact request with the same key returns the existing run (in-progress admission asks for a retry with the same key); changed content or options are rejected. Without a key each call creates a new job.

### Agent execution settings

Agents own their workspace for direct conversations and delegated tasks. Children never inherit the parent workspace. Existing agents without a workspace use default; select their workspace in the agent editor. Web executions use the updated workspace; Discord/Slack apply it when starting a new session. Projects do not define workspaces.

The local-llm backend exposes Agent (tools enabled)/Chat (conversation only) and Local LLM reasoning effort. Empty values use the instance defaults. Choose reasoning values supported by your model. These settings are separate from ordinary effort and flow through persistence to both direct conversations and delegation. Selected Agents also take precedence over conversation-specific mode settings.


### Extension favorites

Previously loaded favorites appear immediately in the same tab while their registration data refreshes in the background. If browser storage is unavailable, navigation loads from the API. Embedded extensions hide the duplicate xangi Home link; standalone extension pages retain it.

Extensions open inside the app while keeping the navigation rail available. The favorites rail scrolls with a wheel, touch, or keyboard without a visible scrollbar. Favorites load from installed metadata without waiting for every extension status check; use the catalog to check stopped extensions.

Select “☆ お気に入り” on an installed extension with a UI. Open it by selecting its name in the Favorites list. Devices connected to the same xangi instance share these settings.

- Use the arrows to reorder favorites and “編集” to rename them. Save a blank name to restore the default label without the leading `xangi-`.
- Turn off “サイドバー表示” to hide a favorite from the desktop sidebar and mobile More menu. It stays available in Favorites.
- Remove favorites from the same list. If an extension cannot open, check its status in the extensions catalog.

<a id="agent-command-guidance"></a>

Delegation instructions use the absolute CLI path of the running instance, so login-shell PATH changes cannot select another xangi installation.

See [External inbox Agent settings](design.md#external-inbox-agent-settings).

### File changes and HTML previews in conversations

Web Chat inspects only files named by editor notifications. There is no workspace scan at turn start or end. Ordinary conversation, reads and shell notifications cause no file-observation I/O. Discord/Slack replies and History do not show file changes.

- Local LLM write/edit callbacks run before tool execution. Claude Code (CLI/persistent), Cursor, Grok, Antigravity and GitHub Copilot use the same targeted comparison when their existing notifications contain a recognized editor name and path. External CLI notifications can arrive after the edit; before-content and complete coverage are not guaranteed.
- Successful Codex exec/app-server file-change events preserve paths even without before-content. App-server diffs and successful OpenCode single-file result diffs are reused. Missing diffs are explicitly omitted without invented line counts. Failed/in-progress notifications are not proof of an edit.
- Extension backends can provide editor or confirmed-change callbacks. Backends without such notifications, unreported shell edits, files outside the workspace and remote-only changes are not collected. No scan is used as a fallback.
- Comparisons span the first editor notification and turn termination, including cancellation/failure. They may include external editor changes and do not prove exclusive AI authorship. Overlapping observations of the same path are flagged. Old turns are not backfilled.
- Limits: 100 targets, 128 KiB per file, 16 MiB total reads; 8,000 characters per diff and approximately 160,000 total. Native diffs exceeding 128 Ki characters are omitted in full. Only actual target read failures/limits cause a partial warning; conversation without editor targets produces no warning.
- Symlinks, sensitive files, dependency/build and internal state/log directories are excluded. Known credential patterns are redacted. Paths and links remain workspace/origin-relative.
- HTML cards preview the current file in the existing sandbox, not a historical version. Network access, sibling assets and access to the parent page are blocked.

Git credential stores (`.git-credentials`) are excluded at every depth. URL usernames and passwords in ordinary files are redacted before generating diffs.

Complete YAML multiline values and AWS credential fields are redacted before generating diffs.

### PWA back and forward

The shared navigation arrows traverse native browser session history. Chat session switches add entries and browser traversal restores the selected conversation. No separate URL stack or history storage is maintained. Browsers with the Navigation API disable unavailable directions; older browsers keep both controls available and the standard History API does nothing when no destination exists.

### Document attachments in Web

Attachments provide Preview and Download original actions. Text, Markdown and CSV display their contents; PDF, Word (doc/docx), PowerPoint (ppt/pptx), Excel (xls/xlsx), OpenDocument and RTF provide paginated previews with page selection and a closable mobile fullscreen view. Office previews use print layout, not editing, recalculation, animation or embedded video playback. Other formats remain downloadable.

Install Poppler (`pdfinfo` / `pdftoppm`) on the server for PDF and LibreOffice for Office conversion. Documents are not sent to an external viewer service. Missing converters, damaged or password-protected files produce explicit errors while retaining the original download. Images, audio, video and HTML are also supported.

Previews accept files up to 100MB; text previews show the first 2MB with a truncation notice. Downloads retain the complete original without that preview limit. Explicit session attachments in temporary storage are accepted. Viewed copies and conversion results are stored under `DATA_DIR/document-previews`; this does not automatically archive unviewed temporary files. Save durable outputs in the workspace. Unneeded preview caches may be removed while the service is stopped.

### Multiple model agents through OpenRouter

The `openrouter` backend is independent of `local-llm`: keep the existing Qwen URL, key and generation settings. Create one agent per model, selecting OpenRouter and a concrete model ID in each agent form. A model is required; automatic routers are not supported. Agent and Chat modes control tool use.

1. Review the account-level privacy options: keep **OpenRouter Use of Inputs/Outputs OFF** in [Privacy](https://openrouter.ai/settings/privacy), and **Private Input & Output Logging OFF** in [Observability](https://openrouter.ai/settings/observability).
2. Save the **OpenRouter API key** in Settings → Connections (or `OPENROUTER_API_KEY` in `.env`). Secret values are not returned by the settings API.
3. Restart xangi to apply the settings. Add `openrouter` if `ALLOWED_BACKENDS` is explicitly configured. No change to the default backend or `LOCAL_LLM_*` is required.
4. Create separate agents with different models, instructions and workspaces; select them for conversations or use the existing agent delegation feature.

Settings → OpenRouter Startup offers independent no-training (`OPENROUTER_NO_TRAINING`) and ZDR (`OPENROUTER_ZDR`) switches. Both default to ON; only an explicit `false` disables an environment setting. Unset, empty or invalid values remain safe. Restart to apply changes.

Every inference request, including tool roundtrips, final answers and compaction, sends `provider.data_collection="deny"` when no-training is ON, or `"allow"` when OFF; `provider.zdr` follows the ZDR switch. `provider.require_parameters=true` is always enforced. Missing eligible endpoints fail without automatically relaxing the selected restrictions or switching models. Disabling a request-level restriction does not override stricter account or guardrail policies. Account-level OpenRouter data use is separate from downstream provider routing. xangi still stores local conversation history.

For Discord `/backend`, select `openrouter` as the backend and type `gemini` or `google/` into the model field to filter candidates. An empty query shows only the first 25 entries, not every available model.

The agent editor filters reasoning effort using each model’s `reasoning.supported_efforts`, shows its published default, and excludes `none` when reasoning is mandatory. Missing metadata leaves only the inherited default; discovery failure does not enable all values. Changing models clears an incompatible selection. Saving an explicit effort validates it against current model metadata. Unspecified agent effort inherits `OPENROUTER_REASONING_EFFORT`; if that is also unset, no effort is sent and the provider default applies. The generic CLI `--effort` is separate and is not supported for OpenRouter.

Discovery lists tools-capable models from the public API; listing does not guarantee current ZDR endpoint availability or verified xangi compatibility. Keep API keys out of chat. See [data collection](https://openrouter.ai/docs/guides/privacy/data-collection) and [provider routing](https://openrouter.ai/docs/guides/routing/provider-selection).


### Teams (member groups)

One Agent may occupy multiple independent member slots. Use the `memberId` returned by `team show` in `--assignments-json '[{"memberId":"SLOT_ID","task":"independent work"}]'`.

Create Teams with members and shared instructions in Settings or in conversation. The calling conversation leads unless an optional leader Agent is selected.

Use the Agent’s basic instructions for expertise and general behavior. Fill in the optional Team assignment for work specific to this Team, or leave it blank for the leader to assign.

Teams are selected with `team run`, not assigned to channels. Inspect registered Teams in Web settings or with `xangi team list/show`. Each Agent may be assigned to zero or one channel across Discord and Slack. Clear the existing assignment before moving it; busy assignments cannot change.

The Agent list and editor show the current work channel. The editor can assign or clear a Discord/Slack channel. Clear the current binding before choosing another channel. These actions save immediately and separately from the Agent form. Busy operations are rejected without losing the binding. Duplicate assignment errors identify the current platform and channel ID (a channel reference on Discord). Unknown channel names fall back to IDs.

Team members receive shared instructions, the submitted common context, and their own assignment. Leader orchestration instructions and parent conversation history are not forwarded automatically. The caller must include necessary context in `--task`.

Standalone and Team requests to an assigned Agent create a dedicated work thread in that channel. Public text and tool names are updated at a throttled rate; results and thread URLs return to the caller. Unassigned Agents keep the independent-session behavior. A thread creation failure fails the request before execution. Later delivery failures preserve the result, record `workDeliveryError`, and are reported to the caller.

Work thread titles use the first sentence of the assigned task, limited to 36 characters, without model names or run IDs. Intro posts show the assignee, optional team name, and sentence-by-sentence task bullets. Team history, orchestration instructions, and member IDs are omitted from presentation while execution prompts remain unchanged. Standalone requests have platform metadata removed. Assignment conditions are preserved. Discord parent posts direct readers to the thread when the formatted request is too long. While running, Stop and the existing timeout extension/countdown controls operate on the delegated Agent session. Extension availability and limits follow the backend settings. Completed results offer Close: it removes only the clicking user from the thread and marks the idle Agent session completed in Monitor. Running or queued follow-ups remain open with an explanatory response. History is preserved, and later follow-ups reopen the same session. Use Stop to cancel work.

Slack work threads share processing and completion controls with normal responses. Stop, timeout extension and countdown updates target the child execution. Close completes idle child sessions while leaving running or queued work open. History remains usable after Close, and later instructions resume the same session. Discord and Slack share history extraction and final-response filtering.

Normal responses, slash commands, and Agent work share completion controls and History binding. With History enabled, responses with intermediate commentary or tools show History. Standalone, Team, and follow-up work share event recording and use a unique turn reference per execution. Earlier buttons stay bound to their original turn, including after restart through persisted logs.

Authorized users can post text instructions in the work thread. Inputs are persisted and processed on the same session after the current response finishes; this does not interrupt an active backend turn. Completed threads can continue, including after restart when the saved session still exists. Interrupted runs remain failed after restart; a new instruction resumes the work. Follow-ups to completed Team members report to the original caller without rerunning the Team. Bot and unauthorized inputs are ignored. Inputs are limited to 20000 characters each and 20 pending messages; attachments are not supported.

Teams contain 1–64 members. Per-Team concurrency defaults to 16 and is configurable from 1 to 64, shared across conversations of that Team. Shared workspaces normally run concurrently; optional workspace serialization covers overlapping Team runs, not standalone Agents. Outstanding Agent/Team requests per parent also default to 16, configurable through `AGENT_MAX_CONCURRENT_REQUESTS` (1–64).

Read `xangi tool help team`, then use `xangi team list` / `show NAME_OR_ID`. The caller gathers premises before sending one batch: `xangi team run NAME_OR_ID --task "shared background, evidence and assumptions" --assignments-json '[{"agentId":"ID","task":"independent task"}]'`. Ask required clarification before dispatch. Missing/duplicate members and empty tasks launch nobody. Validated members start concurrently within the configured limit.

Use the accepted run ID with `xangi team status --id RUN_ID` / `wait --id RUN_ID` (up to 25 seconds). Do not resubmit. The original caller receives completion and synthesizes the reports. Agent Runs store progress, partial results and failures. Cancellation propagates to children and prevents queued starts. Results are scoped to the originating conversation; duplicate requests, nested delegation and deleting in-use groups are rejected.

After accepting the Team results and preparing the report, use `xangi team close --id RUN_ID` to close the request, all rounds and member sessions while retaining history. Keep them open when review or follow-up work remains. Running work, delivery or queued input rejects the entire operation before any session changes. Only the originating conversation can close a request. Repeated close is safe; missing sessions are reported.

`xangi agent logs --id RUN_ID` inspects standalone Agent activity. `xangi team logs --id RUN_ID` aggregates the same reader for members without duplicating stored logs. Both are scoped to the originating conversation. Team supports `--member RUN_OR_AGENT_ID`. Reports include tool counts, recorded queries/URLs, errors, explicit retries and source file/line references. `--offset N --limit N` pages events per member (default 20, maximum 100); counts cover the full file. Missing or malformed logs produce warnings. Timing-only inputs, shell-internal actions and unrecorded retries remain unknown; search-result URLs are not treated as visited pages. Grok supplements timing traces with native provider-session history. Files larger than 32 MiB are skipped with a warning.

See [Teams (member groups)](design.md#teams-member-groups).

The optional built-in `xangi:default` member is a separate worker using global AI settings and the default workspace, not the caller. Peer messaging, dependent-task scheduling and iterative improvement are not included.

AI title generation runs alongside the conversation with a 60-second deadline that cancels only the title runner. Non-streaming display still forwards backend readiness to start naming. Failure preserves the existing title; use `/retitle` to regenerate it.


### Child agent status checks and result delivery

Monitor integrates direct child requests and Team execution into the existing Working/Completed session cards. Children follow their own conversation lifecycle and use the same close/reopen actions and completed-history time filters. Cards show Team names, parent navigation and delivery status. Parent cards show counts by child state with a collapsed child list; assignment summaries appear only in the selected child details. A child can open its parent even when the parent is outside the visible range. Child success does not mean the parent has finished integration; review results before closing child sessions.

Agent and Team work requested by a scheduled Discord or Slack turn returns to that schedule conversation. It does not mix results into or switch the active interactive conversation at the same destination. Explicitly closing or archiving the schedule history disables automatic continuation. Work requested by a Web schedule returns to the Web conversation created for that schedule.

On Discord, Slack, Web, LINE, and Telegram, child completion resumes result review and the response in the requesting parent session, separately from scheduled execution. Closing, deleting, or switching away from the parent prevents automatic resumption; the result and resumption failure are reported after the retry limit. Older runs without a parent session identity follow the same fallback. When the delivery transport is definitely unavailable, only the saved result is retried, without rerunning the AI. Uncertain delivery is not resent automatically to avoid duplicate posts.

LINE and Telegram child completion also resumes through the shared conversation service and native incoming-message queues. Scheduled work uses separate fresh sessions. LINE generated files remain available in Web history; Telegram follows existing media settings. This does not add Web-origin user input into LINE or Telegram conversations.

The host periodically checks running work and undelivered terminal results without LLM polling turns. Slack messages target the original channel and thread. Busy parents are checked again on the next tick. Delivery has at most three attempts including the initial attempt; after exhaustion, a direct result/error notice is attempted once without an LLM. Failed notices remain visible in logs and the run record. Attempt counts and progress timestamps survive restart.

Set `AGENT_PARENT_CHECK_INTERVAL_MS` (default 30000) for checks/retries and `AGENT_PARENT_PROGRESS_INTERVAL_MS` (default 180000) for running-work notices in `.env`. Both accept integers from 1000 to 86400000 milliseconds and require restart. Notices are sent on check ticks, so timing is rounded up to a check interval. Reports describe running/queued state and elapsed time, without inventing a completion percentage.

On Discord, the parent reply lists each child agent (including Team members), assignment, outcome and elapsed time. Each duration runs from execution start to finish, excluding queue time and subsequent parent review. Assignment titles link to work threads when available. Set `COMPLETION_SHOW_ELAPSED=false` to hide the list.

See [Child agent status checks and result delivery](design.md#child-agent-status-checks-and-result-delivery).

### Incomplete Local LLM tool calls

During local tool use, the runner estimates the combined cost of instructions, tool definitions, images and history before each inference. If the answer reserve does not fit, it shortens older tool results first on the outgoing copy, retaining both ends, and caps output to the remaining space. Retrieve narrower ranges if you need omitted details. When the server explicitly rejects the context during a tool round, the runner retries the inference only if it can shorten results further. Match `LOCAL_LLM_NUM_CTX` to the effective server limit.

If a Local LLM tool generation hits the output limit or omits required arguments, no tools from that response execute. On an output limit, if answer space is low or input usage is unknown, the runner shortens tool results oldest first in the retry prompt only, keeping the beginning and end of each result. It requests a brief answer using existing evidence or a smaller, complete action with at most two regeneration attempts, then reports failure if recovery fails. Earlier successful changes remain. The `incomplete_generation` event records finish reason, input and output token counts, and missing argument names.

Regeneration, step-limit, stop-hook, and pseudo-tool recovery feedback remain internal instructions, distinct from human input. At the OpenAI-compatible and Ollama API boundaries, they become `user` messages in their original order, while the base `system` prompt stays at the beginning. This allows recovery with templates such as Qwen that reject mid-conversation system messages. Internal instructions are distinguished within the active session; existing transcript restoration does not restore them, just as it does not restore intermediate tool messages.

## Secret mode (best-effort reduced logging)

Discord and Slack start directly in secret mode without first creating an empty ordinary session. Status/off controls do not create sessions when none is active. This also applies to commands and supported Japanese requests sent as ordinary messages; existing ordinary history is preserved. Discord controls apply to the receiving conversation without creating a new thread. Slack message-based status/off controls also target the receiving conversation, while Slack slash controls target their dedicated thread.

Discord continues to honor thread mode while secret. Threads automatically created from a secret channel conversation inherit secret mode before processing the first message and use the fixed name `シークレット` instead of message text. The parent and each thread are independent conversations: ending secret applies only to the conversation where the command runs; existing threads are unchanged. With thread mode off, or if thread creation fails, replies stay in the original secret conversation.

The Discord slash command requires `mode`, like `/threadmode`. Select `on` (start), `off` (end), or `status` (show current state).

Use `/secret on`, `/secret status`, and `/secret off` in the same Telegram or LINE conversation. Discord registration and the Web command palette also include `/secret on|off|status`. Wait for confirmation before sending private content; never combine the control command and private text. Explicit conversation resets such as `/new` end the mode. Web has a **シークレット** (Secret) button; `/secret on|off|status` is also available in the palette. Complete or delete the conversation to discard it; merely closing a browser tab/pane does not end the server session.

On Discord, Slack, Telegram and LINE, ending secret mode does not create an empty normal session. A normal session is created when the next ordinary message arrives.

`POST /api/sessions` accepts the boolean `secret: true`. Keep using the returned session ID. `/api/chat` control commands return the new `appSessionId` in a `secret` SSE event. Even Terminal `/api/prompt` supports the commands and `secret: true` on creation. Device/pet inbox supports `secret: true` on creation or an explicit private `appSessionId`; replies use the returned thread-specific events URL.

Session records, transcripts, compaction checkpoints, tool trajectories, monitor history and latency logs are not written to disk. AI title generation and global event broadcasts are suppressed; direct reply streams and explicitly session-scoped device streams still work. Conversation state stays in process memory and is discarded on completion, deletion or server restart. After restart, the next external-platform conversation is ordinary again. Replay is limited to the latest 20 messages / approximately 64,000 characters; display history to 100 messages / approximately 256,000 characters. Each turn uses a fresh backend execution and replays plain messages, not the complete native reasoning/tool history.

External history prefetch remains disabled for a conversation that has used secret, including after restart, to avoid re-importing private Discord/Slack messages into ordinary logs. Only the conversation routing identifier for this boundary is persisted in `sessions.json`, not the private session ID or content. LINE/Telegram idle reset does not automatically leave secret.

- Codex: `exec --ephemeral`, no resume; LINE app-server uses exec instead.
- Claude Code: nonpersistent `-p --no-session-persistence`, auto memory and hooks settings are left unchanged.
- Cursor, Grok, Antigravity, GitHub Copilot, OpenCode: common xangi suppression and fresh executions. CLI/SDK storage is not guaranteed to stop.
- Local LLM: xangi transcript/tool/checkpoint suppression; server logging is unchanged.
- OpenRouter: xangi suppression plus forced no-training and ZDR routing (details below).
- Extension backends: common suppression plus a `secret: true` request hint; the extension decides whether to honor it.

Teams are unavailable in this mode because child task persistence is independent; select a single AI. Existing logs, platform posts, provider/CLI/SDK records, attachments and generated files, OS swap/crash dumps and external tool writes can remain. Operational metadata without message text may remain. No additional instruction forbids AI recordkeeping. Memory, diaries, FACTs, external search indexes and other files may be written according to user instructions, AGENTS.md, skills and AI auto-memory settings. Users control whether these records are allowed. Workspace UserPromptSubmit/Stop hooks keep their normal configuration and applicability; secret mode does not disable them or suppress their own writes or external calls. Claude Code auto memory and hook settings are not overridden. This is not a filesystem sandbox. Unsupported native CLI privacy flags fail rather than silently falling back to saved execution. This is not anonymity or guaranteed zero retention.

References: [Codex CLI](https://developers.openai.com/codex/cli/reference), [Claude Code CLI](https://code.claude.com/docs/en/cli-reference), [Claude Code settings](https://code.claude.com/docs/en/settings-reference).

Backend-specific suppression: Copilot uses `--log-level none`, `--no-remote`, and `--no-remote-export`; Antigravity sends `--log-file` to the OS null device; OpenCode sets process-local inline configuration `share: disabled`. These do not disable their session databases or all artifacts. Cursor/Grok have no per-conversation non-persistence switch in the CLI help and official references checked on 2026-10-09; account privacy/ZDR settings remain user-managed. Local LLM server logging remains server-managed. OpenRouter secret requests force `provider.data_collection: deny` and `provider.zdr: true`, even when ordinary settings relax them; unavailable routes fail instead of falling back to retention-enabled routes.

Slack `/secret on` creates a dedicated thread. Reply inside that thread only; channel-level messages are not private. `/secret off/status` refers to the thread started by the same user in that channel. Register `/secret` in the Slack App configuration. Discord and Web also register `/secret`; Telegram/LINE text commands and existing Slack registrations remain available.

### Slack ordinary messages and Japanese requests

A normal message such as `@xangi /secret on` works without Slack slash-command registration. Use an actual bot mention. Continue at the destination of the bot's confirmation: inside its reply thread when thread replies are enabled, otherwise in the channel conversation. This also works when sent inside an existing thread.

Only explicitly handled commands support this path: `/secret on|off|status`, `/new` (also `!new` / `new`), `/stop` (also `!stop` / `stop`), and `!delete [ts]` (bare `delete` without arguments also works). `/settings`, `/backend`, `/agent`, `/workspace`, `/skill`, `/schedule`, `/help`, `/autoreply`, and `/threadmode` require matching Slack App registrations. The retired `/delete`, `/models`, and `/restart` are no longer handled. Mention-prefixed forms of these are ordinary AI input, not the dedicated command. Authorization and bot-response rules still apply.

Standalone Japanese requests also control secret mode: `シークレットにして` or `シークレットモードを開始してください` starts it; `シークレットを終了して` or `シークレットモードを解除してください` ends it; `今シークレット？` or `シークレットの状態を教えて` checks it. Mention the bot on Slack. The same parser applies to Discord, Telegram, LINE, Web, Web chat API and Even Terminal. xangi executes these deterministically without an AI decision. Quoted examples, negations, explanations and requests mixed with other content do not switch the mode. Wait for confirmation before sending content separately; the initial control request may be recorded before the mode starts. Arbitrary paraphrases are not supported.

Default and named agents share the model and advanced-settings form and save their name, workspace, and AI settings with one Save action. Named agents may inherit the default agent settings. If saving default AI settings fails, the form reports which fields were already saved and preserves input for retry.

<a id="agent-self-delegation"></a>

Ordinary conversations may request their own agent in new independent sessions with `run self`; context is fresh unless `--context history` explicitly copies completed xangi conversation messages. An agent started by a self-request cannot delegate further, including consultations with default, except for explicitly granted one-level Team requests. This restriction is persisted with the run and survives restarts.

Shell commands in local-llm and OpenRouter automatically pass the current conversation ID, platform, and agent workspace to the xangi CLI. No manual conversation ID is needed for `xangi agent run`.


### Optional Team leader in Settings

In Settings → Teams → Create/Edit, select a registered Agent in the optional Leader field and save. The default is no designated leader: the caller plans and integrates the work. Leaders and members may reuse the same Agent configuration in separate sessions. Clear the selection and save to restore caller-led behavior for subsequent requests; existing Teams remain unchanged.

For a Team with a configured leader, call `xangi team run TEAM_ID --task TEXT` without member assignments or an explicit grant. The leader uses its own AI settings, instructions and workspace. It may dispatch only that Team's members using `team run --assignments-json`, collect their results, request revisions and integrate the final answer. Caller-led Teams still require complete assignments.

See [Optional Team leader in Settings](design.md#optional-team-leader-in-settings).

Delegated leaders may list only the members needed for each round in `--assignments-json` (at least one). For example, finish four makers before dispatching only the reviewer. Omitted members do not run, and cumulative launch limits count selected members only. Empty lists, duplicate or outside-team IDs, and blank tasks are rejected. Wait for the current round before starting the next. Ordinary caller-led requests still require assignments for all members. This also applies to leaders granted Teams via `agent run --allow-teams-json`.

### One-level Team delegation by a leader

Dispatch a registered leader with `xangi agent run LEADER_ID --task TEXT --allow-teams-json '["TEAM_ID"]'`. The grant belongs to that request only. The leader reads `team show`, submits independent assignments with `team run --assignments-json`, and repeatedly uses `team wait` with the same run ID to collect and integrate results. Only one nested Team may run at a time; subsequent work/review/revision batches are allowed within the cumulative limit. If the leader returns while its Team is unfinished, execution waits and resumes the leader with the results. Nested completion does not trigger another leader turn.

Unlisted Teams and further delegation by members (including default consultations) are rejected. Reusing parent/leader Agent settings starts separate sessions and grants no further delegation. Stop, failure and expiry cancel descendants and prevent queued members from starting. Closed grants cannot be reused; submit a new leader request instead.

The originating conversation's `AGENT_MAX_CONCURRENT_REQUESTS` slots are shared by leaders and nested members; Team aggregation does not consume another slot. At least two slots are required. `--delegation-max-members` caps cumulative member launches, including failed batches (default 64, range 1–256). `--delegation-timeout-ms` sets one absolute deadline from acceptance (default `TIMEOUT_MS` or 3600000 ms, range 1000–36000000). Descendants and later rounds do not reset it. Monetary limits and midstream token-budget enforcement are not supported. These controls apply to xangi requests, not arbitrary shell subprocesses.

After reviewing and accepting a child result, the parent uses `xangi agent close --id RUN_ID`. History and results are preserved. Keep the session open for follow-up work or if the parent stops before review. Running work, pending follow-ups, and requests owned by another conversation cannot be closed.
Monitor labels idle, open child sessions as awaiting result review (or failed, awaiting review) instead of ordinary input waiting.

### Avoiding initialization resource contention

Participating manifests may declare `"startup": {"exclusiveGroup": "gpu", "timeoutSeconds": 120}`. Override it per extension record in `extensions.json` (resolved from `XANGI_EXTENSIONS_FILE`, DATA_DIR, or the normal installation location). Relinking and updating preserve overrides.

After a timeout, status/doctor clear the stale timeout message and group reservation once initialization finishes. A healthy extension does not need a restart just to refresh its status. Terminal initialization failure remains a failure; initializing or unavailable health retains the reservation.

- `"startup": null` disables grouping, for example for CPU-only operation.
- `"startup": {"exclusiveGroup": "gpu:1", "timeoutSeconds": 180}` assigns a different group. This label does not select hardware; configure the extension's actual device separately.
- Omit `startup` to use the manifest default.

Only assign groups to extensions implementing health startup states. Older extensions with no completion signal time out. Configuration applies to subsequent start requests, not initialization already in progress. After timeout, inspect status for the owning extension, wait for it to finish or explicitly stop it, then request start again for blocked extensions. There is no automatic retry.

### Managed settings persistence

Managed macOS installations store advanced settings in `~/Library/Application Support/xangi/config/runtime.env`; Linux/WSL uses `${XDG_CONFIG_HOME:-~/.config}/xangi/runtime.env`. Startup creates an empty file if needed, and the Web startup settings editor writes to it. `WEB_CHAT_PORT=18889` controls the server, the CLI default URL, doctor, and installation health checks. Restart to apply changes. Explicit CLI URLs still take precedence.

When `runtime.env` has no `WEB_CHAT_PORT`, install/update or service startup persists a valid inherited `WEB_CHAT_PORT` there so subsequent service restarts use the same port. Existing saved values are never replaced. Release-local `.env` and LaunchAgent files themselves are not imported; put advanced settings in `runtime.env`.

`doctor` reports the health URL and settings file. For checkouts it reads the same target checkout `.env` as `service start/restart`, using dotenv syntax and falling back to port 18888. The caller's `XANGI_ENV_PATH` and `WEB_CHAT_PORT` do not select the diagnostic endpoint. Managed install re-reads settings after service startup, including ports saved during startup. Update does not start services or check app health.

Setup-owned values in `xangi.json` (backend, configured model, workspace, Web Chat enablement/access) and the managed state path override `runtime.env`. Other advanced settings come from `runtime.env`. Connection credentials remain in `config/secrets.json`; channel settings remain in `state/settings.json`. Stored secrets fill only environment variables that do not already have a value.

Checkout/Docker startup and settings writes both honor `XANGI_ENV_PATH`, defaulting to the working directory's `.env`. Managed loaders pin that variable to the persistent file above.

### Use device extensions on the host port

Configure a supported client with `http://<xangi-host>:<xangi-port>/api/devices/<extension-id>` and its extension-issued device token. No separate device port needs to be exposed. Use a host URL reachable from the client; use the HTTPS host URL when required by the client.

The extension must implement the manifest `deviceIngress` declaration and device authentication/forwarding. This does not automatically enable all existing extensions. Check extension status/doctor. For 401 responses, check the device token; for connection failures, check compatible host/extension versions, registration and runtime status. See [design](design.md#shared-http-ingress-for-device-extensions) for declarations and authentication requirements.

For personal devices, use your own xangi, dedicated token and tailnet-only HTTPS on the same external port as xangi. For example, Tailscale Serve can expose `https://<host>:18888/` with upstream `http://127.0.0.1:18888`, and map `https://<host>:18888/<short-path>` to `http://127.0.0.1:18888/api/devices/<extension-id>`. Preserve device Bearers, queries, POST bodies and SSE. Inspect and save existing Serve settings first; replace TCP forwarding on that port with HTTPS and update remote HTTP clients to HTTPS. Local loopback HTTP remains unchanged. The short path is a proxy alias, not an additional core API. Funnel is public-internet exposure and is unnecessary here; leave unrelated public routes unchanged. Serve and Funnel cannot have different exposure scopes by path on the same port.

Use the menu beside New chat to choose the agent and create a regular or secret conversation. Creation settings stay inside the menu to leave more room for the conversation list.

On mobile, Chat keeps the completion button above the conversation, including conversations opened from Monitor or excluded from the current sidebar results. Completing a running session asks for confirmation before interrupting it. Normal conversation history is retained; secret conversations are discarded. The tab close button only closes the pane.

### Codex retry status

Discord, Slack, Telegram and Web show a transient status when Codex retries after a rate limit (429) or connection error. When the CLI provides a delay, the status counts down to the next retry. Passing the deadline does not imply recovery; incoming output clears the status. Status messages are kept out of the final answer.

Both app-server and exec transports extract only the reason and delay from retry diagnostics; raw diagnostics and credentials are not displayed. Retry policy and existing timeouts remain unchanged, and Stop remains available. App-server terminal failures distinguish 429, 401/403 and 5xx. LINE does not support editing intermediate progress, so the countdown is not shown there. Web status is limited to the active sending connection and is not restored after reload.

### Answering questions during a run (experimental)

Codex questions are enabled by default in ordinary Web, Discord and Slack conversations. Set `AGENT_USER_INPUT=false` to opt out; restart after changing configuration.

Web shows a dedicated form supporting choices, free text, and cancellation. Pending questions survive a browser reload, but not a server restart. Discord shows each question and an answer button; enter choice numbers or free text in the modal (comma-separated numbers for multiple selection). Slack opens a form for the whole batch with the same input format; closing it cancels the question. After submission, the message retains the questions and answers. Unanswered requests are marked as cancelled or expired. Discord and Slack only accept answers from the user who started the turn. Web uses the existing Web access boundary.

The question deadline is configurable with `AGENT_USER_INPUT_TIMEOUT_MS` (milliseconds, default `600000`, range `1000`–`86400000`; invalid values use the default). For example, `120000` waits two minutes. Restart after changing configuration. The existing execution timeout still applies. By default, when a question expires, the agent receives an explicit system notice that the user is currently unable to respond and continues already authorized work with stated assumptions. Silence is never a selected option, consent, or authorization; only actions requiring explicit approval stay pending. Explicit question cancellation and Stop still cancel execution.

Web Settings → startup settings → question waiting exposes the deadline, timeout action, and a free-text automatic reply. Save and restart to apply. `AGENT_USER_INPUT_TIMEOUT_ACTION=reply` (default) passes the message to AI and continues; `stop` stops without sending a reply. `AGENT_USER_INPUT_TIMEOUT_MESSAGE` accepts up to 4000 characters, including newlines through the Web textarea. Empty values retain the built-in user-unavailable message. A one-line message can also be set directly in the environment. Web persistence uses an internal tagged `json:` encoding to preserve newlines and quotes. Custom messages are labeled as automatic system notices, never as actual user answers or authorization. Each pending question captures its deadline, action and message when it opens.


Questions expire at the configured deadline, or earlier if the existing runner timeout expires. No answer is preselected. Answers are consumed once, scoped to a conversation and actor, and rejected after cancellation/completion. Question state is in memory only.

Async Codex questions (`request_user_input_async`) also open the answer form. Answers steer the active turn or start a continuation in the same thread if the provider turn has already ended. The form stays open until answered, cancelled or expired.

Codex question-enabled streaming turns use app-server with `features.default_mode_request_user_input=true`. Other permission prompts are denied. Cancelling interrupts Codex. Discord and Slack show a stopped status and remove the running-task controls. Discord refreshes the remaining time even while no text arrives. Text received while a display update is pending is coalesced and rendered afterward.

Secret sessions, schedules, slash commands and remote session inputs without a known actor are outside this initial scope. Claude Code, Copilot and OpenCode question adapters are not included. Claude Code transport and tool configuration retain their existing behavior.

Protocol references: [Codex App Server](https://developers.openai.com/codex/app-server). No additional SDK dependency.


### Accepted turns and connection recovery

Web Chat saves a request ID before sending ordinary Web or linked Discord/Slack input. The server persists an acceptance receipt and returns HTTP 202 before AI completion. Closing the page or losing the acceptance response does not cancel or resubmit an accepted turn. The composer remains clear while the same request ID is checked; a definite rejection before acceptance restores the input for correction. An AI failure after acceptance stays in the history and does not restore a draft. Secret sessions and existing control commands retain their separate execution paths.

After successful AI completion, Discord receives the original Web input text and photos, then the answer and output files, labeled with the Web user and answering agent. The Bot account name remains unchanged; shared Web authentication does not identify an individual. Failed or cancelled AI turns do not publish this completion bundle. Slack continues to receive only the completed result. Web and the original chat share the same session, provider context, workspace and channel settings. Concurrent input in the same execution context is rejected rather than starting two runs. Results are stored before external delivery. If the original chat is disconnected, the result remains available on Web; delivery can be retried independently of AI execution, including original input and attachments on Discord. An ambiguous external post is not automatically repeated. A new linked thread also uses a creation request ID, so losing the creation response does not silently create another thread.

After restart, accepted turns that never started can resume; previously running turns are marked interrupted and are not automatically rerun. Receipt and delivery data are stored under `DATA_DIR/conversation-turns`; creation receipts are under `DATA_DIR/conversation-creations`. Secret conversations are excluded from these stores. The pending request in the browser is held in sessionStorage for recovery in the same tab. This does not merge unrelated Discord and Slack conversations.
