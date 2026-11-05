# 0005 — Money as integer cents

- Status: Accepted
- Date: 2026-11-05

## Context

Floating-point numbers cannot represent most decimal amounts exactly, and sums drift. Pluggy returns amounts as JSON numbers.

## Decision

- Store every amount as integer cents in a PostgreSQL `bigint` column, plus a currency code (BRL for now).
- Convert provider amounts to cents at the edge (`Math.round(value * 100)`), in one tested function in `packages/domain`.
- The API sends cents as integers; clients format with `Intl.NumberFormat` for the active locale.
- Sign convention: negative = money out, positive = money in.

## Consequences

- All arithmetic in `packages/domain` works on integers.
- Splits and installments must distribute remainders explicitly so parts add up to the total.
- UI components take cents, never formatted strings.
