import { Router, type IRouter } from "express";
import { HealthCheckResponse } from "@workspace/api-zod";

const router: IRouter = Router();

router.get("/healthz", (_req, res) => {
  const data = HealthCheckResponse.parse({ status: "ok" });
  res.json(data);
});

// Unauthenticated deploy marker. Render injects RENDER_GIT_COMMIT, so this
// makes it possible to confirm which commit is actually serving traffic, and
// whether the live service is running full hybrid retrieval or its keyword-only
// degradation when no embedding key is configured.
router.get("/version", (_req, res) => {
  const embeddingProvider = process.env.OPENAI_API_KEY
    ? "openai"
    : process.env.GOOGLE_AI_API_KEY
      ? "google"
      : "none";
  res.json({
    commit: process.env.RENDER_GIT_COMMIT ?? process.env.GIT_COMMIT ?? "unknown",
    retrieval: embeddingProvider === "none" ? "keyword-only" : "hybrid",
    embeddingProvider,
  });
});

export default router;
