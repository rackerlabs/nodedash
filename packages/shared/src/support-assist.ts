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

import { z } from 'zod';
import { toneLookup } from './tone.ts';
import type { IronicNode } from './ironic.ts';
import { RunbookSchema } from './ironic.ts';
import { canRunCleanSteps, canRunServiceSteps } from './nodes.ts';

/** Methods provided by the downstream Ironic idrac vendor interface. */
export const SUPPORT_ASSIST_METHODS = {
  eula: 'support_assist_get_eula_status',
  acceptEula: 'support_assist_accept_eula',
  collect: 'support_assist_collect',
  job: 'get_job_status',
  trust: 'get_client_trust_certificate_fingerprints',
} as const;

/** SupportAssist is a Dell feature, so only idrac nodes offer it. */
export const SUPPORT_ASSIST_DRIVER = 'idrac';
export const SUPPORT_ASSIST_TRUST_RUNBOOK = 'supportassist-client-trust';
export const SupportAssistTrustRunbookSchema = RunbookSchema.refine(
  (runbook) =>
    runbook.disable_ramdisk === true &&
    runbook.steps.length === 1 &&
    runbook.steps[0]?.interface === 'management' &&
    runbook.steps[0]?.step === 'add_client_trust_certificate',
  'The SupportAssist trust runbook must contain only the ramdisk-free certificate step.',
);
export const SupportAssistCertificatesSchema = z.string().transform((pem, ctx) => {
  const begin = '-----BEGIN CERTIFICATE-----';
  const end = '-----END CERTIFICATE-----';
  // Split on literal boundaries so malformed bundles cannot trigger regex backtracking.
  const blocks = pem.split(end);
  const trailing = blocks.pop()!;
  const certificates = blocks.map((block) => block.trimStart());
  if (
    !certificates.length ||
    trailing.trim() ||
    certificates.some((certificate) => {
      const body = certificate.slice(begin.length);
      return !certificate.startsWith(begin) || !/^\s/.test(body) || !/^[A-Za-z0-9+/=\s]+$/.test(body.trim());
    })
  ) {
    ctx.addIssue({ code: 'custom', message: 'Invalid certificate bundle.' });
    return z.NEVER;
  }
  return certificates.map((certificate) => certificate + end);
});
/** A rule rejection with the HTTP status both the BFF and the mock must answer with. */
export interface SupportAssistRuleFailure {
  ok: false;
  status: 400 | 406;
  message: string;
}
const TRUST_RUNBOOK_SHAPE =
  'The SupportAssist trust runbook must contain only the ramdisk-free certificate step.';
const TRUST_RUNBOOK_CERTIFICATES = 'The SupportAssist trust runbook contains an invalid certificate bundle.';
/** Validates the runbook Ironic returned for the trust runbook: shape first, then its certificate bundle. */
export function checkSupportAssistTrustRunbook(
  raw: unknown,
): { ok: true; uuid: string; certificates: string[] } | SupportAssistRuleFailure {
  const runbook = SupportAssistTrustRunbookSchema.safeParse(raw);
  if (!runbook.success) return { ok: false, status: 406, message: TRUST_RUNBOOK_SHAPE };
  const certificates = SupportAssistCertificatesSchema.safeParse(runbook.data.steps[0]?.args?.certificate);
  if (!certificates.success) return { ok: false, status: 406, message: TRUST_RUNBOOK_CERTIFICATES };
  return { ok: true, uuid: runbook.data.uuid, certificates: certificates.data };
}
/**
 * Manual cleaning is offered only for trust preparation, so the request must name the trust runbook, the
 * runbook must still be the approved single step, and the node must be an idrac node.
 */
export function checkSupportAssistCleanRequest(input: {
  driver: string | null | undefined;
  runbookRef: string;
  trustRunbook: unknown;
}): { ok: true; runbookUuid: string } | SupportAssistRuleFailure {
  if (input.driver !== SUPPORT_ASSIST_DRIVER) {
    return { ok: false, status: 406, message: 'This node’s driver does not offer SupportAssist.' };
  }
  const runbook = checkSupportAssistTrustRunbook(input.trustRunbook);
  if (!runbook.ok) return runbook;
  if (input.runbookRef !== SUPPORT_ASSIST_TRUST_RUNBOOK && input.runbookRef !== runbook.uuid) {
    return { ok: false, status: 400, message: `Cleaning is restricted to ${SUPPORT_ASSIST_TRUST_RUNBOOK}.` };
  }
  return { ok: true, runbookUuid: runbook.uuid };
}
export const SupportAssistFingerprintsSchema = z.object({
  fingerprints: z.array(
    z
      .string()
      .transform((value) => value.replaceAll(':', '').toLowerCase())
      .pipe(z.string().regex(/^[a-f0-9]{64}$/)),
  ),
});
export const SupportAssistTrustSchema = z.object({
  ready: z.boolean(),
  runbook_uuid: z.string(),
});

/** Provision trust only through states supported by the deployed service API. */
export function supportAssistTrustAction(
  node: Pick<IronicNode, 'provision_state' | 'target_provision_state' | 'maintenance'>,
): 'service' | 'clean' {
  if (node.maintenance || node.target_provision_state) {
    throw new Error('Trust is missing. Wait for the node operation to finish and resolve maintenance first.');
  }
  const row = {
    provisionState: node.provision_state ?? null,
    targetProvisionState: node.target_provision_state ?? null,
    maintenance: node.maintenance ?? false,
  };
  if (canRunServiceSteps(row).allowed) return 'service';
  if (canRunCleanSteps(row).allowed) return 'clean';
  throw new Error(
    `Trust is missing. Run ${SUPPORT_ASSIST_TRUST_RUNBOOK} when the node is active or manageable; current state: ${node.provision_state}.`,
  );
}

/** Ironic owns the operation, including waits and holds, after submission. */
export function supportAssistTrustProgress(node: IronicNode, action: 'service' | 'clean'): boolean {
  const state = node.provision_state;
  if (state === 'service failed' || state === 'clean failed') {
    throw new Error(
      node.last_error || `Trust preparation stopped in ${state}. Inspect the node before retrying.`,
    );
  }
  if (node.maintenance) {
    throw new Error('Trust preparation entered maintenance. Inspect the node before retrying.');
  }
  if (state === (action === 'service' ? 'active' : 'manageable') && !node.target_provision_state) return true;
  const pending =
    action === 'service'
      ? ['servicing', 'service wait', 'service hold']
      : ['cleaning', 'clean wait', 'clean hold'];
  if (!pending.includes(state ?? '')) {
    throw new Error(`Trust preparation stopped in ${state}. Inspect the node before retrying.`);
  }
  return false;
}

// Require the whole filename, including rejection of a trailing newline.
export const SUPPORT_ASSIST_ARCHIVE_NAME = /^TSR[0-9]{14}_[A-Za-z0-9]+\.zip(?![\s\S])/;

export const SupportAssistArchivesSchema = z.array(
  z.object({
    name: z.string().regex(SUPPORT_ASSIST_ARCHIVE_NAME),
    modified: z.iso.datetime(),
    size: z.number().int().nonnegative(),
  }),
);
export type SupportAssistArchive = z.infer<typeof SupportAssistArchivesSchema>[number];

export const SupportAssistEulaSchema = z.object({
  accepted: z.boolean(),
  auto_accept: z.boolean().optional(),
});
// The only handles Ironic's get_job_status accepts.
export const SupportAssistTaskSchema = z.object({
  task_monitor: z
    .string()
    .regex(
      /^\/redfish\/v1\/(?:TaskService\/(?:TaskMonitors|Tasks)|Managers\/iDRAC\.Embedded\.1\/Oem\/Dell\/Jobs)\/[A-Za-z0-9_-]+$/,
      'Enter a Redfish task monitor or Dell job path.',
    ),
});
// A successful start means the job is running on the BMC, so its handle is never rejected here.
export const SupportAssistStartSchema = z.looseObject({ task_monitor: z.string().catch('') }).catch({
  task_monitor: '',
});
/** Reduces an absolute monitor URL to the node-relative path Ironic polls. */
export function supportAssistTaskPath(raw: string): string {
  const value = raw.trim();
  try {
    return new URL(value).pathname;
  } catch {
    return value;
  }
}
// Ironic echoes the handle it polled; its format never decides whether polling worked.
export const SupportAssistJobSchema = z.object({
  task_monitor: z.string(),
  is_processing: z.boolean(),
  task_state: z.string().nullable(),
  task_status: z.string().nullable(),
  percent_complete: z.number().nullable(),
  job_state: z.string().nullable(),
  messages: z.array(
    z.looseObject({
      Message: z.string().optional(),
      MessageId: z.string().optional(),
      MessageArgs: z.array(z.unknown()).optional(),
    }),
  ),
});
export type SupportAssistJob = z.infer<typeof SupportAssistJobSchema>;

export const supportAssistTone = toneLookup({
  Running: 'transient',
  Completed: 'active',
  Exception: 'error',
  Killed: 'error',
  Cancelled: 'error',
  Interrupted: 'error',
  Failed: 'error',
  CompletedWithErrors: 'error',
});

export const VendorPassthruMethodSchema = z.looseObject({
  http_methods: z.array(z.string()).default([]),
  async: z.boolean().nullish(),
  description: z.string().nullish(),
  require_exclusive_lock: z.boolean().nullish(),
});
export const VendorPassthruMethodsSchema = z.record(z.string(), VendorPassthruMethodSchema);
export type VendorPassthruMethods = z.infer<typeof VendorPassthruMethodsSchema>;

export function supportsSupportAssistEulaAcceptance(
  driver: string | null | undefined,
  methods: VendorPassthruMethods | null | undefined,
): boolean {
  return (
    driver === SUPPORT_ASSIST_DRIVER &&
    methods?.[SUPPORT_ASSIST_METHODS.acceptEula]?.http_methods.includes('POST') === true
  );
}
export function supportsSupportAssist(
  driver: string | null | undefined,
  methods: VendorPassthruMethods | null | undefined,
): boolean {
  return (
    driver === SUPPORT_ASSIST_DRIVER &&
    !!methods &&
    methods[SUPPORT_ASSIST_METHODS.eula]?.http_methods.includes('GET') === true &&
    methods[SUPPORT_ASSIST_METHODS.collect]?.http_methods.includes('POST') === true &&
    methods[SUPPORT_ASSIST_METHODS.trust]?.http_methods.includes('GET') === true &&
    methods[SUPPORT_ASSIST_METHODS.job]?.http_methods.includes('GET') === true
  );
}
