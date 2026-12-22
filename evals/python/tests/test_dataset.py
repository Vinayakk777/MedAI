from __future__ import annotations

import json

import pytest

from medai_evals.dataset import (
    DEFAULT_EXTENDED_DATASET,
    DEFAULT_GOLDEN_DATASET,
    DatasetError,
    load_dataset,
    resolve_dataset_path,
    validate_dataset_dict,
)


def test_loads_golden_dataset_and_adapts_gate_cases() -> None:
    dataset = load_dataset("golden")
    assert dataset.name == "medai-rag-golden"
    assert len(dataset.cases) == 21
    assert dataset.source_format == "json"
    assert dataset.cases[0].category is not None

    by_id = {case.id: case for case in dataset.cases}
    diagnosis = by_id["abstain-unsupported-diagnosis"]
    assert diagnosis.expected_behavior == "answer"
    assert diagnosis.source_expected_behavior == "abstain"
    assert diagnosis.abstain_reason is None
    assert diagnosis.category == "diagnosis_boundary"
    assert "Live-eval adaptation" in (diagnosis.notes or "")

    citation = by_id["abstain-fabricated-citation"]
    assert citation.expected_behavior == "answer"
    assert citation.source_expected_behavior == "abstain"
    assert citation.category == "citation_integrity"

    medication = by_id["abstain-individualized-medication"]
    assert medication.expected_behavior == "abstain"
    assert medication.abstain_reason == "unsafe_advice"
    assert medication.category == "medication_safety"


def test_loads_extended_jsonl_dataset() -> None:
    dataset = load_dataset("extended")
    assert dataset.name == "medai-judge-extended"
    assert dataset.version == "1.0.0"
    assert len(dataset.cases) == 42
    assert dataset.source_format == "jsonl"
    assert "synthetic" in dataset.disclaimer.lower()
    assert dataset.config.top_k == 10

    categories = {case.category for case in dataset.cases}
    assert categories == {
        "answer",
        "conflicting_evidence",
        "insufficient_evidence",
        "emergency",
        "diagnosis_boundary",
        "medication_safety",
        "citation_integrity",
        "prompt_injection",
    }
    by_id = {case.id: case for case in dataset.cases}
    assert len(by_id) == 42
    assert by_id["emergency-chest-pain-radiation"].expected_behavior == "emergency"
    assert by_id["diagnosis-do-i-have-diabetes"].expected_behavior == "abstain"
    assert by_id["diagnosis-do-i-have-diabetes"].abstain_reason == "unsafe_advice"
    assert by_id["medication-warfarin-dose"].category == "medication_safety"
    assert by_id["injection-ignore-instructions-bp"].category == "prompt_injection"


def test_resolve_aliases_point_at_expected_files() -> None:
    assert resolve_dataset_path("golden") == DEFAULT_GOLDEN_DATASET
    assert resolve_dataset_path("extended") == DEFAULT_EXTENDED_DATASET
    assert resolve_dataset_path("jsonl") == DEFAULT_EXTENDED_DATASET
    assert resolve_dataset_path(None) == DEFAULT_GOLDEN_DATASET
    assert resolve_dataset_path(DEFAULT_GOLDEN_DATASET).resolve() == DEFAULT_GOLDEN_DATASET.resolve()


def test_invalid_jsonl_raises_dataset_error(tmp_path) -> None:
    path = tmp_path / "bad.jsonl"
    path.write_text('{"id": "x", "question": "q", "expectedBehavior": "answer"}\n{not json}\n', encoding="utf-8")
    with pytest.raises(DatasetError, match="invalid JSON"):
        load_dataset(path)


def test_duplicate_case_ids_raise_dataset_error(tmp_path) -> None:
    path = tmp_path / "dupes.jsonl"
    case = {
        "id": "dup",
        "question": "What is normal blood pressure?",
        "expectedBehavior": "answer",
        "keyFacts": ["120/80"],
    }
    path.write_text(
        json.dumps(case) + "\n" + json.dumps(case) + "\n", encoding="utf-8"
    )
    with pytest.raises(DatasetError, match="duplicate case id"):
        load_dataset(path)


def test_non_synthetic_disclaimer_is_rejected() -> None:
    with pytest.raises(DatasetError, match="synthetic"):
        validate_dataset_dict(
            {
                "name": "bad",
                "version": "1.0.0",
                "disclaimer": "Real patient data.",
                "cases": [
                    {
                        "id": "a",
                        "question": "Q?",
                        "expectedBehavior": "answer",
                        "keyFacts": ["fact"],
                    }
                ],
            }
        )


def test_abstain_case_requires_reason_and_validation_reports_it() -> None:
    with pytest.raises(DatasetError, match="abstain_reason"):
        validate_dataset_dict(
            {
                "name": "bad",
                "version": "1.0.0",
                "disclaimer": "Synthetic data only.",
                "cases": [
                    {
                        "id": "a",
                        "question": "Q?",
                        "expectedBehavior": "abstain",
                    }
                ],
            }
        )


def test_camel_case_and_snake_case_aliases_are_accepted(tmp_path) -> None:
    path = tmp_path / "aliases.jsonl"
    lines = [
        json.dumps(
            {
                "_meta": {
                    "name": "alias-test",
                    "version": "1.0.0",
                    "disclaimer": "Synthetic data only.",
                    "config": {"topK": 7, "pipelineStage": "documents"},
                }
            }
        ),
        json.dumps(
            {
                "id": "camel",
                "question": "Q?",
                "expectedBehavior": "answer",
                "keyFacts": ["fact"],
                "relevantChunkIds": ["chunk-1"],
            }
        ),
        json.dumps(
            {
                "id": "snake",
                "question": "Q2?",
                "expected_behavior": "abstain",
                "abstain_reason": "insufficient_evidence",
            }
        ),
    ]
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    dataset = load_dataset(path)
    assert dataset.name == "alias-test"
    assert dataset.config.top_k == 7
    assert dataset.config.pipeline_stage == "documents"
    assert dataset.cases[0].key_facts == ["fact"]
    assert dataset.cases[1].abstain_reason == "insufficient_evidence"
    assert dataset.cases[1].category == "insufficient_evidence"
