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

import { SupportAssistTaskSchema, supportAssistTaskPath } from '@nodedash/shared';
import { LifeBuoy, Lock, Play } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { Button } from '@/components/ui/button';
import { Empty, Skeleton } from '@/components/ui/misc';
import { useSupportAssist, useSupportAssistSupported } from '@/features/node/use-support-assist';
import { useRegion } from '@/lib/paths';
import { ErrorPanel } from '../status';
import { useNodeContext } from './context';
import {
  ArchivesCard,
  EulaCard,
  JobCard,
  ResumeForm,
  StartDialog,
  SUPPORT_ASSIST_FORBIDDEN,
} from './support-assist-panels';

export function NodeSupportAssistPage() {
  const region = useRegion();
  const { row, node } = useNodeContext();
  const capability = useSupportAssistSupported(row.uuid, node.driver);
  const [params, setParams] = useSearchParams();
  const taskMonitor = params.get('task_monitor') ?? '';
  const validTask = SupportAssistTaskSchema.safeParse({ task_monitor: taskMonitor }).success;
  const { trust, eula, acceptEula, job, start, archives, archiveStatus, preparation } = useSupportAssist(
    row.uuid,
    {
      enabled: capability.supported,
      taskMonitor: validTask ? taskMonitor : '',
    },
  );
  const [dialogOpen, setDialogOpen] = useState(false);

  function track(task_monitor: string) {
    setParams((current) => {
      current.set('task_monitor', supportAssistTaskPath(task_monitor));
      return current;
    });
  }
  function untrack() {
    setParams((current) => {
      current.delete('task_monitor');
      return current;
    });
  }

  if (capability.isLoading) return <Skeleton className="h-64 w-full" />;
  if (capability.forbidden)
    return (
      <Empty
        icon={<Lock />}
        title="You don’t have SupportAssist access on this node"
        description={SUPPORT_ASSIST_FORBIDDEN}
      />
    );
  if (capability.isError)
    return (
      <ErrorPanel
        title="Could not discover SupportAssist methods"
        error={capability.error}
        onRetry={() => void capability.refetch()}
      />
    );
  if (!capability.supported)
    return (
      <Empty
        icon={<LifeBuoy />}
        title="This node cannot collect a SupportAssist bundle"
        description="The node’s driver does not expose the required SupportAssist methods, including outbound HTTPS trust discovery."
      />
    );

  // Start stays disabled while a job is unverified (poll error, unknown handle, still running),
  // so a failed poll cannot look like a finished job.
  const canStart =
    trust.isSuccess &&
    (eula.data?.accepted === true ||
      (eula.data?.accepted === false && eula.data.auto_accept === true && capability.canAcceptEula)) &&
    !eula.isError &&
    !acceptEula.isPending &&
    !start.isPending &&
    (!taskMonitor || (validTask && job.isSuccess && !job.data.is_processing));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-2xl text-sm text-muted-foreground">
          Collect hardware diagnostics using Ironic’s configured SupportAssist share. The collection runs on
          iDRAC; closing this page will not stop it. Keep this page open while HTTPS trust is prepared before
          collection.
        </p>
        <Button size="sm" disabled={!canStart} onClick={() => setDialogOpen(true)}>
          <Play />
          Collect bundle
        </Button>
      </div>
      {preparation && (
        <p role="status" className="text-sm text-muted-foreground">
          {preparation}
        </p>
      )}
      {trust.isError && (
        <ErrorPanel
          title="Collection requires HTTPS trust preparation"
          error={trust.error}
          onRetry={() => void trust.refetch()}
        />
      )}
      <EulaCard eula={eula} acceptEula={acceptEula} canAccept={capability.canAcceptEula} uuid={row.uuid} />
      {taskMonitor ? (
        <JobCard
          job={job}
          taskMonitor={taskMonitor}
          validTask={validTask}
          archiveStatus={archiveStatus}
          onDismiss={untrack}
        />
      ) : null}
      <ResumeForm onTrack={track} />
      <ArchivesCard archives={archives} region={region} uuid={row.uuid} />
      <StartDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        canStart={canStart}
        start={start}
        preparation={preparation}
        onStarted={track}
      />
    </div>
  );
}
