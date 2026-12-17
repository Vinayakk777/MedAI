import { getAccessToken } from "./auth-token";
import { getUsageIds } from "./usage-id";

/**
 * Thrown by `apiFetch` for non-2xx responses. Callers can branch on `status`
 * without having to re-read the response body.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly body: string;

  constructor(status: number, body: string) {
    super(body || `API ${status}`);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

async function withAuthHeaders(init: RequestInit = {}): Promise<Headers> {
  const headers = new Headers(init.headers);
  const token = await getAccessToken();
  if (token && !headers.has("authorization")) {
    headers.set("authorization", `Bearer ${token}`);
  }
  if (init.body && !(init.body instanceof FormData) && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  // Pseudonymous usage counters. The server hashes these before storing them.
  const usage = getUsageIds();
  if (!headers.has("x-usage-visitor")) headers.set("x-usage-visitor", usage.visitorId);
  if (!headers.has("x-usage-session")) headers.set("x-usage-session", usage.sessionId);
  return headers;
}

/**
 * `fetch` wrapper that attaches the signed-in user's Kinde access token and turns
 * non-2xx responses into `ApiError`s. Use this for every authenticated API
 * call so the backend's `requireAuth` middleware can identify the user.
 */
export async function apiFetch<T>(input: string, init: RequestInit = {}): Promise<T> {
  const headers = await withAuthHeaders(init);
  const res = await fetch(input, { ...init, headers });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new ApiError(res.status, body);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/**
 * Streaming counterpart to `apiFetch` for SSE endpoints. The caller owns the
 * response body; auth and status handling happen here.
 */
export async function apiStreamFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const headers = await withAuthHeaders(init);
  const res = await fetch(input, { ...init, headers });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new ApiError(res.status, body);
  }
  return res;
}

let authenticatedFetchInstalled = false;

/**
 * Adds the Kinde bearer token to same-origin `/api` fetches.
 *
 * The app has a lot of existing `fetch("/api/...")` call sites. Patching once
 * keeps every one of them authenticated (including SSE bodies) without
 * rewriting each component, while `apiFetch` remains available for new code
 * that wants typed errors.
 */
export function installAuthenticatedFetch(): void {
  if (authenticatedFetchInstalled || typeof window === "undefined") return;
  authenticatedFetchInstalled = true;

  const originalFetch = window.fetch.bind(window);

  window.fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    const isApiRequest = url.startsWith("/api/") || url.startsWith(`${window.location.origin}/api/`);
    if (!isApiRequest) return originalFetch(input, init);

    const headers = new Headers(init.headers);
    if (!headers.has("authorization")) {
      const token = await getAccessToken();
      if (token) headers.set("authorization", `Bearer ${token}`);
    }

    return originalFetch(input, { ...init, headers });
  };
}

