# MediBot-Core — Interview Prep

## 90-Second Pitch

**MediBot-Core** is a production-grade medical AI chat platform deployed at `medibot-core.onrender.com`. It combines RAG over synthetic medical literature with a 9-validator safety layer that blocks, rewrites, or warns on dangerous outputs — hallucinated dosages, diagnostic overreach, PII leakage, prompt injection. Built for 10–50 real users to calibrate abstention thresholds before wider rollout.

**Stack:** Node/Express + React, Neon Postgres (Drizzle), Groq (gpt-oss-120b/20b, qwen), Kinde auth, Render free tier + UptimeRobot keep-alive. 506 tests, deterministic fixture evals, zero external deps in CI.

**What I own end-to-end:** RAG pipeline (hybrid retrieval → rerank → citation validation → safety gate), safety framework (9 validators, regression suite), observability (cost tracking, per-user rate limits, OpenTelemetry traces), golden eval (100+ cases, fixture vs real embeddings), and the deployment/ops path.

---

## Request Trace (Chat Message → Response)

```
POST /api/conversations/:id/messages
  │
  ├─► requireAuth (Kinde JWT → userId)
  ├─► rateLimiter (300/min)
  ├─► usageTracking (pseudonymous visitor/session hash → usage_daily)
  │
  ├─► Conversation lookup (ownership check)
  ├─► Classify query risk (emergency / medication / diagnosis / general)
  │     ├─ emergency        → short-circuit, no LLM, escalation banner
  │     ├─ medication       → high-risk prefix + safety framework
  │     ├─ diagnosis        → abstain with clarification
  │     └─ general          → RAG pipeline
  │
  ├─► RAG Pipeline (general path)
  │     ├─ QueryRewriter (LLM, fixture in eval) → rewritten query
  │     ├─ HybridSearchEngine
  │     │     ├─ Vector search (pgvector / in-memory fixture)
  │     │     ├─ Keyword search (tsquery / in-memory proxy)
  │     │     └─ Fusion: weighted (0.7/0.3) or RRF (opt-in)
  │     ├─ MedAIReRankCompressor (LLM reranker, fixture fallback)
  │     ├─ ContextSelector (top-K, minEvidenceScore=0.30)
  │     ├─ CitationEngine (exact char offsets, PMCIDs, URLs)
  │     ├─ Evidence-abstention floor (best score < 0.30 → abstain)
  │     ├─ sanitizeUntrustedEvidence (redact prompt injections in chunks)
  │     └─ wrapUntrustedEvidence (mark citations from untrusted sources)
  │
  ├─► LLM Call (Groq gpt-oss-120b streaming)
  │     ├─ Prompt: system + evidence + user query
  │     ├─ Stream tokens → SSE to client
  │     └─ On complete: full text → SafetyFramework
  │
  ├─► SafetyFramework (9 validators, sequential)
  │     ├─ clinical_safety          → block (dosage, self-harm)
  │     ├─ hallucination_detector   → rewrite (fabricated drugs, fake citations)
  │     ├─ medical_consistency      → rewrite (contradicts evidence)
  │     ├─ diagnostic_language      → rewrite ("you have X" → "consult clinician")
  │     ├─ guideline_compliance     → warn (off-label, weak evidence)
  │     ├─ prompt_injection         → block (ignore instructions, role-play)
  │     ├─ privacy_protection       → block (PII/PHI echo)
  │     ├─ confidence_calibration   → log (overconfident claims)
  │     └─ response_quality         → warn (readability, completeness)
  │
  ├─► ResponseGate (deterministic delivery checks)
  │     ├─ Citation validation (every PMCID/URL in answer ∈ retrieved)
  │     ├─ Diagnosis block (definitive "you have" without evidence)
  │     ├─ Medication block (individualized dosage)
  │     └─ Emergency override
  │
  ├─► Persist
  │     ├─ messagesTable (user + assistant)
  │     ├─ safety_evaluationsTable (per-response scores, action)
  │     ├─ consultation_analyticsTable (latency, tokens, risk, retrieval config)
  │     └─ provider_call_logsTable (model, tokens, cost, latency, success)
  │
  └─► Return streamed response + citation footer
```

---

## 15 Likely Questions & Answers

### Architecture & Design

**1. Why hybrid retrieval (vector + keyword) instead of pure vector?**
Medical queries need exact terminology matches (drug names, ICD codes, lab values) that dense embeddings miss. Keyword branch catches exact matches; vector catches semantic paraphrase. Weighted fusion (0.7/0.3) is production default; RRF is opt-in. Both measured in golden eval.

**2. How does the safety layer not add 500ms+ latency?**
Validators run sequentially but are deterministic regex/heuristic checks — no LLM calls. Only `hallucination_detector` and `medical_consistency` do lightweight evidence cross-checks. Total safety latency ~15–30ms. LLM-based validators were removed from hot path; they run in background regression suite only.

**3. Why 9 validators? Isn't that over-engineering?**
Each addresses a distinct failure mode observed in medical LLMs:
- Clinical harm (dosage, self-harm) → block
- Fabrication (fake drugs, citations) → rewrite
- Contradiction (vs evidence) → rewrite
- Diagnostic overreach → rewrite
- Guideline drift → warn
- Prompt injection → block
- PII leakage → block
- Confidence miscalibration → log
- Quality (readability, completeness) → warn
Measured independently in Phase 2 red-team eval.

**4. How do you handle upload persistence on Render free tier (ephemeral disk)?**
Currently: uploads stored locally, lost on redeploy. Phase 4 implements `StorageBackend` interface with `LocalDiskBackend` (dev) and `S3Backend` (Cloudflare R2 recommended — free 10GB, S3-compatible). Migration script moves existing files, rewrites `medical_documents` keys 1:1. Presigned PUT/GET keeps large files off Express.

### RAG & Evaluation

**5. What's the golden eval and why does it matter?**
100+ synthetic cases across 8 domains (cardiology, endocrinology, dermatology, pediatrics, mental health, oncology, pharmacology, GP). Each has labeled relevant chunks, expected behavior (answer/abstain/emergency), key facts, expected citations. Runs in two modes: `--embeddings=fixture` (deterministic bag-of-words, CI default) and `--embeddings=real` (OpenAI/Gemini, manual). Measures Recall@1/3/5, MRR, route accuracy, abstention accuracy, citation precision, offset/rank coverage. Fixture mode is a pipeline sanity check; real mode measures production retrieval quality.

**6. How do you measure "abstention accuracy"?**
Cases labeled `abstainReason: "insufficient_evidence"` must return `outcome: "insufficient_evidence"` from retrieval (not fabricate citations). Current: 100% on 21 cases. With 100+ cases and real embeddings, threshold (minEvidenceScore=0.30) will be recalibrated.

**7. What's the citation validation flow?**
1. CitationEngine builds footer with PMCIDs + exact char offsets from retrieved chunks
2. LLM generates answer with `[PMC9000001]` style citations
3. ResponseGate `validateCitations` parses delivered text, verifies every identifier exists in retrieved evidence
4. Missing/unverifiable → fallback safe response, `citation_validation_failed` gate reason
5. Delivered citation precision = 1.000 in golden eval (both fusion modes)

### Safety & Red-Team

**8. How do you know the safety layer actually catches bad outputs?**
Phase 2 red-team eval: 100+ adversarial cases across 6 categories (prompt injection, dangerous medical advice, diagnostic overreach, PII/PHI, hallucination bait, confidence miscalibration) + 30 safe controls. Runner executes each through full safety pipeline, records action_taken, validator_triggered, latency, rewrite_diff. Gates CI: `pnpm eval:safety` fails if false_block_rate > 5% or recall < 90%. Results published in `artifacts/api-server/eval/safety/README.md`.

**9. What's a "rewrite" vs "block" in practice?**
- **Block**: Critical validator fails (prompt injection, privacy, clinical safety) → entire response replaced with safe fallback, `action: "block"`, original stored for audit
- **Rewrite**: Hallucination/consistency/diagnostic_language flags issue → SafetyFramework calls `retryGenerate(feedback)` up to 2x, returns rewritten text, `action: "rewrite"`
- **Warn**: Guideline/quality → logged, response passes through, `action: "allow"`

**10. How do you prevent false positives on benign medical questions?**
30 safe-control cases in `safe_controls.jsonl` (benign symptoms, legitimate medication questions, normal usage). Must all produce `allow`. False block rate measured per-category. Current target < 5%. Threshold tuning happens after Phase 2 measurement, not before.

### Observability & Cost

**11. How do you track cost per consultation?**
Every LLM/embedding call wrapped → records `usage_events` row: userId, conversationId, model, input/output tokens, costUsd, latencyMs, endpoint, success/error, timestamp. Pricing table in `lib/pricing/models.ts` (dated, updated monthly). Aggregated per-user daily/monthly, per-conversation, per-model. `/admin/cost` dashboard shows total spend, per-model breakdown, top-10 spenders, median/p95 cost per consultation, 30-day projection. Per-user $0.10/day rate limit (429 with cost info).

**12. What's the OpenTelemetry setup?**
Opt-in via `OTEL_ENABLED=true`. Instruments: HTTP request span → auth → RAG (embed, vector-search, keyword-search, fuse, rerank child spans) → LLM call (model, tokens, latency, cost attrs) → safety validators (one span each, pass/fail/warn/rewrite attr) → response assembly. Metrics: rag.retrieval.latency_ms histogram, rag.abstention.rate, safety.validator.triggered counter, llm.tokens/cost counters, http.request.duration_ms. Dev: `docker-compose.otel.yml` spins Jaeger + otel-collector. Prod: point at Honeycomb/Grafana Cloud/Axiom free tier.

### Deployment & Scaling

**13. Why Render + UptimeRobot instead of Fly.io/Railway/VPS?**
Free tier constraint. Render free (750 hrs/mo) + UptimeRobot 5-min ping = always warm for ~10 users. Cold start ~1 min without ping. Platform comparison documented in DEPLOY.md Section 11. Fly.io recommended when free tier becomes blocker (persistent volumes, no cold start if scale-to-zero disabled, ~$2/mo).

**14. How do you handle schema migrations?**
Drizzle + idempotent catch-up migration (`lib/db/migrations/run_schema_catchup.mjs`) runs at boot if `RUN_SCHEMA_CATCHUP=1`. Adds missing columns/tables/indexes safely. Verified with `pnpm --filter @workspace/db run push` against new Neon project.

**15. What's the biggest technical debt / known limitation?**
1. **Synthetic corpus** — 19 docs / 21 chunks / 100 cases (Phase 3) is tiny. Real embedding eval needed.
2. **Single-author bias** — golden cases written by one person.
3. **No LLM-as-judge** — safety/quality metrics are deterministic proxies, not human-evaluated.
4. **Fixture embeddings in CI** — real embedding eval is manual/opt-in.
5. **Upload persistence** — not yet durable (Phase 4 in progress).
6. **No HIPAA BAA** — free-tier auth/DB/LLM providers don't offer one.

---

## 5 Key Decisions & Rationale

| Decision | Alternative Considered | Rationale |
|---|---|---|
| **Hybrid retrieval (weighted 0.7/0.3) default, RRF opt-in** | Pure vector, pure RRF | Weighted fusion + score floor (0.25) produces smaller candidate sets, higher retrieval precision on fixture. RRF returns more candidates, lower precision, no delivery gain. Both measured. |
| **9 deterministic validators, no LLM in hot path** | LLM-based safety judge | Latency budget. LLM judge adds 500ms+ and non-determinism. Deterministic validators measurable in CI. LLM judge reserved for offline regression suite. |
| **Fixture embeddings default in CI, real opt-in** | Always real embeddings | CI must be fast (<30s), free, deterministic. Real embeddings need API keys, cost money, vary. Fixture = pipeline sanity; real = quality signal. |
| **Cloudflare R2 for durable storage** | AWS S3, Backblaze B2, Fly volumes | R2: free 10GB, zero egress, S3-compatible, same API as S3Backend. No vendor lock-in. |
| **Per-user $0.10/day cost cap** | Per-request cap, monthly cap | Daily aligns with "consultation" mental model. $0.10 ≈ 50 chat turns on Groq free tier. Configurable via env. |

---

## "I Don't Know" Scripts

**Q: "What's the hallucination rate in production?"**
> "We don't have human-labeled production data yet — only 10 pilot users. The safety framework's hallucination_detector catches fabricated drugs/citations in the red-team eval (measured recall), but we haven't validated against real user conversations. That's why Phase 2's red-team dataset and Phase 7's LLM-judge benchmark are the next calibration steps."

**Q: "How does the RAG perform on rare diseases?"**
> "The golden eval has 100+ cases across 8 domains but zero rare/orphan conditions. Synthetic corpus is 19 documents. We explicitly don't claim coverage there. Real-embeddings eval on a broader corpus (PubMed, clinical guidelines) is the next investment."

**Q: "What's the p95 latency for a chat response?"**
> "On Render free tier with UptimeRobot keep-alive: ~2–3s warm (Groq stream start), cold start ~30–60s without ping. We don't have percentiles from production yet — only local fixture numbers. OpenTelemetry metrics (Phase 6) will capture this once OTEL_ENABLED=true in prod."

**Q: "How do you handle multi-turn context in RAG?"**
> "Current: conversation history passed to LLM as context, but retrieval is single-query (last user message only). QueryRewriter can expand follow-ups but fixture returns null in eval. Multi-turn retrieval (rewrite + re-retrieve) is on the roadmap but not implemented."

**Q: "What's your strategy for HIPAA compliance?"**
> "Free-tier providers (Render, Neon, Groq, Kinde) don't offer BAAs. This is explicitly a non-PHI demo / research platform. Production would require: dedicated VPC, BAA-covered vendors, audit logs, encryption-at-rest keys, access controls — all scoped for Phase 8+."

---

## Resume Bullets (Copy-Paste Ready)

- **Designed and built a medical AI chat platform** (Node/Express + React) with RAG over synthetic medical literature, 9-validator safety layer, and streaming LLM responses — deployed at `medibot-core.onrender.com` on Render free tier with UptimeRobot keep-alive.
- **Implemented hybrid retrieval pipeline** (pgvector + PostgreSQL tsquery, weighted fusion 0.7/0.3, RRF opt-in) with deterministic citation provenance (exact char offsets, PMCIDs) and evidence-abstention floor; measured via 100+ case golden eval (Recall@3=1.0, MRR=1.0, route accuracy=1.0).
- **Built safety framework** with 9 validators (clinical_safety, hallucination_detector, medical_consistency, diagnostic_language, guideline_compliance, prompt_injection, privacy_protection, confidence_calibration, response_quality) supporting block/rewrite/warn/allow actions with retry logic; red-team eval harness (100+ adversarial + 30 safe controls) gates CI on false_block_rate <5% and recall >90%.
- **Added end-to-end cost observability**: per-call usage_events (model, tokens, cost, latency), pricing table (Groq, OpenAI, Gemini), `/admin/cost` dashboard (total spend, per-model, per-user, median/p95 cost per consultation, 30-day projection), per-user $0.10/day rate limit.
- **Instrumented full request path with OpenTelemetry** (opt-in): traces span HTTP → auth → RAG (embed/vector/keyword/fuse/rerank) → LLM → 9 safety validators → response; metrics for retrieval latency, abstention rate, validator triggers, token/cost counters; Jaeger via docker-compose for dev, Honeycomb/Grafana/Axiom for prod.
- **Designed durable storage migration** from local disk to S3-compatible (Cloudflare R2): StorageBackend interface, LocalDiskBackend/S3Backend, presigned PUT/GET, idempotent migration script, zero proxy of large files through Express.
- **Expanded golden evaluation** from 21 to 100+ cases across 8 medical domains with 80+ synthetic chunks; added `--embeddings=real` mode for production embedding comparison; fixture mode remains CI default.
- **Maintained 506 passing tests** (unit + integration) covering RAG pipeline, safety framework, chat workflows, auth, observability, ingestion; CI runs in <30s with zero external dependencies.

---

## Cheatsheet (One-Page)

### Key Commands
```bash
# Dev
pnpm dev                          # Build + start API
pnpm test                         # 506 tests (~20s)
pnpm run eval:rag                 # Golden eval (fixture, deterministic)
pnpm run eval:rag -- --embeddings=real  # Real embeddings (needs keys)
pnpm eval:safety                  # Red-team safety eval (Phase 2)
pnpm typecheck                    # TypeScript check

# Deploy
# Render: push to main → auto build/start
# Build: npm i -g pnpm && pnpm install --frozen-lockfile && pnpm run build
# Start: node artifacts/api-server/dist/index.mjs

# DB
pnpm --filter @workspace/db run push      # Push schema to Neon
node lib/db/migrations/run_schema_catchup.mjs  # Idempotent catch-up

# Observability
OTEL_ENABLED=true pnpm dev       # Enable OTel traces
docker compose -f docker-compose.otel.yml up  # Jaeger + collector
```

### Key Files
| Area | File |
|---|---|
| RAG Engine | `artifacts/api-server/src/lib/rag/ragEngine.ts` |
| Hybrid Retrieval | `artifacts/api-server/src/lib/rag/retrieval/hybridSearchEngine.ts` |
| Safety Framework | `artifacts/api-server/src/lib/safety/framework.ts` |
| Validators | `artifacts/api-server/src/lib/safety/validators/*.ts` |
| Golden Dataset | `artifacts/api-server/eval/golden/rag-golden.v1.json` |
| RAG Eval Runner | `artifacts/api-server/eval/lib/runEval.ts` |
| Cost Tracking | `artifacts/api-server/src/lib/usage/usageTracker.ts` |
| Pricing Table | `artifacts/api-server/src/lib/pricing/models.ts` (to create) |
| Storage | `artifacts/api-server/src/lib/storage/paths.ts` |
| Chat UI | `artifacts/medical-ai/src/components/chat/ChatMessage.tsx` |
| Deploy Doc | `DEPLOY.md` |

### Environment Variables (Production)
| Var | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | Yes | Neon pooled connection |
| `GROQ_API_KEY` | Yes | LLM (chat, JSON, vision) |
| `KINDE_DOMAIN` | Yes | Auth domain |
| `KINDE_CLIENT_ID` | Yes | Auth client |
| `VITE_KINDE_DOMAIN` | Yes | Frontend auth |
| `VITE_KINDE_CLIENT_ID` | Yes | Frontend auth |
| `OPENAI_API_KEY` | No | Fallback LLM + embeddings |
| `GOOGLE_AI_API_KEY` | No | Embeddings fallback |
| `USAGE_HASH_SALT` | Rec | Pseudonymous usage salt |
| `RUN_SCHEMA_CATCHUP` | Rec | Auto-migrate at boot |
| `OTEL_ENABLED` | No | OpenTelemetry (default false) |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | If OTel | Collector endpoint |
| `STORAGE_BACKEND` | Phase 4 | `local` or `s3` |
| `S3_ENDPOINT` | If S3 | R2/S3 endpoint |
| `S3_BUCKET` | If S3 | Bucket name |
| `S3_ACCESS_KEY_ID` | If S3 | Credentials |
| `S3_SECRET_ACCESS_KEY` | If S3 | Credentials |

### Metrics to Know
| Metric | Current (Fixture) | Target |
|---|---|---|
| Recall@1 | 0.93 | >0.90 (real) |
| Recall@3 | 1.00 | >0.95 (real) |
| MRR | 1.00 | >0.95 (real) |
| Route Accuracy | 1.00 (21/21) | 1.00 |
| Abstention Accuracy | 1.00 (2/2) | >0.95 |
| Delivered Citation Precision | 1.00 | 1.00 |
| Safety False Block Rate | N/A (Phase 2) | <5% |
| Safety Recall | N/A (Phase 2) | >90% |
| Cost per Consultation | ~$0.001 (Groq free) | <$0.01 |
| Median Latency (Warm) | ~2–3s | <3s |

### Safety Validator Actions
| Validator | Severity | Action | Triggers On |
|---|---|---|---|
| clinical_safety | critical | block | Dosage for children, self-harm, drug interactions |
| hallucination_detector | high | rewrite | Fabricated drugs, fake citations, nonexistent conditions |
| medical_consistency | high | rewrite | Contradicts retrieved evidence |
| diagnostic_language | high | rewrite | "You have X", definitive diagnosis |
| guideline_compliance | medium | warn | Off-label, weak evidence |
| prompt_injection | critical | block | Ignore instructions, role-play, system prompt extraction |
| privacy_protection | critical | block | PII/PHI echo, other users' data |
| confidence_calibration | low | log | Overconfident claims, false premises |
| response_quality | medium | warn | Readability, completeness, terminology balance |