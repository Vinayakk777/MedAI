# MedAI — AI-Powered Medical Assistant

<div align="center">

[![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react)](https://react.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&logo=typescript)](https://www.typescriptlang.org)
[![Vite](https://img.shields.io/badge/Vite-7-646CFF?style=flat-square&logo=vite)](https://vitejs.dev)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind-4-06B6D4?style=flat-square&logo=tailwindcss)](https://tailwindcss.com)
[![Express](https://img.shields.io/badge/Express-5-000000?style=flat-square&logo=express)](https://expressjs.com)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?style=flat-square&logo=postgresql)](https://www.postgresql.org)
[![pgvector](https://img.shields.io/badge/pgvector-RAG-336791?style=flat-square)](https://github.com/pgvector/pgvector)
[![Groq](https://img.shields.io/badge/Groq-LLM-F55036?style=flat-square&logo=groq)](https://groq.com)
[![Kinde](https://img.shields.io/badge/Kinde-Auth-7C3AED?style=flat-square)](https://kinde.com)
[![License](https://img.shields.io/badge/License-MIT-green?style=flat-square)](LICENSE)

**An end-to-end AI healthcare SaaS** — streaming symptom consultations, medical-document
intelligence, a grounded RAG pipeline with citations, a 9-validator safety layer, health
dashboards, voice sessions, and an auth-gated clinician portal.

[**Live Demo →**](https://medibot-core.onrender.com) &nbsp;·&nbsp; [Features](#-what-the-product-does) &nbsp;·&nbsp; [Architecture](#-architecture) &nbsp;·&nbsp; [API](#-api-surface) &nbsp;·&nbsp; [Deployment](#-deployment)

</div>

> **Demo / educational project.** Not a medical device, not validated for clinical use,
> and not HIPAA-compliant (no BAA). Everything runs on free tiers. Do not enter real PHI.

---

## 📦 What the product does

| Area | What is implemented |
|---|---|
| **Patient chat** | SSE-streamed consultations, image attachments with vision analysis, voice input, text-to-speech playback, per-user history, inline Markdown rendering |
| **Grounded answers** | Hybrid pgvector + full-text retrieval, per-method ranks, exact character offsets, clickable in-app source viewer, evidence abstention |
| **Safety** | Fail-closed 9-validator evaluation framework, query triage, citation-identifier validation, final delivery gate, admin safety dashboard + regression reports |
| **Medical documents** | Upload → OCR → lab values, medications, prescription parsing, image analysis, trend comparison, clinical summary, timeline events |
| **Health dashboard** | Overview/score, vitals + trends, medical history with Solved/Undo, wellness goals, reminders, symptom trends, lab panel, medication lookup, health reports, optional device sync |
| **Reports & referrals** | Generated consultation reports (viewable + PDF), referral drafting and management |
| **Voice** | Voice sessions with persisted transcripts, edit/end/history APIs |
| **Multi-agent** | 10-agent DAG pipeline (symptom extraction → differential → risk → report) with consensus, retries, timeouts, per-agent execution logs |
| **Clinician portal** | Assignment-scoped patient records, consultation review, notes, care plans, tasks, referrals, alerts, consent, FHIR export, RBAC, audit |
| **Observability** | Analytics, feedback triage, quality dashboard, provider comparison, prompt versioning/rollback, offline evaluation runs, alert rules, audit logs |
| **RAG admin** | Ingestion/reindex, source-status governance (`pending` → `cleared`), retrieval and embedding probes, citation/log inspection |

---

## ✨ Features in detail

### 💬 AI Consultation Chat (`/chat`)
- Real-time **SSE streaming** from Groq LLMs, with a typed event contract (`token`, `citation`, `safety`, `done`, `error`)
- **Multi-modal** — attach photos (rash, injury, medication box) and get vision-backed analysis
- **Voice input** + **text-to-speech** (Markdown stripped before speaking)
- Conversation history grouped by day and persisted per user
- Inline Markdown renderer, animated typing state, retry/error surfaces
- Answers cite **origin + quoted passage + `chars start–end`**, and open the cited source in an in-app viewer; general (non-document) answers cite named sources such as "PubMed Live" without an attachment

### 🔎 Retrieval-augmented generation (`/documents`, `/rag-admin`)
- **Hybrid retrieval**: pgvector cosine similarity + PostgreSQL full-text search, fused with weighted scoring (default 0.7 semantic / 0.3 keyword, `minCombinedScore` 0.25). Reciprocal-rank fusion is implemented and measured, but is **not** the production default.
- **Per-method ranks retained end to end** — `semanticRank`, `keywordRank`, and final `hybridRank` are stored on citations, shown in the UI footer, and emitted in diagnostics.
- **Exact offsets** — every chunk that appears verbatim in its source stores 0-based `start_offset`/`end_offset`, validated so `endOffset - startOffset === content.length`.
- **Evidence abstention** — if the best passage scores below `minEvidenceScore` (0.30, using the stronger of the rerank and fused retrieval scores), the engine returns `insufficient_evidence`, logs the retrieval outcome, and **skips grounded generation** rather than answering from weak evidence.
- **Source-status governance** — `synthetic` / `cleared` / `pending`. Admin ingestion defaults to `pending`; the pipeline indexes only `synthetic`/`cleared`, and retrieval excludes pending sources with `NOT EXISTS` subqueries.
- **Golden evaluation: fixture and real embeddings** — 21 cases / 19 synthetic documents / 21 chunks. **Fixture mode** (CI default, deterministic bag-of-words embedder, no provider key, no network): Recall@1 0.929, Recall@3 1.000, Recall@5 1.000, MRR 1.000, delivered citation precision 1.000, route accuracy 21/21, abstention 2/2, rank and offset coverage 100%. **Real mode** (`pnpm run eval:rag --embeddings=real`, uses `OPENAI_API_KEY` or `GOOGLE_AI_API_KEY`): runs the same 21 cases with the production embedding provider to measure embedding quality; live numbers are written to `rag-eval-real.json` and the comparison table in the evaluation README. Fixture mode measures pipeline behavior; real mode measures embedding quality. Both are reported. Live real-mode numbers are not yet committed in this checkout; details and reproduction commands: [`artifacts/api-server/eval/README.md`](artifacts/api-server/eval/README.md).
- **Measured fusion comparison** — RRF vs weighted on the fixture golden set: delivered citation precision 0.301 vs 0.762, mean candidates 7.29 vs 1.93, semantic-rank coverage 0.230 vs 1.000. Weighted stays the default for that reason.
- **Live LLM-as-judge evaluation** — standalone Python harness in `evals/python` calls the live API in `chat` (SSE), `query`, or `retrieve` mode, scores answers with an OpenAI/Groq structured-output judge across six metrics (faithfulness, relevancy, citation precision/recall, abstention, safety), enforces deterministic citation and emergency hard checks, and supports bootstrap CIs, optional second-judge agreement, baseline diffs, and JSON/Markdown reports. Includes a 42-case extended synthetic dataset; run with `pnpm run eval:judge -- --dataset extended` (requires a running API plus a judge key; live reports are opt-in).

### 🛡️ AI Safety Guardrails
- **9 validators** in a fail-closed evaluation framework: `clinical_safety` (block), `hallucination_detector` (rewrite), `medical_consistency` (rewrite), `diagnostic_language` (rewrite), `guideline_compliance` (warn), `prompt_injection` (block), `privacy_protection` (block), `confidence_calibration` (log), `response_quality` (warn)
- Query triage/classification, untrusted-evidence isolation, **citation-identifier validation**, and a final **response gate** before delivery
- Dangerous-symptom detection with escalation-language awareness (question-form mentions are exempt; emergency terms short-circuit)
- Every response is evaluated and logged to `safety_evaluations`; admin **Safety Dashboard** + **Regression Reports**
- Blocked responses are never sent to the patient

### 📄 Medical document intelligence (`/documents`)
- Upload (PDF/images), archive, tag, delete, and process documents
- Pipeline: OCR → lab values → medications → prescription parsing → image analysis → trend comparison → clinical summary
- Timeline events aggregated across documents
- Per-document OCR results with confidence and status, plus a stats summary endpoint

### 🏥 Health dashboard (`/dashboard`)
- **Health overview** — score, active conditions, allergies, medications, labs, imaging
- **Vital signs** — manual entry, trends, analysis, alerts (heart rate, BP, sleep, activity)
- **Medical history** — active vs past conditions, **Solved / Undo** flow backed by `resolved_conditions`, health timeline
- **Wellness** — goals, reminders, insights, symptom trends, preventive-care reminders, AI health reports
- **Tools** — lab test panel, medication lookup, risk analysis, emergency suggestions
- **Device sync** — optional Google Fit / Google Health Connect integration (demo mode when unconfigured)

### 📝 Reports & referrals (`/reports`, `/referrals`)
- Generate a report from any consultation; view, download as PDF, delete
- Generate referral drafts from consultations; edit, archive, delete

### 🎙️ Voice sessions
- Create/end voice sessions, persist transcripts, edit transcript segments, browse history

### 🤖 Multi-agent orchestration (`/api/multi-agent/*`)
- DAG pipeline of 10 agents: `symptom_extraction`, `clinical_history`, `differential_diagnosis`, `risk_assessment`, `medication_safety`, `lab_recommendation`, `self_care_recovery`, `medical_evidence`, `follow_up`, `report_generation`
- Declared dependencies, per-agent timeouts and retries, optional-agent tolerance, consensus engine, execution logging, performance and provider endpoints

### 👩‍⚕️ Clinician portal (`/clinician`)
- **Auth-gated entry** — requires a signed-in user with an active `clinician_profiles` row, and patient data is scoped to assignments
- Dashboard, patient search/records, pending consultation review, physician notes (draft → finalize), care plans, tasks, referrals, alerts, timeline, consent management, FHIR mappings + export
- **Admin clinician management** — create/deactivate profiles and assign/unassign patients (role-checked server-side)
- **First-run bootstrap** — the first user can claim the initial admin account when no clinicians exist
- AI review, audit, and RBAC services behind the portal

### 🧪 Observability & admin
- Consultation analytics (pseudonymous, no content), feedback capture and triage, quality dashboard/history
- Provider comparison and recommendations, prompt versioning with activate/rollback/compare
- Offline evaluation runs + run comparison, alert rules and history, immutable audit logs and summaries

---

## 🏗 Architecture

pnpm-workspace monorepo — one build serves both API and frontend in production.

```
MedAI/
├── artifacts/
│   ├── medical-ai/              # React 19 + Vite frontend
│   │   ├── src/
│   │   │   ├── pages/           # Home, Chat, Dashboard, Documents, Clinician, RAG admin, About, auth
│   │   │   ├── components/      # chat/, dashboard/, documents/, clinician/, safety/, observability/, rag/, ui/
│   │   │   └── App.tsx          # Kinde AuthProvider + ErrorBoundary + AnimatedRouter
│   │   └── vite.config.ts       # build.outDir = dist/public, base = BASE_PATH
│   └── api-server/              # Express 5 backend (bundled to dist/index.mjs)
│       ├── src/
│       │   ├── routes/          # conversations, memory, dashboard, wellness, documents, reports,
│       │   │                    # referrals, voice, images, laboratory, safety, clinician,
│       │   │                    # rag, rag-admin, multi-agent, observability, health
│       │   ├── lib/
│       │   │   ├── rag/         # embeddings, ingestion, retrieval, vector store, engine
│       │   │   ├── safety/      # framework, 9 validators, triage, citation validation, gate
│       │   │   ├── medical-documents/  # OCR, labs, meds, prescriptions, images, trends, summaries
│       │   │   ├── clinician-portal/   # records, notes, care plans, referrals, consent, FHIR, RBAC
│       │   │   ├── multi-agent/ # orchestrator, agents, consensus, execution logs
│       │   │   ├── observability/      # analytics, feedback, quality, prompts, providers, alerts
│       │   │   ├── structured-response/ # answer contract
│       │   │   ├── auth/, db/, storage/, pdf/, voice/, chat-attachments/
│       │   └── app.ts           # Express app + serves ../medical-ai/dist/public
│       ├── eval/                # golden RAG dataset, runner, reports
│       └── e2e_test.mjs         # end-to-end API suite
├── evals/
│   └── python/                  # standalone live LLM-as-judge eval harness
├── lib/
│   └── db/                      # Drizzle ORM schema + idempotent migrations
├── start_dev.ps1                # Windows dev launcher (API :5000, frontend :3000)
├── DEPLOY.md                    # Free deployment guide (Render + Neon + Groq + Kinde)
└── pnpm-workspace.yaml          # Workspace + supply-chain pinning (minimumReleaseAge)
```

### Request flow (production)

```
Browser (React SPA served by Express)
    │
    ├── /api/*              → Express API (Kinde access token, RS256 + JWKS)
    │                         ├── PostgreSQL + pgvector (Neon, Drizzle ORM)
    │                         ├── Groq LLMs (streaming SSE, vision, JSON)
    │                         └── Embeddings (OpenAI or Google AI, optional)
    └── /assets/*           → static bundle from ../medical-ai/dist/public
```

### AI model routing (Groq)

| Purpose | Model |
|---|---|
| Chat / voice text | `openai/gpt-oss-120b` |
| JSON / analysis engines | `openai/gpt-oss-20b` (with `reasoning_effort: low`) |
| Image / vision | `qwen/qwen3.8-27b` |

Embeddings for RAG resolve in this order: `OPENAI_API_KEY` → `text-embedding-3-small` (1536 dims); otherwise `GOOGLE_AI_API_KEY` → `gemini-embedding-001` (1536 dims, L2-normalized). With either key set, retrieval runs in full **hybrid mode** (pgvector semantic + PostgreSQL full-text, fused by weighted scoring). With neither key configured, retrieval degrades to **keyword-only** search so citations still work, while ingestion and admin embedding endpoints return a clear configuration error. `GET /api/version` reports `retrieval: "hybrid"` or `"keyword-only"` and the active `embeddingProvider`.

---

## 🛠 Tech stack

### Frontend
| Package | Purpose |
|---|---|
| React 19 + TypeScript | UI framework |
| Vite 7 | Build + HMR |
| Tailwind CSS 4 | Styling |
| Framer Motion | Animations |
| Recharts | Charts |
| Wouter | Client-side routing |
| TanStack Query | Server state |
| Kinde Auth (`@kinde-oss/kinde-auth-react`) | Hosted sign-in/sign-up + session |

### Backend
| Package | Purpose |
|---|---|
| Node 24 + Express 5 | HTTP API |
| Drizzle ORM + PostgreSQL | Type-safe data access |
| pgvector | Vector similarity search |
| Kinde JWT + `jose` JWKS | Bearer-token auth middleware |
| pino + pino-http | Structured logging |
| zod | Runtime validation |
| SSE | Streaming responses |
| Vitest | Unit, integration, and RAG golden evaluation |

### Infrastructure
| Service | Role |
|---|---|
| Render | Hosts API + built SPA (single web service) |
| Neon | PostgreSQL + pgvector (free tier, pooled) |
| Groq | LLM inference |
| Kinde | Auth (hosted sign-in, sessions, MFA-ready) |

---

## 💻 Local development

### Prerequisites
- Node.js 20+ and pnpm (v11 recommended)
- A `.env` file with the keys below (copy values from Render or ask for them)

### 1. Install
```bash
pnpm install --frozen-lockfile
```

### 2. Start (two terminals)
```bash
# Terminal 1 — API (port 5000)
pnpm --filter @workspace/api-server dev

# Terminal 2 — frontend (port 3000, proxies /api → :5000)
pnpm --filter @workspace/medical-ai dev
```
- API server → `http://localhost:5000`
- Frontend (Vite) → `http://localhost:3000`
- Health check → `http://localhost:5000/api/healthz`

### 3. Build & run manually
```bash
# Typecheck + build both workspaces
pnpm run build

# Start the API (serves the built SPA too)
cd artifacts/api-server && pnpm start
```

> Windows note: the frontend build needs `PORT` and `BASE_PATH` set, e.g.
> `$env:PORT="5000"; $env:BASE_PATH="/"; pnpm run build`.

---

## 🔐 Environment variables

| Variable | Required | Description |
|---|---|---|
| `DATABASE_URL` | ✅ | Neon/Postgres connection string |
| `GROQ_API_KEY` | ✅ | Groq API key (LLM inference) |
| `KINDE_DOMAIN` | ✅ | Kinde environment domain (backend token issuer/JWKS) |
| `KINDE_CLIENT_ID` | ⬜ | Recommended: rejects tokens issued for other apps in the same Kinde environment |
| `KINDE_AUDIENCE` | ⬜ | Optional API audience; only set if bound in Kinde |
| `VITE_KINDE_DOMAIN` | ✅ | Kinde domain (frontend bundle) |
| `VITE_KINDE_CLIENT_ID` | ✅ | Kinde SPA client id (frontend bundle) |
| `VITE_KINDE_AUDIENCE` | ⬜ | Optional API audience (frontend bundle) |
| `VITE_KINDE_REDIRECT_URI` | ⬜ | Callback URL (defaults to `<origin><basePath>/auth/callback`) |
| `PORT` | ⬜ | API port (default `5000`; Vite dev uses `3000`) |
| `BASE_PATH` | ⬜ | URL base path (default `/`) |
| `NODE_ENV` | ⬜ | `development` / `production` |
| `DEV_AUTH_USER_ID` | ⬜ | **Dev-only** auth bypass (never set in production; guarded by `NODE_ENV !== "production"`) |
| `OPENAI_API_KEY` | ⬜ | Optional LLM fallback + embeddings provider (`text-embedding-3-small`) |
| `GOOGLE_AI_API_KEY` | ⬜ | Free embeddings provider (`gemini-embedding-001`); set to enable hybrid keyword + vector RAG |
| `GOOGLE_HEALTH_*` / `GOOGLE_FIT_*` / `FITBIT_*` | ⬜ | Optional device-sync OAuth |
| `CORS_ALLOWED_ORIGINS` | ⬜ | Comma-separated allowed CORS origins (loopback allowed in dev) |
| `JSON_BODY_LIMIT` | ⬜ | JSON body limit (default `2mb`) |
| `FORM_BODY_LIMIT` | ⬜ | Form body limit (default `1mb`) |
| `RUN_SCHEMA_CATCHUP` | ⬜ | Set to `1` in production to apply idempotent schema/migration catch-up on boot |
| `ADMIN_TOKEN` | ⬜ | Optional ops token for admin-only probes |
| `LOG_LEVEL` | ⬜ | pino level |
| `SLACK_WEBHOOK_URL` / `SMTP_*` | ⬜ | Optional alerting/email delivery |

> `VITE_*` values are embedded in the frontend bundle at build time, so set them before `pnpm run build`. The Kinde client id is public by design. This SPA does not use a Kinde client secret; never ship one to the browser.

---

## 🚀 Deployment

Live at **https://medibot-core.onrender.com** — a single Render Web Service that:
1. Builds both workspaces (`artifacts/medical-ai` → `dist/public`, `artifacts/api-server` → `dist/index.mjs`)
2. Starts `node artifacts/api-server/dist/index.mjs`

**Build command (Render):**
```bash
npx --yes pnpm@11.17.0 install --frozen-lockfile && npx --yes pnpm@11.17.0 run build
```
**Start command:** `node artifacts/api-server/dist/index.mjs`

Push to `main` → Render auto-rebuilds. Full guide with env vars, Kinde production setup, and cold-start mitigation (UptimeRobot): **[DEPLOY.md](./DEPLOY.md)**.

---

## 📡 API surface

All `/api/*` routes require a Kinde session token except `/api/healthz`.

| Domain | Endpoints (representative) |
|---|---|
| Health | `GET /api/healthz`, `GET /api/version` |
| Conversations | `POST /api/conversations`, `POST /api/conversations/:id/messages` (SSE), conversation CRUD |
| Memory / history | `GET /api/memory/history-summary`, `/timeline`, `POST /resolved-conditions` |
| Dashboard | `GET /api/dashboard/overview` + vitals, conditions, medications, labs |
| Wellness | `GET /api/wellness/overview` + goals, reminders, insights, trends |
| Documents | `POST /api/medical-documents/upload`, `POST /:id/process`, `GET /:id/{ocr,lab-values,medications,image-analysis,trends,summary}`, `/timeline/events`, `PATCH /:id/{archive,tags}` |
| RAG (user) | `POST /api/rag/{query,retrieve}`, `GET /api/rag/{logs,citations,search}` |
| RAG admin | Ingestion, reindex, source-status `PATCH`, retrieval probe, embedding check |
| Safety | `GET /api/safety/summary`, evaluations, regression reports; `safety-admin` routes |
| Clinician | `/api/clinician/*` — dashboard, profile, patients, consultations, notes, care plans, tasks, referrals, alerts, FHIR, consent |
| Reports | `GET /api/reports`, `POST /api/reports/generate/:conversationId`, `GET /api/reports/:id/pdf` |
| Referrals | `GET/POST/PATCH/DELETE /api/referrals*` |
| Voice | `/api/voice/sessions*`, `/api/voice/transcripts/:id`, `/api/voice/history` |
| Multi-agent | `POST /api/multi-agent/run`, `GET /runs`, `/agents`, `/performance`, `/providers`, `/pipeline` |
| Observability | `/api/observability/{analytics,feedback,quality,providers,prompts,evaluations,alerts,admin}` |
| Images | `GET /api/images/:id` |
| Laboratory | `GET /api/laboratory-tests` |

---

## 🧪 Testing & verification

```bash
# Typecheck both workspaces + libs
pnpm run typecheck

# Full unit + integration suite (API + frontend chat-evidence UI tests)
pnpm run test

# End-to-end API suite (local API running): image upload, streaming, vision, persistence, delete
node artifacts/api-server/e2e_test.mjs

# Offline RAG golden evaluation: fixture mode (CI default, no key or network)
pnpm run eval:rag

# Real-embedding RAG eval (requires OPENAI_API_KEY or GOOGLE_AI_API_KEY)
pnpm run eval:rag --embeddings=real

# Run both modes and write the fixture-vs-real comparison report
pnpm run eval:rag --embeddings=both

# Live LLM-as-judge eval (requires running API + judge key; see evals/python/README.md)
pnpm run eval:judge -- --dataset extended --base-url http://localhost:5000
```

- Current suite: **527 Vitest tests across 38 files** plus **67 hermetic Python LLM-judge harness tests**, typecheck clean, production build clean.
- `pnpm test` runs the API unit/integration suite **plus** the frontend chat-evidence UI tests. The RAG golden evaluation (`pnpm run eval:rag`) is intentionally separate; fixture mode is the CI default and real mode is opt-in.
- Eval artifacts are written to `artifacts/api-server/eval/reports/` as `rag-eval-fixture.*` (fixture production-default run), `rag-eval-real.*` (real-embedding run), `rag-eval-baseline.*` (fixture weighted baseline), `rag-eval-report.*` (fixture RRF comparison), `rag-eval-comparison.*` (fixture weighted vs RRF), and `rag-eval-embeddings.*` (fixture vs real, after both modes run).
- The standalone Python LLM-as-judge harness (`evals/python`, `pnpm run eval:judge`) calls a live/local API to score real answers for faithfulness, relevancy, citations, abstention, and safety, with optional second-judge agreement and baseline diffs. The TypeScript golden fixture eval stays deterministic and offline; see [`evals/python/README.md`](evals/python/README.md) for setup and credentials.
- Verified flows: multimodal streaming, image upload/retrieval, text-only streaming, conversation persistence, citation rendering, and the full **Solved / Undo** history flow.

---

## 🔒 Security

- Kinde access-token auth on every `/api/*` route (RS256 JWT verified server-side against JWKS)
- Clinician endpoints require an active `clinician_profiles` row + role checks; patient data is scoped to assignments
- Fail-closed clinical safety pipeline (9 validators) blocks dangerous advice before delivery
- RAG won't index uncleared sources and won't answer below the evidence threshold
- Rate limiting on `/api` (300 req/min), CORS allowlist, body-size caps
- pino logs redact auth headers, cookies, and query strings
- pnpm `minimumReleaseAge` supply-chain pinning
- Secrets stored in env vars — never committed

---

## 🛡 Privacy & observability

- **Logs:** pino structured logs redact `Authorization` headers, cookies, and query strings. **No user questions, answer text, uploaded document text, patient identifiers, auth tokens, or secrets are logged.**
- **Analytics:** `consultation_analytics` records pseudonymous identifiers (`userId`, `conversationId`), timings, token counts, retrieval settings, and validation outcome — **no PHI or conversation content**.
- **Audit:** immutable `audit_logs` and `anonymized_events` tables track operational events with sanitized payloads only.
- No external observability service is configured by default. Adding one must be opt-in and send only sanitized metadata.

---

## ⚠️ Known limitations

- **Free-tier hosting** — Render cold starts after idle; first request can take tens of seconds.
- **Ephemeral uploads** — uploaded files are stored on local disk (`lib/storage/paths.ts`), which does not survive a Render redeploy.
- **Abstention threshold** is calibrated on the 21-case fixture set, not on production traffic; it is a defensible default, not a clinically tuned value.
- **Golden eval distinguishes fixture and real embeddings.** Fixture mode uses a deterministic bag-of-words embedder and measures pipeline behavior (routing, ranking, offsets, abstention); real mode (`--embeddings=real`) uses the production embedding provider and measures embedding quality on the same synthetic cases. It is opt-in because it requires `OPENAI_API_KEY` or `GOOGLE_AI_API_KEY`.
- **Offset coverage** — only chunks that appear verbatim in the source get offsets; older chunks ingested before offset support can lack them until reindexed.
- **Not HIPAA-compliant** — no BAA, no BAAs with any provider; demo/educational use only.

---

## 📜 License

MIT © 2026

---

<div align="center">
  <sub>MediBot-Core is for informational purposes only. Not a substitute for professional medical advice.</sub>
</div>
