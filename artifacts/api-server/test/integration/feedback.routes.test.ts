import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const dbHolder = vi.hoisted(() => ({ mock: null as any }));
const auth = vi.hoisted(() => ({ userId: "user-a" as string | null }));

vi.mock("@workspace/db", async () => {
  const { createWorkspaceDbMock } = await import("../helpers/workspaceDbMock");
  const mock = createWorkspaceDbMock();
  dbHolder.mock = mock;
  return mock;
});

vi.mock("drizzle-orm", async () => await import("../helpers/drizzleMock"));

vi.mock("../../src/lib/auth/kinde", () => ({
  verifyKindeToken: async () => auth.userId,
}));

import feedbackRouter from "../../src/routes/feedback";
import productInsightsRouter from "../../src/routes/product-insights";

const fake = () => dbHolder.mock.db.__fake;

const CONVERSATION_ID = "11111111-1111-4111-8111-111111111111";

function seedConversation(overrides: Record<string, any> = {}) {
  return fake().seed("conversations", {
    id: CONVERSATION_ID,
    userId: "user-a",
    title: "Headache",
    createdAt: new Date("2026-12-01T00:00:00Z"),
    ...overrides,
  })[0];
}

function seedAdmin(role = "admin") {
  return fake().seed("clinicianProfiles", {
    id: "profile-1",
    userId: "user-a",
    role,
    fullName: "Test Admin",
    isActive: true,
    createdAt: new Date("2026-12-01T00:00:00Z"),
  })[0];
}

function createApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as any).log = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    next();
  });
  app.use(feedbackRouter);
  app.use(productInsightsRouter);
  app.use((err: any, _req: any, res: any, _next: any) => {
    res.status(500).json({ error: String(err) });
  });
  return app;
}

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve())),
  );
});

beforeEach(() => {
  fake().clear();
  auth.userId = "user-a";
});

async function request(path: string, init?: RequestInit) {
  const res = await fetch(`${baseUrl}${path}`, init);
  const text = await res.text();
  let body: any = text;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    // leave as text
  }
  return { status: res.status, text, body };
}

function jsonRequest(method: string, body?: unknown): RequestInit {
  return {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  };
}

function validFeedback(overrides: Record<string, unknown> = {}) {
  return {
    conversationId: CONVERSATION_ID,
    messageId: "msg-1",
    rating: "down",
    note: "It missed my medication question.",
    ...overrides,
  };
}

describe("POST /api/feedback", () => {
  it("persists a vote for a conversation owned by the user", async () => {
    seedConversation();

    const res = await request("/feedback", jsonRequest("POST", validFeedback()));

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ ok: true, rating: "down" });
    const rows = fake().getRows("answerFeedback");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      userId: "user-a",
      conversationId: CONVERSATION_ID,
      messageId: "msg-1",
      rating: "down",
      note: "It missed my medication question.",
    });
  });

  it("updates the existing vote instead of creating a duplicate", async () => {
    seedConversation();

    await request("/feedback", jsonRequest("POST", validFeedback()));
    const second = await request(
      "/feedback",
      jsonRequest("POST", validFeedback({ rating: "up", note: "Actually it was fine." })),
    );

    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({ ok: true, rating: "up" });
    const rows = fake().getRows("answerFeedback");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ rating: "up", note: "Actually it was fine." });
  });

  it("rejects an unknown rating", async () => {
    seedConversation();
    const res = await request(
      "/feedback",
      jsonRequest("POST", validFeedback({ rating: "maybe" })),
    );
    expect(res.status).toBe(400);
    expect(fake().getRows("answerFeedback")).toHaveLength(0);
  });

  it("rejects notes longer than 1000 characters", async () => {
    seedConversation();
    const res = await request(
      "/feedback",
      jsonRequest("POST", validFeedback({ note: "x".repeat(1001) })),
    );
    expect(res.status).toBe(400);
  });

  it("refuses to attach feedback to someone else's conversation", async () => {
    seedConversation({ userId: "user-b" });
    const res = await request("/feedback", jsonRequest("POST", validFeedback()));
    expect(res.status).toBe(404);
    expect(fake().getRows("answerFeedback")).toHaveLength(0);
  });

  it("requires authentication", async () => {
    seedConversation();
    auth.userId = null;
    const res = await request("/feedback", jsonRequest("POST", validFeedback()));
    expect(res.status).toBe(401);
  });
});

describe("GET /api/feedback", () => {
  it("returns only the signed-in user's votes for the conversation", async () => {
    seedConversation();
    fake().seed("answerFeedback", [
      {
        id: "fb-1",
        userId: "user-a",
        conversationId: CONVERSATION_ID,
        messageId: "msg-1",
        rating: "down",
        note: "Too vague",
      },
      {
        id: "fb-2",
        userId: "user-b",
        conversationId: CONVERSATION_ID,
        messageId: "msg-2",
        rating: "up",
        note: null,
      },
    ]);

    const res = await request(`/feedback?conversationId=${CONVERSATION_ID}`);
    expect(res.status).toBe(200);
    expect(res.body.feedback).toHaveLength(1);
    expect(res.body.feedback[0]).toMatchObject({ messageId: "msg-1", rating: "down" });
  });

  it("requires a valid conversation id", async () => {
    const res = await request("/feedback?conversationId=nope");
    expect(res.status).toBe(400);
  });
});

describe("GET /api/feedback/summary", () => {
  it("returns 403 for non-admins", async () => {
    seedAdmin("patient");
    const res = await request("/feedback/summary");
    expect(res.status).toBe(403);
  });

  it("aggregates votes and written notes for admins", async () => {
    seedAdmin("admin");
    fake().seed("answerFeedback", [
      {
        id: "fb-1",
        userId: "user-a",
        conversationId: CONVERSATION_ID,
        messageId: "msg-1",
        rating: "up",
        note: null,
        createdAt: new Date("2026-12-02T00:00:00Z"),
      },
      {
        id: "fb-2",
        userId: "user-a",
        conversationId: CONVERSATION_ID,
        messageId: "msg-2",
        rating: "down",
        note: "Wrong dose",
        createdAt: new Date("2026-12-03T00:00:00Z"),
      },
    ]);

    const res = await request("/feedback/summary");
    expect(res.status).toBe(200);
    expect(res.body.totals).toMatchObject({ up: 1, down: 1, total: 2, helpfulRate: 0.5 });
    expect(res.body.recentNotes).toHaveLength(1);
    expect(res.body.recentNotes[0].note).toBe("Wrong dose");
  });
});

describe("GET /api/product-insights/usage", () => {
  it("counts distinct visitors and sessions per window", async () => {
    seedAdmin("admin");
    const today = new Date().toISOString().slice(0, 10);
    fake().seed("usageDaily", [
      { id: "u1", day: today, visitorHash: "v1", sessionHash: "s1", requests: 4 },
      { id: "u2", day: today, visitorHash: "v1", sessionHash: "s2", requests: 2 },
      { id: "u3", day: today, visitorHash: "v2", sessionHash: "s3", requests: 1 },
    ]);

    const res = await request("/product-insights/usage");
    expect(res.status).toBe(200);
    expect(res.body.today).toMatchObject({ users: 2, sessions: 3, requests: 7 });
    expect(res.body.allTime.users).toBe(2);
    expect(res.body.series).toHaveLength(1);
  });
});
