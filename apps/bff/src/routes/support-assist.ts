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

import {
  SUPPORT_ASSIST_METHODS,
  SUPPORT_ASSIST_ARCHIVE_NAME,
  SUPPORT_ASSIST_DRIVER,
  SUPPORT_ASSIST_TRUST_RUNBOOK,
  RunbookSchema,
  SupportAssistTaskSchema,
  supportsSupportAssist,
  supportsSupportAssistEulaAcceptance,
  type VendorPassthruMethods,
} from '@nodedash/shared';
import { Readable } from 'node:stream';
import { createHash, X509Certificate } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit.ts';
import type { Config } from '../config.ts';
import { archiveFile, archiveStoreFor, listArchives } from '../support-assist-archives.ts';
import { badRequest, unsupported, HttpError } from '../errors.ts';
import type { IronicClient, IronicTarget } from '../ironic.ts';
import type { KeystoneClient } from '../keystone.ts';
import { ironicTarget, nodePath } from '../node-request.ts';

interface NodeParams {
  region: string;
  uuid: string;
}

export function registerSupportAssistRoutes(
  app: FastifyInstance,
  config: Config,
  keystone: KeystoneClient,
  ironic: IronicClient,
): void {
  async function methodsFor(target: IronicTarget, uuid: string): Promise<VendorPassthruMethods> {
    return ironic.json<VendorPassthruMethods>(target, nodePath(uuid, '/vendor_passthru/methods'));
  }
  async function driverFor(target: IronicTarget, uuid: string) {
    const node = await ironic.json<{ driver?: string }>(target, nodePath(uuid), {
      query: { fields: 'driver' },
    });
    return node.driver;
  }
  async function requireSupportAssistDriver(target: IronicTarget, uuid: string) {
    if ((await driverFor(target, uuid)) !== SUPPORT_ASSIST_DRIVER) {
      throw unsupported('This node’s driver does not offer SupportAssist.');
    }
  }
  /** Driver and advertised methods, the inputs to the shared SupportAssist rules. */
  async function capabilityFor(target: IronicTarget, uuid: string) {
    const [driver, methods] = await Promise.all([driverFor(target, uuid), methodsFor(target, uuid)]);
    return {
      supported: supportsSupportAssist(driver, methods),
      canAcceptEula: supportsSupportAssistEulaAcceptance(driver, methods),
    };
  }
  function methodPath(uuid: string, method: string) {
    return nodePath(uuid, `/vendor_passthru/${method}`);
  }

  async function trustStatus(target: IronicTarget, uuid: string) {
    await requireSupportAssistDriver(target, uuid);
    const { capabilities } = await ironic.capabilities(target.endpoint);
    if (!capabilities.runbooks) throw unsupported('This Ironic API does not support runbooks.');
    const methods = await methodsFor(target, uuid);
    if (!methods[SUPPORT_ASSIST_METHODS.trust]?.http_methods.includes('GET')) {
      throw unsupported('This Ironic driver does not support reading outbound HTTPS trust.');
    }
    const runbook = RunbookSchema.parse(
      await ironic.json(target, `/v1/runbooks/${SUPPORT_ASSIST_TRUST_RUNBOOK}`),
    );
    const step = runbook.steps[0];
    if (
      runbook.disable_ramdisk !== true ||
      runbook.steps.length !== 1 ||
      step?.interface !== 'management' ||
      step.step !== 'add_client_trust_certificate'
    ) {
      throw unsupported(
        'The SupportAssist trust runbook must contain only the ramdisk-free certificate step.',
      );
    }
    const pem = step.args?.certificate;
    const certificates =
      typeof pem === 'string'
        ? [...pem.matchAll(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g)]
        : [];
    if (
      !certificates.length ||
      typeof pem !== 'string' ||
      pem.replace(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g, '').trim()
    ) {
      throw unsupported('The SupportAssist trust runbook contains an invalid certificate bundle.');
    }
    let required: string[];
    try {
      required = certificates.map(([certificate]) =>
        createHash('sha256').update(new X509Certificate(certificate).raw).digest('hex'),
      );
    } catch {
      throw unsupported('The SupportAssist trust runbook contains an invalid certificate bundle.');
    }
    const { fingerprints } = z
      .object({ fingerprints: z.array(z.string().regex(/^[a-f0-9]{64}$/)) })
      .parse(await ironic.json(target, methodPath(uuid, SUPPORT_ASSIST_METHODS.trust)));
    return {
      ready: required.every((fingerprint) => fingerprints.includes(fingerprint)),
      runbook_uuid: runbook.uuid,
    };
  }

  app.get<{ Params: NodeParams }>('/api/nodes/:region/:uuid/support-assist/trust', async (request) =>
    trustStatus(await ironicTarget(keystone, request), request.params.uuid),
  );

  app.get<{ Params: NodeParams }>('/api/nodes/:region/:uuid/vendor-passthru/methods', async (request) => {
    const target = await ironicTarget(keystone, request);
    return methodsFor(target, request.params.uuid);
  });

  /** POSTs a vendor method, auditing the request and whether Ironic accepted it. */
  async function auditedPost(
    request: FastifyRequest<{ Params: NodeParams }>,
    target: IronicTarget,
    method: string,
    action: string,
    detail?: Record<string, unknown>,
  ) {
    const record = (outcome: 'requested' | 'succeeded' | 'failed') =>
      audit(request, { action, nodeUuid: request.params.uuid, outcome, ...(detail && { detail }) });
    record('requested');
    try {
      const result = await ironic.json(target, methodPath(request.params.uuid, method), {
        method: 'POST',
        body: {},
      });
      record('succeeded');
      return result;
    } catch (error) {
      record('failed');
      throw error;
    }
  }
  const acceptEula = (request: FastifyRequest<{ Params: NodeParams }>, target: IronicTarget, auto: boolean) =>
    auditedPost(
      request,
      target,
      SUPPORT_ASSIST_METHODS.acceptEula,
      'node.supportAssist.acceptEula',
      auto ? { automatic: true } : undefined,
    );
  const eulaStatus = (target: IronicTarget, uuid: string) =>
    ironic.json<{ accepted: boolean }>(target, methodPath(uuid, SUPPORT_ASSIST_METHODS.eula));

  app.get<{ Params: NodeParams }>('/api/nodes/:region/:uuid/support-assist/eula', async (request) => {
    const { uuid } = request.params;
    const target = await ironicTarget(keystone, request);
    await requireSupportAssistDriver(target, uuid);
    const status = await eulaStatus(target, uuid);
    return { ...status, auto_accept: config.supportAssistAutoAcceptEula };
  });
  app.post<{ Params: NodeParams }>('/api/nodes/:region/:uuid/support-assist/eula', async (request) => {
    const target = await ironicTarget(keystone, request);
    if (!(await capabilityFor(target, request.params.uuid)).canAcceptEula) {
      throw unsupported('This node’s driver does not offer SupportAssist EULA acceptance.');
    }
    return acceptEula(request, target, false);
  });
  app.post<{ Params: NodeParams }>('/api/nodes/:region/:uuid/support-assist', async (request) => {
    const target = await ironicTarget(keystone, request);
    const { uuid } = request.params;
    const { supported, canAcceptEula } = await capabilityFor(target, uuid);
    if (!supported) {
      throw unsupported('This node’s driver does not offer the required SupportAssist methods.');
    }
    if (!(await trustStatus(target, uuid)).ready) {
      throw new HttpError(
        409,
        'conflict',
        'SupportAssist HTTPS trust is missing. Run supportassist-client-trust before collection.',
      );
    }
    if (config.supportAssistAutoAcceptEula && canAcceptEula) {
      const status = await eulaStatus(target, uuid);
      if (status.accepted === false) await acceptEula(request, target, true);
    }
    // Ironic owns the collection defaults and the configured upload destination.
    return auditedPost(request, target, SUPPORT_ASSIST_METHODS.collect, 'node.supportAssist.start');
  });

  async function archiveAccess(request: FastifyRequest<{ Params: NodeParams }>) {
    const { uuid } = request.params;
    if (!z.uuid().safeParse(uuid).success) throw badRequest('A node UUID is required for archive access.');
    const target = await ironicTarget(keystone, request);
    // This call is the authorization check: Ironic enforces baremetal:node:vendor_passthru on every request.
    if (!(await capabilityFor(target, request.params.uuid)).supported) {
      throw unsupported('This node’s driver does not offer the required SupportAssist methods.');
    }
    const store = archiveStoreFor(config, request.params.region);
    if (!store) throw unsupported('Archive downloads are not configured for this region.');
    return { store, uuid };
  }

  app.get<{ Params: NodeParams }>('/api/nodes/:region/:uuid/support-assist/archives', async (request) => {
    const { store, uuid } = await archiveAccess(request);
    return listArchives(store, uuid);
  });

  app.get<{ Params: NodeParams & { name: string } }>(
    '/api/nodes/:region/:uuid/support-assist/archives/:name',
    async (request, reply) => {
      const { store, uuid } = await archiveAccess(request);
      const { name } = request.params;
      if (!SUPPORT_ASSIST_ARCHIVE_NAME.test(name)) {
        throw new HttpError(404, 'not_found', 'Archive not found for this node.');
      }
      const record = (outcome: 'requested' | 'succeeded' | 'failed') =>
        audit(request, {
          action: 'node.supportAssist.download',
          nodeUuid: uuid,
          outcome,
          detail: { filename: name },
        });
      record('requested');
      // Several stream events can end a download; only the first is audited.
      let finished = false;
      const finish = (outcome: 'succeeded' | 'failed') => {
        if (!finished) record(outcome);
        finished = true;
      };
      // Aborting closes the storage connection, whichever side ends first.
      const storage = new AbortController();
      let body: Readable | undefined;
      // Registered before storage answers, so a browser that leaves while storage is still sending headers
      // closes that connection too. Completion means sent by this server, not saved by the browser.
      reply.raw.once('close', () => {
        storage.abort();
        body?.destroy();
        finish(reply.raw.writableFinished ? 'succeeded' : 'failed');
      });
      let response;
      try {
        response = await archiveFile(store, uuid, name, storage.signal);
      } catch (error) {
        finish('failed');
        throw error;
      }
      if (reply.raw.destroyed) {
        finish('failed');
        return reply;
      }
      body = response.body ? Readable.fromWeb(response.body) : Readable.from([]);
      reply.raw.once('finish', () => finish('succeeded'));
      // A truncated or reset storage response errors the stream rather than ending it.
      body.once('error', () => finish('failed'));
      reply.type('application/zip').header('Content-Disposition', `attachment; filename="${name}"`);
      reply.header('X-Content-Type-Options', 'nosniff');
      // fetch decodes a compressed body that storage sends despite Accept-Encoding: identity, so the
      // upstream length would not match the bytes sent; fall back to chunked encoding then.
      const length = response.headers.get('content-length');
      const encoding = response.headers.get('content-encoding');
      if (length && (!encoding || encoding === 'identity')) reply.header('Content-Length', length);
      return reply.send(body);
    },
  );

  // Browser fetch cannot send a GET body. Only this BFF-to-Ironic call uses one.
  app.post<{ Params: NodeParams }>('/api/nodes/:region/:uuid/support-assist/job', async (request) => {
    const parsed = SupportAssistTaskSchema.safeParse(request.body);
    if (!parsed.success) throw badRequest('Enter a Redfish task monitor or Dell job path.');
    const { uuid } = request.params;
    const target = await ironicTarget(keystone, request);
    await requireSupportAssistDriver(target, uuid);
    return ironic.json(target, methodPath(uuid, SUPPORT_ASSIST_METHODS.job), {
      method: 'GET',
      body: parsed.data,
    });
  });
}
