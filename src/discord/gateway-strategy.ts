import {
  SimpleShardingStrategy,
  type WebSocketOptions,
  type WebSocketShardDestroyOptions,
} from 'discord.js';
import { WebSocket } from 'ws';

// Private fields used by the locked @discordjs/ws 1.2.3 implementation.
interface GatewayShard {
  connection: WebSocket | null;
  onError(error: Error): void;
  destroy(options?: WebSocketShardDestroyOptions): Promise<void>;
}

function closePendingGatewayHandshake(shard: GatewayShard): void {
  // @discordjs/ws 1.2.3 only closes OPEN sockets in destroy(), then drops onerror.
  // Keep this workaround local to these shards until the upstream fix is released.
  const socket = shard.connection;
  if (socket?.readyState !== WebSocket.CONNECTING) return;

  socket.onclose = null;
  socket.onerror = null;
  // ws emits an asynchronous error when a pending HTTP upgrade is cancelled.
  socket.addEventListener('error', () => {}, { once: true });
  socket.close();
}

class DiscordGatewayStrategy extends SimpleShardingStrategy {
  override async spawn(shardIds: number[]): Promise<void> {
    await super.spawn(shardIds);
    const { shards } = this as unknown as { shards: ReadonlyMap<number, GatewayShard> };
    for (const shard of shards.values()) {
      const onError = shard.onError.bind(shard);
      shard.onError = (error) => {
        // ws does not set a code on this timeout. Let @discordjs/ws handle it
        // like its other transient connection errors and retry from the close event.
        if (error.message === 'Opening handshake has timed out') {
          onError(Object.assign(new Error(error.message, { cause: error }), { code: 'ETIMEDOUT' }));
          return;
        }
        onError(error);
      };
      const destroy = shard.destroy.bind(shard);
      shard.destroy = (options) => {
        closePendingGatewayHandshake(shard);
        return destroy(options);
      };
    }
  }
}

export const buildDiscordGatewayStrategy: NonNullable<WebSocketOptions['buildStrategy']> = (
  manager
) => new DiscordGatewayStrategy(manager);
