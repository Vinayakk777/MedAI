/**
 * Privacy-respecting usage identifiers.
 *
 * - `visitorId` persists in localStorage and approximates one person/browser.
 * - `sessionId` lives in sessionStorage and resets when the tab closes.
 *
 * Both are random, contain no personal data, and are hashed server-side before
 * storage. If storage is unavailable (private mode, blocked cookies) we fall
 * back to an in-memory id for the lifetime of the page.
 */

const VISITOR_KEY = "medai.usage.visitor.v1";
const SESSION_KEY = "medai.usage.session.v1";

function randomId(): string {
  const cryptoApi = typeof globalThis !== "undefined" ? globalThis.crypto : undefined;
  if (cryptoApi?.randomUUID) {
    return cryptoApi.randomUUID().replace(/-/g, "");
  }
  // Fallback for old browsers: 32 hex characters, same shape as a UUID.
  let out = "";
  for (let i = 0; i < 32; i += 1) {
    out += Math.floor(Math.random() * 16).toString(16);
  }
  return out;
}

function readOrCreate(storage: Storage | null, key: string): string | null {
  if (!storage) return null;
  try {
    const existing = storage.getItem(key);
    if (existing && /^[A-Za-z0-9_-]{8,64}$/.test(existing)) return existing;
    const created = randomId();
    storage.setItem(key, created);
    return created;
  } catch {
    return null;
  }
}

let memoryVisitor: string | null = null;
let memorySession: string | null = null;

export interface UsageIds {
  visitorId: string;
  sessionId: string;
}

export function getUsageIds(): UsageIds {
  if (typeof window === "undefined") {
    return { visitorId: "server-side-usage", sessionId: "server-side-usage" };
  }

  let local: Storage | null = null;
  let session: Storage | null = null;
  try {
    local = window.localStorage;
  } catch {
    local = null;
  }
  try {
    session = window.sessionStorage;
  } catch {
    session = null;
  }

  const visitorId = readOrCreate(local, VISITOR_KEY) ?? (memoryVisitor ??= randomId());
  const sessionId = readOrCreate(session, SESSION_KEY) ?? (memorySession ??= randomId());
  return { visitorId, sessionId };
}
