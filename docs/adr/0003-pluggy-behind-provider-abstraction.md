# 0003 — Pluggy behind a provider abstraction, MeuPluggy first

- Status: Accepted
- Date: 2026-11-05

## Context

Bank and card data comes from Pluggy. For personal use, MeuPluggy is free but limited: personal use only, up to 5 connections, refreshed every 24 hours, no manual refresh, authorization valid for one year. Selling the product requires a commercial contract and the Pluggy Connect widget. Some data will also come from OFX/CSV files and manual entry.

## Decision

- Define a `FinancialDataProvider` interface in the backend. Implementations: `PluggyProvider` (modes `meupluggy` and `connect`), `FileImportProvider` (OFX/CSV) and `ManualProvider`.
- Phase 1 uses `PluggyProvider` in `meupluggy` mode. Each adult in the household connects their own MeuPluggy account.
- Webhooks are signals only: authenticate (secret header, `clientId`, optional IP allowlist), store, deduplicate by `eventId`, queue a job, then read the data back through the API.
- Respect the monthly per-CPF limits: fetch history once, then incremental syncs only.

## Consequences

- Moving to Pluggy Connect for SaaS is a configuration and onboarding change, not a rewrite.
- Bills and installments need our own derivation logic because the provider data varies by institution and connection type.
- Consent expiry must be tracked (`consentExpiresAt`) and surfaced to the user before it happens.
