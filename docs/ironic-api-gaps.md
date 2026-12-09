# Ironic API gaps

Endpoints this UI depends on that **do not exist in upstream Ironic today**. Each one has to be built on
the Ironic side — as a vendor passthru, a new REST resource, or an extension of an existing one — before
the corresponding feature works against a real deployment.

Endpoints marked `mocked` are answered only by the mock backend (`packages/mock/src/backend.ts`), and
the UI degrades to an explanatory empty state rather than an error.

**Status key:**

- `downstream` = exists only in a downstream Ironic build, not upstream; on upstream Ironic the driver does
  not advertise the method and the UI hides the feature.
- `mocked` = contract designed, mock implements it, Ironic side not started.

| # | Endpoint | Purpose | Consumer | Status |
| --- | --- | --- | --- | --- |
| 1 | `GET /v1/nodes/{node}/vendor_passthru/support_assist_get_eula_status` | Read whether Dell's SupportAssist EULA is accepted | SupportAssist tab | downstream |
| 2 | `POST /v1/nodes/{node}/vendor_passthru/support_assist_accept_eula` | Accept Dell's SupportAssist EULA | SupportAssist tab | downstream |
| 3 | `POST /v1/nodes/{node}/vendor_passthru/support_assist_collect` | Start a SupportAssist collection | SupportAssist tab | downstream |
| 3a | `GET /v1/nodes/{node}/vendor_passthru/get_job_status` (JSON body) | Poll a collection's Redfish task or Dell job | SupportAssist tab | downstream |
| 3b | `GET /v1/nodes/{node}/vendor_passthru/get_client_trust_certificate_fingerprints` | Read installed outbound HTTPS trust | SupportAssist collection preflight | downstream |
| 4 | `GET /v1/nodes/{node}/logs` | List ramdisk/agent log archives the conductor collected | Logs tab | mocked |
| 5 | `GET /v1/nodes/{node}/logs/{log_id}` | Fetch the content of one log archive | Logs tab | mocked |
| 6 | `GET /v1/nodes/{node}/health` | Aggregated health: overall state plus BMC sensor readings | Health tab | mocked |
| 7 | `GET /v1/nodes/{node}/log_services` | Enumerate Redfish LogService resources (SEL, LC log) | Health tab | mocked |
| 8 | `GET /v1/nodes/{node}/log_services/{service_id}/entries` | Read entries from one LogService | Health tab | mocked |

## What already exists and is used as-is

For contrast — these are real and need no Ironic work:

| Endpoint | Microversion | Used for |
| --- | --- | --- |
| `GET /v1/nodes` | 1.0 (`detail`, `owner` later) | Fleet list |
| `GET /v1/nodes/{node}` | 1.0 | Node overview |
| `PUT /v1/nodes/{node}/maintenance` / `DELETE` | 1.0 | Maintenance |
| `PUT /v1/nodes/{node}/states/power` | 1.0 | Power operations |
| `GET /v1/nodes/{node}/history` | 1.78 | Logs tab (node history) |
| `GET /v1/nodes/{node}/inventory` | 1.81 | Inventory tab |
| `GET /v1/nodes/{node}/bios` | 1.40 | BIOS tab |
| `GET /v1/nodes/{node}/firmware` | 1.86 | Firmware tab |
| `PUT /v1/nodes/{node}/states/provision` (`target: service`) | 1.87 | Runbook execution |
| `GET /v1/runbooks` | 1.92, traits + description 1.112 | Runbooks tab |
| `GET`/`PUT /v1/nodes/{node}/states/console` | 1.0, graphical later | Console |
| `GET /v1/nodes/{node}/vendor_passthru/methods` | 1.0 | Per-node feature discovery |

---

## 1–3b. SupportAssist (downstream Ironic)

SupportAssist uses the downstream `idrac` vendor interface, discovered per node through
`vendor_passthru/methods`.

```text
GET /v1/nodes/{node}/vendor_passthru/support_assist_get_eula_status
  -> {"accepted": true, "details": ...}

POST /v1/nodes/{node}/vendor_passthru/support_assist_collect
  body: {}
  -> 200 {"task_monitor": "/redfish/v1/.../Jobs/JID_123"}

GET /v1/nodes/{node}/vendor_passthru/get_job_status
  JSON body: {"task_monitor": "/redfish/v1/.../Jobs/JID_123"}
  -> {task_monitor, is_processing, task_state, task_status,
      percent_complete, messages, job_state}
```

NodeDash uses Ironic’s collection defaults (`HWData`, `filter_data: false`) and its configured upload
share. It shows the EULA status and can accept Dell’s EULA through `support_assist_accept_eula`:
`POST /api/nodes/{region}/{node}/support-assist/eula`, behind an Accept EULA dialog. Anyone Ironic
allows to call that vendor method on the node (`baremetal:node:vendor_passthru`) can accept it, with their
own token. With `SUPPORT_ASSIST_AUTO_ACCEPT_EULA=1` the CSRF-protected collection POST accepts an unaccepted
EULA as the signed-in user before starting collection. Every acceptance is audit logged as
`node.supportAssist.acceptEula`. Automatic ones carry `automatic: true`.

Before collection, `GET /api/nodes/{region}/{node}/support-assist/trust` reads the certificate
bundle from Ironic's existing `supportassist-client-trust` runbook and compares its DER SHA-256
fingerprints with the read-only vendor method's `{"fingerprints": ["<lowercase SHA-256 hex>"]}` response.
Additional installed certificates are preserved. If trust is missing, the open page submits that
runbook by UUID: service steps for `active`, manual cleaning for `manageable`. Ironic enforces
runbook traits and authorization. Other states, maintenance and pending transitions stop preparation;
NodeDash does not manage/provide nodes or force recovery. The page waits up to ten minutes and checks
trust again before collecting. The collection POST independently checks trust and returns 409 when
it is missing. Export or configuration errors stop collection. The page checks these prerequisites
before enabling collection and shows a reason when the runbook or API support is missing. The manual
clean route accepts only `supportassist-client-trust`, by name or UUID, and only while that runbook is
still a single ramdisk-free certificate step and the node uses the `idrac` driver. It submits the
runbook UUID it checked. The BFF and the mock backend apply the same shared rules.

How preparation ends once the runbook is submitted (`service` from `active`, `clean` from `manageable`):

| Node state | Result |
| --- | --- |
| back in the starting state with no pending target | Done. Trust is verified before collection starts. |
| `servicing`, `service wait`, `service hold` (or the `clean` equivalents) | Still running. Ironic owns holds and waits, so the page keeps polling. |
| `service failed` or `clean failed` | Stop and show Ironic's `last_error`. |
| maintenance set, or any other state | Stop and ask for the node to be inspected. |
| no result after ten minutes | Stop and ask for the Ironic operation to be checked before retrying. |

A `last_error` left over from before the submission is ignored unless the node is in a failed state.
Reloading or closing the tab ends orchestration the same way as leaving the page: Ironic finishes the
operation, and a later attempt is refused until the node is idle, and then re-checks trust.

Keep the page open during preparation. Leaving it stops further orchestration, while an accepted
Ironic operation continues. In-app navigation during preparation asks for confirmation that provisioning
will continue but bundle collection will not start; cancelling keeps preparation running on the page.
A timeout or lost submission response requires checking the node before
retrying; mutations are never automatically retried. No Argo workflow or enrollment hook is involved.
Deploy the Ironic vendor method before deploying this NodeDash collection flow.

The browser sends `POST /api/nodes/{region}/{node}/support-assist/job`; the BFF sends a GET with a JSON
body to Ironic using Node’s HTTP client, because fetch forbids GET bodies. That call fails with 504
after 90 seconds without data from Ironic. Automatic polling runs every
10 seconds while `is_processing` is true, stops on errors, and can be retried manually. Percentage alone
does not determine completion. The monitor remains in the page URL for bookmarking and reloads; an
operator can paste a monitor to resume polling. The BFF stores no jobs.

Archive listing and browser downloads use a protected CDN read path. Both operations check Ironic’s
vendor passthru policy on every request and access only the selected node's UUID directory.
See [archive setup](support-assist-downloads.md).

Archives are independent of job history: Ironic does not return the uploaded filename. A completed job
does not independently verify the uploaded archive. Manage retention and deletion separately.

To check the UI in mock mode, sign in, select a project, open an `idrac` node and its SupportAssist tab.
Check EULA status, choose **Collect bundle**, confirm the hardware collection, and watch it finish. Copy
the task monitor, leave the tab, return and paste it into **Resume a job**. The mock compresses collection
to 45 seconds. A full page reload resets the mock BMC; a real iDRAC retains its jobs independently.

## 4–5. Node logs (ramdisk / agent)

Ironic already collects deploy-ramdisk logs to `[agent] deploy_logs_local_path` or to object storage. There
is no way to list or read them over the API, so operators end up on the conductor host.

```text
GET /v1/nodes/{node}/logs
  -> {"logs": [{id, kind, collected_at, filename, size_bytes, source, truncated}]}

GET /v1/nodes/{node}/logs/{log_id}
  -> {"id": ..., "content": "...", "truncated": bool, "line_count": n}
```

- `kind` is the operation the logs came from: `deploy`, `clean`, `inspect`, `service`, `rescue`.
- `source` distinguishes `local` (conductor filesystem) from `swift`/`s3`.
- Content should be capped server-side with `truncated` set, so one enormous archive cannot be used to
  exhaust the API worker. The UI shows the truncation rather than pretending it has everything.
- Ordering newest-first matters: an operator debugging a failed deploy wants the last attempt.

## 6. Node health and sensors

Ironic reads BMC sensor data already, but only emits it to the message bus for Ceilometer. There is no way
to ask "is this machine healthy right now" over REST.

```text
GET /v1/nodes/{node}/health
  -> {"status": "ok|warning|critical|unknown",
      "collected_at": "...",
      "source": "redfish|ipmi",
      "checks": [{id, label, status, detail}],
      "sensors": [{name, type, reading, units, state,
                   threshold_warning, threshold_critical, physical_context}]}
```

- `status` is the worst of `checks` and `sensors`; the UI does not recompute it, so the conductor owns the
  rollup.
- `type` follows Redfish: `Temperature`, `Fan`, `Voltage`, `Current`, `Power`.
- `state` per sensor: `ok`, `warning`, `critical`, `absent`, `unknown`. `absent` matters — an empty PSU bay
  is not a fault, and the UI renders it differently.
- Readings should carry their thresholds. Without them the UI can show a number but not whether it is bad.
- This should be cached conductor-side with `collected_at` exposed. Polling a BMC per page view does not
  scale, and a stale reading presented as live is worse than a stale reading labelled as stale.

## 7–8. Redfish LogService

The BMC's own logs — Dell's SEL and Lifecycle Controller log — are the record of what the hardware thinks
went wrong. They are reachable over Redfish but not through Ironic.

```text
GET /v1/nodes/{node}/log_services
  -> {"log_services": [{id, name, description, entry_count, oldest_entry,
                        newest_entry, overwrite_policy, service_enabled}]}

GET /v1/nodes/{node}/log_services/{service_id}/entries?limit=&marker=&severity=
  -> {"entries": [{id, created, severity, message, message_id, entry_type,
                   sensor_type, resolved}], "next": marker|null}
```

- Service ids follow the BMC: Dell exposes `Sel` and `Lclog`.
- `severity` follows Redfish: `OK`, `Warning`, `Critical`.
- Paginate it. An LC log holds thousands of entries and the UI asks for a page at a time.
- `resolved` is a Dell OEM field. Where the BMC does not report it, omit rather than defaulting to false —
  the UI treats absence as unknown, not as unresolved.
- Read-only for now. Clearing a SEL is a destructive action we deliberately do not expose.

---

## Design principles these share

1. **Discoverability over version pinning.** Per-node features should be announced through
   `vendor_passthru/methods` or an equivalent, so the UI can gate on what a node can actually do rather
   than inferring from driver names.
2. **Server-owned rollups.** Where there is an overall status, the conductor computes it. Two clients
   deriving "healthy" from raw sensors will disagree.
3. **Say when the data was read.** Anything cached from a BMC needs `collected_at`.
4. **Cap and paginate.** Logs and entries are unbounded; every one of these returns a bounded page and says
   whether it truncated.
5. **Retention is part of the contract.** Anything that can hold customer data gets an expiry.
