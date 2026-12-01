import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ userId: "user_123" as string | null }));

vi.mock("../../src/lib/supabase/server", () => ({
  verifySupabaseToken: async () => auth.userId,
}));

import { requireAuth } from "../../src/middlewares/requireAuth";

function createResponse() {
  const res: any = {
    statusCode: 200,
    body: undefined,
    status: vi.fn((code: number) => {
      res.statusCode = code;
      return res;
    }),
    json: vi.fn((body: unknown) => {
      res.body = body;
      return res;
    }),
  };
  return res;
}

/** `requireAuth` resolves the token asynchronously; let the microtask run. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("requireAuth", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    delete process.env.DEV_AUTH_USER_ID;
    process.env.NODE_ENV = "test";
    auth.userId = "user_123";
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("returns 401 when no authenticated user is present", async () => {
    auth.userId = null;
    const req: any = {};
    const res = createResponse();
    const next = vi.fn();

    requireAuth(req, res, next);
    await flush();

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.body).toEqual({ error: "Unauthorized" });
    expect(req.userId).toBeUndefined();
  });

  it("accepts a verified Supabase user id", async () => {
    const req: any = {};
    const next = vi.fn();

    requireAuth(req, createResponse(), next);
    await flush();

    expect(req.userId).toBe("user_123");
    expect(next).toHaveBeenCalledOnce();
  });

  it("rejects an empty user id", async () => {
    auth.userId = "";
    const res = createResponse();

    requireAuth({} as any, res, vi.fn());
    await flush();

    expect(res.status).toHaveBeenCalledWith(401);
  });

  it("honours the dev bypass outside production", async () => {
    process.env.DEV_AUTH_USER_ID = "dev_user";
    auth.userId = null;
    const req: any = {};
    const next = vi.fn();

    requireAuth(req, createResponse(), next);

    expect(req.userId).toBe("dev_user");
    expect(next).toHaveBeenCalledOnce();
  });

  it("ignores the dev bypass in production", async () => {
    process.env.NODE_ENV = "production";
    process.env.DEV_AUTH_USER_ID = "dev_user";
    auth.userId = null;
    const res = createResponse();

    requireAuth({} as any, res, vi.fn());
    await flush();

    expect(res.status).toHaveBeenCalledWith(401);
  });
});
