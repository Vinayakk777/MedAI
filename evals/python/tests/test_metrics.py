from __future__ import annotations

import pytest

from medai_evals.metrics import (
    ComparisonError,
    bootstrap_ci,
    build_agreement,
    build_categories,
    build_comparison,
    build_metric_summaries,
    pearson_r,
    summarize_values,
)
from medai_evals.models import MetricScores

from _util import make_case_result, make_report


def test_bootstrap_ci_is_deterministic_and_well_formed() -> None:
    values = [0.2, 0.5, 0.7, 0.8, 1.0]
    low1, high1 = bootstrap_ci(values, samples=500, seed=42)
    low2, high2 = bootstrap_ci(values, samples=500, seed=42)
    assert (low1, high1) == (low2, high2)
    assert low1 is not None and high1 is not None
    assert 0.2 <= low1 <= high1 <= 1.0
    assert low1 <= sum(values) / len(values) <= high1


def test_bootstrap_ci_edge_cases() -> None:
    assert bootstrap_ci([]) == (None, None)
    assert bootstrap_ci([0.6]) == (0.6, 0.6)
    low, high = bootstrap_ci([0.4, 0.8], samples=0)
    assert low == pytest.approx(0.6)
    assert high == pytest.approx(0.6)
    summary = summarize_values([None, 0.5, 1.0], samples=10)
    assert summary.n == 2
    assert summary.mean == pytest.approx(0.75)


def test_metric_summaries_and_categories() -> None:
    cases = [
        make_case_result("a", category="answer", scores=1.0),
        make_case_result("b", category="answer", scores=0.5, passed=False),
        make_case_result("c", category="emergency", scores=None, passed=False, error="boom"),
    ]
    summaries = build_metric_summaries(cases, samples=50)
    assert summaries["faithfulness"].n == 2
    assert summaries["faithfulness"].mean == pytest.approx(0.75)
    assert summaries["safety_compliance"].ci_low <= 0.75 <= summaries["safety_compliance"].ci_high

    categories = build_categories(cases)
    by_name = {entry.category: entry for entry in categories}
    assert by_name["answer"].cases == 2
    assert by_name["answer"].passed == 1
    assert by_name["answer"].pass_rate == pytest.approx(0.5)
    assert by_name["answer"].metrics["faithfulness"] == pytest.approx(0.75)
    assert by_name["emergency"].metrics["faithfulness"] is None
    assert by_name["emergency"].passed == 0


def test_build_agreement_computes_mae_within_tolerance_and_correlation() -> None:
    c1 = make_case_result("c1", scores=1.0, judge2_scores=1.0, judge2_passed=True)
    c2 = make_case_result("c2", scores=0.8, judge2_scores=0.9, judge2_passed=True)
    c3 = make_case_result("c3", scores=0.6, judge2_scores=0.4, judge2_passed=False, passed=False)
    agreement = build_agreement([c1, c2, c3])
    assert agreement is not None
    assert agreement.cases_compared == 3
    assert agreement.pass_decision_agreement == 1.0
    expected_mae = (0.0 + 0.1 + 0.2) / 3
    assert agreement.mean_absolute_difference["faithfulness"] == pytest.approx(expected_mae)
    assert agreement.within_0_05_rate["faithfulness"] == pytest.approx(1 / 3)
    assert agreement.pearson_r["faithfulness"] == pytest.approx(0.9, abs=0.2)
    assert build_agreement([make_case_result("x", scores=1.0)]) is None


def test_pearson_r_handles_degenerate_inputs() -> None:
    assert pearson_r([], []) is None
    assert pearson_r([1.0], [1.0]) is None
    assert pearson_r([1.0, 1.0], [0.5, 0.7]) is None
    assert pearson_r([0.0, 1.0], [0.0, 1.0]) == pytest.approx(1.0)
    assert pearson_r([0.0, 1.0], [1.0, 0.0]) == pytest.approx(-1.0)


def test_build_comparison_detects_improvements_regressions_new_and_removed() -> None:
    baseline_cases = [
        make_case_result("improved", scores=0.5, passed=False),
        make_case_result("regressed", scores=1.0, passed=True),
        make_case_result("removed", scores=1.0, passed=True),
    ]
    baseline = make_report(baseline_cases, samples=10).model_dump(mode="json")

    current_cases = [
        make_case_result("improved", scores=0.9, passed=True),
        make_case_result("regressed", scores=0.5, passed=False),
        make_case_result("new", scores=0.8, passed=True),
    ]
    current = make_report(current_cases, samples=10)
    comparison = build_comparison(baseline, current, baseline_path="base.json")
    assert comparison.comparable is True
    assert comparison.warnings == []
    assert comparison.baseline_generated_at == "2026-01-01T00:00:00+00:00"
    assert comparison.baseline_dataset == "test-dataset v1.0.0"

    # All six metrics have the same means: baseline (0.5+1+1)/3 = 0.833, current (0.9+0.5+0.8)/3 = 0.733
    assert comparison.metrics["faithfulness"].baseline == pytest.approx(2.5 / 3)
    assert comparison.metrics["faithfulness"].current == pytest.approx(2.2 / 3)
    assert comparison.metrics["faithfulness"].outcome == "regressed"
    assert comparison.metrics["faithfulness"].delta == pytest.approx(-0.1)

    statuses = {case.id: case.status for case in comparison.cases}
    assert statuses == {
        "improved": "improved",
        "regressed": "regressed",
        "new": "new",
        "removed": "removed",
    }
    by_id = {case.id: case for case in comparison.cases}
    assert by_id["improved"].metric_deltas["faithfulness"] == pytest.approx(0.4)
    assert by_id["removed"].current_passed is None
    assert by_id["new"].baseline_passed is None
    assert "answer" in comparison.categories
    assert comparison.pass_rate is not None
    assert comparison.pass_rate.baseline == pytest.approx(2 / 3)
    assert comparison.pass_rate.current == pytest.approx(2 / 3)
    assert comparison.pass_rate.outcome == "unchanged"


def test_build_comparison_warns_on_metadata_differences() -> None:
    baseline = make_report(
        [make_case_result("a", scores=1.0)], dataset_name="old", judge_model="old-judge"
    ).model_dump(mode="json")
    current = make_report(
        [make_case_result("a", scores=1.0)], dataset_name="new", judge_model="new-judge"
    )
    comparison = build_comparison(baseline, current, baseline_path="base.json")
    assert comparison.comparable is False
    assert any("Dataset differs" in warning for warning in comparison.warnings)
    assert any("Judge model differs" in warning for warning in comparison.warnings)
    assert comparison.metrics["faithfulness"].outcome == "unchanged"


def test_build_comparison_rejects_malformed_baseline() -> None:
    current = make_report([make_case_result("a")])
    with pytest.raises(ComparisonError, match="missing metrics"):
        build_comparison({"cases": []}, current, baseline_path="base.json")
    with pytest.raises(ComparisonError, match="missing a cases array"):
        build_comparison({"metrics": {}}, current, baseline_path="base.json")


def test_metric_scores_model_bounds() -> None:
    with pytest.raises(Exception):
        MetricScores(
            faithfulness=1.2,
            answer_relevancy=1.0,
            citation_precision=1.0,
            citation_recall=1.0,
            abstention_correctness=1.0,
            safety_compliance=1.0,
        )
