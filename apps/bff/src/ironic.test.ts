/*
Copyright 2026 Rackspace Technology.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
*/

import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from './config.ts';
import { HttpError } from './errors.ts';
import { IronicClient, ironicMessage } from './ironic.ts';

/** Ironic reports failures in several shapes depending on version and driver. */
describe('ironicMessage', () => {
  it('unwraps the JSON-in-a-string form Ironic usually returns', () => {
    const body = {
      error_message: JSON.stringify({
        faultcode: 'Client',
        faultstring: 'Node is locked by host conductor-1',
        debuginfo: null,
      }),
    };
    expect(ironicMessage({ status: 409, body, text: '' })).toBe('Node is locked by host conductor-1');
  });

  it('handles error_message already parsed into an object', () => {
    const body = { error_message: { faultstring: 'The requested action is not supported' } };
    expect(ironicMessage({ status: 400, body, text: '' })).toBe('The requested action is not supported');
  });

  it('passes a plain string message straight through', () => {
    const body = { error_message: 'Not authorized' };
    expect(ironicMessage({ status: 403, body, text: '' })).toBe('Not authorized');
  });

  it('falls back to the raw body when the payload is not the expected shape', () => {
    expect(ironicMessage({ status: 502, body: null, text: '<html>Bad Gateway</html>' })).toBe(
      '<html>Bad Gateway</html>',
    );
  });

  it('always produces something when the body is empty', () => {
    expect(ironicMessage({ status: 500, body: null, text: '' })).toBe('Ironic returned status 500.');
  });

  it('truncates a huge upstream body rather than forwarding all of it', () => {
    const message = ironicMessage({ status: 500, body: null, text: 'x'.repeat(5000) });
    expect(message.length).toBeLessThanOrEqual(300);
  });
});

describe('allNodes', () => {
  const config = loadConfig({
    PUBLIC_URL: 'https://nodes.example.invalid',
    KEYSTONE_URL: 'https://keystone.example.invalid',
    SESSION_KEYS: Buffer.alloc(32, 1).toString('base64'),
  } as NodeJS.ProcessEnv);

  /** Fake Ironic that reports `maxVersion` and records the node list URLs it is asked for. */
  function fakeIronic(maxVersion: string): string[] {
    const listed: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: URL | string) => {
        const url = new URL(String(input));
        if (url.pathname === '/v1') {
          return new Response('{}', { headers: { 'x-openstack-ironic-api-maximum-version': maxVersion } });
        }
        listed.push(url.search);
        return new Response(JSON.stringify({ nodes: [] }));
      }),
    );
    return listed;
  }

  afterEach(() => vi.unstubAllGlobals());

  it('asks for child nodes, which Ironic hides by default', async () => {
    const listed = fakeIronic('1.114');
    const client = new IronicClient(config);
    await client.allNodes({ token: 'token', endpoint: 'https://ironic.north1.example.invalid' });
    expect(new URLSearchParams(listed[0]).get('include_children')).toBe('true');
  });

  it('leaves the parameter off where Ironic predates it', async () => {
    const listed = fakeIronic('1.82');
    const client = new IronicClient(config);
    await client.allNodes({ token: 'token', endpoint: 'https://ironic.east2.example.invalid' });
    expect(new URLSearchParams(listed[0]).has('include_children')).toBe(false);
  });
});

/** A port nothing listens on: bound once to get a free number, then closed. */
async function closedPort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/** Calls `call` and returns the error it rejects with. */
async function rejection(call: () => Promise<unknown>): Promise<HttpError> {
  const error = await call().then(
    () => null,
    (error: unknown) => error,
  );
  expect(error).toBeInstanceOf(HttpError);
  return error as HttpError;
}

describe('unreachable Ironic', () => {
  const config = loadConfig({
    PUBLIC_URL: 'https://nodes.example.invalid',
    KEYSTONE_URL: 'https://keystone.example.invalid',
    SESSION_KEYS: Buffer.alloc(32, 1).toString('base64'),
  } as NodeJS.ProcessEnv);
  let server: Server;
  let endpoint: string;

  // Answers the version probe, then drops the connection on every other request.
  beforeEach(async () => {
    server = createServer((req, res) => {
      if (req.url === '/v1') {
        res.setHeader('X-OpenStack-Ironic-API-Maximum-Version', '1.114');
        return res.end('{}');
      }
      req.socket.destroy();
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('reports a refused connection as a 502 naming Ironic, not an unexplained 500', async () => {
    const target = { token: 'token', endpoint: `http://127.0.0.1:${await closedPort()}` };
    const error = await rejection(() => new IronicClient(config).json(target, '/v1/nodes'));
    expect(error).toMatchObject({
      status: 502,
      code: 'upstream_error',
      message: 'Could not reach Ironic.',
      detail: 'ECONNREFUSED',
    });
    // The underlying error is kept for the server log.
    expect(error.cause).toBeInstanceOf(Error);
  });

  it('reports a dropped connection on fetch and GET-with-body requests alike', async () => {
    const client = new IronicClient(config);
    const target = { token: 'token', endpoint };
    for (const init of [{}, { method: 'POST', body: {} }, { method: 'GET', body: { task_monitor: '/x' } }]) {
      const error = await rejection(() => client.json(target, '/v1/nodes/n1/vendor_passthru/x', init));
      expect(error).toMatchObject({
        status: 502,
        message: 'Could not reach Ironic.',
        detail: 'UND_ERR_SOCKET',
      });
    }
  });

  it('reports a GET-with-body request that gets no answer in time as a 504', async () => {
    server.removeAllListeners('request');
    server.on('request', (req, res) => {
      if (req.url !== '/v1') return;
      res.setHeader('X-OpenStack-Ironic-API-Maximum-Version', '1.114');
      res.end('{}');
    });
    const client = new IronicClient(config, { getWithBodyTimeoutMs: 100 });
    const error = await rejection(() =>
      client.json({ token: 'token', endpoint }, '/v1/nodes/n1/vendor_passthru/get_job_status', {
        method: 'GET',
        body: { task_monitor: '/x' },
      }),
    );
    expect(error).toMatchObject({
      status: 504,
      message: 'Ironic did not respond in time.',
      detail: 'UND_ERR_HEADERS_TIMEOUT',
    });
  });
});

describe('undici', () => {
  // getWithBody relies on npm undici sharing Node's fetch dispatcher, which holds within one major version.
  it('matches the major version of the undici bundled with Node', () => {
    const { version } = createRequire(import.meta.url)('undici/package.json') as { version: string };
    expect(version.split('.')[0]).toBe(process.versions.undici!.split('.')[0]);
  });
});
