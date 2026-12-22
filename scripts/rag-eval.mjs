#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

/**
 * Run the RAG golden evaluation.
 *
 * Usage:
 *   pnpm run eval:rag
 *   pnpm run eval:rag --embeddings=real
 *   pnpm run eval:rag --embeddings=both
 *
 * Fixture mode is the offline CI default. Real mode requires
 * OPENAI_API_KEY or GOOGLE_AI_API_KEY. "both" runs the fixture suite and the
 * real-embedding suite, then writes the comparison report.
 */

const args = process.argv.slice(2);
let embeddings = "fixture";
const passthrough = [];

for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === "--") {
    continue;
  } else if (arg === "--embeddings" || arg === "-e") {
    embeddings = args[index + 1] ?? "";
    index += 1;
  } else if (arg.startsWith("--embeddings=")) {
    embeddings = arg.slice("--embeddings=".length);
  } else {
    passthrough.push(arg);
  }
}

embeddings = embeddings.trim().toLowerCase();
if (!["fixture", "real", "both"].includes(embeddings)) {
  console.error(
    `Unknown --embeddings value "${embeddings}". Use "fixture", "real", or "both".`,
  );
  process.exit(2);
}

if (embeddings !== "fixture" && !process.env.OPENAI_API_KEY && !process.env.GOOGLE_AI_API_KEY) {
  console.error(
    "Real-embedding eval requires OPENAI_API_KEY or GOOGLE_AI_API_KEY.",
  );
  process.exit(2);
}

// Resolve Vitest's JS entry point and invoke it with the current Node binary.
// This avoids spawning a Windows .cmd shim (which requires a shell) and keeps
// the runner cross-platform without a shell-quoting layer.
const require = createRequire(import.meta.url);
const vitestEntry = require.resolve("vitest/vitest.mjs");
const child = spawn(
  process.execPath,
  [
    vitestEntry,
    "run",
    "--config",
    "vitest.eval.config.ts",
    "--reporter=verbose",
    ...passthrough,
  ],
  {
    stdio: "inherit",
    env: { ...process.env, RAG_EVAL_EMBEDDINGS: embeddings },
  },
);

child.on("error", (error) => {
  console.error(error);
  process.exit(1);
});

child.on("exit", (code, signal) => {
  if (signal) {
    console.error(`RAG eval terminated by ${signal}`);
    process.exit(1);
  }
  process.exit(code ?? 1);
});
