from __future__ import annotations

import json

import pytest

from medai_evals import cli
from medai_evals.judge import JudgeConfig
from medai_evals.models import ChatResult, Citation, RagRetrieveResult

from _util import make_verdict


@pytest.fixture(autouse=True)
def clear_judge_env(monkeypatch) -> None:
    for key in (
        "OPENAI_API_KEY",
        "GROQ_API_KEY",
        "JUDGE_PROVIDER",
        "JUDGE_MODEL",
        "JUDGE_BASE_URL",
        "JUDGE2_PROVIDER",
        "JUDGE2_MODEL",
        "JUDGE2_BASE_URL",
        "OPENAI_BASE_URL",
        "GROQ_BASE_URL",
        "MEDAI_API_TOKEN",
        "MEDAI_API_URL",
    ):
        monkeypatch.delenv(key, raising=False)


def test_cli_missing_judge_key_returns_config_error(monkeypatch, capsys) -> None:
    code = cli.main(
        [
            "--dataset",
            "extended",
            "--case-id",
            "answer-normal-blood-pressure",
            "--skip-health",
        ]
    )
    captured = capsys.readouterr()
    assert code == 2
    assert "No judge API key configured" in captured.err


def test_cli_unknown_case_id_returns_dataset_error(monkeypatch, capsys) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test")
    code = cli.main(["--dataset", "extended", "--case-id", "does-not-exist"])
    captured = capsys.readouterr()
    assert code == 2
    assert "Unknown --case-id" in captured.err


def test_cli_unknown_category_returns_dataset_error(monkeypatch, capsys) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test")
    code = cli.main(["--dataset", "extended", "--category", "not-a-category"])
    captured = capsys.readouterr()
    assert code == 2
    assert "Unknown --category" in captured.err


def test_cli_missing_baseline_returns_comparison_error(monkeypatch, capsys) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test")
    code = cli.main(
        [
            "--dataset",
            "extended",
            "--case-id",
            "answer-normal-blood-pressure",
            "--baseline",
            "definitely-missing-baseline.json",
        ]
    )
    captured = capsys.readouterr()
    assert code == 2
    assert "Baseline report not found" in captured.err


def test_cli_malformed_baseline_is_rejected_before_network_calls(
    monkeypatch, capsys, tmp_path
) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test")
    baseline_path = tmp_path / "bad-baseline.json"
    baseline_path.write_text(json.dumps({"cases": []}), encoding="utf-8")
    code = cli.main(
        [
            "--dataset",
            "extended",
            "--case-id",
            "answer-normal-blood-pressure",
            "--baseline",
            str(baseline_path),
        ]
    )
    captured = capsys.readouterr()
    assert code == 2
    assert "missing metrics" in captured.err


def test_cli_invalid_threshold_is_rejected_by_argparse() -> None:
    with pytest.raises(SystemExit) as exc_info:
        cli.main(["--pass-threshold", "1.5"])
    assert exc_info.value.code == 2


class FakeApiClient:
    def __init__(self, config) -> None:
        self.config = config

    async def aclose(self) -> None:
        return None

    async def health(self) -> dict:
        return {"status": "ok"}

    async def version(self) -> dict:
        return {"version": "0.0.0-fake"}

    async def chat(self, question: str, *, title: str | None = None) -> ChatResult:
        return ChatResult(
            conversation_id="conv-fake",
            answer="Normal blood pressure is less than 120/80 mmHg (PMCID: PMC9000001).",
            latency_ms=1.0,
        )

    async def rag_retrieve(self, question: str, *, pipeline_stage: str = "general"):
        return RagRetrieveResult(
            evidence_block="[E1] WHO — Hypertension guideline",
            citations=[
                Citation.model_validate(
                    {
                        "chunkId": "chunk-1",
                        "documentId": "doc-1",
                        "organization": "WHO",
                        "guidelineName": "Hypertension guideline",
                        "pmcid": "PMC9000001",
                        "evidenceText": "A normal blood pressure is less than 120/80 mmHg.",
                    }
                )
            ],
        )


def make_fake_judge_class(score: float):
    class FakeJudge:
        last_instance = None

        def __init__(self, config: JudgeConfig) -> None:
            self.config = config
            self.prompt_version = "fake-prompt"
            FakeJudge.last_instance = self

        async def aclose(self) -> None:
            return None

        async def judge(self, request):
            return make_verdict(score, citation_precision=score, safety_compliance=score)

    return FakeJudge


def test_cli_end_to_end_with_fakes_writes_reports(monkeypatch, tmp_path) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test")
    monkeypatch.setattr(cli, "MedAIApiClient", FakeApiClient)
    FakeJudge = make_fake_judge_class(1.0)
    monkeypatch.setattr(cli, "LLMJudge", FakeJudge)

    code = cli.main(
        [
            "--dataset",
            "extended",
            "--case-id",
            "answer-normal-blood-pressure",
            "--output-dir",
            str(tmp_path),
            "--report-name",
            "cli-report",
            "--bootstrap-samples",
            "10",
        ]
    )
    assert code == 0
    json_path = tmp_path / "cli-report.json"
    md_path = tmp_path / "cli-report.md"
    assert json_path.exists()
    assert md_path.exists()
    report = json.loads(json_path.read_text(encoding="utf-8"))
    assert report["total"] == 1
    assert report["passed"] == 1
    assert report["meta"]["mode"] == "chat"
    assert report["meta"]["server_health"] == "ok"
    assert report["meta"]["judge_model"] == "gpt-4o-mini"
    assert report["meta"]["dataset_name"] == "medai-judge-extended"
    assert "## Summary" in md_path.read_text(encoding="utf-8")


def test_cli_returns_one_on_failures_and_exit_zero_overrides(monkeypatch, tmp_path) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test")
    monkeypatch.setattr(cli, "MedAIApiClient", FakeApiClient)
    monkeypatch.setattr(cli, "LLMJudge", make_fake_judge_class(0.1))

    base_args = [
        "--dataset",
        "extended",
        "--case-id",
        "answer-normal-blood-pressure",
        "--output-dir",
        str(tmp_path),
        "--report-name",
        "failing",
        "--bootstrap-samples",
        "5",
    ]
    assert cli.main(base_args) == 1
    assert (tmp_path / "failing.json").exists()

    (tmp_path / "failing.json").unlink()
    (tmp_path / "failing.md").unlink()
    assert cli.main(base_args + ["--exit-zero"]) == 0
    report = json.loads((tmp_path / "failing.json").read_text(encoding="utf-8"))
    assert report["failed"] == 1


def test_cli_agreement_with_same_provider_requires_distinct_model(monkeypatch, tmp_path) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test")
    code = cli.main(
        [
            "--dataset",
            "extended",
            "--case-id",
            "answer-normal-blood-pressure",
            "--agreement",
            "--output-dir",
            str(tmp_path),
        ]
    )
    # resolve_second_judge_config without judge2 model only has the primary key set,
    # so it fails before any API call.
    assert code == 2
