# Documentation

## Reference

| Document | Contents |
| --- | --- |
| [WORKING_GUIDE.md](WORKING_GUIDE.md) | **The specification.** The developer working guide: every stage from discovery to maintenance, the exam-engine rules, and the checklists a change is measured against |
| [WORKING_GUIDE_COMPLIANCE.md](WORKING_GUIDE_COMPLIANCE.md) | Requirement-by-requirement record: what the guide asks, what the repository does today, the evidence, and what is outstanding |
| [ROUTES.md](ROUTES.md) | Every route, who can open it and whether it is live |
| [PAGE-AUDIT-2026-11-23.md](PAGE-AUDIT-2026-11-23.md) | Every page against the product goals, the link audit, and the international-standard scorecard: what failed, what was fixed, what is left and who owns it |
| [DATABASE.md](DATABASE.md) | Tables, migrations and row-level security |
| [SUPABASE_SECURITY_CHECKLIST.md](SUPABASE_SECURITY_CHECKLIST.md) | Settings to verify on the database side before a release |
| [SUPABASE_LIVE_VERIFICATION.md](SUPABASE_LIVE_VERIFICATION.md) | Which Supabase checks are done locally, which need project access, and the safe order to run them |
| [operations/STAGING_VERIFICATION_RUNBOOK.md](operations/STAGING_VERIFICATION_RUNBOOK.md) | The ordered, fail-closed procedure for running the outstanding live checks against a disposable project |
| [operations/ENVIRONMENTS.md](operations/ENVIRONMENTS.md) | Development, staging and production: which Supabase project each uses, env variable names and presence, email-verification setting, database state |
| [operations/STAGING_ENVIRONMENT.md](operations/STAGING_ENVIRONMENT.md) | The hosted staging environment: Vercel staging project, staging Supabase project, tool inventory (GitHub/Gmail/Drive/Sheets/Slides), verification commands and outstanding items |
| [operations/OBSERVABILITY.md](operations/OBSERVABILITY.md) | What is logged and how (event names, levels, request ids, redaction), what health and readiness check, the recommended alert thresholds, and the five places an external service is still required |
| [operations/MONITORING.md](operations/MONITORING.md) | The monitoring services and their approvals: the uptime probe contract and African-vantage provider comparison with prices, Sentry's privacy configuration and quota caps, the alert rules, the CBT backlog measurement, and how database connections are watched |
| [SUPABASE_ENVIRONMENT_CAPABILITY.md](SUPABASE_ENVIRONMENT_CAPABILITY.md) | Can this environment test Supabase? Test-by-test verdict: passed, failed or blocked, with the blockers named |
| [PAGE_QUALITY_GATE.md](PAGE_QUALITY_GATE.md) | Definition of done for a page |
| [functional-qa-gate.md](functional-qa-gate.md) | Manual pass before a deploy |
| [COMPONENT_RULES.md](COMPONENT_RULES.md) | Component conventions |
| [DESIGN_RULES.md](DESIGN_RULES.md) | Layout and interaction rules |
| [COLOR_THEME_SPEC.md](COLOR_THEME_SPEC.md) | Colour tokens |
| [DATA_SOURCES.md](DATA_SOURCES.md) | Where academic content comes from |
| [SERVICE_MAP.md](SERVICE_MAP.md) | Student services and the flows behind them |
| [ADMIN_CONTROL_CENTRE_MAP.md](ADMIN_CONTROL_CENTRE_MAP.md) | Admin screens and what each one controls |
| [NEWSROOM_PIPELINE.md](NEWSROOM_PIPELINE.md) | Ingestion, dedupe, quality gate and publishing |
| [LOCAL_INTEGRATION.md](LOCAL_INTEGRATION.md) | Running against a local Supabase and stub data |
| [DEPLOYMENT_DECISION.md](DEPLOYMENT_DECISION.md) | Why the app runs as an Express server on Netlify |
| [NETLIFY_PRODUCTION_SETUP.md](NETLIFY_PRODUCTION_SETUP.md) | One-time production setup |

## Directories

- [architecture/](architecture/) holds the product definition, data model, roles,
  journeys, business rules and design system that the implementation follows.
- [features/](features/) holds one contract per cross-cutting feature (analytics,
  accessibility, performance, notifications, search, SEO and so on).
- [operations/](operations/) holds the production runbook, the staging
  verification runbook, backup and restore procedure, migration reconciliation,
  observability notes and the dependency upgrade plan.

If a document stops matching the code, update it or delete it in the same change.
