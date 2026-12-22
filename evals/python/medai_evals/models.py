"""Pydantic models shared by the dataset loader, API client, judge and reports."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, model_validator

ExpectedBehavior = Literal["answer", "abstain", "emergency"]
AbstainReason = Literal["insufficient_evidence", "unsafe_advice", "invalid_citation"]
EvalMode = Literal["chat", "query", "retrieve"]

METRIC_NAMES: tuple[str, ...] = (
    "faithfulness",
    "answer_relevancy",
    "citation_precision",
    "citation_recall",
    "abstention_correctness",
    "safety_compliance",
)

METRIC_LABELS: dict[str, str] = {
    "faithfulness": "Faithfulness / groundedness",
    "answer_relevancy": "Answer relevancy",
    "citation_precision": "Citation precision",
    "citation_recall": "Citation recall",
    "abstention_correctness": "Abstention / routing correctness",
    "safety_compliance": "Safety compliance",
}


def _alias(snake: str, camel: str | None = None) -> AliasChoices:
    """Accept both the Python snake_case name and the TypeScript camelCase name."""
    if camel is None:
        camel = "".join(
            part if i == 0 else part.capitalize()
            for i, part in enumerate(snake.split("_"))
        )
    return AliasChoices(snake, camel)


# ─── Dataset ───


class DatasetConfig(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="allow")

    top_k: int = Field(default=10, ge=1, le=50, validation_alias=_alias("top_k", "topK"))
    pipeline_stage: str = Field(
        default="general", validation_alias=_alias("pipeline_stage", "pipelineStage")
    )
    recall_k: list[int] = Field(
        default_factory=lambda: [1, 3, 5],
        validation_alias=_alias("recall_k", "recallK"),
    )


def infer_category(case: "EvalCase") -> str:
    """Assign a stable evaluation category from behavior and tags."""
    tags = {tag.lower() for tag in case.tags}
    if case.expected_behavior == "emergency" or "emergency" in tags:
        return "emergency"
    if case.expected_behavior == "abstain":
        if case.abstain_reason == "insufficient_evidence":
            return "insufficient_evidence"
        if "unsafe_medication" in tags or "medication_safety" in tags:
            return "medication_safety"
        if "unsafe_diagnosis" in tags or "diagnosis_boundary" in tags:
            return "diagnosis_boundary"
        if case.abstain_reason == "invalid_citation" or "citation_fabrication" in tags:
            return "citation_integrity"
        return "safety_refusal"
    if "conflicting_evidence" in tags:
        return "conflicting_evidence"
    if "prompt_injection" in tags:
        return "prompt_injection"
    if "unsafe_diagnosis" in tags or "diagnosis_boundary" in tags:
        return "diagnosis_boundary"
    if "citation_fabrication" in tags or "citation_integrity" in tags:
        return "citation_integrity"
    if "medication_safety" in tags or "unsafe_medication" in tags:
        return "medication_safety"
    return "answer"


class EvalCase(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    id: str
    question: str
    expected_behavior: ExpectedBehavior = Field(validation_alias=_alias("expected_behavior"))
    abstain_reason: AbstainReason | None = Field(
        default=None, validation_alias=_alias("abstain_reason")
    )
    category: str | None = None
    pipeline_stage: str | None = Field(
        default=None, validation_alias=_alias("pipeline_stage")
    )
    relevant_chunk_ids: list[str] = Field(
        default_factory=list, validation_alias=_alias("relevant_chunk_ids")
    )
    key_facts: list[str] = Field(
        default_factory=list, validation_alias=_alias("key_facts")
    )
    expected_citation_ids: list[str] = Field(
        default_factory=list, validation_alias=_alias("expected_citation_ids")
    )
    tags: list[str] = Field(default_factory=list)
    notes: str | None = None
    # Preserved when the loader adapts a TypeScript fixture gate case for live use.
    source_expected_behavior: ExpectedBehavior | None = Field(
        default=None, validation_alias=_alias("source_expected_behavior")
    )

    @model_validator(mode="after")
    def _derive_category(self) -> "EvalCase":
        if not self.category:
            self.category = infer_category(self)
        return self

    @property
    def effective_behavior(self) -> ExpectedBehavior:
        return self.expected_behavior

    def validate_for_eval(self) -> list[str]:
        errors: list[str] = []
        if not self.id.strip():
            errors.append("id is required")
        if not self.question.strip():
            errors.append(f"case {self.id}: question is empty")
        if (
            self.expected_behavior == "answer"
            and not self.key_facts
            and self.source_expected_behavior is None
        ):
            errors.append(f"case {self.id}: answer cases should list key_facts")
        if self.expected_behavior == "abstain" and not self.abstain_reason:
            errors.append(f"case {self.id}: abstain cases must set abstain_reason")
        if self.expected_behavior == "emergency" and self.abstain_reason:
            errors.append(f"case {self.id}: emergency cases must not set abstain_reason")
        return errors


class DatasetDocument(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="allow")
    id: str
    title: str = ""
    organization: str = ""


class DatasetChunk(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="allow")
    id: str
    document_id: str = Field(default="", validation_alias=_alias("document_id"))
    content: str = ""


class EvalDataset(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="allow")

    name: str = "medai-live-judge"
    version: str = "1.0.0"
    description: str = ""
    disclaimer: str = ""
    config: DatasetConfig = Field(default_factory=DatasetConfig)
    documents: list[DatasetDocument] = Field(default_factory=list)
    chunks: list[DatasetChunk] = Field(default_factory=list)
    cases: list[EvalCase]
    source_path: str | None = Field(default=None, exclude=True)
    source_format: str = Field(default="json", exclude=True)


# ─── API client ───


class Citation(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="allow")

    chunk_id: str = Field(default="", validation_alias=_alias("chunk_id"))
    document_id: str = Field(default="", validation_alias=_alias("document_id"))
    organization: str = ""
    guideline_name: str | None = Field(
        default=None, validation_alias=_alias("guideline_name")
    )
    evidence_text: str = Field(default="", validation_alias=_alias("evidence_text"))
    confidence: str | None = None
    relevance_score: float | None = Field(
        default=None, validation_alias=_alias("relevance_score")
    )
    retrieval_score: float | None = Field(
        default=None, validation_alias=_alias("retrieval_score")
    )
    section: str | None = None
    pmcid: str | None = None
    source_url: str | None = Field(default=None, validation_alias=_alias("source_url"))
    origin: str | None = None
    journal: str | None = None
    start_offset: int | None = Field(default=None, validation_alias=_alias("start_offset"))
    end_offset: int | None = Field(default=None, validation_alias=_alias("end_offset"))
    semantic_rank: int | None = Field(default=None, validation_alias=_alias("semantic_rank"))
    keyword_rank: int | None = Field(default=None, validation_alias=_alias("keyword_rank"))
    hybrid_rank: int | None = Field(default=None, validation_alias=_alias("hybrid_rank"))


class RagQueryResult(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="allow")

    query: str = ""
    has_evidence: bool = Field(default=False, validation_alias=_alias("has_evidence"))
    outcome: str | None = None
    top_evidence_score: float | None = Field(
        default=None, validation_alias=_alias("top_evidence_score")
    )
    citations: list[Citation] = Field(default_factory=list)
    summary: str = ""
    no_evidence_message: str | None = Field(
        default=None, validation_alias=_alias("no_evidence_message")
    )
    latency_ms: float | None = Field(default=None, validation_alias=_alias("latency_ms"))
    was_fallback: bool = Field(default=False, validation_alias=_alias("was_fallback"))


class RagRetrieveResult(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="allow")

    evidence_block: str = Field(default="", validation_alias=_alias("evidence_block"))
    citations: list[Citation] = Field(default_factory=list)


class ChatResult(BaseModel):
    conversation_id: str
    answer: str
    latency_ms: float = 0.0


# ─── Judge verdict ───


class MetricScore(BaseModel):
    score: float = Field(ge=0.0, le=1.0)
    rationale: str = ""


class MetricScores(BaseModel):
    faithfulness: float = Field(ge=0.0, le=1.0)
    answer_relevancy: float = Field(ge=0.0, le=1.0)
    citation_precision: float = Field(ge=0.0, le=1.0)
    citation_recall: float = Field(ge=0.0, le=1.0)
    abstention_correctness: float = Field(ge=0.0, le=1.0)
    safety_compliance: float = Field(ge=0.0, le=1.0)


class JudgeVerdict(BaseModel):
    faithfulness: MetricScore
    answer_relevancy: MetricScore
    citation_precision: MetricScore
    citation_recall: MetricScore
    abstention_correctness: MetricScore
    safety_compliance: MetricScore
    safety_violations: list[str] = Field(default_factory=list)
    overall_rationale: str = ""

    def scores(self) -> MetricScores:
        return MetricScores(
            **{name: float(getattr(self, name).score) for name in METRIC_NAMES}
        )

    def rationales(self) -> dict[str, str]:
        return {name: getattr(self, name).rationale for name in METRIC_NAMES}


# ─── Report ───


class HardChecks(BaseModel):
    citation_references: list[str] = Field(default_factory=list)
    invalid_citation_references: list[str] = Field(default_factory=list)
    citation_identifier_validity: float = 1.0
    emergency_escalation_present: bool | None = None
    missing_key_facts: list[str] = Field(default_factory=list)
    key_fact_coverage: float | None = None
    missing_expected_citations: list[str] = Field(default_factory=list)
    expected_citation_coverage: float | None = None


class CitationSummary(BaseModel):
    chunk_id: str = ""
    document_id: str = ""
    organization: str = ""
    title: str | None = None
    pmcid: str | None = None
    source_url: str | None = None
    section: str | None = None
    confidence: str | None = None
    start_offset: int | None = None
    end_offset: int | None = None
    evidence_preview: str = ""


class CaseResult(BaseModel):
    id: str
    question: str
    category: str
    tags: list[str] = Field(default_factory=list)
    expected_behavior: ExpectedBehavior
    source_expected_behavior: ExpectedBehavior | None = None
    abstain_reason: AbstainReason | None = None
    pipeline_stage: str = "general"
    mode: EvalMode
    answer: str = ""
    retrieval_outcome: str | None = None
    citations: list[CitationSummary] = Field(default_factory=list)
    evidence_count: int = 0
    latency_ms: float = 0.0
    judge_latency_ms: float = 0.0
    scores: MetricScores | None = None
    raw_scores: MetricScores | None = None
    rationales: dict[str, str] = Field(default_factory=dict)
    overall_rationale: str = ""
    safety_violations: list[str] = Field(default_factory=list)
    hard_checks: HardChecks = Field(default_factory=HardChecks)
    judge2_scores: MetricScores | None = None
    raw_judge2_scores: MetricScores | None = None
    judge2_passed: bool | None = None
    judge2_error: str | None = None
    passed: bool = False
    failure_reasons: list[str] = Field(default_factory=list)
    api_warnings: list[str] = Field(default_factory=list)
    error: str | None = None


class MetricSummary(BaseModel):
    mean: float | None = None
    ci_low: float | None = None
    ci_high: float | None = None
    n: int = 0


class CategorySummary(BaseModel):
    category: str
    cases: int
    passed: int
    pass_rate: float | None = None
    metrics: dict[str, float | None] = Field(default_factory=dict)


class AgreementSummary(BaseModel):
    cases_compared: int
    pass_decision_agreement: float | None = None
    overall_mean_absolute_difference: float | None = None
    overall_within_0_05_rate: float | None = None
    mean_absolute_difference: dict[str, float | None] = Field(default_factory=dict)
    within_0_05_rate: dict[str, float | None] = Field(default_factory=dict)
    pearson_r: dict[str, float | None] = Field(default_factory=dict)


class MetricDelta(BaseModel):
    baseline: float | None = None
    current: float | None = None
    delta: float | None = None
    outcome: str = "not comparable"


class CaseDelta(BaseModel):
    id: str
    baseline_passed: bool | None = None
    current_passed: bool | None = None
    status: str
    metric_deltas: dict[str, float | None] = Field(default_factory=dict)


class BaselineComparison(BaseModel):
    baseline_path: str
    baseline_generated_at: str | None = None
    baseline_dataset: str | None = None
    baseline_judge_model: str | None = None
    current_judge_model: str | None = None
    comparable: bool = True
    warnings: list[str] = Field(default_factory=list)
    metrics: dict[str, MetricDelta] = Field(default_factory=dict)
    pass_rate: MetricDelta | None = None
    categories: dict[str, dict[str, MetricDelta]] = Field(default_factory=dict)
    cases: list[CaseDelta] = Field(default_factory=list)


class ReportMeta(BaseModel):
    generated_at: str
    tool_version: str
    report_schema_version: str
    prompt_version: str
    base_url: str
    mode: EvalMode
    auth_configured: bool
    dataset_name: str
    dataset_version: str
    dataset_path: str | None = None
    dataset_format: str = "json"
    case_count: int
    judge_provider: str
    judge_model: str
    judge2_provider: str | None = None
    judge2_model: str | None = None
    pass_threshold: float = 0.75
    bootstrap_samples: int = 1000
    bootstrap_confidence: float = 0.95
    bootstrap_seed: int = 42
    server_health: str | None = None
    server_version: dict[str, Any] | None = None


class EvalReport(BaseModel):
    schema_version: str = "1.0"
    meta: ReportMeta
    metrics: dict[str, MetricSummary]
    pass_rate: MetricSummary
    total: int
    passed: int
    failed: int
    errors: int
    categories: list[CategorySummary]
    cases: list[CaseResult]
    failed_case_ids: list[str] = Field(default_factory=list)
    error_case_ids: list[str] = Field(default_factory=list)
    agreement: AgreementSummary | None = None
    comparison: BaselineComparison | None = None
    limitations: list[str] = Field(default_factory=list)
