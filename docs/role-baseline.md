# Role baseline

Generated: 2026-11-29T07:18:35.516Z

- DSH_HOME: `D:\dsh-superagent\home`
- Mode: static coverage baseline (live model eval: no)
- Skills: 56, scan clean: 51, review: 5, blocked: 0
- Roles: 21, passed: 21, failed: 0
- Average score: 100/100

> This baseline checks whether a role profile is complete, its named skills are installed, the skills contain the
> evidence vocabulary its tasks require, and the task tools fit the permission envelope. It does not run the model,
> does not score a produced artifact, and cannot prove that a model will follow the skill at runtime. A passing row
> means "equipped", not "observed working". Live task replay remains a separate acceptance step.

| Role | Score | Pass | Gaps |
|---|---:|---|---|
| 产品经理 (pm) | 100 | yes | - |
| 交付经理 (delivery) | 100 | yes | - |
| 调研员 (research) | 100 | yes | - |
| 技术负责人 / 架构师 (tech-lead) | 100 | yes | - |
| 数据库工程师 (dba) | 100 | yes | - |
| 前端工程师 (frontend) | 100 | yes | - |
| 后端工程师 (backend) | 100 | yes | - |
| 移动端工程师 (mobile) | 100 | yes | - |
| 数据分析师 (data) | 100 | yes | - |
| 性能工程师 (performance) | 100 | yes | - |
| 合规与隐私工程师 (compliance) | 100 | yes | - |
| 实现工程师 (implementer) | 100 | yes | - |
| 故障诊断工程师 (debugger) | 100 | yes | - |
| 代码审查员 (reviewer) | 100 | yes | - |
| QA / 构建工程师 (qa) | 100 | yes | - |
| UI 操作者 (ui-operator) | 100 | yes | - |
| 运维工程师 (devops) | 100 | yes | - |
| 文档工程师 (docs) | 100 | yes | - |
| 发布工程师 (release) | 100 | yes | - |
| UI/UX 设计师 (ux) | 100 | yes | - |
| 安全工程师 (security) | 100 | yes | - |

## Failing task detail


## Skill manifests

| Skill | Found | Version | Source | License | Scan | Sha256 |
|---|---|---|---|---|---|---|
| baseline-ui | yes | 1.0.0 | community/declared | unknown | clean | 33d3f4683345 |
| code-review | yes | 1.0.0 | awesome-copilot | MIT | clean | 9c921a8d8813 |
| create-prd | yes | 1.0.0 | phuryn/pm-skills | MIT | clean | e3aa10a437ed |
| deploy-to-vercel | yes | 1.0.0 | vercel-labs/agent-skills | MIT | clean | cfbc10a0ff98 |
| design | yes | 1.0.0 | anthropics/skills | Apache-2.0 | review | c63a90d2e740 |
| devops-rollout-plan | yes | 1.0.0 | awesome-copilot | MIT | clean | 4895d403e08e |
| executing-plans | yes | 1.0.0 | obra/superpowers | MIT | review | 9f57a251b39f |
| flow-closeout | yes | 1.0.0 | obra/superpowers (finishing-a-development-branch), adapted | MIT | clean | 212d9ba9c1f6 |
| flow-debug | yes | 1.0.0 | obra/superpowers (systematic-debugging), adapted | MIT | clean | 2ae7dc53c790 |
| flow-execute | yes | 1.0.0 | obra/superpowers (executing-plans), adapted | MIT | clean | 40afe8edcc6f |
| flow-intake | yes | 1.0.0 | mattpocock/skills (triage), adapted | MIT | clean | 9651b7bd8017 |
| flow-quality | yes | 1.0.0 | obra/superpowers (verification-before-completion), adapted | MIT | clean | 5c4847d91551 |
| flow-review | yes | 1.0.0 | mattpocock/skills (code-review), adapted | MIT | clean | 47205f03c738 |
| flow-security | yes | 1.0.0 | Anthropic security guidance, adapted (reference only, no text copied) | Reference-only | clean | 57985de20d47 |
| flow-staffing | yes | 1.0.0 | obra/superpowers (writing-plans + subagent-driven-development), adapted | MIT | clean | ef3b42815e65 |
| frontend-design | yes | 1.0.0 | anthropics/skills | Apache-2.0 | clean | 9ac630a42a2a |
| frontend-ui-engineering | yes | 1.0.0 | community/declared | unknown | clean | a0d7cb46e00b |
| gdpr-compliant | yes | 1.0.0 | awesome-copilot | MIT | clean | 667200808265 |
| implement | yes | 1.0.0 | mattpocock/skills | MIT | clean | 483bdc4ccf4a |
| kpi-dashboard-design | yes | 1.0.0 | community/declared | unknown | clean | 7d7974eb6ec7 |
| loglens-android-dev | yes | 1.0.0 | dsh-superagent/self | MIT | clean | a52ad72b57bf |
| loglens-build-verify | yes | 1.0.0 | dsh-superagent/self | MIT | clean | 4291b7637da2 |
| loglens-code-review | yes | 1.0.0 | dsh-superagent/self | MIT | clean | e18965f209e7 |
| loglens-delivery-lead | yes | 1.0.0 | dsh-superagent/self | MIT | clean | 13ce57ac0a19 |
| loglens-release | yes | 1.0.0 | dsh-superagent/self | MIT | clean | a5b9102624c6 |
| loglens-tech-lead | yes | 1.0.0 | dsh-superagent/self | MIT | clean | 34f0a6c68772 |
| loglens-ux | yes | 1.0.0 | dsh-superagent/self | MIT | clean | 2fae7609cedb |
| nodejs-backend | yes | 1.0.0 | local/role-pack | MIT | clean | 0db88390dd21 |
| nodejs-backend-patterns | yes | 1.0.0 | local/role-pack | MIT | clean | de9bb2c87468 |
| performance-optimization | yes | 1.0.0 | local/role-pack | MIT | clean | e3ee610e502c |
| postgres | yes | 1.0.0 | planetscale/database-skills | MIT | clean | f64f17253d3b |
| postgresql-code-review | yes | 1.0.0 | awesome-copilot | MIT | clean | 5c2f68120440 |
| pre-mortem | yes | 1.0.0 | phuryn/pm-skills | MIT | clean | 0e5d92bdcf0e |
| react-best-practices | yes | 1.0.0 | vercel-labs/agent-skills | MIT | clean | edbad2b35c97 |
| release-notes | yes | 1.0.0 | phuryn/pm-skills | MIT | clean | b617edd39e72 |
| repomix-explorer | yes | 1.0.0 | local/role-pack | MIT | clean | c1eed8c55a1b |
| research | yes | 1.0.0 | mattpocock/skills | MIT | clean | 1f629e18ab89 |
| role-assurance-evidence | yes | 1.2.0 | dsh-superagent/self | MIT | clean | 1aadcbc20183 |
| role-engineering-evidence | yes | 1.2.0 | dsh-superagent/self | MIT | clean | ccf56d3ce5d8 |
| role-planning-evidence | yes | 1.2.0 | dsh-superagent/self | MIT | clean | 0cdd907fe581 |
| role-privacy-compliance | yes | 1.0.0 | dsh-superagent/self | MIT | clean | 7c17ed16c590 |
| role-technical-writing | yes | 1.0.0 | dsh-superagent/self | MIT | clean | 2619158e4728 |
| security-review | yes | 1.0.0 | awesome-copilot | MIT | clean | 002392d88637 |
| sprint-plan | yes | 1.0.0 | phuryn/pm-skills | MIT | clean | 54ac27165fd7 |
| sql-queries | yes | 1.0.0 | phuryn/pm-skills | MIT | clean | 18da062d5171 |
| systematic-debugging | yes | 1.0.0 | obra/superpowers | MIT | clean | 96e323b894b6 |
| tdd | yes | 1.0.0 | mattpocock/skills | MIT | clean | 5505d25bbaa8 |
| test-driven-development | yes | 1.0.0 | obra/superpowers | MIT | clean | f496b60d1a39 |
| ui-styling | yes | 1.0.0 | anthropics/skills | Apache-2.0 | review | d705db8800b9 |
| ui-ux-pro-max | yes | 1.0.0 | nextlevelbuilder/ui-ux-pro-max-skill | MIT | clean | ff2525a43b1f |
| user-stories | yes | 1.0.0 | phuryn/pm-skills | MIT | clean | 8ce89cd81de5 |
| vercel-optimize | yes | 1.0.0 | vercel-labs/agent-skills | MIT | review | 8f683b5339d4 |
| verification-before-completion | yes | 1.0.0 | obra/superpowers | MIT | clean | fa1dc78197ec |
| web-design-guidelines | yes | 1.0.0 | vercel-labs/agent-skills | MIT | clean | 17e48da905f8 |
| webapp-testing | yes | 1.0.0 | anthropics/skills | Apache-2.0 | review | f80f6db8dcee |
| writing-plans | yes | 1.0.0 | obra/superpowers | MIT | clean | 035c8de3706c |
