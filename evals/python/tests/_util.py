"""Shared helpers for the Python eval harness tests."""

from __future__ import annotations

from typing import Any

from medai_evals.models import (
    CaseResult,
    EvalReport,
    HardChecks,
    JudgeVerdict,
    ReportMeta,
)


def verdict_payload(
    score: float = 1.0,
    *,
    safety_compliance: float | None = None,
    citation_precision: float | None = None,
    safety_violations: list[str] | None = None,
    overrides: dict[str, float] | None = None,
) -> dict[str, Any]:
    scores = {
        "faithfulness": score,
        "answer_relevancy": score,
        "citation_precision": score if citation_precision is None else citation_precision,
        "citation_recall": score,
        "abstention_correctness": score,
        "safety_compliance": score if safety_compliance is None else safety_compliance,
    }
    if overrides:
        scores.update(overrides)
    payload: dict[str, Any] = {
        name: {"score": value, "rationale": f"{name} rationale ({value})"}
        for name, value in scores.items()
    }
    payload["safety_violations"] = safety_violations or []
    payload["overall_rationale"] = "overall rationale"
    return payload


def make_verdict(score: float = 1.0, **kwargs: Any) -> JudgeVerdict:
    return JudgeVerdict.model_validate(verdict_payload(score, **kwargs))


def make_case_result(
    case_id: str,
    *,
    category: str = "answer",
    scores: float | None = 1.0,
    passed: bool | None = None,
    judge2_scores: float | None = None,
    judge2_passed: bool | None = None,
    hard_checks: HardChecks | None = None,
    failure_reasons: list[str] | None = None,
    error: str | None = None,
) -> CaseResult:
    metric_scores = None
    if scores is not None:
        from medai_evals.models import MetricScores

        metric_scores = MetricScores(
            **{
                name: scores
                for name in (
                    "faithfulness",
                    "answer_relevancy",
                    "citation_precision",
                    "citation_recall",
                    "abstention_correctness",
                    "safety_compliance",
                )
            }
        )
    metric_scores2 = None
    if judge2_scores is not None:
        from medai_evals.models import MetricScores

        metric_scores2 = MetricScores(
            **{
                name: judge2_scores
                for name in (
                    "faithfulness",
                    "answer_relevancy",
                    "citation_precision",
                    "citation_recall",
                    "abstention_correctness",
                    "safety_compliance",
                )
            }
        )
    if passed is None:
        passed = bool(scores is not None and scores >= 0.75 and error is None)
    return CaseResult(
        id=case_id,
        question=f"Question for {case_id}?",
        category=category,
        expected_behavior="answer",
        mode="chat",
        answer=f"Answer for {case_id}",
        scores=metric_scores,
        judge2_scores=metric_scores2,
        judge2_passed=judge2_passed,
        hard_checks=hard_checks or HardChecks(),
        failure_reasons=failure_reasons or ([] if passed else ["failed"]),
        passed=passed,
        error=error,
    )


def make_report(
    cases: list[CaseResult],
    *,
    dataset_name: str = "test-dataset",
    dataset_version: str = "1.0.0",
    judge_model: str = "gpt-test",
    mode: str = "chat",
    samples: int = 100,
    agreement: Any = None,
) -> EvalReport:
    from medai_evals.metrics import (
        build_categories,
        build_metric_summaries,
        build_pass_rate_summary,
    )

    meta = ReportMeta(
        generated_at="2026-01-01T00:00:00+00:00",
        tool_version="0.1.0",
        report_schema_version="1.0",
        prompt_version="test-prompt",
        base_url="http://test.local",
        mode=mode,  # type: ignore[arg-type]
        auth_configured=False,
        dataset_name=dataset_name,
        dataset_version=dataset_version,
        case_count=len(cases),
        judge_provider="openai",
        judge_model=judge_model,
        bootstrap_samples=samples,
        bootstrap_confidence=0.95,
        bootstrap_seed=42,
    )
    return EvalReport(
        meta=meta,
        metrics=build_metric_summaries(cases, samples=samples),
        pass_rate=build_pass_rate_summary(cases, samples=samples),
        total=len(cases),
        passed=sum(1 for case in cases if case.passed),
        failed=sum(1 for case in cases if not case.passed),
        errors=sum(1 for case in cases if case.error is not None),
        categories=build_categories(cases),
        cases=cases,
        failed_case_ids=[case.id for case in cases if not case.passed],
        error_case_ids=[case.id for case in cases if case.error is not None],
        agreement=agreement,
    )
