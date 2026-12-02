# 0013 — The household brings its LLM key

- Status: Accepted
- Date: 2026-11-06

## Context

The AI assistant answers natural-language questions over a household's finances, and an LLM fallback categorizes what rules, merchant memory and the provider left without a category. Both send financial data to a third party and cost money per token. Facilitu has no billing yet, and each family may trust a different provider.

## Decision

- **One key per household, per provider.** An admin saves keys for ChatGPT (OpenAI), Claude (Anthropic) or DeepSeek, and turns one on. Nothing is on by default, and categorization is a second opt-in because it spends tokens in the background.
- **Keys are sealed.** AES-256-GCM under a key derived from `AI_KEY_SECRET`, with the workspace and provider as authenticated data, so a sealed value copied to another row does not open. Keys are never returned, only their last four characters. Changing the secret means entering keys again.
- **Official SDKs in `packages/llm`**, server only. Claude uses the Messages API with streaming; OpenAI uses the Responses API, because its newest models only call tools there, with `store: false`; DeepSeek uses Chat Completions through the OpenAI SDK, with thinking off, because with tools it would otherwise need `reasoning_content` replayed on every request. Each provider keeps its own loop rather than a shared abstraction over messages, since tool turns and thinking replay really differ.
- **The model only reads.** Its tools call the same services as the screens, as the member asking, so RLS keeps other members' private accounts out. There are no write tools, so a merchant name written to steer the model cannot change data, and answers render as plain text, so they cannot load anything. (Superseded in part by ADR 0017: the model may now propose changes that the member confirms.)
- **Provider errors become codes.** Their text can quote the key, so it never reaches logs, clients or the database.
- **Conversations are stored per member, under RLS,** without tool calls and results, which repeat on the next question.
- **Answers stream over SSE on `POST /assistant/messages`.** A plain response could outlast Cloudflare's 100 s timeout during a tool loop, and socket.io rooms are per workspace, so they would need per-member rooms to keep answers private. `X-Accel-Buffering: no` stops nginx from holding the stream back, with no host change.

## Consequences

- Data minimization is a rule in code: tool results pass through one presenter that drops identifiers and notes and masks documents. It is pattern-based, so an unusual document format in a description can still go out; the settings screen describes this.
- Categorization runs as the system, so descriptions from private accounts go too. Nobody else sees them, and only a category comes back; the opt-in text says so.
- Model ids change often, so they are free text checked against the key's own model list, with suggestions rather than an enum.
- Spending is bounded per member (30 questions per hour) and per question, but not per month: the provider's own limits are the household's real cap.
- The mobile app will need a streaming `fetch` to use the assistant; React Native's does not stream by default.
