import { once } from 'node:events';
import { createServer } from 'node:http';
import type { Socket } from 'node:net';
import { ChannelType, Client, Events, GatewayIntentBits, Partials } from 'discord.js';
import { WebSocket, WebSocketServer } from 'ws';
import { expect, test } from 'vitest';
import { buildDiscordGatewayStrategy } from '../src/discord/gateway-strategy.js';

test.each([
  { phase: 'startup', firstTimeout: 'hello' },
  { phase: 'reconnect', firstTimeout: 'hello' },
  { phase: 'startup', firstTimeout: 'handshake' },
  { phase: 'reconnect', firstTimeout: 'handshake' },
])(
  'recovers during $phase when the $firstTimeout timer fires first',
  async ({ phase, firstTimeout }) => {
    const server = createServer((request, response) => {
      if (request.url !== '/v10/gateway/bot') {
        response.writeHead(404).end();
        return;
      }
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          url: gatewayUrl,
          shards: 1,
          session_start_limit: { total: 1000, remaining: 1000, reset_after: 0, max_concurrency: 1 },
        })
      );
    });
    const gateway = new WebSocketServer({ noServer: true });
    const sockets = new Set<Socket>();
    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
    });
    const stalledAttempt = phase === 'startup' ? 1 : 2;
    let upgrades = 0;
    let stalledSocketClosed = false;
    let activeSocket: WebSocket | undefined;
    server.on('upgrade', (request, socket, head) => {
      upgrades += 1;
      if (upgrades === stalledAttempt) {
        socket.resume();
        socket.once('end', () => socket.end());
        socket.once('close', () => {
          stalledSocketClosed = true;
        });
        return;
      }
      gateway.handleUpgrade(request, socket, head, (connection) => {
        activeSocket = connection;
        connection.on('message', (data) => {
          const packet = JSON.parse(data.toString());
          if (packet.op === 2) {
            connection.send(
              JSON.stringify({
                op: 0,
                t: 'READY',
                s: 1,
                d: {
                  user: {
                    id: '100000000000000001',
                    username: 'test',
                    discriminator: '0',
                    bot: true,
                  },
                  application: { id: '100000000000000001', flags: 0 },
                  guilds: [],
                  session_id: 'test-session',
                  resume_gateway_url: gatewayUrl,
                  v: 10,
                },
              })
            );
          }
        });
        connection.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 60_000 } }));
      });
    });

    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP address');
    const gatewayUrl = `ws://127.0.0.1:${address.port}`;
    const client = new Client({
      intents: [GatewayIntentBits.Guilds],
      partials: [Partials.Channel],
      rest: { api: `http://127.0.0.1:${address.port}` },
      ws: {
        buildIdentifyThrottler: () => ({ waitForIdentify: async () => {} }),
        buildStrategy(manager) {
          // Exercise both timer orderings without waiting for the production timeouts.
          Object.assign(
            manager.options,
            firstTimeout === 'hello'
              ? { helloTimeout: 150, handshakeTimeout: 350 }
              : { helloTimeout: 350, handshakeTimeout: 150 }
          );
          return buildDiscordGatewayStrategy(manager);
        },
      },
    });
    const signal = AbortSignal.timeout(3_000);
    try {
      await Promise.all([
        client.login('local-test-token'),
        once(client, Events.ClientReady, { signal }),
      ]);
      if (phase === 'reconnect') {
        const ready = once(client, Events.ShardReady, { signal });
        activeSocket?.send(JSON.stringify({ op: 7, d: null }));
        await ready;
      }
      const message = once(client, Events.MessageCreate, { signal });
      activeSocket?.send(
        JSON.stringify({
          op: 0,
          t: 'MESSAGE_CREATE',
          s: 2,
          d: {
            id: '100000000000000002',
            channel_id: '100000000000000003',
            channel_type: ChannelType.DM,
            author: { id: '100000000000000004', username: 'sender', discriminator: '0' },
            content: 'after reconnect',
            timestamp: new Date().toISOString(),
          },
        })
      );
      const [received] = await message;
      expect(received.content).toBe('after reconnect');
      expect(client.isReady()).toBe(true);
      expect(upgrades).toBe(stalledAttempt + 1);
      expect(stalledSocketClosed).toBe(true);
    } finally {
      try {
        await client.destroy();
      } finally {
        for (const socket of sockets) socket.destroy();
        await Promise.all([
          new Promise<void>((resolve) => gateway.close(() => resolve())),
          new Promise<void>((resolve) => server.close(() => resolve())),
        ]);
      }
    }
  }
);
