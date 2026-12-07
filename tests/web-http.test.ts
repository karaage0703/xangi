import type { IncomingMessage } from 'http';
import { Readable } from 'stream';
import { describe, expect, it } from 'vitest';
import {
  acceptsSameHostMutation,
  readJsonBody,
  readRawBody,
  uploadMaxBytes,
} from '../src/web-http.js';

function requestWithHeaders(headers: IncomingMessage['headers']): IncomingMessage {
  return { headers } as IncomingMessage;
}

function requestBody(body: string): IncomingMessage {
  return Readable.from([Buffer.from(body)]) as IncomingMessage;
}

describe('web HTTP helpers', () => {
  it('accepts absent or same-host origins and rejects foreign origins', () => {
    expect(acceptsSameHostMutation(requestWithHeaders({ host: 'localhost:3000' }))).toBe(true);
    expect(
      acceptsSameHostMutation(
        requestWithHeaders({ host: 'localhost:3000', origin: 'http://localhost:3000' })
      )
    ).toBe(true);
    expect(
      acceptsSameHostMutation(
        requestWithHeaders({ host: 'localhost:3000', origin: 'https://example.com' })
      )
    ).toBe(false);
    expect(
      acceptsSameHostMutation(requestWithHeaders({ host: 'localhost:3000', origin: 'invalid' }))
    ).toBe(false);
  });

  it('parses valid JSON and preserves the existing empty-object fallback', async () => {
    await expect(readJsonBody(requestBody('{"ok":true}'))).resolves.toEqual({ ok: true });
    await expect(readJsonBody(requestBody('not json'))).resolves.toEqual({});
  });

  it('enforces raw body limits', async () => {
    await expect(readRawBody(requestBody('1234'), 4)).resolves.toBe('1234');
    await expect(readRawBody(requestBody('12345'), 4)).rejects.toThrow('body is too large');
  });

  it('uses a safe upload default for invalid values', () => {
    expect(uploadMaxBytes(undefined)).toBe(64 * 1024 * 1024);
    expect(uploadMaxBytes('2')).toBe(2 * 1024 * 1024);
    expect(uploadMaxBytes('-1')).toBe(64 * 1024 * 1024);
  });
});

describe('serveFile stream errors', () => {
  it('does not crash the process when the file cannot be read mid-response', async () => {
    const { mkdtempSync, rmSync } = await import('fs');
    const { tmpdir } = await import('os');
    const { join } = await import('path');
    const { createServer, request } = await import('http');
    const { serveFile } = await import('../src/web-http.js');
    // A directory passes statSync but createReadStream fails with EISDIR on read.
    const dir = mkdtempSync(join(tmpdir(), 'xangi-serve-'));
    const server = createServer((req, res) => serveFile(req, res, dir, 'text/plain'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    const uncaught: Error[] = [];
    const onUncaught = (err: Error) => uncaught.push(err);
    process.on('uncaughtException', onUncaught);
    try {
      await new Promise<void>((resolve) => {
        const req = request({ host: '127.0.0.1', port, path: '/' }, (res) => {
          res.resume();
          res.on('close', resolve);
          res.on('error', () => resolve());
        });
        req.on('error', () => resolve());
        req.end();
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(uncaught).toEqual([]);
    } finally {
      process.off('uncaughtException', onUncaught);
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
