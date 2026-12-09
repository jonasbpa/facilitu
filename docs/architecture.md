# Architecture notes

Background that shapes the code beyond individual [decision records](adr/), including Pluggy constraints, how sync runs, and the security and privacy baseline.

## Repository layout

The monorepo uses pnpm workspaces and Turborepo. Shared client packages are platform-neutral. `db` and `llm` run on the server only.

| Path | Role |
| --- | --- |
| `apps/api` | NestJS REST API under `/api` and Socket.IO gateway |
| `apps/worker` | NestJS worker for BullMQ sync, reconciliation and insights jobs |
| `apps/web` | React, Vite and TanStack Router/Query installable web app |
| `apps/mobile` | Android app with Expo and Expo Router |
| `packages/contracts`, `packages/api-client` | Zod API contracts and typed client with shared query factories |
| `packages/db`, `packages/domain` | PostgreSQL/Prisma schema and tenant client, plus platform-neutral finance logic |
| `packages/i18n`, `packages/tokens` | pt-BR catalogs, formatting and shared design tokens |
| `packages/llm`, `packages/mail` | LLM adapters and key sealing, plus email rendering and delivery |
| `packages/config`, `deploy` | Shared tool configuration and Docker deployment files |

See [Contributing](../CONTRIBUTING.md) for local setup and checks, [Self-hosting](../SELF_HOSTING.md) for released Compose images, and the [example CI deployment](../deploy/README.md) for the SSH-based rollout.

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

Banks show a bill payment differently through Pluggy. A card credit is a qualified payment on Pluggy's `operationType` (`PAGAMENTO_FATURA`/`PAGAMENTO`; `ESTORNO`, `CASHBACK`, `TARIFA` are never payments), the provider category (`Credit card payment`, `Transfer - Internal`), a person's `card_payment` category, or one of the bank descriptions below. A bank debit is a qualified bill payment only on a person's `card_payment` category or one of the bank descriptions below on an account named after that bank ("BANCO INTER TITULAR", "C6 BANK", "NUBANK TITULAR"; Pluggy's `institutionName` cannot tell, since MeuPluggy reports every account as "MeuPluggy"). "Pgto Fat Cartao C6" on an Inter account, or on an account whose name carries no bank, never is. A person can rename an account, so this is evidence at the level of their own choices, like a `card_payment` category they set: the operation and the `Credit card payment` category alone say that some card bill was paid, perhaps another issuer's by boleto or Pix ("Pagamento de boleto da fatura Nubank" from an Inter account), not which. Descriptions are matched whole (only the holder's name may follow), under their usual category (or `Credit card payment` for a debit), with no other operation reported (`isQualifiedBillPaymentDebit`, `isQualifiedCardPaymentCredit` in `packages/domain/src/card-payments.ts`). Free text that only mentions a "fatura" ("Débito automático fatura de energia") never is. A refund, cashback, fee or credit operation, refund text or a fee category vetoes a card credit whatever its category, a person's too; generic credit wording ("Crédito de …") vetoes it unless an explicit payment operation says otherwise.

| Bank   | Bank account side                                                 | Card side                                                                                  | Notes                                                                  |
| ------ | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| Inter  | "Pagamento efetuado - Pagamento Fatura", "Débito automático fatura" (Transfers) | "PAGTO DEBITO AUTOMATICO" (Transfer - Internal), "PAGAMENTO ON LINE" (Shopping) | Card side often arrives a sync or more later; PENDING rows come back POSTED under a new id. |
| C6     | "Pgto Fat Cartao C6" (Credit card payment), "C6 BANK" (Loans)     | "Pagamento recebido" (Credit card payment), "Inclusao de Pagamento" (Transfers)            | Can send a PENDING "Inclusao" and a POSTED "Pagamento recebido" for one payment. |
| Nubank | "Pagamento de fatura" (Transfers)                                 | "Pagamento recebido" (Credit card payment)                                                 | "Encerramento de dívida", "Crédito de …" and refunds are not payments. |
| BB     | — ("Pagamento de Boleto" under Credit card payment names no card) | —                                                                                          | Pays any bank's card by boleto; never paired.                         |

A payment settles a card bill only on strong evidence; everything else stays unpaired, and the app never guesses:

1. **Payments the bank lists on its bills** (Pluggy `payments[]`, stored in `CreditCardBill.payments`), counted on the listed date in the bill that closed before it, unless a counted payment carries the listing's id (any alias: `externalId` or `providerId` of either copy). Pluggy may build a card row from bill data, so a listing within 5 days of any date a counted card payment was seen on (its card row or the debit it paired with), in any bill, may be that payment when they share no id: it is contested and counts for nothing, neither paid nor on time. One real payment is one unit of evidence, counted once, in one bill. Only listings dated up to today that land in a bill the card shows count; a card without bill days takes none. A listing id the bank reports with two dates or amounts counts nothing, and neither does a listing whose id belongs to an unpaired card identity that contradicts it: copies that disagree, a refund, another amount or dates more than 5 days apart. Listings of several ids of one such identity are one payment: counted once when they agree on date and amount, not at all otherwise (nor when the bank reports any of its ids with two dates or amounts).
2. **The card's own payment credit**: a POSTED one the bank posts as a payment (`PAGAMENTO_FATURA`/`PAGAMENTO`, `Credit card payment`, `Transfer - Internal`) or that a person categorised as one, or one in a pair that passes `isCardPaymentPair`: exactly two non-ignored, unsplit legs, a bank account debit and a card credit of the same bank login with a single card (archived and private ones included, decided by the database function `app_ambiguous_card_logins()` so every member gets the same answer — an accepted aggregate exception to the private-account rule: a member may infer that a login has another card, never which, whose or anything in it; with two cards the debit does not say which it paid), exact opposite amounts at most 5 days apart, neither dated after today, at least one leg POSTED, and a qualified descriptor on both legs. Matching (`matchTransfers`) creates only such pairs (plus transfers between bank accounts, never with a debit that may pay a card, a qualified bill payment descriptor or the `PAGAMENTO_FATURA` operation included), and a stored pair counts only while it still passes the same check, so a payment from another bank login (a Pix, TED, DOC or boleto), an untagged transfer or an old weak pair never counts. A PENDING credit without such a pair neither pays nor reduces the bill; a POSTED credit reduces the charges only when it explicitly gives back a charge (`isChargeReduction`: an `ESTORNO` or `CASHBACK` operation, refund wording with no operation, or a category a person chose that makes it a refund: an expense category, as in ADR 0017, or "Reembolsos"). An automatic category (rule, merchant memory, provider, LLM) is no such evidence, and a person's never beats what the bank says the credit is: a payment or fee operation, a payment category or text, contracted credit, "Crédito de …", debt relief or a converted limit. Contracted credit, a late-fee credit ("Crédito de atraso") or an unexplained "AJUSTE" nobody categorised moves nothing. A refund counts once per institution id however many copies carry it, and not at all when its copies fall in two bills. Rows are copies of one payment only when they share the institution id on one account, both in matching and in the bill; amount and date alone never make a copy. In the bill an identity is every credit carrying it, whatever its status or classification: an unpaired PENDING copy adds its ids and date (so a listing of it is that payment) but no money. An identity with a confirmed copy pays once, dated by the POSTED debit it paired with (an unpaired copy's date never moves it, and a PENDING debit has not left the bank, so it never dates the payment or makes it on time), else by its confirmed card rows. Each such identity pairs once, through its POSTED copy; an identity already paired, at any date, never pairs again; an identity whose copies disagree counts nothing, neither payment nor refund: another amount, dates more than 5 days apart, two debit dates or two confirmed card dates, one copy a payment and another a refund (a refund lowers the charges only when no copy of its identity looks like a payment), or the id also seen as money out on the card (then none of its rows moves the bill, the charge included; its ids still explain a bank listing, so the listing does not count either, and a bill built from the card's rows that holds such a charge has an unknown total: it is still shown, never as paid, and nothing paid to it carries to the next bill; a contested installment leaves both the bill its date falls in and the one before unknown, since a late installment belongs to the earlier one); two POSTED copies are a conflict left unpaired, and two stored pairs resting on one debit both stop counting.
3. **Exact provider identity**: a stale PENDING row is hidden behind a POSTED row only when both carry the same institution id (`providerId`). The id, like the operation, provider category, description, merchant and bill id, is optional metadata the matcher and the bill's vetoes read: a read of a known transaction that leaves one out keeps the stored value, so a refund or fee never turns into a payment because one read was partial; only a new value replaces it. The raw and the cleaned description are two such fields (`descriptionRaw`, `descriptionClean`; a blank text or "-" is an omission), merged separately (`mergeDescriptions`), and refund or credit wording in either one vetoes a payment. `descriptionRaw` holds the cleaned text only while no raw one is known (`descriptionIsFallback`). An omitted text is dropped only when the other one corrects the row into a payment (`isCardPaymentCorrection`): no refund wording, and either a payment operation the row did not have or that same text changed by the bank to a known card payment description. A neutral or unchanged text never clears a refund.

A bill past its due date without enough strong evidence is `UNCONFIRMED` ("Pagamento não confirmado"), never a paid or late guess; it leaves cash planning, and planning schedules only what is left of the bills still due. Clients that know this status send `x-facilitu-bill-status: 2`; older installed apps get `CLOSED` instead. Paying at least the minimum by the due date (next business day included) keeps it `CLOSED`. Overpayments carry to the next bill. A positive bill needs a payment, with at most 1% (R$ 1) of rounding slack.

Pairs are written under a per-workspace advisory lock (`lockTransferPairs`) taken before any row lock (system categories included) by matching, sync, file imports, unlink and delete; both legs are written together or the run fails. A person's edit takes no pair lock, so the write itself checks that each leg is still the row matched (unpaired, shown, unsplit, same account with the same name, login and type, date, amount and category, since a person's card_payment category may be its only evidence and an account's name says which bank's bill payment text counts on it); otherwise the run fails rather than pair a row someone just hid. Renaming an account takes the same lock and releases the card payment pairs on it that counted before the rename and no longer do; those pairs are checked and released as the system (`asSystem`, in the member's transaction), since the other leg may be another member's private card. Rows dated after today never pair. A PENDING row hidden as replaced keeps `replacedById` (unique) and `hiddenBySync`: it comes back if the provider returns it again, while a person's show or hide always stands. A row a person edited (notes, tags, rename, tax flag, spender, category, split) is never hidden. A hidden row's pair moves to its replacement only while a card payment pair still passes `isCardPaymentPair` with it (a replacement settled more than 5 days from the debit does not) and every shown row of the card credit's identity agrees with it (`cardIdentityAgrees`: one amount, no money out, no POSTED refund, all dates and the debit's within 5 days); otherwise the other leg is released. When two card payment pairs rest on one debit identity (a read gave two paired debits on one account the same institution id, or made a card credit qualify again), sync releases all of them (the bill counts none) once every read of the run is written, whatever order it read the accounts in (one account's rows alone may show a conflict the next account's rows resolve), under the pair lock and before it matches; when a read fails, it does the same for the rows already written before the run fails. A released pair matches again once its debits no longer share the id. Matching applies the same identity check before it pairs a card credit, over every shown row of the identity from any date, not only its date window. A deleted row releases its partner.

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
