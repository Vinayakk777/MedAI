from __future__ import annotations

import json

import httpx
import pytest

from medai_evals.api_client import (
    ApiClientConfig,
    ApiClientError,
    MedAIApiClient,
)


def make_client(handler, **config_kwargs) -> MedAIApiClient:
    config = ApiClientConfig(
        base_url="http://api.test",
        token="tok-123",
        retry_min_wait=0,
        retry_max_wait=0,
        max_attempts=config_kwargs.pop("max_attempts", 3),
        **config_kwargs,
    )
    return MedAIApiClient(config, transport=httpx.MockTransport(handler))


def citation_payload() -> dict:
    return {
        "chunkId": "chunk-1",
        "documentId": "doc-1",
        "organization": "WHO",
        "guidelineName": "Hypertension guideline",
        "evidenceText": "Normal blood pressure is below 120/80 mmHg.",
        "confidence": "high",
        "pmcid": "PMC9000001",
        "sourceUrl": "https://example.org/htn",
        "startOffset": 0,
        "endOffset": 44,
        "semanticRank": 1,
        "keywordRank": 2,
        "hybridRank": 1,
    }


@pytest.mark.asyncio
async def test_endpoint_and_auth_headers_and_health() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        assert request.headers["authorization"] == "Bearer tok-123"
        if request.url.path == "/api/healthz":
            return httpx.Response(200, json={"status": "ok"})
        if request.url.path == "/api/version":
            return httpx.Response(200, json={"version": "1.2.3"})
        return httpx.Response(404, json={"error": "not found"})

    client = make_client(handler)
    try:
        assert await client.health() == {"status": "ok"}
        assert await client.version() == {"version": "1.2.3"}
    finally:
        await client.aclose()
    assert [request.url.path for request in seen] == ["/api/healthz", "/api/version"]


def test_endpoint_handles_base_url_with_api_suffix() -> None:
    config = ApiClientConfig(base_url="http://api.test/api/", token=None)
    client = MedAIApiClient(config, transport=httpx.MockTransport(lambda r: httpx.Response(200)))
    assert client._endpoint("/api/rag/query") == "http://api.test/api/rag/query"
    assert client._endpoint("/api/conversations") == "http://api.test/api/conversations"


@pytest.mark.asyncio
async def test_rag_query_posts_camel_case_body_and_parses_response() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.method == "POST"
        assert request.url.path == "/api/rag/query"
        body = json.loads(request.content)
        assert body == {"query": "normal BP?", "pipelineStage": "general", "topK": 5}
        return httpx.Response(
            200,
            json={
                "query": "normal BP?",
                "hasEvidence": True,
                "outcome": "answered",
                "topEvidenceScore": 0.91,
                "citations": [citation_payload()],
                "summary": "Normal blood pressure is below 120/80 mmHg.",
                "latencyMs": 12.5,
            },
        )

    client = make_client(handler)
    try:
        result = await client.rag_query("normal BP?", pipeline_stage="general", top_k=5)
    finally:
        await client.aclose()
    assert result.has_evidence is True
    assert result.outcome == "answered"
    assert result.summary.startswith("Normal blood pressure")
    assert result.latency_ms == 12.5
    assert result.citations[0].chunk_id == "chunk-1"
    assert result.citations[0].pmcid == "PMC9000001"
    assert result.citations[0].hybrid_rank == 1


@pytest.mark.asyncio
async def test_rag_retrieve_parses_evidence_block_and_citations() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/rag/retrieve"
        assert json.loads(request.content) == {
            "query": "normal BP?",
            "pipelineStage": "documents",
        }
        return httpx.Response(
            200,
            json={
                "evidenceBlock": "[E1] WHO — Hypertension guideline",
                "citations": [citation_payload()],
            },
        )

    client = make_client(handler)
    try:
        result = await client.rag_retrieve("normal BP?", pipeline_stage="documents")
    finally:
        await client.aclose()
    assert result.evidence_block.startswith("[E1]")
    assert len(result.citations) == 1
    assert result.citations[0].source_url == "https://example.org/htn"


@pytest.mark.asyncio
async def test_retries_transient_500_then_succeeds() -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if calls == 1:
            return httpx.Response(503, json={"error": "warmup"})
        return httpx.Response(200, json={"status": "ok"})

    client = make_client(handler)
    try:
        assert await client.health() == {"status": "ok"}
    finally:
        await client.aclose()
    assert calls == 2


@pytest.mark.asyncio
async def test_auth_failure_is_not_retried_and_includes_hint() -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(401, json={"error": "unauthorized"})

    client = make_client(handler)
    try:
        with pytest.raises(ApiClientError) as exc_info:
            await client.rag_retrieve("q")
        assert "MEDAI_API_TOKEN" in str(exc_info.value)
        assert "401" in str(exc_info.value)
    finally:
        await client.aclose()
    assert calls == 1


@pytest.mark.asyncio
async def test_chat_sse_accumulates_content_and_deletes_conversation() -> None:
    seen: list[tuple[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((request.method, request.url.path))
        if request.method == "POST" and request.url.path == "/api/conversations":
            assert json.loads(request.content) == {"title": "test chat"}
            return httpx.Response(200, json={"id": "conv-1", "title": "test chat"})
        if request.method == "POST" and request.url.path == "/api/conversations/conv-1/messages":
            assert json.loads(request.content) == {"content": "normal BP?"}
            sse = "\n".join(
                [
                    'data: {"content": "Normal blood pressure "}',
                    'data: {"content": "is below 120/80 mmHg."}',
                    'data: {"done": true, "aiMessage": {"content": "ignored fallback"}}',
                    "",
                ]
            )
            return httpx.Response(
                200,
                headers={"content-type": "text/event-stream"},
                content=sse.encode("utf-8"),
            )
        if request.method == "DELETE" and request.url.path == "/api/conversations/conv-1":
            return httpx.Response(204)
        return httpx.Response(404, json={"error": "unexpected"})

    client = make_client(handler)
    try:
        result = await client.chat("normal BP?", title="test chat")
    finally:
        await client.aclose()
    assert result.conversation_id == "conv-1"
    assert result.answer == "Normal blood pressure is below 120/80 mmHg."
    assert result.latency_ms >= 0
    assert seen == [
        ("POST", "/api/conversations"),
        ("POST", "/api/conversations/conv-1/messages"),
        ("DELETE", "/api/conversations/conv-1"),
    ]


@pytest.mark.asyncio
async def test_chat_keep_conversations_and_ai_message_fallback() -> None:
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.method)
        if request.method == "POST" and request.url.path == "/api/conversations":
            return httpx.Response(200, json={"id": "conv-2"})
        if request.method == "POST":
            sse = 'data: {"done": true, "aiMessage": {"content": "Fallback answer"}}\n\n'
            return httpx.Response(200, content=sse.encode("utf-8"))
        return httpx.Response(204)

    client = make_client(handler, keep_conversations=True)
    try:
        result = await client.chat("q")
    finally:
        await client.aclose()
    assert result.answer == "Fallback answer"
    assert "DELETE" not in seen


@pytest.mark.asyncio
async def test_chat_error_event_raises_api_error() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST" and request.url.path == "/api/conversations":
            return httpx.Response(200, json={"id": "conv-3"})
        sse = 'data: {"error": "model unavailable"}\n\n'
        return httpx.Response(200, content=sse.encode("utf-8"))

    client = make_client(handler)
    try:
        with pytest.raises(ApiClientError, match="model unavailable"):
            await client.chat("q")
    finally:
        await client.aclose()


@pytest.mark.asyncio
async def test_chat_empty_stream_raises_api_error() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST" and request.url.path == "/api/conversations":
            return httpx.Response(200, json={"id": "conv-4"})
        return httpx.Response(200, content=b"data: [DONE]\n\n")

    client = make_client(handler)
    try:
        with pytest.raises(ApiClientError, match="without answer content"):
            await client.chat("q")
    finally:
        await client.aclose()
