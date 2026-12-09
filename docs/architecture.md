# Architecture notes

Background that shapes the code but does not fit a single [decision record](adr/): what Pluggy allows, how a sync flows through the system, and the security and privacy baseline. The repository layout is in the [README](../README.md#layout).

## Pluggy constraints

| Fact | Consequence |
| --- | --- |
| MeuPluggy is free for personal use only: up to 5 connections, no commercial use, refreshed every 24h, no manual refresh, authorization lasts one year (`consentExpiresAt`, then `LOGIN_ERROR` / `USER_AUTHORIZATION_EXPIRED`). | The app warns before consent expires. OFX/CSV imports cover additional institutions. |
| The Bills product is guaranteed only on regulated Open Finance connections (direct connectors: Inter PF and Itaú Cartões only). | Bills are also derived from transactions plus each card's closing and due day. |
| Installments carry `installmentNumber` and `totalInstallments` but no group id; `totalAmount` only on direct connectors; they move from PENDING without `billId` to POSTED with `billId`. | Installment grouping and future-bill projection are our own logic, in `packages/domain`. |
| Monthly limits per CPF and institution: recent transactions (7 days) 240 calls, historical (7 days to 12 months) 4 calls, bills 30, accounts 4. | Fetch 12 months of history once, then sync incrementally. Never re-fetch history casually. |
| Webhooks are not signed. Authentication is a custom secret header set on `POST /webhooks`, a `clientId` check and an optional IP allowlist. Answer 2xx within 10 s; up to 3 attempts. | Treat a webhook as a signal: store it, deduplicate by `eventId`, queue a job, read the data back from the API. |
| API key from `POST /auth` lasts 2 h; connect token lasts 30 min with limited scope. | Cache the API key in Redis and refresh it. The key never leaves the backend. |

References: [MeuPluggy personal use](https://docs.pluggy.ai/en/docs/guides/meu-pluggy-personal-use) · [Credit card bills](https://docs.pluggy.ai/docs/products/credit-card-bills) · [Credit card installments](https://docs.pluggy.ai/en/docs/products/credit-card-installments) · [Webhooks](https://docs.pluggy.ai/en/docs/developer-tools/webhooks-ref) · [Authentication](https://docs.pluggy.ai/en/docs/authentication)

## Sync pipeline

```
Pluggy webhook ─► api: secret header + clientId ─► store WebhookEvent (dedupe eventId) ─► 200
                                                        │
                                                   BullMQ job
                                                        ▼
fetch from Pluggy ─► upsert by external id (bulk INSERT … ON CONFLICT) ─► normalize (cents, sign)
─► enrich: 1. user rules  2. merchant memory  3. Pluggy category map  4. optional LLM fallback
─► transfer matching (card bill payments, transfers between the household's own accounts)
─► installment grouping + future bills ─► budget and anomaly checks
─► socket.io emit to the workspace room

+ daily reconcile job for missed webhooks, within the rate limits
```

The worker reads each connection through the connector registered for its provider ([connectors.md](connectors.md)).

Transfer matching is critical: without it, a card bill is counted twice (the purchases on the card and the payment from checking).

### Card bill payments

Banks show a bill payment differently through Pluggy, so the signals go in this order: Pluggy's `operationType` (`PAGAMENTO_FATURA`/`PAGAMENTO` on the card; `ESTORNO`, `CASHBACK`, `TARIFA` are never payments), then the provider category (`Credit card payment`, `Transfer - Internal`), then the text as a hint (`packages/domain/src/card-payments.ts`).

| Bank   | Bank account side                                                 | Card side                                                                                  | Notes                                                                  |
| ------ | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| Inter  | "Pagamento efetuado - Pagamento Fatura", "Débito automático fatura" (Transfers) | "PAGTO DEBITO AUTOMATICO" (Transfer - Internal), "PAGAMENTO ON LINE" (Shopping) | Card side often arrives a sync or more later; PENDING rows come back POSTED under a new id. |
| C6     | "Pgto Fat Cartao C6" (Credit card payment), "C6 BANK" (Loans)     | "Pagamento recebido" (Credit card payment), "Inclusao de Pagamento" (Transfers)            | Can send a PENDING "Inclusao" and a POSTED "Pagamento recebido" for one payment. |
| Nubank | "Pagamento de fatura" (Transfers)                                 | "Pagamento recebido" (Credit card payment)                                                 | "Encerramento de dívida", "Crédito de …" and refunds are not payments. |
| BB     | "Pagamento de Boleto" (Credit card payment)                       | —                                                                                          | Pays other banks' cards by boleto.                                     |

Matching (`matchTransfers`) runs in three steps, under a per-workspace lock (`lockTransferPairs`, a transaction-scoped advisory lock) so two syncs or an import never pair the same credit twice; both legs are written together or the run fails:

1. Tagged bill payments pair with card credits that may be payments, within 5 days. Each step is a minimum-cost maximum matching (`minCostMaxMatching`): as many pairs as possible, then the card's own bank login, then a login without a card of its own, then closer dates.
2. The account pass pairs transfers between bank accounts. A bill payment never takes part: it waits for its card credit instead of pairing with an unrelated transfer of the same amount (a savings box redemption, a Pix to oneself).
3. Untagged transfers (and C6's bare loan-tagged debit) may then pay what is left.

A debit from a login that owns another (active) card never pays this card through a permanent pair unless it is a boleto (it carries the bill's own barcode), even when it arrives first. A bill payment tagged `Credit card payment` made by Pix, TED or DOC could pay any card, so it is never paired for good; bill reads, which are recomputed every time, may still count it. Rows dated after today never pair. A PENDING/POSTED copy of one payment pairs once (`matchCopies`, one to one; two debits are copies only when both are bill payments or share merchant or text); a PENDING debit with a POSTED copy never pays; a copy a person showed again is theirs.

Bill status (`loadCardStates`) counts, per bill: card credits confirmed as payments (structured fields, a pair, or a confirmed copy; a refund never, even with an old pair or the `card_payment` category an old match set; a PENDING credit only with a settled pair or a present bank debit; a payment shown only by its text stays out of the bill until it pairs), dated by the debit that paid them; unpaired settled bank debits up to today (own login: any amount; another bank: the total, the remainder or the minimum, assigned as a maximum matching); and payments the bank lists on its bills (`CreditCardBill.payments`), which are reconciled first, only when they land in a bill the card shows (a card without bill days takes nothing): a listing already shown by a settled card credit is that credit; otherwise it claims the bank debit that made it (from the card's login, a login without a card, or another card's login only for a debit that can pay another bank's bill), counted on the debit's own date; a listing and its PENDING copy on the card are one payment (with a claimed debit the copy is dropped; without one the copy counts, on the listed date); otherwise it counts on its listed date. Only then do unpaired credits and debits account for each other, so one debit never pays two cards. Overpayments carry to the next bill. Paying at least the minimum by the due date (next business day included) is not overdue; a positive bill needs a payment, with at most 1% (R$ 1) of rounding slack.

A PENDING row the provider stopped returning is hidden (`ignored`, never deleted) only when a POSTED row of the same read shows it is the same money (the same institution `providerId`, matched first and exclusively; or both bill payments, both tagged transfers, both card payments or refunds; or the same merchant or text; an uncategorized row or a missing description proves nothing) and nobody edited the row (notes, tags, rename, tax flag, spender, category, split), checked again at the write. `replacedById` (unique) links it to its replacement, so one POSTED row replaces one row across syncs; `hiddenBySync` marks that the sync hid it, so it comes back when the provider returns it, while a person's show or hide always stands. A paired PENDING row hands its pair to the replacement; a deleted row releases its partner.

Card reads load every visible card and two years of rows even for one card, so a payment that could settle two cards settles the same one on every screen.

## Security and privacy baseline

- Provider API keys only on the backend; Pluggy stores bank credentials, we store item ids.
- Households' LLM keys sealed with AES-256-GCM, bound to the workspace and provider, never returned; provider error text never logged, since it can quote the key ([ADR 0013](adr/0013-household-llm-keys.md)).
- RLS on every finance table; tenant id taken from the session, never from the request body ([ADR 0004](adr/0004-household-workspace-tenancy.md)).
- Argon2 password hashing, short-lived access tokens, rotating refresh tokens, per-device sessions ([ADR 0006](adr/0006-auth-in-nestjs.md)).
- Private accounts invisible to other members, including in totals.
- "Ocultar valores" (hide amounts) on every screen that shows money.
- No personal or financial data in logs.

## Open questions

- What MeuPluggy returns per bank (bills, investments, loans, the sign of card amounts) still needs a check against real data.
- Move to TypeScript 7 once typescript-eslint supports it ([ADR 0011](adr/0011-build-and-test-tooling.md)).
