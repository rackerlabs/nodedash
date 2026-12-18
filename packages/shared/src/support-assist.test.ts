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

import { describe, expect, it } from 'vitest';
import {
  SUPPORT_ASSIST_METHODS,
  SupportAssistCertificatesSchema,
  SupportAssistJobSchema,
  SupportAssistStartSchema,
  SUPPORT_ASSIST_TRUST_RUNBOOK,
  checkSupportAssistCleanRequest,
  checkSupportAssistTrustRunbook,
  supportAssistTaskPath,
  supportsSupportAssist,
  supportsSupportAssistEulaAcceptance,
} from './support-assist.ts';

describe('SupportAssist certificate bundles', () => {
  const certificate = '-----BEGIN CERTIFICATE-----\nYWJjZA==\n-----END CERTIFICATE-----';

  it('extracts certificates with surrounding and inter-certificate whitespace', () => {
    expect(SupportAssistCertificatesSchema.parse(` \n${certificate}\t${certificate}\n`)).toEqual([
      certificate,
      certificate,
    ]);
  });

  it.each([
    '',
    ' \t',
    '-----BEGIN CERTIFICATE-----\n-----END CERTIFICATE-----',
    '-----BEGIN CERTIFICATE-----YWJjZA==-----END CERTIFICATE-----',
    '-----BEGIN CERTIFICATE-----\nYWJjZA==',
    certificate + 'junk',
    'junk' + certificate,
    certificate.replace('YWJjZA==', 'invalid!'),
    certificate + '-----END CERTIFICATE-----',
  ])('rejects malformed certificate bundles: %j', (pem) => {
    expect(SupportAssistCertificatesSchema.safeParse(pem).success).toBe(false);
  });

  it('rejects repeated malformed boundaries without backtracking', () => {
    for (const pem of [
      '-----BEGIN CERTIFICATE-----' +
        ' \t\t-----END CERTIFICATE----------BEGIN CERTIFICATE-----'.repeat(10_000),
      '-----BEGIN CERTIFICATE----- \t-----END CERTIFICATE-----' +
        ' -----BEGIN CERTIFICATE----- \t-----END CERTIFICATE-----'.repeat(10_000) +
        '!',
    ]) {
      expect(SupportAssistCertificatesSchema.safeParse(pem).success).toBe(false);
    }
  });
});

describe('supportsSupportAssistEulaAcceptance', () => {
  it('requires POST on the acceptance method', () => {
    expect(
      supportsSupportAssistEulaAcceptance('idrac', {
        [SUPPORT_ASSIST_METHODS.acceptEula]: { http_methods: ['GET', 'POST'] },
      }),
    ).toBe(true);
    expect(
      supportsSupportAssistEulaAcceptance('idrac', {
        [SUPPORT_ASSIST_METHODS.acceptEula]: { http_methods: ['GET'] },
      }),
    ).toBe(false);
    expect(
      supportsSupportAssistEulaAcceptance('idrac', {
        [SUPPORT_ASSIST_METHODS.acceptEula]: { http_methods: [] },
        [SUPPORT_ASSIST_METHODS.collect]: { http_methods: ['POST'] },
      }),
    ).toBe(false);
  });

  it('does not offer acceptance when the method or discovery data is missing', () => {
    expect(supportsSupportAssistEulaAcceptance('idrac', {})).toBe(false);
    expect(supportsSupportAssistEulaAcceptance('idrac', null)).toBe(false);
    expect(supportsSupportAssistEulaAcceptance('idrac', undefined)).toBe(false);
  });
});

describe('supportsSupportAssist', () => {
  const methods = {
    [SUPPORT_ASSIST_METHODS.eula]: { http_methods: ['GET'] },
    [SUPPORT_ASSIST_METHODS.collect]: { http_methods: ['POST'] },
    [SUPPORT_ASSIST_METHODS.job]: { http_methods: ['GET'] },
    [SUPPORT_ASSIST_METHODS.trust]: { http_methods: ['GET'] },
    [SUPPORT_ASSIST_METHODS.acceptEula]: { http_methods: ['POST'] },
  };

  it('is offered only on idrac nodes, even when another driver advertises the methods', () => {
    expect(supportsSupportAssist('idrac', methods)).toBe(true);
    expect(supportsSupportAssist('redfish', methods)).toBe(false);
    expect(supportsSupportAssist(undefined, methods)).toBe(false);
    expect(supportsSupportAssistEulaAcceptance('redfish', methods)).toBe(false);
  });
  it('requires outbound trust discovery', () => {
    expect(
      supportsSupportAssist('idrac', { ...methods, [SUPPORT_ASSIST_METHODS.trust]: { http_methods: [] } }),
    ).toBe(false);
  });
});

describe('SupportAssist start handle', () => {
  it('accepts whatever handle Ironic returns', () => {
    for (const task_monitor of [
      'https://192.0.2.10/redfish/v1/TaskService/TaskMonitors/JID_1',
      '/redfish/v1/Managers/iDRAC.Embedded.1/Jobs/JID_1',
    ]) {
      expect(SupportAssistStartSchema.parse({ task_monitor }).task_monitor).toBe(task_monitor);
    }
    expect(SupportAssistStartSchema.parse({}).task_monitor).toBe('');
    expect(SupportAssistStartSchema.parse(null).task_monitor).toBe('');
  });

  it('reduces an absolute monitor URL to its path', () => {
    expect(supportAssistTaskPath(' https://192.0.2.10/redfish/v1/TaskService/TaskMonitors/JID_1 ')).toBe(
      '/redfish/v1/TaskService/TaskMonitors/JID_1',
    );
    expect(supportAssistTaskPath('/redfish/v1/TaskService/Tasks/JID_1')).toBe(
      '/redfish/v1/TaskService/Tasks/JID_1',
    );
  });
});

describe('SupportAssist job status', () => {
  it('does not reject a poll result because of the echoed handle format', () => {
    const job = {
      task_monitor: 'https://192.0.2.10/redfish/v1/TaskService/TaskMonitors/JID_1',
      is_processing: true,
      task_state: 'Running',
      task_status: 'OK',
      percent_complete: 10,
      job_state: 'Running',
      messages: [],
    };
    expect(SupportAssistJobSchema.parse(job).is_processing).toBe(true);
  });
});

describe('SupportAssist trust runbook rules', () => {
  const certificate = '-----BEGIN CERTIFICATE-----\nYWJjZA==\n-----END CERTIFICATE-----';
  const uuid = '12345678-1234-4234-8234-123456789abc';
  const trustRunbook = (overrides: Record<string, unknown> = {}) => ({
    uuid,
    name: SUPPORT_ASSIST_TRUST_RUNBOOK,
    disable_ramdisk: true,
    steps: [{ interface: 'management', step: 'add_client_trust_certificate', args: { certificate } }],
    ...overrides,
  });
  it('accepts the approved single-step runbook and returns its certificates', () => {
    expect(checkSupportAssistTrustRunbook(trustRunbook())).toEqual({
      ok: true,
      uuid,
      certificates: [certificate],
    });
  });
  it.each([
    ['an extra step', { steps: [...trustRunbook().steps, { interface: 'deploy', step: 'erase_devices' }] }],
    ['a different step', { steps: [{ interface: 'deploy', step: 'erase_devices', args: {} }] }],
    ['a ramdisk', { disable_ramdisk: false }],
    ['no steps', { steps: [] }],
    ['a non-object body', 'invalid'],
  ])('rejects %s with 406', (_name, override) => {
    const raw = typeof override === 'string' ? override : trustRunbook(override);
    expect(checkSupportAssistTrustRunbook(raw)).toMatchObject({ ok: false, status: 406 });
  });
  it('rejects an invalid certificate bundle with 406', () => {
    const steps = [
      { interface: 'management', step: 'add_client_trust_certificate', args: { certificate: 'x' } },
    ];
    expect(checkSupportAssistTrustRunbook(trustRunbook({ steps }))).toMatchObject({
      ok: false,
      status: 406,
      message: expect.stringContaining('certificate bundle'),
    });
  });
  describe('cleaning requests', () => {
    const request = (input: Partial<Parameters<typeof checkSupportAssistCleanRequest>[0]> = {}) =>
      checkSupportAssistCleanRequest({
        driver: 'idrac',
        runbookRef: SUPPORT_ASSIST_TRUST_RUNBOOK,
        trustRunbook: trustRunbook(),
        ...input,
      });
    it.each([SUPPORT_ASSIST_TRUST_RUNBOOK, uuid])('allows the trust runbook by %s', (runbookRef) => {
      expect(request({ runbookRef })).toEqual({ ok: true, runbookUuid: uuid });
    });
    it('rejects any other runbook with 400', () => {
      expect(request({ runbookRef: 'nvme-secure-erase' })).toMatchObject({ ok: false, status: 400 });
    });
    it('rejects a non-idrac node with 406 before looking at the runbook', () => {
      expect(request({ driver: 'redfish', runbookRef: 'nvme-secure-erase' })).toMatchObject({
        ok: false,
        status: 406,
      });
    });
    it('rejects a trust runbook that was edited to add a step with 406', () => {
      const steps = [...trustRunbook().steps, { interface: 'deploy', step: 'erase_devices' }];
      expect(request({ trustRunbook: trustRunbook({ steps }) })).toMatchObject({ ok: false, status: 406 });
    });
  });
});
