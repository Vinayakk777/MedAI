"""Metric aggregation, bootstrap confidence intervals, agreement and diffs."""

from __future__ import annotations

import math
import random
from typing import Any, Sequence

from .models import (
    AgreementSummary,
    BaselineComparison,
    CaseDelta,
    CaseResult,
    CategorySummary,
    EvalReport,
    METRIC_NAMES,
    MetricDelta,
    MetricSummary,
)


class ComparisonError(ValueError):
    """Raised when a baseline report cannot be compared."""


def mean(values: Sequence[float]) -> float | None:
    return sum(values) / len(values) if values else None


def _percentile(sorted_values: Sequence[float], probability: float) -> float | None:
    if not sorted_values:
        return None
    if len(sorted_values) == 1:
        return sorted_values[0]
    position = (len(sorted_values) - 1) * probability
    lower = math.floor(position)
    upper = math.ceil(position)
    if lower == upper:
        return sorted_values[lower]
    fraction = position - lower
    return sorted_values[lower] + (sorted_values[upper] - sorted_values[lower]) * fraction


def bootstrap_ci(
    values: Sequence[float],
    *,
    samples: int = 1000,
    confidence: float = 0.95,
    seed: int = 42,
) -> tuple[float | None, float | None]:
    """Percentile bootstrap CI for the mean, deterministic for a given seed."""
    clean = [float(v) for v in values if v is not None and math.isfinite(float(v))]
    if not clean:
        return None, None
    if len(clean) == 1 or samples <= 0:
        center = sum(clean) / len(clean)
        return center, center
    rng = random.Random(seed)
    n = len(clean)
    means = sorted(
        sum(clean[rng.randrange(n)] for _ in range(n)) / n for _ in range(samples)
    )
    alpha = (1.0 - confidence) / 2.0
    return _percentile(means, alpha), _percentile(means, 1.0 - alpha)


def summarize_values(
    values: Sequence[float | None],
    *,
    samples: int = 1000,
    confidence: float = 0.95,
    seed: int = 42,
) -> MetricSummary:
    clean = [float(v) for v in values if v is not None]
    center = mean(clean)
    low, high = bootstrap_ci(
        clean, samples=samples, confidence=confidence, seed=seed
    )
    return MetricSummary(mean=center, ci_low=low, ci_high=high, n=len(clean))


def build_metric_summaries(
    cases: list[CaseResult],
    *,
    samples: int = 1000,
    confidence: float = 0.95,
    seed: int = 42,
) -> dict[str, MetricSummary]:
    summaries: dict[str, MetricSummary] = {}
    for name in METRIC_NAMES:
        values = [
            getattr(case.scores, name) if case.scores is not None else None
            for case in cases
        ]
        summaries[name] = summarize_values(
            values, samples=samples, confidence=confidence, seed=seed
        )
    return summaries


def build_pass_rate_summary(
    cases: list[CaseResult],
    *,
    samples: int = 1000,
    confidence: float = 0.95,
    seed: int = 42,
) -> MetricSummary:
    values = [1.0 if case.passed else 0.0 for case in cases]
    return summarize_values(values, samples=samples, confidence=confidence, seed=seed)


def build_categories(cases: list[CaseResult]) -> list[CategorySummary]:
    grouped: dict[str, list[CaseResult]] = {}
    for case in cases:
        grouped.setdefault(case.category, []).append(case)
    summaries: list[CategorySummary] = []
    for category in sorted(grouped):
        bucket = grouped[category]
        metric_means: dict[str, float | None] = {}
        for name in METRIC_NAMES:
            values = [
                getattr(case.scores, name)
                for case in bucket
                if case.scores is not None
            ]
            metric_means[name] = mean(values)
        passed = sum(1 for case in bucket if case.passed)
        summaries.append(
            CategorySummary(
                category=category,
                cases=len(bucket),
                passed=passed,
                pass_rate=passed / len(bucket) if bucket else None,
                metrics=metric_means,
            )
        )
    return summaries


def pearson_r(xs: Sequence[float], ys: Sequence[float]) -> float | None:
    if len(xs) != len(ys) or len(xs) < 2:
        return None
    mean_x = sum(xs) / len(xs)
    mean_y = sum(ys) / len(ys)
    numerator = sum((x - mean_x) * (y - mean_y) for x, y in zip(xs, ys))
    denom_x = math.sqrt(sum((x - mean_x) ** 2 for x in xs))
    denom_y = math.sqrt(sum((y - mean_y) ** 2 for y in ys))
    if denom_x == 0 or denom_y == 0:
        return None
    return numerator / (denom_x * denom_y)


def build_agreement(cases: list[CaseResult], tolerance: float = 0.05) -> AgreementSummary | None:
    compared = [
        case
        for case in cases
        if case.scores is not None
        and case.judge2_scores is not None
        and case.judge2_passed is not None
    ]
    if not compared:
        return None
    maes: dict[str, float | None] = {}
    within: dict[str, float | None] = {}
    correlations: dict[str, float | None] = {}
    all_diffs: list[float] = []
    for name in METRIC_NAMES:
        primary = [getattr(case.scores, name) for case in compared]
        secondary = [getattr(case.judge2_scores, name) for case in compared]
        diffs = [abs(a - b) for a, b in zip(primary, secondary)]
        all_diffs.extend(diffs)
        maes[name] = mean(diffs)
        within[name] = sum(1 for diff in diffs if diff <= tolerance + 1e-9) / len(diffs)
        correlations[name] = pearson_r(primary, secondary)
    pass_agreement = sum(
        1 for case in compared if bool(case.passed) == bool(case.judge2_passed)
    ) / len(compared)
    return AgreementSummary(
        cases_compared=len(compared),
        pass_decision_agreement=pass_agreement,
        overall_mean_absolute_difference=mean(all_diffs),
        overall_within_0_05_rate=(
            sum(1 for diff in all_diffs if diff <= tolerance + 1e-9) / len(all_diffs)
            if all_diffs
            else None
        ),
        mean_absolute_difference=maes,
        within_0_05_rate=within,
        pearson_r=correlations,
    )


def _as_float(value: Any) -> float | None:
    if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value)):
        return float(value)
    return None


def _delta(baseline: float | None, current: float | None) -> MetricDelta:
    if baseline is None or current is None:
        return MetricDelta(baseline=baseline, current=current, delta=None, outcome="not comparable")
    delta = current - baseline
    if abs(delta) < 1e-9:
        outcome = "unchanged"
    else:
        outcome = "improved" if delta > 0 else "regressed"
    return MetricDelta(baseline=baseline, current=current, delta=delta, outcome=outcome)


def _baseline_metric_mean(baseline: dict[str, Any], name: str) -> float | None:
    entry = (baseline.get("metrics") or {}).get(name)
    if isinstance(entry, dict):
        return _as_float(entry.get("mean"))
    return _as_float(entry)


def _baseline_pass_rate(baseline: dict[str, Any]) -> float | None:
    entry = baseline.get("pass_rate")
    value = _as_float(entry.get("mean")) if isinstance(entry, dict) else _as_float(entry)
    if value is not None:
        return value
    cases = baseline.get("cases")
    if isinstance(cases, list) and cases:
        flags = [bool(case.get("passed")) for case in cases if isinstance(case, dict) and "passed" in case]
        if flags:
            return sum(1 for flag in flags if flag) / len(flags)
    return None


def build_comparison(
    baseline: dict[str, Any],
    current: EvalReport,
    *,
    baseline_path: str,
) -> BaselineComparison:
    if not isinstance(baseline, dict) or not isinstance(baseline.get("metrics"), dict):
        raise ComparisonError(
            "Baseline report must be a JSON report generated by this harness (missing metrics)."
        )
    baseline_cases_raw = baseline.get("cases")
    if not isinstance(baseline_cases_raw, list):
        raise ComparisonError("Baseline report is missing a cases array.")

    baseline_meta = baseline.get("meta") if isinstance(baseline.get("meta"), dict) else {}
    warnings: list[str] = []
    b_dataset_name = baseline_meta.get("dataset_name")
    b_dataset_version = baseline_meta.get("dataset_version")
    if (b_dataset_name, b_dataset_version) != (
        current.meta.dataset_name,
        current.meta.dataset_version,
    ):
        warnings.append(
            "Dataset differs: baseline "
            f"{b_dataset_name} v{b_dataset_version} vs current "
            f"{current.meta.dataset_name} v{current.meta.dataset_version}."
        )
    b_judge_model = baseline_meta.get("judge_model")
    if b_judge_model != current.meta.judge_model:
        warnings.append(
            f"Judge model differs: baseline {b_judge_model} vs current {current.meta.judge_model}."
        )
    if baseline_meta.get("mode") and baseline_meta.get("mode") != current.meta.mode:
        warnings.append(
            f"Endpoint mode differs: baseline {baseline_meta.get('mode')} vs current {current.meta.mode}."
        )

    metric_names = list(METRIC_NAMES)
    for name in (baseline.get("metrics") or {}).keys():
        if name not in metric_names:
            metric_names.append(name)
    metrics = {
        name: _delta(
            _baseline_metric_mean(baseline, name),
            current.metrics[name].mean if name in current.metrics else None,
        )
        for name in metric_names
    }

    baseline_categories = {
        entry.get("category"): entry
        for entry in baseline.get("categories", [])
        if isinstance(entry, dict) and entry.get("category")
    }
    categories: dict[str, dict[str, MetricDelta]] = {}
    category_names = [entry.category for entry in current.categories] + [
        name for name in baseline_categories if name not in {e.category for e in current.categories}
    ]
    for category in category_names:
        b_entry = baseline_categories.get(category, {})
        c_entry = next((e for e in current.categories if e.category == category), None)
        keys = list(METRIC_NAMES) + ["pass_rate"]
        category_deltas: dict[str, MetricDelta] = {}
        for key in keys:
            if key == "pass_rate":
                b_value = _as_float(b_entry.get("pass_rate"))
                c_value = c_entry.pass_rate if c_entry else None
            else:
                b_metrics = b_entry.get("metrics") if isinstance(b_entry.get("metrics"), dict) else {}
                b_value = _as_float(b_metrics.get(key))
                c_value = c_entry.metrics.get(key) if c_entry else None
            category_deltas[key] = _delta(b_value, c_value)
        categories[category] = category_deltas

    baseline_cases: dict[str, dict[str, Any]] = {}
    for item in baseline_cases_raw:
        if isinstance(item, dict) and isinstance(item.get("id"), str):
            baseline_cases[item["id"]] = item
    current_cases = {case.id: case for case in current.cases}
    ordered_ids = [case.id for case in current.cases] + [
        case_id for case_id in baseline_cases if case_id not in current_cases
    ]
    case_deltas: list[CaseDelta] = []
    for case_id in ordered_ids:
        b_case = baseline_cases.get(case_id)
        c_case = current_cases.get(case_id)
        b_passed = bool(b_case.get("passed")) if b_case is not None and "passed" in b_case else None
        c_passed = c_case.passed if c_case is not None else None
        if b_case is None and c_case is not None:
            status = "new"
        elif b_case is not None and c_case is None:
            status = "removed"
        elif b_passed is False and c_passed is True:
            status = "improved"
        elif b_passed is True and c_passed is False:
            status = "regressed"
        elif b_case is None:
            status = "new"
        else:
            status = "unchanged"
        b_scores = b_case.get("scores") if b_case and isinstance(b_case.get("scores"), dict) else {}
        deltas: dict[str, float | None] = {}
        for name in METRIC_NAMES:
            b_value = _as_float(b_scores.get(name))
            c_value = getattr(c_case.scores, name) if c_case and c_case.scores else None
            deltas[name] = (
                c_value - b_value if b_value is not None and c_value is not None else None
            )
        case_deltas.append(
            CaseDelta(
                id=case_id,
                baseline_passed=b_passed,
                current_passed=c_passed,
                status=status,
                metric_deltas=deltas,
            )
        )

    return BaselineComparison(
        baseline_path=baseline_path,
        baseline_generated_at=baseline_meta.get("generated_at"),
        baseline_dataset=f"{b_dataset_name} v{b_dataset_version}" if b_dataset_name else None,
        baseline_judge_model=b_judge_model,
        current_judge_model=current.meta.judge_model,
        comparable=len(warnings) == 0,
        warnings=warnings,
        metrics=metrics,
        pass_rate=_delta(_baseline_pass_rate(baseline), current.pass_rate.mean),
        categories=categories,
        cases=case_deltas,
    )
