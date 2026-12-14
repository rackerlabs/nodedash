# Releasing

CI (`.github/workflows/ci.yml`) tests every pull request and builds its image and chart, but publishes nothing. It
publishes in these cases:

| Trigger | Image (GHCR unless stated) | Chart | GitHub Release |
| --- | --- | --- | --- |
| Push to `main` | `main`, `sha-<commit>` | none | none |
| Preview, run by hand | `sha-<commit>` | `0.0.0-dev.<run>.g<sha>` at `oci://ghcr.io/rackerlabs/charts-dev/nodedash` | none |
| Stable `v*` tag | `<version>`, `sha-<commit>` | `<version>` at `oci://ghcr.io/rackerlabs/charts/nodedash` | yes |
| Prerelease `v*` tag containing `-` | `<version>`, `sha-<commit>` at `harbor.core.ord.pvceng.rax.io/undercloud/nodedash` | `<version>` at `oci://harbor.core.ord.pvceng.rax.io/undercloud/charts/nodedash` | prerelease |

Every chart CI publishes is pinned to the digest of the image built in the same run.

Prereleases publish their image and chart only to Harbor. The `undercloud` project must exist and allow the CI
robot account to pull and push repositories. Set its username and secret in the repository's `HARBOR_REGISTRY_USER` and
`HARBOR_REGISTRY_PASS` Actions secrets. Prerelease publishing uses `rax-internal-access-ubuntu-latest`, which must be
available to this repository and able to reach Harbor. Other builds use `ubuntu-latest`. GitHub Release notes point to
the Harbor image digest and chart. Private projects also require Helm registry credentials for chart pulls and
`imagePullSecrets` for Kubernetes image pulls.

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
