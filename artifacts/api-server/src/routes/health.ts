import { Router, type IRouter } from "express";
import { HealthCheckResponse } from "@workspace/api-zod";

const router: IRouter = Router();

router.get("/healthz", (_req, res) => {
  const data = HealthCheckResponse.parse({ status: "ok" });
  res.json(data);
});

// Unauthenticated deploy marker. Render injects RENDER_GIT_COMMIT, so this
// makes it possible to confirm which commit is actually serving traffic.
router.get("/version", (_req, res) => {
  res.json({
    commit: process.env.RENDER_GIT_COMMIT ?? process.env.GIT_COMMIT ?? "unknown",
  });
});

export default router;
