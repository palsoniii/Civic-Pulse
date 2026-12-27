# 9. Releases through a branch that only the pipeline writes to

**Status:** accepted, 2026-12-27.

## Context
A merge to `main` should reach the cluster by itself: only what changed, only what passed its tests, and without giving GitHub access to the cluster. `main` should be able to be protected, so the pipeline cannot write to it.

## Decision
**One workflow** (`.github/workflows/ci.yml`) for pull requests and `main`. After the tests, on `main` only: publish, sign, deploy.

**A version is the hash of what goes into the image** (`scripts/delivery.mjs`). A service is released when that hash is not the one that runs. This needs no list of changed files, repeats what a failed run missed, and never builds the same code twice. A shared package or `package-lock.json` changes every service that uses it.

**The branch `deploy`** has the chart and `images.yaml` with the digests. The pipeline writes it, Argo CD reads it every three minutes.
- GitHub needs no key to the cluster, and the cluster needs none to GitHub: the repo is public.
- No endless loop: the workflow only starts for `main` and pull requests, and commits made with the workflow's own token start nothing. A run without a change writes no commit.
- Each service gets its own commit, so one can be reverted without the others.

| Tool | For |
|---|---|
| GitHub Container Registry | Holds the images. Free for public ones |
| BuildKit attestations | List of contents (SBOM) and build record, stored with the image |
| Cosign (Sigstore) | Signs without a key of ours: the certificate says "this workflow, on main" and is public |
| Trivy | Finds known vulnerabilities. We run its image by digest: the tags of its GitHub Action were taken over in March 2026 |
| kubeconform, actionlint | Check the chart and the workflows without a cluster |
| Dependabot | Weekly updates for npm, Docker and Actions, only versions that are a week old |

**Order on `main`:** both builds (amd64, and arm64 on an Arm machine) are scanned, then published without a tag. Once every test has passed, they are joined, tagged and signed. The last job checks the signature and writes the digest it belongs to.

## Rolling back
Revert the commit on `deploy`. The old image is there, so nothing is built. The pipeline sees that the version was reverted and does not release it again with the next merge; other services go on. It is released again when its code changes, or when the revert is reverted. Reverting the code on `main` also works: its old hash has an image already.

## Consequences
- **The signature is checked by the pipeline, not by the cluster.** Whoever can push to `deploy` can run any image. A checker in the cluster would cost memory; a rule on GitHub for that branch costs nothing.
- An update of Alpine's packages reaches an image only when something else in it changes.
- Dependabot does not see the images in the chart's `values.yaml`, nor those in the scripts. Update them by hand.
- If several merges wait, only the newest runs, and it releases all of them.
- Permissions are given per job. Only `publish` and `sign` can write packages, and only `deploy` can write to the repo.
