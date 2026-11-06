# Design system

Facilitu is a household finance planner for Brazilian families: bank and card aggregation, credit card bills, budgets, goals and forecasts, shared inside a household. The interface is in Brazilian Portuguese. The brand is calm, precise and on your side: it shows where the money went without judging it.

## Content fundamentals

- Write all interface copy in pt-BR and address the person as "você". Use sentence case everywhere: "Conectar banco", not "Conectar Banco".
- Start buttons with a verb that says what happens: "Conectar banco", "Importar extrato", "Criar orçamento", "Marcar como paga".
- No exclamation marks, no emoji, no slang, no guilt. Write "Você gastou R$ 120,00 acima do limite de Lazer", never "Cuidado! Você estourou o orçamento!".
- Format money only with `Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })`: "R$ 1.234,56". Never "R$1234.56", never "BRL 1,234.56".
- Sign every movement: incoming "+ R$ 3.200,00", outgoing "− R$ 89,90". Use the real minus sign (U+2212) and a non-breaking space after the sign.
- Dates: "04 nov" in lists, "4 de novembro" in sentences, "04/11/2026" in forms and exports.
- Installments: "3/10" in rows, "Parcela 3 de 10" in detail views.
- Bill states are always one of: Aberta, Fechada, Paga, Vencida. Budget lines read "Restam R$ 180,00", "82% usado" or "R$ 120,00 acima do limite".
- Errors say what happened and what to do next: "Não conseguimos atualizar o Banco do Brasil. Autorize de novo no Meu Pluggy para voltar a sincronizar."

## Visual foundations

### Color

- Put pages on `surface`, cards on `surface-raised` with a 1px `line` border, table headers and bar tracks on `surface-sunken`.
- Web app shell: the sidebar sits on `surface-sunken`; the page content is an inset panel on `surface` with a 1px `line` border and `radius-lg`, scrolling on its own while the sidebar stays put.
- `brand` is Facilitu green. Spend it on the primary action (one per view), links and a budget bar under 80%. The selected navigation item stays neutral (`surface-raised` fill, `ink` text) so the primary action is the only green call to action. Text on a brand fill is `on-brand`.
- Money colors carry meaning. Incoming amounts are `positive` with "+". Expenses stay `ink` with "−": spending is normal, so it is never red.
- `warning` means attention soon: budget at 80% or more, a bill that closes in 3 days, Open Finance consent about to expire. `danger` means act now: over budget, overdue bill, sync error, destructive action. Always pair them with words; color never carries a state alone.
- `mint` is decoration only: chart highlights, illustration, the cover. Never use it for text or for a state.
- Categories use `cat-1` to `cat-6` as dots and chart series, never as text color. Charts with more than six categories group the rest under "Outros".
- Take every color from a token so both themes work. No literal hex values in components.

### Type

- Bricolage Grotesque appears once per screen at most: `display-title` for the page title, or `display-balance` for the one headline number (total balance, bill total, net worth). The one exception is the cards screen, where each `BillCard` total is a `display-balance` and the page title drops to `heading`.
- Set everything else in IBM Plex Sans: `heading`, `body`, `body-strong`, `amount`, `caption`.
- Every money value uses `amount` (or `display-balance`) with `font-variant-numeric: tabular-nums`, right-aligned in lists so the cents line up.
- `caption` is uppercase with its letter-spacing: table headers, "VENCE 05 DEZ".
- Web self-hosts both faces through Fontsource, with no request to Google Fonts (Bricolage Grotesque variable with the opsz and wght axes; IBM Plex Sans 400, 500, 600). The Expo app loads the same faces from `@expo-google-fonts`.

### Spacing, radius, elevation

- Work on the 4px grid: `space-3` inside transaction rows, `space-4` for card padding and the mobile side gutter, `space-6` between cards, `space-8` between page regions on web.
- `radius-md` for buttons and cards, `radius-sm` for inputs and chips, `radius-lg` for sheets, modals and the bill card, `radius-full` for pills and installment segments.
- Cards sit flat with a `line` border. Only floating layers (menus, popovers, bottom sheets, toasts) get `shadow-lg`.
- Every interactive element shows `focus-ring` on keyboard focus. Never remove it.

### Privacy

- Every screen that shows money supports "Ocultar valores": `Amount` with `hidden` renders "R$ ••••". The choice is remembered per device.
- A private account is visible only to its owner inside the household. The owner sees a lock icon beside its name; other members never see it, not even in totals or counts.

## Iconography

- Lucide: `lucide-react` on web, `lucide-react-native` in the app, at 20px with a 1.75px stroke, colored `ink-muted` or the state token it sits beside.
- Banks appear with the logo the aggregator provides for that institution when available, otherwise with their initials on a `surface-sunken` disc. Never redraw a bank's logo.
- No emoji in the interface.

## Logo

There is no logo yet. Until one is designed, set "Facilitu" in Bricolage Grotesque 700 in `brand` as the wordmark. The favicon and the app icon use a monogram: a white "F" on `brand`.

## Color tokens

| Token | Light | Dark | Usage |
| --- | --- | --- | --- |
| `surface` | `#f4f7f3` | `#0e1512` | Page background, web and app. |
| `surface-raised` | `#ffffff` | `#151f1a` | Cards, sheets, menus, table bodies. |
| `surface-sunken` | `#e9efe7` | `#0a100d` | Table headers, input wells, the empty part of a budget bar track. |
| `line` | `#d9e1d6` | `#24322b` | Hairline dividers between rows and cards. Decorative only, never the only edge of a control. |
| `line-strong` | `#7a8c81` | `#5d7467` | Borders of inputs, selects and secondary buttons: 3:1 or more on surface and surface-raised. |
| `ink` | `#13221b` | `#e6eee8` | Primary text and expense amounts, on surface, surface-raised and surface-sunken. |
| `ink-muted` | `#536359` | `#9db0a5` | Secondary text: dates, account names, captions. On surface, surface-raised and surface-sunken. |
| `brand` | `#0b6b4f` | `#3dbb8c` | Facilitu green. Primary button fill, selected navigation, links, the budget bar while under 80%. As text on surface, surface-raised and brand-soft. |
| `brand-hover` | `#085a42` | `#62cca2` | Hover and pressed state of brand fills. |
| `brand-soft` | `#dcefe5` | `#12342a` | Tinted ground behind brand text: selected rows, the open-bill pill, onboarding highlights. |
| `on-brand` | `#ffffff` | `#04140e` | Text and icons on a brand or brand-hover fill (the primary button label). |
| `mint` | `#34d399` | `#34d399` | Decorative accent: chart highlights, illustration, the cover. Never text, never a state. |
| `positive` | `#137a3f` | `#4ade80` | Incoming money only (salary, Pix received, refunds), always with a + sign. As text on surface, surface-raised and positive-soft. |
| `positive-soft` | `#e0f3e6` | `#0f2e1c` | Ground behind positive text: the paid-bill pill, goal reached. |
| `warning` | `#9a4a07` | `#f5a524` | Needs attention soon: budget at 80% or more, bill closing in 3 days, consent expiring. As text on surface-raised and warning-soft. |
| `warning-soft` | `#fcefdc` | `#33240b` | Ground behind warning text. |
| `danger` | `#b42318` | `#f97066` | Act now: over budget, overdue bill, sync error, destructive buttons. As text on surface-raised and danger-soft. |
| `danger-soft` | `#fde7e4` | `#3a1512` | Ground behind danger text. |
| `on-danger` | `#ffffff` | `#1c0705` | Label on a danger fill (destructive button). |
| `cat-1` | `#2f6fd6` | `#5b8ff0` | Category series 1 (dots, chart slices). Marks only, never text. |
| `cat-2` | `#c2410c` | `#dc6c33` | Category series 2. Marks only. |
| `cat-3` | `#7c3aed` | `#9a7cf0` | Category series 3. Marks only. |
| `cat-4` | `#0b8f7f` | `#17a896` | Category series 4. Marks only. |
| `cat-5` | `#a16207` | `#b58b08` | Category series 5. Marks only. |
| `cat-6` | `#be185d` | `#e0609f` | Category series 6. Marks only. |
| `link` | `{brand}` | `{brand}` | Inline links: an alias of brand. |

All text pairs named in the usage notes meet 4.5:1 and all marks and control borders meet 3:1, in both themes.

## Type

| Style | Family | Size / line height | Weight | Letter spacing | Usage |
| --- | --- | --- | --- | --- | --- |
| `display-balance` | Bricolage Grotesque | 40px / 44px | 700 | -0.02em | The one headline number on a screen: total balance, bill total, net worth. |
| `display-title` | Bricolage Grotesque | 28px / 34px | 600 | -0.01em | Page titles. |
| `heading` | IBM Plex Sans | 18px / 26px | 600 | 0 | Section and card headings. |
| `body` | IBM Plex Sans | 15px / 22px | 400 | 0 | Running text, descriptions, form labels. |
| `body-strong` | IBM Plex Sans | 15px / 22px | 600 | 0 | Transaction descriptions, emphasis inside body. |
| `amount` | IBM Plex Sans | 15px / 22px | 500 | 0 | Every money value in lists and tables. Pair with font-variant-numeric: tabular-nums so columns line up. |
| `caption` | IBM Plex Sans | 12px / 16px | 500 | 0.04em | Uppercase labels, table headers, metadata. |

Fallback stacks: display `"Bricolage Grotesque", "IBM Plex Sans", system-ui, sans-serif`; sans `"IBM Plex Sans", system-ui, -apple-system, "Segoe UI", sans-serif`.

## Spacing

| Token | Value | Usage |
| --- | --- | --- |
| `space-1` | 4px | Icon to label, sign to amount. |
| `space-2` | 8px | Inside chips and pills, between meta items. |
| `space-3` | 12px | Transaction row padding, between related rows. |
| `space-4` | 16px | Card padding, mobile side gutter. |
| `space-6` | 24px | Between cards and sections. |
| `space-8` | 32px | Between page regions on web. |

## Radius

| Token | Value | Usage |
| --- | --- | --- |
| `radius-sm` | 6px | Inputs, chips, bar tracks. |
| `radius-md` | 10px | Buttons, cards. |
| `radius-lg` | 16px | Sheets, modals, mobile cards. |
| `radius-full` | 9999px | Status pills, avatars, installment segments. |

## Shadows

| Token | Light | Dark | Usage |
| --- | --- | --- | --- |
| `shadow-sm` | `0 1px 2px #13221b0f, 0 1px 3px #13221b14` | `0 1px 3px #000000a6` | Raised cards on surface-sunken, the sticky month picker. |
| `shadow-lg` | `0 4px 8px #13221b12, 0 16px 32px -4px #13221b24` | `0 16px 32px -4px #000000cc` | Menus, popovers, bottom sheets, toasts. |
| `focus-ring` | `0 0 0 2px #ffffff, 0 0 0 4px #0b6b4f` | `0 0 0 2px #0e1512, 0 0 0 4px #3dbb8c` | Keyboard focus: a 2px gap in the page colour, then 2px of solid brand. Box-shadow so it follows the radius. |

## Reference components

To be built in the web app first, then ported to the Expo app with the same structure, tokens and copy rules. Amounts are always passed as integer cents.

- **Button**: A button triggers one action and is labelled with a pt-BR verb that says what happens.
- **Amount**: Amount renders a BRL value from integer cents with the sign, color and figures Facilitu uses everywhere.
- **StatusPill**: StatusPill names a state in one or two words on a tinted ground.
- **CategoryChip**: CategoryChip shows a transaction's category as a colored dot followed by its name.
- **BudgetBar**: BudgetBar shows how much of a monthly category budget is spent and what is left.
- **TransactionRow**: TransactionRow is one line of the statement: date, description, category, account and signed amount.
- **BillCard**: BillCard summarizes one credit card bill: card, status, total, closing and due dates, and the best day to buy.

## Source of truth

Since Phase 1 the tokens live in `packages/tokens/tokens.json`, which generates the CSS variables (`--fc-*`), the Tailwind theme for the web app and theme objects for the Expo app. `packages/tokens` is the source of truth and this document follows it.
