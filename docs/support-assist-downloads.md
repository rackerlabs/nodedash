# SupportAssist archive downloads

The SupportAssist tab lists the selected node's archives, newest first, with modification times and
sizes. **Download** streams the ZIP through NodeDash without buffering the whole file in memory.
Storage credentials stay in the BFF; the browser uses its existing NodeDash session.

When the EULA is not accepted, **Accept EULA** opens a confirmation dialog identifying the node.
Confirming calls Ironic's `support_assist_accept_eula` vendor method with the user's project-scoped token
and records an audit event. Ironic enforces the user's permissions. NodeDash refreshes the device's EULA
status before enabling collection; acceptance does not start a collection. The action is offered only
when the driver advertises the acceptance method with POST support.

Each list and download request calls Ironic's node vendor-method discovery endpoint with the user's
project-scoped token. That endpoint enforces `baremetal:node:vendor_passthru`. NodeDash does not duplicate
role or ownership rules. Node visibility alone does not grant download access.

The BFF lists only the selected Ironic node's `<node_uuid>/` directory beneath the configured archive
URL (see [storage requirements](#storage-requirements)), for example with Ironic's
`[drac]support_assist_share_url` set to `http://192.0.2.10/supportassist/{node_uuid}/`. Neither
collection nor archive access requires inspection data. A missing node directory shows an empty list.
A re-enrolled node has a new UUID and a separate archive directory.
Downloads use that same UUID directory and accept only filenames matching
`TSR<14 digits>_<service tag>.zip`. iDRAC keeps its original filename; the service tag is not used to
identify the node or authorize access. This format was verified on iDRAC 9. Other
filename formats are not listed. Archives are not mapped to jobs: Ironic returns a task monitor but no
archive filename. **Modified** is the stored file's modification time, not a verified collection time.

## Storage requirements

NodeDash reads archives from any HTTPS server that meets this contract. It does not write, move or
delete them.

- **Layout.** One directory per node, named by the Ironic node UUID, beneath the configured URL:
  `<base>/<node_uuid>/<filename>`. Ironic's `[drac]support_assist_share_url` must end in `/{node_uuid}/`
  so the iDRAC uploads there.
- **Listing.** `GET <base>/<node_uuid>/` returns a JSON array of `{"name", "type", "mtime", "size"}`
  entries, with `type` `"file"` for archives and `mtime` an HTTP date. This is NGINX's
  `autoindex on; autoindex_format json;` output; other servers must produce the same shape. A missing
  directory returns 404.
- **Reads.** `GET <base>/<node_uuid>/<filename>` returns the file with status 200. NodeDash asks for an
  uncompressed response and passes `Content-Length` through.
- **Authentication.** HTTP Basic, one read-only credential for every region. Anonymous reads must fail.
  The credential needs list and read access only.
- **Transport.** HTTPS with a certificate the BFF trusts. NodeDash follows no redirects and treats any
  status other than 200 or 404 as unavailable storage.

## Trust model

The UUID directory is the only thing tying an archive to a node, and NodeDash trusts that layout
rather than enforcing it. Every iDRAC uploads to the same share, typically with the same write
credential, so a compromised or misconfigured BMC could place a file in another node's directory, and
NodeDash would offer it to anyone allowed to download that node's archives. Keep the share's write
credential out of reach of anyone who can change a BMC's settings, and treat archive contents as
coming from the share, not as verified output of the node they are listed under.

## Example deployment

This is one way to meet the requirements on Kubernetes: an NGINX-based CDN in each region serving the
SupportAssist share, with NodeDash reading it through a protected location. Adjust names to your own
charts and secret manager.

1. In each regional CDN namespace, provision a Secret holding an NGINX-compatible password-file entry
   for the shared NodeDash reader, for example `supportassist-download-auth` with a key `htpasswd`.
   Keep the original reader password in your secret manager for the BFF; do not commit either value.
2. Enable a protected, read-only location for the share on the CDN, serving JSON autoindex. In the
   example CDN chart this is:

   ```yaml
   supportassist:
     enabled: true
   ```

   The HTTPS hostname must route the archive path, for example `/supportassist-archives/`, to that
   location. Keep the upload (PUT) listener separate. If the same content is also reachable over plain
   HTTP, redirect the archive path to HTTPS there, so Basic authentication never crosses plain HTTP.
   Anonymous HTTPS reads must return 401.
3. In the NodeDash namespace, provision a Secret, for example `nodedash-supportassist`, with three keys:
   - `SUPPORT_ASSIST_ARCHIVE_URL`: an HTTPS URL containing `{region}`, for example
     `https://cdn.{region}.example.com/supportassist-archives/`. NodeDash replaces `{region}` with the
     Keystone region name, so every region's storage URL must follow the same pattern.
   - `SUPPORT_ASSIST_ARCHIVE_USERNAME` and `SUPPORT_ASSIST_ARCHIVE_PASSWORD`: the shared reader. They
     must match the password-file entry. The username may not contain `:`.

   Where `{region}` is in the hostname, only region names made of letters, digits and `-` work; other
   regions report why archive access is unavailable. Where it is in the path, the region name is
   percent-encoded. Only regions in the user's Keystone catalog are reached.
4. Use the NodeDash chart's `extraEnv` setting to inject the Secret into the BFF:

   ```yaml
   extraEnv:
     - name: SUPPORT_ASSIST_ARCHIVE_URL
       valueFrom: { secretKeyRef: { name: nodedash-supportassist, key: SUPPORT_ASSIST_ARCHIVE_URL } }
     - name: SUPPORT_ASSIST_ARCHIVE_USERNAME
       valueFrom: { secretKeyRef: { name: nodedash-supportassist, key: SUPPORT_ASSIST_ARCHIVE_USERNAME } }
     - name: SUPPORT_ASSIST_ARCHIVE_PASSWORD
       valueFrom: { secretKeyRef: { name: nodedash-supportassist, key: SUPPORT_ASSIST_ARCHIVE_PASSWORD } }
   ```

   Deploy the storage side and verify authentication before rolling out NodeDash. Without a URL, archive
   access reports that downloads are not configured. A storage 404 shows an empty list; DNS, TLS,
   authentication and other storage failures show an error. Collection and polling continue
   independently. After changing the URL or reader credentials, restart NodeDash so it reads the new
   values.

## Verification

- With vendor passthru permission, open an iDRAC node's SupportAssist tab and refresh archives.
- Check filenames, modification times and sizes. Another node's UUID directory must not be accessed.
- Verify collection, listing and downloads work when inspection data is unavailable.
- Confirm storage requests use only `<node_uuid>/` and `<node_uuid>/<filename>`.
  A node without its own directory must show an empty list.
- Start a fresh collection and check that the archive list refreshes on completion without a click.
  Keep manual refresh available if the ZIP is not visible yet.
- Download the expected ZIP and run `unzip -t <filename>.zip`. Job completion alone does not verify it.
- Remove vendor passthru permission and check that both listing and a saved direct download URL fail.
- An unauthenticated browser must not receive an archive; another node's filename must return 404.
- During a large download, cancel the browser transfer and check that the upstream connection closes.
- Check download audit events: `requested`, then `succeeded` when the server finishes sending, or
  `failed` on storage errors or interrupted transfers. Success does not prove the browser saved the ZIP.

Only directory metadata is collected in BFF memory. ZIP bytes stream with backpressure, and disconnects
close the upstream connection. Neither path is cached. Files stay in storage. Manage retention,
archiving, deletion and submission to Dell separately.

Mock mode supports archive metadata and mocked fetch responses. MSW skips native download navigation;
the browser test checks the link and fetches the mock ZIP, while BFF tests exercise native HTTP
attachments and streaming. Verify the complete real download through the deployed BFF and CDN.
