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

import { SupportAssistTaskSchema, supportAssistTaskPath, supportAssistTone } from '@nodedash/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Play } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Progress, Spinner } from '@/components/ui/misc';
import type { useSupportAssist } from '@/features/node/use-support-assist';
import { api } from '@/lib/api/endpoints';
import { qk } from '@/lib/api/keys';
import { ApiRequestError, errorMessage, isForbidden, isUnauthenticated } from '@/lib/api/client';
import { formatBytes, formatTimestamp } from '@/lib/format';
import { ErrorPanel } from '../status';

type Assist = ReturnType<typeof useSupportAssist>;

export const SUPPORT_ASSIST_FORBIDDEN =
  'Ironic denied vendor passthru on this node (baremetal:node:vendor_passthru). SupportAssist needs that permission. Ironic’s default policy grants it only to system administrators; ask whoever runs Ironic here if your deployment grants it more widely.';

/** Replaces Ironic's bare access-denied text with what the user needs. */
export const assistError = (error: unknown): unknown =>
  error instanceof ApiRequestError &&
  isForbidden(error) &&
  (error.message.includes('baremetal:node:vendor_passthru') ||
    error.detail?.includes('baremetal:node:vendor_passthru'))
    ? SUPPORT_ASSIST_FORBIDDEN
    : error;

export function EulaCard({
  eula,
  acceptEula,
  canAccept,
  uuid,
}: {
  eula: Assist['eula'];
  acceptEula: Assist['acceptEula'];
  canAccept: boolean;
  uuid: string;
}) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const canSubmit = canAccept && eula.data?.accepted === false && !eula.isError && !acceptEula.isPending;
  return (
    <Card>
      <CardHeader>
        <CardTitle>SupportAssist EULA</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {eula.isPending ? (
          <Spinner />
        ) : eula.isError ? (
          <ErrorPanel
            title="Could not read EULA status"
            error={assistError(eula.error)}
            onRetry={() => void eula.refetch()}
          />
        ) : (
          <p>
            {eula.data.accepted
              ? 'Accepted'
              : canAccept
                ? eula.data.auto_accept
                  ? 'Not accepted. Starting a collection will automatically accept Dell’s SupportAssist EULA.'
                  : 'Not accepted. Accept Dell’s SupportAssist EULA before starting a collection.'
                : 'Not accepted. An authorised operator must accept Dell’s SupportAssist EULA before starting a collection.'}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" disabled={eula.isFetching} onClick={() => void eula.refetch()}>
            Refresh EULA status
          </Button>
          {eula.data?.accepted === false && canAccept && (
            <Button size="sm" disabled={!canSubmit} onClick={() => setDialogOpen(true)}>
              Accept EULA
            </Button>
          )}
        </div>
        <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Accept Dell’s SupportAssist EULA</DialogTitle>
              <DialogDescription>
                This accepts Dell’s SupportAssist End User License Agreement on node {uuid}. Confirm that you
                have reviewed Dell’s terms and are authorised to accept them for this node. Acceptance does
                not start a collection.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setDialogOpen(false)}>
                Cancel
              </Button>
              <Button
                disabled={!canSubmit}
                onClick={() =>
                  acceptEula.mutate(undefined, {
                    onSuccess: () => setDialogOpen(false),
                    onError: (error) =>
                      toast.error('Could not accept the EULA', {
                        description: errorMessage(assistError(error)),
                      }),
                  })
                }
              >
                {acceptEula.isPending ? <Spinner /> : null}Accept EULA for this node
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </CardContent>
    </Card>
  );
}

export function JobCard({
  job,
  taskMonitor,
  validTask,
  archiveStatus,
  onDismiss,
}: {
  job: Assist['job'];
  taskMonitor: string;
  validTask: boolean;
  archiveStatus: Assist['archiveStatus'];
  onDismiss: () => void;
}) {
  const status = job.data?.task_state ?? job.data?.job_state ?? 'Unknown';
  return (
    <Card>
      <CardHeader>
        <CardTitle>Collection job</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="break-all font-mono text-xs">{taskMonitor}</p>
        {!validTask ? (
          <p role="alert">
            Ironic cannot poll this job handle. Check the job on the iDRAC, or stop tracking it to start
            another collection.
          </p>
        ) : job.isPending ? (
          <Spinner />
        ) : job.isError ? (
          <ErrorPanel
            title="Could not poll collection job"
            error={assistError(job.error)}
            onRetry={() => void job.refetch()}
          />
        ) : (
          <>
            <Badge tone={supportAssistTone(status)}>{status}</Badge>
            {job.data.is_processing ? (
              <p>Collection in progress. Checking every 10 seconds.</p>
            ) : (
              <p>
                {status !== 'Completed'
                  ? 'Collection job stopped. Review the status and messages below.'
                  : archiveStatus === 'listed'
                    ? 'Collection job completed. The new archive is listed below.'
                    : archiveStatus === 'waiting'
                      ? 'Collection job completed. Checking every 10 seconds, for up to 5 minutes, until the new archive is listed.'
                      : 'Collection job completed. Refresh the archive list if the new archive is not shown.'}
              </p>
            )}
            <Progress value={job.data.percent_complete} label="Collection progress" />
            {job.data.percent_complete !== null ? <p>{job.data.percent_complete}% complete</p> : null}
            <p className="text-xs text-muted-foreground">
              Task: {job.data.task_state ?? 'Unknown'} · Health: {job.data.task_status ?? 'Unknown'}
            </p>
            {job.data.messages.map((message, index) => (
              <p key={index} className="text-sm">
                {message.Message ?? message.MessageId ?? 'No message text'}
              </p>
            ))}
            <Button variant="outline" size="sm" disabled={job.isFetching} onClick={() => void job.refetch()}>
              Refresh job status
            </Button>
          </>
        )}
        {!validTask || job.isError || job.data?.is_processing === false ? (
          <Button variant="outline" size="sm" onClick={onDismiss}>
            Stop tracking this job
          </Button>
        ) : null}
        <p className="text-xs text-muted-foreground">
          Bookmark this page to resume polling this job. Ironic does not provide collection history.
        </p>
      </CardContent>
    </Card>
  );
}

export function ResumeForm({ onTrack }: { onTrack: (taskMonitor: string) => void }) {
  const [resume, setResume] = useState('');
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        onTrack(resume.trim());
      }}
    >
      <label className="min-w-0 flex-1 text-sm">
        Resume a job
        <input
          className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs"
          value={resume}
          onChange={(event) => setResume(event.target.value)}
          placeholder="/redfish/v1/Managers/iDRAC.Embedded.1/Oem/Dell/Jobs/JID_123"
        />
      </label>
      <Button
        variant="outline"
        type="submit"
        disabled={!SupportAssistTaskSchema.safeParse({ task_monitor: supportAssistTaskPath(resume) }).success}
      >
        Poll job
      </Button>
    </form>
  );
}

export function ArchivesCard({
  archives,
  region,
  uuid,
}: {
  archives: Assist['archives'];
  region: string;
  uuid: string;
}) {
  const unavailable = archives.error instanceof ApiRequestError && archives.error.code === 'unsupported';
  return (
    <Card>
      <CardHeader>
        <CardTitle>Archives for this node</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Stored ZIPs for this node. Modified times show when files were stored; archives are not linked to
          individual jobs. Downloading does not verify ZIP integrity.
        </p>
        {archives.isPending ? (
          <Spinner />
        ) : unavailable ? (
          <p className="text-sm text-muted-foreground">{errorMessage(archives.error)}</p>
        ) : archives.isError ? (
          <ErrorPanel
            title="Could not list archives"
            error={assistError(archives.error)}
            onRetry={() => void archives.refetch()}
          />
        ) : archives.data.length === 0 ? (
          <p>No archives found for this node.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr>
                  <th>Archive</th>
                  <th>Modified</th>
                  <th>Size</th>
                  <th>
                    <span className="sr-only">Download</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {archives.data.map((archive) => (
                  <tr key={archive.name}>
                    <td className="py-2 pr-4 font-mono text-xs">{archive.name}</td>
                    <td className="pr-4">
                      <time dateTime={archive.modified}>{formatTimestamp(archive.modified)}</time>
                    </td>
                    <td className="pr-4 whitespace-nowrap" title={`${archive.size.toLocaleString()} bytes`}>
                      {formatBytes(archive.size)}
                    </td>
                    <td>
                      <ArchiveDownloadLink
                        archives={archives}
                        href={api.supportAssistDownloadUrl(region, uuid, archive.name)}
                        name={archive.name}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!unavailable && (
          <Button
            variant="outline"
            size="sm"
            disabled={archives.isFetching}
            onClick={() => void archives.refetch()}
          >
            Refresh archives
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * A native download streams the ZIP without buffering it in the page, but the browser saves whatever
 * the server answers, so an error would be saved as a broken ZIP. Re-listing first runs the same
 * session, permission and storage checks as the download, and confirms the archive still exists.
 */
function ArchiveDownloadLink({
  archives,
  href,
  name,
}: {
  archives: Assist['archives'];
  href: string;
  name: string;
}) {
  const queryClient = useQueryClient();
  return (
    <a
      className="text-primary underline"
      href={href}
      download
      onClick={(event) => {
        const link = event.currentTarget;
        if (link.dataset.checked) {
          delete link.dataset.checked;
          return;
        }
        // New-tab, save-as and other modified clicks stay with the browser.
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        void archives.refetch().then((result) => {
          if (result.isError) {
            // Refreshing the session sends an expired one to sign-in; the card shows any other error.
            if (isUnauthenticated(result.error)) void queryClient.invalidateQueries({ queryKey: qk.session });
            return;
          }
          if (!result.data?.some((archive) => archive.name === name)) {
            toast.error('This archive is no longer available.');
            return;
          }
          link.dataset.checked = 'true';
          link.click();
        });
      }}
    >
      Download
    </a>
  );
}

export function StartDialog({
  open,
  onOpenChange,
  canStart,
  start,
  onStarted,
  preparation,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canStart: boolean;
  start: Assist['start'];
  preparation: string;
  onStarted: (taskMonitor: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Collect a SupportAssist bundle</DialogTitle>
          <DialogDescription>
            Uses Ironic’s defaults: hardware data (HWData), with data filtering off. The archive may contain
            sensitive information. The node is not rebooted.
          </DialogDescription>
        </DialogHeader>
        {preparation && (
          <p role="status" className="text-sm text-muted-foreground">
            {preparation}
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {start.isPending ? 'Close dialog' : 'Cancel'}
          </Button>
          <Button
            disabled={!canStart}
            onClick={() =>
              start.mutate(undefined, {
                onSuccess: (task) => {
                  onOpenChange(false);
                  if (task.task_monitor) onStarted(task.task_monitor);
                  else toast.warning('Collection started, but Ironic returned no job handle to poll.');
                },
                onError: (error) => {
                  if (error instanceof DOMException && error.name === 'AbortError') return;
                  toast.error('Could not start the collection', {
                    description: errorMessage(assistError(error)),
                  });
                },
              })
            }
          >
            {start.isPending ? <Spinner /> : <Play />}Start collection
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
