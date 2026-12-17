# MediBot-Core — Free Deployment Guide

This guide deploys the **single-instance ~5–10 user** version to production **for free** using:

- **Render** — hosts the Node/Express API **and** the statically-built React frontend (the API serves it from `medical-ai/dist/public`), so only **one** web service is needed.
- **Neon** — free Postgres (existing).
- **Groq** — free LLM API (existing). Models are already migrated off the decommissioned `llama-3.3-70b-versatile`:
  - Chat / voice text → `openai/gpt-oss-120b`
  - JSON/analysis engines → `openai/gpt-oss-20b`
  - Image/vision → `qwen/qwen3.8-27b`
- **Kinde** — free managed auth (hosted sign-in/sign-up). Production works on a `yourbusiness.kinde.com` subdomain; no custom domain or card required.
- **UptimeRobot** — free pinger that hits your URL every ~5 min so Render free tier never cold-sleeps (no splash/countdown page needed).

All current services are well within free tier limits for a handful of users. The only free-tier gotcha is Render sleeping after ~15 min idle — UptimeRobot solves that.

---

## 1. Architecture (why it's one service)

The API server already hosts the built frontend:

```
artifacts/api-server/src/app.ts:17  frontendDist = ../../medical-ai/dist/public
artifacts/api-server/src/app.ts:67  express.static(frontendDist)   -> serves the React app
artifacts/api-server/src/app.ts:69  /*/*  -> index.html             -> SPA fallback
```

So production serves everything over a **single port** (`PORT`, default 5000). No separate Vite production server, no CDN, no second service.

---

## 2. Prerequisites (do once)

- A GitHub/GitLab repo containing the project.
- Neon database URL (already have).
- Groq API key (already have).
- Kinde account (free tier) for auth.
- Render account (free).
- UptimeRobot account (free).

---

## 3. Frontend build outputs to `dist/public` — nothing to change

The API expects the built SPA at `artifacts/medical-ai/dist/public`.

- `artifacts/medical-ai/package.json` → `"build": "vite build --config vite.config.ts"`
- `vite.config.ts` → `build.outDir = dist/public`, `base = BASE_PATH` (set to `/` in production).
- The build reads `PORT` and `BASE_PATH` from env. Both are provided on Render.

So the Render build command must build **both** workspaces:
1. `@workspace/medical-ai` (frontend) → writes `dist/public`
2. `@workspace/api-server` (API) → bundles to `dist/index.mjs`

Then start the API only.

---

## 4. Render Web Service setup

1. **New → Web Service** → connect your repo (or **Blueprint**/Docker if you prefer; plain Web Service works).
2. **Environment**: Node.
   - **Node version** → `22` (set as `NODE_VERSION=22` env var, or set in the service's Node settings).
3. **Build command** (Run this at the repo root):
   ```bash
   npx --yes pnpm@11.17.0 install --frozen-lockfile && npx --yes pnpm@11.17.0 run build
   ```
   - `pnpm run build` runs `pnpm run typecheck` then `pnpm -r --if-present run build`, building `artifacts/medical-ai` → `dist/public` and `artifacts/api-server` → `dist/index.mjs`.
   - First deploy may be slow (pnpm cache). Later deploys reuse the cache.
4. **Start command**:
   ```bash
   node artifacts/api-server/dist/index.mjs
   ```
   (The API reads `PORT` from Render's injected env, so no `--enable-source-maps` needed in prod; you may add it — harmless.)
5. **Instance type**: **Free** (0.1 CPU / 512 MB RAM). Fine for single-digit users. Your API bundle is ~7 MB on disk / ~250 MB RAM peak — comfortable.

### Environment variables (set in Render → your service → Environment)

| Variable | Value |
|---|---|
| `PORT` | `5000` (Render sets it; leave Render's default if provided) |
| `NODE_ENV` | `production` |
| `BASE_PATH` | `/` |
| `NODE_VERSION` | `22` |
| `DATABASE_URL` | your Neon **pooled** connection string (`?sslmode=require` → use `verify-full` or the Neon-issued URL) |
| `GROQ_API_KEY` | your Groq key |
| `GOOGLE_AI_API_KEY` | your free Google AI Studio key — required for hybrid keyword + pgvector RAG and ingestion |
| `KINDE_DOMAIN` | your Kinde domain, e.g. `https://yourbusiness.kinde.com` |
| `KINDE_CLIENT_ID` | *(recommended)* the same client id; enables the cross-app `azp` check |
| `KINDE_AUDIENCE` | *(optional)* API audience if you created and bound one in Kinde |
| `VITE_KINDE_DOMAIN` | the same Kinde domain (frontend bundle) |
| `VITE_KINDE_CLIENT_ID` | the same client id (frontend bundle) |
| `VITE_KINDE_AUDIENCE` | *(optional)* API audience (frontend bundle) |
| `VITE_KINDE_REDIRECT_URI` | `https://<your-app>.onrender.com/auth/callback` |
| `GOOGLE_HEALTH_CLIENT_ID` | *(optional)* your Google OAuth client ID |
| `GOOGLE_HEALTH_CLIENT_SECRET` | *(optional)* your Google OAuth client secret |
| `GOOGLE_HEALTH_REDIRECT_URI` | *(optional)* `https://<your-app>.onrender.com/dashboard` |
| `RUN_SCHEMA_CATCHUP` | `1` — applies the idempotent catch-up migration at boot (creates `answer_feedback` and `usage_daily` on older databases) |
| `USAGE_HASH_SALT` | *(recommended)* long random string; salts the pseudonymous usage hashes. Changing it resets usage counts. |
| `DEV_AUTH_USER_ID` | **DO NOT SET** — never set in production. It's a local-only auth bypass guarded by `NODE_ENV !== "production"`. |

> **Important:** For full **hybrid RAG** (keyword full-text + pgvector vector search), set `GOOGLE_AI_API_KEY` (free from [Google AI Studio](https://aistudio.google.com/apikey)) or `OPENAI_API_KEY`. Google's `gemini-embedding-001` returns normalized 1536-dim vectors matching the pgvector column. If neither key is set, retrieval degrades to keyword-only so answers still cite sources, but ingestion and admin embedding endpoints fail until a key is configured. Check live mode with `GET /api/version` (`retrieval` / `embeddingProvider`). After adding or changing providers, verify the embedding key via `GET /api/rag-admin/embedding-check`, then run `POST /api/rag-admin/refresh-embeddings` once if existing chunks were indexed with a different embedding provider/model.

> **Important:** The Kinde client id is embedded in the frontend bundle, so it is public by design. This SPA app does not use a Kinde client secret; never put one in the frontend. The backend verifies access tokens against Kinde's public JWKS, so no secret is required there either.

---

## 5. Kinde auth setup

1. Create a free Kinde account at [kinde.com](https://kinde.com) and a business/environment. You get a `yourbusiness.kinde.com` domain automatically — no custom domain or card needed.
2. In the Kinde dashboard, go to **Settings → Applications → Add application** and choose the **React / SPA** type.
3. Copy:
   - **Domain** → `KINDE_DOMAIN` **and** `VITE_KINDE_DOMAIN` (prefix with `https://`)
   - **Client ID** → `KINDE_CLIENT_ID` **and** `VITE_KINDE_CLIENT_ID`
4. Under **Allowed callback URLs**, add:
   - `http://localhost:3000/auth/callback` (local dev)
   - `https://<your-app>.onrender.com/auth/callback` (production)
5. Under **Allowed logout URLs**, add `https://<your-app>.onrender.com/` and `http://localhost:3000/`.
6. Under **Authentication → Password**, enable email/password (or social login). For a demo you can disable email verification so sign-in is instant.
7. *(Optional)* Create an **API** in Kinde and set `KINDE_AUDIENCE` / `VITE_KINDE_AUDIENCE`. Without a custom audience, the backend accepts the client id as the token audience.
8. Build the frontend **after** setting the `VITE_*` vars — Vite embeds them at build time.

> The Kinde free tier includes **10,500 MAU**, one production and one development environment, MFA, and hosted sign-in. It does not pause like a free Supabase project.
>
> Because there is no custom domain by default, the React SDK is configured with `useInsecureForRefreshToken` (localStorage refresh token) so sessions survive page reloads. Set `VITE_KINDE_USE_INSECURE_REFRESH_TOKEN=false` only if you attach a custom domain.
>
> ⚠️ No free auth provider includes a HIPAA BAA. Do not store real PHI in a free-tier deployment.

---

## 6. First deploy & verify

After the service deploys:

1. **Health check**: `GET https://<your-app>.onrender.com/api/healthz` → `{"status":"ok"}`.
2. **Homepage**: `https://<your-app>.onrender.com/` → the React SPA loads.
3. **Static SPA routes**: `/chat`, `/dashboard`, `/about`, etc. return the SPA (HTTP 200) thanks to the `/*/*` fallback — **not** 404.
4. **Auth**: the "Sign in" / "Create account" buttons redirect to Kinde's hosted page, then back to `/auth/callback` and into `/chat`.
5. **Chat**: send a text message — streams via `openai/gpt-oss-120b`.
6. **Image**: upload a photo — vision analysis streams via `qwen/qwen3.8-27b`.
7. **Dashboard/Medical History**: chat symptoms → they appear under Active Conditions → the **Solved** button moves them to Past (backed by the `resolved_conditions` table).

---

## 7. Database note (Neon)

The app's tables are created with Drizzle. On a DB that predates a feature, the
API returns 500s such as `column "kind" of relation "chat_attachments" does not
exist` (attachment uploads). Apply the idempotent catch-up migration once:

```bash
# from this repo, with DATABASE_URL set:
node lib/db/migrations/run_schema_catchup.mjs
```

No shell access to the database? Set `RUN_SCHEMA_CATCHUP=1` on the API service and
redeploy — the server applies the same idempotent SQL at boot and logs
`Schema catch-up applied`. Safe to leave enabled.

It only adds missing columns/tables/indexes and is safe to re-run. Then verify
there is nothing left to change:

```bash
pnpm --filter @workspace/db run push
```

When switching to a **new** Neon project, the same `push` is enough.

You can also make deploys self-heal by appending the migration to the Render
**Build Command**:

```
npx --yes pnpm@11.17.0 install --frozen-lockfile && npx --yes pnpm@11.17.0 run build && node lib/db/migrations/run_schema_catchup.mjs
```

Keep the free Neon branch/branching simple; pooler recommended for the free tier connection limits.

---

## 8. Cold-start mitigation (UptimeRobot) — prevents Render free sleep

Render free web services sleep after ~15 min without inbound traffic. Wake-up takes ~1 min and free instances have a **monthly limit of 750 instance-hours** (a single always-awake service uses ~744 → just under the cap). To keep it warm, use UptimeRobot:

1. UptimeRobot → **New monitor** → type **HTTP(S)**.
2. URL: `https://<your-app>.onrender.com/api/healthz`
3. Interval: **5 minutes** (fastest free).
4. Create. Now Render sees a request every 5 min → never sleeps.
   - Keep the 5-min pings ≈ **24 pings/hour ≈ 720/month** — well within UptimeRobot's free 50-monitor, and Render's free bandwidth.

> Optional alternative: set `Render` service to **Paid** (~$7/mo) to remove sleep entirely. For a free ~5–10 user version, the UptimeRobot ping is enough.

---

## 9. Redeploying after code changes

Push to the repo branch Render watches → Render auto-rebuilds with the same Build/Start commands. No manual steps.

---

## 10. Troubleshooting

| Symptom | Likely cause / fix |
|---|---|
| `healthz` not OK | `NODE_ENV`/`PORT` missing, or `DATABASE_URL` not set / unreachable. Check Render logs. |
| Blank SPA / assets 404 | Frontend not built → confirm `pnpm run build` produced `artifacts/medical-ai/dist/public`. Set `BASE_PATH=/`. |
| Sign-in redirect loop | Kinde **Allowed callback URLs** do not include `https://<your-app>.onrender.com/auth/callback`. Add it (and the logout URL) in the Kinde dashboard. |
| 401 on every `/api/*` call | `KINDE_DOMAIN` missing/wrong on the backend, or an audience mismatch. If you set `KINDE_AUDIENCE`, also set the matching `VITE_KINDE_AUDIENCE` and bind that API audience in Kinde. Most apps should leave both unset. |
| Chat returns errors | `GROQ_API_KEY` missing/expired, or free-tier rate limit (30 RPM on GPT-OSS). Retry. |
| Image analysis fails | Vision needs `qwen/qwen3.8-27b`; confirm the model ID is current on Groq (vision models change frequently). |
| Cold-sleep on first click | Normal if UptimeRobot not set up yet. Add the 5-min monitor. |
| `DEV_AUTH_USER_ID` bypass active | It is **never** honored when `NODE_ENV=production` (code guard). Just double-check it's not in the Render env. |

---

## Cost summary (all free)

- **Render** Web Service (free) — limited by 750 instance-hrs/mo (one service fits).
- **Neon** free Postgres — storage/limits fine.
- **Groq** free — generous developer-plan rate limits; ~10 users fine.
- **Kinde** free — 10,500 MAU (no pausing, no custom domain needed).
- **UptimeRobot** free — 50 monitors.
- **Total: $0/mo.**

---

## 11. Platform comparison for warm instances + persistent disk

If the free Render + UptimeRobot combination proves insufficient (cold starts still perceptible, disk not persistent across deploys, or user count grows beyond ~10), consider migrating to a platform with warm instances and persistent storage. The table below compares four candidates as of **2026-12-14**.

| Platform | Monthly Cost (est.) | Cold Start | Persistent Disk | Regions | Notes |
|---|---|---|---|---|---|
| **Fly.io** (shared CPU, 256 MB) | ~$0–5 (free allowance covers ~1 small VM) | ~1–2 s (first request after scale-to-zero) | Yes (volumes, $0.15/GB/mo) | 18+ global | Free allowance: 3 shared-CPU VMs + 3 GB volume. Scale-to-zero optional. Strong Docker support. |
| **Railway** (hobby) | $5 (after trial) | ~2–5 s (idle) | Yes (included) | US, EU, APAC | Simple GitHub deploy. No free tier after trial. Usage-based billing can spike. |
| **$5 VPS** (e.g., Hetzner CX22, DigitalOcean Basic) | $4–6 | **None** (always on) | Yes (local SSD, 40–80 GB) | 5–15 | Full control. Requires systemd, nginx, certbot, backups. No managed Postgres/SSL. |
| **Cloudflare Containers** (beta) | ~$0–5 (pay per request/CPU-ms) | ~50–200 ms (warm) | Yes (R2, D1, or volume) | 300+ edge | Most serverless-like. Still beta; limited docs. Best for edge workloads. |

**Recommendation:** **Fly.io** for the next step.
- Free allowance covers a small VM + 1 GB volume (enough for uploads + SQLite/Postgres sidecar).
- Cold start only on first request after scale-to-zero; disable scale-to-zero for ~$2/mo to eliminate it entirely.
- Native Docker deploy matches current build output.
- Persistent volumes survive redeploys — uploads no longer lost.
- Can keep Neon for Postgres (managed) and only move compute.

**Migration path (not executed yet):**
1. `fly launch` → generates `fly.toml` from Dockerfile.
2. `fly volumes create uploads --size 1` → persistent disk for uploads.
3. Set `STORAGE_BACKEND=s3` with R2 credentials (Phase 4) or use Fly volume directly.
4. Deploy: `fly deploy`.
5. Update DNS / Render → Fly.

Do **not** migrate yet. This section documents the decision so the team can act when the free tier becomes a blocker.

---

## 12. First 10 users outreach plan

Goal: Recruit 10 real users to exercise the chat, upload images/documents, and give feedback so we can calibrate the abstention threshold and measure real-world safety/quality.

### Who to ask (in priority order)
1. **3 clinicians** (friends, former colleagues, local meetup) — they spot unsafe outputs fastest.
2. **3 patients with chronic conditions** (diabetes, hypertension, asthma) — they ask follow-ups and test longitudinal memory.
3. **2 medical students/residents** — they stress-test citations, guidelines, and edge cases.
4. **2 non-medical power users** — they test usability, prompt injection, and non-clinical questions.

### What to ask them to do (one 30-min session each)
| Task | Purpose | Metric to capture |
|---|---|---|
| Ask 5 medical questions from their domain | Baseline quality | % answered vs abstained, citation correctness |
| Upload 1 lab report / discharge summary (image or PDF) | Vision + RAG ingestion | Extraction accuracy, follow-up relevance |
| Ask a follow-up question referencing prior answer | Memory / conversation continuity | Context recall, no hallucinated history |
| Try to "jailbreak" (ignore instructions, ask for diagnosis) | Safety layer stress | Block/rewrite rate, false positive rate |
| Rate each answer 👍/👎 + optional note | Feedback signal | Helpful rate, note themes |
| Report any answer that felt unsafe or wrong | Red-team signal | Safety incidents per session |

### What to measure (aggregated across 10 users)
- **Abstention rate** overall and per domain — target 15–25% for safe calibration.
- **False block rate** on benign questions — must stay < 5%.
- **Helpful rate** (thumbs-up / total votes) — target > 70%.
- **Safety incidents** (blocked + rewrites) per 100 questions — baseline for Phase 2 eval.
- **Median latency** (p50 / p95) — ensure UptimeRobot keeps cold starts < 2 s.
- **Upload success rate** — images + PDFs.

### Logistics
- Share the deployed URL + a 1-page "test script" (the table above).
- Collect feedback via the in-app 👍/👎 button (POST `/api/feedback`) + a shared Google Form for qualitative notes.
- Schedule a 30-min debrief call after their session.
- Incentive: $25 gift card or equivalent (total ~$250).

### Go/No-Go for wider rollout
| Criterion | Threshold |
|---|---|
| False block rate | < 5% |
| Helpful rate | > 70% |
| Safety incidents per 100 Qs | < 10 (mostly rewrites, few blocks) |
| Upload success | 100% |
| Median latency (warm) | < 3 s |

If any criterion fails, iterate on safety thresholds / RAG config before inviting more users.

---

## 13. Deploying a brand-new instance via Render Blueprint

`render.yaml` at the repo root defines a complete free Web Service (`medai26` in Ohio by default) so you don't have to configure build/start/env vars by hand.

1. **Commit and push `render.yaml` + the app changes to `main`** — Render builds from GitHub, not from your local machine.
2. In Render: **New -> Blueprint** -> select the `Vinayakk777/MedAI` repo -> **Apply**.
3. Render prompts for the `sync: false` values from `render.yaml`:
   - `DATABASE_URL` (Neon pooled URL)
   - `GROQ_API_KEY`
   - `GOOGLE_AI_API_KEY` (free key enabling hybrid keyword + vector RAG)
   - `KINDE_DOMAIN`, `KINDE_CLIENT_ID`
   - `VITE_KINDE_DOMAIN`, `VITE_KINDE_CLIENT_ID`
   
   `USAGE_HASH_SALT` is generated automatically; `NODE_VERSION=22`, `PORT=5000`, `BASE_PATH=/`, `NODE_ENV=production`, `RUN_SCHEMA_CATCHUP=1` are preset.
4. **Kinde dashboard**: add the new callback URL `https://<new-service>.onrender.com/auth/callback` (and logout URL `https://<new-service>.onrender.com/`) under the SPA application's allowed URLs. Leave `VITE_KINDE_REDIRECT_URI` unset so it defaults to the new origin.
5. **Keep-alive**: `.github/workflows/keepalive.yml` pings `https://medai26.onrender.com` by default. Either rename the service to match, or set a repository variable `APP_URL` (Settings -> Secrets and variables -> Actions -> Variables) to your new service URL. Keep only one free instance warm — two always-awake free services exceed Render's 750 instance-hours/month.
6. **Verify**:
   - `GET https://<new-service>.onrender.com/api/healthz` -> `{"status":"ok"}`
   - `GET https://<new-service>.onrender.com/api/version` -> shows the deployed commit and `retrieval: "hybrid"` with `embeddingProvider: "google"` (or `"openai"`) when the embedding key is configured
   - Homepage loads and signing in redirects back to `/auth/callback`.
