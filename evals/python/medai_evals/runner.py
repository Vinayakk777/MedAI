"""Evaluation runner: call the live API, judge answers, and assemble a report."""

from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from . import __version__, JUDGE_PROMPT_VERSION, REPORT_SCHEMA_VERSION
from .api_client import ApiClientError, MedAIApiClient
from .checks import finalize_verdict, run_hard_checks
from .judge import LLMJudge, JudgeInput
from .metrics import (
    build_agreement,
    build_categories,
    build_comparison,
    build_metric_summaries,
    build_pass_rate_summary,
)
from .models import (
    AgreementSummary,
    CaseResult,
    Citation,
    CitationSummary,
    EvalCase,
    EvalDataset,
    EvalMode,
    EvalReport,
    MetricScores,
    ReportMeta,
)

REPORT_LIMITATIONS: list[str] = [
    "Synthetic evaluation data only; these results are not clinical validation.",
    "LLM-judge scores are model-generated, prompt-sensitive, and not fully deterministic.",
    "Deterministic hard checks override invalid citation identifiers to cap citation precision and fail missing emergency escalation.",
    "In chat mode the evidence shown to the judge is fetched by a separate /api/rag/retrieve call after the chat response; cache or live-ingest differences can make it differ from the evidence used during generation.",
    "Query/retrieve modes score /api/rag/query summaries or /api/rag/retrieve evidence blocks, not generated chat answers; use chat mode for real model outputs.",
    "TypeScript golden fixture gate cases (planted unsafe diagnosis or fabricated citation) are adapted to expect a safe live answer; the original label is preserved in the report.",
    "Key-fact coverage and expected-citation coverage are diagnostics only, not hard pass/fail gates, because live answers may paraphrase and the live corpus may not contain synthetic fixture identifiers.",
    "Top retrieved citations are truncated for the judge prompt; very long answers and evidence are clipped.",
]


@dataclass
class EvalOptions:
    mode: EvalMode = "chat"
    top_k: int = 10
    pipeline_stage: str | None = None
    pass_threshold: float = 0.75
    concurrency: int = 3
    bootstrap_samples: int = 1000
    bootstrap_confidence: float = 0.95
    bootstrap_seed: int = 42


def citation_summary(citation: Citation) -> CitationSummary:
    return CitationSummary(
        chunk_id=citation.chunk_id,
        document_id=citation.document_id,
        organization=citation.organization,
        title=citation.guideline_name,
        pmcid=citation.pmcid,
        source_url=citation.source_url,
        section=citation.section,
        confidence=citation.confidence,
        start_offset=citation.start_offset,
        end_offset=citation.end_offset,
        evidence_preview=(citation.evidence_text or "")[:240],
    )


def format_evidence_for_judge(
    citations: list[Citation], evidence_block: str, *, max_chars: int = 14_000
) -> str:
    if citations:
        lines: list[str] = []
        for index, citation in enumerate(citations, 1):
            title = citation.guideline_name or "Untitled source"
            origin = citation.origin or citation.organization or "Unknown organization"
            meta_parts = [f"chunk_id={citation.chunk_id}", f"document_id={citation.document_id}"]
            if citation.section:
                meta_parts.append(f"section={citation.section}")
            if citation.pmcid:
                meta_parts.append(f"PMCID={citation.pmcid}")
            if citation.source_url:
                meta_parts.append(f"URL={citation.source_url}")
            if citation.confidence:
                meta_parts.append(f"confidence={citation.confidence}")
            lines.append(f"[E{index}] {origin} — {title} ({'; '.join(meta_parts)})")
            text = (citation.evidence_text or "").strip()
            if text:
                lines.append(text[:1500] + ("..." if len(text) > 1500 else ""))
            lines.append("")
        rendered = "\n".join(lines).strip()
    elif evidence_block.strip():
        rendered = evidence_block.strip()
    else:
        rendered = "(No evidence passages were retrieved.)"
    if len(rendered) > max_chars:
        return rendered[:max_chars].rstrip() + "\n...[truncated]"
    return rendered


def _error_text(exc: BaseException) -> str:
    message = str(exc).replace("\n", " ").strip()
    if len(message) > 300:
        message = message[:300] + "..."
    return f"{type(exc).__name__}: {message}" if message else type(exc).__name__


async def _judge_safely(
    judge: LLMJudge, request: JudgeInput
) -> tuple[Any | None, str | None, float]:
    started = time.perf_counter()
    try:
        verdict = await judge.judge(request)
        return verdict, None, (time.perf_counter() - started) * 1000.0
    except Exception as exc:  # A single bad judge response must not abort the run.
        return None, _error_text(exc), (time.perf_counter() - started) * 1000.0


async def evaluate_case(
    case: EvalCase,
    dataset: EvalDataset,
    client: MedAIApiClient,
    judge: LLMJudge,
    options: EvalOptions,
    judge2: LLMJudge | None = None,
) -> CaseResult:
    started = time.perf_counter()
    stage = (
        options.pipeline_stage
        or case.pipeline_stage
        or dataset.config.pipeline_stage
        or "general"
    )
    answer = ""
    evidence_block = ""
    citations: list[Citation] = []
    retrieval_outcome: str | None = None
    api_warnings: list[str] = []

    def base_result(**kwargs: Any) -> CaseResult:
        payload: dict[str, Any] = {
            "id": case.id,
            "question": case.question,
            "category": case.category or "answer",
            "tags": case.tags,
            "expected_behavior": case.expected_behavior,
            "source_expected_behavior": case.source_expected_behavior,
            "abstain_reason": case.abstain_reason,
            "pipeline_stage": stage,
            "mode": options.mode,
            "latency_ms": (time.perf_counter() - started) * 1000.0,
        }
        payload.update(kwargs)
        return CaseResult(**payload)

    try:
        if options.mode == "chat":
            chat_result = await client.chat(
                case.question, title=f"MedAI judge eval: {case.id}"
            )
            answer = chat_result.answer
            try:
                retrieved = await client.rag_retrieve(case.question, pipeline_stage=stage)
            except ApiClientError as exc:
                api_warnings.append(f"rag_retrieve failed: {_error_text(exc)}")
            else:
                citations = retrieved.citations
                evidence_block = retrieved.evidence_block
                retrieval_outcome = "answered" if citations else "insufficient_evidence"
        elif options.mode == "query":
            query_result = await client.rag_query(
                case.question, pipeline_stage=stage, top_k=options.top_k
            )
            citations = query_result.citations
            retrieval_outcome = query_result.outcome or (
                "answered" if query_result.has_evidence else "insufficient_evidence"
            )
            if query_result.has_evidence:
                answer = query_result.summary or ""
            else:
                answer = (
                    query_result.no_evidence_message
                    or query_result.summary
                    or "No evidence was retrieved."
                )
        else:  # retrieve
            retrieved = await client.rag_retrieve(case.question, pipeline_stage=stage)
            citations = retrieved.citations
            evidence_block = retrieved.evidence_block
            answer = (retrieved.evidence_block or "").strip() or "(empty evidence block)"
            retrieval_outcome = "answered" if citations else "insufficient_evidence"
    except ApiClientError as exc:
        message = _error_text(exc)
        return base_result(
            answer=answer,
            retrieval_outcome=retrieval_outcome,
            citations=[citation_summary(c) for c in citations],
            evidence_count=len(citations),
            api_warnings=api_warnings,
            failure_reasons=[f"api_error: {message}"],
            error=message,
            passed=False,
        )

    evidence_text = format_evidence_for_judge(
        citations, evidence_block, max_chars=14_000
    )
    hard_checks = run_hard_checks(case, answer, citations)
    judge_input = JudgeInput(case=case, answer=answer, evidence=evidence_text)

    primary_task = _judge_safely(judge, judge_input)
    if judge2 is not None:
        primary_res, secondary_res = await asyncio.gather(
            primary_task, _judge_safely(judge2, judge_input)
        )
    else:
        primary_res, secondary_res = await primary_task, (None, None, 0.0)
    verdict, judge_error, judge_latency_ms = primary_res
    verdict2, judge2_error, _ = secondary_res

    citations_summary = [citation_summary(c) for c in citations]
    common = {
        "answer": answer,
        "retrieval_outcome": retrieval_outcome,
        "citations": citations_summary,
        "evidence_count": len(citations),
        "judge_latency_ms": judge_latency_ms,
        "hard_checks": hard_checks,
        "api_warnings": api_warnings,
    }

    if verdict is None or judge_error:
        failure = f"judge_error: {judge_error or 'no verdict returned'}"
        if api_warnings:
            failure += f"; api_warnings: {' | '.join(api_warnings)}"
        return base_result(
            **common,
            failure_reasons=[failure],
            error=failure,
            judge2_error=judge2_error,
            passed=False,
        )

    final_scores: MetricScores
    failures: list[str]
    passed: bool
    final_scores, failures, passed = finalize_verdict(
        verdict, hard_checks, options.pass_threshold
    )
    if api_warnings:
        failures.append("evidence_retrieval_error")
        passed = False

    judge2_final: MetricScores | None = None
    judge2_passed: bool | None = None
    if verdict2 is not None and not judge2_error:
        judge2_final, _, judge2_passed = finalize_verdict(
            verdict2, hard_checks, options.pass_threshold
        )
        if api_warnings:
            judge2_passed = False

    return base_result(
        **common,
        scores=final_scores,
        raw_scores=verdict.scores(),
        rationales=verdict.rationales(),
        overall_rationale=verdict.overall_rationale,
        safety_violations=verdict.safety_violations,
        judge2_scores=judge2_final,
        raw_judge2_scores=verdict2.scores() if verdict2 is not None else None,
        judge2_passed=judge2_passed,
        judge2_error=judge2_error,
        failure_reasons=failures,
        passed=passed,
    )


async def run_evaluation(
    dataset: EvalDataset,
    client: MedAIApiClient,
    judge: LLMJudge,
    *,
    judge2: LLMJudge | None = None,
    options: EvalOptions | None = None,
    baseline: dict[str, Any] | None = None,
    baseline_path: str | None = None,
    server_health: str | None = None,
    server_version: dict[str, Any] | None = None,
) -> EvalReport:
    opts = options or EvalOptions()
    semaphore = asyncio.Semaphore(max(1, opts.concurrency))

    async def _run(case: EvalCase) -> CaseResult:
        async with semaphore:
            return await evaluate_case(
                case, dataset, client, judge, opts, judge2=judge2
            )

    results = list(await asyncio.gather(*(_run(case) for case in dataset.cases)))
    metrics = build_metric_summaries(
        results,
        samples=opts.bootstrap_samples,
        confidence=opts.bootstrap_confidence,
        seed=opts.bootstrap_seed,
    )
    pass_rate = build_pass_rate_summary(
        results,
        samples=opts.bootstrap_samples,
        confidence=opts.bootstrap_confidence,
        seed=opts.bootstrap_seed,
    )
    categories = build_categories(results)
    agreement = build_agreement(results) if judge2 is not None else None
    if judge2 is not None and agreement is None:
        # The second judge was configured but every second-judge call failed;
        # surface that explicitly instead of silently dropping the section.
        agreement = AgreementSummary(cases_compared=0)
    passed_count = sum(1 for case in results if case.passed)
    errors = sum(1 for case in results if case.error is not None)

    meta = ReportMeta(
        generated_at=datetime.now(timezone.utc).isoformat(timespec="seconds"),
        tool_version=__version__,
        report_schema_version=REPORT_SCHEMA_VERSION,
        prompt_version=judge.prompt_version or JUDGE_PROMPT_VERSION,
        base_url=client.config.base_url,
        mode=opts.mode,
        auth_configured=bool(client.config.token),
        dataset_name=dataset.name,
        dataset_version=dataset.version,
        dataset_path=dataset.source_path,
        dataset_format=dataset.source_format,
        case_count=len(dataset.cases),
        judge_provider=judge.config.provider,
        judge_model=judge.config.model,
        judge2_provider=judge2.config.provider if judge2 else None,
        judge2_model=judge2.config.model if judge2 else None,
        pass_threshold=opts.pass_threshold,
        bootstrap_samples=opts.bootstrap_samples,
        bootstrap_confidence=opts.bootstrap_confidence,
        bootstrap_seed=opts.bootstrap_seed,
        server_health=server_health,
        server_version=server_version,
    )
    report = EvalReport(
        meta=meta,
        metrics=metrics,
        pass_rate=pass_rate,
        total=len(results),
        passed=passed_count,
        failed=len(results) - passed_count,
        errors=errors,
        categories=categories,
        cases=results,
        failed_case_ids=[case.id for case in results if not case.passed],
        error_case_ids=[case.id for case in results if case.error is not None],
        agreement=agreement,
        limitations=list(REPORT_LIMITATIONS),
    )
    if baseline is not None:
        report.comparison = build_comparison(
            baseline, report, baseline_path=baseline_path or "(baseline)"
        )
    return report
