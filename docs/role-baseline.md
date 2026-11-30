# Role baseline

Generated: 2026-11-30T18:41:25.138Z

- DSH_HOME: `D:\dsh-superagent\home`
- Mode: static coverage baseline (live model eval: no)
- Skills: 135, scan clean: 125, review: 10, blocked: 0
- Roles: 21, passed: 21, failed: 0
- Average score: 100/100

> This baseline checks whether a role profile is complete, its named skills are installed, the skills contain the
> evidence vocabulary its tasks require, and the task tools fit the permission envelope. It does not run the model,
> does not score a produced artifact, and cannot prove that a model will follow the skill at runtime. A passing row
> means "equipped", not "observed working". Live task replay remains a separate acceptance step.

| Role | Score | Pass | Gaps |
|---|---:|---|---|
| 产品经理 (pm) | 100 | yes | - |
| 交付经理 / 项目经理 (delivery) | 100 | yes | - |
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
| accessibility | yes | 1.0.0 | addyosmani/web-quality-skills | MIT | clean | 5f96552e41db |
| adaptive | yes | 1.0.0 | android/skills | Apache-2.0 | clean | e7a778745599 |
| android-adaptive-ui | yes | 1.0.0 | android/skills | Apache-2.0 | clean | 316747772402 |
| android-for-cars-parked-apps | yes | 1.0.0 | android/skills | Apache-2.0 | clean | e438fb4eebb4 |
| animation-designer | yes | 1.0.0 | local/public-skill-pack | unknown | clean | b624732ab78f |
| ant-design | yes | 1.0.0 | local/unverified | unknown | clean | 06485ca9243f |
| antd | yes | 1.0.0 | local/unverified | unknown | clean | bc681b166779 |
| banner-design | yes | 1.0.0 | local/unverified | unknown | clean | 0f238fa0fd89 |
| baseline-ui | yes | 1.0.0 | community/declared | unknown | clean | 33d3f4683345 |
| brand | yes | 1.0.0 | local/unverified | unknown | review | 299ccafd3da3 |
| brand-guidelines | yes | 1.0.0 | local/unverified | unknown | clean | ad81f5dc58ab |
| build-dashboard | yes | 1.0.0 | anthropics/knowledge-work-plugins | Apache-2.0 | clean | b5ff9a8bf1e6 |
| canvas-design | yes | 1.0.0 | local/unverified | unknown | clean | 1406efe98946 |
| code-review | yes | 1.0.0 | mattpocock/skills | MIT | clean | 9c921a8d8813 |
| core-web-vitals | yes | 1.0.0 | addyosmani/web-quality-skills | MIT | clean | 32f87ca8b799 |
| create-prd | yes | 1.0.0 | phuryn/pm-skills | MIT | clean | e3aa10a437ed |
| dashboard-design | yes | 1.0.0 | local/unverified | unknown | clean | 87ce1eaf696c |
| defect-loop-standard | yes | 1.0.0 | dsh-superagent/self (industry standards digest) | MIT | clean | 5b9ba13ab11d |
| deploy-to-vercel | yes | 1.0.0 | vercel-labs/agent-skills | MIT | clean | cfbc10a0ff98 |
| design-critique | yes | 1.0.0 | anthropics/knowledge-work-plugins | Apache-2.0 | clean | 4b51de88442c |
| design-mobile-first | yes | 1.0.0 | local/public-skill-pack | unknown | clean | af7b78cb3f61 |
| design-system | yes | 1.0.0 | local/unverified | unknown | review | f45fcd5ad4a9 |
| design-taste-frontend | yes | 1.0.0 | local/public-skill-pack | unknown | clean | aa194351b246 |
| devops-rollout-plan | yes | 1.0.0 | awesome-copilot | MIT | clean | 4895d403e08e |
| diagnosing-bugs | yes | 1.0.0 | mattpocock/skills | MIT | review | 849198df88cd |
| display-glasses-with-jetpack-compose-glimmer | yes | 1.0.0 | android/skills | Apache-2.0 | clean | 5b748165f146 |
| eas-app-stores | yes | 1.0.0 | expo/skills | MIT | clean | 78a606f38555 |
| eas-hosting | yes | 1.0.0 | expo/skills | MIT | clean | 1dc78f679a5a |
| eas-observe | yes | 1.0.0 | expo/skills | MIT | clean | bddb686ae229 |
| eas-simulator | yes | 1.0.0 | expo/skills | MIT | clean | b2a88c5c7765 |
| eas-update | yes | 1.0.0 | expo/skills | MIT | clean | 0c37ae447cf8 |
| eas-update-insights | yes | 1.0.0 | expo/skills | MIT | clean | a5c9e18b9ae2 |
| eas-workflows | yes | 1.0.0 | expo/skills | MIT | review | 4368566ba673 |
| ecc-security-review | yes | 1.0.0 | affaan-m/ECC | MIT | clean | 02a6f2768604 |
| edge-to-edge | yes | 1.0.0 | android/skills | Apache-2.0 | clean | 4ca04cb6a533 |
| emil-design-eng | yes | 1.0.0 | local/public-skill-pack | unknown | clean | 965cc3108047 |
| executing-plans | yes | 1.0.0 | obra/superpowers | MIT | review | 9f57a251b39f |
| expo-animation | yes | 1.0.0 | expo/skills | MIT | clean | 91700125d03b |
| expo-app-clip | yes | 1.0.0 | expo/skills | MIT | clean | ac2f6d3e5b0a |
| expo-brownfield | yes | 1.0.0 | expo/skills | MIT | clean | 02a13f4483da |
| expo-data-fetching | yes | 1.0.0 | expo/skills | MIT | clean | e1154813edd9 |
| expo-dev-client | yes | 1.0.0 | expo/skills | MIT | clean | f2fe5dab2e04 |
| expo-dom | yes | 1.0.0 | expo/skills | MIT | clean | 08fe00861977 |
| expo-examples | yes | 1.0.0 | expo/skills | MIT | clean | f892153712ce |
| expo-module | yes | 1.0.0 | expo/skills | MIT | clean | 83c2c0602c44 |
| expo-overview | yes | 1.0.0 | expo/skills | MIT | clean | 159a7b5b78f2 |
| expo-project-structure | yes | 1.0.0 | expo/skills | MIT | clean | 120b036f702d |
| expo-router | yes | 1.0.0 | expo/skills | MIT | clean | 605234749eee |
| expo-ui | yes | 1.0.0 | expo/skills | MIT | review | 907c9caba472 |
| expo-upgrade | yes | 1.0.0 | expo/skills | MIT | clean | 21f728bc9316 |
| expo-web-to-native | yes | 1.0.0 | expo/skills | MIT | clean | dc029e885774 |
| fixing-accessibility | yes | 1.0.0 | local/unverified | unknown | clean | 0ce932f6ffb6 |
| fixing-metadata | yes | 1.0.1 | local/unverified | unknown | clean | afb77dec378a |
| fixing-motion-performance | yes | 1.0.0 | local/unverified | unknown | clean | cde650dd7238 |
| flow-closeout | yes | 1.0.0 | obra/superpowers (finishing-a-development-branch), adapted | MIT | clean | 212d9ba9c1f6 |
| flow-debug | yes | 1.0.0 | obra/superpowers (systematic-debugging), adapted | MIT | clean | ed326b03cffb |
| flow-execute | yes | 1.1.0 | obra/superpowers (executing-plans), adapted | MIT | clean | 3af513ef67a7 |
| flow-intake | yes | 1.0.0 | mattpocock/skills (triage), adapted | MIT | clean | 9651b7bd8017 |
| flow-quality | yes | 1.0.0 | obra/superpowers (verification-before-completion), adapted | MIT | clean | cb426d0aaeb8 |
| flow-review | yes | 1.1.0 | mattpocock/skills (code-review), adapted | MIT | clean | d2dbcec0fe9b |
| flow-security | yes | 1.0.0 | Anthropic security guidance, adapted (reference only, no text copied) | Reference-only | clean | 57985de20d47 |
| flow-staffing | yes | 1.0.0 | obra/superpowers (writing-plans + subagent-driven-development), adapted | MIT | clean | ef3b42815e65 |
| frontend-design | yes | 1.0.0 | anthropics/skills | Apache-2.0 | clean | 9ac630a42a2a |
| frontend-task-router | yes | 1.0.0 | dsh-superagent/self | MIT | clean | a24879549569 |
| frontend-ui-engineering | yes | 1.0.0 | community/declared | unknown | clean | a0d7cb46e00b |
| gdpr-compliant | yes | 1.0.0 | awesome-copilot | MIT | clean | 667200808265 |
| glance-appwidget-updates-and-memory | yes | 1.0.0 | android/skills | Apache-2.0 | clean | 9c4827e8b89a |
| glance-canonical-layouts | yes | 1.0.0 | android/skills | Apache-2.0 | clean | 7a6db0d7d917 |
| impeccable | yes | 4.8.0 | pbakaus/impeccable | Apache-2.0 | review | d337f1c27d5f |
| implement | yes | 1.0.0 | mattpocock/skills | MIT | clean | 483bdc4ccf4a |
| improve-ui | yes | 1.0.0 | local/unverified | unknown | clean | 013dee1a1a8e |
| ink-app-builder | yes | 1.0.0 | android/skills | Apache-2.0 | clean | 20469c8edf28 |
| ink-custom-brush-builder | yes | 1.0.0 | android/skills | Apache-2.0 | clean | 6a887c640257 |
| interface-design | yes | 1.0.0 | local/public-skill-pack | unknown | clean | 720b31a31276 |
| jetpack-compose-performance | yes | 1.0.0 | android/skills | Apache-2.0 | clean | a1680a1ae079 |
| kpi-dashboard-design | yes | 1.0.0 | community/declared | unknown | clean | 7d7974eb6ec7 |
| leanback-to-compose-tv-migration | yes | 1.0.0 | android/skills | Apache-2.0 | clean | 4d044013bfe5 |
| migrate-xml-views-to-jetpack-compose | yes | 1.0.0 | android/skills | Apache-2.0 | clean | 79d7bdcbf88f |
| mobile-ux-optimizer | yes | 1.0.0 | local/public-skill-pack | unknown | clean | cf6c969c7990 |
| module-regression | yes | 1.2.0 | affaan-m/everything-claude-code (ECC), adapted | MIT | clean | 48bccde4fd5b |
| motion-design | yes | 1.0.0 | local/public-skill-pack | unknown | clean | 8729ecbc7e57 |
| navigation-3 | yes | 1.0.0 | android/skills | Apache-2.0 | clean | e2bc8ec434bc |
| navigation-event | yes | 1.0.0 | android/skills | Apache-2.0 | clean | 4e9acfb0190c |
| nodejs-backend | yes | 1.0.0 | local/role-pack | MIT | clean | 0db88390dd21 |
| nodejs-backend-patterns | yes | 1.0.0 | local/role-pack | MIT | clean | de9bb2c87468 |
| orch-fix-defect | yes | 1.2.0 | affaan-m/everything-claude-code (ECC), adapted | MIT | clean | 82b1eb85f9c5 |
| performance-optimization | yes | 1.0.0 | local/role-pack | MIT | clean | e3ee610e502c |
| playwright-cli | yes | 1.0.0 | microsoft/playwright-cli | Apache-2.0 | clean | 7d444ad7eb6b |
| postgres | yes | 1.0.0 | planetscale/database-skills | MIT | clean | f64f17253d3b |
| postgresql-code-review | yes | 1.0.0 | awesome-copilot | MIT | clean | 5c2f68120440 |
| pre-mortem | yes | 1.0.0 | phuryn/pm-skills | MIT | clean | 0e5d92bdcf0e |
| react-best-practices | yes | 1.0.0 | vercel-labs/agent-skills | MIT | clean | edbad2b35c97 |
| react-patterns | yes | 1.0.0 | local/unverified | unknown | clean | 51da7dcbad8d |
| react-view-transitions | yes | 1.0.0 | local/unverified | unknown | clean | 794d4f42542d |
| receiving-code-review | yes | 1.2.0 | obra/superpowers, adapted | MIT | clean | cda42827bbb9 |
| redesign-existing-projects | yes | 1.0.0 | local/public-skill-pack | unknown | clean | 98ad3e5b051b |
| redesign-skill | yes | 1.0.0 | local/unverified | unknown | clean | fe25cd062513 |
| release-notes | yes | 1.0.0 | phuryn/pm-skills | MIT | clean | b617edd39e72 |
| repomix-explorer | yes | 1.0.0 | local/role-pack | MIT | clean | c1eed8c55a1b |
| requesting-code-review | yes | 1.2.0 | obra/superpowers, adapted | MIT | clean | de97232f1280 |
| research | yes | 1.0.0 | mattpocock/skills | MIT | clean | 1f629e18ab89 |
| role-assurance-evidence | yes | 1.4.0 | dsh-superagent/self | MIT | clean | e17aa809f55d |
| role-engineering-evidence | yes | 1.3.0 | dsh-superagent/self | MIT | clean | c148a3842511 |
| role-planning-evidence | yes | 1.2.0 | dsh-superagent/self | MIT | clean | 0cdd907fe581 |
| role-privacy-compliance | yes | 1.0.0 | dsh-superagent/self | MIT | clean | 7c17ed16c590 |
| role-technical-writing | yes | 1.0.0 | dsh-superagent/self | MIT | clean | eaa724b30c68 |
| security-review | yes | 1.0.0 | awesome-copilot | MIT | clean | 002392d88637 |
| shadcn | yes | 1.0.0 | local/unverified | unknown | clean | 28fc2480a4c7 |
| shadcn-ui | yes | 1.0.0 | local/unverified | unknown | clean | 010d7c748dff |
| sprint-plan | yes | 1.0.0 | phuryn/pm-skills | MIT | clean | 54ac27165fd7 |
| sql-queries | yes | 1.0.0 | phuryn/pm-skills | MIT | clean | 18da062d5171 |
| systematic-debugging | yes | 1.0.0 | obra/superpowers | MIT | clean | 96e323b894b6 |
| tailwind-theme-builder | yes | 1.0.0 | local/unverified | unknown | clean | 7bcb5a8774b0 |
| tdd | yes | 1.0.0 | mattpocock/skills | MIT | clean | 5505d25bbaa8 |
| test-exploratory | yes | 1.0.0 | kensaurus/skills | MIT | clean | 7ed307b5486e |
| test-qa | yes | 1.0.0 | kensaurus/skills | MIT | clean | 4195343dd099 |
| test-visual-regression | yes | 1.0.0 | kensaurus/skills | MIT | clean | 57ad61f92cd7 |
| theme-factory | yes | 1.0.0 | local/unverified | unknown | clean | 6534fda9a421 |
| ui-craft | yes | 1.0.0 | local/public-skill-pack | unknown | clean | 581bce5c1772 |
| ui-craft-dense-dashboard | yes | 1.0.0 | local/public-skill-pack | unknown | clean | 55e9131a3aa2 |
| ui-e2e-playwright | yes | 1.1.0 | local/unverified | unknown | clean | 0b5bb844a65a |
| ui-styling | yes | 1.0.0 | anthropics/skills | Apache-2.0 | review | d705db8800b9 |
| ui-ux-designer | yes | 1.0.0 | local/public-skill-pack | unknown | clean | 75bbc801b9ac |
| ui-ux-pro-max | yes | 1.0.0 | nextlevelbuilder/ui-ux-pro-max-skill | MIT | clean | ff2525a43b1f |
| user-stories | yes | 1.0.0 | phuryn/pm-skills | MIT | clean | 8ce89cd81de5 |
| vercel-composition-patterns | yes | 1.0.0 | vercel-labs/agent-skills | MIT | clean | fb8f849b4d46 |
| vercel-optimize | yes | 1.0.0 | vercel-labs/agent-skills | MIT | review | 8f683b5339d4 |
| vercel-react-best-practices | yes | 1.0.0 | vercel-labs/agent-skills | MIT | clean | 3286ace648b4 |
| verification-before-completion | yes | 1.0.0 | obra/superpowers | MIT | clean | fa1dc78197ec |
| verification-loop | yes | 1.2.0 | affaan-m/everything-claude-code (ECC), adapted | MIT | clean | 8b7afa3101e7 |
| wear-compose-m3 | yes | 1.0.0 | android/skills | Apache-2.0 | clean | b7fc08c25e77 |
| wear-widgets | yes | 1.0.0 | android/skills | Apache-2.0 | clean | 55141fcb1c51 |
| web-artifacts-builder | yes | 1.0.0 | local/unverified | unknown | review | 69259c2054d1 |
| web-design-guidelines | yes | 1.0.0 | vercel-labs/agent-skills | MIT | clean | 17e48da905f8 |
| writing-plans | yes | 1.0.0 | obra/superpowers | MIT | clean | 035c8de3706c |
