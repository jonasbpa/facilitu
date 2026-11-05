# Facilitoo

Household finance planner for Brazilian families. It aggregates bank accounts and credit cards through Open Finance (Pluggy), reads every card bill, categorizes transactions and adds the usual planning tools: budgets, goals, cash flow forecast, net worth and monthly reports, shared inside a household.

It starts as a personal tool for one household and is built as a multi-tenant SaaS from day one.

## Status

Planning. No application code yet.

## Documentation

- [Product and technical plan](docs/PLAN.md)
- [Architecture decision records](docs/adr/)
- [Design system](docs/design-system.md)

## Planned stack

| Layer | Choice |
| --- | --- |
| Monorepo | pnpm workspaces + Turborepo |
| API | NestJS (REST + socket.io) |
| Background jobs | NestJS worker + BullMQ (Redis) |
| Database | PostgreSQL + Prisma |
| Web | React + Vite + TanStack Router/Query + Tailwind |
| Mobile | Expo (React Native), iOS and Android |
| Financial data | Pluggy (MeuPluggy for personal use, Pluggy Connect for SaaS) |
| Localization | i18n from day one, pt-BR default |
| Hosting | Oracle Cloud ARM VM (Vinhedo) behind Cloudflare |

## Planned layout

```
apps/
  api/        NestJS: REST, socket.io gateway, Pluggy webhooks
  worker/     NestJS standalone: BullMQ consumers
  web/        React web app
  mobile/     Expo app
packages/
  contracts/  zod schemas, DTOs, REST and socket event types
  domain/     pure TypeScript finance logic
  api-client/ typed client and query hooks
  tokens/     design tokens for web and mobile
  i18n/       translation catalogs
  config/     shared tsconfig, eslint, prettier
```
