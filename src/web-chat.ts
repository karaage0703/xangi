import { accountSettings, changeAccountSettings } from './web-account-settings.js';
import { ValidationError as AccountValidationError } from './errors.js';
import {
  agentAccount,
  currentAccountId,
  selectedAccount,
  withAccount,
} from './backend-accounts.js';
import { supportsTextOnly, textOnly } from './text-only.js';
import { sharedDelegationDefaults } from './agent-connection-work.js';
import {
  proxyConnectionSession,
  connectionApiHeader,
  isConnectionSessionRoute,
  closeConnectionWaiting,
  privateWorkChannelRoute,
  requestDedicatedWorkChannel,
} from './agent-connection-http.js';
import { connectionSessionId, connectionSessionRef } from './connection-session-id.js';
import { AgentConnectionStore } from './agent-connections.js';
import {
  workChannelConnection,
  sameWorkChannel,
  type ConnectionRoute,
  type WorkChannel,
} from './agent-work-channel-routing.js';
import {
  agentConnectionMonitor,
  installAgentConnectionMonitorWorker,
} from './agent-connection-monitor.js';
import { executeWebSelection } from './web-command-selection.js';
import { parentHistorySnapshot } from './agent-context.js';
import { serveWebAsset } from './web-assets.js';
import { RevisionCache } from './revision-cache.js';
import {
  AVATAR_BODY_LIMIT,
  findAgentAvatar,
  removeAgentAvatar,
  saveAgentAvatar,
} from './web-agent-avatar.js';
import { agentPetCreationPrompt, findAgentPet } from './web-agent-pet.js';
import { sessionExecutionOrigin } from './session-source.js';
import type { PlatformCompletionRefs } from './platform-completion.js';
import { answerUserInput, listUserInputs, requestUserInput } from './user-input.js';
import { configuredChannelsSnapshot } from './configured-channels.js';
import { proxyExtensionRequest, attachExtensionWebSockets } from './extension-web-proxy.js';
import { instanceCliCommand } from './instance-cli.js';
import { runDelegatingLeader } from './team-delegation.js';
import { DEFAULT_TEAM_AGENT_ID } from './teams.js';
import { SECRET_NOTICE, parseSecretCommand, isSecretSession } from './secret.js';
import {
  discordChildSummary,
  checkAgentParents,
  parentDeliveryDue,
  parentWatchSettings,
} from './agent-parent-watch.js';
import { reserveTeamContinuation } from './team-runner.js';
import { executeAgentWork, registerAgentWork, prepareAgentWork } from './agent-work.js';
import { validateTeamAssignments } from './teams.js';
import { registerTeamRunner } from './team-runner.js';
import {
  agentWorkChannel,
  channelAgent,
  projectSessionAgent,
  registerAgentSelection,
  removeRegisteredTeam,
  removeRegisteredAgent,
  removeRegisteredWorkspace,
  resolveAgentBackend,
  sessionAgent,
} from './agent-selection.js';
import { DocumentAttachments, AttachmentError, attachmentPaths } from './document-attachments.js';
import { registerProjectAgents } from './project-agent-command.js';
import { ProjectCatalog, type SharedProject } from './project-catalog.js';
import {
  ExtensionFavorites,
  parseFavoriteAction,
  defaultExtensionName,
} from './extension-favorites.js';
import { latestModelExecution } from './model-execution-display.js';
/**
 * Web チャット UI — 複数スレッド並存・並列ストリーミング対応版
 *
 * 各 Web セッションは contextKey = `web-chat:<appSessionId>` で独立。
 * 同時に複数のセッションを保持・操作できる。
 */
import { webSessionTurns } from './web-session-turns.js';
import {
  ConversationService,
  ConversationError,
  DeliveryUnavailable,
} from './conversation-service.js';
import { conversationBusy, subscribeConversationReservations } from './conversation-locks.js';
import { resolveRunningSession } from './running-session-context.js';
import { createLinkedConversation, forgetLinkedConversation } from './conversation-creation.js';
import { newSessionWorkspaceId } from './session-workspace.js';
import { buildAttachmentResult, buildPromptWithAttachments } from './file-utils.js';
import { createServer } from 'http';
import { createHash, randomBytes } from 'crypto';
import type { IncomingMessage, ServerResponse } from 'http';
import {
  readFileSync,
  watch,
  type FSWatcher,
  writeFileSync,
  existsSync,
  readdirSync,
  statSync,
  mkdirSync,
  realpathSync,
} from 'fs';
import { join, dirname, extname, basename, isAbsolute, resolve } from 'path';
import { homedir } from 'os';
import { fileURLToPath } from 'url';
import type { AgentRunner } from './agent-runner.js';
import type { SlackRemoteInputBridge } from './slack.js';
import type { DiscordRemoteInputBridge } from './discord/message-handler.js';
import {
  getSession,
  setSession,
  ensureSession,
  listAllSessions,
  getSessionEntry,
  getActiveSessionId,
  updateSessionTitle,
  updateSessionProject,
  incrementMessageCount,
  createWebSession,
  clearResumedFromSessionId,
  setProviderSessionId,
  activateSession,
  removeSession,
  closeSession,
  closeSessions,
  reopenSession,
  getSessionLifecycle,
  WEB_CHAT_CONTEXT_PREFIX,
  subscribeSessionChanges,
} from './sessions.js';
import {
  readSessionMessages,
  readSessionMessagesPage,
  readSessionMessagesTail,
  updateMessageContent,
  updateLatestMessageUsage,
  attachLatestAssistantAttachments,
  attachPlatformMessageId,
  deleteMessage as deleteTranscriptMessage,
  deleteSessionTranscript,
  ensureVisibleAssistantResponse,
  isValidTranscriptSessionId,
} from './transcript-logger.js';
import { threadIdFor, turnIdFor, events, subscribeEvents } from './events-emitter.js';
import {
  getActivity,
  readToolHistory,
  readTurnHistory,
  subscribeActivity,
} from './activity-store.js';
import { TIMEOUT_EXTEND_ENABLED } from './constants.js';
import { runWithBubbleEvents } from './bubble-events-runner.js';
import {
  buildAiSessionTitleSource,
  generateAiSessionTitle,
  startAiSessionTitle,
} from './ai-session-title.js';
import {
  deriveActivityThreadIdFromFirstMessage,
  deriveSessionOrigin,
  deriveTitleFromFirstMessage,
  stripPromptMetadata,
  stripUserPromptHookContexts,
  truncateSessionTitle,
} from './session-title.js';
import { isSchedulerRunId } from './scheduler-run.js';
import { handleInterChatRequest } from './inter-instance-chat/web-server.js';
import { getInterChatConfig } from './inter-instance-chat/index.js';
import { resolveAccessUrls, formatAccessUrls, primaryAccessUrl } from './access-urls.js';
import { resolveWebChatHost, resolveWebChatPort } from './web-status.js';
import { handleEventsStreamRequest } from './events-stream-server.js';
import { handlePetInboxRequest, isInboxPath } from './pet-inbox-server.js';
import { handleEvenTerminalRequest } from './even-terminal-server.js';
import { TurnLatencyRecorder } from './turn-latency.js';
import { readAccountUsage } from './usage-monitor.js';
import { renderSlackEmojiAliases } from './slack-emoji.js';
import { buildPrefetchedHistoryBlock } from './prefetched-history.js';
import {
  appendReplySuggestionInstruction,
  fallbackReplySuggestions,
  sanitizeReplySuggestionOutput,
  stripReplySuggestionMarkup,
} from './reply-suggestions.js';
import type { AgentBackend, Config, EffortLevel } from './config.js';
import { readAccountDirectory, hideAccountEmails } from './account-identity.js';
import { saveSettings, loadReplySuggestionsEnabled } from './settings.js';
import type { BackendResolver, ChannelOverride } from './backend-resolver.js';
import { discoverBackendModels } from './backend-models.js';
import {
  getSupportedEffortLevels,
  getSupportedEffortLevelsForModel,
  hasUsableModelForEffort,
  supportsEffort,
} from './backend-effort.js';
import { ScheduleRunError, type Platform, type Schedule, type Scheduler } from './scheduler.js';
import {
  parseWebScheduleInput,
  parseWebScheduleDestination,
  WEB_SCHEDULE_NEW_SESSION_ID,
} from './web-schedules.js';
import type { Skill } from './skills.js';
import { processManager } from './process-manager.js';
import {
  executeWebCommand,
  getWebCommandDefinitions,
  webModelOptions,
} from './web-slash-commands.js';
import { WorkspaceBrowser, WorkspaceBrowserError } from './workspace-browser.js';
import { prependWebProjectPrompt, WebProjectError, normalizeAgentOptions } from './web-projects.js';
import { registerStreamFinalizer } from './stream-finalizer.js';
import {
  createExtensionSetupRequest,
  createExtensionUninstallRequest,
  installDevelopmentExtension,
  listDevelopmentExtensionCatalog,
  loadExtensionIdsReservedForRepository,
  resolveDevelopmentExtensionService,
  resolveExtensionDeviceService,
  uninstallDevelopmentExtension,
} from './extension-catalog.js';
import {
  createCommunityCatalogReader,
  findCommunityExtension,
} from './community-extension-catalog.js';
import {
  isGitCommitSha,
  parsePublicGitHubRepositoryUrl,
  preparePublicGitHubExtension,
} from './extension-repository.js';
import {
  isExtensionId,
  listExtensions,
  loadExtensionManifest,
  resolveExtensionAgentBackend,
} from './extensions.js';
import { readExtensionIcon } from './extension-icon.js';
import { createExtensionUpdateRequest } from './extension-update.js';
import type { WorkspaceEntry, WorkspaceRegistry } from './workspace-registry.js';
import { AgentRunError, AgentRunStore, type AgentRun } from './agent-runs.js';
import {
  isAllowedExternalChatUrl,
  type ExternalChatPlatform,
  type ExternalChatUrlResolvers,
} from './external-chat-link.js';
import {
  acceptsSameHostMutation,
  readJsonBody as readBody,
  readRawBody,
  sendJson,
  serveFile,
  uploadMaxBytes,
} from './web-http.js';
import { isRealFileWithin, parseDisplayedUserAttachments } from './web-file-security.js';
import {
  updateWebRuntimeSetting,
  webChannelRuntimeSettingsSnapshot,
  webRuntimeSettingsSnapshot,
} from './web-runtime-settings.js';
import {
  updateWebConnectionSetting,
  updateWebStartupSetting,
  webConnectionSettingsSnapshot,
  webStartupSettingsSnapshot,
} from './web-startup-settings.js';
import { updateBackendTool, type BackendToolUpdateResult } from './backend-auth-status.js';
import {
  listSettingsChannelsWithTimeout,
  settingsChannelListErrorMessage,
  type SettingsChannel,
  type SettingsChannelListers,
  type SettingsPlatform,
} from './settings-channels.js';
import { handleRemotePlatformRequest } from './remote-platform-server.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const SESSION_LIST_LIMIT = 100;
const SESSION_LIST_MAX_LIMIT = 200;
const SESSION_MESSAGE_LIMIT = 50;
const SESSION_MESSAGE_MAX_LIMIT = 200;
const ACTIVE_DOWNLOAD_EXTENSIONS = new Set([
  '.html',
  '.htm',
  '.xhtml',
  '.svg',
  '.js',
  '.mjs',
  '.css',
  '.xml',
]);
const FILE_MIME_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.aac': 'audio/aac',
  '.mp3': 'audio/mpeg',
  '.mov': 'video/quicktime',
  '.mp4': 'video/mp4',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.yaml': 'application/x-yaml; charset=utf-8',
  '.yml': 'application/x-yaml; charset=utf-8',
  '.zip': 'application/zip',
};

function serveDownload(
  req: IncomingMessage,
  res: ServerResponse,
  filePath: string,
  sourceText = false
): void {
  const ext = extname(filePath).toLowerCase();
  const mime =
    sourceText && (ext === '.ts' || ext === '.tsx')
      ? FILE_MIME_TYPES['.txt']
      : FILE_MIME_TYPES[ext];
  const disposition =
    !mime || ACTIVE_DOWNLOAD_EXTENSIONS.has(ext)
      ? `attachment; filename="${encodeURIComponent(basename(filePath))}"`
      : undefined;
  serveFile(req, res, filePath, mime || 'application/octet-stream', disposition);
}

/** appSessionId に対応する contextKey を返す */
function webContextKey(appSessionId: string): string {
  return `${WEB_CHAT_CONTEXT_PREFIX}${appSessionId}`;
}

/** appSessionId が web セッションかどうか */
function isWebSession(appSessionId: string): boolean {
  const entry = getSessionEntry(appSessionId);
  return entry?.platform === 'web';
}

function sessionThreadId(session: {
  id: string;
  platform: string;
  contextKey: string;
}): string | null {
  if (session.platform === 'web') return threadIdFor('web', session.id);
  if (session.platform === 'discord') return threadIdFor('discord', session.contextKey);
  if (session.platform === 'slack') return threadIdFor('slack', session.contextKey);
  if (session.platform === 'line')
    return threadIdFor('line', session.contextKey.replace(/^line:/, ''));
  if (session.platform === 'telegram')
    return threadIdFor('telegram', session.contextKey.replace(/^telegram:(?:chat|dm):/, ''));
  return null;
}

/** 同一 appSessionId への並行送信を抑止するためのビジー集合 */
const busySessions = webSessionTurns;

function hasInternalPromptMetadata(text: string): boolean {
  return /\[システム注記:|\[runtime\]|<prefetched-history\b|(?:<|\[)system-context(?:>|\])|<xangi_reply|(?:🧵 スレッド元|💬 返信元)|\[チャンネルルール（必ず従うこと）\]|\[USER PROMPT HOOK CONTEXT:/.test(
    text
  );
}

interface WebChatOptions {
  /** Initialize shared Agent/tool services without opening an HTTP listener. */
  initializeOnly?: boolean;
  platformTurnBusy?: (contextKey: string) => boolean;
  agentRunner: AgentRunner;
  /**
   * HTML UI and Web-only APIs are disabled when false. The shared HTTP
   * listener still exposes the companion API used by xangi-pets.
   */
  uiEnabled?: boolean;
  port?: number;
  historyPrefetch?: Config['historyPrefetch'];
  replySuggestions?: Config['web'];
  config?: Config;
  resolver?: BackendResolver;
  scheduler?: Scheduler;
  discordScheduleSettingsChannelId?: (channelId: string) => string | undefined;
  destinationLabelResolverRef?: {
    current?: (platform: Platform, destinationId: string) => string | undefined;
  };
  settingsChannelListers?: SettingsChannelListers;
  skillsRef?: { current: Skill[] };
  completionBridgeRefs?: PlatformCompletionRefs;
  slackRemoteInputRef?: { current?: SlackRemoteInputBridge };
  discordRemoteInputRef?: { current?: DiscordRemoteInputBridge };
  connectionRoutes?: ConnectionRoute[];
  validateConnectionChat?: (
    platform: WorkChannel['platform'],
    channelId: string,
    projectId?: string
  ) => SharedProject | undefined;
  host?: string;
  discoverModels?: typeof discoverBackendModels;
  extensionUpdateRequest?: typeof createExtensionUpdateRequest;
  workspaceRegistry?: WorkspaceRegistry;
  externalChatUrlResolvers?: ExternalChatUrlResolvers;
  updateBackend?: (id: string) => Promise<BackendToolUpdateResult>;
}

export function startWebChat(options: WebChatOptions) {
  const { agentRunner } = options;
  const historyPrefetch = options.historyPrefetch ?? { enabled: false, count: 10 };
  const replySuggestions = options.replySuggestions ?? {
    replySuggestions: false,
    replySuggestionCount: 3,
  };
  const port = resolveWebChatPort(options.port).port;
  const host = resolveWebChatHost(options.host);
  const connectionApi = Boolean(
    options.initializeOnly && process.env.XANGI_AGENT_CONNECTION_ID && process.send
  );
  const connectionKey = connectionApi ? randomBytes(32).toString('hex') : undefined;
  const uiEnabled = (options.uiEnabled ?? true) || connectionApi;
  const workdir = process.env.WORKSPACE_PATH || process.cwd();
  const dataDir = process.env.DATA_DIR || join(workdir, '.xangi');
  const workspaceRegistry = options.workspaceRegistry;
  const workspaceBrowsers = new Map<string, { path: string; browser: WorkspaceBrowser }>();
  const resolveWorkspace = async (workspaceId?: unknown): Promise<WorkspaceEntry> => {
    const id =
      typeof workspaceId === 'string' && workspaceId.trim()
        ? workspaceId.trim()
        : webProjects.defaultAgent().workspaceId || 'default';
    if (!workspaceRegistry) {
      if (id !== 'default') throw new WebProjectError('Workspaceが見つかりません', 404);
      return { id: 'default', name: 'default', path: realpathSync(workdir), isDefault: true };
    }
    return workspaceRegistry.resolveById(id);
  };
  const resolveWorkspaceBrowser = async (workspaceId?: unknown) => {
    const workspace = await resolveWorkspace(workspaceId);
    let cached = workspaceBrowsers.get(workspace.id);
    if (!cached || cached.path !== workspace.path) {
      const browser = new WorkspaceBrowser(
        workspace.path,
        undefined,
        options.config?.web?.workspaceBrowserExclude
      );
      cached = { path: workspace.path, browser };
      workspaceBrowsers.set(workspace.id, cached);
    }
    return { workspace, browser: cached.browser };
  };
  const resolveRequestedWorkspaceFile = async (rawUrl: string) => {
    const url = new URL(rawUrl, 'http://localhost');
    const requestedPath = url.searchParams.get('path') || '';
    if (!requestedPath) throw new WebProjectError('Forbidden', 403);
    let workspace: WorkspaceEntry;
    try {
      workspace = await resolveWorkspace(url.searchParams.get('workspaceId') || undefined);
    } catch (error) {
      throw new WebProjectError(
        'Workspace not found',
        error instanceof WebProjectError ? error.status : 404
      );
    }
    return {
      workspace,
      filePath: isAbsolute(requestedPath)
        ? resolve(requestedPath)
        : resolve(workspace.path, requestedPath),
    };
  };
  const webUploadDir = join(workdir, 'tmp', 'web-uploads');
  const documentAttachments = new DocumentAttachments(join(dataDir, 'document-previews'), [
    webUploadDir,
  ]);
  const webProjects = new ProjectCatalog(dataDir);
  const agentConnections = new AgentConnectionStore(dataDir);
  const dedicatedChannels = (connectionId: string, platform: WorkChannel['platform']) =>
    requestDedicatedWorkChannel<{ channels: SettingsChannel[] }>(connectionId, platform);
  const dedicatedForAgent = async (platform: WorkChannel['platform'], agentId: string) => {
    const configured = workChannelConnection(await agentConnections.read(), platform, agentId);
    if (options.connectionRoutes) {
      let runningId: string | undefined;
      try {
        runningId = workChannelConnection(options.connectionRoutes, platform, agentId)?.id;
      } catch {
        // The stored selection is now valid but the active configuration requires a restart.
      }
      if (runningId !== configured?.id)
        throw new WebProjectError('専用Botの設定を反映するには再起動が必要です', 503);
    }
    return configured;
  };
  const extensionFavorites = new ExtensionFavorites(join(dataDir, 'extension-favorites.json'));
  const agentRuns = AgentRunStore.fromDataDir(dataDir);
  const parentSessionAvailable = (id: string, contextKey: string, platform?: string) => {
    const entry = getSessionEntry(id);
    if (
      !entry ||
      entry.contextKey !== contextKey ||
      (platform && entry.platform !== platform) ||
      entry.archived ||
      isSecretSession(id)
    )
      return false;
    if (entry.scope === 'scheduler') {
      // A scheduled turn ends without becoming the channel's interactive conversation.
      // Only its automatic close may resume; an explicit close still cancels continuation.
      return (
        Boolean(entry.agent?.providerSessionId) &&
        (getSessionLifecycle(id) === 'open' || entry.closeReason === 'scheduled')
      );
    }
    return getSessionLifecycle(id) === 'open' && getActiveSessionId(contextKey) === id;
  };
  const completionDestination = (
    run: AgentRun
  ): { parent?: string; platform?: AgentRun['parentPlatform']; sessionId?: string } => {
    // Team member follow-ups report to the original caller, never wake the Team execution session.
    if (run.teamTurnId && run.parentContextKey?.startsWith(WEB_CHAT_CONTEXT_PREFIX)) {
      const owner = agentRuns
        .list()
        .find((r) => `${WEB_CHAT_CONTEXT_PREFIX}${r.appSessionId}` === run.parentContextKey);
      if (owner)
        return {
          parent: owner.parentContextKey,
          platform: owner.parentPlatform,
          sessionId: owner.parentAppSessionId,
        };
    }
    return {
      parent: run.parentContextKey,
      sessionId: run.parentAppSessionId,
      platform:
        run.parentPlatform ??
        (run.parentContextKey?.startsWith(WEB_CHAT_CONTEXT_PREFIX) ? 'web' : undefined),
    };
  };
  const watchSettings = parentWatchSettings();
  const completionDeliveries = new Set<string>();
  const notifyAgentRunParent = (completed: AgentRun) => {
    // The leader synchronously collects nested results; do not start a second leader turn.
    if (!uiEnabled || completed.delegationRootId) return;
    const destinationInfo = completionDestination(completed);
    const parent = destinationInfo.parent;
    if (!parent || completionDeliveries.has(parent)) return;
    if (
      agentRunner.getTimeoutState?.(parent).active ||
      conversationBusy(parent) ||
      Boolean(options.platformTurnBusy?.(parent)) ||
      Object.values(options.completionBridgeRefs ?? {}).some((ref) => ref.current?.isBusy(parent))
    )
      return;
    const platform =
      destinationInfo.platform ?? (parent.startsWith(WEB_CHAT_CONTEXT_PREFIX) ? 'web' : undefined);
    if (!platform) return;
    const runs = agentRuns.list();
    const due = runs.filter(
      (run) =>
        completionDestination(run).parent === parent &&
        parentDeliveryDue(run, Date.now(), watchSettings.checkMs)
    );
    if (!due.length) return;
    const first = due[0];
    const sessionId = completionDestination(first).sessionId;
    // Retry the same durable receipt; never merge newly completed children into an old request.
    const pending = due.filter(
      (run) =>
        completionDestination(run).sessionId === sessionId &&
        run.parentDeliveryRequestId === first.parentDeliveryRequestId
    );
    const requestId =
      first.parentDeliveryRequestId ||
      'agent-' +
        createHash('sha256')
          .update(
            JSON.stringify(pending.map((run) => [run.id, run.completedAt, run.workRevision]).sort())
          )
          .digest('hex');
    const results = pending.map((run) => ({
      id: run.id,
      status: run.status,
      durationMs: run.durationMs,
      usage: run.usage,
      result: run.result?.slice(0, 2000),
      error: run.error?.slice(0, 1000),
      workThread: run.workThread?.url,
      workDeliveryError: run.workDeliveryError,
    }));
    const prompt =
      `[子エージェントの実行完了]\n${JSON.stringify(results)}\n` +
      'Review all results and answer the request. If fixes are needed, you may send a follow-up to the same child agent.';
    completionDeliveries.add(parent);
    void (async () => {
      for (const run of pending) agentRuns.markParentDeliveryAttempt(run.id);
      {
        if (!sessionId) throw new Error('Parent session identity is missing');
        if (!conversationService) throw new Error('Conversation execution is unavailable');
        if (!parentSessionAvailable(sessionId, parent, platform))
          throw new Error('The requesting parent session is no longer active');
        if (
          (platform === 'line' || platform === 'telegram') &&
          !options.completionBridgeRefs?.[platform]?.current
        )
          throw new DeliveryUnavailable('元のチャットに接続できません');
        agentRuns.bindParentDelivery(
          pending.map((run) => run.id),
          requestId
        );
        const previous = conversationService.lookup(sessionId, requestId);
        if (!previous)
          conversationService.submit({
            source: 'agent-completion',
            discordChildSummary:
              platform === 'discord' && options.config?.completion.showElapsed !== false
                ? discordChildSummary(pending, runs, (run) => {
                    const config = getSessionEntry(run.appSessionId)?.selectedAgentConfig;
                    return config?.team?.name || config?.name || run.agentId || 'Agent';
                  })
                : undefined,
            requestId,
            appSessionId: sessionId,
            contextKey: parent,
            message: prompt,
            attachments: [],
          });
        let receipt = await conversationService.settled(sessionId, requestId);
        if (previous && receipt.state === 'completed' && receipt.delivery === 'failed')
          receipt = await conversationService.retryDelivery(sessionId, requestId);
        if (receipt.state !== 'completed' || !['none', 'delivered'].includes(receipt.delivery))
          throw new Error(
            receipt.error ||
              receipt.deliveryError ||
              `Parent completion ${receipt.state}/${receipt.delivery}`
          );
      }
      for (const run of pending) {
        const current = agentRuns.get(run.id);
        if (current?.completedAt === run.completedAt && current?.workRevision === run.workRevision)
          agentRuns.markParentNotified(run.id);
      }
    })()
      .then(() => {
        invalidateSessionSnapshots();
        completionDeliveries.delete(parent);
        const next = agentRuns
          .list()
          .find(
            (run) =>
              completionDestination(run).parent === parent &&
              run.completedAt &&
              !run.parentNotifiedAt
          );
        if (next) notifyAgentRunParent(next);
      })
      .catch((error) => {
        completionDeliveries.delete(parent);
        for (const run of pending) {
          const current = agentRuns.get(run.id);
          if (
            current?.completedAt === run.completedAt &&
            current?.workRevision === run.workRevision
          )
            agentRuns.setParentDeliveryError(
              run.id,
              error instanceof Error ? error.message : String(error)
            );
        }
        invalidateSessionSnapshots();
        console.error(`[agent-run] Parent completion delivery failed for ${completed.id}:`, error);
      });
  };
  let checkingParents = false;
  const parentWatch = setInterval(() => {
    if (!uiEnabled || checkingParents) return;
    checkingParents = true;
    void checkAgentParents({
      store: agentRuns,
      ...watchSettings,
      destination: completionDestination,
      notify: notifyAgentRunParent,
      isDelivering: (parent) => completionDeliveries.has(parent),
      send: async (platform, destination, text) => {
        const sender = options.scheduler?.getSender(platform);
        if (!sender) throw new Error(`No sender for ${platform}`);
        await sender(
          platform === 'web' && destination.startsWith(WEB_CHAT_CONTEXT_PREFIX)
            ? destination.slice(WEB_CHAT_CONTEXT_PREFIX.length)
            : destination,
          text
        );
      },
    })
      .catch((error) => console.error('[agent-run] Parent watchdog failed:', error))
      .finally(() => {
        checkingParents = false;
      });
  }, watchSettings.checkMs);
  parentWatch.unref();
  registerAgentWork({
    store: agentRuns,
    runner: agentRunner,
    notify: notifyAgentRunParent,
    reserve: reserveTeamContinuation,
  });
  const startAgentRun = async (body: Record<string, unknown>) => {
    if (!options.resolver) {
      throw new AgentRunError('この環境ではAgent Runを利用できません', 503);
    }
    const parentKey = typeof body.parentContextKey === 'string' ? body.parentContextKey : undefined;
    const parentId = parentKey
      ? (resolveRunningSession(parentKey) ??
        (parentKey.startsWith(WEB_CHAT_CONTEXT_PREFIX)
          ? parentKey.slice(WEB_CHAT_CONTEXT_PREFIX.length)
          : getActiveSessionId(parentKey)))
      : undefined;
    const parentProjectId = parentId ? getSessionEntry(parentId)?.projectId : undefined;
    const projectId =
      typeof body.projectId === 'string'
        ? body.projectId
        : parentProjectId && webProjects.get(parentProjectId)
          ? parentProjectId
          : undefined;
    if (projectId && !webProjects.get(projectId))
      throw new AgentRunError('Projectが見つかりません', 404);
    const agentId = typeof body.agentId === 'string' ? body.agentId : undefined;
    const teamLeaderId = typeof body.teamLeaderId === 'string' ? body.teamLeaderId : undefined;
    const parentEntry = parentId ? getSessionEntry(parentId) : undefined;
    const inheritParent = body.inheritParent === true;
    if (inheritParent && (!parentEntry || teamLeaderId))
      throw new AgentRunError('selfには有効な親セッションが必要です', 400);
    let execution = webProjects.execution(undefined, teamLeaderId || agentId);
    if (inheritParent && parentEntry) {
      const source = sessionAgent(parentId!) || parentEntry.selectedAgentConfig;
      const parentBackend = source
        ? resolveAgentBackend(options.resolver, source)
        : options.resolver.resolve(parentEntry.agentBindingKey || parentKey);
      const sharedPrompt = parentProjectId ? webProjects.get(parentProjectId)?.prompt : undefined;
      execution = {
        ...(source || execution!),
        ...parentBackend,
        team: undefined,
        prompt: [sharedPrompt, source?.prompt || execution?.prompt].filter(Boolean).join('\n\n'),
        workspaceId: parentEntry.workspaceId || execution?.workspaceId || 'default',
      };
    }
    if (execution && body.teamSnapshot)
      execution.team = structuredClone(body.teamSnapshot) as NonNullable<typeof execution.team>;

    if (execution?.team?.leadership === 'caller')
      execution.team.assignments = validateTeamAssignments(execution.team, body.teamAssignments);
    // A dispatched Team already has assignments. Its caller instructions belong only
    // to the conversation that plans the batch, never to the member execution prompt.
    const instruction = execution?.team ? '' : String(execution?.prompt || body.instruction || '');
    const delegatedTeam = body.delegationTeam as AgentRun['delegationTeam'];
    const task =
      String(body.task || '') +
      (delegatedTeam
        ? `

You are the designated leader of Team ${delegatedTeam.name} (ID: ${delegatedTeam.id}). Plan the work, use team show/run/wait for this Team only, review member results, request revisions if needed, and produce the integrated answer. Do not start another leader.
Shared instructions:
${delegatedTeam.prompt}`
        : '');
    const defaults =
      !inheritParent && (teamLeaderId || agentId) === DEFAULT_TEAM_AGENT_ID
        ? ((await sharedDelegationDefaults()) ?? options.resolver.resolve())
        : undefined;
    const backend = String(
      (agentId
        ? defaults?.backend || execution?.backend || options.resolver.resolve().backend
        : body.backend) ||
        (body.parentContextKey
          ? options.resolver.resolve(String(body.parentContextKey)).backend
          : '')
    ).trim() as AgentBackend;
    const modelValue = defaults ? defaults.model : agentId ? execution?.model : body.model;
    const effortValue = defaults ? defaults.effort : agentId ? execution?.effort : body.effort;
    const model = modelValue ? String(modelValue).trim() : undefined;
    const effort = effortValue ? (String(effortValue) as EffortLevel) : undefined;
    const localOptions = normalizeAgentOptions(
      agentId ? { ...execution, ...defaults, backend } : { ...body, backend }
    );
    if (!options.resolver.isBackendSelectable(backend)) {
      throw new AgentRunError(
        `利用可能なバックエンドを指定してください: ${options.resolver.getSelectableBackends().join(', ')}`,
        400
      );
    }
    if (effort && !supportsEffort(backend, effort)) {
      throw new AgentRunError(
        `${backend} のeffortは ${getSupportedEffortLevels(backend).join(', ') || '未対応'} です`,
        400
      );
    }
    if (effort && !hasUsableModelForEffort(backend, model)) {
      throw new AgentRunError(`${backend}でeffortを指定するにはモデルも必要です`, 400);
    }
    await withAccount(backend, currentAccountId(backend, execution?.account), () =>
      validateDiscoveredModelEffort(
        backend,
        model,
        effort,
        (message) => new AgentRunError(message, 400)
      )
    );

    const workspace =
      inheritParent &&
      parentEntry?.workspaceId &&
      parentEntry.workspacePath &&
      !body.workspaceOverride &&
      workspaceRegistry
        ? await workspaceRegistry.resolveSnapshot(
            parentEntry.workspaceId,
            parentEntry.workspacePath
          )
        : await resolveWorkspace(
            inheritParent && typeof body.workspaceOverride === 'string'
              ? body.workspaceOverride
              : agentId
                ? execution?.workspaceId
                : body.workspaceId
          );
    if (inheritParent && execution) execution.workspaceId = workspace.id;
    const history =
      inheritParent && body.contextMode === 'history'
        ? parentHistorySnapshot(workdir, parentId!)
        : '';
    const appSessionId = createWebSession({
      secret: inheritParent && parentEntry?.secret === true,
      executionOrigin: sessionExecutionOrigin(parentId ? getSessionEntry(parentId) : undefined),
      parentAppSessionId: parentId,
      projectId,
      selectedAgentId: agentId,
      selectedAgentConfig: execution,
      title:
        String(body.title || '').trim() || `Agent Run: ${backend}${model ? ` / ${model}` : ''}`,
      workspaceId: workspace.id,
      workspacePath: workspace.path,
    });
    const run = agentRuns.create({
      task,
      workPresentation: { assignment: String(body.task || '') },
      backend,
      model,
      effort,
      localLlmMode: localOptions.localLlmMode,
      localLlmReasoningEffort: localOptions.localLlmReasoningEffort,
      workspaceId: workspace.id,
      workspacePath: workspace.path,
      appSessionId,
      projectId,
      agentId,
      teamId: execution?.team?.id,
      requestId: typeof body.requestId === 'string' ? body.requestId : undefined,
      requestSignature:
        typeof body.requestSignature === 'string' ? body.requestSignature : undefined,
      contextMode: body.contextMode === 'history' ? 'history' : 'fresh',
      selfDelegation: body.selfDelegation === true,
      teamDelegation: body.teamDelegation as AgentRun['teamDelegation'],
      delegationRootId: body.delegationRootId as string | undefined,
      delegatedMemberCount: body.delegatedMemberCount as number | undefined,
      delegationTeam: delegatedTeam,
      parentContextKey: body.parentContextKey as string | undefined,
      parentAppSessionId: parentId,
      parentPlatform: body.parentPlatform as AgentRun['parentPlatform'],
    });
    try {
      run.workThread = await prepareAgentWork(run, agentRuns);
    } catch (error) {
      const failed = agentRuns.markFailed(run.id, error);
      notifyAgentRunParent(failed);
      return failed;
    }
    invalidateSessionSnapshots();

    void (async () => {
      const contextKey = webContextKey(appSessionId);
      agentRuns.markRunning(run.id);
      try {
        const runOptions = {
          channelId: contextKey,
          settingsChannelId: contextKey,
          appSessionId,
          platform: 'web' as const,
          secret: inheritParent && parentEntry?.secret === true,
          defaultBackend: backend,
          defaultModel: model,
          defaultEffort: effort,
          defaultLocalLlmMode: localOptions.localLlmMode,
          defaultLocalLlmReasoningEffort: localOptions.localLlmReasoningEffort,
          workdir: workspace.path,
          // Permission policy comes from administrator configuration.
        };
        const result = await executeAgentWork(
          run,
          agentRuns,
          runOptions,
          (prompt, callbacks, nextOptions) =>
            runDelegatingLeader(
              run,
              agentRuns,
              agentRunner,
              `[プラットフォーム: Web]\n${instruction ? instruction + '\n\n' : ''}${history}${prompt}`,
              callbacks,
              nextOptions
            )
        );
        setSession(contextKey, result.sessionId);
        setProviderSessionId(
          appSessionId,
          result.sessionId,
          backend,
          model,
          effort,
          result.sessionMode
        );
        incrementMessageCount(appSessionId);
        if (result.failed) {
          notifyAgentRunParent(agentRuns.get(run.id)!);
        } else {
          notifyAgentRunParent(agentRuns.get(run.id)!);
        }
      } catch (error) {
        notifyAgentRunParent(agentRuns.markFailed(run.id, error));
      } finally {
        invalidateSessionSnapshots();
      }
    })();

    return run;
  };
  registerTeamRunner({ registry: workspaceRegistry, runs: agentRuns, resolver: options.resolver });
  registerAgentSelection(dataDir, {
    hasConnections: (id) => agentConnections.hasAgent(id),
    catalog: webProjects,
    registry: workspaceRegistry,
    runner: agentRunner,
    busy: (contextKey) =>
      busySessions.has(contextKey.replace(/^web-chat:/, '')) ||
      conversationBusy(contextKey) ||
      Boolean(options.platformTurnBusy?.(contextKey)),
  });
  registerProjectAgents({
    catalog: webProjects,
    runs: agentRuns,
    start: startAgentRun,
    workspaces: workspaceRegistry,
    workspaceSwitching: options.config?.features?.workspaceSwitching !== false,
  });
  const requestExtensionUpdate = options.extensionUpdateRequest ?? createExtensionUpdateRequest;

  const resolveProject = (projectId: unknown) => {
    if (typeof projectId !== 'string' || !projectId.trim()) return undefined;
    const project = webProjects.execution(projectId.trim());
    if (!project) throw new WebProjectError('Projectが見つかりません', 404);
    return project;
  };

  const snapshotForProject = async (project: ReturnType<typeof resolveProject>) => {
    const workspace = await resolveWorkspace(project?.workspaceId);
    return { workspaceId: workspace.id, workspacePath: workspace.path };
  };

  const resolveSessionWorkspace = async (appSessionId: string) => {
    const entry = getSessionEntry(appSessionId);
    if (entry?.selectedAgentId && !entry.selectedAgentConfig) {
      return resolveWorkspace(
        webProjects.execution(entry.projectId, entry.selectedAgentId, entry.selectedAgentConfig)
          ?.workspaceId
      );
    }
    if (!entry?.workspaceId || !entry.workspacePath) return resolveWorkspace();
    if (!workspaceRegistry) return resolveWorkspace();
    return workspaceRegistry.resolveSnapshot(entry.workspaceId, entry.workspacePath);
  };

  const resolveLinkedDraftWorkspace = (agentId: string, projectId?: string) => {
    const channel = agentWorkChannel(agentId);
    if (!channel)
      throw new WebProjectError('担当エージェントの作業チャンネルが見つかりません', 409);
    const project = resolveProject(projectId);
    if (project && project.defaultAgentId !== agentId)
      throw new WebProjectError('Projectの担当が変更されました。会話を開き直してください', 409);
    const agent = project
      ? projectSessionAgent(project)
      : channelAgent(channel.platform, channel.channelId);
    return resolveWorkspace(
      newSessionWorkspaceId(channel.platform, channel.channelId, agent, workspaceRegistry)
    );
  };

  const resolveLinkedSkillPrompt = async (input: string, workdir: string) => {
    try {
      if (!input.startsWith('/')) throw new Error('スキルコマンドを指定してください');
      const result = await executeWebCommand(input, { workdir, skillsOnly: true });
      if (result.kind !== 'chat') throw new Error('実行するスキルを選択してください');
      return result.message;
    } catch (error) {
      throw new ConversationError(error instanceof Error ? error.message : String(error), 400);
    }
  };

  const projectBackendDefault = (
    project: ReturnType<typeof resolveProject>
  ): ChannelOverride | undefined => {
    if (!project?.backend) return undefined;
    return {
      backend: project.backend,
      model: project.model,
      effort: project.effort,
      localLlmMode: project.localLlmMode,
      localLlmReasoningEffort: project.localLlmReasoningEffort,
    };
  };

  const validateDiscoveredModelEffort = async (
    backend: AgentBackend,
    model: string | undefined,
    effort: EffortLevel | undefined,
    createError: (message: string) => Error
  ): Promise<void> => {
    if (!effort) return;
    const discovery = await (options.discoverModels ?? discoverBackendModels)(backend);
    if (discovery.status !== 'available') return;
    const selectedModel = model
      ? discovery.models.find((candidate) => candidate.id === model)
      : discovery.models.find((candidate) => candidate.isDefault);
    if (!selectedModel) return;
    const supportedEfforts = getSupportedEffortLevelsForModel(backend, selectedModel);
    if (!supportedEfforts.includes(effort)) {
      throw createError(
        `モデル ${selectedModel.id} のeffortは ${supportedEfforts.join(', ') || '未対応'} です`
      );
    }
  };

  const validateOpenRouterEffort = async (
    backend: string,
    model: string | undefined,
    effort: unknown
  ) => {
    if (backend !== 'openrouter' || effort === undefined || effort === null || effort === '')
      return;
    const discovery = await (options.discoverModels ?? discoverBackendModels)('openrouter');
    const selected = discovery.models.find((candidate) => candidate.id === model);
    if (discovery.status !== 'available' || !selected) {
      throw new WebProjectError(
        'モデルの推論強度を確認できません。再取得するか既定設定を選んでください',
        400
      );
    }
    if (typeof effort !== 'string' || !selected.supportedEfforts?.includes(effort)) {
      throw new WebProjectError(
        `モデル ${model} の推論強度は ${selected.supportedEfforts?.join(', ') || '指定非対応'} です`,
        400
      );
    }
  };

  const parseProjectBackendSettings = async (body: Record<string, unknown>) => {
    const backend = body.backend ? String(body.backend) : undefined;
    const model = body.model ? String(body.model).trim() : undefined;
    const effort = body.effort ? String(body.effort) : undefined;
    if (!backend) {
      if (model || effort) {
        throw new WebProjectError('モデルまたはeffortを設定するにはバックエンドが必要です', 400);
      }
      return { backend: null, model: null, effort: null } as const;
    }
    if (!options.resolver) {
      throw new WebProjectError('この環境ではProjectのバックエンド設定を利用できません', 503);
    }
    if (!options.resolver.isBackendSelectable(backend as AgentBackend)) {
      throw new WebProjectError(
        `利用可能なバックエンドを指定してください: ${options.resolver.getSelectableBackends().join(', ')}`,
        400
      );
    }
    if (effort && !supportsEffort(backend as AgentBackend, effort as EffortLevel)) {
      throw new WebProjectError(
        `${backend} のeffortは ${getSupportedEffortLevels(backend as AgentBackend).join(', ') || '未対応'} です`,
        400
      );
    }
    if (effort && !hasUsableModelForEffort(backend as AgentBackend, model)) {
      throw new WebProjectError(`${backend}でeffortを指定するにはモデルも必要です`, 400);
    }
    await validateDiscoveredModelEffort(
      backend as AgentBackend,
      model,
      effort as EffortLevel | undefined,
      (message) => new WebProjectError(message, 400)
    );
    await validateOpenRouterEffort(backend, model, body.localLlmReasoningEffort);
    return {
      backend: backend as AgentBackend,
      model: model || null,
      effort: (effort as EffortLevel | undefined) || null,
    };
  };

  const resolveWebSessionBackend = (appSessionId: string) => {
    const entry = getSessionEntry(appSessionId);
    if (!entry || entry.platform !== 'web' || !options.resolver) return undefined;
    const project = webProjects.execution(
      entry.projectId,
      entry.selectedAgentId,
      entry.selectedAgentConfig
    );
    const projectDefault = projectBackendDefault(project);
    const contextKey = webContextKey(appSessionId);
    const agent = sessionAgent(appSessionId);
    const resolved = agent
      ? resolveAgentBackend(options.resolver, agent)
      : options.resolver.resolve(contextKey, projectDefault);
    const source = agent
      ? 'agent'
      : options.resolver.getChannelOverride(contextKey)
        ? 'session'
        : projectDefault
          ? 'project'
          : 'default';
    return { ...resolved, source };
  };

  options.scheduler?.registerAgentRunner('web', async (prompt, requestedId, job, ctx) => {
    const startedAt = Date.now();
    const scheduledProject = resolveProject(job?.projectId);
    const scheduledSnapshot = await snapshotForProject(scheduledProject);
    const appSessionId =
      requestedId === WEB_SCHEDULE_NEW_SESSION_ID
        ? createWebSession({
            executionOrigin: 'automation',
            projectId: scheduledProject?.id,
            title: job?.label,
            ...scheduledSnapshot,
          })
        : requestedId;
    const entry = getSessionEntry(appSessionId);
    if (!entry || entry.platform !== 'web') {
      throw new Error(`Web session ${appSessionId} not found`);
    }
    const contextKey = webContextKey(appSessionId);
    const project = webProjects.execution(
      entry.projectId,
      entry.selectedAgentId,
      entry.selectedAgentConfig
    );
    const backendDefault = projectBackendDefault(project);
    const sessionWorkspace = await resolveSessionWorkspace(appSessionId);
    let result: Awaited<ReturnType<AgentRunner['run']>>;
    try {
      result = await agentRunner.run(
        `[プラットフォーム: Web]\n${prependWebProjectPrompt(project, prompt)}`,
        {
          sessionId: getSessionEntry(appSessionId)?.agent?.providerSessionId,
          channelId: contextKey,
          settingsChannelId: contextKey,
          appSessionId,
          platform: 'web',
          promptSource: job ? 'schedule' : undefined,
          defaultBackend: backendDefault?.backend,
          defaultModel: backendDefault?.model,
          defaultEffort: backendDefault?.effort,
          defaultLocalLlmMode: backendDefault?.localLlmMode,
          defaultLocalLlmReasoningEffort: backendDefault?.localLlmReasoningEffort,
          workdir: sessionWorkspace.path,
        }
      );
      updateLatestMessageUsage(workdir, appSessionId, ['assistant'], {
        duration_ms: Math.max(1, Date.now() - startedAt),
      });
      if (!result.failed && result.attachments?.length) {
        attachLatestAssistantAttachments(workdir, appSessionId, result.attachments);
      }
    } catch (error) {
      updateLatestMessageUsage(workdir, appSessionId, ['error'], {
        duration_ms: Math.max(1, Date.now() - startedAt),
      });
      ctx?.onDelivery?.({
        platform: 'web',
        destinationId: appSessionId,
        sessionId: getSessionEntry(appSessionId)?.agent?.providerSessionId,
      });
      throw error;
    }
    setSession(contextKey, result.sessionId);
    setProviderSessionId(appSessionId, result.sessionId);
    incrementMessageCount(appSessionId);
    ctx?.onDelivery?.({
      platform: 'web',
      destinationId: appSessionId,
      sessionId: result.sessionId,
    });
    return result.result;
  });

  const scheduleInputFromBody = (body: Record<string, unknown>) =>
    parseWebScheduleInput(body, (projectId) => resolveProject(projectId)?.id);
  const scheduleDestination = ({
    platform,
    channelId,
  }: Pick<Schedule, 'platform' | 'channelId'>) => {
    const destinationLabel = options.destinationLabelResolverRef?.current?.(platform, channelId);
    const defaultLabel = webProjects.defaultAgent().name;
    let assigneeLabel = defaultLabel;
    try {
      if (platform === 'discord') {
        const settingsChannel = options.discordScheduleSettingsChannelId?.(channelId);
        const directAgent = channelAgent('discord', channelId);
        const hasDirectBot = options.connectionRoutes?.some(
          (route) => route.platform === 'discord' && route.agentId === directAgent?.id
        );
        if (!settingsChannel && !directAgent && options.discordScheduleSettingsChannelId) {
          assigneeLabel = 'チャンネル担当（実行時に確認）';
        } else {
          const agent =
            settingsChannel && settingsChannel !== channelId && !hasDirectBot
              ? channelAgent('discord', settingsChannel)
              : directAgent;
          assigneeLabel = agent?.name ?? defaultLabel;
        }
      } else if (platform === 'slack') {
        assigneeLabel = channelAgent('slack', channelId.split(':', 1)[0])?.name ?? defaultLabel;
      } else if (platform === 'web' && channelId !== WEB_SCHEDULE_NEW_SESSION_ID) {
        assigneeLabel = sessionAgent(channelId)?.name ?? defaultLabel;
      }
    } catch {
      assigneeLabel = '担当が見つかりません';
    }
    return { destinationLabel, assigneeLabel };
  };
  const scheduleForResponse = (schedule: Schedule) => ({
    ...schedule,
    ...scheduleDestination(schedule),
    nextRunAt:
      options.config?.scheduler.enabled === false
        ? undefined
        : options.scheduler?.nextRun(schedule),
  });

  // WEB_CHAT_UPLOAD_ACCEPT: 未設定なら全許可。設定時は HTML <input accept> にそのまま渡しつつ、
  // バックエンドでも .ext 部分を抽出して拡張子検証する。MIME パターン (image/* など) は
  // フロント側のヒントとしてのみ機能し、サーバ側検証では使われない。
  const uploadAccept = (process.env.WEB_CHAT_UPLOAD_ACCEPT || '').trim();
  const uploadAllowedExts = uploadAccept
    ? uploadAccept
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter((s) => s.startsWith('.'))
    : [];

  // WEB_CHAT_DOWNLOAD_ACCEPT: 未設定なら全許可 (任意の拡張子はファイル名付き Content-Disposition
  // attachment でダウンロード)。設定時は許可拡張子を絞り、リスト外は 403 を返す。
  // UPLOAD_ACCEPT と同じ書式 (例: "image/*,.pdf,.mp3,.html")。
  // 拡張子部分 (`.html` 等) のみサーバ側検証で使われる。
  const downloadAccept = (process.env.WEB_CHAT_DOWNLOAD_ACCEPT || '').trim();
  const downloadAllowedExts = downloadAccept
    ? downloadAccept
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter((s) => s.startsWith('.'))
    : [];

  const interChatConfig = getInterChatConfig();
  const interChatEnabled = interChatConfig.enabled;
  const eventsServerEnabled = process.env.XANGI_EVENTS_SERVER_ENABLED === 'true';

  const transcriptMetadata = new Map<string, { revision: string; values: Map<string, unknown> }>();
  const metadataValue = <T>(
    id: string,
    revision: string | undefined,
    field: string,
    build: () => T
  ): T => {
    let cached = transcriptMetadata.get(id);
    if (!cached || cached.revision !== (revision || 'missing')) {
      if (transcriptMetadata.size >= 10000) transcriptMetadata.clear();
      cached = { revision: revision || 'missing', values: new Map() };
      transcriptMetadata.set(id, cached);
    }
    if (!cached.values.has(field)) cached.values.set(field, build());
    return cached.values.get(field) as T;
  };
  const sessionIndex = new RevisionCache<ReturnType<typeof collectSessionCandidates>>();
  let transcriptWatcher: FSWatcher | undefined;
  const watchTranscripts = () => {
    if (transcriptWatcher) return;
    try {
      transcriptWatcher = watch(join(workdir, 'logs', 'sessions'), () =>
        invalidateSessionSnapshots()
      );
      transcriptWatcher.on('error', () => {
        transcriptWatcher?.close();
        transcriptWatcher = undefined;
        sessionIndex.invalidate();
      });
      transcriptWatcher.unref();
    } catch {
      /* The directory may not exist until the first turn. Expiry is the fallback. */
    }
  };
  const collectSessionCandidates = () => {
    watchTranscripts();

    const runBySession = new Map(agentRuns.list().map((run) => [run.appSessionId, run]));
    const allManaged = listAllSessions();
    const managedIds = new Set(allManaged.map((session) => session.id));
    const managed = allManaged.map((s) => {
      const isCurrentSession = getActiveSessionId(s.contextKey) === s.id;
      const lifecycle = getSessionLifecycle(s.id);
      const threadId =
        s.scope === 'scheduler'
          ? `${s.platform}-schedule:${s.id}`
          : isCurrentSession
            ? sessionThreadId(s)
            : null;
      const activity = threadId ? getActivity(threadId) : undefined;
      const isActive = activity?.active === true || conversationBusy(s.contextKey);
      const timeoutState =
        isActive && s.contextKey ? agentRunner.getTimeoutState?.(s.contextKey) : undefined;
      const storedTitle = s.title || '';
      const transcriptPath = join(workdir, 'logs', 'sessions', `${s.id}.jsonl`);
      const transcriptStat = existsSync(transcriptPath) ? statSync(transcriptPath) : undefined;
      const transcriptUpdatedAt = transcriptStat?.mtime.toISOString();
      const execution = latestModelExecution(s);
      // Historical sessions must not inherit today's project or CLI defaults.
      const backend = s.agent
        ? {
            backend: s.agent.backend,
            model: s.agent.model,
            effort: s.agent.effort,
            source: 'session' as const,
          }
        : execution
          ? { backend: execution.backend, source: 'session' as const }
          : s.platform === 'web' && s.messageCount === 0 && lifecycle === 'open'
            ? resolveWebSessionBackend(s.id)
            : undefined;
      const schedulerElapsedMs = Date.parse(s.updatedAt) - Date.parse(s.createdAt);
      const processingTime =
        s.processingTime ??
        (s.scope === 'scheduler' && Number.isFinite(schedulerElapsedMs)
          ? {
              durationMs: Math.max(0, schedulerElapsedMs),
              updatedAt: s.updatedAt,
              source: 'session-elapsed' as const,
            }
          : undefined);
      return {
        id: s.id,
        title: storedTitle && !hasInternalPromptMetadata(storedTitle) ? storedTitle : '',
        platform: s.platform,
        scope: s.scope,
        canReopen: s.scope !== 'scheduler' && !isSecretSession(s.id),
        executionOrigin: sessionExecutionOrigin(s),
        parentAppSessionId: s.parentAppSessionId || runBySession.get(s.id)?.parentAppSessionId,
        contextKey: s.contextKey,
        createdAt: s.createdAt,
        updatedAt: activity?.updatedAt
          ? new Date(activity.updatedAt).toISOString()
          : transcriptUpdatedAt || s.updatedAt,
        messageCount: s.messageCount,
        transcriptRevision: transcriptStat
          ? `${transcriptStat.mtimeMs}:${transcriptStat.ctimeMs}:${transcriptStat.size}:${transcriptStat.ino}`
          : undefined,
        isActive,
        isCurrent: isCurrentSession,
        lifecycle,
        agentRunStatus: runBySession.get(s.id)?.status,
        agentWork: (() => {
          const run = runBySession.get(s.id);
          if (!run) return undefined;
          const parent = run.parentAppSessionId
            ? getSessionEntry(run.parentAppSessionId)
            : undefined;
          const team = parent?.selectedAgentConfig?.team || parent?.selectedAgentConfig;
          return {
            runId: run.id,
            teamId: run.teamId || run.delegationTeam?.id,
            teamName:
              run.workPresentation?.teamName ||
              run.delegationTeam?.name ||
              (run.teamId ? team?.name : undefined),
            memberId: run.teamMemberId,
            assignment: (run.workPresentation?.assignment || run.task).slice(0, 240),
            delivery:
              run.delegationRootId || run.teamTurnId
                ? 'team'
                : run.parentDeliveryError
                  ? 'failed'
                  : run.parentNotifiedAt
                    ? 'delivered'
                    : 'pending',
          };
        })(),
        closedAt: s.closedAt,
        closeReason: s.closeReason,
        sessionMode:
          s.agent?.sessionMode ??
          (s.agent?.backend && resolveExtensionAgentBackend(s.agent.backend)
            ? 'stateless'
            : 'stateful'),
        timeoutAt: timeoutState?.active ? timeoutState.timeoutAt : undefined,
        maxTimeoutAt: timeoutState?.active ? timeoutState.maxTimeoutAt : undefined,
        timeoutMs: timeoutState?.active ? timeoutState.timeoutMs : undefined,
        activity,
        projectId: s.projectId,
        selectedAgentId: s.selectedAgentId,
        cwd: s.workspacePath ?? workdir,
        backend,
        modelExecution: execution,
        modelHistory: s.modelHistory,
        nextBackend:
          s.platform === 'web' && lifecycle === 'open' ? resolveWebSessionBackend(s.id) : undefined,
        contextUsage: s.contextUsage,
        tokenUsage: s.tokenUsage,
        processingTime,
        estimatedCost: s.estimatedCost,
        providerTitle: s.providerTitle,
        providerModel:
          s.agent?.backend === 'antigravity' &&
          !execution?.effectiveModel &&
          !execution?.observedModels?.length
            ? s.providerModel
            : undefined,
        progressCard: s.progressCard,
      };
    });

    const sessionsDir = join(workdir, 'logs', 'sessions');
    const unmanagedCandidates: Array<{
      id: string;
      createdAt: string;
      updatedAt: string;
      transcriptRevision: string;
    }> = [];
    if (existsSync(sessionsDir)) {
      for (const file of readdirSync(sessionsDir)) {
        if (!file.endsWith('.jsonl')) continue;
        const id = file.replace('.jsonl', '');
        if (managedIds.has(id) || isSchedulerRunId(id)) continue;
        const stat = statSync(join(sessionsDir, file));
        unmanagedCandidates.push({
          id,
          createdAt: stat.birthtime.toISOString(),
          updatedAt: stat.mtime.toISOString(),
          transcriptRevision: `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.ino}`,
        });
      }
    }

    const unmanaged = unmanagedCandidates.flatMap((candidate) => {
      const title = metadataValue(candidate.id, candidate.transcriptRevision, 'title', () =>
        deriveTitleFromFirstMessage(workdir, candidate.id)
      );
      if (!title) return [];
      return [
        {
          ...candidate,
          title,
          platform: 'discord',
          contextKey: '',
          messageCount: 0,
          isActive: false,
          isCurrent: false,
          lifecycle: 'closed' as const,
          sessionMode: 'stateful' as const,
          timeoutAt: undefined,
          maxTimeoutAt: undefined,
          timeoutMs: undefined,
          activity: undefined,
          projectId: undefined,
          selectedAgentId: undefined,
        },
      ];
    });

    // Child snapshots use the same display fields, but isolated IDs/context keys.
    // They never enter the parent's session store or credential/routing state.
    const connectionRows = agentConnectionMonitor.sessions() as unknown as Array<
      (typeof managed)[number] & { origin?: ReturnType<typeof deriveSessionOrigin> }
    >;
    const connectionsById = new Map(connectionRows.map((row) => [row.id, row]));
    const candidates = [...managed, ...connectionRows, ...unmanaged].sort(
      (a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id)
    );
    return { candidates, connectionsById, managedIds };
  };

  const buildSessionsResponse = (
    query: {
      limit?: number;
      offset?: number;
      cursor?: string;
      q?: string;
      projectId?: string;
      agentId?: string;
      lifecycle?: 'open' | 'closed';
      updatedSince?: string;
      all?: boolean;
      monitorSince?: string;
      includeConnections?: boolean;
    } = {}
  ) => {
    const limit = Math.min(
      SESSION_LIST_MAX_LIMIT,
      Math.max(1, Math.floor(query.limit ?? SESSION_LIST_LIMIT))
    );
    const offset = Math.max(0, Math.floor(query.offset ?? 0));
    const normalizedQuery = (query.q || '').trim().toLowerCase();

    const { candidates, connectionsById, managedIds } = sessionIndex.get(collectSessionCandidates);
    const titleCache = new Map<string, string>();
    const resolveTitle = (candidate: (typeof candidates)[number]) => {
      const cached = titleCache.get(candidate.id);
      if (cached !== undefined) return cached;
      const title =
        candidate.title ||
        metadataValue(candidate.id, candidate.transcriptRevision, 'title', () =>
          deriveTitleFromFirstMessage(workdir, candidate.id)
        ) ||
        candidate.contextKey ||
        candidate.id;
      titleCache.set(candidate.id, title);
      return title;
    };

    const updatedSince = query.updatedSince ? Date.parse(query.updatedSince) : NaN;
    const matching = candidates.filter((candidate) => {
      if (query.includeConnections === false && connectionsById.has(candidate.id)) return false;
      if (query.lifecycle && candidate.lifecycle !== query.lifecycle) return false;
      if (
        query.monitorSince &&
        candidate.lifecycle === 'closed' &&
        candidate.updatedAt < query.monitorSince
      )
        return false;
      if (Number.isFinite(updatedSince)) {
        const updatedAt = Date.parse(candidate.updatedAt);
        if (!Number.isFinite(updatedAt) || updatedAt < updatedSince) return false;
      }
      if (query.agentId && candidate.selectedAgentId !== query.agentId) return false;
      if (query.projectId === '__none__' && candidate.projectId) return false;
      if (
        query.projectId &&
        query.projectId !== '__none__' &&
        candidate.projectId !== query.projectId
      ) {
        return false;
      }
      if (!normalizedQuery) return true;
      return [resolveTitle(candidate), candidate.id, candidate.platform, candidate.contextKey].some(
        (value) => value.toLowerCase().includes(normalizedQuery)
      );
    });
    const cursorSeparator = query.cursor?.indexOf('\t') ?? -1;
    const cursorUpdatedAt =
      cursorSeparator >= 0 ? query.cursor?.slice(0, cursorSeparator) : undefined;
    const cursorId = cursorSeparator >= 0 ? query.cursor?.slice(cursorSeparator + 1) : undefined;
    const cursorFiltered =
      cursorUpdatedAt && cursorId
        ? matching.filter(
            (candidate) =>
              candidate.updatedAt < cursorUpdatedAt ||
              (candidate.updatedAt === cursorUpdatedAt && candidate.id < cursorId)
          )
        : matching;
    const total = matching.length;
    const pageStart = query.cursor ? 0 : offset;
    const pageCandidates = cursorFiltered.slice(
      pageStart,
      query.all ? undefined : pageStart + limit
    );
    const sessions = pageCandidates.map((candidate) => ({
      ...candidate,
      title: resolveTitle(candidate),
      // Origins are display-only: avoid opening every transcript before pagination.
      origin:
        connectionsById.get(candidate.id)?.origin ??
        (managedIds.has(candidate.id) &&
        (candidate.platform === 'discord' || candidate.platform === 'slack')
          ? query.all
            ? metadataValue(candidate.id, candidate.transcriptRevision, 'origin', () =>
                deriveSessionOrigin(workdir, candidate.id)
              )
            : deriveSessionOrigin(workdir, candidate.id)
          : undefined),
    }));
    const nextOffset = offset + sessions.length;
    const hasMore = !query.all && pageStart + sessions.length < cursorFiltered.length;
    const lastSession = sessions.at(-1);

    return {
      sessions,
      meta: {
        limit,
        offset,
        q: query.q || '',
        total,
        hasMore,
        nextOffset: hasMore ? nextOffset : null,
        nextCursor: hasMore && lastSession ? `${lastSession.updatedAt}\t${lastSession.id}` : null,
        processCwd: process.cwd(),
        workdir,
        pid: process.pid,
        pmId: process.env.pm_id,
      },
    };
  };

  const sessionSnapshotListeners = new Set<() => void>();
  const stopWebStreams = new Map<string, () => void>();
  // Keep the cancellation token alive through workspace/backend preparation and reopen.
  const legacyChatTurns = new Map<string, AbortController>();
  let sessionSnapshotRefresh: NodeJS.Immediate | undefined;
  type SessionSnapshot = {
    response: ReturnType<typeof buildSessionsResponse>;
    json?: string;
    rows?: Map<string, string>;
  };
  let sessionSnapshotPayloads: Map<string, SessionSnapshot> | undefined;
  const invalidateSessionSnapshots = () => {
    sessionIndex.invalidate();
    if (sessionSnapshotListeners.size === 0 || sessionSnapshotRefresh) return;
    // Token usage, title and progress may change together. Publish their latest state once,
    // outside the mutation path, and reuse identical filtered payloads for this flush only.
    sessionSnapshotRefresh = setImmediate(() => {
      sessionSnapshotRefresh = undefined;
      sessionSnapshotPayloads = new Map();
      try {
        for (const listener of sessionSnapshotListeners) {
          try {
            listener();
          } catch {
            // A disconnected SSE client must not fail other subscribers.
          }
        }
      } finally {
        sessionSnapshotPayloads = undefined;
      }
    });
  };
  const unsubscribeSessionChanges = subscribeSessionChanges(invalidateSessionSnapshots);
  const unsubscribeReservations = subscribeConversationReservations(invalidateSessionSnapshots);
  const unsubscribeConnectionMonitor = agentConnectionMonitor.subscribe(invalidateSessionSnapshots);

  const conversationService = uiEnabled
    ? new ConversationService({
        directory: join(dataDir, 'conversation-turns'),
        busy: (input) =>
          busySessions.has(input.appSessionId) ||
          Boolean(options.platformTurnBusy?.(input.contextKey)) ||
          Object.values(options.completionBridgeRefs ?? {}).some((ref) =>
            ref.current?.isBusy(input.contextKey)
          ),
        changed: invalidateSessionSnapshots,
        execute: async (turn, cancelled) => {
          const initialEntry = getSessionEntry(turn.appSessionId);
          const nativePlatform = initialEntry?.platform;
          const nativeBridge =
            nativePlatform === 'line' || nativePlatform === 'telegram'
              ? options.completionBridgeRefs?.[nativePlatform]?.current
              : undefined;
          if ((nativePlatform === 'line' || nativePlatform === 'telegram') && !nativeBridge)
            throw new DeliveryUnavailable('元のチャットに接続できません');
          const execute = async () => {
            const entry = getSessionEntry(turn.appSessionId);
            const completion = turn.source === 'agent-completion';
            if (completion && !parentSessionAvailable(turn.appSessionId, turn.contextKey))
              throw new Error('The requesting parent session is no longer active');
            if (!entry || (entry.platform === 'web' && getSessionLifecycle(entry.id) === 'closed'))
              throw new Error('Session is closed or missing');
            if (isSecretSession(entry.id))
              throw new Error('Secret sessions use the private execution path');
            const platform = entry.platform as 'web' | 'discord' | 'slack' | 'line' | 'telegram';
            const workspace = await resolveSessionWorkspace(entry.id);
            const project = webProjects.execution(
              entry.projectId,
              entry.selectedAgentId,
              entry.selectedAgentConfig
            );
            const assistantName =
              platform === 'discord'
                ? webProjects.execution(undefined, entry.selectedAgentId, entry.selectedAgentConfig)
                    ?.name || basename(workspace.path)
                : undefined;
            const defaults = platform === 'web' ? projectBackendDefault(project) : undefined;
            const settingsKey =
              entry.agentBindingKey ||
              (platform === 'slack' ? entry.contextKey.split(':')[0] : entry.contextKey);
            const backend = options.resolver?.resolve(settingsKey, defaults);
            const previousSession = entry.agent?.providerSessionId;
            const backendChanged =
              platform === 'web' &&
              Boolean(previousSession && backend && entry.agent?.backend !== backend.backend);
            let message = buildPromptWithAttachments(
              turn.skillPrompt ?? turn.message,
              turn.attachments
            );
            let history = '';
            if (
              entry.resumedFromSessionId ||
              backendChanged ||
              (!previousSession && historyPrefetch.enabled)
            ) {
              const past = readSessionMessagesTail(
                workspace.path,
                entry.resumedFromSessionId || entry.id,
                historyPrefetch.count
              );
              history =
                buildPrefetchedHistoryBlock(
                  (
                    {
                      web: 'Web',
                      discord: 'Discord',
                      slack: 'Slack',
                      line: 'LINE',
                      telegram: 'Telegram',
                    } as const
                  )[platform],
                  past.map((m) => ({
                    timestamp: new Date(m.createdAt),
                    id: m.id,
                    author: m.role === 'user' ? 'ユーザー' : 'AI',
                    content: stripPromptMetadata(
                      typeof m.content === 'string' ? m.content : JSON.stringify(m.content)
                    ),
                  }))
                ) + '\n\n';
            }
            message = `[プラットフォーム: ${platform === 'web' ? 'Web' : platform}]\n[発言者: ${completion ? '子エージェント完了通知' : 'Web'}]\n${prependWebProjectPrompt(project, history + message)}`;
            const suggestions = loadReplySuggestionsEnabled(replySuggestions.replySuggestions);
            if (suggestions)
              message = appendReplySuggestionInstruction(
                message,
                replySuggestions.replySuggestionCount
              );
            if (!completion) activateSession(entry.contextKey, entry.id);
            const prefixTitle = truncateSessionTitle(
              turn.message || basename(turn.attachments[0] || '添付')
            );
            let titleTarget: { onTitle: (title: string) => void | Promise<void> } | undefined;
            if (completion) {
              titleTarget = undefined;
            } else if (platform === 'discord') {
              try {
                if (options.config?.sessionTitle?.mode === 'ai') {
                  titleTarget = await options.discordRemoteInputRef?.current?.prepareSessionTitle?.(
                    {
                      appSessionId: entry.id,
                      prefixTitle,
                    }
                  );
                }
              } catch (error) {
                console.warn('[session-title] Failed to prepare Discord title:', error);
              }
            } else if (platform === 'web' || platform === 'slack') {
              titleTarget = {
                onTitle: (title) => {
                  const current = getSessionEntry(entry.id);
                  if (!current || (current.title && current.title !== prefixTitle)) return;
                  if (getActiveSessionId(entry.contextKey) !== entry.id) return;
                  updateSessionTitle(entry.id, title);
                },
              };
            }
            let aiTitleStarted = false;
            const startTitleIfNeeded = () => {
              if (
                aiTitleStarted ||
                !titleTarget ||
                cancelled() ||
                options.config?.sessionTitle?.mode !== 'ai'
              )
                return;
              const current = getSessionEntry(entry.id);
              if (!current || current.title) return;
              aiTitleStarted = startAiSessionTitle({
                runner: agentRunner,
                appSessionId: entry.id,
                userText: turn.message || prefixTitle,
                runOptions: {
                  settingsChannelId: settingsKey,
                  platform,
                  workdir: workspace.path,
                  defaultBackend: defaults?.backend,
                  defaultModel: defaults?.model,
                  defaultEffort: defaults?.effort,
                  defaultLocalLlmMode: defaults?.localLlmMode,
                  defaultLocalLlmReasoningEffort: defaults?.localLlmReasoningEffort,
                },
                onTitle: titleTarget.onTitle,
              });
            };
            let partial = '';
            const retainPartial = () => {
              if (partial)
                ensureVisibleAssistantResponse(
                  workspace.path,
                  entry.id,
                  '',
                  stripReplySuggestionMarkup(partial)
                );
            };
            const unregister = registerStreamFinalizer(async () => retainPartial());
            let finishReview: ((completed: boolean) => void) | undefined;
            let reviewed = false;
            try {
              if (cancelled()) throw new Error('Request cancelled by user');
              if (completion && !parentSessionAvailable(entry.id, turn.contextKey))
                throw new Error('The requesting parent session is no longer active');
              if (completion && platform === 'discord')
                finishReview = options.discordRemoteInputRef?.current?.showAgentReview?.(
                  turn.contextKey
                );
              const result = await runWithBubbleEvents(
                agentRunner,
                message,
                {
                  threadId: sessionThreadId(entry)!,
                  turnId: turn.id,
                  platform,
                  threadLabel: entry.title,
                  userText: buildPromptWithAttachments(turn.message, turn.attachments),
                  eventTextSanitizer: stripReplySuggestionMarkup,
                  isShutdownInterrupted: () => unregister.isFinalized(),
                },
                {
                  onBackendReady: startTitleIfNeeded,
                  onText: (_chunk, fullText) => {
                    startTitleIfNeeded();
                    partial = fullText;
                  },
                  onUserInput: (request, signal) =>
                    requestUserInput(
                      `web:${entry.id}`,
                      'web',
                      request,
                      signal,
                      async () => undefined
                    ),
                },
                {
                  channelId: entry.contextKey,
                  ...(completion && entry.scope === 'scheduler'
                    ? { runnerKey: `scheduled-parent:${entry.id}` }
                    : {}),
                  settingsChannelId: settingsKey,
                  appSessionId: entry.id,
                  sessionId: backendChanged ? undefined : previousSession,
                  workdir: workspace.path,
                  platform,
                  promptSource: platform === 'web' && !completion ? 'web-user' : undefined,
                  defaultBackend: defaults?.backend,
                  defaultModel: defaults?.model,
                  defaultEffort: defaults?.effort,
                  defaultLocalLlmMode: defaults?.localLlmMode,
                  defaultLocalLlmReasoningEffort: defaults?.localLlmReasoningEffort,
                }
              );
              if (unregister.isFinalized()) throw new Error('Request cancelled by user');
              if (result.failed) throw new Error('AI処理が完了しませんでした');
              setProviderSessionId(entry.id, result.sessionId);
              clearResumedFromSessionId(entry.id);
              incrementMessageCount(entry.id);
              if (!completion && !getSessionEntry(entry.id)?.title)
                updateSessionTitle(entry.id, prefixTitle);
              if (result.attachments?.length)
                attachLatestAssistantAttachments(workspace.path, entry.id, result.attachments);
              const extracted = sanitizeReplySuggestionOutput(
                result.result,
                suggestions,
                replySuggestions.replySuggestionCount
              );
              const attachments = buildAttachmentResult(
                extracted.text,
                result.attachments,
                workspace.path
              );
              const assistantMessageId = [...readSessionMessages(workspace.path, entry.id)]
                .reverse()
                .find((m) => m.role === 'assistant')?.id;
              reviewed = !cancelled();
              return {
                text: attachments.displayText,
                attachments: attachments.filePaths,
                assistantMessageId,
                assistantName,
              };
            } catch (error) {
              if (
                cancelled() ||
                (error instanceof Error && error.message === 'Request cancelled by user')
              )
                retainPartial();
              throw error;
            } finally {
              unregister();
              finishReview?.(reviewed);
            }
          };
          return nativeBridge ? nativeBridge.enqueue(turn.contextKey, execute) : execute();
        },
        deliver: async (turn) => {
          const entry = getSessionEntry(turn.appSessionId);
          if (!entry) throw new DeliveryUnavailable('会話の投稿先が見つかりません');
          if (entry.platform === 'web') return undefined;
          const bridge =
            entry.platform === 'line' || entry.platform === 'telegram'
              ? options.completionBridgeRefs?.[entry.platform]?.current
              : entry.platform === 'discord'
                ? options.discordRemoteInputRef?.current
                : options.slackRemoteInputRef?.current;
          if (!bridge?.deliverResult)
            throw new DeliveryUnavailable('元のチャットに接続できません。Webの結果は保存済みです');
          const ids = await bridge.deliverResult({
            appSessionId: turn.appSessionId,
            text:
              entry.platform === 'discord' &&
              turn.source === 'agent-completion' &&
              turn.discordChildSummary
                ? [turn.result, turn.discordChildSummary].filter(Boolean).join('\n\n')
                : turn.result || '',
            attachments: turn.resultAttachments || [],
            ...((entry.platform === 'discord' || (entry.platform === 'slack' && entry.webLinked)) &&
            turn.source !== 'agent-completion'
              ? {
                  webInput: { message: turn.message, attachments: turn.attachments },
                  assistantName: turn.assistantName,
                }
              : {}),
          });
          if (ids[0] && turn.assistantMessageId) {
            const workspace = await resolveSessionWorkspace(entry.id);
            attachPlatformMessageId(workspace.path, entry.id, turn.assistantMessageId, ids[0]);
          }
          return ids;
        },
      })
    : undefined;
  conversationService?.resume();
  const petCreations = new Map<string, { sessionId: string; requestId: string; message: string }>();

  const readCommunityCatalog = createCommunityCatalogReader();
  let catalogPending: ReturnType<typeof listDevelopmentExtensionCatalog> | undefined;
  let catalogExpires = 0;
  const readExtensionCatalog = () => {
    if (!catalogPending || Date.now() >= catalogExpires) {
      catalogExpires = Date.now() + 1000;
      catalogPending = listDevelopmentExtensionCatalog();
      const current = catalogPending;
      void current.catch(() => {
        if (catalogPending === current) catalogPending = undefined;
      });
    }
    return catalogPending;
  };
  const handleExtensionMutation = async (
    req: IncomingMessage,
    res: ServerResponse,
    operation: () => Promise<void>
  ): Promise<void> => {
    if (!acceptsSameHostMutation(req)) {
      sendJson(res, 403, { error: 'cross-origin extension changes are not allowed' });
      return;
    }
    try {
      await operation();
      catalogPending = undefined;
    } catch (error) {
      sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
    }
  };

  const sendExtensionConversation = (
    res: ServerResponse,
    action: string,
    request: { displayName: string; prompt: string; displayMessage: string },
    extra: Record<string, unknown> = {}
  ): void => {
    const sessionId = createWebSession({ title: `${action}: ${request.displayName}` });
    invalidateSessionSnapshots();
    sendJson(res, 200, {
      sessionId,
      prompt: request.prompt,
      displayMessage: request.displayMessage,
      ...extra,
    });
  };

  const handleWorkspaceOperation = async (
    res: ServerResponse,
    operation: () => Promise<unknown>
  ): Promise<void> => {
    if (options.config?.features?.workspaceSwitching === false) {
      sendJson(res, 403, { error: 'workspace access is disabled' });
      return;
    }
    try {
      sendJson(res, 200, await operation(), { 'Cache-Control': 'no-store' });
    } catch (error) {
      const status = error instanceof WorkspaceBrowserError ? error.status : 500;
      sendJson(res, status, { error: error instanceof Error ? error.message : String(error) });
    }
  };

  const handleProjectMutation = async (
    res: ServerResponse,
    operation: () => Promise<{ status?: number; body: Record<string, unknown> } | void>
  ): Promise<void> => {
    try {
      const result = await operation();
      if (result) sendJson(res, result.status ?? 200, result.body);
    } catch (error) {
      const status = error instanceof WebProjectError ? error.status : 400;
      sendJson(res, status, { error: error instanceof Error ? error.message : String(error) });
    }
  };

  const assertProjectSettingsEnabled = (
    body: Record<string, unknown>
  ): { workspace: boolean; backend: boolean } => {
    const workspace = body.workspaceId !== undefined;
    const backend = [
      'backend',
      'account',
      'model',
      'effort',
      'localLlmMode',
      'localLlmReasoningEffort',
    ].some((key) => body[key] !== undefined);
    if (workspace && options.config?.features?.workspaceSwitching === false) {
      throw new WebProjectError('workspace switching is disabled', 403);
    }
    if (backend && options.config?.features?.backendSwitching === false) {
      throw new WebProjectError('backend switching is disabled', 403);
    }
    return { workspace, backend };
  };

  const sendSessionHistory = (
    res: ServerResponse,
    rawUrl: string,
    encodedSessionId: string,
    key: 'history' | 'tools'
  ): void => {
    const appSessionId = decodeURIComponent(encodedSessionId);
    const entry = getSessionEntry(appSessionId);
    const transcriptPath = join(workdir, 'logs', 'sessions', `${appSessionId}.jsonl`);
    if (!entry && !existsSync(transcriptPath)) {
      sendJson(res, 404, { error: 'session not found' });
      return;
    }
    const threadId =
      (entry ? sessionThreadId(entry) : null) ||
      deriveActivityThreadIdFromFirstMessage(workdir, appSessionId);
    const requestedLimit = Number(new URL(rawUrl, 'http://localhost').searchParams.get('limit'));
    const limit = Number.isFinite(requestedLimit) && requestedLimit > 0 ? requestedLimit : 100;
    const entries = threadId
      ? key === 'history'
        ? readTurnHistory(threadId, limit)
        : readToolHistory(threadId, limit)
      : [];
    sendJson(res, 200, { [key]: entries }, { 'Cache-Control': 'no-store' });
  };

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const rawUrl = req.url || '/';
    const url = rawUrl.split('?')[0];
    try {
      decodeURIComponent(url);
    } catch {
      sendJson(res, 400, { error: 'Invalid URL encoding' });
      return;
    }

    // Device ingress has its own extension/device Bearer contract and never forwards cookies.
    if (/^\/api\/devices\/[a-zA-Z0-9._-]+\//.test(url)) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      if (req.method === 'OPTIONS') {
        res.writeHead(200);
        res.end();
        return;
      }
      if (await proxyExtensionRequest(req, res, resolveExtensionDeviceService, true)) return;
    }

    if (!acceptsSameHostMutation(req)) {
      sendJson(res, 403, { error: 'Cross-origin requests are not allowed' });
      return;
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(200);
      res.end();
      return;
    }

    if (url === '/api/remote-platform/turn') {
      try {
        const handled = await handleRemotePlatformRequest(req, res, {
          agentRunner,
          config: options.config,
          resolver: options.resolver,
          workspaceRegistry,
        });
        if (handled) return;
      } catch (err) {
        if (!res.headersSent) {
          sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
        } else {
          res.end();
        }
        return;
      }
    }

    // inter-instance-chat のHTTP APIは専用ハンドラに委譲
    if (url.startsWith('/api/inter-chat')) {
      try {
        const handled = await handleInterChatRequest(req, res, agentRunner, workdir);
        if (handled) return;
      } catch (err) {
        if (!res.headersSent) {
          sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
        }
        return;
      }
    }

    // events SSE pull (consumer がここに繋ぎに来る)
    if (url === '/api/events/stream') {
      try {
        const handled = handleEventsStreamRequest(req, res);
        if (handled) return;
      } catch (err) {
        if (!res.headersSent) {
          sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
        }
        return;
      }
    }

    // Headless companion mode intentionally exposes only the small surface
    // required by xangi-pets. Keep this gate before the broader Web/Even API
    // dispatch so enabling an event endpoint does not also enable Web UI,
    // Workspace editing, schedules, or session mutation APIs.
    if (!uiEnabled && !isHeadlessCompanionRequest(req.method, url)) {
      sendJson(res, 404, { error: 'Web UI is disabled' });
      return;
    }

    if (!connectionApi && (await proxyConnectionSession(req, res))) return;

    const sessionEvents = url.match(/^\/api\/sessions\/([^/]+)\/events$/);
    if (sessionEvents && req.method === 'GET') {
      const entry = getSessionEntry(decodeURIComponent(sessionEvents[1]));
      if (!entry) {
        sendJson(res, 404, { error: '会話が見つかりません' });
        return;
      }
      const threadId =
        entry.platform === 'web' ? `web:${entry.id}` : `${entry.platform}:${entry.contextKey}`;
      req.url = `/api/events/stream?thread_id=${encodeURIComponent(threadId)}`;
      try {
        handleEventsStreamRequest(req, res);
      } finally {
        req.url = rawUrl;
      }
      return;
    }

    // Even Terminal compatibility API (`@evenrealities/even-terminal`)
    if (url.startsWith('/api/')) {
      try {
        const handled = await handleEvenTerminalRequest(req, res, agentRunner);
        if (handled) return;
      } catch (err) {
        if (!res.headersSent) {
          sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
        }
        return;
      }
    }

    // 外部 device からのテキスト送信 (xangi-pet / Even G2 等の consumer 側 UI から POST される)
    if (isInboxPath(url)) {
      try {
        const handled = await handlePetInboxRequest(
          req,
          res,
          agentRunner,
          replySuggestions,
          async (appSessionId, text) => {
            const entry = getSessionEntry(appSessionId)!;
            const project = webProjects.execution(
              entry.projectId,
              entry.selectedAgentId,
              entry.selectedAgentConfig
            );
            const workspace = await resolveSessionWorkspace(appSessionId);
            const defaults = projectBackendDefault(project);
            return {
              prompt: prependWebProjectPrompt(project, text),
              options: {
                defaultBackend: defaults?.backend,
                defaultModel: defaults?.model,
                defaultEffort: defaults?.effort,
                defaultLocalLlmMode: defaults?.localLlmMode,
                defaultLocalLlmReasoningEffort: defaults?.localLlmReasoningEffort,
                workdir: workspace.path,
              },
            };
          }
        );
        if (handled) return;
      } catch (err) {
        if (!res.headersSent) {
          sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
        }
        return;
      }
    }

    if (
      url === '/' ||
      url === '/index.html' ||
      url === '/monitor' ||
      url === '/monitor.html' ||
      url === '/schedules' ||
      url === '/schedules/' ||
      url === '/workspace' ||
      url === '/workspace/' ||
      url === '/extensions' ||
      url === '/extensions/' ||
      /^\/extensions\/[^/]+\/?$/.test(url) ||
      url === '/settings' ||
      url === '/settings/' ||
      /^\/chat\/[^/]+\/?$/.test(url)
    ) {
      try {
        const htmlPath = join(__dirname, '..', 'web', 'app', 'index.html');
        const html = readFileSync(htmlPath, 'utf-8');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache, no-store, must-revalidate',
          Pragma: 'no-cache',
          Expires: '0',
        });
        res.end(html);
      } catch {
        res.writeHead(500);
        res.end('web/app/index.html not found');
      }
      return;
    }

    if (url.startsWith('/app/')) {
      try {
        const relativePath = decodeURIComponent(url.slice('/app/'.length));
        if (!relativePath || relativePath.includes('..') || relativePath.includes('\\')) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        const assetPath = join(__dirname, '..', 'web', 'app', relativePath);
        const contentType =
          extname(assetPath) === '.js'
            ? 'text/javascript; charset=utf-8'
            : extname(assetPath) === '.css'
              ? 'text/css; charset=utf-8'
              : extname(assetPath) === '.svg'
                ? 'image/svg+xml'
                : 'application/octet-stream';
        await serveWebAsset(req, res, assetPath, contentType);
      } catch {
        res.writeHead(404);
        res.end('Not found');
      }
      return;
    }

    if (url === '/health') {
      sendJson(res, 200, { status: 'ok', port });
      return;
    }

    if (url === '/api/runtime-settings' && req.method === 'GET') {
      if (!options.config || !options.resolver) {
        sendJson(res, 503, { error: 'runtime settings are not available' });
        return;
      }
      sendJson(res, 200, webRuntimeSettingsSnapshot(options.config, options.resolver), {
        'Cache-Control': 'no-store',
      });
      return;
    }

    if (url === '/api/runtime-settings/configured-channels' && req.method === 'GET') {
      const platform = new URL(rawUrl, 'http://localhost').searchParams.get('platform');
      if (platform !== 'discord' && platform !== 'slack') {
        sendJson(res, 400, { error: 'platform must be discord or slack' });
        return;
      }
      if (!options.resolver) {
        sendJson(res, 503, { error: 'runtime settings are not available' });
        return;
      }
      sendJson(
        res,
        200,
        await configuredChannelsSnapshot(
          platform,
          options.resolver,
          options.settingsChannelListers?.[platform]
        ),
        { 'Cache-Control': 'no-store' }
      );
      return;
    }

    if (url === '/api/runtime-settings/channels' && req.method === 'GET') {
      const params = new URL(rawUrl, 'http://localhost').searchParams;
      const platform = params.get('platform');
      if (platform !== 'discord' && platform !== 'slack') {
        sendJson(res, 400, { error: 'platform must be discord or slack' });
        return;
      }
      const agentId = params.get('agentId');
      if (agentId) {
        try {
          const connection = await dedicatedForAgent(platform, agentId);
          if (connection) {
            const { channels } = await dedicatedChannels(connection.id, platform);
            sendJson(res, 200, { platform, status: 'available', channels });
            return;
          }
        } catch (error) {
          sendJson(res, 200, {
            platform,
            status: 'unavailable',
            channels: [],
            message:
              error instanceof WebProjectError ? error.message : '専用Botの設定を確認できません',
          });
          return;
        }
      }
      const enabled = options.config?.[platform]?.enabled;
      const lister = options.settingsChannelListers?.[platform as SettingsPlatform];
      if (enabled === false) {
        sendJson(res, 200, {
          platform,
          status: 'disabled',
          channels: [],
          message: `${platform === 'discord' ? 'Discord' : 'Slack'}接続が無効です`,
        });
        return;
      }
      if (!lister) {
        sendJson(res, 200, {
          platform,
          status: enabled ? 'starting' : 'disabled',
          channels: [],
          message: enabled
            ? '接続準備中です。少し待って再読み込みしてください'
            : `${platform === 'discord' ? 'Discord' : 'Slack'}接続が無効です`,
        });
        return;
      }
      try {
        sendJson(res, 200, {
          platform,
          status: 'available',
          channels: await listSettingsChannelsWithTimeout(lister),
        });
      } catch (error) {
        sendJson(res, 200, {
          platform,
          status: 'unavailable',
          channels: [],
          message: settingsChannelListErrorMessage(platform, error),
        });
      }
      return;
    }

    if (url === '/api/runtime-settings/channel' && req.method === 'GET') {
      if (!options.config || !options.resolver) {
        sendJson(res, 503, { error: 'runtime settings are not available' });
        return;
      }
      const requestUrl = new URL(rawUrl, 'http://localhost');
      const platform = requestUrl.searchParams.get('platform');
      const channelId = requestUrl.searchParams.get('channelId')?.trim();
      if (platform !== 'discord' && platform !== 'slack') {
        sendJson(res, 400, { error: 'platform must be discord or slack' });
        return;
      }
      if (!channelId || !/^[A-Za-z0-9_-]{1,128}$/.test(channelId)) {
        sendJson(res, 400, { error: 'channelId is invalid' });
        return;
      }
      sendJson(
        res,
        200,
        webChannelRuntimeSettingsSnapshot(
          platform,
          channelId,
          options.config,
          options.resolver,
          workspaceRegistry
        ),
        { 'Cache-Control': 'no-store' }
      );
      return;
    }

    if (url === '/api/runtime-settings' && req.method === 'POST') {
      if (!acceptsSameHostMutation(req)) {
        sendJson(res, 403, { error: 'cross-origin settings changes are not allowed' });
        return;
      }
      if (!options.config || !options.resolver) {
        sendJson(res, 503, { error: 'runtime settings are not available' });
        return;
      }
      try {
        const body = await readBody(req);
        const message = await updateWebRuntimeSetting(body, {
          config: options.config,
          resolver: options.resolver,
          agentRunner,
          modelDiscovery: options.discoverModels,
          workspaceRegistry,
        });
        sendJson(res, 200, {
          message,
          settings: webRuntimeSettingsSnapshot(options.config, options.resolver),
        });
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }

    if (url === '/api/startup-settings' && req.method === 'GET') {
      sendJson(res, 200, { groups: webStartupSettingsSnapshot() }, { 'Cache-Control': 'no-store' });
      return;
    }

    if (url === '/api/startup-settings' && req.method === 'POST') {
      if (!acceptsSameHostMutation(req)) {
        sendJson(res, 403, { error: 'cross-origin settings changes are not allowed' });
        return;
      }
      if (options.config?.features?.runtimeSettings === false) {
        sendJson(res, 403, { error: 'runtime settings are disabled' });
        return;
      }
      try {
        const message = updateWebStartupSetting(await readBody(req));
        sendJson(res, 200, { message, groups: webStartupSettingsSnapshot() });
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }

    if (url === '/api/account-settings' && (req.method === 'GET' || req.method === 'POST')) {
      if (
        req.method === 'POST' &&
        (!acceptsSameHostMutation(req) || options.config?.features?.runtimeSettings === false)
      ) {
        sendJson(res, 403, { error: 'アカウント設定の変更は許可されていません' });
        return;
      }
      try {
        const result =
          req.method === 'GET'
            ? { accounts: accountSettings() }
            : await changeAccountSettings(await readBody(req));
        sendJson(res, 200, result, { 'Cache-Control': 'no-store' });
      } catch (error) {
        sendJson(res, 400, {
          error:
            error instanceof AccountValidationError
              ? error.message
              : 'アカウント設定を処理できませんでした',
        });
      }
      return;
    }

    if (url === '/api/connection-settings' && req.method === 'GET') {
      sendJson(res, 200, await webConnectionSettingsSnapshot(), { 'Cache-Control': 'no-store' });
      return;
    }

    if (url === '/api/connection-settings' && req.method === 'POST') {
      if (!acceptsSameHostMutation(req)) {
        sendJson(res, 403, { error: 'cross-origin settings changes are not allowed' });
        return;
      }
      if (options.config?.features?.runtimeSettings === false) {
        sendJson(res, 403, { error: 'runtime settings are disabled' });
        return;
      }
      try {
        const message = await updateWebConnectionSetting(await readBody(req));
        sendJson(res, 200, { message, ...(await webConnectionSettingsSnapshot()) });
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }

    if (url === '/api/backend-tools/update' && req.method === 'POST') {
      if (!acceptsSameHostMutation(req)) {
        sendJson(res, 403, { error: 'cross-origin settings changes are not allowed' });
        return;
      }
      if (options.config?.features?.runtimeSettings === false) {
        sendJson(res, 403, { error: 'runtime settings are disabled' });
        return;
      }
      try {
        const body = await readBody(req);
        const result = await (options.updateBackend ?? updateBackendTool)(String(body.id ?? ''));
        sendJson(res, 200, { ...result, ...(await webConnectionSettingsSnapshot()) });
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }

    // GET /api/config — フロント向け実行時設定
    if (url === '/api/config' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          instanceCliCommand,
          uploadAccept: uploadAccept || null,
          uploadMaxBytes: uploadMaxBytes(),
          timeoutExtendEnabled: TIMEOUT_EXTEND_ENABLED,
          allowedBackends: options.resolver?.getSelectableBackends() ?? [],
          completionShowElapsed: options.config?.completion.showElapsed ?? true,
        })
      );
      return;
    }

    // Project設定フォーム向けの構造化モデル一覧。
    if (url === '/api/models' && req.method === 'GET') {
      if (options.config?.features?.backendSwitching === false) {
        sendJson(res, 403, { error: 'backend switching is disabled' });
        return;
      }
      if (!options.resolver) {
        sendJson(res, 503, { error: 'backend resolver is not available' });
        return;
      }
      const backend = new URL(rawUrl, 'http://localhost').searchParams.get(
        'backend'
      ) as AgentBackend | null;
      if (!backend || !options.resolver.isBackendSelectable(backend)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: `backend must be one of: ${options.resolver.getSelectableBackends().join(', ')}`,
          })
        );
        return;
      }
      const requested = new URL(rawUrl, 'http://localhost').searchParams.get('account');
      let discovery;
      try {
        discovery = await withAccount(backend, agentAccount(backend, requested), () =>
          (options.discoverModels ?? discoverBackendModels)(backend)
        );
      } catch (error) {
        if (!(error instanceof AccountValidationError)) throw error;
        sendJson(res, 400, { error: error.message });
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(
        JSON.stringify({
          ...discovery,
          models: webModelOptions(discovery),
          supportedEfforts: getSupportedEffortLevels(backend),
        })
      );
      return;
    }

    // Web automation: all supported platforms can be created and edited here. Web schedules
    // create a fresh conversation for every run, optionally inside a logical Project.
    if (
      options.scheduler?.executionOnly &&
      (url === '/api/schedules' || url.startsWith('/api/schedules/'))
    ) {
      sendJson(res, 403, { error: '予定は本体のWeb「予定」から管理してください' });
      return;
    }
    if (url === '/api/schedules/preview' && req.method === 'GET') {
      const fields = Object.fromEntries(new URL(rawUrl, 'http://localhost').searchParams);
      try {
        sendJson(res, 200, scheduleDestination(parseWebScheduleDestination(fields)), {
          'Cache-Control': 'no-store',
        });
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }

    if (url === '/api/schedules' && req.method === 'GET') {
      if (!options.scheduler) {
        sendJson(res, 503, { error: 'scheduler is not available' });
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      res.end(
        JSON.stringify({
          schedules: options.scheduler.list().map(scheduleForResponse),
          enabled: options.config?.scheduler.enabled ?? process.env.SCHEDULER_ENABLED !== 'false',
          startupEnabled:
            options.config?.scheduler.startupEnabled ?? process.env.STARTUP_ENABLED !== 'false',
        })
      );
      return;
    }

    if (url === '/api/agent-runs' && req.method === 'GET') {
      sendJson(res, 200, { runs: agentRuns.list() }, { 'Cache-Control': 'no-store' });
      return;
    }

    const agentRunMatch = url.match(/^\/api\/agent-runs\/([^/]+)$/);
    if (agentRunMatch && req.method === 'GET') {
      const run = agentRuns.get(decodeURIComponent(agentRunMatch[1]));
      if (!run) {
        sendJson(res, 404, { error: 'Agent Runが見つかりません' });
        return;
      }
      sendJson(res, 200, { run }, { 'Cache-Control': 'no-store' });
      return;
    }

    if (url === '/api/agent-runs' && req.method === 'POST') {
      try {
        if (!acceptsSameHostMutation(req)) {
          throw new AgentRunError('cross-origin Agent Run creation is not allowed', 403);
        }
        const body = await readBody(req);
        // Parent context remains internal; project membership is validated by startAgentRun.
        const {
          task,
          backend,
          model,
          effort,
          localLlmMode,
          localLlmReasoningEffort,
          workspaceId,
          title,
          skipPermissions,
          projectId,
          agentId,
        } = body;
        const run = await startAgentRun({
          task,
          backend,
          model,
          effort,
          localLlmMode,
          localLlmReasoningEffort,
          workspaceId,
          title,
          skipPermissions,
          projectId,
          agentId,
        });

        sendJson(res, 202, { run });
      } catch (error) {
        const status = error instanceof AgentRunError ? error.status : 400;
        sendJson(res, status, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }

    if (url === '/api/schedules' && req.method === 'POST') {
      if (options.config?.scheduler.enabled === false) {
        sendJson(res, 403, { error: 'scheduler is disabled' });
        return;
      }
      if (!options.scheduler) {
        sendJson(res, 503, { error: 'scheduler is not available' });
        return;
      }
      try {
        const body = await readBody(req);
        const schedule = options.scheduler.add(scheduleInputFromBody(body));
        sendJson(res, 201, { schedule: scheduleForResponse(schedule) });
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }

    const scheduleRunMatch = url.match(/^\/api\/schedules\/([^/]+)\/run$/);
    if (scheduleRunMatch && req.method === 'POST') {
      if (options.config?.scheduler.enabled === false) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'scheduler is disabled' }));
        return;
      }
      if (!options.scheduler) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'scheduler is not available' }));
        return;
      }
      const id = decodeURIComponent(scheduleRunMatch[1]);
      try {
        void options.scheduler.runNow(id).catch((error) => {
          console.error(`[web] Manual schedule run failed: ${id}`, error);
        });
        res.writeHead(202, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, scheduleId: id }));
      } catch (error) {
        const status = error instanceof ScheduleRunError ? error.status : 500;
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
      }
      return;
    }

    const scheduleMatch = url.match(/^\/api\/schedules\/([^/]+)$/);
    if (scheduleMatch && req.method === 'PATCH') {
      if (options.config?.scheduler.enabled === false) {
        sendJson(res, 403, { error: 'scheduler is disabled' });
        return;
      }
      if (!options.scheduler) {
        sendJson(res, 503, { error: 'scheduler is not available' });
        return;
      }
      const id = decodeURIComponent(scheduleMatch[1]);
      try {
        const body = await readBody(req);
        const current = options.scheduler.get(id);
        if (!current) {
          sendJson(res, 404, { error: 'スケジュールが見つかりません' });
          return;
        }
        const hasContentUpdate = [
          'type',
          'expression',
          'runAt',
          'message',
          'label',
          'platform',
          'channelId',
          'sessionId',
          'projectId',
        ].some((key) => body[key] !== undefined);
        let schedule = hasContentUpdate
          ? options.scheduler.update(
              id,
              scheduleInputFromBody({
                ...current,
                ...body,
                channelId: body.channelId ?? body.sessionId ?? current.channelId,
              })
            )
          : current;
        if (typeof body.enabled === 'boolean' && body.enabled !== schedule?.enabled) {
          schedule = options.scheduler.toggle(id);
        }
        sendJson(res, 200, { schedule: schedule ? scheduleForResponse(schedule) : schedule });
      } catch (error) {
        const status = error instanceof WebProjectError ? error.status : 400;
        sendJson(res, status, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }

    if (scheduleMatch && req.method === 'DELETE') {
      if (options.config?.scheduler.enabled === false) {
        sendJson(res, 403, { error: 'scheduler is disabled' });
        return;
      }
      if (!options.scheduler) {
        sendJson(res, 503, { error: 'scheduler is not available' });
        return;
      }
      const removed = options.scheduler.remove(decodeURIComponent(scheduleMatch[1]));
      if (!removed) {
        sendJson(res, 404, { error: 'スケジュールが見つかりません' });
        return;
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    if (url === '/api/extension-favorites' && req.method === 'GET') {
      try {
        const entries = extensionFavorites.entries();
        // Navigation only needs installed UI metadata. Running every extension's status
        // action here made the rail wait for the slowest extension on every page.
        const linked = entries.length ? await listExtensions() : [];
        const favorites = await Promise.all(
          entries.map(async ({ id, displayName, showInSidebar }) => {
            const item = linked.find((candidate) => candidate.id === id);
            const manifest = item
              ? await loadExtensionManifest(item.manifestPath, { requireEntrypoint: false }).catch(
                  () => undefined
                )
              : undefined;
            const valid = manifest?.id === id;
            const iconPath =
              valid && item ? await readExtensionIcon(item.manifestPath, manifest.icon) : undefined;
            return {
              id,
              displayName: displayName || defaultExtensionName(valid ? manifest.displayName : id),
              defaultDisplayName: defaultExtensionName(valid ? manifest.displayName : id),
              showInSidebar: showInSidebar !== false,
              available: Boolean(valid && manifest.ui),
              ...(iconPath ? { iconPath } : {}),
            };
          })
        );
        sendJson(res, 200, { favorites }, { 'Cache-Control': 'no-store' });
      } catch (error) {
        sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }

    if (url === '/api/extension-favorites' && req.method === 'POST') {
      await handleExtensionMutation(req, res, async () => {
        const { id, action, displayName, showInSidebar } = parseFavoriteAction(
          JSON.parse(await readRawBody(req, 4096))
        );
        if (action === 'add') {
          const catalog = await readExtensionCatalog();
          if (
            !catalog.extensions.some(
              (entry) => entry.id === id && entry.installed && entry.uiAvailable
            )
          ) {
            throw new Error('画面のあるインストール済み拡張を選んでください');
          }
        }
        sendJson(res, 200, {
          ids: extensionFavorites.update(id, action, displayName, showInSidebar),
        });
      });
      return;
    }

    // Curated official entries are visible on a fresh install. Local manifests and repositories
    // explicitly added by the operator are merged into the same catalog.
    if (url === '/api/extensions' && req.method === 'GET') {
      try {
        const catalog = await listDevelopmentExtensionCatalog();
        sendJson(res, 200, catalog, { 'Cache-Control': 'no-store' });
      } catch (error) {
        sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }

    if (url === '/api/extensions/community' && req.method === 'GET') {
      const catalog = await readCommunityCatalog();
      const headers = { 'Cache-Control': 'no-store' };
      if (catalog) {
        sendJson(res, 200, catalog, headers);
      } else {
        sendJson(res, 503, { error: 'コミュニティ一覧を読み込めませんでした' }, headers);
      }
      return;
    }

    if (
      (url === '/api/extensions/repositories' || url === '/api/extensions/community') &&
      req.method === 'POST'
    ) {
      await handleExtensionMutation(req, res, async () => {
        const raw = await readRawBody(req, 8 * 1024);
        const body = JSON.parse(raw) as unknown;
        if (
          typeof body !== 'object' ||
          body === null ||
          Array.isArray(body) ||
          typeof (body as Record<string, unknown>).url !== 'string'
        ) {
          throw new Error('GitHub repository URL is required');
        }
        const {
          url: repositoryUrl,
          expectedExtensionId,
          commitSha,
        } = body as Record<string, unknown> & { url: string };
        if (expectedExtensionId !== undefined && !isExtensionId(expectedExtensionId)) {
          throw new Error('Expected extension id is invalid');
        }
        const requestedRepository = parsePublicGitHubRepositoryUrl(repositoryUrl);
        let approved;
        if (url === '/api/extensions/community') {
          if (!isExtensionId(expectedExtensionId) || !isGitCommitSha(commitSha)) {
            throw new Error('コミュニティ拡張のIDと完全なコミットSHAが必要です');
          }
          const catalog = await readCommunityCatalog(true);
          if (!catalog) throw new Error('コミュニティ一覧を読み込めませんでした');
          approved = findCommunityExtension(
            catalog,
            expectedExtensionId,
            requestedRepository.repositoryUrl
          );
          if (approved?.commitSha !== commitSha) {
            throw new Error('カタログの掲載内容が変わりました。再読み込みして確認してください');
          }
        } else if (expectedExtensionId !== undefined || commitSha !== undefined) {
          throw new Error('コミュニティ拡張の選択には拡張画面の再読み込みが必要です');
        }
        const sourceUrl = approved?.repositoryUrl ?? requestedRepository.repositoryUrl;
        const source = await preparePublicGitHubExtension(sourceUrl, {
          ...(approved
            ? {
                communityCatalog: true,
                expectedExtensionId: approved.id,
                expectedCommitSha: approved.commitSha,
              }
            : {}),
          reservedIds: await loadExtensionIdsReservedForRepository(sourceUrl),
        });
        const extensionId = (
          await loadExtensionManifest(source.manifestPath, { requireEntrypoint: false })
        ).id;
        const setup = await createExtensionSetupRequest(extensionId, approved ? source : undefined);
        sendExtensionConversation(res, 'Setup', setup, { source });
      });
      return;
    }

    const extensionInstallMatch = url.match(/^\/api\/extensions\/([^/]+)\/install$/);
    if (extensionInstallMatch && req.method === 'POST') {
      await handleExtensionMutation(req, res, async () => {
        const extension = await installDevelopmentExtension(
          decodeURIComponent(extensionInstallMatch[1]),
          workdir
        );
        sendJson(res, 200, { extension });
      });
      return;
    }

    const extensionSetupMatch = url.match(/^\/api\/extensions\/([^/]+)\/setup$/);
    if (extensionSetupMatch && req.method === 'POST') {
      await handleExtensionMutation(req, res, async () => {
        const setup = await createExtensionSetupRequest(decodeURIComponent(extensionSetupMatch[1]));
        sendExtensionConversation(res, 'Setup', setup);
      });
      return;
    }

    const extensionUpdateMatch = url.match(/^\/api\/extensions\/([^/]+)\/update$/);
    if (extensionUpdateMatch && req.method === 'POST') {
      await handleExtensionMutation(req, res, async () => {
        const update = await requestExtensionUpdate(decodeURIComponent(extensionUpdateMatch[1]));
        sendExtensionConversation(res, 'Update', update, { info: update.info });
      });
      return;
    }

    const extensionUninstallConversationMatch = url.match(
      /^\/api\/extensions\/([^/]+)\/uninstall$/
    );
    if (extensionUninstallConversationMatch && req.method === 'POST') {
      await handleExtensionMutation(req, res, async () => {
        const uninstall = await createExtensionUninstallRequest(
          decodeURIComponent(extensionUninstallConversationMatch[1])
        );
        sendExtensionConversation(res, 'Remove', uninstall);
      });
      return;
    }

    const extensionUiMatch = url.match(/^\/api\/extensions\/([^/]+)\/ui$/);
    if (extensionUiMatch && req.method === 'GET') {
      try {
        const target = await resolveDevelopmentExtensionService(
          decodeURIComponent(extensionUiMatch[1])
        );
        const upstream = await fetch(`${target.baseUrl}${target.uiPath}`, {
          headers: { Authorization: target.authorization },
          signal: AbortSignal.timeout(10_000),
        });
        const contentType = upstream.headers.get('content-type') || 'text/html; charset=utf-8';
        const upstreamBody = Buffer.from(await upstream.arrayBuffer());
        const upstreamHtml = upstreamBody.toString('utf8');
        const body = contentType.includes('text/html')
          ? Buffer.from(
              /<head(\s[^>]*)?>/i.test(upstreamHtml)
                ? upstreamHtml.replace(
                    /<head(\s[^>]*)?>/i,
                    (head) => `${head}<base href="./service/">`
                  )
                : `<base href="./service/">${upstreamHtml}`
            )
          : upstreamBody;
        res.writeHead(upstream.status, {
          'Content-Type': contentType,
          'Content-Length': String(body.length),
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy':
            "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'",
        });
        res.end(body);
      } catch (error) {
        sendJson(res, 502, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }

    if (await proxyExtensionRequest(req, res, resolveDevelopmentExtensionService)) return;

    const extensionUninstallMatch = url.match(/^\/api\/extensions\/([^/]+)$/);
    if (extensionUninstallMatch && req.method === 'DELETE') {
      await handleExtensionMutation(req, res, async () => {
        const extension = await uninstallDevelopmentExtension(
          decodeURIComponent(extensionUninstallMatch[1])
        );
        sendJson(res, 200, { extension });
      });
      return;
    }

    // Workspace browser/editor. Paths are always workspace-relative and validated again
    // by WorkspaceBrowser before filesystem access.
    if (url === '/api/workspace/entries' && req.method === 'GET') {
      await handleWorkspaceOperation(res, async () => {
        const requestUrl = new URL(rawUrl, 'http://localhost');
        const directory = requestUrl.searchParams.get('path')?.trim() || '';
        const { browser } = await resolveWorkspaceBrowser(
          requestUrl.searchParams.get('workspaceId')
        );
        return browser.list(directory);
      });
      return;
    }

    if (url === '/api/workspace/file' && req.method === 'GET') {
      await handleWorkspaceOperation(res, async () => {
        const requestUrl = new URL(rawUrl, 'http://localhost');
        const filePath = requestUrl.searchParams.get('path')?.trim() || '';
        const { browser } = await resolveWorkspaceBrowser(
          requestUrl.searchParams.get('workspaceId')
        );
        return browser.read(filePath);
      });
      return;
    }

    if (url === '/api/workspace/file' && req.method === 'PUT') {
      await handleWorkspaceOperation(res, async () => {
        const body = await readBody(req);
        const { browser } = await resolveWorkspaceBrowser(body.workspaceId);
        return browser.write(
          typeof body.path === 'string' ? body.path : '',
          body.content,
          body.version
        );
      });
      return;
    }

    // GET /api/web-commands — Web入力欄の候補と引数ヒント
    if (url === '/api/web-commands' && req.method === 'GET') {
      try {
        const commandUrl = new URL(rawUrl, 'http://localhost');
        const appSessionId = commandUrl.searchParams.get('appSessionId');
        if (
          !connectionApi &&
          appSessionId &&
          (await proxyConnectionSession(req, res, appSessionId))
        )
          return;
        const skillsOnly = commandUrl.searchParams.get('skillsOnly') === 'true';
        const agentId = skillsOnly ? commandUrl.searchParams.get('agentId') : null;
        const commandWorkspace = appSessionId
          ? await resolveSessionWorkspace(appSessionId)
          : agentId
            ? await resolveLinkedDraftWorkspace(
                agentId,
                commandUrl.searchParams.get('projectId') || undefined
              )
            : await resolveWorkspace();
        const selectedBackend = commandUrl.searchParams.get('backend') as AgentBackend | null;
        const selectedModel = commandUrl.searchParams.get('model') || undefined;
        const modelDiscovery =
          selectedBackend && options.resolver?.isBackendSelectable(selectedBackend)
            ? await withAccount(
                selectedBackend,
                selectedAccount(
                  selectedBackend,
                  commandUrl.searchParams.get('account') ?? undefined,
                  appSessionId
                    ? options.resolver.getChannelOverride(webContextKey(appSessionId))
                    : undefined
                ),
                () => (options.discoverModels ?? discoverBackendModels)(selectedBackend)
              )
            : undefined;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            commands: getWebCommandDefinitions({
              appSessionId: appSessionId || undefined,
              workdir: commandWorkspace.path,
              skillsOnly,
              agents: webProjects.teamAgents(),
              workspaces: workspaceRegistry?.list(),
              config: options.config,
              resolver: options.resolver,
              selectedBackend: modelDiscovery?.backend,
              selectedModel,
              modelDiscovery,
              discoverModels: options.discoverModels,
              scheduler: options.scheduler,
              skillsRef: options.skillsRef,
            }),
          })
        );
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }

    // POST /api/web-commands — Web専用アダプタでslash commandを解釈・実行
    if (url === '/api/web-commands' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        if (
          !connectionApi &&
          (await proxyConnectionSession(req, res, String(body.appSessionId || ''), body))
        )
          return;
        const input = String(body.input || '').trim();
        if (!input.startsWith('/')) {
          sendJson(res, 400, { error: 'command must start with /' });
          return;
        }
        const commandSessionId = body.appSessionId ? String(body.appSessionId) : undefined;
        const commandSession = commandSessionId ? getSessionEntry(commandSessionId) : undefined;
        const commandProject = commandSession
          ? webProjects.execution(
              commandSession.projectId,
              commandSession.selectedAgentId,
              commandSession.selectedAgentConfig
            )
          : undefined;
        if (commandSessionId && !commandSession) throw new Error('会話が見つかりません');
        const commandWorkspace = commandSessionId
          ? await resolveSessionWorkspace(commandSessionId)
          : await resolveWorkspace();
        let result = await executeWebCommand(input, {
          appSessionId: commandSessionId,
          workdir: commandWorkspace.path,
          agentRunner,
          config: options.config,
          resolver: options.resolver,
          backendDefault: projectBackendDefault(commandProject),
          backendDefaultSource: commandProject ? `${commandProject.name} Project設定` : undefined,
          discoverModels: options.discoverModels,
          scheduler: options.scheduler,
          selectionCommand: async (name, args) => {
            const result = await executeWebSelection(name, args, {
              appSessionId: commandSessionId,
              catalog: webProjects,
              registry: workspaceRegistry,
              resolveWorkspace,
              resolveSessionWorkspace,
              busy: (id) => busySessions.has(id) || conversationBusy(`web-chat:${id}`),
            });
            if (result.kind === 'session') invalidateSessionSnapshots();
            return result;
          },
        });

        if (
          result.kind === 'action' &&
          result.action === 'new' &&
          commandSession?.platform === 'web'
        ) {
          const snapshot = await resolveSessionWorkspace(commandSession.id);
          const sessionId = createWebSession({
            projectId: commandSession.projectId,
            selectedAgentId: commandSession.selectedAgentId,
            selectedAgentConfig: commandSession.selectedAgentConfig,
            workspaceId: snapshot.id,
            workspacePath: snapshot.path,
          });
          const override = options.resolver?.getChannelOverride(`web-chat:${commandSession.id}`);
          if (override)
            options.resolver?.setChannelOverride(`web-chat:${sessionId}`, { ...override });
          invalidateSessionSnapshots();
          result = { kind: 'session', sessionId };
        }

        if (result.kind === 'action' && result.action === 'retitle') {
          if (!commandSessionId || !commandSession || commandSession.platform !== 'web') {
            sendJson(res, 400, { error: 'Web会話を開いてから実行してください' });
            return;
          }
          const sessionWorkspace = await resolveSessionWorkspace(commandSessionId);
          const titleSource = buildAiSessionTitleSource(
            readSessionMessages(sessionWorkspace.path, commandSessionId)
              .filter((message) => message.role === 'user' && typeof message.content === 'string')
              .map((message) => message.content as string)
          );
          if (!titleSource) {
            sendJson(res, 400, { error: 'タイトル生成に使える会話がありません' });
            return;
          }
          const title = await generateAiSessionTitle({
            runner: agentRunner,
            appSessionId: `${commandSessionId}:retitle`,
            userText: titleSource,
            runOptions: {
              settingsChannelId: webContextKey(commandSessionId),
              platform: 'web',
              defaultBackend: projectBackendDefault(commandProject)?.backend,
              defaultModel: projectBackendDefault(commandProject)?.model,
              defaultEffort: projectBackendDefault(commandProject)?.effort,
              defaultLocalLlmMode: projectBackendDefault(commandProject)?.localLlmMode,
              defaultLocalLlmReasoningEffort:
                projectBackendDefault(commandProject)?.localLlmReasoningEffort,
              workdir: sessionWorkspace.path,
            },
          });
          updateSessionTitle(commandSessionId, title);
          invalidateSessionSnapshots();
          result = { kind: 'message', message: `会話タイトルを「${title}」へ変更しました。` };
        }

        sendJson(res, 200, result);
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }

    // Web Projectは会話を束ねる論理単位。workspaceやディレクトリは作成しない。
    if (url === '/api/workspaces' && req.method === 'GET') {
      if (options.config?.features?.workspaceSwitching === false) {
        sendJson(res, 403, { error: 'workspace switching is disabled' });
        return;
      }
      const workspaces = workspaceRegistry
        ? await Promise.all(
            workspaceRegistry.list().map((workspace) => workspaceRegistry.resolveById(workspace.id))
          )
        : [await resolveWorkspace()];
      sendJson(res, 200, { workspaces }, { 'Cache-Control': 'no-store' });
      return;
    }

    if (url === '/api/workspaces/directories' && req.method === 'GET') {
      if (options.config?.features?.workspaceSwitching === false) {
        sendJson(res, 403, { error: 'workspace switching is disabled' });
        return;
      }
      try {
        const requestedPath = new URL(req.url || '/', 'http://localhost').searchParams.get('path');
        if (requestedPath && !isAbsolute(requestedPath)) {
          throw new Error('絶対パスを指定してください');
        }
        const directory = realpathSync(requestedPath || homedir());
        if (!statSync(directory).isDirectory()) throw new Error('ディレクトリではありません');
        workspaceRegistry?.assertBrowsableDirectory(directory);
        const directories = readdirSync(directory, { withFileTypes: true })
          .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
          .filter((entry) => {
            try {
              const childPath = realpathSync(join(directory, entry.name));
              workspaceRegistry?.assertBrowsableDirectory(childPath);
              return statSync(childPath).isDirectory();
            } catch {
              return false;
            }
          })
          .map((entry) => ({ name: entry.name, path: join(directory, entry.name) }))
          .sort((left, right) => left.name.localeCompare(right.name));
        sendJson(res, 200, {
          path: directory,
          parent: dirname(directory) === directory ? null : dirname(directory),
          directories,
        });
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }

    if (url === '/api/workspaces' && req.method === 'POST') {
      if (options.config?.features?.workspaceSwitching === false) {
        sendJson(res, 403, { error: 'workspace switching is disabled' });
        return;
      }
      try {
        if (!workspaceRegistry) throw new Error('Workspace registry is unavailable');
        const body = await readBody(req);
        const workspace = await workspaceRegistry.register(
          String(body.name || ''),
          String(body.path || '')
        );
        sendJson(res, 201, { workspace });
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }

    const workspaceMatch = url.match(/^\/api\/workspaces\/([^/]+)$/);
    if (workspaceMatch && req.method === 'PATCH') {
      if (options.config?.features?.workspaceSwitching === false) {
        sendJson(res, 403, { error: 'workspace switching is disabled' });
        return;
      }
      try {
        if (!workspaceRegistry) throw new Error('Workspace registry is unavailable');
        const body = await readBody(req);
        if (typeof body.name !== 'string' || Object.keys(body).some((key) => key !== 'name'))
          throw new Error('表示名だけを変更できます');
        const workspace = await workspaceRegistry.rename(
          decodeURIComponent(workspaceMatch[1]),
          body.name
        );
        sendJson(res, 200, { workspace });
      } catch (error) {
        sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }

    if (workspaceMatch && req.method === 'DELETE') {
      if (options.config?.features?.workspaceSwitching === false) {
        sendJson(res, 403, { error: 'workspace switching is disabled' });
        return;
      }
      try {
        if (!workspaceRegistry) throw new Error('Workspace registry is unavailable');
        const workspaceId = decodeURIComponent(workspaceMatch[1]);
        const removed = await removeRegisteredWorkspace(
          workspaceId,
          workspaceRegistry,
          webProjects
        );
        workspaceBrowsers.delete(workspaceId);
        sendJson(res, 200, { workspace: removed });
      } catch (error) {
        sendJson(res, error instanceof WebProjectError ? error.status : 409, {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }

    if (url === '/api/projects' && req.method === 'GET') {
      sendJson(res, 200, { projects: webProjects.list() }, { 'Cache-Control': 'no-store' });
      return;
    }

    if (url === '/api/projects/import-studio' && req.method === 'POST') {
      await handleProjectMutation(res, async () => {
        const body = await readBody(req);
        return { body: { project: webProjects.importStudio(body) } };
      });
      return;
    }
    const handoffMatch = url.match(/^\/api\/projects\/([^/]+)\/handoff$/);
    if (handoffMatch && req.method === 'POST') {
      await handleProjectMutation(res, async () => {
        const projectId = decodeURIComponent(handoffMatch[1]);
        if (!webProjects.get(projectId)) throw new WebProjectError('Projectが見つかりません', 404);
        const body = await readBody(req);
        if (
          !Array.isArray(body.sessionIds) ||
          body.sessionIds.length > 5 ||
          body.sessionIds.some((id: unknown) => typeof id !== 'string')
        )
          throw new WebProjectError('引き継ぐ会話は5件まで選べます', 400);
        const sources = [];
        for (const id of [...new Set<string>(body.sessionIds)]) {
          const entry = getSessionEntry(id);
          if (!entry || entry.projectId !== projectId)
            throw new WebProjectError('このプロジェクトの会話だけ引き継げます', 400);
          const workspace = await resolveSessionWorkspace(id);
          const messages = readSessionMessages(workspace.path, id).filter(
            (m) => m.role === 'user' || m.role === 'assistant'
          );
          const content = messages
            .map(
              (m) =>
                `${m.role}: ${stripPromptMetadata(typeof m.content === 'string' ? m.content : String((m.content as Record<string, unknown>)?.result || ''))}`
            )
            .join('\n\n');
          if (content.length > 30000)
            throw new WebProjectError('会話が長すぎます。要点を参考資料へ転記してください', 413);
          sources.push({ title: entry.title || id, content, locator: `xangi-session:${id}` });
        }
        return { body: { sources } };
      });
      return;
    }
    if (url === '/api/teams' && req.method === 'GET') {
      sendJson(
        res,
        200,
        { teams: webProjects.teams(), agents: webProjects.teamAgents() },
        { 'Cache-Control': 'no-store' }
      );
      return;
    }
    const teamMatch = url.match(/^\/api\/teams\/([^/]+)$/);
    if (
      (url === '/api/teams' && req.method === 'POST') ||
      (teamMatch && ['PATCH', 'DELETE'].includes(req.method || ''))
    ) {
      await handleProjectMutation(res, async () => {
        const id = teamMatch ? decodeURIComponent(teamMatch[1]) : undefined;
        if (id && !webProjects.team(id)) throw new WebProjectError('Teamが見つかりません', 404);
        if (req.method === 'DELETE') {
          removeRegisteredTeam(id!, webProjects);
          return { body: { ok: true } };
        }
        const team = webProjects.saveTeam(await readBody(req), id);
        return { status: id ? 200 : 201, body: { team } };
      });
      return;
    }
    if (url === '/api/text-only/chat' && req.method === 'POST') {
      const abort = new AbortController();
      res.once('close', () => abort.abort());
      try {
        const body = await readBody(req);
        const entry = getSessionEntry(String(body.appSessionId || ''));
        const agent = webProjects.teamAgents().find((a) => a.id === body.agentId);
        if (
          !entry ||
          entry.platform !== 'web' ||
          entry.closedAt ||
          !agent ||
          entry.selectedAgentId !== agent.id ||
          !supportsTextOnly(agent) ||
          agent.model !== body.model ||
          typeof body.message !== 'string' ||
          !body.message.trim()
        ) {
          sendJson(res, 403, { error: 'Text-only agent required' });
          return;
        }
        const response = await textOnly(agent, body.message, abort.signal);
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
        res.end('event: done\ndata: ' + JSON.stringify({ response }) + '\n\n');
      } catch {
        if (!res.destroyed) sendJson(res, 502, { error: 'Text-only request failed' });
      }
      return;
    }
    if (url === '/api/agents' && req.method === 'GET') {
      const workspaces = new Map<string, Promise<WorkspaceEntry | undefined>>();
      const portraits = new Map<string, string>();
      const agents = await Promise.all(
        webProjects.teamAgents().map(async (agent) => {
          const workspaceId = agent.workspaceId || 'default';
          let pending = workspaces.get(workspaceId);
          if (!pending) {
            pending = resolveWorkspace(workspaceId).catch(() => undefined);
            workspaces.set(workspaceId, pending);
          }
          const workspace = await pending;
          const pet = workspace && findAgentPet(workspace.path, agent.id);
          let petPortraitUrl: string | undefined;
          if (pet?.status === 'ready') {
            petPortraitUrl =
              portraits.get(pet.image) ||
              `/api/agents/${encodeURIComponent(agent.id)}/pet/portrait?v=${pet.revision}`;
            portraits.set(pet.image, petPortraitUrl);
          }
          return {
            ...agent,
            account: currentAccountId(agent.backend || '', agent.account),
            textOnlyV1: supportsTextOnly(agent),
            workChannel: agentWorkChannel(agent.id) || null,
            avatarUrl: findAgentAvatar(dataDir, agent.id)?.url,
            petPortraitUrl,
          };
        })
      );
      sendJson(res, 200, { agents }, { 'Cache-Control': 'no-store' });
      return;
    }
    const avatarMatch = url.match(/^\/api\/agents\/([^/]+)\/avatar$/);
    if (avatarMatch && ['GET', 'PUT', 'DELETE'].includes(req.method || '')) {
      res.setHeader('Cache-Control', 'no-store');
      if (req.method !== 'GET' && !acceptsSameHostMutation(req)) {
        sendJson(res, 403, { error: 'cross-origin settings changes are not allowed' });
        return;
      }
      await handleProjectMutation(res, async () => {
        const id = decodeURIComponent(avatarMatch[1]);
        const exists = () => id === DEFAULT_TEAM_AGENT_ID || Boolean(webProjects.agent(id));
        if (!exists()) throw new WebProjectError('エージェントが見つかりません', 404);
        if (req.method === 'GET') {
          const avatar = findAgentAvatar(dataDir, id);
          if (!avatar) throw new WebProjectError('アバターが見つかりません', 404);
          serveFile(req, res, avatar.file, 'image/png', undefined, {
            'Cross-Origin-Resource-Policy': 'same-origin',
          });
          return;
        }
        if (req.method === 'DELETE') {
          removeAgentAvatar(dataDir, id);
          return { body: { avatarUrl: null } };
        }
        let input: string;
        try {
          input = await readRawBody(req, AVATAR_BODY_LIMIT);
        } catch {
          throw new WebProjectError('アバター画像が大きすぎます', 413);
        }
        if (!exists()) throw new WebProjectError('エージェントが見つかりません', 404);
        const { png } = JSON.parse(input);
        return { body: { avatarUrl: saveAgentAvatar(dataDir, id, png).url } };
      });
      return;
    }
    const agentPetMatch = url.match(/^\/api\/agents\/([^/]+)\/pet(?:\/(image|portrait|create))?$/);
    if (agentPetMatch) {
      const [, encodedId, action] = agentPetMatch;
      res.setHeader('Cache-Control', 'no-store');
      if (req.method !== 'GET' && !acceptsSameHostMutation(req)) {
        sendJson(res, 403, { error: 'cross-origin settings changes are not allowed' });
        return;
      }
      try {
        const id = decodeURIComponent(encodedId);
        const currentAgent = () =>
          id === DEFAULT_TEAM_AGENT_ID ? webProjects.defaultAgent() : webProjects.agent(id);
        const agent = currentAgent();
        if (!agent) throw new WebProjectError('エージェントが見つかりません', 404);
        if (req.method === 'PATCH' && !action) {
          const { enabled } = await readBody(req);
          if (typeof enabled !== 'boolean')
            throw new WebProjectError('ペット表示はオンかオフを指定してください', 400);
          if (!currentAgent()) throw new WebProjectError('エージェントが見つかりません', 404);
          if (id === DEFAULT_TEAM_AGENT_ID) webProjects.saveDefaultAgent({ petEnabled: enabled });
          else webProjects.saveAgent({ petEnabled: enabled }, id);
          sendJson(res, 200, { enabled });
          return;
        }
        const enabled = agent.petEnabled !== false;
        if (!enabled && !action && req.method === 'GET') {
          sendJson(res, 200, { enabled, status: 'hidden' });
          return;
        }
        const portrait = req.method === 'GET' && action === 'portrait';
        if (!enabled && !portrait) throw new WebProjectError('ペット表示をオンにしてください', 409);
        const workspace = await resolveWorkspace(agent.workspaceId || 'default');
        const latest = currentAgent();
        if (
          !latest ||
          (!portrait && latest.petEnabled === false) ||
          latest.workspaceId !== agent.workspaceId
        )
          throw new WebProjectError(
            'エージェントの設定が変わりました。再読み込みしてください',
            409
          );
        const pet = findAgentPet(workspace.path, id);
        if (req.method === 'GET' && !action) {
          const sprite =
            pet.status === 'ready'
              ? { name: pet.name || agent.name, imageUrl: `${url}/image?v=${pet.revision}` }
              : {};
          sendJson(res, 200, { enabled, status: pet.status, ...sprite });
        } else if (req.method === 'GET' && (action === 'image' || portrait)) {
          if (pet.status !== 'ready') throw new WebProjectError('ペット画像が見つかりません', 404);
          serveFile(req, res, pet.image, 'image/webp', undefined, {
            'X-Content-Type-Options': 'nosniff',
            'Cross-Origin-Resource-Policy': 'same-origin',
          });
        } else if (req.method === 'POST' && action === 'create' && conversationService) {
          const key = JSON.stringify([id, workspace.path]);
          const pending = petCreations.get(key);
          if (pending) {
            sendJson(res, 202, pending);
            return;
          }
          if (pet.status !== 'missing')
            throw new WebProjectError('ワークスペースにペットの設定があります', 409);
          const sessionId = createWebSession({
            title: `${latest.name}のペットを作成`,
            selectedAgentId: id,
            selectedAgentConfig: latest,
            workspaceId: workspace.id,
            workspacePath: workspace.path,
          });
          const requestId = randomBytes(16).toString('hex');
          const creation = { sessionId, requestId, message: agentPetCreationPrompt(id) };
          try {
            conversationService.submit({
              appSessionId: sessionId,
              contextKey: webContextKey(sessionId),
              requestId,
              message: creation.message,
              attachments: [],
            });
          } catch (error) {
            closeSession(sessionId);
            throw error;
          }
          petCreations.set(key, creation);
          void conversationService.settled(sessionId, requestId).then(
            () => petCreations.delete(key),
            () => petCreations.delete(key)
          );
          sendJson(res, 202, creation);
        } else {
          sendJson(res, 405, { error: 'Method not allowed' });
        }
      } catch (error) {
        const known = error instanceof WebProjectError || error instanceof ConversationError;
        sendJson(res, known ? error.status : 500, {
          error: known ? error.message : 'ペットの設定を取得・保存できませんでした',
        });
      }
      return;
    }
    const connectionMatch = url.match(/^\/api\/agents\/([^/]+)\/connections(?:\/([^/]+))?$/);
    if (connectionMatch && ['GET', 'POST', 'PATCH', 'DELETE'].includes(req.method || '')) {
      await handleProjectMutation(res, async () => {
        if (process.env.XANGI_AGENT_CONNECTION_ID)
          throw new WebProjectError('個別接続はメインの設定画面から管理してください', 403);
        const agentId = decodeURIComponent(connectionMatch[1]);
        const id = connectionMatch[2] ? decodeURIComponent(connectionMatch[2]) : undefined;
        if (agentId !== DEFAULT_TEAM_AGENT_ID && !webProjects.agent(agentId))
          throw new WebProjectError('エージェントが見つかりません', 404);
        res.setHeader('Cache-Control', 'no-store');
        if (req.method === 'GET' && !id)
          return { body: { connections: await agentConnections.list(agentId) } };
        if (req.method === 'DELETE' && id) {
          await agentConnections.remove(agentId, id);
          return { body: { ok: true, applyMode: 'restart' } };
        }
        if ((req.method === 'POST' && !id) || (req.method === 'PATCH' && id)) {
          const connection = await agentConnections.save(agentId, await readBody(req), id);
          return { status: id ? 200 : 201, body: { connection, applyMode: 'restart' } };
        }
        throw new WebProjectError('操作が不正です', 400);
      });
      return;
    }
    const agentChannelMatch = url.match(/^\/api\/agents\/([^/]+)\/channel$/);
    if (agentChannelMatch && req.method === 'PUT') {
      if (!acceptsSameHostMutation(req)) {
        sendJson(res, 403, { error: 'cross-origin settings changes are not allowed' });
        return;
      }
      await handleProjectMutation(res, async () => {
        const id = decodeURIComponent(agentChannelMatch[1]);
        if (id !== DEFAULT_TEAM_AGENT_ID && !webProjects.agent(id))
          throw new WebProjectError('エージェントが見つかりません', 404);
        if (!options.config || !options.resolver)
          throw new WebProjectError('runtime settings are not available', 503);
        const body = await readBody(req);
        const current = agentWorkChannel(id);
        if (body.action !== 'set' && body.action !== 'reset')
          throw new WebProjectError('操作が不正です', 400);
        if (body.action === 'reset' && !current) return { body: { workChannel: null } };
        const target = body.action === 'reset' ? current! : body;
        await updateWebRuntimeSetting(
          {
            name: 'agent',
            action: body.action,
            value: id,
            platform: target.platform,
            channelId: target.channelId,
          },
          {
            config: options.config,
            resolver: options.resolver,
            agentRunner,
            modelDiscovery: options.discoverModels,
          }
        );
        return { body: { workChannel: agentWorkChannel(id) || null } };
      });
      return;
    }
    const agentMatch = url.match(/^\/api\/agents\/([^/]+)$/);
    if (
      (url === '/api/agents' && req.method === 'POST') ||
      (agentMatch && ['PATCH', 'DELETE'].includes(req.method || ''))
    ) {
      await handleProjectMutation(res, async () => {
        const id = agentMatch ? decodeURIComponent(agentMatch[1]) : undefined;
        if (id === DEFAULT_TEAM_AGENT_ID) {
          if (req.method === 'DELETE')
            throw new WebProjectError('既定のエージェントは削除できません', 400);
          const body = await readBody(req);
          if (Object.keys(body).some((key) => !['name', 'workspaceId'].includes(key)))
            throw new WebProjectError('既定のAI設定は全体設定のAPIで更新してください', 400);
          if (body.name !== undefined && (typeof body.name !== 'string' || !body.name.trim()))
            throw new WebProjectError('名前を指定してください', 400);
          if (body.workspaceId !== undefined) {
            if (typeof body.workspaceId !== 'string' || !body.workspaceId.trim())
              throw new WebProjectError('作業場所を指定してください', 400);
            await resolveWorkspace(body.workspaceId);
          }
          const agent = webProjects.saveDefaultAgent(body);
          return { body: { agent } };
        }
        if (id && !webProjects.agent(id))
          throw new WebProjectError('エージェントが見つかりません', 404);
        if (req.method === 'DELETE') {
          removeRegisteredAgent(id!, webProjects, (sessionId) => busySessions.has(sessionId));
          removeAgentAvatar(dataDir, id!);
          return { body: { ok: true } };
        }
        const body = await readBody(req);
        assertProjectSettingsEnabled(body);
        if (body.workspaceId !== undefined) await resolveWorkspace(body.workspaceId);
        const previous = id ? webProjects.agent(id) : undefined;
        const backend = body.backend === undefined ? previous?.backend : body.backend;
        const account = agentAccount(backend, body.account, previous);
        const settings = await withAccount(String(backend), account, () =>
          parseProjectBackendSettings({ ...previous, ...body })
        );
        const agent = webProjects.saveAgent({ ...body, ...settings }, id);
        return { status: id ? 200 : 201, body: { agent } };
      });
      return;
    }
    if (url === '/api/projects' && req.method === 'POST') {
      await handleProjectMutation(res, async () => {
        const body = await readBody(req);
        assertProjectSettingsEnabled(body);
        if (body.backend || body.model || body.effort)
          throw new WebProjectError('AI設定はエージェントへ登録してください', 400);
        if (body.workspaceId !== undefined)
          throw new WebProjectError('作業場所はエージェントで設定してください', 400);
        const project = webProjects.create(body);
        return { status: 201, body: { project } };
      });
      return;
    }

    const projectMatch = url.match(/^\/api\/projects\/([^/]+)$/);
    if (projectMatch && req.method === 'DELETE') {
      await handleProjectMutation(res, async () => {
        const projectId = decodeURIComponent(projectMatch[1]);
        const project = resolveProject(projectId)!;
        const schedule = options.scheduler
          ?.list()
          .find((candidate) => candidate.projectId === projectId);
        if (schedule) {
          throw new WebProjectError('Projectはスケジュールで使用中です', 409);
        }
        const movedSessions = listAllSessions().filter(
          (candidate) => candidate.platform === 'web' && candidate.projectId === projectId
        );
        for (const session of movedSessions) updateSessionProject(session.id, undefined);
        webProjects.remove(projectId);
        return { body: { project, movedSessionCount: movedSessions.length } };
      });
      return;
    }
    if (projectMatch && req.method === 'PATCH') {
      await handleProjectMutation(res, async () => {
        const projectId = decodeURIComponent(projectMatch[1]);
        const body = await readBody(req);
        assertProjectSettingsEnabled(body);
        if (body.workspaceId !== undefined)
          throw new WebProjectError('作業場所はエージェントで設定してください', 400);
        if (body.backend || body.model || body.effort)
          throw new WebProjectError('AI設定はエージェントで変更してください', 400);
        const project = webProjects.update(projectId, body);
        return { body: { project } };
      });
      return;
    }

    if (url === '/api/ai-accounts' && (req.method === 'GET' || req.method === 'POST')) {
      res.setHeader('Cache-Control', 'no-store');
      try {
        if (req.method === 'POST') {
          if (
            options.config?.features?.runtimeSettings === false ||
            process.env.XANGI_CONNECTION_AGENT_ID
          ) {
            sendJson(res, 403, { error: '設定を変更できません' });
            return;
          }
          const body = await readBody(req);
          if (typeof body.hideAccountEmails !== 'boolean') {
            sendJson(res, 400, { error: '表示設定を確認してください' });
            return;
          }
          saveSettings({ hideAccountEmails: body.hideAccountEmails });
        }
        if (req.method === 'POST' || rawUrl.includes('?preferences')) {
          sendJson(res, 200, { hidden: hideAccountEmails() });
        } else {
          sendJson(res, 200, await readAccountDirectory());
        }
      } catch {
        sendJson(res, 500, { error: 'AIアカウント設定を確認してください' });
      }
      return;
    }

    // GET /api/usage — provider account limits（短時間キャッシュ付き）
    if (url === '/api/usage' && req.method === 'GET') {
      try {
        const usage = await readAccountUsage();
        sendJson(res, 200, usage);
      } catch (error) {
        sendJson(res, 503, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }

    // GET /api/sessions — セッション一覧
    if (url === '/api/sessions' && req.method === 'GET') {
      const searchParams = new URL(rawUrl, 'http://localhost').searchParams;
      const requestedLimit = Number(searchParams.get('limit'));
      const requestedOffset = Number(searchParams.get('offset'));
      const started = performance.now();
      const payload = JSON.stringify(
        buildSessionsResponse({
          limit:
            Number.isFinite(requestedLimit) && requestedLimit > 0
              ? requestedLimit
              : SESSION_LIST_LIMIT,
          offset: Number.isFinite(requestedOffset) && requestedOffset >= 0 ? requestedOffset : 0,
          cursor: searchParams.get('cursor') || undefined,
          q: searchParams.get('q') || '',
          projectId: searchParams.get('projectId') || undefined,
          agentId: searchParams.get('agentId') || undefined,
          includeConnections: searchParams.get('includeConnections') !== 'false',
          lifecycle:
            searchParams.get('lifecycle') === 'open' || searchParams.get('lifecycle') === 'closed'
              ? (searchParams.get('lifecycle') as 'open' | 'closed')
              : undefined,
          updatedSince: searchParams.get('updatedSince') || undefined,
        })
      );
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Server-Timing': `sessions;dur=${(performance.now() - started).toFixed(2)}`,
      });
      res.end(payload);
      return;
    }

    // GET /api/sessions/stream — Monitor/Web Chat 共通の軽量更新通知。
    // 初期 snapshot を即返し、その後は turn の境界イベントだけを差分送信する。
    if (url === '/api/sessions/stream' && req.method === 'GET') {
      const streamParams = new URL(rawUrl, 'http://localhost').searchParams;
      const changesMode = streamParams.get('mode') === 'changes';
      const monitorSince = streamParams.get('updatedSince') || undefined;
      let previousRows: Map<string, string> | undefined;
      const streamAgentId =
        new URL(rawUrl, 'http://localhost').searchParams.get('agentId') || undefined;
      const streamProjectId =
        new URL(rawUrl, 'http://localhost').searchParams.get('projectId') || undefined;
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      let closed = false;
      let backpressured = false;
      let pendingSnapshot = false;
      const writeSse = (frame: string): boolean => {
        if (closed || backpressured || res.destroyed || res.writableEnded) return false;
        try {
          const accepted = res.write(frame);
          if (!accepted) backpressured = true;
          return accepted;
        } catch {
          return false;
        }
      };
      const sendSnapshot = () => {
        if (closed || res.destroyed || res.writableEnded) return;
        if (backpressured) {
          // Keep only a dirty flag; reconstruct current state when the socket drains.
          pendingSnapshot = true;
          return;
        }
        const key = JSON.stringify([streamProjectId, streamAgentId, changesMode, monitorSince]);
        let snapshot = sessionSnapshotPayloads?.get(key);
        if (!snapshot) {
          snapshot = {
            response: buildSessionsResponse({
              projectId: streamProjectId,
              agentId: streamAgentId,
              all: changesMode,
              includeConnections: true,
              monitorSince,
            }),
          };
          sessionSnapshotPayloads?.set(key, snapshot);
        }
        if (!changesMode || !previousRows) {
          snapshot.json ??= JSON.stringify(snapshot.response);
          writeSse(`event: sessions\ndata: ${snapshot.json}\n\n`);
        }
        if (changesMode) {
          const { sessions } = snapshot.response;
          const rows = (snapshot.rows ??= new Map(
            sessions.map((row) => [row.id, JSON.stringify(row)])
          ));
          if (previousRows) {
            const upsert = sessions.filter((row) => previousRows!.get(row.id) !== rows.get(row.id));
            const removed = [...previousRows.keys()].filter((id) => !rows.has(id));
            if (upsert.length || removed.length)
              writeSse(`event: session_changes\ndata: ${JSON.stringify({ upsert, removed })}\n\n`);
          }
          previousRows = rows;
        }
      };
      const handleDrain = () => {
        backpressured = false;
        if (pendingSnapshot) {
          pendingSnapshot = false;
          sendSnapshot();
        }
      };
      res.on('drain', handleDrain);
      sendSnapshot();
      sessionSnapshotListeners.add(sendSnapshot);
      const unsubscribe = subscribeEvents(
        (event) => {
          if (
            event.type === 'turn.started' ||
            event.type === 'turn.complete' ||
            event.type === 'turn.aborted' ||
            event.type === 'agent.error'
          ) {
            writeSse(`event: activity\ndata: ${JSON.stringify(event)}\n\n`);
          }
        },
        { whenDisabled: true }
      );
      const pendingActivityThreads = new Set<string>();
      let activityFlushTimer: NodeJS.Timeout | undefined;
      const flushActivities = () => {
        activityFlushTimer = undefined;
        if (closed || res.destroyed || res.writableEnded) return;
        for (const threadId of pendingActivityThreads) {
          const activity = getActivity(threadId);
          if (activity) {
            writeSse(
              `event: activity_snapshot\ndata: ${JSON.stringify({ threadId, activity })}\n\n`
            );
          }
        }
        pendingActivityThreads.clear();
      };
      const unsubscribeActivity = subscribeActivity((threadId) => {
        pendingActivityThreads.add(threadId);
        activityFlushTimer ??= setTimeout(flushActivities, 150);
      });
      const keepAlive = setInterval(() => {
        writeSse(': keep-alive\n\n');
      }, 25_000);
      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(keepAlive);
        if (activityFlushTimer) clearTimeout(activityFlushTimer);
        unsubscribe();
        unsubscribeActivity();
        sessionSnapshotListeners.delete(sendSnapshot);
        res.off('drain', handleDrain);
        pendingActivityThreads.clear();
        pendingSnapshot = false;
      };
      req.on('close', cleanup);
      res.on('close', cleanup);
      res.on('error', cleanup);
      return;
    }

    // GET /api/sessions/:id/turn-history — 永続化された途中コメント・ツール履歴を遅延取得
    // `/history` は Even Terminal の会話履歴APIが使用済みなので分離する。
    const historyMatch = url.match(/^\/api\/sessions\/([^/]+)\/turn-history$/);
    if (historyMatch && req.method === 'GET') {
      sendSessionHistory(res, rawUrl, historyMatch[1], 'history');
      return;
    }

    // 旧クライアント互換: ツールだけを返す従来endpointも維持する
    const toolHistoryMatch = url.match(/^\/api\/sessions\/([^/]+)\/tool-history$/);
    if (toolHistoryMatch && req.method === 'GET') {
      sendSessionHistory(res, rawUrl, toolHistoryMatch[1], 'tools');
      return;
    }

    // GET /api/sessions/:id/external-chat-link — Discord/Slack上の元会話へのリンク
    const externalChatLinkMatch = url.match(/^\/api\/sessions\/([^/]+)\/external-chat-link$/);
    if (externalChatLinkMatch && req.method === 'GET') {
      const appSessionId = decodeURIComponent(externalChatLinkMatch[1]);
      const entry = getSessionEntry(appSessionId);
      if (!entry) {
        sendJson(res, 404, { error: 'session not found' });
        return;
      }
      const source =
        entry.platform === 'discord' || entry.platform === 'slack'
          ? entry
          : entry.externalSourceSessionId
            ? getSessionEntry(entry.externalSourceSessionId)
            : undefined;
      const platform = source?.platform as ExternalChatPlatform | undefined;
      const resolver = platform ? options.externalChatUrlResolvers?.[platform] : undefined;
      if (!source || !platform || !resolver) {
        sendJson(res, 404, { error: 'external chat link unavailable' });
        return;
      }
      const platformMessageId = readSessionMessages(workdir, source.id).find(
        (message) => message.role === 'user' && message.platformMessageId
      )?.platformMessageId;
      try {
        const externalUrl = await resolver({
          contextKey: source.contextKey,
          platformMessageId,
        });
        if (!externalUrl || !isAllowedExternalChatUrl(platform, externalUrl)) {
          sendJson(res, 404, { error: 'external chat link unavailable' });
          return;
        }
        sendJson(
          res,
          200,
          { platform, url: externalUrl, sourceSessionId: source.id },
          { 'Cache-Control': 'no-store' }
        );
      } catch (error) {
        console.warn('[web-chat] Failed to resolve external chat link:', error);
        sendJson(res, 502, { error: 'failed to resolve external chat link' });
      }
      return;
    }

    // GET /api/sessions/:id — セッション詳細
    if (/^\/api\/sessions\/[^/]+$/.test(url) && req.method === 'GET') {
      const appSessionId = decodeURIComponent(url.replace('/api/sessions/', ''));
      const entry = getSessionEntry(appSessionId);
      const searchParams = new URL(rawUrl, 'http://localhost').searchParams;
      const requestedLimit = Number(searchParams.get('limit'));
      const requestedBefore = Number(searchParams.get('before'));
      const requestedCursor = Number(searchParams.get('cursor'));
      const limit = Math.min(
        SESSION_MESSAGE_MAX_LIMIT,
        Number.isFinite(requestedLimit) && requestedLimit > 0
          ? Math.floor(requestedLimit)
          : SESSION_MESSAGE_LIMIT
      );
      const before =
        Number.isFinite(requestedBefore) && requestedBefore >= 0 ? Math.floor(requestedBefore) : 0;
      const cursorMode = searchParams.has('cursor');
      const cursorPage = cursorMode
        ? readSessionMessagesPage(
            workdir,
            appSessionId,
            limit,
            Number.isFinite(requestedCursor) && requestedCursor >= 0 ? requestedCursor : undefined
          )
        : undefined;
      const rawMessages = cursorPage
        ? cursorPage.entries
        : readSessionMessagesTail(workdir, appSessionId, limit + 1, before);
      const hasMore = cursorPage?.hasMore ?? rawMessages.length > limit;
      const pageMessages = cursorPage ? rawMessages : hasMore ? rawMessages.slice(1) : rawMessages;
      const messages = pageMessages.map((m) => {
        const isObj = typeof m.content === 'object' && m.content !== null;
        const obj = isObj ? (m.content as Record<string, unknown>) : {};
        const rawContent = isObj ? (obj.result ?? JSON.stringify(m.content)) : m.content;
        const assistantReplyData =
          m.role === 'assistant'
            ? sanitizeReplySuggestionOutput(
                String(rawContent),
                loadReplySuggestionsEnabled(replySuggestions.replySuggestions),
                replySuggestions.replySuggestionCount
              )
            : undefined;
        const sanitizedUserContent =
          m.role === 'user' ? stripPromptMetadata(String(rawContent)) : '';
        const displayedUser =
          m.role === 'user'
            ? parseDisplayedUserAttachments(sanitizedUserContent, [
                join(workdir, 'tmp'),
                join(dataDir, 'media', 'attachments'),
              ])
            : { content: '', attachments: [] };
        const rawDisplayContent =
          m.role === 'user'
            ? displayedUser.content
            : m.role === 'assistant'
              ? assistantReplyData?.text || stripReplySuggestionMarkup(String(rawContent))
              : rawContent;
        const displayContent =
          entry?.platform === 'slack' && typeof rawDisplayContent === 'string'
            ? renderSlackEmojiAliases(rawDisplayContent)
            : rawDisplayContent;
        return {
          id: m.id,
          role: m.role,
          content: displayContent,
          createdAt: m.createdAt,
          edited: m.edited,
          editedAt: m.editedAt,
          platformMessageId: m.platformMessageId,
          promptSource: m.promptSource,
          usage:
            isObj || m.usage
              ? {
                  num_turns: m.usage?.num_turns ?? obj.num_turns,
                  duration_ms: m.usage?.duration_ms ?? obj.duration_ms,
                  total_cost_usd: m.usage?.total_cost_usd ?? obj.total_cost_usd,
                }
              : undefined,
          replySuggestions: assistantReplyData?.suggestions ?? [],
          attachments:
            m.role === 'assistant'
              ? attachmentPaths([
                  { role: 'assistant', content: { attachments: obj.attachments } },
                ]).filter(
                  (path) =>
                    !attachmentPaths([{ role: 'assistant', content: rawContent }]).includes(path)
                )
              : displayedUser.attachments,
        };
      });
      if (isSecretSession(appSessionId)) res.setHeader('Cache-Control', 'no-store');
      const isCurrentSession = Boolean(entry && getActiveSessionId(entry.contextKey) === entry.id);
      const activityThreadId =
        entry && isCurrentSession
          ? sessionThreadId(entry)
          : deriveActivityThreadIdFromFirstMessage(workdir, appSessionId);
      const activity = activityThreadId ? getActivity(activityThreadId) : undefined;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: appSessionId,
          title:
            (entry?.title && !hasInternalPromptMetadata(entry.title) ? entry.title : '') ||
            deriveTitleFromFirstMessage(workdir, appSessionId) ||
            truncateSessionTitle(
              stripUserPromptHookContexts(
                messages.find((m) => m.role === 'user')?.content?.toString() || ''
              )
            ) ||
            appSessionId,
          platform: entry?.platform,
          petAgentId:
            entry?.selectedAgentConfig?.team?.leaderAgentId ||
            (entry?.selectedAgentId?.startsWith('team:') ? undefined : entry?.selectedAgentId),
          linkedChannel: Boolean(
            (entry?.projectId || entry?.webLinked) &&
            (entry.platform === 'discord' || entry.platform === 'slack')
          ),
          lifecycle: entry ? getSessionLifecycle(entry.id) : 'closed',
          canReopen: Boolean(entry && entry.scope !== 'scheduler' && !isSecretSession(entry.id)),
          isActive:
            activity?.active === true || Boolean(entry && conversationBusy(entry.contextKey)),
          activity,
          messages,
          modelExecution: latestModelExecution(entry),
          modelHistory: entry?.modelHistory ?? [],
          limit,
          before,
          hasMore,
          nextBefore: hasMore ? before + messages.length : null,
          nextCursor: cursorPage?.nextCursor ?? null,
        })
      );
      return;
    }

    // PATCH /api/sessions/:sid/messages/:mid — 既存メッセージの編集
    const editMsgMatch = url.match(/^\/api\/sessions\/([^/]+)\/messages\/([^/]+)$/);
    if (editMsgMatch && req.method === 'PATCH') {
      const appSessionId = decodeURIComponent(editMsgMatch[1]);
      const messageId = decodeURIComponent(editMsgMatch[2]);
      const body = await readBody(req);
      if (typeof body.content !== 'string') {
        sendJson(res, 400, { error: 'content (string) required' });
        return;
      }
      const updated = updateMessageContent(workdir, appSessionId, messageId, body.content);
      if (!updated) {
        sendJson(res, 404, { error: 'Message not found' });
        return;
      }
      invalidateSessionSnapshots();
      sendJson(res, 200, { ok: true, message: updated });
      return;
    }

    // DELETE /api/sessions/:sid/messages/:mid — メッセージ削除
    if (editMsgMatch && req.method === 'DELETE') {
      const appSessionId = decodeURIComponent(editMsgMatch[1]);
      const messageId = decodeURIComponent(editMsgMatch[2]);
      const ok = deleteTranscriptMessage(workdir, appSessionId, messageId);
      if (!ok) {
        sendJson(res, 404, { error: 'Message not found' });
        return;
      }
      invalidateSessionSnapshots();
      sendJson(res, 200, { ok: true });
      return;
    }

    // PATCH /api/sessions/:id — タイトル・所属Project変更
    if (url.startsWith('/api/sessions/') && !url.includes('/messages/') && req.method === 'PATCH') {
      const appSessionId = decodeURIComponent(url.replace('/api/sessions/', ''));
      const body = await readBody(req);
      const entry = getSessionEntry(appSessionId);
      if (!entry) {
        sendJson(res, 404, { error: 'session not found' });
        return;
      }
      if (body.title) {
        updateSessionTitle(appSessionId, body.title);
      }
      if (body.projectId !== undefined) {
        if (entry.platform !== 'web') {
          sendJson(res, 409, { error: 'Web会話だけProjectへ移動できます' });
          return;
        }
        if (busySessions.has(appSessionId)) {
          sendJson(res, 409, { error: '実行中の会話はProjectへ移動できません' });
          return;
        }
        const project = resolveProject(body.projectId);
        updateSessionProject(appSessionId, project?.id);
      }
      invalidateSessionSnapshots();
      sendJson(res, 200, { ok: true });
      return;
    }

    const turnRoute = url.match(
      /^\/api\/sessions\/([^/]+)\/(turns|turn-requests)(?:\/([a-zA-Z0-9_-]+)(\/retry-delivery)?)?$/
    );
    if (turnRoute) {
      if (!conversationService) {
        sendJson(res, 404, { error: 'Web UI is disabled' });
        return;
      }
      res.removeHeader('Access-Control-Allow-Origin');
      if (!acceptsSameHostMutation(req)) {
        sendJson(res, 403, { error: 'cross-origin turn access is not allowed' });
        return;
      }
      const id = decodeURIComponent(turnRoute[1]);
      const entry = getSessionEntry(id);
      if (!entry || !['web', 'discord', 'slack'].includes(entry.platform) || isSecretSession(id)) {
        sendJson(res, 404, { error: 'Session not found' });
        return;
      }
      try {
        if (turnRoute[2] === 'turn-requests' && turnRoute[3]) {
          if (req.method === 'POST' && turnRoute[4]) {
            sendJson(res, 200, { turn: await conversationService.retryDelivery(id, turnRoute[3]) });
            return;
          }
          if (req.method === 'GET' && !turnRoute[4]) {
            const after = new URL(rawUrl, 'http://localhost').searchParams.get('after');
            const controller = new AbortController();
            const disconnected = () => controller.abort();
            res.once('close', disconnected);
            const turn =
              after === null
                ? conversationService.lookup(id, turnRoute[3])
                : await conversationService.waitForChange(
                    id,
                    turnRoute[3],
                    after,
                    controller.signal
                  );
            res.off('close', disconnected);
            if (res.destroyed) return;
            sendJson(res, turn ? 200 : 404, turn ? { turn } : { error: '受付が見つかりません' }, {
              'Cache-Control': 'no-store',
            });
            return;
          }
        } else if (req.method === 'POST' && !turnRoute[3]) {
          const body = await readBody(req);
          if (typeof body.message !== 'string' || typeof body.requestId !== 'string')
            throw new ConversationError('入力が不正です', 400);
          const attachments = body.attachments ?? [];
          const previous = conversationService.lookup(id, body.requestId);
          if (
            !Array.isArray(attachments) ||
            attachments.length > 10 ||
            attachments.some(
              (path) =>
                typeof path !== 'string' ||
                (!previous && !isRealFileWithin(join(workdir, 'tmp', 'web-uploads'), path))
            )
          )
            throw new ConversationError(
              '添付はアップロード済みファイルを10件まで指定してください',
              400
            );
          if (!body.message.trim() && !attachments.length)
            throw new ConversationError('メッセージまたはファイルを指定してください', 400);
          if (!previous && entry.platform === 'web' && getSessionLifecycle(id) === 'closed')
            throw new ConversationError('Session is closed', 409);
          if (body.skill !== undefined && (body.skill !== true || entry.platform === 'web'))
            throw new ConversationError('連携会話のスキル指定が不正です', 400);
          if (previous && Boolean(previous.skillPrompt) !== (body.skill === true))
            throw new ConversationError('同じrequestIdに異なる入力は送信できません', 409);
          const skillPrompt =
            body.skill === true
              ? (previous?.skillPrompt ??
                (await resolveLinkedSkillPrompt(
                  body.message.trim(),
                  (await resolveSessionWorkspace(id)).path
                )))
              : undefined;
          const turn = conversationService.submit({
            appSessionId: id,
            requestId: body.requestId,
            contextKey: entry.contextKey,
            message: body.message.trim(),
            ...(skillPrompt === undefined ? {} : { skillPrompt }),
            attachments,
          });
          sendJson(res, 202, { turn });
          return;
        }
        sendJson(res, 405, { error: 'Method not allowed' });
      } catch (error) {
        sendJson(res, error instanceof ConversationError ? error.status : 500, {
          error:
            error instanceof ConversationError
              ? error.message
              : '受付状態を保存・取得できませんでした',
        });
      }
      return;
    }

    const privateWorkRoute = connectionApi ? privateWorkChannelRoute(url) : undefined;
    if (privateWorkRoute) {
      const { platform, method } = privateWorkRoute;
      try {
        const lister = options.settingsChannelListers?.[platform];
        const bridge =
          platform === 'discord'
            ? options.discordRemoteInputRef?.current
            : options.slackRemoteInputRef?.current;
        if (!lister || !bridge?.createSession)
          throw new WebProjectError('専用Botの接続が利用できません', 503);
        if (method === 'GET') {
          sendJson(res, 200, { channels: await listSettingsChannelsWithTimeout(lister) });
          return;
        }
        const body = await readBody(req);
        if (
          (body.projectId !== undefined && typeof body.projectId !== 'string') ||
          typeof body.channelId !== 'string' ||
          typeof body.title !== 'string' ||
          !body.title.trim()
        )
          throw new WebProjectError('会話の作成情報が不正です', 400);
        if (!(await lister()).some((channel) => channel.id === body.channelId))
          throw new WebProjectError('専用Botがこのチャンネルで会話を開始できません', 409);
        if (!options.validateConnectionChat)
          throw new WebProjectError('専用Botの接続が利用できません', 503);
        const project = options.validateConnectionChat(platform, body.channelId, body.projectId);
        const result = await bridge.createSession(body.channelId, body.title, project);
        sendJson(res, 200, { ok: true, ...result });
      } catch (error) {
        sendJson(res, error instanceof WebProjectError ? error.status : 502, {
          error:
            error instanceof WebProjectError
              ? error.message
              : '専用Botで会話を作成できませんでした',
        });
      }
      return;
    }

    // POST /api/sessions — 新規 Web セッション（既存セッションはそのまま並存）
    if (url === '/api/sessions' && req.method === 'POST') {
      try {
        const body = await readBody(req);
        if (
          body.executionOrigin !== undefined &&
          body.executionOrigin !== 'manual' &&
          body.executionOrigin !== 'automation'
        )
          throw new WebProjectError('executionOrigin must be manual or automation', 400);
        if (
          body.parentAppSessionId !== undefined &&
          (typeof body.parentAppSessionId !== 'string' || !getSessionEntry(body.parentAppSessionId))
        )
          throw new WebProjectError('parentAppSessionId must identify an existing session', 400);
        if (body.secret !== undefined && typeof body.secret !== 'boolean')
          throw new WebProjectError('secret must be a boolean', 400);
        if (body.mode !== undefined && body.mode !== 'linked')
          throw new WebProjectError('mode must be linked', 400);
        const project = resolveProject(body.projectId);
        if (body.mode === 'linked' && body.secret === true)
          throw new WebProjectError('シークレット会話はWeb専用です', 409);
        if (body.mode === 'linked') {
          if (typeof body.message !== 'string' || !body.message.trim())
            throw new WebProjectError('最初のメッセージを入力してください', 400);
          const agentId = project
            ? project.defaultAgentId
            : typeof body.agentId === 'string'
              ? body.agentId.trim()
              : undefined;
          if (!agentId)
            throw new WebProjectError('連携会話を始めるには担当を選択してください', 409);
          const workChannel = agentWorkChannel(agentId);
          if (!workChannel)
            throw new WebProjectError('担当エージェントの作業チャンネルを設定してください', 409);
          const { platform, channelId } = workChannel;
          if (
            (body.expectedAgentId !== undefined && body.expectedAgentId !== agentId) ||
            (body.expectedChannel !== undefined &&
              !sameWorkChannel(workChannel, body.expectedChannel))
          )
            throw new WebProjectError(
              '担当または作業チャンネルが変更されました。会話を開き直してください',
              409
            );
          if (body.skill !== undefined) {
            if (body.skill !== true)
              throw new WebProjectError('連携会話のスキル指定が不正です', 400);
            const workspace = await resolveLinkedDraftWorkspace(agentId, project?.id);
            await resolveLinkedSkillPrompt(body.message.trim(), workspace.path);
          }
          const title = truncateSessionTitle(body.message.trim().replace(/\s+/g, ' '));
          const connection = await dedicatedForAgent(platform, agentId);
          let create: () => Promise<{ sessionId: string }>;
          if (connection) {
            const { channels } = await dedicatedChannels(connection.id, platform);
            if (!channels.some((channel) => channel.id === channelId))
              throw new WebProjectError(
                '専用Botがこのチャンネルで会話を開始できません。作業チャンネルとBotの権限を確認してください',
                409
              );
            create = async () => {
              const result = await requestDedicatedWorkChannel<{ sessionId: string }>(
                connection.id,
                platform,
                { projectId: project?.id, channelId, title }
              );
              return { sessionId: connectionSessionId(connection.id, result.sessionId) };
            };
          } else {
            const bridge =
              platform === 'discord'
                ? options.discordRemoteInputRef?.current
                : options.slackRemoteInputRef?.current;
            if (!bridge?.createSession)
              throw new WebProjectError(`${platform}接続が利用できません`, 503);
            const lister = options.settingsChannelListers?.[platform];
            if (!lister || !(await lister()).some((c) => c.id === channelId))
              throw new WebProjectError('作業チャンネルとBotの権限を確認してください', 409);
            if (
              (await dedicatedForAgent(platform, agentId)) ||
              !sameWorkChannel(workChannel, agentWorkChannel(agentId)) ||
              (project && resolveProject(project.id)?.defaultAgentId !== agentId)
            )
              throw new WebProjectError(
                '担当または作業チャンネルが変更されました。会話を開き直してください',
                409
              );
            create = () => bridge.createSession!(channelId, title, project);
          }
          const result =
            body.requestId === undefined
              ? await create()
              : await createLinkedConversation(
                  join(dataDir, 'conversation-creations'),
                  body.requestId,
                  project?.id || `agent:${agentId}`,
                  body.message.trim(),
                  create,
                  JSON.stringify([agentId, platform, channelId, connection?.id])
                );
          invalidateSessionSnapshots();
          sendJson(res, 200, { ok: true, sessionId: result.sessionId });
          return;
        }
        const selectedAgentId = body.agentId
          ? String(body.agentId)
          : body.secret === true
            ? undefined
            : project?.defaultAgentId;
        const execution = webProjects.execution(project?.id, selectedAgentId);
        const workspace = await resolveWorkspace(
          selectedAgentId ? execution?.workspaceId : body.workspaceId
        );
        const snapshot = { workspaceId: workspace.id, workspacePath: workspace.path };
        const newAppId = createWebSession({
          executionOrigin: body.executionOrigin as 'manual' | 'automation' | undefined,
          parentAppSessionId: body.parentAppSessionId as string | undefined,
          secret: body.secret === true,
          title: body.secret === true ? 'シークレット' : undefined,
          projectId: project?.id,
          selectedAgentId,
          selectedAgentConfig: execution?.team ? execution : undefined,
          ...snapshot,
        });
        console.log(
          `[web-chat] Created new web session ${newAppId}${project ? ` in Project ${project.id}` : ''}`
        );
        invalidateSessionSnapshots();
        sendJson(res, 200, { ok: true, sessionId: newAppId });
      } catch (error) {
        const status =
          error instanceof WebProjectError || error instanceof ConversationError
            ? error.status
            : 400;
        sendJson(res, status, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }

    // POST /api/sessions/:id/resume — 既存セッションの内容を引き継いだ新 Web セッションを作る
    if (url.match(/^\/api\/sessions\/[^/]+\/resume$/) && req.method === 'POST') {
      const sourceId = decodeURIComponent(url.replace('/api/sessions/', '').replace('/resume', ''));
      const sourceEntry = getSessionEntry(sourceId);
      const providerSid = sourceEntry?.agent?.providerSessionId;

      const newAppId = createWebSession({
        title: sourceEntry?.title ? `${sourceEntry.title} (resumed)` : '',
        resumedFromSessionId: sourceId,
        projectId: sourceEntry?.projectId,
        selectedAgentId: sourceEntry?.selectedAgentId,
        workspaceId: sourceEntry?.workspaceId,
        workspacePath: sourceEntry?.workspacePath,
      });
      if (providerSid) {
        setSession(webContextKey(newAppId), providerSid);
      }
      console.log(`[web-chat] Resumed session ${sourceId} into new web session ${newAppId}`);
      invalidateSessionSnapshots();
      sendJson(res, 200, { ok: true, sessionId: newAppId, sourceId });
      return;
    }

    // POST /api/sessions/:id/{discord,slack}-continue — 元の会話へ投稿する
    if (url.match(/^\/api\/sessions\/[^/]+\/(discord|slack)-continue$/) && req.method === 'POST') {
      const sourceId = decodeURIComponent(
        url.replace('/api/sessions/', '').replace(/\/(discord|slack)-continue$/, '')
      );
      const sourceEntry = getSessionEntry(sourceId);
      const platform = url.endsWith('/slack-continue') ? 'slack' : 'discord';
      if (!sourceEntry || sourceEntry.platform !== platform) {
        sendJson(res, 404, {
          error: `${platform === 'discord' ? 'Discord' : 'Slack'}セッションが見つかりません`,
        });
        return;
      }
      const bridge =
        platform === 'discord'
          ? options.discordRemoteInputRef?.current
          : options.slackRemoteInputRef?.current;
      if (!bridge) {
        sendJson(res, 503, {
          error: `${platform === 'discord' ? 'Discord' : 'Slack'}が起動していません`,
        });
        return;
      }
      try {
        const body = await readBody(req);
        const message = String(body.message || '').trim();
        const attachments = body.attachments ?? [];
        if (
          !Array.isArray(attachments) ||
          attachments.length > 10 ||
          attachments.some(
            (path) =>
              typeof path !== 'string' ||
              !isRealFileWithin(join(workdir, 'tmp', 'web-uploads'), path)
          )
        ) {
          sendJson(res, 400, { error: '添付はアップロード済みファイルを10件まで指定してください' });
          return;
        }
        if (!message && !attachments.length) {
          sendJson(res, 400, { error: 'メッセージまたはファイルを指定してください' });
          return;
        }
        const result = await bridge.continueSession({
          appSessionId: sourceId,
          message,
          ...(attachments.length ? { attachments } : {}),
        });
        invalidateSessionSnapshots();
        sendJson(res, 200, { ok: true, ...result });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const status = message.includes('処理中') ? 409 : 500;
        sendJson(res, status, { error: message });
      }
      return;
    }

    // GET /api/sessions/:id/timeout — 現在のタイムアウト状態を取得
    // UI のサイドバー初期表示で polling せずに済むよう公開する。レスポンスは
    // {active, timeoutAt, maxTimeoutAt, remainingMs, timeoutMs} (TimeoutState 準拠)。
    if (url.match(/^\/api\/sessions\/[^/]+\/timeout$/) && req.method === 'GET') {
      const targetId = decodeURIComponent(
        url.replace('/api/sessions/', '').replace('/timeout', '')
      );
      const entry = getSessionEntry(targetId);
      if (!entry?.contextKey || !agentRunner.getTimeoutState) {
        sendJson(res, 200, { active: false });
        return;
      }
      const state = agentRunner.getTimeoutState(entry.contextKey);
      sendJson(res, 200, state);
      return;
    }

    // POST /api/sessions/:id/timeout/extend — 現在のリクエストのタイムアウトを延長
    // body: { additionalMs?: number }
    //   - 省略時は **残り時間を加算** (= 結果として残り時間が 2 倍になる)
    //   - 数値を渡せばそのミリ秒分加算 (上限内で)
    // 成功時 200, 進行中リクエスト無し 404, 上限超過 409, ランナー未サポート 501。
    if (url.match(/^\/api\/sessions\/[^/]+\/timeout\/extend$/) && req.method === 'POST') {
      const targetId = decodeURIComponent(
        url.replace('/api/sessions/', '').replace('/timeout/extend', '')
      );
      const entry = getSessionEntry(targetId);
      if (!entry?.contextKey) {
        sendJson(res, 404, { error: 'session not found' });
        return;
      }
      if (!agentRunner.extendTimeout) {
        sendJson(res, 501, { error: 'unsupported', reason: 'runner does not support extend' });
        return;
      }
      const body = await readBody(req);
      const rawAdditional = Number(body.additionalMs);
      // additionalMs が正の数なら指定値、そうでなければ undefined を渡して
      // runner 側の「残り時間を加算 = 2 倍」のデフォルト挙動に任せる
      const additionalMs =
        Number.isFinite(rawAdditional) && rawAdditional > 0 ? rawAdditional : undefined;
      const result = agentRunner.extendTimeout(entry.contextKey, additionalMs);
      if (result.ok) {
        // events-emitter に extended を流す (xangi-pets 等の consumer が拾えるよう)
        const platform =
          entry.platform === 'web' || entry.platform === 'discord' || entry.platform === 'slack'
            ? entry.platform
            : 'web';
        events.timeoutExtended({
          threadId: threadIdFor(platform, targetId),
          turnId: turnIdFor(platform, `extend-${Date.now()}`),
          threadLabel: entry.title || targetId,
          platform,
          timeoutAt: result.timeoutAt!,
          maxTimeoutAt: result.maxTimeoutAt!,
          timeoutMs: result.timeoutMs!,
          remainingMs: result.remainingMs!,
        });
        invalidateSessionSnapshots();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            sessionId: targetId,
            timeoutAt: result.timeoutAt,
            remainingMs: result.remainingMs,
            timeoutMs: result.timeoutMs,
            maxTimeoutAt: result.maxTimeoutAt,
          })
        );
        console.log(
          `[web-chat] Timeout extended by ${additionalMs}ms for session ${targetId} ` +
            `(platform=${entry.platform}, timeoutAt=${new Date(result.timeoutAt!).toISOString()})`
        );
        return;
      }
      if (result.reason === 'max_timeout_exceeded') {
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: 'max_timeout_exceeded',
            maxTimeoutAt: result.maxTimeoutAt,
          })
        );
        return;
      }
      // no_active_request その他
      sendJson(res, 404, { error: result.reason || 'no_active_request' });
      return;
    }

    // POST /api/sessions/:id/stop — ランナーだけ停止（セッションは残す）
    // Web/Discord/Slack 共通。entry.contextKey をそのまま runner pool のキーとして使う。
    if (url.match(/^\/api\/sessions\/[^/]+\/stop$/) && req.method === 'POST') {
      const targetId = decodeURIComponent(url.replace('/api/sessions/', '').replace('/stop', ''));
      const entry = getSessionEntry(targetId);
      stopWebStreams.get(targetId)?.();
      conversationService?.cancel(targetId);
      let stopped = false;
      if (entry?.contextKey) {
        // 進行中の処理があれば cancel、その上で runner プロセスを破棄
        const managedProcessStopped = await processManager.stopAndWait(entry.contextKey);
        if (!managedProcessStopped) agentRunner.cancel?.(entry.contextKey);
        stopped = Boolean(agentRunner.destroy?.(entry.contextKey));
        stopped = managedProcessStopped || stopped;
      }
      busySessions.delete(targetId);
      console.log(
        `[web-chat] Stopped runner for session ${targetId} ` +
          `(platform=${entry?.platform}, stopped=${stopped})`
      );
      invalidateSessionSnapshots();
      sendJson(res, 200, { ok: true, stopped });
      return;
    }

    // Complete the caller's snapshot of waiting sessions without stopping new turns.
    if (url === '/api/sessions/close-waiting' && req.method === 'POST') {
      const body = await readBody(req);
      if (!Array.isArray(body.ids) || body.ids.some((id) => typeof id !== 'string' || !id)) {
        sendJson(res, 400, { error: 'ids must be an array of non-empty session IDs' });
        return;
      }
      const uniqueIds = [...new Set(body.ids as string[])];
      const remoteIds = uniqueIds.filter((id) => connectionSessionRef(id));
      const results: Array<{ id: string; status: string }> = remoteIds.length
        ? await closeConnectionWaiting(remoteIds)
        : [];
      const targets: Parameters<typeof closeSessions>[0][number][] = [];
      // No awaits between rechecking activity and closing: a new turn cannot interleave.
      for (const id of uniqueIds.filter((id) => !connectionSessionRef(id))) {
        const entry = getSessionEntry(id);
        if (!entry) {
          results.push({ id, status: 'not_found' });
          continue;
        }
        if (getSessionLifecycle(id) === 'closed') {
          results.push({ id, status: 'already_closed' });
          continue;
        }
        const current = getActiveSessionId(entry.contextKey) === id;
        const threadId = current ? sessionThreadId(entry) : null;
        if (
          entry.scope === 'scheduler' ||
          busySessions.has(id) ||
          conversationBusy(entry.contextKey) ||
          (current &&
            (options.platformTurnBusy?.(entry.contextKey) ||
              (threadId && getActivity(threadId)?.active)))
        ) {
          results.push({ id, status: 'running' });
          continue;
        }
        try {
          if (current) agentRunner.destroy?.(entry.contextKey);
          targets.push({ id, reason: entry.platform === 'web' ? 'web' : 'monitor' });
          results.push({ id, status: 'closed' });
        } catch {
          results.push({ id, status: 'failed' });
        }
      }
      closeSessions(targets);
      sendJson(res, 200, { results });
      return;
    }

    // Reopen in place; unlike /resume this never forks or invokes a model.
    const reopenSessionMatch = url.match(/^\/api\/sessions\/([^/]+)\/reopen$/);
    if (reopenSessionMatch && req.method === 'POST') {
      const result = reopenSession(decodeURIComponent(reopenSessionMatch[1]));
      if (result !== 'opened') {
        const errors = {
          not_found: 'session not found',
          conflict: '同じ会話先で別のセッションが作業中です。先にそのセッションを完了してください',
          unsupported: 'スケジュール実行の履歴は作業中へ戻せません',
        };
        sendJson(res, result === 'not_found' ? 404 : 409, { error: errors[result] });
        return;
      }
      invalidateSessionSnapshots();
      sendJson(res, 200, { ok: true, lifecycle: 'open' });
      return;
    }

    // POST /api/sessions/:id/close — 履歴を残してSessionを終了
    const closeSessionMatch = url.match(/^\/api\/sessions\/([^/]+)\/close$/);
    if (closeSessionMatch && req.method === 'POST') {
      const targetId = decodeURIComponent(closeSessionMatch[1]);
      const entry = getSessionEntry(targetId);
      if (!entry) {
        sendJson(res, 404, { error: 'session not found' });
        return;
      }
      const body = await readBody(req);
      const force = body.force === true;
      const current = getActiveSessionId(entry.contextKey) === targetId;
      const threadId = current ? sessionThreadId(entry) : null;
      const running =
        busySessions.has(targetId) ||
        conversationBusy(entry.contextKey) ||
        (entry.scope === 'scheduler' && getSessionLifecycle(targetId) === 'open') ||
        (current &&
          (options.platformTurnBusy?.(entry.contextKey) ||
            (threadId && getActivity(threadId)?.active)));
      if (running && !force) {
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({ error: '実行中のSessionです。中断して完了するには確認が必要です' })
        );
        return;
      }
      conversationService?.cancel(targetId);
      legacyChatTurns.get(targetId)?.abort(new Error('Request cancelled by user'));
      if (current) {
        agentRunner.cancel?.(entry.contextKey);
        agentRunner.destroy?.(entry.contextKey);
      }
      if (!legacyChatTurns.has(targetId)) busySessions.delete(targetId);
      closeSession(targetId, entry.platform === 'web' ? 'web' : 'monitor');
      // closeSession already notifies the session snapshot subscribers.
      sendJson(res, 200, { ok: true, lifecycle: 'closed' });
      return;
    }

    // DELETE /api/sessions/:id — セッションと履歴を完全削除
    if (
      url.startsWith('/api/sessions/') &&
      !url.includes('/resume') &&
      !url.includes('/stop') &&
      !url.includes('/messages/') &&
      req.method === 'DELETE'
    ) {
      const targetId = decodeURIComponent(url.replace('/api/sessions/', ''));
      if (!isValidTranscriptSessionId(targetId)) {
        sendJson(res, 400, { error: 'invalid session id' });
        return;
      }
      const entry = getSessionEntry(targetId);
      // ランナーも破棄（web セッションの場合のみ）
      try {
        conversationService?.forget(targetId);
        forgetLinkedConversation(join(dataDir, 'conversation-creations'), targetId);
      } catch (error) {
        sendJson(res, error instanceof ConversationError ? error.status : 500, {
          error: error instanceof Error ? error.message : '受付記録を削除できません',
        });
        return;
      }
      if (entry?.platform === 'web') {
        agentRunner.destroy?.(webContextKey(targetId));
      }
      removeSession(targetId);
      busySessions.delete(targetId);
      deleteSessionTranscript(workdir, targetId);

      console.log(`[web-chat] Deleted session ${targetId}`);
      invalidateSessionSnapshots();
      sendJson(res, 200, { ok: true });
      return;
    }

    // POST /api/upload — ファイルアップロード
    if (url === '/api/upload' && req.method === 'POST') {
      try {
        const uploadDir = join(workdir, 'tmp', 'web-uploads');
        mkdirSync(uploadDir, { recursive: true });
        const maxBytes = uploadMaxBytes();
        const declaredBytes = Number(req.headers['content-length']);
        if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
          sendJson(res, 413, { error: 'Upload too large', maxBytes });
          req.resume();
          return;
        }

        const chunks: Buffer[] = [];
        let receivedBytes = 0;
        for await (const chunk of req) {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          receivedBytes += buffer.length;
          if (receivedBytes > maxBytes) {
            sendJson(res, 413, { error: 'Upload too large', maxBytes });
            req.resume();
            return;
          }
          chunks.push(buffer);
        }
        const body = Buffer.concat(chunks);

        const contentType = req.headers['content-type'] || '';
        const boundaryMatch = /(?:^|;)\s*boundary=(?:"([^"\r\n]+)"|([^;\s\r\n]+))/i.exec(
          contentType
        );
        const boundaryValue = boundaryMatch?.[1] ?? boundaryMatch?.[2];
        if (!boundaryValue || boundaryValue.length > 70) {
          sendJson(res, 400, { error: 'Invalid boundary in content-type' });
          return;
        }
        const encoded = body.toString('binary');
        const escapedBoundary = boundaryValue.replace(
          /[.*+?^${}()|[\]\\]/g,
          (character) => '\\' + character
        );
        const delimiters = [
          ...encoded.matchAll(
            new RegExp('(?:^|\\r\\n)--' + escapedBoundary + '(--)?(?:\\r\\n|$)', 'g')
          ),
        ];
        if (
          delimiters.length < 2 ||
          !delimiters.at(-1)?.[1] ||
          delimiters.slice(0, -1).some((m) => m[1])
        ) {
          sendJson(res, 400, { error: 'Invalid multipart delimiters' });
          return;
        }
        const parts = delimiters
          .slice(0, -1)
          .map(
            (delimiter, index) =>
              encoded.slice(delimiter.index! + delimiter[0].length, delimiters[index + 1].index) +
              '\r\n'
          );

        const files: { name: string; path: string }[] = [];
        const rejected: { name: string; reason: string }[] = [];
        for (const part of parts) {
          const headerEnd = part.indexOf('\r\n\r\n');
          if (headerEnd === -1) continue;
          const headers = part.slice(0, headerEnd);
          const filenameMatch = headers.match(/filename="([^"]+)"/);
          if (!filenameMatch) continue;

          // filename はここまで body.toString('binary') の 1 バイト=1 文字
          // 表現になっているので、UTF-8 として再デコードしないと日本語名が化ける。
          const filename = Buffer.from(filenameMatch[1], 'binary').toString('utf8');
          const ext = extname(filename).toLowerCase();

          if (uploadAllowedExts.length > 0 && !uploadAllowedExts.includes(ext)) {
            rejected.push({
              name: filename,
              reason: `Extension ${ext || '(none)'} not in WEB_CHAT_UPLOAD_ACCEPT allowlist`,
            });
            continue;
          }

          const safeName = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`;
          const filePath = join(uploadDir, safeName);

          const dataStart = headerEnd + 4;
          const dataEnd = part.length - 2;
          const fileData = Buffer.from(part.slice(dataStart, dataEnd), 'binary');
          writeFileSync(filePath, fileData);

          files.push({ name: filename, path: filePath });
        }

        if (files.length === 0 && rejected.length > 0) {
          sendJson(res, 400, { error: 'All files rejected', rejected });
          return;
        }

        sendJson(res, 200, { files, rejected });
      } catch (err) {
        console.error('[web-chat] Upload error:', err);
        sendJson(res, 500, { error: 'Upload failed' });
      }
      return;
    }

    if (url.startsWith('/api/files/') && (req.method === 'GET' || req.method === 'HEAD')) {
      const filename = decodeURIComponent(url.replace('/api/files/', ''));
      const uploadDir = join(workdir, 'tmp', 'web-uploads');
      const filePath = join(uploadDir, filename);
      if (
        !existsSync(filePath) ||
        filename.includes('..') ||
        !isRealFileWithin(uploadDir, filePath)
      ) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      serveDownload(req, res, filePath);
      return;
    }

    if (
      url.startsWith('/api/artifact-preview') &&
      (req.method === 'GET' || req.method === 'HEAD')
    ) {
      let requestedFile;
      try {
        requestedFile = await resolveRequestedWorkspaceFile(rawUrl);
      } catch (error) {
        res.writeHead(error instanceof WebProjectError ? error.status : 404);
        res.end(error instanceof Error ? error.message : 'Workspace not found');
        return;
      }
      const { filePath, workspace: selectedWorkspace } = requestedFile;
      const extension = extname(filePath).toLowerCase();
      if (
        !existsSync(filePath) ||
        (extension !== '.html' && extension !== '.htm') ||
        (!isRealFileWithin(selectedWorkspace.path, filePath) &&
          !isRealFileWithin(join(dataDir, 'media', 'attachments'), filePath))
      ) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      if (downloadAllowedExts.length > 0 && !downloadAllowedExts.includes(extension)) {
        sendJson(res, 403, {
          error: 'Forbidden',
          reason: `Extension ${extension} not in WEB_CHAT_DOWNLOAD_ACCEPT allowlist`,
        });
        return;
      }
      serveFile(req, res, filePath, 'text/html; charset=utf-8', undefined, {
        'Cache-Control': 'no-store',
        'Content-Security-Policy': [
          'sandbox allow-scripts allow-forms',
          "default-src 'none'",
          "script-src 'unsafe-inline'",
          "style-src 'unsafe-inline'",
          'img-src data: blob:',
          'font-src data:',
          'media-src data: blob:',
          "connect-src 'none'",
          "form-action 'none'",
          "base-uri 'none'",
          "frame-ancestors 'self'",
        ].join('; '),
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Referrer-Policy': 'no-referrer',
      });
      return;
    }

    if (url === '/api/session-attachment' && (req.method === 'GET' || req.method === 'HEAD')) {
      try {
        const params = new URL(rawUrl, 'http://localhost').searchParams;
        const sessionId = params.get('sessionId') || '';
        const entry = getSessionEntry(sessionId);
        if (!entry) throw new AttachmentError('会話が見つかりません。', 404);
        const messages = readSessionMessages(workdir, sessionId);
        const roots = [
          entry.workspacePath || workdir,
          webUploadDir,
          join(dataDir, 'media', 'attachments'),
        ];
        const declared = [
          ...new Set([
            ...attachmentPaths(messages),
            ...messages
              .filter((message) => message.role === 'user' && typeof message.content === 'string')
              .flatMap(
                (message) =>
                  parseDisplayedUserAttachments(message.content as string, roots).attachments
              ),
          ]),
        ];
        const mode = params.get('mode') || 'info';
        if (mode === 'list') {
          sendJson(res, 200, { paths: declared });
          return;
        }
        const source = await documentAttachments.source(
          sessionId,
          params.get('path') || '',
          declared,
          entry.workspacePath || workdir,
          downloadAllowedExts,
          mode === 'download'
        );
        if (mode === 'download') {
          serveFile(
            req,
            res,
            source.file,
            'application/octet-stream',
            `attachment; filename*=UTF-8''${encodeURIComponent(source.name)}`
          );
        } else if (mode === 'info') {
          sendJson(res, 200, {
            name: source.name,
            size: source.size,
            ...(await documentAttachments.info(source.file, source.dir)),
          });
        } else if (mode === 'page') {
          const file = await documentAttachments.page(
            source.file,
            source.dir,
            Number(params.get('page') || '1')
          );
          serveFile(req, res, file, 'image/png');
        } else if (mode === 'raw') {
          const info = await documentAttachments.info(source.file, source.dir);
          if (!['image', 'audio', 'video', 'html'].includes(info.kind))
            throw new AttachmentError('この形式は直接表示できません。');
          serveFile(
            req,
            res,
            source.file,
            FILE_MIME_TYPES[extname(source.file)] || 'application/octet-stream',
            undefined,
            {
              'Content-Security-Policy':
                "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'",
              'Cross-Origin-Resource-Policy': 'same-origin',
              'Referrer-Policy': 'no-referrer',
            }
          );
        } else throw new AttachmentError('不明な添付操作です。');
      } catch (error) {
        sendJson(res, error instanceof AttachmentError ? error.status : 500, {
          error:
            error instanceof AttachmentError ? error.message : '添付ファイルの取得に失敗しました。',
        });
      }
      return;
    }

    if (url.startsWith('/api/workspace-file') && (req.method === 'GET' || req.method === 'HEAD')) {
      let requestedFile;
      try {
        requestedFile = await resolveRequestedWorkspaceFile(rawUrl);
      } catch (error) {
        res.writeHead(error instanceof WebProjectError ? error.status : 404);
        res.end(error instanceof Error ? error.message : 'Workspace not found');
        return;
      }
      const { filePath, workspace: selectedWorkspace } = requestedFile;
      if (!existsSync(filePath)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      if (
        !isRealFileWithin(selectedWorkspace.path, filePath) &&
        !isRealFileWithin(join(dataDir, 'media', 'attachments'), filePath)
      ) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      const ext = extname(filePath).toLowerCase();
      // WEB_CHAT_DOWNLOAD_ACCEPT で許可拡張子が絞られているならチェック
      if (downloadAllowedExts.length > 0 && !downloadAllowedExts.includes(ext)) {
        sendJson(res, 403, {
          error: 'Forbidden',
          reason: `Extension ${ext || '(none)'} not in WEB_CHAT_DOWNLOAD_ACCEPT allowlist`,
        });
        return;
      }
      serveDownload(req, res, filePath, true);
      return;
    }

    const questionRoute = url.match(/^\/api\/user-input\/([a-zA-Z0-9_-]+)$/);
    if (questionRoute && (req.method === 'GET' || req.method === 'POST')) {
      res.removeHeader('Access-Control-Allow-Origin');
      if (!acceptsSameHostMutation(req)) {
        sendJson(res, 403, { error: 'cross-origin answers are not allowed' });
        return;
      }
      const sessionId = questionRoute[1];
      const entry = getSessionEntry(sessionId);
      if (!entry || !['web', 'discord', 'slack'].includes(entry.platform)) {
        sendJson(res, 404, { error: 'Session not found' });
        return;
      }
      const scope = `web:${sessionId}`;
      if (req.method === 'GET')
        sendJson(
          res,
          200,
          { questions: listUserInputs(scope, 'web') },
          { 'Cache-Control': 'no-store' }
        );
      else {
        try {
          const body = await readBody(req);
          answerUserInput(String(body.id), scope, 'web', body.answer);
          sendJson(res, 200, { ok: true });
        } catch (error) {
          sendJson(res, 409, { error: error instanceof Error ? error.message : 'Invalid answer' });
        }
      }
      return;
    }

    // POST /api/chat — メッセージ送信（SSE）
    // body: { appSessionId?: string, message: string }
    if (url === '/api/chat' && req.method === 'POST') {
      const requestReceivedAt = Date.now();
      try {
        const body = await readBody(req);
        if (
          !connectionApi &&
          (await proxyConnectionSession(req, res, String(body.appSessionId || ''), body))
        )
          return;
        const message = (body.message || '').toString();

        if (!message.trim()) {
          sendJson(res, 400, { error: 'message is required' });
          return;
        }

        // appSessionId 解決
        let appSessionId: string = (body.appSessionId || '').toString().trim();
        if (!appSessionId) {
          // 後方互換: 最後に更新された web セッションを使う、なければ新規作成
          const latestWeb = listAllSessions().find(
            (s) => s.platform === 'web' && !isSecretSession(s.id)
          );
          if (latestWeb?.id) {
            appSessionId = latestWeb.id;
          } else {
            const snapshot = await snapshotForProject(undefined);
            appSessionId = createWebSession(snapshot);
          }
        }

        // entry 確認 / web 以外への送信は弾く
        const entry = getSessionEntry(appSessionId);
        if (!entry) {
          sendJson(res, 404, { error: `Session ${appSessionId} not found` });
          return;
        }
        if (entry.platform !== 'web') {
          res.writeHead(409, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              error: `Session ${appSessionId} is not a web session (platform: ${entry.platform}). Use the resume endpoint to fork it.`,
            })
          );
          return;
        }
        if (getSessionLifecycle(appSessionId) === 'closed') {
          sendJson(res, 409, { error: 'Session is closed' });
          return;
        }

        const privacyCommand = parseSecretCommand(message);
        if (privacyCommand && !busySessions.has(appSessionId)) {
          let targetId = appSessionId;
          if (
            privacyCommand !== 'status' &&
            (privacyCommand === 'on') !== isSecretSession(appSessionId)
          ) {
            if (isSecretSession(appSessionId)) closeSession(appSessionId);
            targetId = createWebSession({
              secret: privacyCommand === 'on',
              title: privacyCommand === 'on' ? 'シークレット' : '',
              workspaceId: entry.workspaceId,
              workspacePath: entry.workspacePath,
              projectId: entry.projectId,
              selectedAgentId: entry.selectedAgentId,
              selectedAgentConfig: entry.selectedAgentConfig,
            });
          }
          const result = isSecretSession(targetId)
            ? SECRET_NOTICE
            : 'シークレットモードはOFFです。';
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
          res.write(
            `event: secret\ndata: ${JSON.stringify({ appSessionId: targetId, secret: isSecretSession(targetId) })}\n\n`
          );
          res.write(`event: done\ndata: ${JSON.stringify({ result, appSessionId: targetId })}\n\n`);
          res.end();
          invalidateSessionSnapshots();
          return;
        }

        // 並行送信ロック
        if (busySessions.has(appSessionId) || conversationBusy(entry.contextKey)) {
          sendJson(res, 409, { error: 'Session is busy' });
          return;
        }
        busySessions.add(appSessionId);
        const turnController = new AbortController();
        legacyChatTurns.set(appSessionId, turnController);

        try {
          const ctxKey = webContextKey(appSessionId);
          // 安全網: contextKey と active が紐付いていることを保証
          ensureSession(ctxKey, { platform: 'web' });
          const sessionId = getSession(ctxKey);
          const project = webProjects.execution(
            entry.projectId,
            entry.selectedAgentId,
            entry.selectedAgentConfig
          );
          const sessionWorkspace = await resolveSessionWorkspace(appSessionId);
          if (turnController.signal.aborted) {
            sendJson(res, 409, { error: 'Session was closed' });
            return;
          }
          const backendDefault = projectBackendDefault(project);
          const resolvedBackend = options.resolver?.resolve(ctxKey, backendDefault);
          const providerBackendChanged = Boolean(
            sessionId &&
            entry.agent?.backend &&
            resolvedBackend &&
            entry.agent.backend !== resolvedBackend.backend
          );

          // provider セッションが無い初回、または Project 移動で backend が変わった時は
          // 直近履歴を先読みする。backend 変更時は通常の先読み設定が無効でも会話を引き継ぐ。
          // 新規 Web セッションは空履歴ブロックを入れ、初期確認目的の
          // web_history 二重実行を避ける。
          let historyContext = '';
          const resumeSourceId = entry.resumedFromSessionId;
          const hasExplicitResumeHistory = Boolean(resumeSourceId);
          const shouldPrefetchFirstTurn =
            providerBackendChanged || (historyPrefetch.enabled && !sessionId);
          if (
            !isSecretSession(appSessionId) &&
            (hasExplicitResumeHistory || shouldPrefetchFirstTurn)
          ) {
            const pastMessages = readSessionMessagesTail(
              workdir,
              resumeSourceId || appSessionId,
              historyPrefetch.count
            );
            const sourcePlatform = resumeSourceId
              ? getSessionEntry(resumeSourceId)?.platform
              : undefined;
            const historyPlatform =
              sourcePlatform === 'discord'
                ? 'Discord'
                : sourcePlatform === 'slack'
                  ? 'Slack'
                  : 'Web';
            const recent = pastMessages.slice(-historyPrefetch.count);
            const entries = recent.map((m, index) => {
              const content =
                typeof m.content === 'object'
                  ? ((m.content as Record<string, unknown>).result as string) || ''
                  : String(m.content);
              return {
                timestamp: new Date(m.createdAt),
                id: m.id || `web-history-${index}`,
                author: m.role === 'user' ? 'ユーザー' : 'AI',
                content: stripPromptMetadata(content),
              };
            });
            historyContext = `${buildPrefetchedHistoryBlock(historyPlatform, entries)}\n\n`;
          }

          let prompt = `[プラットフォーム: Web]\n${prependWebProjectPrompt(
            project,
            `${historyContext}${message}`
          )}`;
          const replySuggestionsEnabled = loadReplySuggestionsEnabled(
            replySuggestions.replySuggestions
          );
          if (replySuggestionsEnabled) {
            prompt = appendReplySuggestionInstruction(
              prompt,
              replySuggestions.replySuggestionCount
            );
          }

          if (!isSecretSession(appSessionId))
            console.log(`[web-chat] Message (session ${appSessionId}): ${message.slice(0, 100)}`);

          const threadId = threadIdFor('web', appSessionId);
          const turnId = turnIdFor('web', `${Date.now()}`);
          const sessionTitle = getSessionEntry(appSessionId)?.title;
          const threadLabel = sessionTitle || 'Browser session';
          const eventCtx = {
            threadId,
            turnId,
            threadLabel,
            platform: 'web' as const,
            userText: message,
            isShutdownInterrupted: () => unregisterStreamFinalizer.isFinalized(),
          };
          const latency = new TurnLatencyRecorder({
            platform: 'web',
            turnId,
            threadId,
            configuredBackend: resolvedBackend?.backend,
            configuredModel: resolvedBackend?.model,
            firstTurn: !sessionId,
            receivedAt: requestReceivedAt,
            workdir: sessionWorkspace.path,
          });

          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
          });
          res.flushHeaders();
          latency.markInitialReply();

          const sendSSE = (event: string, data: unknown) => {
            if (turnController.signal.aborted) return;
            res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
          };

          let lastStreamText = '';
          const saveStoppedResponse = () => {
            const partialText = stripReplySuggestionMarkup(lastStreamText).trimEnd();
            const text = partialText ? `${partialText}\n\n🛑 停止しました` : '🛑 停止しました';
            ensureVisibleAssistantResponse(workdir, appSessionId, undefined, text);
            invalidateSessionSnapshots();
          };
          stopWebStreams.set(appSessionId, saveStoppedResponse);
          const unregisterStreamFinalizer = registerStreamFinalizer(() => {
            const note = '⏸ プロセス再起動により中断されました';
            const partialText = stripReplySuggestionMarkup(lastStreamText).trimEnd();
            const interruptedText = partialText ? `${partialText}\n\n${note}` : note;
            const stored = ensureVisibleAssistantResponse(
              workdir,
              appSessionId,
              undefined,
              interruptedText
            );
            const storedResult =
              stored && typeof stored.content === 'object'
                ? (stored.content as Record<string, unknown>).result
                : undefined;
            const responseText =
              typeof storedResult === 'string' && storedResult ? storedResult : interruptedText;

            invalidateSessionSnapshots();
            sendSSE('text', { fullText: responseText });
            sendSSE('done', {
              response: responseText,
              replySuggestions: [],
              sessionId: appSessionId,
              assistantMessageId: stored?.id,
            });
          });

          // ランナーから timeout 状態を chat SSE に流す。
          // PersistentRunner / RunnerManager は EventEmitter で
          // timeout-started / timeout-extended / timeout-cleared を emit するので、
          // ctxKey (= channelId) で filter してフロントに渡す。
          // Local LLM 等の非 EventEmitter ランナーは on が無いので no-op。
          const runnerEmitter =
            typeof (agentRunner as unknown as { on?: unknown }).on === 'function'
              ? (agentRunner as unknown as {
                  on: (e: string, l: (p: unknown) => void) => void;
                  off: (e: string, l: (p: unknown) => void) => void;
                })
              : null;
          const timeoutListeners: Array<{ event: string; handler: (p: unknown) => void }> = [];
          if (runnerEmitter) {
            const makeHandler = (sseEvent: 'timeout' | 'timeout_cleared') => (payload: unknown) => {
              const p = payload as {
                channelId?: string;
                timeoutAt?: number;
                maxTimeoutAt?: number;
                timeoutMs?: number;
                remainingMs?: number;
              };
              if (p.channelId !== ctxKey) return;
              if (sseEvent === 'timeout_cleared') {
                sendSSE('timeout_cleared', { sessionId: appSessionId });
              } else {
                sendSSE('timeout', {
                  sessionId: appSessionId,
                  timeoutAt: p.timeoutAt,
                  maxTimeoutAt: p.maxTimeoutAt,
                  timeoutMs: p.timeoutMs,
                  remainingMs: p.remainingMs,
                });
              }
            };
            const startedHandler = makeHandler('timeout');
            const extendedHandler = makeHandler('timeout');
            const clearedHandler = makeHandler('timeout_cleared');
            runnerEmitter.on('timeout-started', startedHandler);
            runnerEmitter.on('timeout-extended', extendedHandler);
            runnerEmitter.on('timeout-cleared', clearedHandler);
            timeoutListeners.push(
              { event: 'timeout-started', handler: startedHandler },
              { event: 'timeout-extended', handler: extendedHandler },
              { event: 'timeout-cleared', handler: clearedHandler }
            );
          }

          const startedAt = Date.now();
          let aiTitleStarted = false;
          const prefixTitle = truncateSessionTitle(message);
          const startTitleIfNeeded = () => {
            if (turnController.signal.aborted) return;
            if (aiTitleStarted || options.config?.sessionTitle.mode !== 'ai') return;
            const current = getSessionEntry(appSessionId);
            if (!current || current.title) return;
            aiTitleStarted = startAiSessionTitle({
              runner: agentRunner,
              appSessionId,
              userText: message,
              runOptions: {
                settingsChannelId: ctxKey,
                platform: 'web',
                defaultBackend: backendDefault?.backend,
                defaultModel: backendDefault?.model,
                defaultEffort: backendDefault?.effort,
                defaultLocalLlmMode: backendDefault?.localLlmMode,
                defaultLocalLlmReasoningEffort: backendDefault?.localLlmReasoningEffort,
                workdir: sessionWorkspace.path,
              },
              onTitle: (title) => {
                const latest = getSessionEntry(appSessionId);
                if (!latest || (latest.title && latest.title !== prefixTitle)) return;
                updateSessionTitle(appSessionId, title);
                invalidateSessionSnapshots();
              },
            });
          };
          try {
            latency.markAgentStart();
            const result = await runWithBubbleEvents(
              agentRunner,
              prompt,
              eventCtx,
              {
                onUserInput: (request, signal) =>
                  requestUserInput(`web:${appSessionId}`, 'web', request, signal, async () => {
                    sendSSE('question', { pending: true });
                  }),
                onBackendReady: () => {
                  latency.markBackendReady();
                  startTitleIfNeeded();
                },
                onText: (_chunk, fullText) => {
                  latency.markText();
                  startTitleIfNeeded();
                  lastStreamText = fullText;
                  sendSSE('text', { fullText: stripReplySuggestionMarkup(fullText) });
                },
                onToolUse: (toolName, toolInput) => {
                  latency.markActivity();
                  const inputSummary =
                    Object.keys(toolInput).length > 0
                      ? ` ${JSON.stringify(toolInput).slice(0, 100)}`
                      : '';
                  sendSSE('tool', { toolName, inputSummary });
                },
                onStatus: (status) => sendSSE('backend_status', { status }),
                onTraceEvent: (event) => latency.markTraceEvent(event),
                onComplete: (completedResult) => {
                  if (turnController.signal.aborted) return;
                  latency.markAgentComplete();
                  if (resumeSourceId) {
                    clearResumedFromSessionId(appSessionId);
                  }
                  setProviderSessionId(appSessionId, completedResult.sessionId);
                  setSession(ctxKey, completedResult.sessionId);
                  incrementMessageCount(appSessionId);

                  const e = getSessionEntry(appSessionId);
                  if (!e?.title) {
                    updateSessionTitle(appSessionId, truncateSessionTitle(message));
                  }
                  invalidateSessionSnapshots();
                },
                onError: (error) => {
                  sendSSE('error', { message: error.message });
                },
              },
              {
                signal: turnController.signal,
                sessionId,
                channelId: ctxKey,
                appSessionId,
                platform: 'web',
                promptSource: 'web-user',
                defaultBackend: backendDefault?.backend,
                defaultModel: backendDefault?.model,
                defaultEffort: backendDefault?.effort,
                defaultLocalLlmMode: backendDefault?.localLlmMode,
                defaultLocalLlmReasoningEffort: backendDefault?.localLlmReasoningEffort,
                workdir: sessionWorkspace.path,
                // Permission policy is fixed by the administrator, never request JSON.
              }
            );

            if (turnController.signal.aborted || unregisterStreamFinalizer.isFinalized()) {
              latency.finish('cancelled');
              return;
            }

            updateLatestMessageUsage(workdir, appSessionId, ['assistant'], {
              duration_ms: Math.max(1, Date.now() - startedAt),
              input_tokens: result.usage?.inputTokens,
              cached_input_tokens: result.usage?.cachedInputTokens,
              output_tokens: result.usage?.outputTokens,
            });
            if (!result.failed && result.attachments?.length) {
              attachLatestAssistantAttachments(workdir, appSessionId, result.attachments);
            }

            const msgs = readSessionMessages(workdir, appSessionId);
            const reversed = [...msgs].reverse();
            const lastAssistant = reversed.find((m) => m.role === 'assistant');
            const lastUser = reversed.find((m) => m.role === 'user');
            const usageObj =
              lastAssistant && typeof lastAssistant.content === 'object'
                ? (lastAssistant.content as Record<string, unknown>)
                : {};
            const usage = {
              num_turns: lastAssistant?.usage?.num_turns ?? usageObj.num_turns,
              duration_ms: lastAssistant?.usage?.duration_ms ?? usageObj.duration_ms,
              total_cost_usd: lastAssistant?.usage?.total_cost_usd ?? usageObj.total_cost_usd,
              input_tokens: lastAssistant?.usage?.input_tokens ?? usageObj.input_tokens,
              cached_input_tokens:
                lastAssistant?.usage?.cached_input_tokens ?? usageObj.cached_input_tokens,
              output_tokens: lastAssistant?.usage?.output_tokens ?? usageObj.output_tokens,
            };

            const extracted = sanitizeReplySuggestionOutput(
              result.result,
              replySuggestionsEnabled,
              replySuggestions.replySuggestionCount
            );
            if (replySuggestionsEnabled && extracted.suggestions.length === 0) {
              extracted.suggestions = fallbackReplySuggestions(
                replySuggestions.replySuggestionCount
              );
            }
            sendSSE('done', {
              response: extracted.text,
              replySuggestions: extracted.suggestions,
              sessionId: appSessionId,
              usage,
              userMessageId: lastUser?.id,
              assistantMessageId: lastAssistant?.id,
            });
            latency.finish('complete');
          } catch (err) {
            latency.markAgentComplete();
            if (turnController.signal.aborted || unregisterStreamFinalizer.isFinalized()) {
              latency.finish('cancelled');
              return;
            }
            const errorMsg = err instanceof Error ? err.message : String(err);
            sendSSE('error', { message: errorMsg });
            latency.finish(errorMsg === 'Request cancelled by user' ? 'cancelled' : 'error');
          } finally {
            if (stopWebStreams.get(appSessionId) === saveStoppedResponse)
              stopWebStreams.delete(appSessionId);
            unregisterStreamFinalizer();
            // timeout listener を必ず解除 (res.end 前のリーク防止)
            if (runnerEmitter) {
              for (const l of timeoutListeners) {
                runnerEmitter.off(l.event, l.handler);
              }
            }
            res.end();
          }
        } finally {
          legacyChatTurns.delete(appSessionId);
          busySessions.delete(appSessionId);
        }
      } catch (err) {
        console.error('[web-chat] Error:', err);
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
        }
        res.end(JSON.stringify({ error: 'Internal server error' }));
      }
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  };
  const server = createServer((req, res) => {
    if (
      connectionApi &&
      (req.headers[connectionApiHeader] !== connectionKey ||
        !(
          isConnectionSessionRoute((req.url || '/').split('?')[0]) ||
          (req.method && privateWorkChannelRoute(req.url || '/')?.method === req.method)
        ))
    ) {
      sendJson(res, 403, { error: 'Private connection API' });
      return;
    }
    void handleRequest(req, res).catch((error: unknown) => {
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) {
        res.end();
        return;
      }
      sendJson(res, error instanceof URIError ? 400 : 500, {
        error: error instanceof URIError ? 'Invalid URL encoding' : 'Internal server error',
      });
    });
  });

  const unsubscribeIndexActivity = subscribeActivity(() => sessionIndex.invalidate());
  server.on('close', unsubscribeIndexActivity);
  server.on('close', () => transcriptWatcher?.close());
  server.on('close', unsubscribeSessionChanges);
  server.on('close', unsubscribeReservations);
  server.on('close', unsubscribeConnectionMonitor);
  server.on('close', () => {
    if (sessionSnapshotRefresh) clearImmediate(sessionSnapshotRefresh);
  });
  server.on('close', () => conversationService?.close());
  server.on('close', () => clearInterval(parentWatch));

  attachExtensionWebSockets(server, resolveDevelopmentExtensionService, uiEnabled);

  if (options.initializeOnly) {
    if (process.env.XANGI_AGENT_CONNECTION_ID) {
      const stopMonitor = installAgentConnectionMonitorWorker(() => {
        sessionIndex.invalidate();
        return buildSessionsResponse({ all: true }).sessions.filter((row) =>
          Boolean(getSessionEntry(row.id))
        );
      });
      server.on('close', stopMonitor);
      if (connectionApi)
        server.listen(0, '127.0.0.1', () => {
          const address = server.address();
          if (address && typeof address === 'object')
            process.send?.({
              type: 'agent-connection-api-ready',
              port: address.port,
              key: connectionKey,
            });
        });
    }
    return server;
  }
  server.listen(port, host, () => {
    // 冒頭行も実際に到達できる URL に合わせる（specific IP bind なら localhost は誤誘導）。
    if (uiEnabled) {
      console.log(`[web-chat] Chat UI: ${primaryAccessUrl(port, host)}`);
    } else if (eventsServerEnabled) {
      console.log(`[xangi-events] Headless companion API: ${primaryAccessUrl(port, host)}`);
    } else {
      console.log(`[inter-instance-chat] HTTP API: ${primaryAccessUrl(port, host)}`);
    }
    // Tailscale が動いてれば LAN/Tailnet 経由のアクセス URL も出す（best-effort）。
    // host を loopback / 特定 IP に絞っている場合は到達できない経路を出さないよう、
    // resolveAccessUrls 側で表示範囲を host 種別に合わせる。
    resolveAccessUrls(port, host)
      .then((urls) => {
        if (uiEnabled) console.log(formatAccessUrls('web-chat', urls));
        // pull 型 events SSE の URL も併せて出す。consumer (pet 等) はこれに繋ぐ。
        if (eventsServerEnabled) {
          const eventsUrls = urls.map((u) => `${u}/api/events/stream`);
          console.log(formatAccessUrls('xangi-events (SSE)', eventsUrls));
        }
        if (interChatEnabled) {
          const interChatUrls = urls.map((u) => `${u}/api/inter-chat/ask`);
          console.log(formatAccessUrls('inter-instance-chat', interChatUrls));
        }
      })
      .catch(() => {
        // resolveAccessUrls 内で握り潰すが念のため
      });
  });
  return server;
}

// 単体テストから参照される
export const __test__ = {
  busySessions,
  webContextKey,
  isWebSession,
  isHeadlessCompanionRequest,
};

function isHeadlessCompanionRequest(method: string | undefined, url: string): boolean {
  if (url === '/health' && method === 'GET') return true;
  if (url === '/api/sessions' && method === 'GET') return true;
  if (isInboxPath(url) && method === 'POST') return true;
  return false;
}
