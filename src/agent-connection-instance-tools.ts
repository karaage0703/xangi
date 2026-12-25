import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { EventEmitter } from 'node:events';
import { ValidationError } from './errors.js';

export type InstanceTool =
  | 'remote_worker'
  | 'web_status'
  | 'extension_registry'
  | 'extension_runtime'
  | 'extension_request'
  | 'extension_update'
  | 'extension_uninstall';

export type InstanceToolHandler = (
  command: InstanceTool,
  flags: Record<string, string>,
  connectionId?: string
) => Promise<string>;

export function isInstanceTool(command: unknown): command is InstanceTool {
  return (
    command === 'remote_worker' ||
    command === 'web_status' ||
    command === 'extension_registry' ||
    command === 'extension_runtime' ||
    command === 'extension_request' ||
    command === 'extension_update' ||
    command === 'extension_uninstall'
  );
}

interface ParentIpc extends Pick<EventEmitter, 'on' | 'off'> {
  connected?: boolean;
  send?: (message: object, callback: (error: Error | null) => void) => boolean;
}

const requestType = 'agent-connection-extension-tool';
const replyType = 'agent-connection-extension-tool-result';

export function createParentInstanceToolClient(ipc: ParentIpc = process): InstanceToolHandler {
  const pending = new Map<string, (error?: Error, result?: string) => void>();
  const unknownOutcome = () =>
    new Error(
      '親本体のツール操作の結果を確認できません。再実行前に本体側の状態を確認してください。'
    );
  const receive = (message: unknown) => {
    if (!message || typeof message !== 'object') return;
    const reply = message as Record<string, unknown>;
    if (reply.type !== replyType || typeof reply.requestId !== 'string') return;
    const finish = pending.get(reply.requestId);
    if (typeof reply.result === 'string') finish?.(undefined, reply.result);
    else if (typeof reply.error === 'string')
      finish?.(reply.validation ? new ValidationError(reply.error) : new Error(reply.error));
    else finish?.(unknownOutcome());
  };
  const disconnect = () => {
    for (const finish of pending.values()) finish(unknownOutcome());
  };
  ipc.on('message', receive);
  ipc.on('disconnect', disconnect);

  return (command, flags) => {
    if (!ipc.connected || !ipc.send)
      return Promise.reject(new Error('親本体に接続できません。ツール操作は送信していません。'));
    return new Promise((resolve, reject) => {
      const requestId = randomUUID();
      const finish = (error?: Error, result?: string) => {
        if (!pending.delete(requestId)) return;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve(result!);
      };
      // An update may run the manifest's preparation step for up to ten minutes.
      const timer = setTimeout(
        () => finish(unknownOutcome()),
        command === 'extension_update' ? 15 * 60_000 : 2 * 60_000
      );
      pending.set(requestId, finish);
      try {
        ipc.send!({ type: requestType, requestId, command, flags }, (error) => {
          if (error) finish(unknownOutcome());
        });
      } catch {
        finish(unknownOutcome());
      }
    });
  };
}

export function attachParentInstanceToolHandler(
  child: ChildProcess,
  execute: InstanceToolHandler,
  stopping: () => boolean,
  connectionId?: string
): void {
  const receive = async (message: unknown) => {
    if (!child.connected || !message || typeof message !== 'object') return;
    const { type, requestId, command, flags } = message as Record<string, unknown>;
    if (type !== requestType || typeof requestId !== 'string' || !isInstanceTool(command)) return;

    let reply: { result: string } | { error: string; validation: boolean };
    try {
      if (stopping()) throw new Error('親本体は終了処理中です。ツール操作は実行していません。');
      if (
        !flags ||
        typeof flags !== 'object' ||
        Array.isArray(flags) ||
        Object.values(flags).some((value) => typeof value !== 'string')
      )
        throw new ValidationError('Instance tool flags must be strings');
      reply = { result: await execute(command, flags as Record<string, string>, connectionId) };
    } catch (error) {
      reply = {
        error: error instanceof Error ? error.message : 'ツール操作に失敗しました。',
        validation: error instanceof ValidationError,
      };
    }
    if (!child.connected) return;
    try {
      child.send({ type: replyType, requestId, ...reply }, () => undefined);
    } catch {
      // A closed IPC channel can no longer receive the result.
    }
  };
  child.on('message', receive);
  child.once('close', () => child.off('message', receive));
}
