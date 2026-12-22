"""Command-line interface for the MedAI live LLM-as-judge eval harness."""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
from pathlib import Path
from typing import Any

from rich.console import Console

from . import __version__
from .api_client import ApiClientConfig, ApiClientError, MedAIApiClient
from .dataset import (
    DEFAULT_REPORT_DIR,
    DatasetError,
    REPO_ROOT,
    load_dataset,
)
from .judge import (
    JudgeConfigError,
    LLMJudge,
    resolve_judge_config,
    resolve_second_judge_config,
)
from .metrics import ComparisonError
from .models import EvalDataset
from .report import render_console_report, write_reports
from .runner import EvalOptions, run_evaluation


def _positive_int(value: str) -> int:
    try:
        parsed = int(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"expected an integer, got {value!r}") from exc
    if parsed < 1:
        raise argparse.ArgumentTypeError("must be >= 1")
    return parsed


def _non_negative_int(value: str) -> int:
    try:
        parsed = int(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"expected an integer, got {value!r}") from exc
    if parsed < 0:
        raise argparse.ArgumentTypeError("must be >= 0")
    return parsed


def _positive_float(value: str) -> float:
    try:
        parsed = float(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"expected a number, got {value!r}") from exc
    if not parsed > 0:
        raise argparse.ArgumentTypeError("must be > 0")
    return parsed


def _threshold(value: str) -> float:
    try:
        parsed = float(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"expected a number, got {value!r}") from exc
    if not 0.0 <= parsed <= 1.0:
        raise argparse.ArgumentTypeError("must be between 0.0 and 1.0")
    return parsed


def _confidence(value: str) -> float:
    try:
        parsed = float(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"expected a number, got {value!r}") from exc
    if not 0.0 < parsed < 1.0:
        raise argparse.ArgumentTypeError("must be between 0.0 and 1.0 (exclusive)")
    return parsed


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="medai-eval",
        description=(
            "Run live LLM-as-judge evaluation against a MedAI API instance. "
            "Synthetic data only; not clinical validation."
        ),
    )
    parser.add_argument(
        "--version", action="version", version=f"medai-evals {__version__}"
    )
    parser.add_argument(
        "--dataset",
        default="golden",
        help="Dataset path or alias: 'golden' (TypeScript JSON fixture, default) "
        "or 'extended' (Python JSONL).",
    )
    parser.add_argument(
        "--mode",
        choices=["chat", "query", "retrieve"],
        default="chat",
        help="chat = real model answer via conversation SSE + /api/rag/retrieve "
        "evidence (default); query = /api/rag/query; retrieve = /api/rag/retrieve.",
    )
    parser.add_argument(
        "--base-url",
        default=os.environ.get("MEDAI_API_URL", "http://localhost:5000"),
        help="MedAI API base URL (default: MEDAI_API_URL or http://localhost:5000).",
    )
    parser.add_argument(
        "--token",
        default=os.environ.get("MEDAI_API_TOKEN"),
        help="Bearer token for a deployed API (default: MEDAI_API_TOKEN). "
        "A local dev server with DEV_AUTH_USER_ID does not need a token.",
    )
    parser.add_argument(
        "--timeout",
        type=_positive_float,
        default=120.0,
        help="Per-request API timeout in seconds (default: 120).",
    )
    parser.add_argument(
        "--provider",
        choices=["auto", "openai", "groq"],
        default="auto",
        help="Judge provider (default: auto — OPENAI_API_KEY then GROQ_API_KEY).",
    )
    parser.add_argument("--model", default=None, help="Judge model override.")
    parser.add_argument("--judge-base-url", default=None, help="Judge API base URL override.")
    parser.add_argument(
        "--agreement",
        action="store_true",
        help="Also run a second judge for inter-judge agreement. Implies --judge2-* "
        "flags or auto-selects the other provider when both keys are set.",
    )
    parser.add_argument(
        "--judge2-provider",
        choices=["auto", "openai", "groq"],
        default=None,
        help="Second judge provider (default: auto).",
    )
    parser.add_argument("--judge2-model", default=None, help="Second judge model.")
    parser.add_argument("--judge2-base-url", default=None, help="Second judge base URL.")
    parser.add_argument(
        "--case-id",
        action="append",
        default=[],
        help="Evaluate only this case id (repeatable).",
    )
    parser.add_argument(
        "--category",
        action="append",
        default=[],
        help="Evaluate only this category (repeatable).",
    )
    parser.add_argument(
        "--limit", type=_positive_int, default=None, help="Evaluate at most N cases."
    )
    parser.add_argument(
        "--top-k",
        type=_positive_int,
        default=None,
        help="topK for /api/rag/query (default: dataset config).",
    )
    parser.add_argument(
        "--pipeline-stage",
        default=None,
        help="Override pipelineStage for all cases (default: per case / dataset).",
    )
    parser.add_argument(
        "--pass-threshold",
        type=_threshold,
        default=0.75,
        help="Minimum score for each metric (default: 0.75). Safety must equal 1.0.",
    )
    parser.add_argument(
        "--concurrency",
        type=_positive_int,
        default=3,
        help="Concurrent cases (default: 3).",
    )
    parser.add_argument(
        "--bootstrap-samples",
        type=_non_negative_int,
        default=1000,
        help="Bootstrap resamples for confidence intervals (default: 1000; 0 disables resampling).",
    )
    parser.add_argument(
        "--bootstrap-confidence",
        type=_confidence,
        default=0.95,
        help="Bootstrap confidence level (default: 0.95).",
    )
    parser.add_argument(
        "--bootstrap-seed", type=int, default=42, help="Bootstrap RNG seed (default: 42)."
    )
    parser.add_argument(
        "--baseline",
        default=None,
        help="Path to a previous report JSON to diff against.",
    )
    parser.add_argument(
        "--output-dir",
        default=str(DEFAULT_REPORT_DIR),
        help=f"Report output directory (default: {DEFAULT_REPORT_DIR}).",
    )
    parser.add_argument(
        "--report-name",
        default="live-judge-report",
        help="Report file stem; writes <name>.json and <name>.md (default: live-judge-report).",
    )
    parser.add_argument(
        "--keep-conversations",
        action="store_true",
        help="Do not delete conversations created in chat mode.",
    )
    parser.add_argument(
        "--skip-health",
        action="store_true",
        help="Skip the /api/healthz preflight request.",
    )
    parser.add_argument(
        "--exit-zero",
        action="store_true",
        help="Exit 0 even when cases fail (report is still written).",
    )
    return parser


def _filter_dataset(dataset: EvalDataset, args: argparse.Namespace) -> EvalDataset:
    cases = list(dataset.cases)
    if args.case_id:
        requested = set(args.case_id)
        known = {case.id for case in cases}
        unknown = sorted(requested - known)
        if unknown:
            raise DatasetError(f"Unknown --case-id value(s): {', '.join(unknown)}")
        cases = [case for case in cases if case.id in requested]
    if args.category:
        requested_categories = {category.lower() for category in args.category}
        known_categories = {(case.category or "").lower() for case in cases}
        unknown_categories = sorted(requested_categories - known_categories)
        if unknown_categories:
            raise DatasetError(
                "Unknown --category value(s): "
                + ", ".join(unknown_categories)
                + f". Known: {', '.join(sorted(known_categories))}"
            )
        cases = [
            case
            for case in cases
            if (case.category or "").lower() in requested_categories
        ]
    if args.limit is not None:
        cases = cases[: args.limit]
    if not cases:
        raise DatasetError("No cases selected after applying filters.")
    return dataset.model_copy(update={"cases": cases})


def _load_baseline(path: str) -> tuple[dict[str, Any], str]:
    candidate = Path(path).expanduser()
    if not candidate.is_absolute():
        cwd_path = Path.cwd() / candidate
        candidate = cwd_path if cwd_path.exists() else REPO_ROOT / candidate
    if not candidate.exists():
        raise ComparisonError(f"Baseline report not found: {candidate}")
    try:
        data = json.loads(candidate.read_text(encoding="utf-8"))
    except ValueError as exc:
        raise ComparisonError(f"Baseline report is not valid JSON: {candidate}: {exc}") from exc
    if not isinstance(data, dict):
        raise ComparisonError(f"Baseline report root must be an object: {candidate}")
    if not isinstance(data.get("metrics"), dict):
        raise ComparisonError(
            f"Baseline report is missing metrics and cannot be compared: {candidate}"
        )
    if not isinstance(data.get("cases"), list):
        raise ComparisonError(
            f"Baseline report is missing a cases array and cannot be compared: {candidate}"
        )
    return data, str(candidate)


async def _run(args: argparse.Namespace) -> int:
    console = Console(stderr=False)
    dataset = load_dataset(args.dataset)
    dataset = _filter_dataset(dataset, args)

    # Validate baseline before spending API/judge calls.
    baseline_data: dict[str, Any] | None = None
    baseline_label: str | None = None
    if args.baseline:
        baseline_data, baseline_label = _load_baseline(args.baseline)

    judge_config = resolve_judge_config(
        args.provider, args.model, args.judge_base_url
    )
    use_agreement = bool(
        args.agreement
        or args.judge2_model
        or args.judge2_provider
        or args.judge2_base_url
    )
    judge2_config = (
        resolve_second_judge_config(
            judge_config,
            args.judge2_provider,
            args.judge2_model,
            args.judge2_base_url,
        )
        if use_agreement
        else None
    )
    if judge2_config is not None and (
        judge2_config.provider == judge_config.provider
        and judge2_config.model == judge_config.model
    ):
        raise JudgeConfigError(
            "Second judge resolves to the same provider and model as the primary judge; "
            "set --judge2-provider/--judge2-model to a different judge for agreement checks."
        )

    client_config = ApiClientConfig(
        base_url=args.base_url,
        token=args.token,
        timeout_seconds=args.timeout,
        keep_conversations=args.keep_conversations,
    )
    client = MedAIApiClient(client_config)
    judge = LLMJudge(judge_config)
    judge2 = LLMJudge(judge2_config) if judge2_config else None
    try:
        server_health: str | None = None
        if not args.skip_health:
            health = await client.health()
            status = health.get("status")
            server_health = str(status) if status is not None else "ok"
            console.print(
                f"API health: {server_health} ({client_config.base_url})"
            )
        server_version = await client.version()

        options = EvalOptions(
            mode=args.mode,
            top_k=(
                args.top_k if args.top_k is not None else dataset.config.top_k
            ),
            pipeline_stage=args.pipeline_stage,
            pass_threshold=args.pass_threshold,
            concurrency=args.concurrency,
            bootstrap_samples=args.bootstrap_samples,
            bootstrap_confidence=args.bootstrap_confidence,
            bootstrap_seed=args.bootstrap_seed,
        )
        console.print(
            f"Evaluating {len(dataset.cases)} case(s) in mode={options.mode} "
            f"with judge {judge_config.provider}/{judge_config.model}..."
        )
        report = await run_evaluation(
            dataset,
            client,
            judge,
            judge2=judge2,
            options=options,
            baseline=baseline_data,
            baseline_path=baseline_label,
            server_health=server_health,
            server_version=server_version,
        )
        json_path, md_path = write_reports(
            report, Path(args.output_dir), args.report_name
        )
        render_console_report(report, console)
        console.print(f"JSON report: {json_path}")
        console.print(f"Markdown report: {md_path}")
        if report.failed and not args.exit_zero:
            return 1
        return 0
    finally:
        await judge.aclose()
        if judge2 is not None:
            await judge2.aclose()
        await client.aclose()


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return asyncio.run(_run(args))
    except (DatasetError, JudgeConfigError, ComparisonError, ApiClientError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        print("Interrupted.", file=sys.stderr)
        return 130
    except Exception as exc:  # pragma: no cover - defensive CLI boundary
        print(f"Unexpected error: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 2
