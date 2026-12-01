/**
 * Small registry that lets non-React code (`api.ts`) read the current Kinde
 * access token without importing the React auth provider (which would create
 * a circular dependency).
 *
 * The provider in `auth.tsx` registers a getter on mount. Requests that fire
 * during the very first render (before that effect runs) wait briefly for the
 * getter instead of being sent unauthenticated and failing with a 401.
 */
export type AccessTokenGetter = () => Promise<string | null> | string | null;

/** How long an early request waits for the provider to register its getter. */
const GETTER_WAIT_MS = 5_000;

let tokenGetter: AccessTokenGetter | null = null;
let waiting: Array<() => void> = [];

export function setAccessTokenGetter(getter: AccessTokenGetter | null): void {
  tokenGetter = getter;
  if (!getter) return;
  const resolvers = waiting;
  waiting = [];
  for (const resolve of resolvers) resolve();
}

function waitForGetter(): Promise<void> {
  if (tokenGetter) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      waiting = waiting.filter((entry) => entry !== done);
      resolve();
    };
    const timer = setTimeout(done, GETTER_WAIT_MS);
    waiting.push(done);
  });
}

/** Current Kinde access token, or null when signed out / unconfigured. */
export async function getAccessToken(): Promise<string | null> {
  if (!tokenGetter) await waitForGetter();
  if (!tokenGetter) return null;
  try {
    return (await tokenGetter()) ?? null;
  } catch {
    return null;
  }
}
