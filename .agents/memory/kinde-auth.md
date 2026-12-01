---
name: Kinde auth in this app
description: How authentication, API auth headers, and clinician access work in this app
---

Authentication is **Kinde** (hosted sign-in/sign-up). The Supabase auth client and Clerk code have both been removed.

**Frontend**
- `src/lib/auth.tsx` wraps `KindeProvider` and exposes `AuthProvider` / `useAuth` in the app's existing shape. Env: `VITE_KINDE_DOMAIN`, `VITE_KINDE_CLIENT_ID` (optional `VITE_KINDE_AUDIENCE`, `VITE_KINDE_REDIRECT_URI`).
- `src/lib/auth-token.ts` holds a token-getter registry so `src/lib/api.ts` can read the Kinde access token without a circular import.
- `src/lib/api.ts` exports `apiFetch` / `apiStreamFetch`, and `installAuthenticatedFetch()` patches `window.fetch` so existing raw `fetch("/api/...")` calls automatically send `Authorization: Bearer <kinde access token>`.
- `setAuthTokenGetter` is wired to the Kinde token for the generated `@workspace/api-client-react` client.
- OAuth callback route: `/auth/callback` (`src/pages/AuthCallbackPage.tsx`).

**Backend**
- `src/lib/auth/kinde.ts` exports `verifyKindeToken`, which verifies RS256 JWTs against `${KINDE_DOMAIN}/.well-known/jwks.json` with `jose` and returns the Kinde user id (`sub`).
- `src/middlewares/requireAuth.ts` calls `verifyKindeToken`.
- `clinician_profiles` membership + `patient_assignments` scope clinician data. `requireClinician` / `requireRole` enforce it.
- `DEV_AUTH_USER_ID` is a dev-only bypass guarded by `NODE_ENV !== "production"`.
- WebSocket auth accepts `?token=` as well as the Authorization header.

**How to apply:** Never reintroduce Supabase auth or Clerk. For new authenticated UI, either use `apiFetch` or rely on the patched fetch; for protected routes, gate on `useAuth` + an API check (see `components/clinician/ClinicianGate.tsx`). User ids are Kinde `sub` values (`kp_...`), not Supabase UUIDs.
