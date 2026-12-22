# Releasing

Releases are cut by [Release Please](https://github.com/googleapis/release-please) in `.github/workflows/release.yml`. On every push to `main` it updates a release pull request with the next version and its `CHANGELOG.md` entry. Merging that pull request tags `vX.Y.Z` and publishes the GitHub Release, which starts `.github/workflows/images.yml` to build and push the container images to GHCR.

## GitHub App

Release Please acts through a GitHub App, not `GITHUB_TOKEN`. GitHub does not start workflows for events made with `GITHUB_TOKEN`, so with it the release pull request never gets the required CI check (and stays blocked) and the published release never builds the images.

1. Create a GitHub App (Settings → Developer settings → GitHub Apps → New GitHub App) owned by the account or organization that owns the repository. It needs no webhook (uncheck "Active") and no callback URL.
2. Repository permissions:

   | Permission    | Access         |
   | ------------- | -------------- |
   | Contents      | Read and write |
   | Pull requests | Read and write |
   | Issues        | Read and write |
   | Metadata      | Read-only      |

   Issues covers the labels Release Please puts on its pull request. Grant nothing else.

3. Generate a private key for the app and install the app on this repository only ("Only select repositories").
4. In the repository settings (Secrets and variables → Actions) add:

   | Kind     | Name                      | Value                                           |
   | -------- | ------------------------- | ----------------------------------------------- |
   | Variable | `RELEASE_APP_ID`          | The app's App ID (its Client ID also works)     |
   | Secret   | `RELEASE_APP_PRIVATE_KEY` | The full contents of the `.pem` private key     |

The workflow mints a short-lived installation token scoped to this repository with only those permissions, and revokes it when the job ends.

## Without the app

Forks and repositories without the variable or the secret fall back to `GITHUB_TOKEN`, and the run logs a "Release app not configured" warning. Releases still work, with these differences:

- CI does not run on the release pull request. Close and reopen it, or push an empty commit to its branch, to start the checks.
- `release.yml` calls `images.yml` directly after a release, since the release event does not start it.

Images built by that direct call name `main` in their provenance. [Rebuild them from the tag](#rebuilding-images) before self-hosted servers can update to that release.

## Rebuilding images

Run the Images workflow from an existing tag to rebuild its images:

```sh
gh workflow run images.yml --repo jonasbpa/facilitu --ref v0.1.0 -f tag=v0.1.0
```

`--ref` has to be the same tag. Self-hosted servers with the automatic updater accept only images whose provenance names the release tag, so images built from `main` leave them on their current version.

## Container images in the release notes

GitHub does not attach container packages to a release, so after the four images are pushed the Images workflow appends a "Container images" section to the release notes: each image's package page, pull command, multi-arch digest, platforms and build provenance attestation. The section sits between `<!-- facilitu-container-images:start -->` and `<!-- facilitu-container-images:end -->` markers and is replaced on every run, so re-runs never duplicate it and the notes from Release Please stay as they are.

To add or refresh the section for a release whose images already exist, without building or tagging anything, run the workflow with `notes_only`:

```sh
gh workflow run images.yml --repo jonasbpa/facilitu -f tag=v0.1.0 -f notes_only=true
```
