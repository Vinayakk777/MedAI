/**
 * Small registry that lets non-React code (`api.ts`) read the current Kinde
 * access token without importing the React auth provider (which would create
 * a circular dependency).
 *
 * The provider in `auth.tsx` registers a getter on mount; until then the token
 * is treated as missing and requests are sent unauthenticated.
 */
export type AccessTokenGetter = () => Promise<string | null> | string | null;

let tokenGetter: AccessTokenGetter | null = null;

export function setAccessTokenGetter(getter: AccessTokenGetter | null): void {
  tokenGetter = getter;
}

/** Current Kinde access token, or null when signed out / unconfigured. */
export async function getAccessToken(): Promise<string | null> {
  if (!tokenGetter) return null;
  try {
    return (await tokenGetter()) ?? null;
  } catch {
    return null;
  }
}
