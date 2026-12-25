import { accountStatus } from './account-identity.js';
import { withAccount, selectedAccount } from './backend-accounts.js';
import {
  changeChannelAgent,
  channelAgent,
  saveChannelAgentSettings,
  resolveAgentBackend,
  listSelectableAgents,
} from './agent-selection.js';
import { getActiveSessionId, getSessionEntry } from './sessions.js';
import { formatModelExecution, latestModelExecution } from './model-execution-display.js';
import type { AgentRunner } from './agent-runner.js';
import type { AgentBackend, Config, DiscordCompletionNotifyMode, EffortLevel } from './config.js';
import type { BackendResolver, ChannelOverride, LocalLlmMode } from './backend-resolver.js';
import {
  getChannelAutoReplyWithParent,
  getChannelCompletionNotifyMode,
  getChannelThreadMode,
  getSlackChannelThreadMode,
  getReplySuggestionsEnabled,
  getSlackChannelAutoReply,
  loadSettings,
  saveSettings,
} from './settings.js';
import {
  getSupportedEffortLevels,
  getSupportedEffortLevelsForModel,
  hasUsableModelForEffort,
  supportsEffort,
} from './backend-effort.js';
import { getBackendDisplayName } from './agent-runner.js';
import { updateEnvKeyValue } from './env-persist.js';
import { ValidationError } from './errors.js';
import type { ChatPlatform } from './prompts/index.js';
import {
  LOCAL_LLM_REASONING_EFFORTS,
  type LocalLlmReasoningEffort,
} from './local-llm/reasoning-effort.js';
import { discoverBackendModels } from './backend-models.js';
import { DEFAULT_TEAM_AGENT_ID } from './teams.js';

export type RuntimeSettingName =
  | 'team'
  | 'agent'
  | 'backend'
  | 'llmmode'
  | 'autoreply'
  | 'notify'
  | 'threadmode'
  | 'replysuggestions'
  | 'respondtobots';

export interface RuntimeSettingsRequest {
  privateAccountReply?: boolean;
  account?: string;
  name?: string;
  action?: string;
  value?: string;
  backend?: string;
  model?: string;
  effort?: string;
  localLlmMode?: string;
  localLlmReasoningEffort?: string;
  channelId?: string;
  parentChannelId?: string;
  appSessionId?: string;
  contextKey?: string;
  platform?: string;
  scope?: string;
}

export interface RuntimeSettingsDependencies {
  config?: Config;
  resolver: BackendResolver;
  modelDiscovery?: typeof discoverBackendModels;
  agentRunner?: AgentRunner;
}

function requireConfig(dependencies: RuntimeSettingsDependencies): Config {
  if (!dependencies.config) {
    throw new ValidationError('runtime_settings: runtime config is unavailable');
  }
  return dependencies.config;
}

function requireChannel(request: RuntimeSettingsRequest): string {
  if (!request.channelId) {
    throw new ValidationError(
      'runtime_settings: channel is unavailable. Run inside xangi or pass --channel <channel ID>'
    );
  }
  return request.channelId;
}

function requirePlatform(request: RuntimeSettingsRequest): ChatPlatform {
  const platform = request.platform as ChatPlatform | undefined;
  if (!platform || !['discord', 'slack', 'web', 'line', 'telegram'].includes(platform)) {
    throw new ValidationError(
      'runtime_settings: platform is unavailable. Run inside xangi or pass --platform <platform>'
    );
  }
  return platform;
}

function requireAction(request: RuntimeSettingsRequest, allowed: string[]): string {
  const action = request.action?.toLowerCase();
  if (!action || !allowed.includes(action)) {
    throw new ValidationError(
      `runtime_settings ${request.name ?? ''}: --action must be one of: ${allowed.join(', ')}`
    );
  }
  return action;
}

function requireValue(request: RuntimeSettingsRequest, allowed: string[]): string {
  const value = request.value?.toLowerCase();
  if (!value || !allowed.includes(value)) {
    throw new ValidationError(
      `runtime_settings ${request.name ?? ''}: --value must be one of: ${allowed.join(', ')}`
    );
  }
  return value;
}

function platformGuard(
  platform: ChatPlatform,
  setting: RuntimeSettingName,
  allowed: ChatPlatform[]
) {
  if (!allowed.includes(platform)) {
    throw new ValidationError(
      `runtime_settings ${setting}: ${platform} is not supported (supported: ${allowed.join(', ')})`
    );
  }
}

async function executeBackend(
  request: RuntimeSettingsRequest,
  resolver: BackendResolver,
  discover?: typeof discoverBackendModels,
  agentRunner?: AgentRunner
): Promise<string> {
  const scope = request.scope?.toLowerCase() || 'channel';
  if (!['channel', 'global'].includes(scope)) {
    throw new ValidationError('runtime_settings backend: --scope must be one of: channel, global');
  }
  const channelId = scope === 'channel' ? requireChannel(request) : undefined;
  const action = requireAction(request, ['status', 'set', 'reset']);
  if (request.account !== undefined && (scope !== 'channel' || action !== 'set'))
    throw new ValidationError('アカウントはチャンネルの set で指定してください');
  if (scope === 'global') {
    if (action === 'status') {
      const current = resolver.getDefault();
      return [
        '全体の既定バックエンド設定',
        `- backend: ${getBackendDisplayName(current.backend)}`,
        `- model: ${current.model ?? 'default（バックエンドに委任）'}`,
        `- effort: ${current.effort ?? 'default（バックエンドに委任）'}`,
        '- scope: global',
      ].join('\n');
    }
    if (!agentRunner?.switchDefaultBackend) {
      throw new ValidationError('runtime_settings backend: global switching is unavailable');
    }
    const current = resolver.getDefault();
    if (action === 'reset') {
      resolver.setDefault(current.backend, undefined, undefined);
    } else {
      const backend = request.backend as AgentBackend | undefined;
      if (!backend || !resolver.isBackendSelectable(backend)) {
        const selectableBackends = resolver.getSelectableBackends();
        throw new ValidationError(
          backend
            ? `バックエンド '${backend}' は現在利用できません。利用可能: ${selectableBackends.join(', ')}`
            : `runtime_settings backend: --backend must be one of: ${selectableBackends.join(', ')}`
        );
      }
      let selectedModel;
      if ((request.model || request.effort) && discover) {
        const discovery = await discover(backend);
        if (
          discovery.status === 'available' &&
          !discovery.models.some((model) => model.id === request.model)
        ) {
          throw new ValidationError(
            `runtime_settings backend: model '${request.model}' was not found in the current ${backend} model list`
          );
        }
        if (discovery.status === 'available') {
          selectedModel = request.model
            ? discovery.models.find((model) => model.id === request.model)
            : discovery.models.find((model) => model.isDefault);
        }
      }
      const effort = request.effort as EffortLevel | undefined;
      if (effort && !supportsEffort(backend, effort)) {
        throw new ValidationError(
          `runtime_settings backend: ${backend} supports effort: ${getSupportedEffortLevels(backend).join(', ') || 'none'}`
        );
      }
      if (effort && selectedModel) {
        const supportedEfforts = getSupportedEffortLevelsForModel(backend, selectedModel);
        if (!supportedEfforts.includes(effort)) {
          throw new ValidationError(
            `runtime_settings backend: model '${selectedModel.id}' supports effort: ${supportedEfforts.join(', ') || 'none'}`
          );
        }
      }
      if (effort && !hasUsableModelForEffort(backend, request.model)) {
        throw new ValidationError(
          `runtime_settings backend: ${backend} requires an explicit non-auto model for effort`
        );
      }
      resolver.setDefault(backend, request.model, effort);
    }
    agentRunner.switchDefaultBackend();
    const updated = resolver.getDefault();
    return [
      '全体の既定バックエンド設定を保存しました。次のturnから適用されます。',
      `- backend: ${getBackendDisplayName(updated.backend)}`,
      `- model: ${updated.model ?? '(default)'}`,
      `- effort: ${updated.effort ?? '(default)'}`,
      '- channel override: 維持',
      '- 実行中のturn: 変更なし',
    ].join('\n');
  }
  const platform = request.platform;
  const boundAgent = () =>
    platform === 'discord' || platform === 'slack' ? channelAgent(platform, channelId!) : undefined;
  const agent = boundAgent();
  if (action === 'status') {
    const resolved = agent ? resolveAgentBackend(resolver, agent) : resolver.resolve(channelId!);
    const sessionId =
      request.appSessionId ??
      (request.contextKey ? getActiveSessionId(request.contextKey) : undefined);
    const entry = sessionId ? getSessionEntry(sessionId) : undefined;
    const execution = latestModelExecution(entry);
    return [
      '現在のバックエンド設定',
      `- backend: ${getBackendDisplayName(resolved.backend)}`,
      ...(await accountStatus(resolved.backend, resolved.account, request.privateAccountReply)),
      `- model (設定): ${resolved.model ?? 'default（バックエンドに委任）'}`,
      `- effort (設定): ${resolved.effort ?? 'default（バックエンドに委任）'}`,
      `- 直近の実行: ${formatModelExecution(execution, entry?.agent)}`,
      `- source: ${agent?.name ?? (resolver.getChannelOverride(channelId!) ? 'channel override' : 'default')}`,
    ].join('\n');
  }
  if (agent?.id === DEFAULT_TEAM_AGENT_ID)
    throw new ValidationError('デフォルト担当のAI設定は全体設定から変更してください');
  if (action === 'reset') {
    if (agent) {
      saveChannelAgentSettings(platform!, channelId!, agent.id, {
        backend: undefined,
        model: undefined,
        effort: undefined,
        localLlmMode: undefined,
        localLlmReasoningEffort: undefined,
      });
      return `${agent.name} のAI設定を全体設定の継承に戻しました。次のターンから適用されます。`;
    }
    resolver.deleteChannelOverride(channelId!);
    return `バックエンド設定をデフォルト (${resolver.getDefault().backend}) に戻しました。次のturnから適用されます。`;
  }

  const backend = request.backend as AgentBackend | undefined;
  if (request.account !== undefined && backend !== 'codex' && backend !== 'claude-code')
    throw new ValidationError('このバックエンドではアカウントを指定できません');
  if (!backend || !resolver.isBackendSelectable(backend)) {
    const selectableBackends = resolver.getSelectableBackends();
    throw new ValidationError(
      backend
        ? `バックエンド '${backend}' は現在利用できません。利用可能: ${selectableBackends.join(', ')}`
        : `runtime_settings backend: --backend must be one of: ${selectableBackends.join(', ')}`
    );
  }
  let selectedModel;
  if (
    (request.model || request.effort || request.localLlmReasoningEffort) &&
    (discover || backend === 'openrouter')
  ) {
    const discovery = await withAccount(
      backend,
      selectedAccount(
        backend,
        request.account,
        agent ??
          (backend === 'codex' || backend === 'claude-code'
            ? resolver.getChannelOverride(channelId!)
            : undefined)
      ),
      () => (discover ?? discoverBackendModels)(backend)
    );
    if (
      request.model &&
      discovery.status === 'available' &&
      !discovery.models.some((model) => model.id === request.model)
    ) {
      throw new ValidationError(
        `runtime_settings backend: model '${request.model}' was not found in the current ${backend} model list`
      );
    }
    if (discovery.status === 'available') {
      selectedModel = request.model
        ? discovery.models.find((model) => model.id === request.model)
        : discovery.models.find((model) => model.isDefault);
    }
  }
  const effort = request.effort as EffortLevel | undefined;
  if (effort && !supportsEffort(backend, effort)) {
    throw new ValidationError(
      `runtime_settings backend: ${backend} supports effort: ${getSupportedEffortLevels(backend).join(', ') || 'none'}`
    );
  }
  if (effort && selectedModel) {
    const supportedEfforts = getSupportedEffortLevelsForModel(backend, selectedModel);
    if (!supportedEfforts.includes(effort)) {
      throw new ValidationError(
        `runtime_settings backend: model '${selectedModel.id}' supports effort: ${supportedEfforts.join(', ') || 'none'}`
      );
    }
  }
  if (effort && !hasUsableModelForEffort(backend, request.model)) {
    throw new ValidationError(
      `runtime_settings backend: ${backend} requires an explicit model for effort`
    );
  }
  const localBackend = backend === 'openrouter' || backend === 'local-llm';
  const mode = request.localLlmMode || undefined;
  const reasoning = request.localLlmReasoningEffort || undefined;
  if ((mode || reasoning) && !localBackend) {
    throw new ValidationError('動作モード・推論強度はLocal LLMまたはOpenRouterで指定してください');
  }
  if (mode && mode !== 'chat' && mode !== 'agent') {
    throw new ValidationError('動作モードはchatまたはagentを指定してください');
  }
  if (reasoning && !LOCAL_LLM_REASONING_EFFORTS.includes(reasoning as LocalLlmReasoningEffort)) {
    throw new ValidationError('推論強度が不正です');
  }
  if (
    backend === 'openrouter' &&
    reasoning &&
    !selectedModel?.supportedEfforts?.includes(reasoning)
  ) {
    throw new ValidationError(
      'モデルの推論強度を確認できないか非対応の値です。モデルを再取得するか既定設定を選んでください'
    );
  }
  const currentAgent = boundAgent();
  if (currentAgent?.id !== agent?.id)
    throw new ValidationError('担当が変更されました。現在の担当を確認してから保存してください');
  const previous = localBackend
    ? (currentAgent ?? resolver.getChannelOverride(channelId!))
    : undefined;
  const settings: ChannelOverride = {
    ...(request.account !== undefined ? { account: request.account } : {}),
    backend,
    model: request.model || undefined,
    effort,
    localLlmMode: localBackend
      ? request.localLlmMode === undefined
        ? previous?.localLlmMode
        : (mode as LocalLlmMode | undefined)
      : undefined,
    localLlmReasoningEffort: localBackend
      ? request.localLlmReasoningEffort === undefined &&
        previous?.backend === backend &&
        previous?.model === request.model
        ? previous?.localLlmReasoningEffort
        : (reasoning as LocalLlmReasoningEffort | undefined)
      : undefined,
  };
  if (agent) saveChannelAgentSettings(platform!, channelId!, agent.id, settings);
  else resolver.setChannelOverride(channelId!, settings);
  return [
    agent
      ? `${agent.name} のバックエンド設定を保存しました。次のターンから適用されます。`
      : 'バックエンド設定を保存しました。新しいセッションを開始します。次のturnから適用されます。',
    `- backend: ${getBackendDisplayName(backend)}`,
    ...(settings.account ? ['- account: ' + settings.account] : []),
    `- model: ${request.model ?? '(default)'}`,
    ...(effort ? [`- effort: ${effort}`] : []),
    `- channel: ${channelId}`,
  ].join('\n');
}

function executeLlmMode(request: RuntimeSettingsRequest, resolver: BackendResolver): string {
  const channelId = requireChannel(request);
  const action = requireAction(request, ['status', 'set', 'reset']);
  const platform = request.platform;
  const agent =
    platform === 'discord' || platform === 'slack' ? channelAgent(platform, channelId) : undefined;
  const resolved = agent ? resolveAgentBackend(resolver, agent) : resolver.resolve(channelId);
  if (action === 'status') {
    const fallback =
      resolved.backend === 'openrouter' ? process.env.OPENROUTER_MODE : process.env.LOCAL_LLM_MODE;
    return `Local LLM mode: ${resolved.localLlmMode ?? fallback ?? 'agent'} (channel: ${channelId})`;
  }
  if (agent) {
    if (agent.id === DEFAULT_TEAM_AGENT_ID)
      throw new ValidationError('デフォルト担当のAI設定は全体設定から変更してください');
    const mode =
      action === 'reset' ? undefined : (requireValue(request, ['agent', 'chat']) as LocalLlmMode);
    if (mode && resolved.backend !== 'local-llm' && resolved.backend !== 'openrouter')
      throw new ValidationError('動作モードはLocal LLMまたはOpenRouterで指定してください');
    if (mode && !agent.backend)
      throw new ValidationError(
        '担当Agentのバックエンドを指定してから動作モードを設定してください'
      );
    saveChannelAgentSettings(platform!, channelId, agent.id, { localLlmMode: mode });
    return `${agent.name} の動作モードを ${mode ?? '既定'} に設定しました。次のターンから適用されます。`;
  }
  if (action === 'reset') {
    resolver.setChannelLocalLlmMode(channelId, null);
    return `Local LLM mode overrideを削除しました。次のturnから適用されます。`;
  }
  const mode = requireValue(request, ['agent', 'chat']) as LocalLlmMode;
  resolver.setChannelLocalLlmMode(channelId, mode);
  return `Local LLM modeを${mode}に設定しました。次のturnから適用されます。`;
}

function executeAutoReply(
  request: RuntimeSettingsRequest,
  config: Config,
  platform: ChatPlatform
): string {
  platformGuard(platform, 'autoreply', ['discord', 'slack']);
  const channelId = requireChannel(request);
  const action = requireAction(request, ['status', 'set', 'reset']);
  const settings = loadSettings();
  const isDiscord = platform === 'discord';
  const key = isDiscord ? 'discordAutoReplyChannels' : 'slackAutoReplyChannels';
  const channels = { ...(settings[key] ?? {}) };
  const defaultEnabled = isDiscord
    ? false
    : (config.slack.autoReplyChannels?.includes(channelId) ?? false);
  const effective = () =>
    isDiscord
      ? getChannelAutoReplyWithParent(
          loadSettings(),
          channelId,
          request.parentChannelId,
          defaultEnabled
        )
      : getSlackChannelAutoReply(loadSettings(), channelId, defaultEnabled);

  if (action === 'status') {
    return `${platform} autoreply: ${effective() ? 'on' : 'off'} (channel: ${channelId})`;
  }
  if (action === 'reset') delete channels[channelId];
  else channels[channelId] = requireValue(request, ['on', 'off']) === 'on';
  saveSettings({ [key]: Object.keys(channels).length ? channels : undefined });
  return `${platform} autoreplyを${effective() ? 'on' : 'off'}に設定しました。即時反映済みです。`;
}

function executeNotify(request: RuntimeSettingsRequest, config: Config, platform: ChatPlatform) {
  platformGuard(platform, 'notify', ['discord']);
  const channelId = requireChannel(request);
  const action = requireAction(request, ['status', 'set', 'reset']);
  const settings = loadSettings();
  const defaultMode = config.discord.completionNotifyMode ?? 'message';
  if (action === 'status') {
    return `Discord completion notify: ${getChannelCompletionNotifyMode(settings, channelId, defaultMode)} (channel: ${channelId})`;
  }
  const channels = { ...(settings.discordCompletionNotifyChannels ?? {}) };
  if (action === 'reset') delete channels[channelId];
  else {
    channels[channelId] = requireValue(request, [
      'off',
      'message',
      'mention',
    ]) as DiscordCompletionNotifyMode;
  }
  const saved = saveSettings({
    discordCompletionNotifyChannels: Object.keys(channels).length ? channels : undefined,
  });
  return `Discord completion notifyを${getChannelCompletionNotifyMode(saved, channelId, defaultMode)}に設定しました。即時反映済みです。`;
}

function executeThreadMode(
  request: RuntimeSettingsRequest,
  config: Config,
  platform: ChatPlatform
) {
  platformGuard(platform, 'threadmode', ['discord', 'slack']);
  const channelId = requireChannel(request);
  const action = requireAction(request, ['status', 'set', 'reset']);
  const isDiscord = platform === 'discord';
  const key = isDiscord ? 'discordThreadModeChannels' : 'slackThreadModeChannels';
  const fallback = isDiscord
    ? (config.discord.replyInThread ?? false)
    : config.slack.replyInThread !== false && !config.slack.replyInChannels?.includes(channelId);
  const effective = (settings: ReturnType<typeof loadSettings>) =>
    isDiscord
      ? getChannelThreadMode(settings, channelId, fallback)
      : getSlackChannelThreadMode(settings, channelId, fallback);
  const settings = loadSettings();
  if (action === 'status')
    return `${platform} threadmode: ${effective(settings) ? 'on' : 'off'} (channel: ${channelId})`;
  const channels = { ...(settings[key] ?? {}) };
  if (action === 'reset') delete channels[channelId];
  else channels[channelId] = requireValue(request, ['on', 'off']) === 'on';
  const saved = saveSettings({ [key]: Object.keys(channels).length ? channels : undefined });
  return `${platform} threadmodeを${effective(saved) ? 'on' : 'off'}に設定しました。即時反映済みです。`;
}

function executeReplySuggestions(request: RuntimeSettingsRequest, config: Config): string {
  const action = requireAction(request, ['status', 'set', 'reset']);
  if (action === 'status') {
    const settings = loadSettings();
    return [
      'reply suggestions',
      `- Discord: ${getReplySuggestionsEnabled(settings, config.discord.replySuggestions !== false) ? 'on' : 'off'}`,
      `- Slack: ${getReplySuggestionsEnabled(settings, config.slack.replySuggestions !== false) ? 'on' : 'off'}`,
      `- Web: ${getReplySuggestionsEnabled(settings, config.web.replySuggestions) ? 'on' : 'off'}`,
    ].join('\n');
  }
  const value = action === 'reset' ? undefined : requireValue(request, ['on', 'off']) === 'on';
  saveSettings({ replySuggestionsEnabled: value });
  return `reply suggestionsを${value === undefined ? '起動時設定' : value ? 'on' : 'off'}に設定しました。即時反映済みです。`;
}

function executeRespondToBots(
  request: RuntimeSettingsRequest,
  config: Config,
  platform: ChatPlatform
): string {
  platformGuard(platform, 'respondtobots', ['discord']);
  const action = requireAction(request, ['status', 'set', 'reset']);
  if (action === 'status') {
    return `Discord respondtobots: ${config.discord.respondToBotsEnabled ? 'on' : 'off'}`;
  }
  const enabled = action === 'reset' ? false : requireValue(request, ['on', 'off']) === 'on';
  config.discord.respondToBotsEnabled = enabled;
  const persisted = updateEnvKeyValue('RESPOND_TO_BOTS_ENABLED', enabled ? 'true' : 'false');
  const persistence = persisted.ok ? '永続化済み' : `永続化なし (${persisted.reason})`;
  return `Discord respondtobotsを${enabled ? 'on' : 'off'}に設定しました。即時反映済み、${persistence}です。`;
}

export async function executeRuntimeSettingsCommand(
  request: RuntimeSettingsRequest,
  dependencies: RuntimeSettingsDependencies
): Promise<string> {
  const name = request.name?.toLowerCase() as RuntimeSettingName | undefined;
  if (
    !name ||
    ![
      'agent',
      'team',
      'backend',
      'llmmode',
      'autoreply',
      'notify',
      'threadmode',
      'replysuggestions',
      'respondtobots',
    ].includes(name)
  ) {
    throw new ValidationError(
      'runtime_settings: --name must be one of: agent, team, backend, llmmode, autoreply, notify, threadmode, replysuggestions, respondtobots'
    );
  }

  if (name === 'backend' && dependencies.config?.features?.backendSwitching === false) {
    throw new ValidationError('backend switching is disabled by BACKEND_SWITCHING_ENABLED=false');
  }
  if (name !== 'backend' && dependencies.config?.features?.runtimeSettings === false) {
    throw new ValidationError('runtime settings are disabled by RUNTIME_SETTINGS_ENABLED=false');
  }

  if (name === 'team')
    throw new ValidationError(
      'Teamのチャンネル設定は廃止しました。team runでチームを指定してください'
    );
  if (name === 'agent') {
    if (request.action !== 'status' && dependencies.config?.features?.workspaceSwitching === false)
      throw new ValidationError(
        'workspace switching is disabled by WORKSPACE_SWITCHING_ENABLED=false'
      );
    if (request.action !== 'status' && dependencies.config?.features?.backendSwitching === false)
      throw new ValidationError('backend switching is disabled by BACKEND_SWITCHING_ENABLED=false');
    const platform = requirePlatform(request);
    platformGuard(platform, name, ['discord', 'slack']);
    const channel = requireChannel(request);
    const action = requireAction(request, ['status', 'set', 'reset']);
    if (action === 'set' && !request.value?.trim())
      throw new ValidationError('Agent IDを指定してください');
    if (action === 'set') {
      const candidate = listSelectableAgents().find((agent) => agent.id === request.value!.trim());
      if (!candidate) throw new ValidationError('エージェントが見つかりません');
      for (const member of [candidate]) resolveAgentBackend(dependencies.resolver, member);
    }
    if (action !== 'status')
      await changeChannelAgent(
        platform,
        channel,
        action === 'set' ? request.value!.trim() : undefined
      );
    const agent = channelAgent(platform, channel);
    return agent
      ? `担当: ${agent.name}\n使用AI: ${JSON.stringify(resolveAgentBackend(dependencies.resolver, agent))}\n作業場所: ${agent.workspaceId || 'default'}`
      : '担当なし。チャンネルの個別設定を使用します。';
  }
  if (name === 'backend') {
    return executeBackend(
      request,
      dependencies.resolver,
      dependencies.modelDiscovery,
      dependencies.agentRunner
    );
  }
  if (name === 'llmmode') {
    if (
      request.platform === 'discord' &&
      dependencies.config?.discord.allowLlmModeCommand === false
    ) {
      throw new ValidationError('runtime_settings llmmode: this command is disabled');
    }
    return executeLlmMode(request, dependencies.resolver);
  }
  if (name === 'replysuggestions') {
    return executeReplySuggestions(request, requireConfig(dependencies));
  }

  const platform = requirePlatform(request);
  const config = requireConfig(dependencies);
  if (platform === 'discord') {
    if (name === 'autoreply' && config.discord.allowAutoreplyCommand === false) {
      throw new ValidationError('runtime_settings autoreply: this command is disabled');
    }
    if (name === 'threadmode' && config.discord.allowThreadModeCommand === false) {
      throw new ValidationError('runtime_settings threadmode: this command is disabled');
    }
    if (name === 'respondtobots' && config.discord.allowRespondToBotsCommand === false) {
      throw new ValidationError('runtime_settings respondtobots: this command is disabled');
    }
  }
  if (name === 'autoreply') return executeAutoReply(request, config, platform);
  if (name === 'notify') return executeNotify(request, config, platform);
  if (name === 'threadmode') return executeThreadMode(request, config, platform);
  return executeRespondToBots(request, config, platform);
}
