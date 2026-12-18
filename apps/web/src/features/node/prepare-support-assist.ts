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

import { supportAssistTrustAction, supportAssistTrustProgress } from '@nodedash/shared';
import { api } from '@/lib/api/endpoints';

/** Keep orchestration in the open page; Ironic owns the submitted runbook. */
export async function prepareSupportAssist(
  region: string,
  uuid: string,
  signal: AbortSignal,
  progress: (message: string) => void,
  onSubmitted?: () => void,
): Promise<void> {
  signal.throwIfAborted();
  progress('Checking HTTPS trust…');
  const trust = await api.supportAssistTrust(region, uuid, signal);
  if (trust.ready) return;
  const node = await api.node(region, uuid, signal);
  const action = supportAssistTrustAction(node);
  signal.throwIfAborted();
  progress('Running supportassist-client-trust. Keep this page open…');
  // From here Ironic may own an operation, even if the response below is lost.
  onSubmitted?.();
  // Never retry a submitted operation: a lost response does not mean Ironic rejected it.
  if (action === 'service') await api.runRunbook(region, uuid, trust.runbook_uuid);
  else await api.cleanRunbook(region, uuid, trust.runbook_uuid);
  const deadline = Date.now() + 10 * 60_000;
  while (true) {
    signal.throwIfAborted();
    const current = await api.node(region, uuid, signal);
    if (supportAssistTrustProgress(current, action)) break;
    if (Date.now() >= deadline) {
      throw new Error('Stopped waiting for trust preparation. Check the Ironic operation before retrying.');
    }
    await new Promise<void>((resolve, reject) => {
      const aborted = () => {
        clearTimeout(timer);
        reject(signal.reason);
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', aborted);
        resolve();
      }, 3000);
      signal.addEventListener('abort', aborted, { once: true });
    });
  }
  progress('Verifying HTTPS trust…');
  if (!(await api.supportAssistTrust(region, uuid, signal)).ready) {
    throw new Error('The runbook finished but HTTPS trust is still missing. Collection was not started.');
  }
}
