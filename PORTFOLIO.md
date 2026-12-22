# MedAI — Portfolio & Resume Materials

Ready-to-use project descriptions for resumes, portfolio cards, LinkedIn, and
interviews. Updated **2026-12-22** and aligned with the current working tree.

> **Verified numbers**
> - `pnpm test` → **38 test files, 527 Vitest tests passed**
> - `python -m pytest evals/python` → **67 Python tests passed**
> - Offline fixture RAG evaluation: **21 cases / 19 documents / 21 chunks**;
>   Recall@1 0.929, Recall@3 1.000, Recall@5 1.000, MRR 1.000, delivered
>   citation precision 1.000, route accuracy 21/21, abstention 2/2.
> - The live LLM-as-judge harness is implemented and tested with 67 hermetic
>   tests; a **real live judge report is pending credentials** (`MEDAI_API_TOKEN`
>   plus `OPENAI_API_KEY` or `GROQ_API_KEY`) and is not claimed below.

---

## Resume Project Entry (primary)

**MedAI — AI-Powered Healthcare Assistant**
**Domain:** HealthTech · **Duration:** Mar 2026 – Sep 2026
**Skills:** React 19, TypeScript, Node.js, Express 5, PostgreSQL, pgvector,
Drizzle ORM, Groq, Kinde, Vitest, Python (asyncio, httpx, Pydantic)
**Links:** [Live Demo](https://medai26.onrender.com) · [Presentation](INTERVIEW_GUIDE.pdf)

- **Architected a full-stack AI healthcare platform** with React 19, TypeScript,
  Express 5, PostgreSQL + pgvector, and Drizzle ORM, deployed as a single Node
  service serving both the API and the built React SPA.
- **Engineered a hybrid RAG pipeline** combining pgvector cosine search and
  PostgreSQL full-text search with LangChain chunking, reranking, SSE streaming,
  citation-identifier validation, evidence abstention, and a fail-closed
  9-validator safety framework + delivery gate that blocks unsafe or unverified
  answers.
- **Built a 10-agent DAG pipeline** and shipped streaming consultations, medical
  document intelligence (OCR, labs, medications, reports), health dashboards,
  voice sessions, an auth-gated clinician portal (Kinde + RBAC), and observability
  tooling.
- **Validated the platform with 527 Vitest tests across 38 files** and a
  deterministic 21-case RAG golden evaluation (fixture mode: **1.000 Recall@3**,
  **1.000 MRR**, **1.000 delivered citation precision**, 21/21 route accuracy,
  2/2 abstention).
- **Added a standalone Python LLM-as-judge evaluation harness** (`evals/python`)
  that calls the live API in chat/query/retrieve modes, scores six quality and
  safety metrics with structured-output OpenAI/Groq judges, enforces deterministic
  citation and emergency hard checks, and produces JSON/Markdown reports with
  bootstrap confidence intervals, optional inter-judge agreement, and baseline
  diffs (42-case extended dataset, 67 hermetic tests).

---

## Compact Resume Version (3 bullets)

- **Architected MedAI**, a full-stack AI healthcare platform (React 19,
  TypeScript, Express 5, PostgreSQL + pgvector, Drizzle ORM, Groq, Kinde)
  deployed as a single production service.
- **Engineered hybrid RAG and safety-critical delivery**: pgvector + full-text
  retrieval, LangChain chunking, SSE streaming, citation validation, evidence
  abstention, a fail-closed 9-validator safety framework, and a 10-agent DAG
  pipeline; validated with **527 Vitest tests across 38 files** and a 21-case
  RAG evaluation reaching **1.000 Recall@3 / MRR** in fixture mode.
- **Built a Python LLM-as-judge evaluation harness** with six judge metrics,
  deterministic hallucinated-citation and emergency-escalation hard checks,
  bootstrap CIs, second-judge agreement, baseline diffs, and JSON/Markdown
  reporting across a 42-case synthetic dataset.

---

## Portfolio Description

### Short Version (280 chars)

> MedAI is an AI healthcare platform with hybrid pgvector RAG, streamed
> consultations, medical document intelligence, a 9-validator safety gate, a
> 10-agent pipeline, and a Python LLM-as-judge evaluation harness. Built with
> React 19, Express 5, PostgreSQL, Groq, and Kinde.

### Medium Version (Portfolio site card, ~100 words)

> I built MedAI end-to-end: a React 19 + TypeScript frontend and an Express 5 +
> PostgreSQL/pgvector backend deployed as one Node service. The core is a hybrid
> RAG answer pipeline with LangChain chunking, SSE streaming, citation validation,
> evidence abstention, and a fail-closed 9-validator safety framework. The
> product also includes medical document intelligence, a 10-agent DAG pipeline,
> voice sessions, and an auth-gated clinician portal using Kinde. I validated it
> with 527 Vitest tests across 38 files, a 21-case RAG golden evaluation, and a
> standalone Python LLM-as-judge harness with baseline diffs and bootstrap CIs.

### Long Version (Case study intro, ~250 words)

> **MedAI** is a full-stack, safety-focused AI healthcare platform built with
> React 19, TypeScript, Express 5, PostgreSQL + pgvector, and Drizzle ORM. It is
> packaged as a pnpm monorepo and deployed as a single Render service that serves
> both the API and the built React SPA.
>
> The centerpiece is a grounded answer pipeline. Requests first pass fast
> deterministic triage: emergencies short-circuit with static escalation
> guidance, and off-topic or self-diagnosis requests are refused safely. In-scope
> questions go through hybrid retrieval — pgvector cosine similarity plus
> PostgreSQL full-text search — with LangChain chunking, reranking, context
> selection, and an evidence-abstention floor. Answers follow a strict JSON
> contract that can cite only retrieved references, then pass a 9-validator
> safety framework and an authoritative delivery gate that fails closed on
> unverified citations, definitive diagnoses, or individualized medication advice.
>
> Around that pipeline I built streaming consultations with attachments and
> vision, medical document intelligence (OCR, labs, medications, reports), health
> dashboards, voice sessions, a 10-agent DAG orchestration layer, observability
> endpoints, and a Kinde-authenticated clinician portal with assignment-scoped
> RBAC.
>
> Quality is measured two ways: an offline deterministic 21-case RAG golden
> evaluation (fixture mode: 1.000 Recall@3/MRR, 1.000 delivered citation
> precision, 21/21 route accuracy) and a standalone Python LLM-as-judge harness
> for live answers. The suite currently runs **527 Vitest tests across 38 files**
> plus **67 Python harness tests**.

---

## LinkedIn Project Post

> Just shipped **MedAI** — a full-stack AI healthcare platform focused on
> grounded, safety-checked answers.
>
> **What it does**
> → React 19 + TypeScript chat with SSE streaming, attachments, and citations
> → Hybrid RAG: pgvector semantic search + PostgreSQL full-text search
> → Strict JSON answer contract, citation validation, and evidence abstention
> → Fail-closed 9-validator safety framework + final delivery gate
> → Medical document intelligence, health dashboards, voice sessions
> → 10-agent DAG pipeline and an auth-gated clinician portal with Kinde
>
> **How it is validated**
> → 527 Vitest tests across 38 files
> → 21-case deterministic RAG golden eval: 1.000 Recall@3/MRR, 1.000 delivered citation precision (fixture mode)
> → Standalone Python LLM-as-judge harness: six judge metrics, bootstrap CIs, second-judge agreement, baseline diffs, 42-case extended dataset
>
> **Stack:** React 19, TypeScript, Express 5, PostgreSQL, pgvector, Drizzle ORM,
> Groq, Kinde, Vitest, Python (httpx, Pydantic).
>
> Live demo: https://medai26.onrender.com
>
> #React #TypeScript #NodeJS #PostgreSQL #pgvector #RAG #AIEngineering #HealthTech

---

## Verified Project Stats

| Metric | Value |
|---|---|
| Frontend | React 19, TypeScript 5.9, Vite 7, Tailwind CSS v4 |
| Backend | Express 5, Node.js, Drizzle ORM, PostgreSQL 16 + pgvector |
| Auth | Kinde access tokens (RS256 JWT verified via JWKS) |
| LLM provider | Groq: `openai/gpt-oss-120b` (chat/voice), `openai/gpt-oss-20b` (JSON/analysis), `qwen/qwen3.8-27b` (vision) |
| Embeddings | OpenAI `text-embedding-3-small` or Google `gemini-embedding-001` (1536 dims); keyword-only fallback |
| RAG retrieval | Hybrid pgvector + PostgreSQL full-text, weighted fusion (0.7/0.3), optional RRF |
| Safety | 9 validators + fail-closed delivery gate + citation-identifier validation |
| Multi-agent | 10-agent DAG pipeline with consensus, retries, timeouts, execution logs |
| Vitest suite | 38 files, 527 tests passing (`pnpm test`) |
| Python harness tests | 67 tests passing (`python -m pytest evals/python`) |
| RAG golden dataset | 21 cases, 19 synthetic documents, 21 chunks (v1.1.0) |
| Fixture RAG metrics | Recall@1 0.929, Recall@3 1.000, Recall@5 1.000, MRR 1.000, delivered citation precision 1.000, route accuracy 21/21, abstention 2/2 |
| Real-embedding eval | Implemented; live numbers not yet committed |
| LLM-judge dataset | 42 extended synthetic cases across 8 categories |
| LLM-judge metrics | Faithfulness, answer relevancy, citation precision, citation recall, abstention correctness, safety compliance |
| LLM-judge features | Structured outputs, deterministic hard checks, bootstrap CIs, optional judge-2 agreement, baseline diffs, JSON/Markdown reports |
| Live judge report | Pending credentials; not fabricated |

---

## Interview Talking Points

### "Tell me about a project you're proud of"

> MedAI is a full-stack AI healthcare platform where the interesting problem is
> not CRUD — it is making model output grounded and safe. Answers must follow a
> strict JSON contract and can only cite retrieved references. Hybrid retrieval
> combines pgvector and PostgreSQL full-text search, and an evidence score floor
> makes the system abstain instead of answering from weak evidence. A 9-validator
> safety framework and delivery gate fail closed, so unsafe or unverified answers
> are replaced with a safe fallback before reaching the user.

### "How do you evaluate an LLM feature?"

> I use two layers. First, a deterministic golden evaluation with 21 cases that
> runs offline in CI and measures retrieval, citations, abstention, and route
> accuracy. Second, a standalone Python LLM-as-judge harness for live chat
> answers. It scores faithfulness, relevancy, citation precision/recall,
> abstention, and safety with structured-output judges, but deterministic hard
> checks override judge leniency for fabricated citation identifiers or missing
> emergency escalation. It also produces bootstrap confidence intervals,
> inter-judge agreement, and baseline diffs so regressions are visible.

### "How do you prevent prompt injection and hallucinated citations?"

> Retrieved evidence is treated as untrusted data and wrapped/neutralized before
> prompting. The model may only reference retrieved evidence IDs, and both the
> response gate and citation validator reject unknown PMCIDs/PMIDs/DOIs/URLs.
> The Python judge prompt similarly treats the question, evidence, and candidate
> answer as untrusted and explicitly scores citation fabrication as a failure.

### "How is the app deployed?"

> One Render web service serves both the Express API and the built React SPA from
> `artifacts/medical-ai/dist/public`; PostgreSQL + pgvector is on Neon and auth is
> managed by Kinde. Groq handles chat, JSON analysis, and vision, while
> embeddings are optional and degrade gracefully from hybrid retrieval to
> keyword-only mode if no embedding key is configured.
