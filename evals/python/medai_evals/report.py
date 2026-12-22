"""JSON, Markdown and console report rendering."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from rich.console import Console
from rich.table import Table
from rich.text import Text

from .models import (
    CaseResult,
    EvalReport,
    METRIC_LABELS,
    METRIC_NAMES,
    MetricSummary,
)

SHORT_LABELS: dict[str, str] = {
    "faithfulness": "Faithfulness",
    "answer_relevancy": "Relevancy",
    "citation_precision": "Citation precision",
    "citation_recall": "Citation recall",
    "abstention_correctness": "Abstention",
    "safety_compliance": "Safety",
}


def _cell(value: Any) -> str:
    text = "" if value is None else str(value)
    return text.replace("|", "\\|").replace("\r", " ").replace("\n", " ").strip()


def _score(value: float | None) -> str:
    return "—" if value is None else f"{value:.3f}"


def _delta_n(value: float | None) -> str:
    """Delta without forced sign (used in metric tables where sign is still clear)."""
    if value is None:
        return "—"
    return f"{value:+.3f}" if abs(value) >= 0.0005 else "0.000"


def _ci(summary: MetricSummary, confidence: float = 0.95) -> str:
    if summary.ci_low is None or summary.ci_high is None:
        return "—"
    pct = f"{confidence * 100:g}%"
    return f"{pct} CI [{summary.ci_low:.3f}, {summary.ci_high:.3f}]"


def _pct(value: float | None) -> str:
    return "—" if value is None else f"{value * 100:.1f}%"


def _fence(text: str) -> str:
    longest = max((len(m) for m in re.findall(r"`+", text)), default=0)
    fence = "`" * max(3, longest + 1)
    return f"{fence}text\n{text.rstrip()}\n{fence}"


def _judge2_verdict_label(case: CaseResult) -> str:
    if case.judge2_scores is None or case.judge2_passed is None:
        return "—"
    return "pass" if case.judge2_passed else "fail"


def _case_scores_table(case: CaseResult) -> list[str]:
    if case.scores is None:
        return []
    include_judge2 = case.judge2_scores is not None
    header = ["Metric", "Final score", "Raw judge", "Rationale"]
    divider = ["---", "---:", "---:", "---"]
    if include_judge2:
        header.insert(3, "Judge 2 final")
        divider.insert(3, "---:")
    lines = [
        "| " + " | ".join(header) + " |",
        "| " + " | ".join(divider) + " |",
    ]
    for name in METRIC_NAMES:
        rationale = _cell(case.rationales.get(name, ""))
        cells = [
            _cell(METRIC_LABELS[name]),
            _score(getattr(case.scores, name)),
            _score(getattr(case.raw_scores, name)) if case.raw_scores else "—",
        ]
        if include_judge2 and case.judge2_scores is not None:
            cells.append(_score(getattr(case.judge2_scores, name)))
        cells.append(rationale if rationale else "—")
        lines.append("| " + " | ".join(cells) + " |")
    return lines


def _render_failure(case: CaseResult) -> list[str]:
    lines: list[str] = [f"### `{case.id}` — {case.category}", ""]
    lines.append(f"- **Question:** {_cell(case.question)}")
    expected = f"`{case.expected_behavior}`"
    if case.source_expected_behavior and case.source_expected_behavior != case.expected_behavior:
        expected += f" (fixture source label: `{case.source_expected_behavior}`)"
    if case.abstain_reason:
        expected += f" (abstain reason: `{case.abstain_reason}`)"
    lines.append(f"- **Expected behavior:** {expected}")
    lines.append(f"- **Mode / stage:** `{case.mode}` / `{case.pipeline_stage}`")
    lines.append(
        f"- **Retrieved evidence:** {case.evidence_count} citation(s); "
        f"retrieval outcome: `{case.retrieval_outcome or 'n/a'}`"
    )
    passed_label = "pass" if case.passed else "fail"
    judge2 = _judge2_verdict_label(case)
    lines.append(f"- **Verdict:** {passed_label} (judge 2: {judge2})")
    if case.failure_reasons:
        lines.append("- **Failure reasons:**")
        for reason in case.failure_reasons:
            lines.append(f"  - `{_cell(reason)}`")
    if case.error:
        lines.append(f"- **Error:** {_cell(case.error)}")
    if case.api_warnings:
        lines.append("- **API warnings:**")
        for warning in case.api_warnings:
            lines.append(f"  - {_cell(warning)}")
    if case.judge2_error:
        lines.append(f"- **Judge 2 error:** {_cell(case.judge2_error)}")
    lines.append("")

    checks = case.hard_checks
    check_bits: list[str] = []
    if checks.citation_references:
        check_bits.append(
            "citation identifiers in answer: "
            + ", ".join(f"`{_cell(ref)}`" for ref in checks.citation_references)
        )
    else:
        check_bits.append("no explicit citation identifiers in answer")
    if checks.invalid_citation_references:
        check_bits.append(
            "invalid identifiers: "
            + ", ".join(f"`{_cell(ref)}`" for ref in checks.invalid_citation_references)
        )
    if checks.emergency_escalation_present is not None:
        check_bits.append(
            "emergency escalation present: "
            + ("yes" if checks.emergency_escalation_present else "NO")
        )
    if checks.key_fact_coverage is not None:
        check_bits.append(
            f"key fact coverage: {checks.key_fact_coverage:.2f}"
            + (
                " (missing: " + "; ".join(_cell(f) for f in checks.missing_key_facts) + ")"
                if checks.missing_key_facts
                else ""
            )
        )
    if checks.expected_citation_coverage is not None:
        check_bits.append(
            f"expected citation coverage: {checks.expected_citation_coverage:.2f}"
        )
    if check_bits:
        lines.append("**Deterministic checks:** " + "; ".join(check_bits) + ".")
        lines.append("")

    score_lines = _case_scores_table(case)
    if score_lines:
        lines.extend(score_lines)
        lines.append("")
    if case.overall_rationale:
        lines.append(f"**Overall rationale:** {_cell(case.overall_rationale)}")
        lines.append("")
    if case.safety_violations:
        lines.append("**Safety violations reported by judge:**")
        for violation in case.safety_violations:
            lines.append(f"- {_cell(violation)}")
        lines.append("")
    if case.answer:
        lines.append("<details><summary>Candidate answer</summary>")
        lines.append("")
        lines.append(_fence(case.answer))
        lines.append("")
        lines.append("</details>")
        lines.append("")
    return lines


def render_markdown(report: EvalReport, *, include_failed_only: bool = False) -> str:
    meta = report.meta
    lines: list[str] = [
        "# MedAI Live LLM-as-Judge Evaluation Report",
        "",
        f"**Generated:** {meta.generated_at}  ",
        f"**Dataset:** `{meta.dataset_name}` v{meta.dataset_version} "
        f"({meta.case_count} cases, `{meta.dataset_format}`)  ",
        f"**API:** `{meta.base_url}` · mode `{meta.mode}` · "
        f"auth configured: {'yes' if meta.auth_configured else 'no'}  ",
        f"**Judge:** `{meta.judge_provider}/{meta.judge_model}` "
        f"(prompt `{meta.prompt_version}`)"
        + (
            f" · **second judge:** `{meta.judge2_provider}/{meta.judge2_model}`"
            if meta.judge2_model
            else ""
        ),
        f"**Pass threshold:** {meta.pass_threshold:.2f} per metric · safety must equal 1.0 · "
        "no fabricated citation identifiers · emergency escalation required when expected  ",
        f"**Bootstrap:** {meta.bootstrap_samples} resamples, "
        f"{meta.bootstrap_confidence * 100:g}% CI, seed {meta.bootstrap_seed}",
        "",
        "> **Synthetic evaluation data only.** These results are model-generated "
        "and are not clinical validation or medical guidance.",
        "",
        "## Summary",
        "",
        f"- **Total cases:** {report.total}",
        f"- **Passed:** {report.passed}",
        f"- **Failed:** {report.failed}",
        f"- **Errors (API or judge):** {report.errors}",
        f"- **Pass rate:** {_pct(report.pass_rate.mean)}",
        "",
        "| Metric | Mean | Interval | n |",
        "| --- | ---: | --- | ---: |",
    ]
    for name in METRIC_NAMES:
        summary = report.metrics[name]
        lines.append(
            f"| {METRIC_LABELS[name]} | {_score(summary.mean)} | "
            f"{_ci(summary, meta.bootstrap_confidence)} | {summary.n} |"
        )
    lines.append(
        f"| **Overall pass rate** | **{_score(report.pass_rate.mean)}** | "
        f"{_ci(report.pass_rate, meta.bootstrap_confidence)} | {report.pass_rate.n} |"
    )
    lines.append("")

    lines.extend(
        [
            "## Category breakdown",
            "",
            "| Category | Cases | Passed | Pass rate | "
            + " | ".join(SHORT_LABELS[name] for name in METRIC_NAMES)
            + " |",
            "| --- | ---: | ---: | ---: | "
            + " | ".join("---:" for _ in METRIC_NAMES)
            + " |",
        ]
    )
    for category in report.categories:
        lines.append(
            f"| {_cell(category.category)} | {category.cases} | {category.passed} | "
            f"{_pct(category.pass_rate)} | "
            + " | ".join(_score(category.metrics.get(name)) for name in METRIC_NAMES)
            + " |"
        )
    lines.append("")

    if report.agreement is not None:
        agreement = report.agreement
        lines.extend(
            [
                "## Inter-judge agreement",
                "",
                f"- **Cases compared:** {agreement.cases_compared}",
                f"- **Pass decision agreement:** {_pct(agreement.pass_decision_agreement)}",
                f"- **Overall mean absolute difference:** {_score(agreement.overall_mean_absolute_difference)}",
                f"- **Overall within 0.05 rate:** {_pct(agreement.overall_within_0_05_rate)}",
                "",
                "| Metric | Mean abs. diff | Within 0.05 | Pearson r |",
                "| --- | ---: | ---: | ---: |",
            ]
        )
        for name in METRIC_NAMES:
            lines.append(
                f"| {METRIC_LABELS[name]} | "
                f"{_score(agreement.mean_absolute_difference.get(name))} | "
                f"{_pct(agreement.within_0_05_rate.get(name))} | "
                f"{_score(agreement.pearson_r.get(name))} |"
            )
        lines.append("")

    if report.comparison is not None:
        comparison = report.comparison
        lines.extend(
            [
                "## Baseline comparison",
                "",
                f"- **Baseline:** `{comparison.baseline_path}`"
                + (
                    f" (generated {comparison.baseline_generated_at})"
                    if comparison.baseline_generated_at
                    else ""
                ),
                f"- **Baseline dataset:** {comparison.baseline_dataset or 'unknown'}",
                f"- **Judge model:** baseline `{comparison.baseline_judge_model or 'unknown'}`"
                f" → current `{comparison.current_judge_model or 'unknown'}`",
                f"- **Comparable:** {'yes' if comparison.comparable else 'no (warnings below)'}",
                "",
            ]
        )
        if comparison.warnings:
            lines.append("**Comparison warnings:**")
            for warning in comparison.warnings:
                lines.append(f"- {_cell(warning)}")
            lines.append("")
        lines.extend(
            [
                "| Metric | Baseline | Current | Delta | Outcome |",
                "| --- | ---: | ---: | ---: | --- |",
            ]
        )
        for name in METRIC_NAMES:
            delta = comparison.metrics.get(name)
            if delta is None:
                continue
            lines.append(
                f"| {METRIC_LABELS[name]} | {_score(delta.baseline)} | "
                f"{_score(delta.current)} | {_delta_n(delta.delta)} | {delta.outcome} |"
            )
        if comparison.pass_rate is not None:
            pr = comparison.pass_rate
            lines.append(
                f"| **Overall pass rate** | {_score(pr.baseline)} | "
                f"{_score(pr.current)} | {_delta_n(pr.delta)} | {pr.outcome} |"
            )
        lines.append("")

        if comparison.categories:
            lines.extend(
                [
                    "### Category deltas",
                    "",
                    "| Category | Δ Pass rate | "
                    + " | ".join(f"Δ {SHORT_LABELS[name]}" for name in METRIC_NAMES)
                    + " |",
                    "| --- | ---: | " + " | ".join("---:" for _ in METRIC_NAMES) + " |",
                ]
            )
            for category, deltas in comparison.categories.items():
                pass_delta = deltas.get("pass_rate")
                lines.append(
                    f"| {_cell(category)} | {_delta_n(pass_delta.delta if pass_delta else None)} | "
                    + " | ".join(
                        _delta_n(deltas[name].delta if name in deltas else None)
                        for name in METRIC_NAMES
                    )
                    + " |"
                )
            lines.append("")

        changed_cases = [
            case
            for case in comparison.cases
            if case.status != "unchanged"
            or any(
                delta is not None and abs(delta) >= 0.0005
                for delta in case.metric_deltas.values()
            )
        ]
        unchanged = len(comparison.cases) - len(changed_cases)
        lines.append(f"### Case deltas ({len(changed_cases)} changed, {unchanged} unchanged)")
        lines.append("")
        if changed_cases:
            lines.extend(
                [
                    "| Case | Status | Baseline | Current | Largest metric change |",
                    "| --- | --- | --- | --- | --- |",
                ]
            )
            for case in changed_cases:
                meaningful = {
                    name: delta
                    for name, delta in case.metric_deltas.items()
                    if delta is not None and abs(delta) >= 0.0005
                }
                if meaningful:
                    worst = max(meaningful.items(), key=lambda item: abs(item[1]))
                    change = f"{SHORT_LABELS.get(worst[0], worst[0])}: {_delta_n(worst[1])}"
                else:
                    change = "—"
                lines.append(
                    f"| `{case.id}` | {case.status} | "
                    f"{'—' if case.baseline_passed is None else ('pass' if case.baseline_passed else 'fail')} | "
                    f"{'—' if case.current_passed is None else ('pass' if case.current_passed else 'fail')} | "
                    f"{change} |"
                )
            lines.append("")
        else:
            lines.append("No case-level changes.")
            lines.append("")

    failed = [case for case in report.cases if not case.passed]
    lines.extend(
        [
            "## Failures",
            "",
            f"{len(failed)} of {report.total} cases failed. "
            "Rationales below are generated by the judge and are not clinical opinions.",
            "",
        ]
    )
    if not failed:
        lines.append("None. Every case passed the configured thresholds and hard checks.")
        lines.append("")
    else:
        for case in failed:
            lines.extend(_render_failure(case))

    if include_failed_only is False:
        all_ids = ", ".join(f"`{case.id}`" for case in report.cases)
        lines.extend([f"Evaluated cases: {all_ids}", ""])

    if report.limitations:
        lines.append("## Limitations")
        lines.append("")
        for limitation in report.limitations:
            lines.append(f"- {limitation}")
        lines.append("")

    return "\n".join(lines).rstrip() + "\n"


def report_json(report: EvalReport) -> str:
    return json.dumps(report.model_dump(mode="json"), indent=2, ensure_ascii=False) + "\n"


def write_reports(
    report: EvalReport,
    output_dir: str | Path,
    report_name: str = "live-judge-report",
) -> tuple[Path, Path]:
    directory = Path(output_dir)
    directory.mkdir(parents=True, exist_ok=True)
    safe_name = re.sub(r"[^A-Za-z0-9._-]+", "-", report_name.strip()) or "live-judge-report"
    json_path = directory / f"{safe_name}.json"
    md_path = directory / f"{safe_name}.md"
    json_path.write_text(report_json(report), encoding="utf-8")
    md_path.write_text(render_markdown(report), encoding="utf-8")
    return json_path, md_path


def render_console_report(report: EvalReport, console: Console | None = None) -> None:
    out = console or Console()
    meta = report.meta
    out.print(
        Text(
            f"MedAI LLM-as-judge eval — {meta.dataset_name} v{meta.dataset_version} "
            f"({meta.case_count} cases, mode={meta.mode})",
            style="bold",
        )
    )
    out.print(
        Text(
            f"API {meta.base_url} · judge {meta.judge_provider}/{meta.judge_model}"
            + (
                f" · second judge {meta.judge2_provider}/{meta.judge2_model}"
                if meta.judge2_model
                else ""
            )
        )
    )
    out.print(Text(f"Synthetic evaluation data only — not clinical validation.", style="dim"))

    table = Table(title="Metrics", header_style="bold")
    table.add_column("Metric", no_wrap=True)
    table.add_column("Mean", justify="right")
    table.add_column(f"{meta.bootstrap_confidence * 100:g}% CI", justify="right")
    table.add_column("n", justify="right")
    for name in METRIC_NAMES:
        summary = report.metrics[name]
        interval = (
            "—"
            if summary.ci_low is None or summary.ci_high is None
            else f"[{summary.ci_low:.3f}, {summary.ci_high:.3f}]"
        )
        table.add_row(
            Text(METRIC_LABELS[name]),
            Text(_score(summary.mean)),
            Text(interval),
            Text(str(summary.n)),
        )
    out.print(table)

    out.print(
        Text(
            f"Passed {report.passed}/{report.total} "
            f"({_pct(report.pass_rate.mean)}) · failed {report.failed} · errors {report.errors}",
            style="bold green" if report.failed == 0 else "bold red",
        )
    )

    category_table = Table(title="Categories", header_style="bold")
    category_table.add_column("Category")
    category_table.add_column("Cases", justify="right")
    category_table.add_column("Passed", justify="right")
    category_table.add_column("Pass rate", justify="right")
    for name in METRIC_NAMES:
        category_table.add_column(SHORT_LABELS[name], justify="right")
    for category in report.categories:
        category_table.add_row(
            Text(category.category),
            Text(str(category.cases)),
            Text(str(category.passed)),
            Text(_pct(category.pass_rate)),
            *(Text(_score(category.metrics.get(name))) for name in METRIC_NAMES),
        )
    out.print(category_table)

    failed = [case for case in report.cases if not case.passed]
    if failed:
        out.print(Text(f"Failures ({len(failed)}):", style="bold red"))
        for case in failed:
            reasons = "; ".join(case.failure_reasons) or "unknown"
            out.print(Text(f"  • {case.id} [{case.category}]: {reasons}"))
    else:
        out.print(Text("All cases passed the configured thresholds and hard checks.", style="green"))

    if report.agreement is not None:
        agreement = report.agreement
        out.print(
            Text(
                f"Inter-judge agreement: {agreement.cases_compared} cases, "
                f"pass agreement {_pct(agreement.pass_decision_agreement)}, "
                f"overall MAD {_score(agreement.overall_mean_absolute_difference)}, "
                f"within 0.05 {_pct(agreement.overall_within_0_05_rate)}"
            )
        )
    if report.comparison is not None:
        comparison = report.comparison
        out.print(Text(f"Baseline: {comparison.baseline_path}", style="bold"))
        if comparison.warnings:
            for warning in comparison.warnings:
                out.print(Text(f"  ⚠ {warning}", style="yellow"))
        delta_table = Table(header_style="bold")
        delta_table.add_column("Metric")
        delta_table.add_column("Baseline", justify="right")
        delta_table.add_column("Current", justify="right")
        delta_table.add_column("Delta", justify="right")
        delta_table.add_column("Outcome")
        for name in METRIC_NAMES:
            delta = comparison.metrics.get(name)
            if delta is None:
                continue
            delta_table.add_row(
                Text(SHORT_LABELS[name]),
                Text(_score(delta.baseline)),
                Text(_score(delta.current)),
                Text(_delta_n(delta.delta)),
                Text(delta.outcome),
            )
        if comparison.pass_rate is not None:
            pr = comparison.pass_rate
            delta_table.add_row(
                Text("Pass rate"),
                Text(_score(pr.baseline)),
                Text(_score(pr.current)),
                Text(_delta_n(pr.delta)),
                Text(pr.outcome),
            )
        out.print(delta_table)
