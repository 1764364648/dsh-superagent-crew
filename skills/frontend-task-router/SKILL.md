---
name: frontend-task-router
description: Classify a frontend or UI ticket before coding, then load only the matching design and implementation skills. Use for web landing pages, web apps, admin dashboards, mobile app UI, Android Compose UI, redesigns and UI audits.
license: MIT
---

# Frontend Task Router

Use this skill at the start of any frontend or UI ticket. Its job is to decide **what kind of surface is being built** and then load only the skills that match. Do not load every frontend skill in the role catalogue.

## 1. Read the evidence first

Before choosing skills, inspect:

- the ticket objective, acceptance criteria and referenced screenshots;
- the repository root: `package.json`, lockfile, `app/`, `pages/`, `src/`, `android/`, `ios/`, `*.xcodeproj`, `composeApp/`;
- existing design tokens, component library and route structure;
- whether the work is a new screen, a change to an existing screen, or an audit of an existing screen.

Write one line in your plan before editing:

`Surface: <type>; loading: <skill-a>, <skill-b>; because: <one concrete signal>.`

If the evidence is mixed, choose one primary surface and at most one secondary surface. Do not guess silently; state the assumption.

## 2. Surface matrix

| Surface | Typical signals | Load 1–3 of these |
| --- | --- | --- |
| Marketing / landing page | static page, hero, pricing, content site, SEO, campaign page | `design-taste-frontend`, `frontend-design`, `web-design-guidelines`, `impeccable` |
| Web app / product UI | React/Vue/Svelte app, auth, forms, routing, settings, empty/error states | `frontend-ui-engineering`, `ui-styling`, `vercel-react-best-practices`, `shadcn`, `design-system`, `ui-craft`, `emil-design-eng`, `baseline-ui` |
| Admin / back-office dashboard | tables, filters, KPI cards, charts, dense data, internal tool, control panel | `dashboard-design`, `interface-design`, `ui-craft-dense-dashboard`, `kpi-dashboard-design`, `build-dashboard`, `ant-design` |
| Mobile app UI (React Native / Expo) | `expo`, `react-native`, native screens, safe areas, gestures, bottom sheets | `expo-overview`, `expo-router`, `expo-project-structure`, `mobile-ux-optimizer`, `expo-native-ui`, `expo-design-system`, `expo-ui` |
| Android native UI | Kotlin, Jetpack Compose, `androidx.compose`, `composeApp/`, adaptive layouts | `android-adaptive-ui`, `ui-ux-pro-max` |
| Redesign / UI audit | “make it better”, screenshot review, inconsistent existing UI, redesign request | `impeccable`, `redesign-existing-projects`, `ui-craft`, `design-critique`, `baseline-ui` |
| Anti-AI-slop / visual audit | “looks AI-generated”, templated cards, purple gradients, generic fonts, too many effects | `impeccable`, `design-taste-frontend`, `ui-craft`, `emil-design-eng`, `baseline-ui` |
| Motion / interaction | transitions, page changes, shared-element animation, gestures, micro-interactions | `motion-design`, `animation-designer`, `vercel-react-view-transitions`, `expo-animation`, `emil-design-eng` |
| UI copy (prose only) | empty states, onboarding copy, error copy; not layout or visual style | `humanizer` |
| API / backend work | endpoints, persistence, auth service, contract only | Do not use this skill. Hand to the backend role and its `nodejs-backend` skills; frontend consumes the contract. |

## 3. Selection rules

1. Load the **mandatory gate and flow skills** first; they are separate from this catalogue.
2. Load **one primary** skill from the matched surface.
3. Add **at most two** supporting skills only when the ticket needs them:
   - existing component library → `design-system` or `shadcn`;
   - accessibility or metadata work → `fixing-accessibility` / `fixing-metadata`;
   - motion work → `motion-design`, `animation-designer`, `vercel-react-view-transitions`, or `expo-animation`;
   - copy that sounds generated → `humanizer`, then keep the product's own voice;
   - “looks AI-generated” / visual slop audit → `impeccable`, `design-taste-frontend`, `ui-craft`, or `baseline-ui`; never use `humanizer` for this, it only edits prose.
   - browser evidence → `ui-e2e-playwright` (never the legacy `webapp-testing`).
4. If the ticket spans UI and API, keep the UI ticket focused on UI and record the API dependency in the handoff. Do not silently implement the API inside a frontend ticket.
5. For a UI that already has tokens or a component library, read that system before adding another visual language.
6. Never claim a skill was loaded when it was not. Name the skills actually loaded in the report.

## 4. Output contract

The plan must include:

- surface classification and the concrete evidence used;
- skills loaded and why;
- files/screens in scope;
- verification: build/tests plus real browser or device evidence where applicable;
- handoff to `ui-operator` or `qa` with the exact route, viewport and state to verify.
