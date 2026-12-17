import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import healthRouter from "../../src/routes/health";

let server: Server;
let baseUrl: string;
const originalEnv = {
  OPENAI_API_KEY: process.env.OPENAI_API_KEY,
  GOOGLE_AI_API_KEY: process.env.GOOGLE_AI_API_KEY,
  RENDER_GIT_COMMIT: process.env.RENDER_GIT_COMMIT,
  GIT_COMMIT: process.env.GIT_COMMIT,
};

beforeAll(async () => {
  const app = express();
  app.use(healthRouter);
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(() => {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve())),
  );
});

describe("GET /version", () => {
  it("reports keyword-only retrieval when no embedding key is configured", async () => {
    delete process.env.OPENAI_API_KEY;
    delete process.env.GOOGLE_AI_API_KEY;
    process.env.RENDER_GIT_COMMIT = "abc123";

    const res = await fetch(`${baseUrl}/version`);
    expect(await res.json()).toEqual({
      commit: "abc123",
      retrieval: "keyword-only",
      embeddingProvider: "none",
    });
  });

  it("reports hybrid retrieval when Google AI embeddings are configured", async () => {
    delete process.env.OPENAI_API_KEY;
    process.env.GOOGLE_AI_API_KEY = "test-key";

    const res = await fetch(`${baseUrl}/version`);
    expect(await res.json()).toMatchObject({
      retrieval: "hybrid",
      embeddingProvider: "google",
    });
  });

  it("prefers OpenAI embeddings when both providers are configured", async () => {
    process.env.OPENAI_API_KEY = "test-openai";
    process.env.GOOGLE_AI_API_KEY = "test-google";

    const res = await fetch(`${baseUrl}/version`);
    expect(await res.json()).toMatchObject({
      retrieval: "hybrid",
      embeddingProvider: "openai",
    });
  });
});
