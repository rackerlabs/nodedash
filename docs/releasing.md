# Releasing

CI (`.github/workflows/ci.yml`) tests every pull request and builds its image and chart, but publishes nothing. It
publishes in three cases:

| Trigger | Image (`ghcr.io/rackerlabs/nodedash`) | Chart | GitHub Release |
| --- | --- | --- | --- |
| Push to `main` | `main`, `sha-<commit>` | none | none |
| Preview, run by hand | `sha-<commit>` | `0.0.0-dev.<run>.g<sha>` at `oci://ghcr.io/rackerlabs/charts-dev/nodedash` | none |
| `v*` tag | `<version>`, `sha-<commit>` | `<version>` at `oci://ghcr.io/rackerlabs/charts/nodedash` | yes |

Every chart CI publishes is pinned to the digest of the image built in the same run.

## Testing a branch on a deployment

Run a preview instead of pushing a tag. The repository uses immutable releases, so a pushed tag and its release are
permanent: they cannot be deleted, moved or reused.

```bash
gh workflow run ci --ref <branch>
```

Or use **Run workflow** on the Actions tab. The run summary shows the image digest and the install command:

```bash
helm upgrade --install nodedash oci://ghcr.io/rackerlabs/charts-dev/nodedash --version 0.0.0-dev.<run>.g<sha> -f my-values.yaml
```

Previews go to a separate chart repository so they never appear among releases. Delete old ones from the
`charts-dev/nodedash` package on GHCR whenever you like.

## Cutting a release

Tag the commit on `main` and push the tag:

```bash
git tag v0.3.0
git push origin v0.3.0
```

A tag with a hyphen, such as `v0.3.0-rc1`, is published as a pre-release. It is permanent too, so use it only for a
real release candidate. CI creates the GitHub Release only after it has pushed the image and chart, so a failed build
leaves no release behind.
