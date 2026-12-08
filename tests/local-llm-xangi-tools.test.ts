import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFile } from 'child_process';

vi.mock('child_process', () => ({
  execFile: vi.fn((_file, _args, _options, callback) => {
    callback(null, { stdout: 'ok', stderr: '' });
  }),
}));

import { createScheduleAddHandler, getXangiTools } from '../src/local-llm/xangi-tools.js';

function names(platform?: Parameters<typeof getXangiTools>[0]): string[] {
  return getXangiTools(platform).map((tool) => tool.name);
}

describe('Local LLM xangi tools by platform', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv, XANGI_SELF_LIFECYCLE: 'restart-only' };
    delete process.env.SCHEDULER_ENABLED;
    delete process.env.BACKEND_SWITCHING_ENABLED;
    delete process.env.RUNTIME_SETTINGS_ENABLED;
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('web sessions expose web_history but not Discord tools', () => {
    const toolNames = names('web');

    expect(toolNames).toContain('web_history');
    expect(toolNames).toContain('media_send');
    expect(toolNames).toContain('web_status');
    expect(toolNames).toContain('runtime_settings');
    expect(toolNames).toContain('extension_uninstall');
    expect(toolNames).not.toContain('discord_history');
    expect(toolNames).not.toContain('discord_send');
    expect(toolNames).not.toContain('slack_history');
  });

  it('Discord sessions expose Discord tools but not web_history', () => {
    const toolNames = names('discord');

    expect(toolNames).toContain('discord_history');
    expect(toolNames).toContain('discord_message');
    expect(toolNames).toContain('discord_thread_rename');
    expect(toolNames).toContain('discord_send');
    expect(toolNames).toContain('web_status');
    expect(toolNames).toContain('runtime_settings');
    expect(toolNames).not.toContain('web_history');
    expect(toolNames).not.toContain('slack_history');
  });

  it('Slack sessions expose Slack tools but not Discord tools', () => {
    const toolNames = names('slack');

    expect(toolNames).toContain('slack_history');
    expect(toolNames).toContain('slack_send');
    expect(toolNames).toContain('slack_channels');
    expect(toolNames).toContain('slack_search');
    expect(toolNames).toContain('slack_edit');
    expect(toolNames).toContain('slack_delete');
    expect(toolNames).toContain('runtime_settings');
    expect(toolNames).not.toContain('discord_history');
    expect(toolNames).not.toContain('discord_message');
    expect(toolNames).not.toContain('discord_send');
    expect(toolNames).not.toContain('web_history');
  });

  it('forwards the Discord reply target as a string CLI flag', async () => {
    const tool = getXangiTools('discord').find((candidate) => candidate.name === 'discord_send')!;
    const replyTo = '234567890123456789';
    expect(tool.parameters.properties['reply-to'].type).toBe('string');
    await tool.execute(
      { channel: '123456789012345678', message: 'Hello', 'reply-to': replyTo },
      { workspace: '/workspace' }
    );

    expect(vi.mocked(execFile).mock.calls.at(-1)?.[1]).toEqual(
      expect.arrayContaining(['discord_send', '--reply-to', replyTo])
    );
    const callsBefore = vi.mocked(execFile).mock.calls.length;
    await expect(
      tool.execute(
        { channel: '123456789012345678', message: 'Hello', 'reply-to': '' },
        { workspace: '/workspace' }
      )
    ).resolves.toMatchObject({ success: false });
    expect(vi.mocked(execFile)).toHaveBeenCalledTimes(callsBefore);
  });

  it.each(['slack_send', 'slack_edit', 'slack_delete'])(
    '%s forwards the explicit identity without exposing the user credential to the CLI',
    async (name) => {
      process.env.SLACK_USER_TOKEN = 'xoxp-private-owner';
      const tool = getXangiTools('slack').find((candidate) => candidate.name === name)!;
      expect(tool.parameters.properties.as.enum).toEqual(['bot', 'user']);
      await tool.execute(
        { as: 'user', message: 'hello', content: 'updated', 'message-ts': '1.0001' },
        { workspace: '/workspace', channelId: 'C123' }
      );
      const call = vi.mocked(execFile).mock.calls.at(-1)!;
      expect(call[1]).toEqual(expect.arrayContaining([name, '--as', 'user']));
      expect(call[2].env.XANGI_CHANNEL_ID).toBe('C123');
      expect(call[2].env.SLACK_USER_TOKEN).toBeUndefined();
    }
  );

  it('Telegram sessions expose only common schedule and system tools', () => {
    const toolNames = names('telegram');

    expect(toolNames).toContain('schedule_add');
    expect(toolNames).toContain('schedule_update');
    expect(toolNames).toContain('system_restart');
    expect(toolNames).not.toContain('discord_history');
    expect(toolNames).not.toContain('slack_history');
    expect(toolNames).not.toContain('web_history');
  });

  it('exposes schedule_update with only id required', () => {
    const tool = getXangiTools('discord').find((candidate) => candidate.name === 'schedule_update');
    expect(tool).toBeDefined();
    expect(tool!.parameters.required).toEqual(['id']);
    expect(tool!.parameters.properties).toMatchObject({
      id: { type: 'string' },
      input: { type: 'string' },
      message: { type: 'string' },
      channel: { type: 'string' },
      platform: { enum: ['discord', 'slack', 'telegram', 'web', 'line'] },
    });
  });

  it('allows schedule_add to use the current conversation without inventing a channel id', () => {
    const tool = getXangiTools('line').find((candidate) => candidate.name === 'schedule_add');
    expect(tool).toBeDefined();
    expect(tool!.parameters.required).toEqual(['input']);
    expect(tool!.parameters.properties.channel.description).toContain(
      'omit for the current conversation'
    );
  });

  it('forwards the current conversation to the child schedule command', async () => {
    const executeCommand = vi.fn().mockResolvedValue({ success: true, output: 'ok' });
    const tool = createScheduleAddHandler('line', executeCommand);

    await tool.execute(
      { input: '2分後 karaage' },
      { workspace: '/workspace', channelId: `line:U${'a'.repeat(32)}` }
    );

    expect(executeCommand).toHaveBeenCalledWith(['schedule_add', '--input', '2分後 karaage'], {
      XANGI_CHANNEL_ID: `line:U${'a'.repeat(32)}`,
      XANGI_PLATFORM: 'line',
    });
  });

  it('omits disabled scheduler, lifecycle, and runtime settings tools', () => {
    process.env.SCHEDULER_ENABLED = 'false';
    process.env.XANGI_SELF_LIFECYCLE = 'off';
    process.env.BACKEND_SWITCHING_ENABLED = 'false';
    process.env.RUNTIME_SETTINGS_ENABLED = 'false';

    const toolNames = names('telegram');
    expect(toolNames).not.toContain('schedule_list');
    expect(toolNames).not.toContain('schedule_add');
    expect(toolNames).not.toContain('system_restart');
    expect(toolNames).not.toContain('runtime_settings');
  });

  it('exposes parent-owned extension_uninstall on every platform', () => {
    for (const platform of ['web', 'discord', 'slack', 'telegram'] as const) {
      const tool = getXangiTools(platform).find(
        (candidate) => candidate.name === 'extension_uninstall'
      );
      expect(tool?.parameters.required).toEqual(['id']);
    }
  });

  it('exposes the session progress card on every platform', () => {
    for (const platform of ['web', 'discord', 'slack', 'telegram'] as const) {
      const tool = getXangiTools(platform).find((candidate) => candidate.name === 'progress_card');
      expect(tool?.parameters.properties.plan.type).toBe('array');
      expect(tool?.parameters.properties.clear.type).toBe('boolean');
    }
  });

  it('keeps the legacy all-platform set when platform is unknown', () => {
    const toolNames = names();

    expect(toolNames).toContain('discord_history');
    expect(toolNames).toContain('discord_message');
    expect(toolNames).toContain('discord_thread_rename');
    expect(toolNames).toContain('web_history');
    expect(toolNames).toContain('slack_history');
    expect(toolNames).toContain('slack_search');
  });
});
