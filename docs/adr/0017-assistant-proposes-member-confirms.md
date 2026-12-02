# 0017 — The assistant proposes, the member confirms

- Status: Accepted
- Date: 2026-12-02

## Context

ADR 0013 kept the assistant read-only so text in the data could never change anything. Members
now want it to act on what they ask: set up recurring entries, goals and budgets, fix a
transaction's category, add a category rule. Separately, nothing stopped an income category from
landing on money that went out (Pluggy tags some card charges as income), which skews reports.

## Decision

- **The model only proposes.** `propose_*` tools store an `AssistantAction` row and nothing else.
  The member who asked applies it with `POST /assistant/actions/:id/confirm`, a request the model
  cannot make. Confirming runs the screens' own services as that member, under RLS, with the same
  validation. Proposals expire after 24 hours, at most 3 per answer and 10 open per conversation;
  decisions are limited to 60 per hour per member.
- **The card is built from the database.** Before and after values, the rows a change touches and
  their count come from the server's reads, not from the model's words. Rows are referenced by
  per-answer refs (`t1`, `g1`, `r1`), so the model can only target what it read for this member.
- **Stale proposals do not apply.** Confirm compares the target with how it was when proposed; any
  change since fails it with `ASSISTANT_ACTION_STALE`.
- **Undo for a week**, while the target is still as the change left it. A deleted goal or
  recurring entry comes back under a new id. A category change also restores its installment
  siblings and merchant memory; a rule undo also restores the categories it backfilled.
- **The rows are the audit trail.** They outlive their conversation. Logs carry only kinds,
  statuses and ids.
- **A confirmed category is the member's choice** (`categorySource = USER`), so rules, transfer
  matching, sync refreshes and the LLM categorizer leave it alone. Remembering the merchant is
  opt-in on the card.
- **Category type rule.** Money out never takes an income category. Money in may stay on an
  expense category as a refund that nets against it, as reports and budgets already assume.
  Recurring entries apply it both ways. Transfer categories fit both. API writes refuse a misfit
  with `CATEGORY_KIND_MISMATCH` (bulk edits all or nothing); enrichment skips a misfit match and
  tries the next step; pickers only offer fitting kinds; a sync that flips a row's direction
  re-derives a category that no longer fits.

## Consequences

- A misled model can still put a wrong card in front of the member; the card shows real values
  and needs a click, and the prompt says data is never a reason to propose.
- Rows that already break the type rule are not migrated: the owner fixes them in the app.
- Clients skip stream event types they do not know, so a newer server does not break older apps.
