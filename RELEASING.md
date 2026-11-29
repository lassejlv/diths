# Releasing

Publishing is the `npm` workflow ([.github/workflows/npm.yml](.github/workflows/npm.yml)). It runs when a GitHub release is published, or by hand with a tag (Actions → npm → Run workflow).

The workflow:

1. Checks out the tag and fails unless the tag, `package.json` and `src/version.ts` agree. `bun run check:version` checks the last two locally.
2. Builds `dist/` and runs every test in every runtime.
3. Runs `npm publish --provenance --access public`. A version already on npm is skipped without failing, so re-running a release is safe.

`prepublishOnly` rebuilds `dist/` on every publish, so a stale build cannot ship. `publishConfig.provenance` asks for a provenance attestation, which only a CI provider such as GitHub Actions can produce.

## Authentication

The workflow tries these in order:

1. **Trusted publishing (OIDC), the normal path.** On npmjs.com, under the package's Settings → Trusted Publisher, add GitHub Actions with owner `lassejlv`, repository `diths`, workflow `npm.yml` and no environment, and allow `npm publish`. The job's `id-token: write` permission does the rest, with no secret.
2. **An `NPM_TOKEN` repository secret, only when trusted publishing is not set up.** Create a granular access token with read and write access, a short expiry and Bypass two-factor authentication ticked (CI cannot answer a 2FA prompt). Save it as the `NPM_TOKEN` secret under Settings → Secrets and variables → Actions. Once trusted publishing works, delete the secret, revoke the token, and set the package to require two-factor authentication and disallow tokens.
