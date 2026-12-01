---
name: Supabase auth in this app
description: How authentication, API auth headers, and clinician access work in this app
---

Authentication is **Supabase** (email/password), not Clerk. Clerk code/deps have been removed.

**Frontend**
- `src/lib/supabase.tsx` exports `AuthProvider` / `useAuth`; the client is created from `VITE_SUPABASE_URL` + `VITE_SUPABASE_ANON_KEY`.
- `src/lib/api.ts` exports `apiFetch` / `apiStreamFetch`, and `installAuthenticatedFetch()` patches `window.fetch` so existing raw `fetch("/api/...")` calls automatically send `Authorization: Bearer <supabase access token>`.
- `setAuthTokenGetter` is wired to the Supabase session for the generated `@workspace/api-client-react` client.

**Backend**
- `src/middlewares/requireAuth.ts` verifies the bearer token with `verifySupabaseToken` (`src/lib/supabase/server.ts`).
- `clinician_profiles` membership + `patient_assignments` scope clinician data. `requireClinician` / `requireRole` enforce it.
- `DEV_AUTH_USER_ID` is a dev-only bypass guarded by `NODE_ENV !== "production"`.

**How to apply:** Never reintroduce Clerk. For new authenticated UI, either use `apiFetch` or rely on the patched fetch; for protected routes, gate on `useAuth` + an API check (see `components/clinician/ClinicianGate.tsx`).
