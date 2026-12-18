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

import { createServer, get, type Server } from 'node:http';
import { createHash, X509Certificate } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { once } from 'node:events';
import { connect, type AddressInfo } from 'node:net';
import { Agent, getGlobalDispatcher, setGlobalDispatcher, type Dispatcher } from 'undici';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SUPPORT_ASSIST_METHODS } from '@nodedash/shared';
import { loadConfig, type Config } from '../config.ts';
import { verifyCsrf } from '../csrf.ts';
import { HttpError } from '../errors.ts';
import { IronicClient } from '../ironic.ts';
import type { KeystoneClient } from '../keystone.ts';
import { audit } from '../audit.ts';
import { archiveStoreFor } from '../support-assist-archives.ts';
import { registerSupportAssistRoutes } from './support-assist.ts';
import { registerNodeRoutes } from './nodes.ts';

vi.mock('../audit.ts', () => ({ audit: vi.fn() }));

/**
 * Exercises real HTTP streams locally without disabling production TLS verification: fetch and
 * undici.request share the global dispatcher, so every host connects to the local server over plain
 * TCP while keeping the requested host for assertions.
 */
function localDispatcher(port: number, connectedHosts: string[]) {
  return new Agent({
    connect: (options, callback) => {
      connectedHosts.push(options.hostname);
      const socket = connect(port, '127.0.0.1');
      socket.once('connect', () => callback(null, socket));
      socket.once('error', (error) => callback(error, null));
    },
  });
}

const certificate = `-----BEGIN CERTIFICATE-----
MIIBPTCB5KADAgECAgEBMAoGCCqGSM49BAMCMB4xHDAaBgNVBAMME2Rlc3RpbmF0
aW9uLXJvb3QtY2EwHhcNMjYwMTAxMDAwMDAwWhcNMzYwMTAxMDAwMDAwWjAeMRww
GgYDVQQDDBNkZXN0aW5hdGlvbi1yb290LWNhMFkwEwYHKoZIzj0CAQYIKoZIzj0D
AQcDQgAE5y5LrBwyVJP/kScT3ar4no+7ncV0zpooVw6F3j6KASDCwPs2OsOuDiNk
l0vIi2LUc6ULqUxpkxAmdVnrowS1r6MTMBEwDwYDVR0TAQH/BAUwAwEB/zAKBggq
hkjOPQQDAgNIADBFAiB+AexdXRMTvqSeEq+FcAmIAAScFlQtmTQGYDetjbfNvwIh
AMLB1oSCuH2OGJ5+YWTBqvZ9c4CPm77kO9Oozpw7R3V+
-----END CERTIFICATE-----
`;
const fingerprint = createHash('sha256').update(new X509Certificate(certificate).raw).digest('hex');
const trustSteps = () => [
  { interface: 'management', step: 'add_client_trust_certificate', args: { certificate } },
];
const archive = 'TSR20260102120000_ABC1234.zip';
const monitor = '/redfish/v1/Managers/iDRAC.Embedded.1/Oem/Dell/Jobs/JID_123';
const uuid = '12345678-1234-4234-8234-123456789abc';
const base = `/api/nodes/north1/${uuid}`;
const methods = Object.fromEntries(
  Object.entries(SUPPORT_ASSIST_METHODS).map(([key, name]) => [
    name,
    { http_methods: [key === 'collect' || key === 'acceptEula' ? 'POST' : 'GET'], async: false },
  ]),
);

describe('SupportAssist routes with real Ironic HTTP transport', () => {
  let config: Config;
  let upstream: Server;
  let app: FastifyInstance;
  let authenticated: boolean;
  let supported: boolean;
  let jobStatus: number;
  let vendorStatus: number;
  let acceptStatus: number;
  let collectStatus: number;
  let provisionStatus: number;
  let fingerprints: string[];
  let trustStatus: number;
  let runbookCertificate: string;
  let runbookSteps: unknown;
  let runbookStatus: number;
  let trustAdvertised: boolean;
  let driver: string;
  let hangJob: boolean;
  let storageStatus: number;
  let streaming: boolean;
  let oversizedIndex: boolean;
  let produced: number;
  let storageClosed: Promise<void>;
  let closeStorage: () => void;
  let storageHosts: string[];
  let storageEncodings: Array<string | undefined>;
  let storageCalls: Array<{ path: string; auth?: string; token?: string }>;

  let calls: Array<{ path: string; method: string; body: string; token?: string; version?: string }>;
  let previousDispatcher: Dispatcher;
  let dispatcher: Agent;
  let connectedHosts: string[];
  let truncateArchive: boolean;
  let gzipArchive: boolean;
  let hangArchive: boolean;
  let storageWaiting: Promise<void>;
  let storageWaitingResolve: () => void;

  beforeEach(async () => {
    vi.mocked(audit).mockClear();
    authenticated = true;
    supported = true;
    jobStatus = 200;
    vendorStatus = 200;
    acceptStatus = 200;
    collectStatus = 200;
    provisionStatus = 202;
    fingerprints = [fingerprint];
    trustStatus = 200;
    runbookCertificate = certificate;
    runbookSteps = undefined;
    runbookStatus = 200;
    trustAdvertised = true;
    driver = 'idrac';
    hangJob = false;
    storageStatus = 200;
    streaming = false;
    truncateArchive = false;
    gzipArchive = false;
    hangArchive = false;
    storageWaiting = new Promise((resolve) => {
      storageWaitingResolve = resolve;
    });
    oversizedIndex = false;
    produced = 0;
    storageClosed = new Promise((resolve) => {
      closeStorage = resolve;
    });
    storageCalls = [];
    storageHosts = [];
    storageEncodings = [];
    calls = [];
    upstream = createServer(async (req, res) => {
      if (req.url?.startsWith('/supportassist-archives/')) {
        storageCalls.push({
          path: req.url,
          auth: req.headers.authorization,
          token: req.headers['x-auth-token'] as string,
        });
        storageHosts.push(req.headers.host!);
        storageEncodings.push(req.headers['accept-encoding']);
        res.statusCode = storageStatus;
        if (storageStatus !== 200) return res.end('Storage error with sensitive details');
        if (oversizedIndex) return res.end(Buffer.alloc(5_000_001, 0x20));
        if (req.url === `/supportassist-archives/${uuid}/`)
          return res.end(
            JSON.stringify([
              { name: archive, type: 'file', mtime: 'Fri, 02 Jan 2026 12:00:00 GMT', size: 8 },
              {
                name: 'TSR20260101120000_ABC1234.zip',
                type: 'file',
                mtime: 'Thu, 01 Jan 2026 12:00:00 GMT',
                size: 4,
              },
              {
                name: 'TSR20260102120000_OTHER.zip.tmp',
                type: 'file',
                mtime: 'Fri, 02 Jan 2026 12:00:00 GMT',
                size: 8,
              },
              { name: archive + '.tmp', type: 'file', mtime: 'Fri, 02 Jan 2026 12:00:00 GMT', size: 8 },
              { name: 'nested', type: 'directory', mtime: 'Fri, 02 Jan 2026 12:00:00 GMT' },
            ]),
          );
        if (req.url !== `/supportassist-archives/${uuid}/${archive}`) {
          res.statusCode = 404;
          return res.end();
        }
        if (hangArchive) {
          // Accept the request but never send headers.
          req.once('close', closeStorage);
          return storageWaitingResolve();
        }
        if (gzipArchive) {
          // Ignores Accept-Encoding: identity, as a misconfigured proxy might.
          const compressed = gzipSync(Buffer.from([0x50, 0x4b, 0, 1, 2, 3, 4, 5]));
          res.setHeader('Content-Encoding', 'gzip');
          res.setHeader('Content-Length', String(compressed.length));
          return res.end(compressed);
        }
        if (streaming) {
          const chunk = Buffer.alloc(64 * 1024);
          const timer = setInterval(() => {
            produced += chunk.length;
            res.write(chunk);
          }, 5);
          res.once('close', () => {
            clearInterval(timer);
            closeStorage();
          });
          return;
        }
        res.setHeader('Content-Length', '8');
        res.write(Buffer.from([0x50, 0x4b, 0, 1]));
        if (truncateArchive) return setImmediate(() => res.destroy());
        return setImmediate(() => res.end(Buffer.from([2, 3, 4, 5])));
      }
      let body = '';
      for await (const chunk of req) body += chunk;
      calls.push({
        path: req.url!,
        method: req.method!,
        body,
        token: req.headers['x-auth-token'] as string,
        version: req.headers['x-openstack-ironic-api-version'] as string,
      });
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/v1') {
        res.setHeader('X-OpenStack-Ironic-API-Maximum-Version', '1.114');
        res.end('{}');
      } else if (req.url === '/v1/runbooks/supportassist-client-trust') {
        res.statusCode = runbookStatus;
        res.end(
          JSON.stringify({
            uuid,
            name: 'supportassist-client-trust',
            disable_ramdisk: true,
            steps: runbookSteps ?? [
              {
                interface: 'management',
                step: 'add_client_trust_certificate',
                args: { certificate: runbookCertificate },
              },
            ],
          }),
        );
      } else if (req.url?.endsWith('/get_client_trust_certificate_fingerprints')) {
        res.statusCode = trustStatus;
        res.end(
          JSON.stringify(trustStatus === 200 ? { fingerprints } : { error_message: 'Trust export failed' }),
        );
      } else if (req.url?.endsWith('/states/provision') && req.method === 'PUT') {
        res.statusCode = provisionStatus;
        res.end();
      } else if (req.url?.endsWith('/methods')) {
        res.statusCode = vendorStatus;
        res.end(
          JSON.stringify(
            vendorStatus === 200
              ? supported
                ? Object.fromEntries(
                    Object.entries(methods).filter(
                      ([name]) => trustAdvertised || name !== SUPPORT_ASSIST_METHODS.trust,
                    ),
                  )
                : {}
              : { error_message: 'Vendor access denied' },
          ),
        );
      } else if (req.url?.endsWith('?fields=driver')) {
        res.end(JSON.stringify({ driver }));
      } else if (req.url === `/v1/nodes/${uuid}`) {
        res.end(JSON.stringify({ uuid, driver, provision_state: 'manageable', maintenance: false }));
      } else if (req.url?.endsWith('/inventory')) {
        res.statusCode = 500;
        res.end(JSON.stringify({ error_message: 'Inspection failed' }));
      } else if (req.url?.endsWith('/support_assist_get_eula_status'))
        res.end(JSON.stringify({ accepted: false }));
      else if (req.url?.endsWith('/support_assist_accept_eula')) {
        res.statusCode = acceptStatus;
        res.end(
          JSON.stringify(
            acceptStatus === 200 ? { token: 'upstream-secret' } : { error_message: 'Acceptance denied' },
          ),
        );
      } else if (req.url?.endsWith('/support_assist_collect')) {
        res.statusCode = collectStatus;
        res.end(
          JSON.stringify(
            collectStatus === 200
              ? { task_monitor: monitor }
              : { error_message: 'Collection already running' },
          ),
        );
      } else if (req.url?.endsWith('/get_job_status') && hangJob) {
        return;
      } else if (req.url?.endsWith('/get_job_status')) {
        res.statusCode = jobStatus;
        res.end(
          JSON.stringify(
            jobStatus === 200
              ? {
                  task_monitor: monitor,
                  is_processing: false,
                  task_state: 'Failed',
                  task_status: 'Critical',
                  percent_complete: 100,
                  job_state: 'Failed',
                  messages: [{ Message: 'Upload failed' }],
                  token: 'upstream-secret',
                }
              : { error_message: JSON.stringify({ faultstring: 'Job access denied' }) },
          ),
        );
      } else {
        res.statusCode = 404;
        res.end('{}');
      }
    });
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    previousDispatcher = getGlobalDispatcher();
    connectedHosts = [];
    dispatcher = localDispatcher((upstream.address() as AddressInfo).port, connectedHosts);
    setGlobalDispatcher(dispatcher);
    // Resolvable only through the test dispatcher, so every Ironic call proves it uses the shared dispatcher.
    const endpoint = `http://ironic.north1.example.invalid:${(upstream.address() as AddressInfo).port}`;
    config = loadConfig({
      SUPPORT_ASSIST_ARCHIVE_URL: `https://cdn.{region}.example.invalid:${(upstream.address() as AddressInfo).port}/supportassist-archives/`,
      SUPPORT_ASSIST_ARCHIVE_USERNAME: 'reader',
      SUPPORT_ASSIST_ARCHIVE_PASSWORD: 'test-password',
      PUBLIC_URL: 'https://nodes.example.invalid',
      KEYSTONE_URL: 'https://keystone.example.invalid',
      SESSION_KEYS: Buffer.alloc(32, 1).toString('base64'),
    } as NodeJS.ProcessEnv);
    app = Fastify();
    app.decorateRequest('session');
    app.addHook('onRequest', async (request) => {
      request.session = (
        authenticated
          ? {
              csrfToken: 'test-csrf-token',
              unscopedToken: 'unscoped',
              identity: { expiresAt: new Date(Date.now() + 3600_000).toISOString() },
              scope: { projectId: 'p1', projectName: 'baremetal' },
              scoped: {
                projectId: 'p1',
                token: 'user-scoped-token',
                expiresAtMs: Date.now() + 3600_000,
                ironicEndpoints: { north1: endpoint },
              },
            }
          : {}
      ) as typeof request.session;
    });
    app.setErrorHandler((error, _req, reply) => {
      if (error instanceof HttpError) return reply.code(error.status).send({ error: error.message });
      throw error;
    });
    registerNodeRoutes(app, config, {} as KeystoneClient, new IronicClient(config));
    registerSupportAssistRoutes(
      app,
      config,
      {} as KeystoneClient,
      new IronicClient(config, { getWithBodyTimeoutMs: 200 }),
    );
  });

  afterEach(async () => {
    await app?.close();
    setGlobalDispatcher(previousDispatcher);
    await dispatcher?.destroy();
    if (upstream?.listening)
      await new Promise<void>((resolve, reject) =>
        upstream.close((error) => (error ? reject(error) : resolve())),
      );
  });

  it.each(['service', 'clean'])(
    'forwards the existing runbook through %s with the user token',
    async (action) => {
      const response = await app.inject({
        method: 'PUT',
        url: `${base}/${action}`,
        payload: { runbook: uuid },
      });
      expect(response.statusCode).toBe(204);
      expect(calls.find((call) => call.path.endsWith('/states/provision'))).toMatchObject({
        method: 'PUT',
        body: JSON.stringify({ target: action, runbook: uuid }),
        token: 'user-scoped-token',
      });
    },
  );

  it.each(['service', 'clean'])('audits a rejected %s runbook submission', async (action) => {
    provisionStatus = 409;
    const response = await app.inject({
      method: 'PUT',
      url: `${base}/${action}`,
      payload: { runbook: uuid },
    });
    expect(response.statusCode).toBe(409);
    expect(vi.mocked(audit).mock.calls.map(([, entry]) => entry)).toEqual([
      {
        action: `node.${action}.runbook`,
        nodeUuid: uuid,
        outcome: 'requested',
        detail: { runbook: uuid, submitted: uuid },
      },
      {
        action: `node.${action}.runbook`,
        nodeUuid: uuid,
        outcome: 'failed',
        detail: { runbook: uuid, submitted: uuid },
      },
    ]);
    expect(calls.filter((call) => call.path.endsWith('/states/provision'))).toHaveLength(1);
  });

  it('compares installed trust with the existing runbook, allowing extra certificates', async () => {
    fingerprints.push('a'.repeat(64));
    const response = await app.inject({ method: 'GET', url: `${base}/support-assist/trust` });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ready: true, runbook_uuid: uuid });
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
  });

  it('normalises uppercase colon-separated fingerprints', async () => {
    fingerprints = [fingerprint.toUpperCase().match(/../g)!.join(':')];
    const response = await app.inject(`${base}/support-assist/trust`);
    expect(response.statusCode).toBe(200);
    expect(response.json().ready).toBe(true);
  });

  it.each(['GET', 'POST'] as const)(
    'returns a clear error for malformed trust data on %s',
    async (method) => {
      fingerprints = ['invalid'];
      const response = await app.inject({
        method,
        url: `${base}/support-assist${method === 'GET' ? '/trust' : ''}`,
      });
      expect(response.statusCode).toBe(502);
      expect(response.json().error).toContain('invalid outbound HTTPS trust fingerprints');
      expect(calls.some((call) => call.method === 'POST')).toBe(false);
    },
  );

  it('reports malformed and missing runbooks without starting collection', async () => {
    runbookSteps = 'invalid';
    let response = await app.inject(`${base}/support-assist/trust`);
    expect(response.statusCode).toBe(406);
    expect(response.json().error).toContain('ramdisk-free certificate step');
    runbookStatus = 404;
    response = await app.inject(`${base}/support-assist/trust`);
    expect(response.statusCode).toBe(404);
  });

  it('blocks collection when trust discovery is not advertised', async () => {
    trustAdvertised = false;
    const response = await app.inject({ method: 'POST', url: `${base}/support-assist` });
    expect(response.statusCode).toBe(406);
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('restricts cleaning to the trust runbook while preserving general servicing', async () => {
    const clean = await app.inject({
      method: 'PUT',
      url: `${base}/clean`,
      payload: { runbook: 'nvme-secure-erase' },
    });
    expect(clean.statusCode).toBe(400);
    expect(calls.some((call) => call.path.endsWith('/states/provision'))).toBe(false);
    const service = await app.inject({
      method: 'PUT',
      url: `${base}/service`,
      payload: { runbook: 'nvme-secure-erase' },
    });
    expect(service.statusCode).toBe(204);
  });

  it('submits the checked runbook uuid when cleaning is requested by name', async () => {
    const response = await app.inject({
      method: 'PUT',
      url: `${base}/clean`,
      payload: { runbook: 'supportassist-client-trust' },
    });
    expect(response.statusCode).toBe(204);
    expect(calls.find((call) => call.path.endsWith('/states/provision'))?.body).toBe(
      JSON.stringify({ target: 'clean', runbook: uuid }),
    );
    expect(vi.mocked(audit).mock.calls.map(([, entry]) => entry.detail)).toEqual([
      { runbook: 'supportassist-client-trust', submitted: uuid },
      { runbook: 'supportassist-client-trust', submitted: uuid },
    ]);
  });
  it.each([
    [
      'an extra step',
      406,
      () => (runbookSteps = [...trustSteps(), { interface: 'deploy', step: 'erase_devices' }]),
    ],
    ['a non-idrac node', 406, () => (driver = 'redfish')],
    ['a different runbook', 400, () => undefined],
    ['a missing trust runbook', 404, () => (runbookStatus = 404)],
  ])('refuses to clean with %s and never submits', async (_name, status, arrange) => {
    arrange();
    const response = await app.inject({
      method: 'PUT',
      url: `${base}/clean`,
      payload: { runbook: _name === 'a different runbook' ? 'nvme-secure-erase' : uuid },
    });
    expect(response.statusCode).toBe(status);
    expect(calls.some((call) => call.path.endsWith('/states/provision'))).toBe(false);
    expect(vi.mocked(audit)).not.toHaveBeenCalled();
  });
  it('reports missing trust and blocks collection before accepting EULA', async () => {
    fingerprints = [];
    config.supportAssistAutoAcceptEula = true;
    const status = await app.inject({ method: 'GET', url: `${base}/support-assist/trust` });
    expect(status.json()).toEqual({ ready: false, runbook_uuid: uuid });
    const response = await app.inject({
      method: 'POST',
      url: `${base}/support-assist`,
      headers: { 'x-csrf-token': 'test-csrf-token' },
    });
    expect(response.statusCode).toBe(409);
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('stops when trust export fails or the runbook certificate is invalid', async () => {
    trustStatus = 500;
    let response = await app.inject({ method: 'GET', url: `${base}/support-assist/trust` });
    expect(response.statusCode).toBe(502);
    trustStatus = 200;
    runbookCertificate = 'invalid PEM';
    response = await app.inject({ method: 'GET', url: `${base}/support-assist/trust` });
    expect(response.statusCode).toBe(406);
    expect(calls.some((call) => call.method !== 'GET')).toBe(false);
  });

  it('lists the UUID directory without inventory, newest first, using storage credentials only', async () => {
    const response = await app.inject(`${base}/support-assist/archives`);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual([
      { name: archive, modified: '2026-01-02T12:00:00.000Z', size: 8 },
      { name: 'TSR20260101120000_ABC1234.zip', modified: '2026-01-01T12:00:00.000Z', size: 4 },
    ]);
    expect(calls.find((call) => call.path.endsWith('/methods'))?.token).toBe('user-scoped-token');
    expect(storageCalls).toEqual([
      {
        path: `/supportassist-archives/${uuid}/`,
        auth: `Basic ${Buffer.from('reader:test-password').toString('base64')}`,
        token: undefined,
      },
    ]);
    expect(storageHosts).toEqual([`cdn.north1.example.invalid:${(upstream.address() as AddressInfo).port}`]);
    expect(calls.some((call) => call.path.endsWith('/inventory'))).toBe(false);
    expect(response.body).not.toContain('test-password');
  });

  it('streams the selected archive as an attachment without changing its bytes', async () => {
    const response = await app.inject(`${base}/support-assist/archives/${archive}`);
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('application/zip');
    expect(response.headers['content-disposition']).toBe(`attachment; filename="${archive}"`);
    expect(response.headers['content-length']).toBe('8');
    expect(response.rawPayload).toEqual(Buffer.from([0x50, 0x4b, 0, 1, 2, 3, 4, 5]));
    expect(storageCalls.map((call) => call.path)).toEqual([`/supportassist-archives/${uuid}/${archive}`]);
    // fetch would otherwise ask for, and silently decode, a compressed body that no longer matches its length.
    expect(storageEncodings).toEqual(['identity']);
    expect(vi.mocked(audit).mock.calls.map(([, entry]) => entry.outcome)).toEqual(['requested', 'succeeded']);
  });

  it('delivers bytes before storage finishes and closes storage when the browser disconnects', async () => {
    streaming = true;
    const origin = await app.listen({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((resolve, reject) => {
      get(`${origin}${base}/support-assist/archives/${archive}`, (response) => {
        expect(response.statusCode).toBe(200);
        response.once('data', () => {
          response.destroy();
          resolve();
        });
        response.on('error', reject);
      }).on('error', reject);
    });
    await storageClosed;
    expect(vi.mocked(audit).mock.calls.map(([, entry]) => entry.outcome)).toEqual(['requested', 'failed']);
    expect(produced).toBeGreaterThan(0);
    expect(produced).toBeLessThan(4 * 1024 * 1024);
  });

  it('closes storage when the browser leaves before storage sends headers', async () => {
    hangArchive = true;
    const origin = await app.listen({ port: 0, host: '127.0.0.1' });
    const client = get(`${origin}${base}/support-assist/archives/${archive}`);
    client.on('error', () => undefined);
    await storageWaiting;
    client.destroy();
    // Without the early abort this waits for undici's 300 s headers timeout and the test times out.
    await storageClosed;
    await vi.waitFor(() =>
      expect(vi.mocked(audit).mock.calls.map(([, entry]) => entry.outcome)).toEqual(['requested', 'failed']),
    );
  });

  it('drops a compressed upstream length that no longer matches the decoded bytes', async () => {
    gzipArchive = true;
    const response = await app.inject(`${base}/support-assist/archives/${archive}`);
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-length']).not.toBe(
      String(gzipSync(Buffer.from([0x50, 0x4b, 0, 1, 2, 3, 4, 5])).length),
    );
    expect(response.rawPayload).toEqual(Buffer.from([0x50, 0x4b, 0, 1, 2, 3, 4, 5]));
  });

  it('audits a download that storage cuts short as failed, not succeeded', async () => {
    truncateArchive = true;
    const origin = await app.listen({ port: 0, host: '127.0.0.1' });
    const received = await new Promise<number>((resolve) => {
      get(`${origin}${base}/support-assist/archives/${archive}`, (response) => {
        expect(response.headers['content-length']).toBe('8');
        let bytes = 0;
        response.on('data', (chunk: Buffer) => (bytes += chunk.length));
        response.once('close', () => resolve(bytes));
        response.on('error', () => undefined);
      }).on('error', () => resolve(-1));
    });
    expect(received).toBeLessThan(8);
    await vi.waitFor(() =>
      expect(vi.mocked(audit).mock.calls.map(([, entry]) => entry.outcome)).toEqual(['requested', 'failed']),
    );
  });

  it('checks vendor permissions for both listing and direct downloads on every request', async () => {
    for (const status of [401, 403, 404]) {
      vendorStatus = status;
      for (const suffix of ['', `/${archive}`]) {
        expect((await app.inject(`${base}/support-assist/archives${suffix}`)).statusCode).toBe(status);
      }
    }
    expect(storageCalls).toEqual([]);
    expect(calls.filter((call) => call.path.endsWith('/methods'))).toHaveLength(6);
    vendorStatus = 200;
    authenticated = false;
    expect((await app.inject(`${base}/support-assist/archives/${archive}`)).statusCode).toBe(401);
  });

  it('refuses unsafe filenames and unsupported drivers before storage access', async () => {
    for (const name of [
      '%2e%2e%2fsecret',
      archive + '%0d%0aX-Test:evil',
      archive + '%0a',
      archive + '.tmp',
    ]) {
      expect((await app.inject(`${base}/support-assist/archives/${name}`)).statusCode).toBe(404);
    }
    supported = false;
    expect((await app.inject(`${base}/support-assist/archives/${archive}`)).statusCode).toBe(406);
    expect((await app.inject(`/api/nodes/unknown/${uuid}/support-assist/archives`)).statusCode).toBe(404);
    expect(storageCalls).toEqual([]);
  });

  it('only puts DNS-safe region names into the storage hostname, and says why others fail', () => {
    expect(archiveStoreFor(config, 'north1')?.url).toMatch(/^https:\/\/cdn\.north1\.example\.invalid:/);
    for (const region of ['evil.example.com', 'evil.example.com/', 'a@b', 'north1:443', 'north_1', '']) {
      expect(() => archiveStoreFor(config, region)).toThrow(HttpError);
    }
    expect(() => archiveStoreFor(config, 'north_1')).toThrow(/"north_1" cannot be used in the .* hostname/);
  });
  it('encodes a region that sits in the storage path instead of the hostname', () => {
    config.supportAssistArchive = {
      ...config.supportAssistArchive!,
      url: 'https://cdn.example.invalid/{region}/supportassist-archives/',
    };
    expect(archiveStoreFor(config, 'north_1')?.url).toBe(
      'https://cdn.example.invalid/north_1/supportassist-archives/',
    );
    for (const region of ['.', '..']) {
      expect(() => archiveStoreFor(config, region)).toThrow(/cannot be used in the .* path/);
    }
    expect(archiveStoreFor(config, 'a/../b')?.url).toBe(
      'https://cdn.example.invalid/a%2F..%2Fb/supportassist-archives/',
    );
  });
  it('reports unconfigured archive access without contacting storage', async () => {
    config.supportAssistArchive = null;
    const response = await app.inject(`${base}/support-assist/archives`);
    expect(response.statusCode).toBe(406);
    expect(response.json()).toEqual({ error: 'Archive downloads are not configured for this region.' });
    expect(storageCalls).toEqual([]);
  });

  it('requires a UUID before using a node identifier as a storage directory', async () => {
    for (const [value, status] of [
      ['node-1', 400],
      ['%2e%2e', 404], // The router normalizes dot segments before route matching.
      ['ABC1234', 400],
      ['%2e%2e%2fsecret', 400],
    ] as const) {
      for (const suffix of ['', `/${archive}`]) {
        expect(
          (await app.inject(`/api/nodes/north1/${value}/support-assist/archives${suffix}`)).statusCode,
        ).toBe(status);
      }
    }
    expect(storageCalls).toEqual([]);
  });

  it('keeps listing and downloads inside the authorized UUID directory', async () => {
    const other = 'aaaaaaaa-0000-4000-a000-00000000000a';
    const otherBase = `/api/nodes/north1/${other}/support-assist/archives`;
    expect((await app.inject(otherBase)).json()).toEqual([]);
    expect((await app.inject(`${otherBase}/${archive}`)).statusCode).toBe(404);
    expect(storageCalls.map((call) => call.path)).toEqual([
      `/supportassist-archives/${other}/`,
      `/supportassist-archives/${other}/${archive}`,
    ]);
    vendorStatus = 403;
    storageCalls = [];
    for (const suffix of ['', `/${archive}`]) {
      expect((await app.inject(`${otherBase}${suffix}`)).statusCode).toBe(403);
    }
    expect(storageCalls).toEqual([]);
  });

  it('returns an empty list for a missing node directory without trying the flat directory', async () => {
    storageStatus = 404;
    const response = await app.inject(`${base}/support-assist/archives`);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual([]);
    expect(storageCalls.map((call) => call.path)).toEqual([`/supportassist-archives/${uuid}/`]);
  });

  it('rejects an oversized archive index as unavailable storage', async () => {
    oversizedIndex = true;
    const response = await app.inject(`${base}/support-assist/archives`);
    expect(response.statusCode).toBe(502);
  });
  it('sanitizes storage errors and preserves a missing archive as 404', async () => {
    for (const status of [401, 403, 302, 500, 404]) {
      storageStatus = status;
      const response = await app.inject(`${base}/support-assist/archives/${archive}`);
      expect(response.statusCode).toBe(status === 404 ? 404 : 502);
      expect(response.body).not.toContain('sensitive');
      expect(response.headers['content-disposition']).toBeUndefined();
      expect(
        vi
          .mocked(audit)
          .mock.calls.slice(-2)
          .map(([, entry]) => entry.outcome),
      ).toEqual(['requested', 'failed']);
    }
  });

  it('reads EULA without accepting it and starts with Ironic defaults at the method path', async () => {
    expect((await app.inject(`${base}/support-assist/eula`)).json()).toEqual({
      accepted: false,
      auto_accept: false,
    });
    const started = await app.inject({ method: 'POST', url: `${base}/support-assist` });
    expect(started.statusCode).toBe(200);
    expect(started.json()).toEqual({ task_monitor: monitor });
    const collect = calls.find((call) => call.path.endsWith('/support_assist_collect'))!;
    expect(collect).toMatchObject({
      method: 'POST',
      body: '{}',
      token: 'user-scoped-token',
      version: '1.114',
    });
    expect(calls.some((call) => call.path.includes('accept_eula'))).toBe(false);
  });

  it('auto-accepts only on a CSRF-protected collection POST and audits it as automatic', async () => {
    config.supportAssistAutoAcceptEula = true;
    app.addHook('onRequest', async (request) => verifyCsrf(request));
    expect((await app.inject(`${base}/support-assist/eula`)).json()).toEqual({
      accepted: false,
      auto_accept: true,
    });
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
    const start = { method: 'POST', url: `${base}/support-assist` } as const;
    expect((await app.inject(start)).statusCode).toBe(403);
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
    expect((await app.inject({ ...start, headers: { 'x-csrf-token': 'test-csrf-token' } })).statusCode).toBe(
      200,
    );
    const [accept, collect] = calls.filter((call) => call.method === 'POST');
    expect(accept!.path).toMatch(/support_assist_accept_eula$/);
    expect(collect!.path).toMatch(/support_assist_collect$/);
    expect(accept).toMatchObject({ method: 'POST', body: '{}', token: 'user-scoped-token' });
    expect(vi.mocked(audit).mock.calls.map(([, entry]) => entry)).toContainEqual({
      action: 'node.supportAssist.acceptEula',
      nodeUuid: uuid,
      outcome: 'succeeded',
      detail: { automatic: true },
    });
  });

  it('accepts EULA only through an explicit POST with the user token and audits the result', async () => {
    const response = await app.inject({ method: 'POST', url: `${base}/support-assist/eula` });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ token: '**redacted**' });
    expect(calls.find((call) => call.path.endsWith('/support_assist_accept_eula'))).toMatchObject({
      method: 'POST',
      body: '{}',
      token: 'user-scoped-token',
      version: '1.114',
    });
    expect(vi.mocked(audit).mock.calls.map(([, entry]) => entry)).toEqual([
      { action: 'node.supportAssist.acceptEula', nodeUuid: uuid, outcome: 'requested' },
      { action: 'node.supportAssist.acceptEula', nodeUuid: uuid, outcome: 'succeeded' },
    ]);
    expect(calls.some((call) => call.path.endsWith('/support_assist_collect'))).toBe(false);
  });

  it('preserves EULA acceptance errors and audits failure', async () => {
    acceptStatus = 403;
    const response = await app.inject({ method: 'POST', url: `${base}/support-assist/eula` });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: 'Acceptance denied' });
    expect(vi.mocked(audit).mock.calls.map(([, entry]) => entry.outcome)).toEqual(['requested', 'failed']);
  });

  it('requires authentication and an advertised POST method before accepting EULA', async () => {
    authenticated = false;
    expect((await app.inject({ method: 'POST', url: `${base}/support-assist/eula` })).statusCode).toBe(401);
    authenticated = true;
    vendorStatus = 403;
    expect((await app.inject({ method: 'POST', url: `${base}/support-assist/eula` })).statusCode).toBe(403);
    vendorStatus = 200;
    supported = false;
    expect((await app.inject({ method: 'POST', url: `${base}/support-assist/eula` })).statusCode).toBe(406);
    expect(calls.some((call) => call.path.endsWith('/support_assist_accept_eula'))).toBe(false);
  });

  it('sends polling arguments as a GET JSON body, preserves terminal failures and redacts responses', async () => {
    const response = await app.inject({
      method: 'POST',
      url: `${base}/support-assist/job`,
      payload: { task_monitor: monitor },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      task_state: 'Failed',
      is_processing: false,
      token: '**redacted**',
    });
    expect(calls.find((call) => call.path.endsWith('/get_job_status'))).toMatchObject({
      method: 'GET',
      body: JSON.stringify({ task_monitor: monitor }),
      token: 'user-scoped-token',
      version: '1.114',
    });
  });

  it('sends Ironic calls through the global dispatcher, GET-with-body polling included', async () => {
    const response = await app.inject({
      method: 'POST',
      url: `${base}/support-assist/job`,
      payload: { task_monitor: monitor },
    });
    expect(response.statusCode).toBe(200);
    expect(calls.map((call) => call.path)).toContainEqual(expect.stringMatching(/\/get_job_status$/));
    expect(new Set(connectedHosts)).toEqual(new Set(['ironic.north1.example.invalid']));
  });

  it('propagates job permission errors', async () => {
    jobStatus = 403;
    const response = await app.inject({
      method: 'POST',
      url: `${base}/support-assist/job`,
      payload: { task_monitor: monitor },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json().error).toBe('Job access denied');
  });

  it('fails a hung job poll with 504 instead of waiting forever', async () => {
    hangJob = true;
    const response = await app.inject({
      method: 'POST',
      url: `${base}/support-assist/job`,
      payload: { task_monitor: monitor },
    });
    expect(response.statusCode).toBe(504);
    expect(response.json()).toEqual({ error: 'Ironic did not respond in time.' });
  });
  it('audits a collection Ironic rejects as failed', async () => {
    collectStatus = 409;
    expect((await app.inject({ method: 'POST', url: `${base}/support-assist` })).statusCode).toBe(409);
    expect(vi.mocked(audit).mock.calls.map(([, entry]) => [entry.action, entry.outcome])).toEqual([
      ['node.supportAssist.start', 'requested'],
      ['node.supportAssist.start', 'failed'],
    ]);
  });
  it('refuses SupportAssist on non-idrac drivers even when the methods are advertised', async () => {
    driver = 'redfish';
    expect((await app.inject({ method: 'POST', url: `${base}/support-assist` })).statusCode).toBe(406);
    expect((await app.inject(`${base}/support-assist/eula`)).statusCode).toBe(406);
    expect((await app.inject({ method: 'POST', url: `${base}/support-assist/eula` })).statusCode).toBe(406);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `${base}/support-assist/job`,
          payload: { task_monitor: monitor },
        })
      ).statusCode,
    ).toBe(406);
    expect((await app.inject(`${base}/support-assist/archives`)).statusCode).toBe(406);
    expect(
      calls.some((call) =>
        /\/(support_assist_(collect|accept_eula|get_eula_status)|get_job_status)$/.test(call.path),
      ),
    ).toBe(false);
    expect(storageCalls).toEqual([]);
  });
  it('rejects invalid monitors before contacting Ironic', async () => {
    for (const task_monitor of ['https://other.example.com/job', '/redfish/v1/TaskService/Tasks/../x', '']) {
      expect(
        (await app.inject({ method: 'POST', url: `${base}/support-assist/job`, payload: { task_monitor } }))
          .statusCode,
      ).toBe(400);
    }
    expect(calls).toHaveLength(0);
  });

  it('requires a session and discovers the required verbs before starting', async () => {
    authenticated = false;
    expect((await app.inject(`${base}/support-assist/eula`)).statusCode).toBe(401);
    vi.mocked(audit).mockClear();
    authenticated = true;
    supported = false;
    expect((await app.inject({ method: 'POST', url: `${base}/support-assist` })).statusCode).toBe(406);
    expect(calls.some((call) => call.path.endsWith('/support_assist_collect'))).toBe(false);
    expect((await app.inject(`${base}/support-assist/old-id/download`)).statusCode).toBe(404);
  });
});
