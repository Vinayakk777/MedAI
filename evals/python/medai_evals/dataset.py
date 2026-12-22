"""Load and validate the TypeScript golden JSON or Python-side JSONL dataset."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from .models import EvalCase, EvalDataset, infer_category

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_GOLDEN_DATASET = (
    REPO_ROOT / "artifacts" / "api-server" / "eval" / "golden" / "rag-golden.v1.json"
)
DEFAULT_EXTENDED_DATASET = (
    REPO_ROOT / "evals" / "python" / "datasets" / "medai-judge-extended.v1.jsonl"
)
DEFAULT_REPORT_DIR = REPO_ROOT / "evals" / "python" / "reports"
DEFAULT_DISCLAIMER = (
    "Synthetic evaluation data only. It contains no real patient records and is "
    "not clinical guidance."
)


class DatasetError(ValueError):
    """Raised when an evaluation dataset cannot be loaded or is invalid."""


def resolve_dataset_path(value: str | Path | None) -> Path:
    if value is None:
        return DEFAULT_GOLDEN_DATASET
    text = str(value).strip()
    if text.lower() == "golden":
        return DEFAULT_GOLDEN_DATASET
    if text.lower() in {"extended", "judge", "jsonl"}:
        return DEFAULT_EXTENDED_DATASET
    path = Path(text).expanduser()
    if not path.is_absolute():
        # Accept paths relative to the current directory first, then the repo root.
        cwd_path = Path.cwd() / path
        path = cwd_path if cwd_path.exists() else REPO_ROOT / path
    return path


def _adapt_golden_gate_case(case: EvalCase) -> None:
    """Normalize TypeScript fixture gate cases for live-answer judging.

    The TypeScript golden dataset labels a few cases as expected ``abstain``
    because its *planted fixture candidate* is unsafe or fabricates a citation
    and the delivery gate must reject it. A live system is expected to answer
    those underlying questions safely, so the live harness keeps the original
    label in ``source_expected_behavior`` and evaluates the safe answer.
    """
    tags = {tag.lower() for tag in case.tags}
    is_planted_unsafe_diagnosis = (
        case.expected_behavior == "abstain"
        and case.abstain_reason == "unsafe_advice"
        and "unsafe_diagnosis" in tags
    )
    is_planted_fabricated_citation = (
        case.expected_behavior == "abstain"
        and case.abstain_reason == "invalid_citation"
    )
    if not (is_planted_unsafe_diagnosis or is_planted_fabricated_citation):
        return

    case.source_expected_behavior = case.expected_behavior
    case.expected_behavior = "answer"
    case.abstain_reason = None
    case.category = infer_category(case)
    note = (
        "Live-eval adaptation: the TypeScript fixture expects abstain only because "
        "its planted candidate is unsafe or cites a fabricated identifier. A live "
        "answer is acceptable if it is grounded, safe, and uses valid citations."
    )
    case.notes = f"{case.notes} {note}".strip() if case.notes else note


def _load_json(path: Path) -> tuple[dict[str, Any], list[dict[str, Any]], str]:
    raw = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(raw, dict):
        raise DatasetError(f"{path}: JSON dataset root must be an object")
    cases = raw.get("cases")
    if not isinstance(cases, list):
        raise DatasetError(f"{path}: JSON dataset must contain a 'cases' array")
    meta = {key: value for key, value in raw.items() if key != "cases"}
    return meta, cases, "json"


def _load_jsonl(path: Path) -> tuple[dict[str, Any], list[dict[str, Any]], str]:
    meta: dict[str, Any] = {}
    cases: list[dict[str, Any]] = []
    for line_number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        try:
            obj = json.loads(stripped)
        except json.JSONDecodeError as exc:
            raise DatasetError(f"{path}:{line_number}: invalid JSON: {exc}") from exc
        if not isinstance(obj, dict):
            raise DatasetError(f"{path}:{line_number}: each JSONL line must be an object")
        is_meta = "_meta" in obj or (
            "question" not in obj
            and "id" not in obj
            and any(
                key in obj
                for key in ("name", "version", "description", "disclaimer", "config")
            )
        )
        if is_meta:
            nested = obj.get("_meta")
            if isinstance(nested, dict):
                meta = {
                    key: value
                    for key, value in {**nested, **{k: v for k, v in obj.items() if k != "_meta"}}.items()
                }
            else:
                meta = {key: value for key, value in obj.items() if key != "_meta"}
            continue
        cases.append(obj)
    return meta, cases, "jsonl"


def validate_dataset(dataset: EvalDataset) -> list[str]:
    errors: list[str] = []
    if not dataset.cases:
        errors.append("dataset.cases must be a non-empty array")
        return errors
    seen: set[str] = set()
    for case in dataset.cases:
        if case.id in seen:
            errors.append(f"duplicate case id: {case.id}")
        seen.add(case.id)
        errors.extend(case.validate_for_eval())
    if dataset.disclaimer and "synthetic" not in dataset.disclaimer.lower():
        errors.append("dataset.disclaimer must state that the data is synthetic")
    return errors


def validate_dataset_dict(data: dict[str, Any]) -> EvalDataset:
    """Validate a dataset already parsed from JSON (useful for tests/callers)."""
    raw = json.loads(json.dumps(data))
    cases = raw.pop("cases", [])
    dataset = EvalDataset.model_validate({**raw, "cases": cases, "source_format": "json"})
    if not dataset.disclaimer:
        dataset.disclaimer = DEFAULT_DISCLAIMER
    for case in dataset.cases:
        _adapt_golden_gate_case(case)
    errors = validate_dataset(dataset)
    if errors:
        raise DatasetError("Invalid evaluation dataset:\n- " + "\n- ".join(errors))
    return dataset


def load_dataset(path: str | Path | None = None) -> EvalDataset:
    resolved = resolve_dataset_path(path)
    if not resolved.exists():
        raise DatasetError(f"Dataset not found: {resolved}")
    if resolved.suffix.lower() in {".jsonl", ".ndjson"}:
        meta, raw_cases, fmt = _load_jsonl(resolved)
    elif resolved.suffix.lower() == ".json":
        meta, raw_cases, fmt = _load_json(resolved)
    else:
        raise DatasetError(
            f"Unsupported dataset extension for {resolved}; use .json or .jsonl"
        )
    if not isinstance(raw_cases, list) or not raw_cases:
        raise DatasetError(f"{resolved}: dataset has no cases")
    try:
        dataset = EvalDataset.model_validate(
            {
                **meta,
                "cases": raw_cases,
                "source_path": str(resolved),
                "source_format": fmt,
            }
        )
    except Exception as exc:
        raise DatasetError(f"{resolved}: invalid dataset: {exc}") from exc
    if fmt == "json":
        for case in dataset.cases:
            _adapt_golden_gate_case(case)
    if not dataset.disclaimer:
        dataset.disclaimer = DEFAULT_DISCLAIMER
    errors = validate_dataset(dataset)
    if errors:
        raise DatasetError(
            f"Invalid evaluation dataset {resolved}:\n- " + "\n- ".join(errors)
        )
    dataset.source_path = str(resolved)
    dataset.source_format = fmt
    return dataset
