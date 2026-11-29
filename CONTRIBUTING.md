# Contributing

Thanks for improving dsh-superagent. This repository is a research prototype with a
strict evidence culture: a change is not done because it compiles, but because its claim
is reproducible.

## Before you start

- Read [SECURITY.md](SECURITY.md) if the change touches tools, permissions, prompts, role
  profiles, skills or execution.
- Read [docs/industry-benchmark.md](docs/industry-benchmark.md) before claiming a
  capability is "industry best". Unsupported dimensions stay marked as gaps.
- Open an issue for a change that alters a role contract, a gate, a permission default or
  a public claim. Small typo fixes can go straight to a pull request.

## Development setup

Requirements: Node `^22.19.0 || >=24`, pnpm `11.7.0`.

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm typecheck
pnpm vitest run
pnpm build
```

On Windows, the full suite has known host-specific failures (missing `sleep`, file
permission-bit assertions). Report which tests fail and why; do not silently skip them.

## What a pull request must contain

1. **A test for a behavior change.** A new role policy, gate, prompt field or skill
   contract needs a spec that fails without the change and passes with it.
2. **A baseline update** when the 21-role static evidence changes:

   ```bash
   DSH_HOME=/path/to/dsh-home ROLE_EVAL_OUT=docs node --experimental-transform-types scripts/role-eval.ts
   ```

3. **A benchmark update** when the change touches a dimension in
   `docs/industry-benchmark.md`. Change the status and the evidence column together.
4. **A changelog entry** in [CHANGELOG.md](CHANGELOG.md) for user-visible behavior.
5. **No secrets, credentials, customer data or private repository URLs.** Run
   `pnpm secrets:check` before pushing.
6. **No new dependency without a license check.** Run:

   ```bash
   pnpm sbom --sbom-format cyclonedx --lockfile-only > sbom.json
   pnpm licenses:check
   ```

   GPL/AGPL/SSPL/BUSL dependencies are blocked. MPL/LGPL/EPL need an explicit review in
   the pull request.

## Role and skill changes

- A role is a versioned contract, not a prompt string. If you change responsibilities,
  non-goals, tool boundaries, definition of done, handoff, stop conditions or output
  contracts, bump `RoleProfile.version` and update the test expectations.
- A gate skill must be loadable from a clean `DSH_HOME`. If it needs scripts, declare
  that in the manifest; `scan=review` is not a silent pass.
- Do not add `allowed-tools` to a role evidence skill. Tool permission belongs to the
  role matrix in `src/app/projects.ts`, not to a skill's frontmatter.
- New third-party skills need: source URL, license, SHA-256, version, and an
  `Attribution` section. Do not vendor paid runners or scripts you cannot redistribute.

## Commit and review

- Keep one logical change per commit. Prefer a new commit over amending a pushed one.
- Do not skip hooks (`--no-verify`) or signing unless the maintainer asks.
- A reviewer checks the claim, not the diff size: run the command, read the generated
  artifact, and compare the number in the pull request with the number in the file.
- By submitting a pull request you agree to license your contribution under the
  repository's [MIT license](LICENSE).

## Reporting a security issue

Do not open a public issue. Follow [SECURITY.md](SECURITY.md).
