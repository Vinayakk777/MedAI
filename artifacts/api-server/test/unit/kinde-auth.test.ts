import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  payload: { sub: "kp_user" } as Record<string, unknown>,
  verifyError: null as Error | null,
  options: null as any,
  token: null as string | null,
}));

vi.mock("jose", () => ({
  createRemoteJWKSet: vi.fn(() => "jwks"),
  jwtVerify: vi.fn(async (token: string, _jwks: unknown, options: any) => {
    state.token = token;
    state.options = options;
    if (state.verifyError) throw state.verifyError;
    return { payload: state.payload };
  }),
}));

import { verifyKindeToken } from "../../src/lib/auth/kinde";

describe("verifyKindeToken", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.KINDE_DOMAIN = "https://medai.kinde.com";
    delete process.env.KINDE_AUDIENCE;
    delete process.env.KINDE_CLIENT_ID;
    state.payload = { sub: "kp_user" };
    state.verifyError = null;
    state.token = null;
    state.options = null;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("rejects missing or malformed authorization headers", async () => {
    expect(await verifyKindeToken(undefined)).toBeNull();
    expect(await verifyKindeToken("Basic abc")).toBeNull();
    expect(await verifyKindeToken("Bearer   ")).toBeNull();
  });

  it("returns the subject from a verified token", async () => {
    expect(await verifyKindeToken("Bearer good-token")).toBe("kp_user");
    expect(state.token).toBe("good-token");
    expect(state.options.issuer).toBe("https://medai.kinde.com");
    expect(state.options.algorithms).toEqual(["RS256"]);
  });

  it("normalizes a domain without a scheme and trailing slash", async () => {
    process.env.KINDE_DOMAIN = "medai.kinde.com/";
    await verifyKindeToken("Bearer good-token");
    expect(state.options.issuer).toBe("https://medai.kinde.com");
  });

  it("returns null when verification throws", async () => {
    state.verifyError = new Error("bad signature");
    expect(await verifyKindeToken("Bearer bad")).toBeNull();
  });

  it("returns null when the subject is missing", async () => {
    state.payload = {};
    expect(await verifyKindeToken("Bearer good-token")).toBeNull();
  });

  it("rejects tokens issued for a different app when KINDE_CLIENT_ID is set", async () => {
    process.env.KINDE_CLIENT_ID = "client_app";

    state.payload = { sub: "kp_user", azp: "other_app" };
    expect(await verifyKindeToken("Bearer good-token")).toBeNull();

    state.payload = { sub: "kp_user", azp: "client_app" };
    expect(await verifyKindeToken("Bearer good-token")).toBe("kp_user");
  });

  it("passes an explicitly configured audience to verification", async () => {
    process.env.KINDE_AUDIENCE = "medai-api";
    await verifyKindeToken("Bearer good-token");
    expect(state.options.audience).toEqual(["medai-api"]);
  });

  it("returns null when KINDE_DOMAIN is missing", async () => {
    delete process.env.KINDE_DOMAIN;
    expect(await verifyKindeToken("Bearer good-token")).toBeNull();
  });
});
