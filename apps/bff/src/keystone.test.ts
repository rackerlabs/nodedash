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

import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.ts';
import { HttpError } from './errors.ts';
import { KeystoneClient } from './keystone.ts';

function clientFor(keystoneUrl: string) {
  return new KeystoneClient(
    loadConfig({
      PUBLIC_URL: 'https://nodes.example.invalid',
      KEYSTONE_URL: keystoneUrl,
      SESSION_KEYS: Buffer.alloc(32, 1).toString('base64'),
    } as NodeJS.ProcessEnv),
  );
}

describe('unreachable Keystone', () => {
  it('reports a refused connection as a 502 naming Keystone, not an unexplained 500', async () => {
    // Bound once for a free port, then closed, so nothing listens there.
    const server = createServer().listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    await new Promise<void>((resolve) => server.close(() => resolve()));

    const error = await clientFor(`http://127.0.0.1:${port}`)
      .identify('token')
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(error).toBeInstanceOf(HttpError);
    expect(error).toMatchObject({
      status: 502,
      code: 'upstream_error',
      message: 'Could not reach Keystone.',
      detail: 'ECONNREFUSED',
    });
  });

  it('reports a connection dropped before the answer as a 502', async () => {
    const server = createServer((req) => req.socket.destroy()).listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const error = await clientFor(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)
        .identify('token')
        .then(
          () => null,
          (error: unknown) => error,
        );
      expect(error).toMatchObject({
        status: 502,
        message: 'Could not reach Keystone.',
        detail: 'UND_ERR_SOCKET',
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
