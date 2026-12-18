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

import { useEffect, useRef, useState } from 'react';
import { useBlocker } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  SUPPORT_ASSIST_DRIVER,
  supportAssistTaskPath,
  supportsSupportAssist,
  supportsSupportAssistEulaAcceptance,
} from '@nodedash/shared';
import { ApiRequestError, isForbidden } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import { qk } from '@/lib/api/keys';
import { useRegion } from '@/lib/paths';
import { prepareSupportAssist } from './prepare-support-assist';

export function useSupportAssistSupported(
  uuid: string,
  driver: string | null | undefined,
  options: { enabled?: boolean } = {},
) {
  const region = useRegion();
  const query = useQuery({
    queryKey: qk.vendorPassthru(region, uuid),
    queryFn: () => api.vendorPassthruMethods(region, uuid),
    // Other drivers never pass the shared rule, so skip the method discovery call.
    enabled: driver === SUPPORT_ASSIST_DRIVER && (options.enabled ?? true),
    staleTime: 30 * 60_000,
    retry: false,
  });
  return {
    ...query,
    supported: supportsSupportAssist(driver, query.data),
    // Discovery needs the same Ironic permission as SupportAssist itself, so a 403 here means no access.
    forbidden: driver === SUPPORT_ASSIST_DRIVER && isForbidden(query.error),
    canAcceptEula: supportsSupportAssistEulaAcceptance(driver, query.data),
  };
}

const ARCHIVE_POLL_MS = 10_000;
const hasNewArchive = (archives: readonly { name: string }[] | undefined, before: Set<string>) =>
  (archives ?? []).some((archive) => !before.has(archive.name));
/** How long to wait for the share to list a finished job's archive. */
const ARCHIVE_WAIT_MS = 5 * 60_000;

export function useSupportAssist(uuid: string, options: { enabled: boolean; taskMonitor: string }) {
  const region = useRegion();
  const queryClient = useQueryClient();
  const key = qk.supportAssist(region, uuid);
  const trust = useQuery({
    queryKey: [...key, 'trust'],
    queryFn: () => api.supportAssistTrust(region, uuid),
    enabled: options.enabled,
    retry: false,
  });
  const eula = useQuery({
    queryKey: [...key, 'eula'],
    queryFn: () => api.supportAssistEula(region, uuid),
    enabled: options.enabled,
    retry: false,
  });
  // The upload can land after the iDRAC job completes, so keep listing until a new archive shows up.
  const [archiveWait, setArchiveWait] = useState<{ before: Set<string>; expired: boolean } | null>(null);
  const archives = useQuery({
    queryKey: [...key, 'archives'],
    queryFn: () => api.supportAssistArchives(region, uuid),
    enabled: options.enabled,
    retry: false,
    refetchInterval: (query) =>
      archiveWait &&
      !archiveWait.expired &&
      !query.state.error &&
      !hasNewArchive(query.state.data, archiveWait.before)
        ? ARCHIVE_POLL_MS
        : false,
  });
  // When the request behind the latest job answer was sent. Polls run one at a time, so this is set
  // just before React Query stores that answer.
  const pollSentAt = useRef(0);
  const job = useQuery({
    queryKey: [...key, 'job', options.taskMonitor],
    queryFn: async () => {
      const sentAt = Date.now();
      const result = await api.supportAssistJob(region, uuid, options.taskMonitor);
      pollSentAt.current = sentAt;
      return result;
    },
    enabled: options.enabled && !!options.taskMonitor,
    retry: false,
    refetchInterval: (query) => (query.state.data?.is_processing && !query.state.error ? 10_000 : false),
    refetchIntervalInBackground: true,
  });
  const completed = !job.data?.is_processing && (job.data?.task_state ?? job.data?.job_state) === 'Completed';
  // The archive list from before the tracked job could have uploaded, so its new archive can be told
  // apart. It is taken when the job starts here, or for a resumed job from a list that arrived before a
  // poll reporting it running was sent. A list that arrived later may already hold the upload, even
  // one arriving just before that poll's answer, so response times alone cannot order them. A resumed
  // job with no such list (it had already finished, or finished before one loaded) awaits nothing.
  const [snapshot, setSnapshot] = useState<{ jobKey: string; names: Set<string> } | null>(null);
  const jobKeyFor = (taskMonitor: string) => [region, uuid, taskMonitor].join('\n');
  const jobKey = jobKeyFor(options.taskMonitor);
  const before = !!options.taskMonitor && snapshot?.jobKey === jobKey ? snapshot.names : undefined;
  const processing = job.data?.is_processing === true;
  // Archive access that is not configured stays that way, so a failed list is retried only otherwise.
  const archivesRetryable =
    archives.isError && !(archives.error instanceof ApiRequestError && archives.error.code === 'unsupported');
  // Retries a failed list at most once per job poll, so a running job can still get a baseline.
  const retriedForPoll = useRef(0);
  const refetchArchives = archives.refetch;
  useEffect(() => {
    if (!options.taskMonitor || !processing || before) return;
    if (archives.data && archives.dataUpdatedAt < pollSentAt.current) {
      setSnapshot({ jobKey, names: new Set(archives.data.map((archive) => archive.name)) });
    } else if (archivesRetryable && !archives.isFetching && retriedForPoll.current !== job.dataUpdatedAt) {
      retriedForPoll.current = job.dataUpdatedAt;
      void refetchArchives();
    }
  }, [
    options.taskMonitor,
    processing,
    before,
    refetchArchives,
    archives.data,
    archives.dataUpdatedAt,
    archives.isFetching,
    archivesRetryable,
    job.dataUpdatedAt,
    jobKey,
  ]);
  useEffect(() => {
    if (!options.enabled || !options.taskMonitor || !completed) return;
    void queryClient.invalidateQueries({ queryKey: [...qk.supportAssist(region, uuid), 'archives'] });
    if (!before) return;
    setArchiveWait({ before, expired: false });
    const timer = setTimeout(
      () => setArchiveWait((wait) => wait && { ...wait, expired: true }),
      ARCHIVE_WAIT_MS,
    );
    return () => {
      clearTimeout(timer);
      setArchiveWait(null);
    };
  }, [queryClient, region, uuid, options.enabled, options.taskMonitor, completed, before]);
  const [preparation, setPreparation] = useState('');
  const preparationController = useRef<AbortController | null>(null);
  // Set once a runbook may have reached Ironic; before that, leaving only cancels the trust check.
  const preparationSubmitted = useRef(false);
  const navigation = useBlocker(({ currentLocation, nextLocation }) => {
    const controller = preparationController.current;
    if (!controller || controller.signal.aborted || currentLocation.pathname === nextLocation.pathname) {
      return false;
    }
    if (
      preparationSubmitted.current &&
      !window.confirm(
        'Leave this page? Certificate provisioning already submitted to Ironic will continue, but bundle collection will not start. Stay on this page to collect the bundle automatically.',
      )
    ) {
      return true;
    }
    // Stop orchestration before allowing navigation, even if provisioning has just finished.
    controller.abort();
    return false;
  });
  useEffect(() => {
    if (navigation.state === 'blocked') navigation.reset();
  }, [navigation]);
  const start = useMutation({
    retry: false,
    mutationFn: async () => {
      const controller = new AbortController();
      preparationController.current = controller;
      preparationSubmitted.current = false;
      try {
        await prepareSupportAssist(region, uuid, controller.signal, setPreparation, () => {
          if (preparationController.current === controller) preparationSubmitted.current = true;
        });
        controller.signal.throwIfAborted();
        preparationController.current = null;
        setPreparation('Starting collection…');
        return await api.startSupportAssist(region, uuid);
      } finally {
        if (preparationController.current === controller) preparationController.current = null;
        if (!controller.signal.aborted) setPreparation('');
      }
    },
    onMutate: () => ({ names: archives.data && new Set(archives.data.map((archive) => archive.name)) }),
    onSuccess: (task, _variables, context) => {
      if (task.task_monitor && context?.names) {
        setSnapshot({ jobKey: jobKeyFor(supportAssistTaskPath(task.task_monitor)), names: context.names });
      }
    },
    onSettled: () => {
      // Preparation may have installed trust, so the cached readiness is stale either way.
      void queryClient.invalidateQueries({ queryKey: [...key, 'trust'] });
      if (eula.data?.auto_accept && !eula.data.accepted) {
        void queryClient.invalidateQueries({ queryKey: [...key, 'eula'] });
      }
    },
  });
  // The hook outlives a node or region change, so drop the old node's orchestration and its result.
  const resetStart = start.reset;
  useEffect(() => {
    setPreparation('');
    return () => {
      preparationController.current?.abort();
      resetStart();
    };
  }, [region, uuid, resetStart]);
  const acceptEula = useMutation({
    mutationFn: () => api.acceptSupportAssistEula(region, uuid),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: [...key, 'eula'] }),
  });
  const archiveStatus = !archiveWait
    ? null
    : hasNewArchive(archives.data, archiveWait.before)
      ? ('listed' as const)
      : archiveWait.expired || archives.isError
        ? null
        : ('waiting' as const);
  return { trust, eula, acceptEula, job, start, archives, archiveStatus, preparation };
}
