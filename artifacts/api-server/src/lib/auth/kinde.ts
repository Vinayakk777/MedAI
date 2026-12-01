import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";

/**
 * Kinde access-token verification.
 *
 * Kinde issues RS256 access tokens signed by the environment domain. The
 * public keys are served from `${KINDE_DOMAIN}/.well-known/jwks` (note: no
 * `.json` suffix), so the API only needs the domain — not the client secret —
 * to verify requests.
 *
 * Config:
 *   KINDE_DOMAIN     — e.g. `https://yourbusiness.kinde.com`
 *   KINDE_CLIENT_ID  — optional; when set, tokens whose `azp` names a
 *                      different application in the same environment are rejected
 *   KINDE_AUDIENCE   — optional API audience configured in Kinde
 *
 * Most Kinde user access tokens have an empty `aud` array unless an API
 * audience is bound to the application, so audience verification is skipped
 * unless `KINDE_AUDIENCE` is explicitly set.
 */

let jwks: ReturnType<typeof createRemoteJWKSet> | null = null;
let jwksDomain: string | null = null;

function normalizeDomain(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, "");
  return trimmed.startsWith("http") ? trimmed : `https://${trimmed}`;
}

function getDomain(): string {
  const raw = process.env.KINDE_DOMAIN;
  if (!raw) throw new Error("Missing KINDE_DOMAIN env var");
  return normalizeDomain(raw);
}

function getJwks(domain: string) {
  if (!jwks || jwksDomain !== domain) {
    jwks = createRemoteJWKSet(new URL(`${domain}/.well-known/jwks`));
    jwksDomain = domain;
  }
  return jwks;
}

function getAudiences(): string[] {
  return (process.env.KINDE_AUDIENCE ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

/**
 * Verify a Kinde bearer token and return the Kinde user id (`sub`).
 * Returns null for missing/invalid/expired tokens rather than throwing, so
 * middleware can respond with a uniform 401.
 */
export async function verifyKindeToken(authHeader: string | undefined): Promise<string | null> {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;

  try {
    const domain = getDomain();
    const audiences = getAudiences();

    const { payload } = await jwtVerify(token, getJwks(domain), {
      issuer: domain,
      ...(audiences.length > 0 ? { audience: audiences } : {}),
      algorithms: ["RS256"],
    });

    // Without an API audience, tokens carry an empty `aud` array. Use `azp`
    // (the application that requested the token) to avoid accepting a token
    // issued for a different app in the same Kinde environment.
    if (audiences.length === 0) {
      const clientId = process.env.KINDE_CLIENT_ID?.trim();
      const authorizedParty = typeof payload.azp === "string" ? payload.azp : null;
      if (clientId && authorizedParty && authorizedParty !== clientId) return null;
    }

    return getSubject(payload);
  } catch {
    return null;
  }
}

function getSubject(payload: JWTPayload): string | null {
  return typeof payload.sub === "string" && payload.sub.length > 0 ? payload.sub : null;
}
