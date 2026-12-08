# 0018 — Bank connectors behind a registry

- Status: Accepted
- Date: 2026-12-08
- Refines: [0003](0003-pluggy-behind-provider-abstraction.md)

## Context

ADR 0003 put Pluggy behind a `FinancialDataProvider` interface, but the worker bound that interface to one `PluggyProvider` instance: every connection was read through Pluggy whatever its `Connection.provider` said. Direct bank APIs (Open Finance read scopes, corporate statement APIs) are candidates for later connectors. Each differs in what it can read (balances, card bills, investments), how far back, how it pages and whether it sends events. Adding one must not mean editing the sync for each provider.

## Decision

- **A registry routes by provider.** `ConnectorRegistry` maps a provider id to a `BankConnector`. The sync asks it for a reader bound to one connection, using `Connection.provider`. A provider with no connector fails the sync with the non-retryable `PROVIDER_NOT_CONFIGURED`, which the clients already show.
- **A connection-bound reader.** `ConnectionReader` reads the bound connection: `getItem`, `listAccounts`, `listTransactions` over a date window page by page (an opaque `pageToken`), and an optional `listBills`. Methods for positions and investment movements are added along with an investments model, not before.
- **A capabilities descriptor.** Each connector declares balances, bank and card transaction streams, provider bills and their refresh window, positions, investment movements, a maximum history window and its event modes (webhook, polling). The sync reads only what is declared. It caps the initial history at the declared window and reads bills at the connector's cadence. Pluggy's 20-hour bills window moved from the sync into its descriptor.
- **Normalization at the adapter edge.** Integer cents, our sign convention, calendar days in the household's time zone, `PENDING`/`POSTED` and stable external ids are the adapter's job. Pluggy's sign rule moved from `packages/domain` into the Pluggy adapter. A missing balance is `null`: the stored balance and its time are kept and never replaced by zero.
- **No checkpoints yet.** The date window with the overlap from ADR 0003 covers Pluggy, so no table was added. A connector that needs resumable cursors adds checkpoint storage with its own migration.
- **A contract test suite.** `describeConnectorContract` runs every adapter against recorded responses and the normalized values they must produce. Pluggy runs it with fixtures. An in-memory fake second connector also runs it, in tests only.

## Consequences

- Pluggy behaves as before: same requests, paging, cached API key, 365-day first sync and 7-day overlap, bills cadence, webhooks and daily reconciliation. One change is that an account Pluggy reports without a balance keeps its stored balance, where it used to be set to zero. Another is that an account whose transaction paging does not end (a cursor that does not advance, or more than 1000 pages) is refused: nothing of its partial read is written, where it used to be. The other accounts, bills, transfer matching and alerts still run, then the run fails without BullMQ retries and without moving `lastSyncAt`, so the daily reconcile reads the refused window again.
- A new connector touches its adapter, its fixtures and one line in `WorkerModule`. Credential custody, connection setup and provider-specific webhooks remain to be designed per connector ([docs/connectors.md](../connectors.md)).
- The webhook ingress in the api stays Pluggy-only until another provider has official events.
