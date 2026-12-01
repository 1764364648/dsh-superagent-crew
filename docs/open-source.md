# Open-source release checklist

This file records what is actually done, not what is planned. A checked item has an
artifact in the repository; an unchecked item has none.

## Repository readiness

| Item | Status | Evidence |
| --- | --- | --- |
| Public README with scope, quick start and limitations | Done | `README.md` |
| License | Done | `LICENSE` (MIT, 2026) |
| Contribution guide | Done | `CONTRIBUTING.md` |
| Code of conduct | Done | `CODE_OF_CONDUCT.md` |
| Security policy and threat model | Done | `SECURITY.md` |
| Changelog | Done | `CHANGELOG.md` (0.4.0) |
| CI workflow | Added, **not run on a public remote** | `.github/workflows/ci.yml` |
| Dependency update bot | Added, not active | `.github/dependabot.yml` |
| SBOM | Generated locally; CI uploads it | `sbom.json` (not committed) |
| License gate | Passed | `docs/licenses.md`; 289 components, 277 allowed, 12 MPL-2.0, 0 forbidden, 0 unknown |
| Secret heuristic | Passed | `node scripts/check-secrets.mjs`, 322 files |
| Role live eval | Passed against a real model endpoint | `docs/role-live-baseline.md`; 84 calls (63 text + 21 tool trajectories), 21/21 roles, average 100 |
| gitleaks history scan | **Not run** | CI only |
| Git repository initialized | Done | `main`, root commit `6d06f52` |
| Remote configured (private first) | Done | `origin` `github.com/1764364648/dsh-superagent-guild`, private |
| Tag / GitHub release | **No** | — |
| npm publish | **Deliberately disabled** | `"private": true`; this is a DSH bundle, not a library |

## Before the first public push

1. Done: initialized `main` and created root commit `6d06f52` with 292 files.
2. Confirm the license holder string in `LICENSE`. It currently says
   "DeepSeek Harness Team"; change it only if the rights holder is different.
3. Add the public remote and push a **private** repository first.
4. Run the CI workflow on that remote. A green local typecheck is not a green CI run.
5. Generate the SBOM and attach it to the first release:

   ```bash
   pnpm sbom --sbom-format cyclonedx --lockfile-only > sbom.json
   pnpm licenses:check
   pnpm secrets:check
   ```

6. Run gitleaks over the full history, not only the working tree:

   ```bash
   gitleaks detect --source . --redact
   ```

7. Review `docs/licenses.md`; the 12 MPL-2.0 `lightningcss` platform packages are
   build-time only but must stay disclosed.
8. Decide whether the three evidence skills are published as a separate skill pack or
   only shipped in this repository. They are MIT and self-authored, so either is valid.

## Release artifact

- Version: `0.3.3`.
- Artifact: source tarball from the tag, plus `sbom.json`.
- Checksums: publish SHA-256 for the tarball and the SBOM.
- No npm package until the maintainers decide; the `private` flag prevents an accidental
  publish.

## Provenance

- Role evidence skills are first-party, MIT, and carry an `Attribution` section naming
  the public methods they merge. No upstream scripts, MCP servers or paid runners are
  vendored.
- Community skills referenced by roles are external inputs; their source and license
  status are recorded by `src/app/role-skills.ts` as `clean`, `review` or `blocked`.
- The license report is generated from the lockfile, not from memory. Re-run it after
  every dependency change.
