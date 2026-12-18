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

import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/lib/api/endpoints';
import { prepareSupportAssist } from './prepare-support-assist';

vi.mock('@/lib/api/endpoints', () => ({
  api: {
    supportAssistTrust: vi.fn(),
    node: vi.fn(),
    runRunbook: vi.fn(),
    cleanRunbook: vi.fn(),
  },
}));

const ready = { ready: true, runbook_uuid: 'trust-runbook' };
const missing = { ...ready, ready: false };
const node = (state: string) => ({
  uuid: 'node',
  provision_state: state,
  target_provision_state: null,
  maintenance: false,
  last_error: null,
});
const controller = () => new AbortController();
afterEach(() => {
  vi.resetAllMocks();
  vi.useRealTimers();
});

describe('conditional SupportAssist trust preparation', () => {
  it('skips runbooks and node state checks when trust is installed', async () => {
    vi.mocked(api.supportAssistTrust).mockResolvedValue(ready);
    const submitted = vi.fn();
    await prepareSupportAssist('north1', 'node', controller().signal, vi.fn(), submitted);
    expect(submitted).not.toHaveBeenCalled();
    expect(api.node).not.toHaveBeenCalled();
    expect(api.runRunbook).not.toHaveBeenCalled();
    expect(api.cleanRunbook).not.toHaveBeenCalled();
  });

  it.each([
    ['active', 'runRunbook'],
    ['manageable', 'cleanRunbook'],
  ] as const)('uses the existing runbook for a %s node and verifies it', async (state, method) => {
    vi.mocked(api.supportAssistTrust).mockResolvedValueOnce(missing).mockResolvedValueOnce(ready);
    vi.mocked(api.node).mockResolvedValue(node(state));
    const submitted = vi.fn();
    await prepareSupportAssist('north1', 'node', controller().signal, vi.fn(), submitted);
    expect(api[method]).toHaveBeenCalledExactlyOnceWith('north1', 'node', 'trust-runbook');
    expect(submitted).toHaveBeenCalledOnce();
    expect(submitted.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(api[method]).mock.invocationCallOrder[0]!,
    );
    expect(api.supportAssistTrust).toHaveBeenCalledTimes(2);
  });

  it('waits for Ironic to return to its expected state', async () => {
    vi.useFakeTimers();
    vi.mocked(api.supportAssistTrust).mockResolvedValueOnce(missing).mockResolvedValueOnce(ready);
    vi.mocked(api.node)
      .mockResolvedValueOnce(node('active'))
      .mockResolvedValueOnce({ ...node('servicing'), target_provision_state: 'active' })
      .mockResolvedValueOnce(node('active'));
    const result = prepareSupportAssist('north1', 'node', controller().signal, vi.fn());
    await vi.advanceTimersByTimeAsync(3000);
    await result;
    expect(api.node).toHaveBeenCalledTimes(3);
    expect(api.supportAssistTrust).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['active', 'service hold'],
    ['manageable', 'clean hold'],
  ])('keeps watching %s preparation on hold and ignores stale last_error', async (state, hold) => {
    vi.useFakeTimers();
    vi.mocked(api.supportAssistTrust).mockResolvedValueOnce(missing).mockResolvedValueOnce(ready);
    vi.mocked(api.node)
      .mockResolvedValueOnce({ ...node(state), last_error: 'Old power sync failure' })
      .mockResolvedValueOnce({ ...node(hold), last_error: 'Old power sync failure' })
      .mockResolvedValueOnce({ ...node(state), last_error: 'Old power sync failure' });
    const result = prepareSupportAssist('north1', 'node', controller().signal, vi.fn());
    await vi.advanceTimersByTimeAsync(3000);
    await result;
    expect(api.supportAssistTrust).toHaveBeenCalledTimes(2);
  });

  it.each(['available', 'clean failed', 'service failed', 'deploying', 'servicing'])(
    'does not submit trust preparation from %s',
    async (state) => {
      vi.mocked(api.supportAssistTrust).mockResolvedValue(missing);
      vi.mocked(api.node).mockResolvedValue(node(state));
      await expect(prepareSupportAssist('north1', 'node', controller().signal, vi.fn())).rejects.toThrow(
        'current state',
      );
      expect(api.runRunbook).not.toHaveBeenCalled();
      expect(api.cleanRunbook).not.toHaveBeenCalled();
    },
  );

  it('refuses maintenance and pending operations', async () => {
    vi.mocked(api.supportAssistTrust).mockResolvedValue(missing);
    for (const value of [
      { ...node('active'), maintenance: true },
      { ...node('active'), target_provision_state: 'deleted' },
    ]) {
      vi.mocked(api.node).mockResolvedValue(value);
      await expect(prepareSupportAssist('north1', 'node', controller().signal, vi.fn())).rejects.toThrow(
        'maintenance',
      );
    }
    expect(api.runRunbook).not.toHaveBeenCalled();
  });

  it('stops on runbook failure or missing trust after completion', async () => {
    vi.mocked(api.supportAssistTrust).mockResolvedValue(missing);
    vi.mocked(api.node)
      .mockResolvedValueOnce(node('active'))
      .mockResolvedValueOnce({ ...node('service failed'), last_error: 'Import failed' });
    await expect(prepareSupportAssist('north1', 'node', controller().signal, vi.fn())).rejects.toThrow(
      'Import failed',
    );
    vi.mocked(api.node).mockResolvedValue(node('active'));
    await expect(prepareSupportAssist('north1', 'node', controller().signal, vi.fn())).rejects.toThrow(
      'still missing',
    );
  });

  it('does not retry a runbook submission with an unknown outcome', async () => {
    vi.mocked(api.supportAssistTrust).mockResolvedValue(missing);
    vi.mocked(api.node).mockResolvedValue(node('active'));
    vi.mocked(api.runRunbook).mockRejectedValue(new Error('Request timed out'));
    await expect(prepareSupportAssist('north1', 'node', controller().signal, vi.fn())).rejects.toThrow(
      'timed out',
    );
    expect(api.runRunbook).toHaveBeenCalledTimes(1);
    expect(api.node).toHaveBeenCalledTimes(1);
  });

  it('stops after leaving the page while Ironic continues the submitted operation', async () => {
    const abort = controller();
    vi.mocked(api.supportAssistTrust).mockResolvedValue(missing);
    vi.mocked(api.node).mockResolvedValue(node('active'));
    vi.mocked(api.runRunbook).mockImplementation(async () => {
      abort.abort();
    });
    await expect(prepareSupportAssist('north1', 'node', abort.signal, vi.fn())).rejects.toThrow();
    expect(api.node).toHaveBeenCalledTimes(1);
    expect(api.supportAssistTrust).toHaveBeenCalledTimes(1);
  });
});
