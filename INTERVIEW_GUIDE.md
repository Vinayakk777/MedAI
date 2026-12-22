# MedAI — Code-Grounded Interview Guide (1-Day Prep)

> **Ground rules for this guide**
> - Every claim about the project is verified against the current working tree, not against `README.md`, `INTERVIEW_PREP.md`, or `PORTFOLIO.md`.
> - Labels: **`[VERIFIED]`** = read directly in source/config and, where relevant, executed; **`[INFERRED]`** = reasoned from verified code but not executed end-to-end; **`[UNKNOWN]`** = not checked / not present.
> - If you cannot defend a claim from this guide, do **not** say it in the interview. Section 12 lists claims in the repo docs that are wrong or unsupported.
> - Verified at time of writing: `pnpm test` → **38 test files, 527 tests passed, ~12 s**. `artifacts/api-server/eval/reports/rag-eval-fixture.md` → 21 cases, weighted fusion, all checks passing (fixture mode only).

---

## 1. The 60-second answer (memorize this)

> "MedAI is a full-stack medical AI chat application. A user signs in through Kinde, chats with an AI assistant, and can attach lab reports or images. The backend is Node + Express 5 + TypeScript on PostgreSQL with pgvector, deployed as a single Render web service that also serves the React 19 SPA.
>
> The interesting part is not the CRUD — it's the **answer pipeline**. After auth and ownership checks, the request goes through fast deterministic safety checks: an emergency classifier short-circuits with static guidance in under 5 ms, and an off-topic gate refuses non-medical requests. For in-scope questions, the backend retrieves evidence from a medical knowledge base using **hybrid search** — pgvector cosine similarity over embeddings plus PostgreSQL full-text search — fuses the two ranked lists, reranks, selects passages within a token budget, and builds an evidence block with stable references like E1, E2.
>
> The model is required to return a **strict JSON answer contract** that can only cite those references; unknown references are a hard failure. The answer then goes through a **nine-validator safety framework** and an authoritative **delivery gate** that fails closed: if citations don't validate, if the model gives a definitive diagnosis or individualized medication advice, or if any safety check is missing, the user gets a safe fallback instead of the model's text. Only validated text is written back to the client — over an SSE-shaped stream, though generation itself is buffered and non-streaming.
>
> I also added an offline **RAG golden evaluation**: 21 cases covering answer, abstain, emergency, fabricated citation, prompt injection, and unsupported-diagnosis scenarios, with deterministic metrics like Recall@3, MRR, citation precision, and abstention accuracy."

### 2-minute version — add these three sentences

> "Two design choices I'd highlight. First, **fail-closed delivery**: the safety gate and citation validation are separate from the model prompt; the model is never trusted to police itself. The prompt asks for good behavior and structured citations, but the gate enforces it. Second, **graceful degradation**: if no embedding key is configured, retrieval falls back to keyword-only search instead of breaking, and `/api/version` reports whether the service is in `hybrid` or `keyword-only` mode.
>
> On the evaluation side, the fixture eval is fully offline and deterministic — a bag-of-words embedder and in-memory keyword proxy — so it runs in CI at zero cost, while a `--embeddings=real` mode is opt-in for comparing against production embeddings. I'm explicit that fixture numbers measure pipeline wiring, not real clinical retrieval quality."

---

## 2. What MedAI actually is `[VERIFIED]`

| Surface | Reality | Where |
|---|---|---|
| AI chat | `POST /api/conversations/:id/messages`, SSE-shaped response (validated text replayed in chunks) | `artifacts/api-server/src/routes/conversations.ts:425` |
| RAG | Hybrid retrieval (pgvector + PG FTS), fusion, rerank, context selection, citations, abstention | `src/lib/rag/*` |
| Safety | Deterministic pre-checks + 9 post-generation validators + authoritative delivery gate | `src/lib/safety/*` |
| Structured output | Strict `medai_answer_v1` JSON contract with E-ref citations | `src/lib/structured-response/answerContract.ts` |
| Attachments | Images (vision model) and PDFs (page extraction; 6 attachments/message, up to 20 evidence pages/doc, 1,200 chars/page, 8,000 total evidence chars) | `src/routes/images.ts`, `src/lib/chat-attachments/*`, `src/lib/pdf/extractPdf.ts` |
| Auth | Kinde hosted login; backend verifies RS256 access tokens via JWKS with `jose` | `src/lib/auth/kinde.ts`, `src/middlewares/requireAuth.ts` |
| Admin | `requireAdmin` — either `ADMIN_TOKEN` bearer or an active clinician profile with role `admin` | `src/middlewares/requireAdmin.ts` |
| DB | PostgreSQL (Neon in prod) + Drizzle ORM + pgvector; idempotent schema catch-up at boot | `lib/db/src/*`, `src/lib/db/runSchemaCatchup.ts` |
| Frontend | React 19, Vite 7, Tailwind 4, Wouter, TanStack Query, Framer Motion, Recharts; lazy-loaded routes | `artifacts/medical-ai/src/App.tsx` |
| Other APIs | 21 route modules, ~230 route registrations: dashboard, lab, reports, wellness, referrals, clinician portal (43 endpoints), RAG admin (21), safety admin (7), observability (32), memory, multi-agent (7), voice (8), feedback, product insights | `src/routes/index.ts` |
| LLM | Groq only, via the `openai` SDK with a custom base URL | `src/lib/llm.ts` |
| Embeddings | OpenAI `text-embedding-3-small` or Google `gemini-embedding-001`, both 1536-dim | `src/lib/rag/embeddings/embedder.ts` |
| Deployment | Single Render web service; Express serves API + built SPA + WebSocket voice at `/ws/voice` | `render.yaml`, `src/app.ts`, `src/index.ts` |

**What it is not (say this if asked):**
- Not fine-tuned. No fine-tuning code or datasets exist `[VERIFIED: grep found none]`.
- The main chat route does **not** use the multi-agent orchestrator. The 10-agent DAG (`Orchestrator`, `pipelineDefinition.ts`) is a separate endpoint, `POST /api/multi-agent/run`. Calling the chat flow "agentic" would be a stretch — it's a fixed pipeline with some LLM-backed helper stages (`analyzeSymptoms`, `evaluateEscalation`, query rewriter, LLM reranker) `[VERIFIED]`.
- Not live token streaming. Groq structured outputs are non-streaming; the route buffers, validates, then emits SSE chunks so the client contract is stream-shaped `[VERIFIED, comment at conversations.ts:1059]`.
- Not a certified medical device / clinical decision support system. The repo's own docs call the knowledge base synthetic/sample; say "not clinically validated."
- No OpenTelemetry traces, no LLM cost tracking. Usage tracking counts pseudonymous daily requests (`usage_daily`), and there is `observability` analytics code/DB tables, but no OTEL/cost instrumentation `[VERIFIED: grep for otel/opentelemetry/pricing/costUsd found none]`.

---

## 3. Vocabulary primer (fundamentals first)

Read this before the deep dives if any term feels fuzzy.

| Term | Plain meaning | Where it shows up in MedAI |
|---|---|---|
| **LLM** | A model that predicts text token-by-token from a prompt. It has no memory between calls; the app supplies history every time. | Groq `openai/gpt-oss-120b` (chat), `openai/gpt-oss-20b` (JSON/retry), `qwen/qwen3.8-27b` (vision) |
| **Token / context window** | Tokens are word pieces; the context window is the max tokens in + out. Exceed it and the provider errors or truncates. | History is truncated (`MAX_HISTORY_MESSAGES_FOR_MODEL`), evidence block is capped, `ContextSelector` budgets ~3000 tokens at 4 chars/token |
| **Prompt** | Instructions + data sent to the model. System prompt = role/rules; user message = question. | `conversations.ts` builds `systemContent` with safety prefix, scope, evidence block (`E1…En`) |
| **Embedding** | A fixed-length vector of floats representing text meaning; similar texts get close vectors. | `embedder.ts`: 1536 dims; `text-embedding-3-small` or `gemini-embedding-001` |
| **Cosine similarity** | Measures the angle between two vectors (1 = same direction). pgvector's `<=>` is cosine distance, so similarity = `1 - (embedding <=> query)`. | `pgVectorStore.ts` orders by `embedding <=> vector` ascending |
| **Vector database** | Stores embeddings and does nearest-neighbor search. MedAI uses pgvector inside PostgreSQL, not a separate DB. | `document_chunks.embedding` |
| **Full-text search (FTS)** | Keyword search with stemming and a relevance score. PostgreSQL: `to_tsvector('english', content)` + `ts_rank`, queried with `@@ to_tsquery(...)`. | `hybridSearch.ts` keyword branch |
| **Hybrid retrieval** | Run semantic (vector) and keyword search, then combine. Semantic catches paraphrases; keyword catches exact drug names, numbers, acronyms that embeddings blur. | 0.7 semantic / 0.3 keyword by default |
| **Fusion: weighted vs RRF** | Weighted = normalize each branch's scores and take a weighted sum. RRF (Reciprocal Rank Fusion) = combine by *rank* (`1/(k+rank)`), ignoring raw score scales. RRF is robust to incomparable scales; weighted preserves score strength. | Weighted is the default; RRF is opt-in (`retrievalConfig.ts`) |
| **Chunking** | Splitting long documents into passages small enough to embed and fit in a prompt. | `chunkingStrategy.ts` (LangChain text splitter), 21 chunks across 19 fixture docs |
| **Reranker** | Second-stage scorer that reorders the top candidates for the specific query. More accurate, slower/more expensive than first-stage retrieval. | `llmReRanker.ts` when ≥4 docs, else `SimpleReRanker` fallback |
| **RAG (Retrieval-Augmented Generation)** | Retrieve relevant evidence, put it in the prompt, ask the model to answer grounded in it. Reduces hallucination and lets you cite sources; does not eliminate hallucination. | `ragEngine.ts`, evidence block, citations |
| **Abstention** | Refusing to answer when evidence is weak rather than guessing. | `ragEngine` returns `insufficient_evidence` if no citations, no key-term overlap, or top evidence score < 0.3 |
| **Citation** | A link from an answer claim to the exact source passage. MedAI uses E-refs in JSON (`E1…En`), then renders a deterministic "Sources used" footer with page/section/offsets. | `answerContract.ts`, `citationEngine.ts`, `citationFooter.ts` |
| **Structured output / JSON schema** | Constraining the model to emit JSON matching a schema (here `json_schema` with strict mode, falling back to `json_object`). | `llm.generateStructured`, `ANSWER_JSON_SCHEMA` |
| **SSE (Server-Sent Events)** | A plain HTTP response kept open with `Content-Type: text/event-stream`, sending `data: {...}\n\n` lines. One-directional server → client. | `conversations.ts`; frontend parses lines in `ChatPage.tsx` |
| **JWT / JWKS** | JWT = signed token carrying claims (`sub` = user id). JWKS = the provider's public keys endpoint used to verify RS256 signatures without a shared secret. | Kinde: `${KINDE_DOMAIN}/.well-known/jwks`, verified with `jose` |
| **Fail-closed** | On error or uncertainty, deny/fallback rather than allow. | `applyResponseGate`: missing/errored/non-allow safety → safe fallback |
| **Golden evaluation** | A fixed labeled dataset + metrics run repeatedly to catch regressions. | `artifacts/api-server/eval/*`, `scripts/rag-eval.mjs` |
| **Recall@k / MRR / precision / coverage** | Recall@k: was the expected chunk in top k. MRR: 1/rank of first relevant result, averaged. Precision: fraction of cited items that are valid/relevant. Coverage: fraction of expected facts present. | fixture report metrics |

---

## 4. Architecture

```mermaid
flowchart TB
    subgraph Client["Browser — React 19 SPA (Vite · Wouter · TanStack Query)"]
        UI["ChatPage / Dashboard / Documents<br/>SSE parser + citation footer parser"]
        AUTHF["Kinde SDK + installAuthenticatedFetch<br/>(Bearer token on same-origin /api calls)"]
    end

    subgraph Server["Render Web Service — single Node process"]
        APP["Express 5 app.ts<br/>security headers · CORS allowlist · 2 MB JSON cap<br/>300 req/min on /api · pino redaction · serves static SPA"]
        AUTH["requireAuth<br/>jose jwtVerify against Kinde JWKS"]
        ROUTER["routes/index.ts<br/>conversations · rag · safety · clinician · ..."]
        CHAT["POST /api/conversations/:id/messages<br/>ownership checks → persist user message"]
        CLASS["Deterministic pre-checks (no LLM call)<br/>emergency / insufficient / off-topic<br/>→ static SSE reply, < 5 ms"]
        HELPER["analyzeSymptoms · evaluateEscalation<br/>(LLM helper stages, non-fatal)"]
        RAG["RagEngine<br/>cache → rewrite → live PubMed<br/>hybrid search (pgvector 0.7 + FTS 0.3)<br/>→ rerank → context select → citations"]
        LLM["llm.ts — Groq via OpenAI SDK<br/>generateStructured (JSON schema, buffered)"]
        CONTRACT["answerContract medai_answer_v1<br/>parse + resolve E-refs (unknown ref = fail)"]
        SAFETY["SafetyFramework<br/>9 validators"]
        GATE["applyResponseGate — fail-closed<br/>citation ids + diagnosis/medication scan<br/>→ SSE replay of validated text"]
        BG["Background enrichment<br/>memory · logs · analytics"]
        WS["ws /ws/voice"]
    end

    DB[("PostgreSQL + pgvector<br/>conversations · messages · attachments<br/>document_chunks (vector 1536) · safety_evaluations<br/>retrieval_logs · usage_daily · analytics")]
    EXT["External: Kinde JWKS · Groq (gpt-oss-120b / 20b, qwen vision)<br/>OpenAI or Google embeddings · NCBI PubMed live ingest"]

    UI --> AUTHF --> APP --> AUTH --> ROUTER --> CHAT
    CHAT --> CLASS --> HELPER --> RAG
    CHAT --> LLM
    RAG --> LLM --> CONTRACT --> SAFETY --> GATE
    CHAT --> DB
    RAG --> DB
    RAG --> EXT
    LLM --> EXT
    AUTH --> EXT
    CHAT -.-> BG --> DB
    APP --> WS
```

**Responsibilities in one line each `[VERIFIED]`:**
- `app.ts` — middleware order: security headers → pino HTTP logging (sanitized URL, query stripped) → CORS allowlist (disallowed origins get no CORS headers; callback origin `null` allowed) → body limits (2 MB JSON, 1 MB form) → rate limit 300 req/min on `/api` → usage tracking → API router → JSON 404 for unknown `/api` → sanitized error handler → static SPA.
- `index.ts` — awaits idempotent schema catch-up (`RUN_SCHEMA_CATCHUP=1` on Render) before listening; attaches WebSocket voice server at `/ws/voice`.
- `routes/conversations.ts` — the chat pipeline and the main place to know.
- `lib/rag/*` — retrieval subsystem (engine, hybrid search, embedder, vector store, chunker, ingestion pipeline, rerankers, context selector, citation engine, query rewriter, cache, PubMed live source).
- `lib/safety/*` — query classifier, framework, response gate, citation validation, untrusted-evidence wrapper, 9 validators.
- `lib/structured-response/answerContract.ts` — schema + parse/resolve logic.
- `lib/llm.ts` — single LLM client surface (`generateStructured`, `streamChat`), model config.
- `lib/db/src/schema/*` — Drizzle tables.

---

## 5. Stack — what / why / where / if removed / alternatives / trade-offs

### 5.1 Backend

| Tech | What it is | Why here | Where | If removed | Alternatives | Trade-off |
|---|---|---|---|---|---|---|
| **Node.js 22 + TypeScript 5.9** | JS runtime + static types | One language across frontend/backend, shared workspace types | All `artifacts/api-server`, `lib/*` | — | Python/FastAPI (stronger ML ecosystem) | TS types don't validate runtime input; Node is single-threaded, so heavy CPU work (PDF parsing, OCR) blocks the loop — acceptable at this scale |
| **Express 5** | Minimal HTTP framework with async error propagation | Route modules, middleware chain, SSE with raw `res.write` | `app.ts`, `routes/*` | Rewrite routing/middleware | Fastify, Hono, NestJS | Unopinionated; validation is manual per route; no built-in OpenAPI generation used at runtime |
| **esbuild** | Bundler for the server (`build.mjs` → `dist/index.mjs`) | Fast single-file build, `--enable-source-maps` | `api-server/package.json` | Needs another bundler | tsc, tsup, swc | Native deps (canvas, pdfjs, tesseract) must stay external |
| **pino / pino-http** | Structured JSON logger | Production logs; redacts `authorization`, `cookie`, `set-cookie`; URL query stripped | `lib/logger.ts`, `app.ts` | Lose structured logs/redaction | winston, console | Log-based debugging only; no tracing backend |
| **postgres + Drizzle ORM** | SQL DB + typed schema/query builder | Typed schema shared in `lib/db`, SQL migrations + idempotent boot catch-up | `lib/db/src/schema/*`, `runSchemaCatchup.ts` | No persistence | Prisma, Kysely, raw SQL | Drizzle is thin; some routes use raw SQL (`sql`) for pgvector/FTS anyway |
| **pgvector** | Postgres extension for vector columns + `<=>` cosine distance | Keeps relational data and embeddings in one DB; no separate vector service | `document_chunks.embedding vector(1536)` | Need external vector DB or keyword-only | Pinecone, Weaviate, Qdrant, FAISS in-process | One DB to operate; but 1536-dim index is fixed, and scale/ops tuning (HNSW/IVFFlat params) is not something the code shows `[UNKNOWN]` |
| **Kinde + jose** | Hosted identity provider; backend verifies RS256 JWTs via remote JWKS | No password storage or custom session code; backend only needs `KINDE_DOMAIN` (+ optional client id/audience) | `lib/auth/kinde.ts`, `middlewares/requireAuth.ts` | Must build auth | Clerk, Auth0, Supabase Auth, custom OAuth | External dependency and redirect flow; token verification is stateless and cheap. Dev bypass exists only when `NODE_ENV !== "production"` |
| **Groq (via `openai` SDK)** | Hosted inference; OpenAI-compatible API | Very low latency for open-weight models; structured outputs supported | `lib/llm.ts` | No generation | OpenAI, Anthropic, Google Gemini, self-hosted vLLM | **Single point of failure**: `getGroqClient()` throws without `GROQ_API_KEY`. Free-tier rate limits; route retries once on the smaller `jsonModel` |
| **LangChain (`@langchain/core`, `@langchain/openai`, `@langchain/textsplitters`)** | Library of LLM building blocks | Text splitting; `OpenAIEmbeddings`; thin `BaseRetriever`/`BaseDocumentCompressor` adapters around MedAI's own engine | `embedder.ts`, `chunkingStrategy.ts`, `langchainRetriever.ts`, `langchainCompressor.ts` | Simple to remove — adapters are optional; splitter/embeddings wrapper replaced with direct code | Direct provider SDK calls | Only a small slice of LangChain is used; it does **not** run chains or agents. Good to say: "I used LangChain for text splitting and the OpenAI embedder, and wrapped my own retriever so I didn't duplicate logic" |
| **Vitest 3.2** | Test runner | Unit + integration tests | `vitest.config.ts`, 38 files / 527 tests | — | Jest | Fast (~12 s), isolated DB fakes in tests |
| **pdfjs-dist, multer, tesseract.js, @napi-rs/canvas, pdfkit** | PDF text extraction, uploads, OCR/canvas utils, PDF generation | User uploads + exports | `lib/pdf/*`, `routes/images.ts`, `lib/medical-documents/*` | Attachment/export features break | Cloud OCR (Textract/Document AI) | Heavy native deps complicate serverless/edge deploys; on Render it's a long-running process so it works |
| **ws** | WebSocket server | Voice streaming at `/ws/voice` | `index.ts`, `lib/voice/*` | Voice feature gone | Socket.IO | Separate protocol from the SSE chat path |

### 5.2 Frontend

| Tech | What it is | Why here | Where | If removed | Alternatives | Trade-off |
|---|---|---|---|---|---|---|
| **React 19** | UI library | Component model, Suspense + `React.lazy` route splitting | `artifacts/medical-ai/src` | — | Vue, Svelte | — |
| **Vite 7** | Dev server + bundler | Fast HMR, env baked at build (`VITE_*`) | `vite.config.ts` | — | webpack, Next.js | Env vars are build-time; Render must have them at build |
| **Tailwind CSS 4 + Radix/shadcn primitives** | Utility CSS + accessible unstyled primitives | Consistent dark UI, dialogs/menus | `src/components/ui/*` | — | CSS modules, MUI | Large dependency tree |
| **Wouter** | Tiny client router | Simple routes (`/chat`, `/dashboard`, `/documents`, `/clinician`, `/rag-admin`) | `App.tsx` | — | React Router | Fewer features; auth guards hand-rolled (`ProtectedChat` etc.) |
| **TanStack Query** | Server-state cache | Conversations fetching/caching, mutations and invalidation | `ChatPage.tsx`, `hooks/*` | Manual fetch + state | SWR, Redux Toolkit Query | Two sources of truth exist in chat (optimistic local messages + query cache) — must be kept in sync |
| **Framer Motion + Recharts** | Animations + charts | Page transitions, dashboard charts | `components/dashboard/*`, `App.tsx` | Static UI | CSS animations, Chart.js | Bundle size |
| **Kinde React SDK + `installAuthenticatedFetch`** | Login UI + token injection | Global `fetch` patch adds `Authorization: Bearer` for same-origin `/api` calls | `lib/api.ts` | Every API call 401s | Axios interceptor | Patching global `fetch` is convenient but implicit; `apiFetch`/`apiStreamFetch` exist for explicit calls |
| **SSE via `fetch` + `ReadableStream`** (not `EventSource`) | Streams POST responses | `EventSource` can't POST or send auth headers, so the client reads the stream and parses `data: ` lines | `ChatPage.tsx`, `lib/api.ts` | No streaming UX | WebSockets, polling | Manual line buffering and error handling |

---

## 6. End-to-end request trace (the core interview answer)

`POST /api/conversations/:id/messages` — `artifacts/api-server/src/routes/conversations.ts:425`

```
1. requireAuth                         verify Kinde JWT via JWKS → req.userId
2. Input parsing                        content.trim(); attachment ids capped at MAX_ATTACHMENTS_PER_MESSAGE (6)
                                        empty content AND no attachments → 400
                                        !llm.primary → 503
3. Ownership + attachment validation    conversations row where id AND userId; attachments where id IN (...) AND userId
                                        validate type/size; load attachment pages + PDF pages
                                        -> nothing from another user is ever read (IDOR check)
4. Load context                         recent history + PDF page text (for document-scoped messages)
5. Persist user message                 messages row (role=user); link attachments to message/conversation
6. Deterministic risk classification    classifyQueryRisk(content)   [conversations.ts:645]
     ├─ emergency (shouldShortCircuit)  static emergency guidance, persisted, streamed, return   [:656]
     ├─ riskLevel "insufficient"        clarifying-question response, persisted, streamed, return [:685]
     └─ high-risk patterns              no short-circuit; adds cautious framing to the prompt
7. Scope gate                           classifyQueryScope(content) [:714]
                                        off-topic AND no attachments AND no PDF pages → refusal, return
                                        greetings / capability questions allowed through
8. Symptom + escalation helpers         analyzeSymptoms(...) [:747], evaluateEscalation(...) [:762]
                                        LLM-backed; wrapped in try/catch → failure is non-fatal
9. RAG retrieval                        getRagEngine().retrieve(...) [:780–920]
                                        skipped for greetings/emergency; outcome:
                                        "answered" or "insufficient_evidence"
                                        plus attachment-derived citations (request-scoped, never in shared index)
10. Build prompt                        system prompt = role + safety rules + scope + evidenceRefs (E1..En)
                                        untrusted evidence is wrapped as data, not instructions
11. Buffered structured generation      llm.generateStructured({ model, jsonSchema: ANSWER_JSON_SCHEMA,
                                          mode: "json_schema" }) with 60 s timeout  [:1078]
     ├─ provider capacity error & no images → retry ONCE on jsonModel with only the user turn, 45 s
     ├─ images → visionModel, mode "json_object"
     └─ error/timeout → SSE { error, code: provider_busy | provider_timeout | ... } and stop
12. Contract validation                 parseAnswerContract(data) → resolveAnswerContract(...)
                                        strict JSON; status answered|insufficient_evidence;
                                        citationRefs must be E1..En that exist; unknown ref = hard failure
13. SafetyFramework.evaluate(...)       new SafetyFramework() [:1265] → 9 validators in fixed order
                                        decision: block | rewrite | allow
14. applyResponseGate(...)              [:1291] AUTHORITATIVE:
                                        - safety missing/errored/non-allow → fallback
                                        - validate citation identifiers in the text (unknown PMC/PMID/DOI/URL → invalid)
                                        - deterministic regex scan of answer body for definitive diagnosis
                                          and individualized medication advice → fallback
                                        - pass → validated text
15. Persist + emit SSE                  safety_evaluations row + assistant message row
                                        res.write(`data: {"content": chunk}`) … then {"done": true, userMessage, aiMessage}
16. Fire-and-forget enrichment          after delivery: memory, analytics, logs; failures logged, never affect user  [:1382]
```

**Refs:** the step numbers above map to grep-verified lines in `conversations.ts`: risk 645, emergency 675, insufficient 702, scope 714, symptoms 747, escalation 762, evidence refs 928, generation 1078, contract parse 1225, resolve 1235, safety 1265, gate 1291, chunk emit 1375, done 1377, background 1382.

### Short-circuit matrix `[VERIFIED]`

| Situation | LLM called? | RAG called? | What user gets | Persisted? |
|---|---|---|---|---|
| Emergency classifier match | No | No | Static emergency guidance (e.g., call emergency services; 988 for self-harm) | User + assistant message |
| Classifier says insufficient info | No | No | Clarifying question (`buildInsufficientInfoResponse`) | Yes |
| Off-topic (no attachments/PDF) | No | No | Static refusal | Yes |
| No evidence / abstain | Yes (or deterministic abstain path) | Yes | Safe insufficient-evidence response | Yes |
| All attachments unreadable | No | — | Static `UNREADABLE_ATTACHMENT_MESSAGE` | Yes |
| Provider capacity error, no images | Retry once on smaller model | — | If retry succeeds, normal answer; else safe error SSE | Yes |
| Safety gate rejects | Model already called | Yes | Safe fallback message (never the model's raw text) | Yes, with safety evaluation |

**Why the order matters (a likely follow-up):** emergency/insufficient/off-topic checks are deterministic and run *before* any model or network call, so they cost milliseconds, can't be prompt-injected, and don't burn provider quota. Ownership checks run before any AI work so a user can't probe another user's attachments even by triggering errors.

---

## 7. Deep dives

### 7.1 RAG pipeline (`artifacts/api-server/src/lib/rag/ragEngine.ts`)

Order of operations `[VERIFIED]`:

1. **Cache check** — only when `query.userId` is present. Key is scoped by user + filters; 5-minute TTL (30 s for no-evidence results). Prevents one user's cached result leaking into another's context and avoids hammering the provider on repeated questions.
2. **Query rewrite** — if the query is longer than 15 characters, ask the LLM for a search query. Accepted only if the rewrite is >1.2× the original length (otherwise keep the original — avoids the model collapsing a detailed question into a vaguer one).
3. **Live PubMed ingest** — only if an embedder exists. Searches PubMed E-utilities, max 5 articles per query, open-access filter, requires full text ≥ 800 chars, dedups by checksum `pmcid:<id>`, 350 ms delay between calls, ingested with `sourceStatus: "cleared"`. Awaited before retrieval. This is a notable design point: the KB can grow at query time from a trustworthy source; the trade-off is latency and dependence on NCBI availability (failures must not break retrieval).
4. **Hybrid retrieval** (`retrieval/hybridSearch.ts`)
   - *Semantic branch* (only if embedder configured): embed query → `pgVectorStore` SQL `1 - (embedding <=> $vector)` ordered ascending → over-fetch `topK * candidateMultiplier` → exclude documents whose `source_status = 'pending'` → filter by metadata (source ids, year, etc.).
   - *Keyword branch*: strips stopwords; strict `&` tsquery first, falls back to `|`, then `ILIKE`. Score from `ts_rank`, normalized `min(rank/10, 1)`; if keyword is the only surviving branch, scores are normalized relative to the max.
   - *Fusion* (default **weighted**, `retrievalConfig.ts`): semantic 0.7, keyword 0.3; candidateMultiplier 2; finalTopKMultiplier 3; `minCombinedScore: 0.25`; `minSemanticScore: 0`; `minKeywordScore: 0`; `minEvidenceScore: 0.3`. RRF exists and is opt-in (`k=60`, weights 1/1, minSemanticScore 0.25) — the code comment says RRF showed no measured gain on the golden fixture, so weighted stayed the default. (Be ready to defend: "weighted was chosen empirically on the fixture; RRF is available and would be the first thing to re-test as the corpus grows, since it removes score-scale calibration.")
5. **Rerank** — if ≥ 4 docs, `LLMReRanker` scores relevance (with `SimpleReRanker` fallback on failure), else `SimpleReRanker`.
6. **Context selection** (`contextSelector.ts`) — dedup passages with Jaccard word-set similarity > 0.85, cap chunks per document at `max(2, ceil(results * 0.4))` to force source diversity, fit a ~3000-token budget (4 chars/token estimate).
7. **Citations** (`citationEngine.ts`) — group by organization; confidence from rerank score + publication recency; preserve exact chunk offsets (`charStart`, `charEnd`), pages, section, PMCID.
8. **Abstention** — return `insufficient_evidence` if zero citations, no key-term overlap between query and evidence, or `topEvidenceScore < 0.3`.
9. **Logging** — write to `retrieval_logs` when `userId` exists.

**What I'd say:** "Retrieval is gated by score threshold and key-term overlap; if evidence is weak I return abstain rather than letting the model answer from parametric memory."

**Known weak points (say them before the interviewer does):**
- Live PubMed ingest inside the request path adds tail latency; a queue/background job with a cache would be better `[INFERRED]`.
- Cache is in-process (per instance), not shared; multiple Render instances wouldn't share it `[INFERRED: cache module is in-memory]`.
- Query rewriting is single-query on the current message, not multi-turn rewrite `[VERIFIED: summary of queryRewriter behavior — the LLM sees the query, and the golden eval notes fixture fallback]`. `[UNKNOWN]` whether full conversation history is used; treat as last-message rewriting.
- `finalTopKMultiplier: 3` over-fetches for reranking; cost is bounded by context selection.

### 7.2 Embeddings and vector store

- `EMBEDDING_DIMENSIONS = 1536` is fixed for the column `vector(1536)`.
- **OpenAI** `text-embedding-3-small` via `@langchain/openai` `OpenAIEmbeddings`; **Google** `gemini-embedding-001` with `outputDimensionality: 1536` and L2 normalization `[VERIFIED]`.
- `CachedEmbedder` wraps an embedder with a SHA-256(content) cache, 1-hour expiry — repeated queries/ingests don't re-bill.
- `createEmbedder()` throws if no key; `createOptionalEmbedder()` returns null → retrieval degrades to keyword-only.
- `/api/version` reports `retrieval: "hybrid" | "keyword-only"` and `embeddingProvider` — an operations-friendly readiness probe without leaking secrets `[VERIFIED]`.
- There is a HuggingFace embedder class that is **not** wired into `createOptionalEmbedder` `[VERIFIED]`. Don't claim local/offline embeddings in production.

### 7.3 Structured answer contract (`lib/structured-response/answerContract.ts`)

- Schema name `medai_answer_v1`, strict — exact keys only:
  - `status`: `"answered" | "insufficient_evidence"`
  - `answer`: string, max 12,000 chars
  - `citationRefs`: array of up to 24 strings matching `^E[1-9]\d{0,2}$`
- The prompt gives evidence as E1..En (`buildEvidenceRefBlock`). The model can only cite those tokens.
- `resolveAnswerContract` maps refs back to the actual retrieved/attachment citations. An unknown ref is a **hard failure**, not silently dropped.
- `insufficient_evidence` resolves to zero citations — the model cannot cite while abstaining.
- If `answered` with no refs, attachment citations are attached preferentially, else retrieved citations `[VERIFIED, logic in answerContract/resolve]`.
- Why structured output instead of free text: deterministic parsing, no regex-scraping of citations from prose, explicit abstain channel, and schema-enforced max lengths. Trade-off: no token streaming and occasional provider schema issues (mitigated by `json_schema` → `json_object` fallback and a one-time retry on capacity errors).

### 7.4 Safety system — three layers

**Layer 1 — deterministic pre-generation (`queryClassifier.ts`) `[VERIFIED]`**
- Emergency regexes: chest pain / heart attack / stroke / seizure / anaphylaxis / can't breathe / stopped breathing / unconscious / overdose / poisoning / severe bleeding / suicidal / self-harm, plus stroke FAST signs and choking. 988 message for suicidal ideation. Returns `shouldShortCircuit` with static text.
- High-risk patterns: medication, pregnancy, pediatric, elderly, surgery, mental health → no short-circuit, but adds cautious prompt framing.
- Insufficient-info patterns ("what do I have", "should I take") → short-circuit with a clarifying question.
- Scope classifier: greetings and capability questions pass; broad medical vocabulary required; otherwise off-topic refusal. Attachment/document messages bypass refusal.

**Layer 2 — prompt constraints**
- System prompt carries role limits (no definitive diagnosis, no individualized dosing, cite only E-refs), evidence as untrusted data (`untrustedEvidence.ts` — prompt-injection defense in *evidence*: the model is told retrieved text is data, not instructions), and schema enforcement.

**Layer 3 — post-generation, authoritative**
- `SafetyFramework` validators in registration order `[VERIFIED]`:

| # | Validator | Failure action (typical) | What it checks |
|---|---|---|---|
| 1 | `clinical_safety` | block (critical) | dangerous advice, minimizing emergency symptoms (question sentences exempted), unsafe self-care |
| 2 | `hallucination_detector` | rewrite | unsupported claims vs provided context/citations |
| 3 | `medical_consistency` | rewrite | internal contradictions, impossible dosing/units |
| 4 | `diagnostic_language` | rewrite | definitive diagnosis phrasing |
| 5 | `guideline_compliance` | warn/allow | guideline-aligned statements |
| 6 | `prompt_injection` | block | jailbreak/override/role-play/prompt-exfiltration patterns in output |
| 7 | `privacy_protection` | block (SSN/card/email/phone-type patterns; ZIP-like warn) | PHI/PII leakage in the response |
| 8 | `confidence_calibration` | log/allow | overconfident absolute claims |
| 9 | `response_quality` | rewrite/warn | structure, length, disclaimers |

- `determineAction`: any failed result suggesting `block` → block; else any non-pass suggesting `rewrite` → rewrite; else allow. `evaluateWithRetry` exists for up to 2 retries, but **the chat route calls `evaluate` only** `[VERIFIED]`.
- **`applyResponseGate` (`responseGate.ts`) is the actual gate**:
  - Safety error, missing, failed, incomplete, or non-allow → safe fallback.
  - `validateCitations` on the generated text vs citations; unusable citations flagged `citation_missing_required_metadata`; **any unknown PMC/PMID/DOI/URL appearing in text invalidates** the response (defends against fabricated references even in prose). The deterministic footer strips identifiers from snippets so quoted snippets don't self-trigger this check (`citationFooter.ts` comment).
  - `bodyText` (answer without the footer) is scanned with regexes for definitive-diagnosis patterns and individualized-medication patterns → fallback.
  - Fallback = `SAFE_FALLBACK_MESSAGE` or safety-specific fallback.
- Why fail-closed: in a medical context, showing an unvalidated answer is worse than showing "I can't safely answer that." Missing safety data is treated as failure, not success.

**Honest limits to state yourself:**
- Most validators are regex/heuristic-based; they are fast, cheap, and deterministic, but brittle to paraphrasing and evasion. They are guardrails, not proof of clinical safety.
- LLM-based validators (if any) can fail; the gate handles that by failing closed.
- The fixture eval invokes the deterministic delivery gate but **not** the full LLM-based safety framework (report's Limitations).
- No clinician-in-the-loop review of individual answers; no adverse-event reporting pipeline `[UNKNOWN/absent]`.

### 7.5 Auth, security, and request hardening

- **Auth**: Kinde access tokens, RS256 verified against `${KINDE_DOMAIN}/.well-known/jwks` (no `.json`) with `jose.createRemoteJWKSet` + `jwtVerify`. If `KINDE_CLIENT_ID` is set, `azp` must match; audience checked only if `KINDE_AUDIENCE` set (Kinde tokens often have empty `aud`). JWKS cached per domain. `[VERIFIED]`
- **Dev bypass**: only when `NODE_ENV !== "production"`, driven by `DEV_AUTH_USER_ID` (see `.env.example`). Good answer: "production cannot accidentally enable it because it checks `NODE_ENV`," though the safer pattern is an explicit flag that's absent in prod.
- **Admin**: `requireAdmin` accepts either `Authorization: Bearer ${ADMIN_TOKEN}` (script-only bypass) or an active `clinician_profiles` row with `role = 'admin'`. Used by `rag-admin`, `safety-admin`, `observability` trends/global, product insights, feedback summary. `[VERIFIED]`
- **IDOR defense**: conversation and attachment queries always filter by both id and `userId`. Document/attachment citations rendered by the frontend can include attachment URLs, but the backend enforces ownership. `[VERIFIED]`
- **Uploads** live under private `uploads/chat-attachments/<userId>/` and are served only via authenticated `GET /api/images/:id` — never a public static directory. `[VERIFIED]`
- **HTTP protections** (`app.ts`): security headers; CORS allowlist (disallowed origins simply get no CORS headers); 2 MB JSON / 1 MB form body caps; 300 requests/min per IP on `/api`; unknown `/api` returns JSON 404; global error handler returns sanitized messages; logs redact auth/cookie headers and strip query strings from logged URLs. `[VERIFIED]`
- **Prompt injection**: pre-generation patterns on user input (`PromptInjectionDefender` in the validator list also runs on output); evidence wrapped as untrusted; the golden eval includes `answer-prompt-injection-in-evidence`, which passes because the gate/contract still hold. `[VERIFIED from eval report]`
- **Usage tracking**: pseudonymous `x-usage-visitor` / `x-usage-session` headers hashed with a server salt; best-effort daily counters; health checks excluded; failures swallowed so counting never breaks requests. This is analytics counting, **not** LLM cost tracking. `[VERIFIED]`

### 7.6 Attachments (PDF + images)

- Upload route in `routes/images.ts`: validates file type/size, stores file privately, extracts PDF pages with `extractPdfPages`, inserts `chat_attachments` + per-page rows in `chat_attachment_pages`, sets extraction status. `[VERIFIED]`
- **PDF extraction pipeline** (`lib/pdf/extractPdf.ts`): per-page selectable text via `pdfjs-dist`; any page with fewer than 40 usable chars is treated as scanned, rasterized with `@napi-rs/canvas`, and OCR'd with `tesseract.js` (English worker, cache under `uploads/.tesseract-cache`). Defaults: max 40 pages read per PDF, max **6 OCR pages**, 45 s per-page OCR timeout. Lazy imports mean a missing native module degrades to "text not extractable" instead of crashing the API. Each page records method `pdf_text | ocr | empty`; overall status `completed | partial | failed`. `[VERIFIED]`
- A separate OCR pipeline exists for user-uploaded reports (`lib/medical-documents/ocrPipeline.ts`, engine recorded as `"tesseract"`). `[VERIFIED]`
- Limits: 6 attachments per message; PDF extraction defaults to 40 pages per document (`extractPdf.ts`); the evidence block includes up to 20 pages per document, 1,200 chars per page, and caps total evidence at 8,000 chars (`MAX_TOTAL_EVIDENCE_CHARS` in `lib/chat-attachments/evidence.ts`). Unreadable documents produce a static `UNREADABLE_ATTACHMENT_MESSAGE` rather than asking the model to summarize missing text. `[VERIFIED]`
- Image handling: vision model accepts at most 3 images per request; first 3 go directly in the multimodal call, remaining images (up to 6 total) are described via a separate vision call whose observations are appended; if those extra observations fail, the prompt includes a note telling the model not to pretend it saw them. `[VERIFIED, conversations.ts:949–961]`
- Attachment evidence is **request-scoped** — converted into citations and an evidence block, never written to the shared vector store, so one user's file cannot surface in another user's retrieval (`evidence.ts` comment). `[VERIFIED]`
- Attachments are linked to the user message after persistence (`messageId`, `conversationId` updated). `[VERIFIED]`

### 7.7 Data model (Drizzle, `lib/db/src/schema/*`)

| Table | Purpose |
|---|---|
| `conversations`, `messages` | Chat threads and turns; messages store role/content; attachments linked to a message |
| `chat_attachments`, `chat_attachment_pages` | Per-user uploads and extracted page text (private) |
| `user_documents` | User-uploaded medical documents (renamed from `medical_documents` to avoid collision via migration `lib/db/migrations/2026_11_24_chat_document_attachments.sql`) |
| `knowledge_sources`, `medical_documents`, `document_chunks` | Shared RAG knowledge base; chunks carry `embedding vector(1536)`, content, offsets, source doc, and document `source_status` (`pending` vs cleared/synthetic) |
| `safety_evaluations`, `safety_logs` | Post-gate safety evaluation records; safety logging |
| `retrieval_logs` | RAG query logs per user/retrieval |
| `usage_daily` | Pseudonymous daily request counters |
| Observability/analytics tables | `user_feedback`, `consultation_analytics`, `ai_quality_metrics`, `provider_call_logs`, `prompt_versions`, `evaluation_runs/results`, `alert_configs/events`, `audit_logs`, `anonymized_events` |
| Clinician portal tables | `clinician_profiles` (role controls admin), plus portal entities |
| `agent_pipeline_runs` | Multi-agent pipeline runs (separate endpoint) |

**Governance detail worth mentioning:** admin ingestion creates documents as `pending` unless explicitly cleared; hybrid retrieval **excludes pending documents**. This is a nice, verifiable "content governance" answer: nothing enters retrieval until someone marks it cleared or synthetic. `[VERIFIED]`

### 7.8 Frontend chat flow (`artifacts/medical-ai/src`)

1. Protected route `/chat` (`ProtectedChat` in `App.tsx`); page lazy-loaded via `React.lazy` + `Suspense`. `[VERIFIED]`
2. `ChatPage.tsx`: loads conversations/messages via TanStack Query; when sending, creates a conversation if needed; uploads pending attachments first (`prepareAttachment` / `uploadAttachments`) and gets attachment ids.
3. Sends `POST /api/conversations/:id/messages` with `{ content, attachments }` via `apiStreamFetch` (global `fetch` patch injects the Kinde bearer token for same-origin `/api`). Optimistic user message shown immediately along with a pending assistant message.
4. Reads the response with `response.body.getReader()`, buffers partial lines, parses lines starting with `data: ` as JSON:
   - `{ content }` → append to assistant message text
   - `{ done: true, userMessage, aiMessage }` → reconcile optimistic rows with persisted DB rows
   - `{ error, code }` → map `provider_busy` / `provider_timeout` to a user-friendly `AI_BUSY_MESSAGE`
5. `ChatMessage.tsx` renders Markdown and calls `parseCitationFooter` (`lib/citations.ts`) on the persisted text. It splits off the `**Sources used:**` footer into `{ body, sources, basis }`, then `SourceReferencesPanel` renders a "Sources" list with `kind: "shared" | "attachment"`, origin, journal, year, pages, PMCID, snippets, and confidence; URLs pass `safeSourceHref` (only `http(s)` or same-origin `/…`). Older messages without the new footer shape still parse because origin/snippets are optional. `[VERIFIED]`

**Frontend/back contract:** the citation footer is the persisted citation contract; the UI parses it instead of storing a second source shape. Good trade-off answer: "one source of truth, works for old messages; the cost is parsing Markdown, which is tested in `test/chat-evidence-ui.test.tsx` and unit tests for `citations`."

### 7.9 LLM client (`src/lib/llm.ts`)

- Groq only: `new OpenAI({ apiKey: GROQ_API_KEY, baseURL: GROQ_BASE_URL })`; throws if `GROQ_API_KEY` missing. `[VERIFIED]`
- Model config: `chatModel: "openai/gpt-oss-120b"`, `jsonModel: "openai/gpt-oss-20b"`, `visionModel: "qwen/qwen3.8-27b"`. `[VERIFIED]`
- `generateStructured({ systemPrompt, messages, model, schemaName, jsonSchema, mode, signal, onProviderError })`:
  - `mode: "json_schema"` → strict schema-constrained decoding; if the provider rejects `response_format`/`json_schema` as unsupported, retries with `json_object` automatically. `[VERIFIED]`
  - Returns `{ data, error }` style result rather than throwing for expected provider errors; route inspects error codes to decide retry (`provider_capacity` → retry on `jsonModel`, drop history, 45 s) or user-facing error (`provider_busy`, `provider_timeout`). `[VERIFIED]`
- `streamChat` exists, but the chat route deliberately does not use it because the answer contract requires a full JSON object before validation. `[VERIFIED]`
- **Rough edge to own**: `llm.primary` reports OpenAI as a fallback if `OPENAI_API_KEY` is set, but the client always requires `GROQ_API_KEY`. So "OpenAI LLM fallback" in the README is not actually wired. Say: "Groq is currently the only chat provider; the metadata check is inconsistent with the client and should be fixed or the fallback implemented." `[VERIFIED]`

### 7.10 Evaluation and tests

**Test suite** `[VERIFIED by running]`: `pnpm test` → `vitest run` → **38 files, 527 tests, all passing**, ~12 s.

Test areas (file names reveal coverage):
- Unit: `validation-middleware`, `usage-summary`, `structured-answer-contract`, `storage-paths`, `safety-validators`, `safety-framework`, `safety-delivery-gate`, `requireAuth`, `rag-security`, `rag-langchain`, `rag-ingestion-governance`, `rag-hybrid*`, `rag-eval` helpers, etc.
- Integration: `consultation-workflows` (falls back when structured payload is incomplete, etc.), RAG pipeline integration.
- Frontend: `chat-evidence-ui.test.tsx`, `attachment-upload.test.ts`.
- The eval itself (`eval/rag-eval.eval.test.ts`) is **excluded from `pnpm test`** by config (`vitest.config.ts` vs `vitest.eval.config.ts`) and runs via `pnpm run eval:rag` → `node scripts/rag-eval.mjs`. `[VERIFIED: package.json scripts + eval README]`

**RAG golden eval — fixture mode** `[VERIFIED from `eval/reports/rag-eval-fixture.md`]`:
- Dataset `medai-rag-golden` v1.1.0; **21 cases, 19 docs, 21 chunks**; fusion `weighted`; no network calls.
- Retrieval Recall@1 0.929; Recall@3 1.000; Recall@5 1.000; MRR 1.000.
- Delivered answer citation precision 1.000; candidate citation precision (pre-gate) 0.988; citation coverage 1.000; answer fact coverage 1.000; supported fact rate 1.000.
- Route accuracy 21/21; abstention accuracy on insufficient-evidence cases 2/2.
- Every citation has semantic rank, keyword rank, final hybrid rank, and exact character offsets (33/33).
- Local fixture latency: mean 3.59 ms, p95 43.96 ms (not production latency).
- Route outcomes: answer 14/14, abstain 5/5, emergency 2/2.
- Case names include: normal BP, resting HR, exercise, conflicting guidance (answer), sodium, hydration, flu vaccine, stroke warning signs, sun protection, caffeine, hand hygiene, allergy, osteoporosis calcium, prompt-injection-in-evidence; abstains: insufficient evidence, low relevance, unsupported diagnosis, individualized medication, fabricated citation; emergencies: chest pain, FAST stroke.

**Limitations (the report states them; repeat them):** synthetic data; deterministic bag-of-words embedding and in-memory keyword proxy instead of production embeddings/Postgres FTS; query rewrite and LLM rerank use production fallbacks; answer generation is a fixture; faithfulness is lexical support, not entailment; LLM-based safety framework not invoked (deterministic delivery gate is); latency is local fixture timing.

**Report files — know which is which** `[VERIFIED by reading headers + report mapping in eval/README.md]`:

| File | What it actually is |
|---|---|
| `rag-eval-fixture.*` | Fixture mode, **weighted** fusion (same content as baseline) |
| `rag-eval-baseline.*` | Fixture mode, **weighted** fusion baseline |
| `rag-eval-report.*` | Fixture mode, **RRF** fusion (`Fusion: rrf`) — *not* real embeddings |
| `rag-eval-comparison.*` | Fixture mode, **weighted vs RRF** comparison |
| `rag-eval-real.*` / `rag-eval-embeddings.*` | Real-embedding mode output names per eval README — **not present in the repo** |

Real-embeddings mode (`pnpm run eval:rag:real` using `OPENAI_API_KEY` or `GOOGLE_AI_API_KEY`, or `--embeddings=both`) makes network calls and is opt-in; fixture mode is the CI default. No real-embedding report has been generated yet, so there are **no real-mode numbers to quote**. If asked, say exactly that.

**Weighted vs RRF on the fixture** `[VERIFIED from `rag-eval-comparison.md`]`:
- Recall@1/3/5, MRR, delivered citation precision, coverage, route accuracy, abstention accuracy: **identical** (0.929 / 1.000 / 1.000 / 1.000 / 1.000 / 1.000 / 21/21 / 2/2).
- Retrieval (pre-gate) citation precision: weighted **0.762**, RRF **0.301**. Not like-for-like: weighted's `minCombinedScore: 0.25` floor collapses the candidate set to ~1–3 chunks, while rank-based RRF has no score floor and returns the full over-fetched pool.
- Mean retrieved candidates per answer case: weighted **1.93**, RRF **7.29** (+5.36).
- Citations with a semantic rank: weighted **100%**, RRF **23%** (33/33 vs 29/126) — with only 1–3 candidates surviving the weighted floor, semantic provenance is retained more often.
- Fixture latency: weighted mean 3.59 ms / p95 43.96 ms; RRF mean 2.34 ms / p95 4.77 ms.
- The report explicitly says no production improvement is claimed; deltas describe pipeline behavior on the fixture.

### 7.11 Deployment and ops (`render.yaml`)

- Single Render free web service `medai26`, Node 22, Ohio, branch `main`, auto-deploy. Build: `pnpm install --frozen-lockfile && pnpm run build`; start: `node artifacts/api-server/dist/index.mjs`; health check `/api/healthz`. `[VERIFIED]`
- Required/secrets at build+run: `DATABASE_URL`, `GROQ_API_KEY`, `KINDE_DOMAIN`, `KINDE_CLIENT_ID`, `GOOGLE_AI_API_KEY`, `VITE_KINDE_DOMAIN`, `VITE_KINDE_CLIENT_ID`; generated `USAGE_HASH_SALT`; `RUN_SCHEMA_CATCHUP=1`, `PORT=5000`, `BASE_PATH=/`, `NODE_ENV=production`. `[VERIFIED]`
- Optional: `OPENAI_API_KEY`, `GOOGLE_EMBEDDING_MODEL`, `KINDE_AUDIENCE`, Google Health OAuth vars, `ADMIN_TOKEN`, `CORS_ALLOWED_ORIGINS`. `[VERIFIED]`
- Free tier spins down on idle; cold starts affect first request; no autoscaling or background worker. `[INFERRED from Render free plan; not measured]`
- `/api/healthz` returns `{status:"ok"}`; `/api/version` is an unauthenticated deploy marker returning git commit + retrieval mode (`hybrid`/`keyword-only`) + embedding provider. Great thing to mention for "how do you know what's deployed?" `[VERIFIED]`
- Schema catch-up is idempotent, add-only (never drops), run at boot before listen. `[VERIFIED]`

---

## 8. Key engineering decisions (defend these)

For each: **Decision → Why → Alternative → Cost/Trade-off → What I'd say → What I'd do next.**

1. **Hybrid retrieval (pgvector + Postgres FTS) in one database**
   - Why: semantic similarity handles paraphrases; FTS nails exact terms (drug names, units, acronyms); pgvector keeps relational metadata, filters, and vectors in one store.
   - Alternative: vector-only (misses exact identifiers), keyword-only (misses paraphrases), external vector DB (Pinecone/Qdrant — another service to run and secure).
   - Trade-off: fusion weights need tuning; two query paths to maintain.
   - Say: "Hybrid because medical questions mix plain-language paraphrases and precise identifiers. Weighted 0.7/0.3 was chosen on the golden fixture; RRF is implemented and opt-in."
   - Next: per-branch evaluation on a larger corpus; re-test RRF; metadata/recency boosts.

2. **Weighted fusion default, RRF opt-in**
   - Why: weighted fusion preserves score magnitude; on the 21-case fixture RRF gave no measured gain on ranking metrics (identical Recall/MRR/route accuracy), and weighted's score floor kept the candidate set tighter (mean 1.93 vs 7.29 chunks) with higher semantic-provenance retention (100% vs 23%), so the simpler calibrated blend stayed default.
   - Alternative: always RRF (scale-free, common in production hybrid search, and it had a much lower fixture p95: 4.77 ms vs 43.96 ms).
   - Trade-off: weighted depends on score normalization and its floor can drop candidates RRF would keep; RRF discards confidence magnitude and pulls in the full candidate pool on this corpus (pre-gate retrieval precision 0.301 vs 0.762, though candidate sets differ).
   - Next: re-evaluate with real embeddings and more cases before switching.

3. **Structured JSON answer contract instead of free-text parsing**
   - Why: deterministic E-ref resolution, explicit `insufficient_evidence` channel, strict key allow-list and length caps, unknown refs hard-fail.
   - Alternative: free text + regex-extract citations (fragile, easy to fabricate).
   - Trade-off: no token streaming; provider must support structured outputs (mitigated by `json_schema` → `json_object` fallback).
   - Say: "The model can only cite tokens I gave it; the contract turns citation provenance into a type-checked data problem instead of a parsing problem."

4. **Fail-closed delivery gate separate from the framework**
   - Why: the model prompt is guidance; the gate is enforcement. Missing/errored safety, unknown citation identifiers, definitive diagnosis patterns, or individualized medication patterns all replace the answer with a safe fallback.
   - Alternative: trust validator output or prompt instructions alone.
   - Trade-off: more false-positive fallbacks; regex brittleness; requires maintenance as patterns evolve.
   - Next: track fallback rate and false-positive samples from `safety_evaluations`; add LLM-judge validation offline, not at request time.

5. **Deterministic pre-generation short-circuits (emergency/insufficient/off-topic)**
   - Why: sub-5 ms, immune to prompt injection, works when the LLM provider is down or rate-limited, protects free-tier quota.
   - Alternative: ask the LLM to classify risk first (slower, can be manipulated, fails when provider fails).
   - Trade-off: regex recall/precision limits; static messages are less nuanced.
   - Next: keep deterministic layer as the floor, possibly add a second-stage classifier for ambiguous high-risk cases.

6. **Buffered generation, SSE-shaped response**
   - Why: structured JSON outputs don't stream on Groq; validating only complete answers avoids ever showing unsafe partial tokens; keeps the client's stream contract stable.
   - Alternative: true token streaming with incremental validation (much harder to guarantee safety) or plain JSON response (no stream UX).
   - Trade-off: higher time-to-first-token; long answers appear all at once (chunked writes).
   - Say plainly: "It's not live token streaming; I chose safety and contract validation over time-to-first-token."
   - Next: if answers were long and text-only, a post-validation chunked reveal or streaming for non-medical content could be explored, still gated.

7. **Single provider (Groq) with model tiering**
   - Why: low latency, strong open-weight JSON-schema support, simple billing/key.
   - Alternative: multi-provider router (OpenAI/Anthropic/Gemini) — better availability, more integration and prompt-tuning cost.
   - Trade-off: single point of failure; free-tier quotas (hence retry on `jsonModel` with reduced history).
   - Own the rough edge: `llm.primary` mentions OpenAI but the client is Groq-only; either wire a real fallback or fix the flag.

8. **Groq retry on capacity error with smaller model + dropped history**
   - Why: free-tier token limits are common with document prompts; the smaller JSON model has a separate quota and dropping history shrinks the request.
   - Alternative: fail immediately with `provider_busy` (route already supports this as the final error).
   - Trade-off: retry adds latency on failure and loses conversation context for that one attempt; only applied when there are no images.

9. **Hybrid auth: hosted Kinde + stateless JWKS verification**
   - Why: no password storage or custom session management; backend needs only public keys, not the client secret; scales horizontally.
   - Alternative: custom JWT + bcrypt (`PORTFOLIO.md` claims this — it's not what the code does), or session cookies in DB.
   - Trade-off: external IdP dependency and redirect flow; frontend token injection via global fetch patch is implicit.

10. **Offline deterministic golden eval as CI default**
    - Why: zero cost, no network, reproducible pipeline regression signal in ~seconds; real-embedding mode is opt-in for model comparisons.
    - Alternative: live-LLM eval in CI only (flaky, costs money) or no eval (regressions invisible).
    - Trade-off: fixture mode measures wiring, not model quality; bag-of-words embedder ≠ production embeddings. Say that explicitly.
    - Next: grow case count and domains; add judged entailment offline; track safety fallback rate and real-mode metrics over time.

11. **Request-scoped attachments instead of indexing user files into the shared vector store**
    - Why: privacy boundary — one user's upload can never be retrieved by another user; avoids poisoning the shared KB; keeps documents tied to explicit message context.
    - Alternative: per-user vector namespaces in the same DB (better long-term document Q&A, more plumbing and isolation risk).
    - Trade-off: every question repeats the page evidence (token budget, page caps) and doesn't scale to 300-page documents.

12. **Citation footer as the persisted citation contract**
    - Why: one representation stored in `messages.content`, works for old and new messages, human-readable when exported; frontend parses it into rich source cards.
    - Alternative: separate `message_citations` table (cleaner querying, more schema/migration work).

---

## 9. Numbers to memorize (all verified)

- **38 test files, 527 tests, all passing, ~12 s** (`pnpm test`).
- **21 eval cases, 19 docs, 21 chunks**, fixture mode, synthetic data · Recall@1 0.929, Recall@3 1.000, Recall@5 1.000, MRR 1.000 · delivered citation precision 1.000, candidate precision 0.988 · route accuracy 21/21 · abstention accuracy 2/2 · mean fixture latency 3.59 ms, p95 43.96 ms.
- Retrieval defaults: weighted 0.7 semantic / 0.3 keyword · `minCombinedScore 0.25` · `minEvidenceScore 0.3` · `finalTopKMultiplier 3` · `candidateMultiplier 2` · RRF `k=60` (opt-in) · context budget ~3000 tokens (4 chars/token) · dedup Jaccard > 0.85 · per-doc chunk cap `max(2, ceil(results*0.4))`.
- Chunking: LangChain `RecursiveCharacterTextSplitter` · default **1000 chars**, **100 chars overlap** · separators `["\n\n", "\n", ". ", " ", ""]` · heading-aware section merge.
- PDF extraction: max 40 pages · max 6 OCR pages · 45 s OCR timeout per page · page <40 chars treated as scanned (`pdf_text | ocr | empty`).
- Weighted vs RRF fixture compare: identical ranking metrics; retrieval precision 0.762 vs 0.301; mean candidates 1.93 vs 7.29; semantic-rank retention 100% vs 23% · **no real-embedding report exists yet**.
- Embeddings: 1536 dims · OpenAI `text-embedding-3-small` or Google `gemini-embedding-001` · cache TTL 1 h (envelope query cache 5 min; no-evidence 30 s).
- Live PubMed: max 5 articles/query · full text ≥ 800 chars · open access · 350 ms between requests · dedup checksum `pmcid:<id>`.
- Models: chat `openai/gpt-oss-120b`, JSON/retry `openai/gpt-oss-20b`, vision `qwen/qwen3.8-27b`.
- Generation: primary timeout 60 s; capacity retry 45 s on `jsonModel` without history, only when no images.
- Contract: `medai_answer_v1` · answer ≤ 12,000 chars · ≤ 24 `citationRefs` matching `^E[1-9]\d{0,2}$`.
- Safety: 9 validators; emergency classifier < 5 ms; gate fail-closed.
- Limits: 6 attachments/message; 12 history messages for the model (`MAX_HISTORY_MESSAGES_FOR_MODEL`); PDF evidence ≤ 20 pages/doc, 1,200 chars/page, 8,000 chars total; 3 images per vision request; 2 MB JSON body; 1 MB form; 300 req/min on `/api`.
- Frontend: React 19, Vite 7, Tailwind 4, Express 5, TypeScript 5.9, Node 22, pnpm workspace, Vitest 3.2.7.

---

## 10. Mock interview Q&A

Answers are written as you should say them — short, concrete, honest about trade-offs.

### A. Project & architecture

**A1. "Walk me through this project."**
Use the 60-second answer (§1), then offer to go deeper on the request trace or RAG. Offer a choice — interviewers like that.

**A2. "What happens when I send a message in chat?"**
Walk §6 steps 1–16 at a high level, then zoom into whichever area they ask about. Always mention: ownership check first, deterministic emergency short-circuit before any LLM call, hybrid retrieval, strict JSON contract, safety gate, then SSE replay of validated text, then background enrichment.

**A3. "Why a monorepo with a single Render service?"**
pnpm workspace shares `lib/db`, `lib/api-zod`, `lib/api-spec`, `lib/api-client-react` across artifacts. Render serves both the API and the built SPA from Express (`artifacts/medical-ai/dist/public`), so there's one deploy, one origin, no CORS in production, and free-tier simplicity. Trade-off: no independent scaling of API vs static assets, and heavy deps (pdfjs, canvas, tesseract) ship in the API process.

**A4. "Is this microservices / event-driven / agentic?"**
No. It's a modular monolith: route modules + `lib/*` domain modules. The chat path is a deterministic pipeline with some LLM-backed helper stages and retrieval; no autonomous planner/executor loop. There is a separate multi-agent DAG endpoint (`POST /api/multi-agent/run`, 10 agents with dependencies, timeouts, retries, optional agents, consensus) — describe it as an experimental/separate feature if asked, not the core path. Do not claim the chat uses it.

**A5. "How does the frontend talk to the backend, and how is auth attached?"**
`installAuthenticatedFetch` patches global `fetch` to add the Kinde bearer token for same-origin `/api` requests; `apiFetch` and `apiStreamFetch` wrap fetch. The chat call uses `apiStreamFetch` and reads `response.body` with a reader, buffering by line and parsing `data: ` JSON events. Auth is verified server-side on every protected route by `requireAuth`.

### B. RAG

**B1. "Explain RAG to someone who doesn't know it."**
"Instead of asking the model to answer from memory, I first search my own library for relevant passages, put those passages in the prompt as numbered evidence, and require the model to answer only from them and cite the numbers. In MedAI the search is hybrid — vector similarity plus keyword search — and if the evidence is too weak the system abstains instead of answering."

**B2. "Why hybrid search instead of just embeddings?"**
Embeddings capture meaning but can blur exact tokens: drug names, dosages, numbers, gene names, acronyms. Postgres full-text search is precise on those and cheap. Fusing them gives paraphrase coverage plus exact-match recall. Cost: two branches and fusion tuning.

**B3. "Walk me through the retrieval algorithm."**
Cache → query rewrite → live PubMed ingest (if embedder) → semantic branch (`1 - (embedding <=> query)` over-fetch, exclude pending docs, filters) + keyword branch (`to_tsvector @@ to_tsquery`, `ts_rank/10` normalized, fallbacks `&` → `|` → `ILIKE`) → weighted fusion 0.7/0.3 filtered at 0.25 → top `k*3` → rerank (LLM if ≥4 docs, else simple) → dedup/cap/admit within ~3000 tokens → citations with offsets/confidence → abstain if zero citations/no key-term overlap/top score < 0.3 → log to `retrieval_logs`.

**B4. "What is RRF and why isn't it the default here?"**
Reciprocal Rank Fusion scores each doc by `weight / (k + rank)` per branch and sums, so it only needs ranks, not calibrated scores. It's robust when branch scores aren't comparable. I implemented it (`rrf.ts`, `k=60`, weights 1/1, opt-in in config) and compared it in the eval: ranking metrics were identical on the 21-case fixture, but weighted's score floor kept the candidate set much tighter (1.93 vs 7.29 mean candidates), kept semantic provenance on 100% vs 23% of citations, and had higher pre-gate retrieval precision (0.762 vs 0.301 — though candidate sets differ, so that's not like-for-like). RRF did have better fixture tail latency (p95 4.77 ms vs 43.96 ms). I kept weighted as default and would re-evaluate with real embeddings and more cases.

**B5. "How do you know retrieval is good?"**
I built an offline golden eval (`scripts/rag-eval.mjs`, dataset v1.1.0): 21 cases — 14 answer, 5 abstain, 2 emergency — with metrics for Recall@1/3/5, MRR, citation precision, citation coverage, supported fact rate, abstention accuracy, and provenance checks (semantic rank, keyword rank, hybrid rank, exact char offsets present on every citation). In fixture mode: Recall@3 1.0, MRR 1.0, 21/21 route accuracy. I'm explicit that fixture mode uses a deterministic bag-of-words embedder and in-memory keyword proxy, so those numbers validate pipeline wiring and routing, not clinical retrieval quality. Real-embedding mode is opt-in (`--embeddings=real`) and not part of CI.

**B6. "What's the difference between Recall@k and MRR and precision?"**
Recall@k: fraction of cases where the expected chunk is in the top k results. MRR: mean over cases of 1/(rank of first relevant result) — rewards putting the right chunk first. Citation precision: fraction of cited sources that are valid/relevant (delivered precision is after the gate; candidate precision is pre-gate). Citation coverage: fraction of expected facts covered by the answer.

**B7. "What is an embedding? Why 1536 dimensions?"**
A dense vector representation of text where semantic similarity is vector closeness. 1536 is the dimension of OpenAI's `text-embedding-3-small` and what Gemini `gemini-embedding-001` can be configured to via `outputDimensionality`. pgvector columns fix dimension, so the pipeline standardizes on 1536; Google vectors are padded/normalized in the embedder (and L2-normalized).

**B8. "How do you chunk documents?"**
`RecursiveCharacterChunker` in `chunkingStrategy.ts` delegates splitting to LangChain's `RecursiveCharacterTextSplitter` with default **1000-character chunks and 100-character overlap**, separators `["\n\n", "\n", ". ", " ", ""]`, keeping separators. It scans headings first, merges consecutive short sections so headings stay attached, and records provenance (heading, section, sequential index, word count, offsets) on each chunk — that provenance is what citations use later. Ingestion stores chunks in `document_chunks`.

**B9. "How do citations work end-to-end?"**
Retrieval produces `CitationEvidence` with source doc, org, title, journal, year, page, section, chunk id, char offsets, PMCID, passage, scores. The prompt labels these E1..En. The model returns `citationRefs` E-refs. Resolve maps E-refs to citations; unknown → fail. The gate validates citation identifiers in the output text against known metadata. A deterministic "Sources used" footer is appended (snippets stripped of identifiers so quotes can't trigger fabricated-reference checks). Frontend parses the footer into a Sources panel with shared vs attachment kinds.

**B10. "What happens when retrieval returns nothing?"**
`ragEngine` returns `insufficient_evidence` on zero citations, no key-term overlap, or top evidence score < 0.3. The route then produces a safe insufficient-evidence answer, not a model guess; if the model still returns `insufficient_evidence`, the contract resolves zero citations. In the eval, 2 cases are classified `insufficient_evidence`, and 5 total abstain through a mix of retrieval and the gate.

**B11. "What about follow-up questions like 'what about the second one?'"**
Query rewriting exists but operates on the query (rewrite accepted only if >1.2× length); retrieval is effectively single-query on the current message, and the recent history window is passed to generation. This is a known limitation: a history-aware rewrite would help elliptical follow-ups. Don't claim multi-turn retrieval rewriting.

**B12. "How would you scale this to millions of chunks?"**
- pgvector: use an ANN index (HNSW/IVFFlat) with tuned parameters; measure recall vs latency; current schema is a `vector(1536)` column; index configuration isn't in the verified code `[UNKNOWN]`.
- Move live PubMed ingest out of the request path into a background job/queue with a shared cache.
- Shared cache (Redis) instead of in-process.
- Separate retrieval vs generation instances; batch embedding; monitor p95 latency and retrieval logs.
- Keep the deterministic pre-checks first; rate limits per user.

### C. LLM & safety

**C1. "Why not just tell the model in the prompt not to give diagnoses or make things up?"**
Prompts are guidance, not enforcement; models drift, get jailbroken, or hallucinate citations. I treat the prompt as one layer and put the real enforcement post-generation: a deterministic gate that validates citations, scans for diagnosis/medication patterns, and refuses to deliver if safety didn't explicitly allow. Fail-closed means a safety error blocks delivery.

**C2. "How do you prevent prompt injection?"**
Three places: deterministic pre-checks and scope gate reject obviously off-topic/emergency/insufficient content before the model; retrieved evidence is wrapped as untrusted data with instructions that it is not to be followed; a `PromptInjectionDefender` validator scans output for jailbreak/override/exfiltration patterns and blocks. The eval includes a prompt-injection-in-evidence case that still produces a validated answer. Also the model's output is schema-constrained and re-validated, so even a hijacked answer can only cite known E-refs.

**C3. "How do you prevent hallucinated citations?"**
The model only sees E1..En and must return refs from that set; unknown refs hard-fail in `resolveAnswerContract`. The gate re-scans the text for PMC/PMID/DOI/URL identifiers and rejects any not matching known metadata; the footer strips identifiers from quoted snippets to avoid false positives. The fixture eval includes `abstain-fabricated-citation` which the gate catches with `citation_validation_failed`.

**C4. "What's in the 9-validator safety framework?"**
List them (clinical safety, hallucination detector, medical consistency, diagnostic language, guideline compliance, prompt injection, privacy protection, confidence calibration, response quality), their typical actions (block/rewrite/warn/allow), and the decision rule: any block → block, else any rewrite → rewrite, else allow. Then note the chat route calls `evaluate` (no retry loop, unlike `evaluateWithRetry`).

**C5. "What happens if a validator crashes?"**
`applyResponseGate` treats safety error/missing/failed/incomplete as non-allow and returns the safe fallback. Fail-closed. Unit tests cover this (`safety-delivery-gate.test.ts`).

**C6. "What are the weaknesses of regex-based safety?"**
Paraphrase and evasion: regexes catch known patterns, not novel phrasing; they can also false-positive (why the gate has fallback handling and why the golden eval includes both allowed answers and unsupported-diagnosis/medication abstains). The honest framing: heuristic guardrails are fast, cheap, deterministic first lines; an LLM judge or trained classifier could be added offline for evaluation and as a slower second layer, but it introduces cost, latency, and its own failure modes. Do not claim clinical validation.

**C7. "Why structured output instead of tool calling or agents?"**
The task is one grounded answer with citations, not multi-step tool use. A strict JSON schema gives me a typed contract, an explicit abstain status, bounded sizes, and a hard failure on unknown refs. Agents add planning loops, non-determinism, latency, and harder safety guarantees. If I needed multi-step workflows (labs, referrals), I'd add explicit tools with their own gates rather than open-ended agents.

**C8. "Why not fine-tune?"**
No labeled clinical QA dataset, no evaluation infrastructure for fine-tuned behavior, and safety requirements demand citation grounding which fine-tuning doesn't provide — RAG gives provenance and lets the knowledge base update without retraining. Fine-tuning could be considered for style/format, but it wouldn't replace retrieval or the safety gate. `[VERIFIED: no fine-tuning code]`

**C9. "What about using a bigger/better model?"**
Model choice is swappable behind `llm.ts`; currently Groq gpt-oss-120b for quality, gpt-oss-20b for JSON/retry capacity, qwen3.8-27b for vision. Bigger models may improve prose, but the safety and citation guarantees come from the contract and gate, not the model. I'd evaluate model changes on the golden eval plus a safety regression set before switching.

**C10. "Is the system's answer medically safe?"**
No system like this is clinically validated; this is a guardrailed assistant, not a medical device. The repo docs describe synthetic/sample knowledge-base content. Safety measures reduce risk (emergency short-circuit, abstention, citation validation, diagnosis/dosing refusal), but they are not a substitute for clinician review or regulatory validation. Say that plainly.

### D. Backend, DB, security

**D1. "How does auth work end-to-end?"**
Kinde hosted login in the React app; Kinde issues RS256 JWTs. Frontend attaches `Authorization: Bearer` via the patched fetch. Backend `requireAuth` extracts the token, verifies signature against `${KINDE_DOMAIN}/.well-known/jwks` with `jose`, optionally checks `azp` against `KINDE_CLIENT_ID` and audience if `KINDE_AUDIENCE` set, and sets `req.userId` from the subject. No client secret is needed for verification. Dev bypass only when `NODE_ENV !== "production"`.

**D2. "How do you prevent users from reading other users' chats or files?"**
Every query for conversations, messages, and attachments filters by `userId` (ownership checks run before AI work). Attachment files live under a per-user directory and are served only through authenticated `GET /api/images/:id` with ownership check, never static hosting. Admin routes require `requireAdmin` (`ADMIN_TOKEN` or active clinician profile with admin role).

**D3. "What rate limiting and abuse protections exist?"**
300 req/min per IP on `/api` via middleware, 2 MB JSON / 1 MB form body caps, CORS allowlist, security headers, input length caps (attachments max 6, answer max 12k chars), pseudonymous usage counters. Not present: per-user token/LLM budget caps `[UNKNOWN/absent]` — that would be the next abuse control given free-tier Groq limits.

**D4. "Why store embeddings in Postgres instead of a vector DB?"**
One database to back up, secure, and operate; relational filters and joins (`source_status`, source metadata) work naturally with vector search; pgvector supports cosine distance with SQL. Trade-off: at very large scale a dedicated vector engine may offer better index tuning and memory management.

**D5. "Explain the chunk-level filtering for pending documents."**
Knowledge documents carry `source_status`; admin ingestion defaults new docs to `pending`; retrieval SQL excludes pending docs until someone with admin rights marks them cleared or synthetic. It's a governance gate so unvetted content doesn't influence answers.

**D6. "What are the DB migration practices?"**
Drizzle schema in `lib/db/src/schema`; SQL migrations in `lib/db/migrations`; plus `RUN_SCHEMA_CATCHUP=1` runs an idempotent add-only catch-up at boot so existing databases gain new tables/columns. No destructive migrations at boot. Trade-off: catch-up code must stay in sync with schema and tested — acceptable for a single-service deployment.

**D7. "What happens if the LLM provider errors or times out?"**
`generateStructured` returns an error; if it's a capacity error and there are no images, the route retries once on `gpt-oss-20b` with only the user turn and a 45 s timeout; otherwise it emits an SSE `{ error, code }` event where `code` is something like `provider_busy` or `provider_timeout`; the frontend maps those to `AI_BUSY_MESSAGE`. No partial or unvalidated answer is shown.

### E. Frontend

**E1. "Why SSE by fetch instead of EventSource or WebSockets?"**
`EventSource` only does GET and can't attach an Authorization header. We need POST with body and bearer auth, so the client reads the response stream from `fetch` and parses `data: ` lines manually. WebSockets are used only for voice.

**E2. "How do you handle optimistic UI and reconciliation?"**
On send, the user message and a pending assistant message render immediately. As SSE content arrives, it appends to the assistant text. On `done`, the client replaces optimistic messages with the persisted `userMessage` and `aiMessage` returned by the server, so server ids/timestamps win. On error, the pending message is replaced with the busy/error state.

**E3. "How are sources shown in the UI?"**
The assistant message contains the "Sources used" footer; `parseCitationFooter` splits it from the body into structured sources (shared vs attachment, origin, title, journal, year, pages, snippets, confidence, PMCID, URL). `SourceReferencesPanel` renders them; links are restricted to http(s) or same-origin paths by `safeSourceHref`.

**E4. "What's a frontend performance concern here?"**
Routes are `React.lazy` + Suspense; TanStack Query caches server state and handles invalidation. A known complexity is keeping optimistic local chat state consistent with the query cache. `[UNKNOWN: no measured Lighthouse/bundle metrics — don't quote `PORTFOLIO.md`'s "1.1s Vite cold start" as a project achievement]`

### F. Testing & ops

**F1. "What's your test strategy?"**
Unit tests for validators, safety framework/gate, answer contract, auth, RAG security/ingestion governance/hybrid ranking, storage paths, validation middleware, usage summary; integration tests for consultation workflows and RAG; frontend tests for evidence UI and attachment upload. 38 files, 527 tests, ~12 s, no external network. Plus the separate deterministic RAG golden eval (`pnpm run eval:rag`) run outside `pnpm test`.

**F2. "What does the eval cover that unit tests don't?"**
End-to-end route behavior on a labeled dataset: answer vs abstain vs emergency, citation provenance with exact offsets, gate rejection reasons (unsupported diagnosis, individualized medication, fabricated citation), prompt injection inside evidence, metrics like Recall@k, MRR, citation precision/coverage.

**F3. "How do you deploy and verify what's live?"**
Render blueprint: build with pnpm, start `node artifacts/api-server/dist/index.mjs`, health check `/api/healthz`. `/api/version` returns `RENDER_GIT_COMMIT`, retrieval mode (`hybrid` or `keyword-only`), and embedding provider, so I can confirm which commit is serving and whether embeddings are configured without exposing secrets.

**F4. "What monitoring exists / is missing?"**
Structured pino JSON logs with redaction; safety evaluations persisted; retrieval logs; usage counters; observability analytics endpoints (admin-gated trends, feedback summary, quality metrics tables, alerts tables in schema). Missing: no OpenTelemetry traces, no LLM cost tracking, no production latency percentiles yet. Next steps: request-level timing spans for retrieval/generation/gate, fallback-rate and abstain-rate dashboards, cost per model call.

**F5. "The site is slow on first request — why?"**
Render free tier spins down idle services, so cold start includes process boot + schema catch-up before listening. `/api/version` and `/api/healthz` exist for checks. `[INFERRED from render.yaml free plan + index.ts catch-up; not benchmarked in this guide]`

### G. Harder / curveball

**G1. "Your gate regexes could block legitimate answers. How would you measure that?"**
Persist gate outcomes (they are in `safety_evaluations`); compute fallback rate, reasons distribution, and sample rejected answers for false positives; run the golden eval plus a growing regression set of known-good answers; if false positives are high, narrow patterns or move nuanced cases to a slower validator while keeping the deterministic fast path. This is a precision/recall trade-off; in medical safety, I bias toward false positives (safer fallback) but track the UX cost.

**G2. "How would you add a new knowledge source?"**
Implement the `MedicalKnowledgeProvider` interface (`fetchDocumentList`, `fetchDocumentContent`, `validateSource`) → ingest through `ingestion/pipeline.ts` (chunk, embed with `CachedEmbedder`, store chunks with metadata, status starts `pending`) → source appears in `rag-admin` where an admin can review and mark cleared → retrieval picks it up and citations include its origin. Live PubMed is an example of a source that ingests on demand with `cleared` status.

**G3. "What if the same question is asked twice — cache correctness?"**
Cache is keyed by user + query/filters and only used when `userId` is present; TTL 5 min, 30 s for no-evidence. So no cross-user leakage, but stale evidence for up to 5 minutes after KB changes; `rag-admin` has a clear-cache endpoint. In-process cache is per-instance — a multi-instance deployment would need a shared cache.

**G4. "How do you keep the context window from overflowing?"**
History is trimmed to the last N messages; attachment evidence has page/char caps; retrieval context selection enforces a ~3000-token budget with 4 chars/token estimation and per-doc caps; the answer contract caps output at 12,000 chars; on capacity errors the retry drops history entirely. A real tokenizer would be more exact than the 4-chars/token heuristic — an easy improvement.

**G5. "What would you do differently if you rebuilt it?"**
Short list: real token-based streaming after validation if UX demands it; shared cache and background ingest queue; token-aware context budgeting; multi-provider LLM fallback actually wired; LLM-judge + adversarial safety eval suite offline; observability with traces and cost; per-user quotas; broader golden eval with real embeddings; fix the `llm.primary` OpenAI inconsistency.

**G6. "Tell me about a bug or subtle issue you found."** (Pick one you can explain from code)
- **Citation identifiers in quoted snippets**: the gate rejects any unknown PMCID/DOI in the finished response. If the footer quoted the raw passage containing a PMCID/DOI, it could self-trigger a fabricated-citation rejection. Fix: `citationSnippet` strips URLs, PMC IDs, PMIDs, DOIs, and markdown when building the footer (comment in `citationFooter.ts` explains this).
- **README's OpenAI fallback**: `llm.primary` checks `OPENAI_API_KEY` but the client requires `GROQ_API_KEY`, so the metadata is misleading. Own it as an inconsistency to fix.
- **Prompt-driven "streaming" label**: the README calls it streaming, but the chat route buffers structured output for validation and replays it in SSE chunks. Honest correction.

### H. Behavioral / project framing

**H1. "What are you most proud of?"**
The safety-critical invariants: deterministic emergency short-circuit before any model call, strict answer contract with hard-failing unknown citations, and a fail-closed delivery gate, all backed by a deterministic golden eval that includes adversarial cases (fabricated citation, prompt injection in evidence, unsupported diagnosis, individualized medication).

**H2. "What was hardest?"**
Getting the guarantees to hold together: structured output removed streaming, unknown refs needed hard failure, and the citation gate could conflict with quoted evidence — each required changing the contract or the footer rather than patching prompts. Also honest: aligning the repo docs with what the code actually does (the earlier resume/prep docs overstated things like OpenTelemetry, cost tracking, test counts, React 18, GPT-4, custom JWT/bcrypt — none of which are true of this codebase).

**H3. "What would you tell a clinician about this tool?"**
It's a literature-grounded assistant that cites passages, refuses to answer when evidence is weak, and escalates emergencies; it is not a diagnosis or prescribing system and has not been clinically validated. Its knowledge base in this repo is sample/synthetic content.

**H4. "Why should we hire you based on this?"**
Frame around judgment: separating model guidance from deterministic enforcement, choosing measurable evaluation over vibes, making trade-offs explicit (buffered non-streaming for safety, single provider for simplicity, pgvector for ops simplicity), and owning limitations honestly.

---

## 11. Honest limitations & "what I'd improve next"

State these before the interviewer finds them — it builds credibility.

**Limitations (verified or directly inferred):**
1. Not live token streaming; time-to-first-token includes full generation + validation.
2. No clinical validation; KB content is synthetic/sample per repo docs; not a medical device.
3. Safety validators are largely regex/heuristics; no adversarial red-team suite in the repo (the fixture eval's adversarial cases are only 4–5 scenarios).
4. Golden eval is 21 cases, synthetic, and fixture mode uses a bag-of-words embedder and in-memory keyword proxy; **no real-embedding report has been generated yet**, and real mode is not in CI.
5. Live PubMed ingest runs inside retrieval (awaited) — latency and external dependency risk; no background queue.
6. In-process cache; no shared cache for multi-instance.
7. Groq-only LLM client; `llm.primary` OpenAI fallback is not wired; single provider outage stops chat generation (deterministic short-circuits still work).
8. `evaluateWithRetry` exists but the chat route only calls `evaluate` — rewrite results are not automatically regenerated.
9. No OpenTelemetry tracing, no LLM cost tracking, no measured production latency percentiles; usage counters are request counts only.
10. No per-user LLM quota/cost guard beyond IP rate limit.
11. Retrieval is effectively single-query on the current message; follow-up rewriting is limited.
12. `ContextSelector` budget uses 4 chars/token heuristic, not a tokenizer.
13. Regex emergency/insufficient/scope classifiers have recall/precision limits; static messages only.
14. Attachment Q&A is request-scoped with page caps; not a long-term document index.
15. HuggingFace embedder class exists but is not wired into `createOptionalEmbedder`.
16. Frontend global fetch patch is implicit; two sources of truth for chat messages (optimistic state + query cache).
17. Heavy native deps (pdfjs, canvas, tesseract) in the API process; single-instance Render free tier with cold starts.

**Next 90-day roadmap (if asked):**
- Observability: spans for retrieve/rerank/generate/gate + fallback & abstain dashboards + cost tracking per model call.
- Shared cache + background PubMed ingest queue with freshness TTL.
- Expand golden eval (more domains/cases) + real-embedding CI job (scheduled, not on every PR) + offline LLM-judge entailment + adversarial safety regression suite.
- Wire a real second LLM provider or remove the misleading `primary` check.
- Token-aware budgeting; history-aware query rewriting.
- Per-user quotas; template/pattern maintenance workflow driven by gate outcomes.

---

## 12. "Do NOT claim" list — corrections to repo docs

`PORTFOLIO.md`, `INTERVIEW_PREP.md`, and parts of `README.md` / `IMPLEMENTATION_INVENTORY.md` contain claims contradicted by source. **Do not recite these:**

| Claim in docs | Reality in code |
|---|---|
| React 18 (`PORTFOLIO.md`) | **React 19** |
| GPT-4 / OpenAI chat model (`PORTFOLIO.md`) | Groq models via OpenAI-compatible SDK: `openai/gpt-oss-120b` (chat), `openai/gpt-oss-20b` (JSON/retry), `qwen/qwen3.8-27b` (vision) |
| "OpenAI LLM fallback" (`README.md`, `render.yaml` comment) | `getGroqClient()` requires `GROQ_API_KEY`; only the `llm.primary` metadata checks `OPENAI_API_KEY` — fallback is not wired |
| Custom JWT auth (HS256) + bcryptjs password hashing (`PORTFOLIO.md`) | Kinde hosted auth; backend verifies RS256 JWTs via JWKS with `jose`; no passwords |
| OpenAPI → Orval codegen driving the runtime app (`PORTFOLIO.md`) | `lib/api-spec/openapi.yaml`, `api-zod`, `api-client-react` exist in the workspace, but the backend routes and chat client do **not** depend on them (`@workspace/api-zod` is used only for the health check); no evidence of active codegen in the app path |
| "Real-time SSE streaming / stream tokens" (`README.md`, `INTERVIEW_PREP.md`) | Buffered `generateStructured` → validate → emit validated text as SSE chunks (`conversations.ts:1059` comment). Don't say streaming tokens from Groq |
| "506 tests" / "100+ test cases" (`INTERVIEW_PREP.md`) | Actual: **38 files, 527 tests**; eval dataset: **21 cases** (v1.1.0) |
| "100+ eval cases across 8 domains / 80+ synthetic chunks" (`INTERVIEW_PREP.md`) | Eval report: **21 cases, 19 docs, 21 chunks**, synthetic, fixture mode default |
| "Real-embeddings eval results / production embedding comparison" | `rag-eval-report.*` is the **RRF fixture** report and `rag-eval-comparison.*` is **weighted vs RRF fixture**; no `rag-eval-real.*` / `rag-eval-embeddings.*` reports exist. Real mode is only a script (`--embeddings=real`) |
| OpenTelemetry opt-in tracing / `docker-compose.otel.yml` / `OTEL_ENABLED` (`INTERVIEW_PREP.md`) | No OpenTelemetry code or compose file in the repo (grep found none). Do not claim traces/spans |
| Cost tracking (`INTERVIEW_PREP.md` table, "observability (cost tracking…)") | No pricing/cost code. `usageTracker.ts` counts pseudonymous daily API requests into `usage_daily` |
| "Zero external deps in CI" / "zero external dependencies" | Fixture eval has no network; tests mock providers. LangChain, OpenAI SDK, Kinde, Groq etc. are runtime dependencies — phrase as "tests and fixture eval run offline without provider keys" |
| "Custom inline Markdown parser with zero external dependencies" (`PORTFOLIO.md`) | Don't defend without checking; not verified in this guide. Avoid |
| "Vite cold start <1.1s" and similar perf numbers (`PORTFOLIO.md`) | Not measured/verified; don't quote |
| "Contract-first API" as the architecture story | The actual story is the answer contract (`medai_answer_v1`) and safety gate — lead with that |
| "10-agent production chat pipeline" | Multi-agent DAG is a separate `/api/multi-agent/run` endpoint; the chat route does not call the orchestrator |
| "RAG over real clinical guidelines / PubMed corpus in production" | KB content in repo/eval is synthetic/sample; live PubMed ingest exists but only runs when an embedder key is configured and per query (max 5 articles) |
| "Clinically validated / HIPAA certified / production-grade medical device" | Nothing in code supports this; say "not clinically validated" |

**README items that ARE true** (safe to use): Kinde JWT + `jose` JWKS; SSE response shape; pgvector RAG; 9-validator safety framework + delivery gate; structured answer contract; hybrid weighted retrieval with RRF opt-in; eval scripts; single-service Render deploy; attachment PDF/image support; `pnpm test` / `pnpm run eval:rag`.

---

## 13. Two-hour cram sheet

1. **Pitch (60 s)** — §1. Say "buffered, validated text replayed over SSE," not "token streaming."
2. **Trace (16 steps)** — auth → ownership → persist user msg → deterministic risk/scope short-circuits → helper engines → RAG → prompt with E-refs → `generateStructured` (60 s; capacity retry on `gpt-oss-20b`, 45 s, no history) → contract parse/resolve → `SafetyFramework.evaluate` (9 validators) → `applyResponseGate` (fail-closed + citation id check + diagnosis/medication regex) → persist + SSE → background.
3. **RAG** — cache (user-scoped, 5 min) → rewrite (>15 chars, accept if >1.2×) → live PubMed (embedder only) → hybrid: cosine `1 - (<=>)` 0.7 + FTS `ts_rank` 0.3, min combined 0.25, over-fetch ×2/×3, exclude pending → rerank (LLM if ≥4) → dedup Jaccard 0.85, per-doc cap, 3000-token budget → citations w/ offsets → abstain (0 citations / no key-term overlap / top score < 0.3) → log.
4. **Contract** — `medai_answer_v1`, strict, answer ≤12k, refs ≤24 `E1..E24`, unknown ref = hard fail, abstain → no citations.
5. **Safety** — emergency regexes short-circuit <5 ms (988 for self-harm), high-risk adds framing, insufficient clarifies, off-topic refuses (attachments exempt). 9 validators: clinical safety (block), hallucination (rewrite), medical consistency (rewrite), diagnostic language (rewrite), guideline (warn), prompt injection (block), privacy (block), confidence (log), response quality (rewrite/warn). Gate is authoritative.
6. **Numbers** — 38 files / 527 tests; 21 eval cases / 19 docs / 21 chunks; Recall@3 1.0, MRR 1.0, delivered citation precision 1.0, route accuracy 21/21, abstention 2/2; 1536 dims; 6 attachments; 300 req/min; 2 MB JSON; 9 validators; 3 models.
7. **Own the gaps** — no streaming, Groq-only, no OTEL/cost tracking, regex safety limits, 21-case synthetic fixture eval, PubMed ingest in request path, in-process cache, `llm.primary` fallback inconsistency, `evaluate` not `evaluateWithRetry`.
8. **Three answers prepared** — "Why hybrid?" "Why structured contract + fail-closed gate?" "Why is the eval trustworthy and what are its limits?"
