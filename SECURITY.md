# Security policy

## Supported versions

| Version | Supported |
| --- | --- |
| `0.3.x` | Yes |
| `0.2.x` | No |
| `0.1.x` | No |

This is a research prototype. A fix is best-effort, not a commercial SLA.

## Reporting a vulnerability

Do **not** open a public issue for a vulnerability.

Use the repository host's private vulnerability reporting / security advisory feature.
If that is unavailable, contact the maintainer through the public contact address in
`package.json` and state that the report is security-sensitive. Never include live
credentials, customer data or a working exploit against a third-party system.

Please include:

- affected version and commit;
- the tool, role or endpoint involved;
- reproduction steps and the expected versus actual result;
- impact, especially whether it crosses a role boundary or reaches host files;
- any suggested fix.

Target response: acknowledge within 72 hours, triage within 7 days, and coordinate
disclosure within 90 days or sooner when a fix ships. Credit is offered unless you ask
to remain anonymous.

## Threat model

The assets worth protecting are:

- the host filesystem and process table;
- GitHub/Feishu credentials and model API keys;
- the repository contents and pull-request permissions;
- the integrity of role contracts, gate decisions and audit records;
- other tenants' data on the same host.

Trust boundaries:

1. **Untrusted input** — GitHub issues, Feishu messages, web pages, attachments, model
   output, skill text and tool results.
2. **Role boundary** — a worker may only call the tools, paths, programs and hosts in
   its `RoleProfile`.
3. **Host boundary** — the DSH process, its state directory, credentials and network.
4. **Supply chain** — third-party skills and dependencies.

## Security controls in this repository

- **Skill gate**: `write`, `edit`, `bash`, `pwsh`, `job_kill`, `web_search` and
  `web_fetch` require a gate skill recorded from a successful `tools/post-execute`
  result. The model's claim that it loaded a skill is not trusted.
- **Role tool scope**: a non-empty `profile.tools` narrows the worker's tool set;
  mutating roles are still blocked from tools outside it.
- **Role policy**: `allowPaths`, `allowCommands` and `allowDomains` are checked at the
  tool input layer:
  - paths must match role globs; `..` traversal is rejected;
  - shell commands are split on `;`, `&&`, `||` and `|`; each segment must start with an
    allowed program; command substitution, backticks, redirection and background `&` are
    rejected; destructive `git reset --hard`, `git push`, `docker prune`,
    `kubectl delete`, `npm publish` and similar are rejected even when the program is
    allowed;
  - `web_fetch` hosts must match the role's domain list (`*` and `*.example.com`
    supported); local-network access is still denied by the existing host governance.
- **Approval gate**: publish, push and other sensitive actions still go through the
  host's approval flow and audit log.
- **Supply chain**: skill manifest records source, version and SHA-256; the license
  gate blocks strong copyleft; CI runs gitleaks and the local secret heuristic.

## Known limitations

- **The OS sandbox is partial.** Worker Sessions use the DSH host's `workspace-write`
  preset, so shell and file writes are confined to the session workspace. On Windows the
  ACL backend is partial: reads stay unconfined, NTFS hard links can alias a file across
  paths, and the workspace integrity label needs an elevated host process. The role policy
  remains an input filter, not a kernel boundary.
  `python -c`, `node -e`, `npx` or a build script inside an allowed program can still read
  what the process can read, and can write inside the workspace. Run untrusted work in a
  container or a disposable VM with no host credentials.
- **Prompt injection is not solved.** Gate skills and role policies reduce the blast
  radius; they do not make a model immune to instructions inside a repository, issue or
  web page. Treat every model decision that reaches a tool as untrusted.
- **Skill text is code-adjacent.** A `scan=review` skill may contain scripts. The role
  matrix decides whether the worker can run them; review the skill before enabling a
  role that has shell access.
- **The live eval is not a real-repository run.** It covers 21 roles × 3 text scenarios
  plus 21 virtual tool trajectories; no virtual tool has side effects, and the trajectory
  score measures planning and tool discipline rather than execution against a live repo.
- **Local Windows test suite has host-specific failures.** Passing role and documentation
  tests is not proof that every host integration works.

## Deployment guidance

- Run with a dedicated unprivileged user and a dedicated `DSH_HOME`.
- Do not mount the host root, the user's home, SSH keys, cloud credentials or a
  production kubeconfig into the workspace.
- Use a GitHub token scoped to the target repository, not an organization-wide token.
- Keep the panel on loopback unless you put authentication and TLS in front of it.
- Rotate any credential that may have appeared in a prompt, log, screenshot or
  attachment. The secret scanner is a heuristic, not proof of absence.
- Review third-party skills before enabling them; a skill can carry instructions that
  conflict with the role contract.

## Supply-chain policy

- New dependencies need a permissive license and a lockfile entry.
- `pnpm licenses:check` is a release gate; `docs/licenses.md` records the last run.
- `pnpm sbom --sbom-format cyclonedx --lockfile-only > sbom.json` produces the SBOM
  attached to releases. CI uploads it as an artifact.
- Do not vendor paid runners, private MCP servers or scripts you cannot redistribute.
- A skill's `Attribution` section must name the upstream source and what was not copied.
