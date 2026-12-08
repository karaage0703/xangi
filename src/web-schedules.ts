import type { Platform, ScheduleInput } from './scheduler.js';

export const WEB_SCHEDULE_NEW_SESSION_ID = '__new__';

export type WebScheduleProjectResolver = (projectId: unknown) => string | undefined;
export function parseWebScheduleInput(
  body: Record<string, unknown>,
  resolveProjectId: WebScheduleProjectResolver
): ScheduleInput {
  const destination = parseWebScheduleDestination({
    ...body,
    platform: String(body.platform || 'web').trim(),
    channelId: body.channelId || body.sessionId,
  });
  const type = String(body.type || '');
  if (type !== 'cron' && type !== 'once' && type !== 'startup') {
    throw new Error('type must be cron, once, or startup');
  }
  const message = String(body.message || '').trim();
  if (!message) throw new Error('実行内容を入力してください');

  return {
    ...destination,
    type,
    expression: type === 'cron' ? String(body.expression || '').trim() : undefined,
    runAt: type === 'once' ? String(body.runAt || '').trim() : undefined,
    message,
    label: String(body.label || '').trim() || undefined,
    projectId: destination.platform === 'web' ? resolveProjectId(body.projectId) : undefined,
  };
}

export function parseWebScheduleDestination(body: Record<string, unknown>) {
  const platform = body.platform as Platform;
  if (!['discord', 'slack', 'telegram', 'web', 'line'].includes(platform)) {
    throw new Error('platform must be discord, slack, telegram, web, or line');
  }
  const channelId =
    platform === 'web' ? WEB_SCHEDULE_NEW_SESSION_ID : String(body.channelId || '').trim();
  if (!channelId) throw new Error('送信先を指定してください');
  return { platform, channelId };
}
