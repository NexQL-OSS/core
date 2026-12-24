# Releasing NexQL Core

`package.json` `"version"` is the only version you edit. It is the **stable** release (even minor). `package-lock.json` and the latest stable `CHANGELOG.md` heading must match it. The git tag for that release is `v` plus that version, once: `v2.8.2`, never `vv2.8.2`.

Nightly versions are not written into `package.json` and are not git tags. `scripts/compute-nightly-version.js` derives them (`2.8.1` → `2.9.1`, `2.8.2` → `2.9.2`).

`scripts/check-release-version.js` fails the PR, the core release, and both pro publish workflows when those sources disagree. A missing changelog section fails the stable release. There is no generated-notes fallback.

**Who publishes:** the Marketplace and Open VSX listing `ric-v.postgres-explorer` is the Pro build, and only the private pro repo publishes it. Core's tag workflow builds the free VSIX and creates the GitHub Release. Local `make publish*` targets refuse to run so a local publish cannot replace Pro with the free build.

Secrets, tokens, and the long operator notes are in [docs/RELEASE_CI_SETUP.md](docs/RELEASE_CI_SETUP.md).

## Current published versions

| Channel | Version | Where |
|---------|---------|--------|
| Stable | `2.10.0` | Marketplace release, Open VSX `ric-v.postgres-explorer`, git tag `v2.10.0` |
| Nightly | `2.9.2` | Marketplace pre-release, Open VSX `ric-v.postgres-explorer-nightly` |

`2.5.1` and `2.2.3` were never published. Do not tag them.

## Stable

1. Add `## [X.Y.Z] - YYYY-MM-DD` at the top of `CHANGELOG.md` (keep `## [Unreleased]` only for notes that have not shipped). `X.Y.Z` must be a new even-minor version, higher than the last release.
2. Set that same version in `package.json`.
3. Update the lockfile header without rewriting the file:

   ```bash
   npm install --package-lock-only
   ```

   If that churns unrelated lock entries, change only the root `"version"` and `packages[""].version`.
4. Check, commit, and tag the commit that contains those files:

   ```bash
   node scripts/check-release-version.js
   git add package.json package-lock.json CHANGELOG.md
   git commit -m "chore(release): bump version to X.Y.Z"
   git tag -a "vX.Y.Z" -m "Release vX.Y.Z"
   git push origin main
   git push origin "vX.Y.Z"
   ```

5. The core tag push runs **Release (Free build)**. It checks out `vX.Y.Z`, refuses a mismatch, runs unit tests, packages the free VSIX, and opens a GitHub Release from the changelog section. It does not publish to any registry.
6. Tag the pro repo with the same `vX.Y.Z` and push it (or run **Publish Extension (Pro)** with input `X.Y.Z`). It checks out core at `vX.Y.Z`, so step 4 must come first. It runs the core and pro unit tests, builds one VSIX per platform (`linux-x64`, `linux-arm64`, `darwin-x64`, `darwin-arm64`, `win32-x64`) and publishes each to the Marketplace and Open VSX.

`make git-tag` bumps, checks, commits, tags, and pushes core. It refuses an odd minor and a doubled `v`. It does not update the changelog or tag pro. Prefer the steps above.

To republish: re-run the failed jobs of **Publish Extension (Pro)**, or run it again with the version. Platform/version pairs that already uploaded are skipped; the missing ones go through.

## Nightly

Do not tag. Bump the stable patch first (`2.8.1` → `2.8.2`), push core `main`, then run **Publish Nightly Extension (Pro)** in the pro repo (`core_ref` = `main`). It publishes Marketplace pre-release `2.9.2` and Open VSX `postgres-explorer-nightly` `2.9.2`, one VSIX per platform. Core's **Build Nightly (Free)** only builds artifacts.

The registries reject a version that already exists. A nightly from an unchanged `2.8.2` publishes `2.9.2` once; the next one needs a patch bump.

## Publishing tools and sign-in

| Tool | Version | Sign-in |
|------|---------|---------|
| `@vscode/vsce` | `4.1.1` (needs Node 22) | VS Code Marketplace: `VSCE_PAT` secret in the pro repo until 2027-01-27, then trusted publishing (`publish --oidc`) |
| `ovsx` | `1.4.0` | Open VSX: `OVSX_PAT` secret in the pro repo |

The versions are set as `VSCE_VERSION` / `OVSX_VERSION` in the workflows and `Makefile`. Change them together and keep them exact.

Both pro publish workflows, and core's free nightly build, run `scripts/check-vsix-contents.js` on each VSIX. It fails when a runtime module re-included by `.vscodeignore` or a required file is missing, or when source, `.env` files, token files or a nexql-mcp binary are inside. A ref older than this script cannot be rebuilt by these workflows. To check a local build:

```bash
node scripts/check-vsix-contents.js postgres-explorer-pro.vsix --pro --target linux-x64
```

If packaging stops on the vsce secret scan, look at the reported file first. For a confirmed false positive, allow only the named rule with `--allow-package-secrets <name>`. Never use `--allow-package-all-secrets`.

### Trusted publishing policies (publisher owner, once)

Not set up yet: 2.10.0 is published with the saved `VSCE_PAT`, which stops working on 2027-01-27. Create the policies, then put `--oidc` and `id-token: write` back in both pro workflows.

On the Marketplace publisher page for `ric-v`, open **Trusted Publishing** and create two GitHub Actions policies for the `NexQL-OSS/pro` repository:

1. workflow `publish-nightly.yml`
2. workflow `publish.yml`

Neither workflow uses a GitHub environment. The pro repo is private, so a new policy must be used **within 48 hours**: create it just before that workflow's first run. If it lapses, create it again.

For the first OIDC release, publish the **nightly first**, confirm all five targets on the Marketplace, then publish stable.

### Re-runs

Re-run only the failed jobs. Both registries are called with `--skip-duplicate`, so a platform that is already published ends green. 

### Fallback: scoped token (manual, disabled by default)

Use only if OIDC publishing is broken. Drop this section after two stable releases have published with OIDC.

1. Create an Azure DevOps token limited to **one organization** (not "All accessible organizations") with only the **Marketplace (Manage)** scope and a short expiry.
2. Download the `extension-<target>` (stable) or `nightly-vsix-<target>` (nightly) artifacts from the failed run. They expire after 7 and 3 days.
3. On a maintainer machine, publish each VSIX. For nightly, use the `marketplace-<target>.vsix` file and add `--pre-release`.

   ```bash
   read -rs VSCE_PAT && export VSCE_PAT
   npx -y @vscode/vsce@4.1.1 publish --skip-duplicate --packagePath postgres-explorer-pro.vsix
   unset VSCE_PAT
   ```

4. Revoke the token.

## Tag rule

| Input | Result |
|-------|--------|
| `2.4.1` | tag `v2.4.1` |
| `v2.4.1` | tag `v2.4.1` |
| `vv2.4.1` | refused |

The stable workflow listens for tags matching `v[0-9]*`, then requires the rest to be `MAJOR.MINOR.PATCH`. `vv0.1.5` does not start a publish.

## Private pro repo

`NexQL-OSS/pro` holds both publish workflows and the `OVSX_PAT` secret. Keep registry secrets out of core. nexql-mcp is not vendored into the Pro VSIX: Pro launches it via `npx` or the user's own install.

Operator details: [docs/RELEASE_CI_SETUP.md](docs/RELEASE_CI_SETUP.md).
