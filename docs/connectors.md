# Bank connectors

How the worker reads bank data and how to add a provider. The decision is [ADR 0018](adr/0018-connector-registry.md); the sync pipeline is in [architecture.md](architecture.md#sync-pipeline).

## How it fits

```
Connection (provider, externalId) ─► ConnectorRegistry.reader(connection)
                                        │  { reader, capabilities }
                                        ▼
SyncService: getItem ─► listAccounts ─► listTransactions (every page) ─► listBills (if declared)
           ─► upsert, enrichment, transfer matching, alerts, socket events (shared by all)
```

Code lives in `apps/worker/src/provider`:

| File | What |
| --- | --- |
| `connector.ts` | The contract: `BankConnector`, `ConnectionReader`, `ConnectorCapabilities`, the normalized shapes and `ProviderError`. |
| `connector-registry.ts` | Connectors by provider id. |
| `pluggy.connector.ts` | The Pluggy adapter, the reference implementation. |
| `testing/connector-contract.ts` | The contract test suite (test-only, not built). |
| `testing/pluggy-fixtures.ts` | Pluggy fixtures and a fake fetch. |

## The contract

A connector has a `provider` id equal to `Connection.provider`, a `capabilities` descriptor and `reader(connection)`, which returns a reader bound to that one connection.

| Reader method | Returns | Notes |
| --- | --- | --- |
| `getItem()` | Status, status code, institution, consent expiry | Codes, never provider messages. |
| `listAccounts()` | Every account of the connection | `balance` is `null` when not reported. |
| `listTransactions(account, { from, to, pageToken })` | One page and an optional `nextPageToken` | Inclusive dates. The sync reads every page before writing. |
| `listBills(account)` | Card bills | Optional. Present only when `capabilities.bills` is set. |

| Capability | Meaning |
| --- | --- |
| `balances` | Accounts carry balances. A single account may still report `null`. |
| `transactions.bank` / `transactions.card` | Which account kinds have a transaction stream; the others are skipped. |
| `bills` | `{ refreshHours }` for official card bills; `null` means bills are derived from transactions. |
| `positions`, `investmentMovements` | Must be `false` until an investments model and reader methods exist. |
| `maxHistoryDays` | Caps the first sync's window (`SYNC_HISTORY_DAYS`); `null` for no declared limit. |
| `events` | `webhook` and/or `polling`. Polling is the daily reconcile job; webhooks are only fetch signals. |

Normalize at the adapter edge, once:

- Money in integer cents ([ADR 0005](adr/0005-money-as-integer-cents.md)), negative = money out. A card's balance is what it owes, so it is negative.
- Dates as `YYYY-MM-DD` calendar days in the household's time zone (`America/Sao_Paulo`). Plain dates sent as UTC midnight stay on their day.
- `PENDING` or `POSTED`.
- External ids stable across repeated reads and across pending to posted. Upserts key on them.
- A missing balance is `null`, never `0`.
- Masked account numbers only (last four digits).
- Errors as `ProviderError` with a code and whether a retry can help. Never put provider error text, credentials or personal data in the message.

## Adding a provider

1. Write `<provider>.connector.ts` implementing `BankConnector`. Keep the provider's API types, paging, auth and sign rules inside it.
2. Declare only the capabilities it really has. Leave `listBills` out when there are no bills.
3. Record responses as fixtures in `testing/` and run `describeConnectorContract` in `<provider>.connector.test.ts` with the normalized values they must produce.
4. Register it in `WorkerModule` (`new ConnectorRegistry([...])`) with its configuration from the worker env.
5. Document provider limits (rate limits, history window, consent) in `docs/architecture.md`.

Out of this contract, decided per connector: how a connection is created and its credentials kept (server-only and sealed, like [ADR 0013](adr/0013-household-llm-keys.md)), webhook ingress in the api, and resumable checkpoints if a date window with overlap is not enough.

## Conformance checklist

`describeConnectorContract` checks these; review the rest by hand.

- [ ] Provider id is lowercase and matches `Connection.provider`.
- [ ] `bills` is set if and only if `listBills` exists; `refreshHours` is positive.
- [ ] `positions` and `investmentMovements` are `false`.
- [ ] `getItem` returns the bound connection with a known status and a code-like detail.
- [ ] Account ids are unique, numbers masked, money in safe integer cents, `balance` null or complete.
- [ ] Every transaction page is read; ids are unique and the same on a second read.
- [ ] Dates fall in the requested window; amounts, dates and statuses match the expected normalized values.
- [ ] Installment numbers are within their totals.
- [ ] Bills have positive totals and charges and match the expected values.
- [ ] (By hand) Rate limits and `Retry-After` map to `PROVIDER_RATE_LIMITED`; auth failures do not retry.
- [ ] (By hand) No secrets or personal data reach logs, job payloads or errors.
- [ ] (By hand) Requests go only to the provider's documented hosts.
