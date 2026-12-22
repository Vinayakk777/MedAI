"""Async HTTP client for the MedAI RAG and chat endpoints."""

from __future__ import annotations

import json
import time
from collections.abc import AsyncIterator
from typing import Any

import httpx
from pydantic import BaseModel, ConfigDict, Field
from tenacity import AsyncRetrying, retry_if_exception_type, stop_after_attempt, wait_exponential

from .models import ChatResult, RagQueryResult, RagRetrieveResult


class ApiClientError(RuntimeError):
    """Non-retryable API error (auth, validation, bad response)."""


class TransientApiError(ApiClientError):
    """Retryable API error (timeout, transport failure, 429/5xx)."""


class ApiClientConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    base_url: str = "http://localhost:5000"
    token: str | None = Field(default=None, repr=False)
    timeout_seconds: float = 120.0
    max_attempts: int = 3
    retry_min_wait: float = 1.0
    retry_max_wait: float = 10.0
    keep_conversations: bool = False


def _auth_hint() -> str:
    return (
        "Set MEDAI_API_TOKEN to a Kinde bearer access token for a deployed API, "
        "or run the dev server with DEV_AUTH_USER_ID set (non-production)."
    )


class MedAIApiClient:
    def __init__(
        self,
        config: ApiClientConfig,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        client: httpx.AsyncClient | None = None,
    ) -> None:
        self.config = config
        self._owns_client = client is None
        if client is not None:
            self._client = client
        else:
            self._client = httpx.AsyncClient(
                timeout=config.timeout_seconds,
                transport=transport,
                follow_redirects=True,
            )

    async def aclose(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    def _endpoint(self, path: str) -> str:
        root = self.config.base_url.strip().rstrip("/")
        if not root:
            root = "http://localhost:5000"
        if path.startswith("/api/") and root.endswith("/api"):
            return root + path[4:]
        return root + path

    def _headers(self, extra: dict[str, str] | None = None) -> dict[str, str]:
        headers = {
            "Accept": "application/json",
            "User-Agent": "medai-evals/0.1",
        }
        if self.config.token:
            headers["Authorization"] = f"Bearer {self.config.token}"
        if extra:
            headers.update(extra)
        return headers

    def _retrying(self) -> AsyncRetrying:
        return AsyncRetrying(
            stop=stop_after_attempt(max(1, self.config.max_attempts)),
            wait=wait_exponential(
                multiplier=1,
                min=self.config.retry_min_wait,
                max=self.config.retry_max_wait,
            ),
            retry=retry_if_exception_type(TransientApiError),
            reraise=True,
        )

    @staticmethod
    def _error_detail(response: httpx.Response, body_text: str | None = None) -> str:
        text = body_text if body_text is not None else response.text
        if text:
            try:
                parsed = json.loads(text)
                if isinstance(parsed, dict) and parsed.get("error"):
                    return str(parsed["error"])[:300]
            except ValueError:
                pass
            return text.replace("\n", " ").strip()[:300]
        return response.reason_phrase or "no response body"

    def _raise_for_status(self, response: httpx.Response, body_text: str | None = None) -> None:
        status = response.status_code
        if status < 400:
            return
        detail = self._error_detail(response, body_text)
        if status in {401, 403}:
            raise ApiClientError(f"API authorization failed ({status}): {detail}. {_auth_hint()}")
        if status == 429 or status >= 500:
            raise TransientApiError(f"API request failed ({status}): {detail}")
        raise ApiClientError(f"API request failed ({status}): {detail}")

    async def _request_json(
        self,
        method: str,
        path: str,
        *,
        json_body: dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
    ) -> Any:
        async for attempt in self._retrying():
            with attempt:
                try:
                    response = await self._client.request(
                        method,
                        self._endpoint(path),
                        json=json_body,
                        params=params,
                        headers=self._headers(),
                    )
                except (httpx.TimeoutException, httpx.TransportError) as exc:
                    raise TransientApiError(
                        f"API request to {path} failed: {type(exc).__name__}: {exc}"
                    ) from exc
                self._raise_for_status(response)
                if response.status_code == 204 or not response.content:
                    return None
                try:
                    return response.json()
                except ValueError as exc:
                    raise ApiClientError(f"API returned non-JSON for {path}: {response.text[:200]}") from exc
        raise ApiClientError(f"API request to {path} exhausted retries")

    async def health(self) -> dict[str, Any]:
        data = await self._request_json("GET", "/api/healthz")
        if not isinstance(data, dict):
            raise ApiClientError("Health endpoint returned an unexpected response")
        return data

    async def version(self) -> dict[str, Any] | None:
        try:
            data = await self._request_json("GET", "/api/version")
            return data if isinstance(data, dict) else None
        except ApiClientError:
            return None

    async def rag_query(
        self,
        question: str,
        *,
        pipeline_stage: str = "general",
        top_k: int = 10,
    ) -> RagQueryResult:
        data = await self._request_json(
            "POST",
            "/api/rag/query",
            json_body={"query": question, "pipelineStage": pipeline_stage, "topK": top_k},
        )
        try:
            return RagQueryResult.model_validate(data)
        except Exception as exc:
            raise ApiClientError(f"Invalid /api/rag/query response: {exc}") from exc

    async def rag_retrieve(
        self,
        question: str,
        *,
        pipeline_stage: str = "general",
    ) -> RagRetrieveResult:
        data = await self._request_json(
            "POST",
            "/api/rag/retrieve",
            json_body={"query": question, "pipelineStage": pipeline_stage},
        )
        try:
            return RagRetrieveResult.model_validate(data)
        except Exception as exc:
            raise ApiClientError(f"Invalid /api/rag/retrieve response: {exc}") from exc

    async def create_conversation(self, title: str = "MedAI judge eval") -> str:
        data = await self._request_json(
            "POST", "/api/conversations", json_body={"title": title[:100]}
        )
        if not isinstance(data, dict):
            raise ApiClientError("Create conversation returned an unexpected response")
        conversation_id = data.get("id")
        if not conversation_id and isinstance(data.get("conversation"), dict):
            conversation_id = data["conversation"].get("id")
        if not isinstance(conversation_id, str) or not conversation_id:
            raise ApiClientError("Create conversation response is missing an id")
        return conversation_id

    async def delete_conversation(self, conversation_id: str) -> bool:
        try:
            response = await self._client.request(
                "DELETE",
                self._endpoint(f"/api/conversations/{conversation_id}"),
                headers=self._headers(),
            )
            return response.status_code < 400
        except Exception:
            return False

    async def _send_message_once(self, conversation_id: str, question: str) -> str:
        url = self._endpoint(f"/api/conversations/{conversation_id}/messages")
        headers = self._headers({"Accept": "text/event-stream"})
        parts: list[str] = []
        done_ai_content = ""
        error_event: Any = None
        try:
            async with self._client.stream(
                "POST", url, json={"content": question}, headers=headers
            ) as response:
                if response.status_code >= 400:
                    body = (await response.aread()).decode("utf-8", errors="replace")
                    self._raise_for_status(response, body)
                async for line in response.aiter_lines():
                    if not line.startswith("data:"):
                        continue
                    payload = line[5:].strip()
                    if not payload or payload == "[DONE]":
                        continue
                    try:
                        event = json.loads(payload)
                    except ValueError as exc:
                        raise ApiClientError(f"Chat stream returned invalid JSON: {payload[:120]}") from exc
                    if not isinstance(event, dict):
                        continue
                    if event.get("error"):
                        error_event = event.get("error")
                    content = event.get("content")
                    if isinstance(content, str):
                        parts.append(content)
                    if event.get("done") is True:
                        ai_message = event.get("aiMessage")
                        if isinstance(ai_message, dict) and isinstance(ai_message.get("content"), str):
                            done_ai_content = ai_message["content"]
        except ApiClientError:
            raise
        except (httpx.TimeoutException, httpx.TransportError) as exc:
            raise TransientApiError(f"Chat request failed: {type(exc).__name__}: {exc}") from exc

        if error_event is not None:
            raise ApiClientError(f"Chat stream reported an error: {str(error_event)[:300]}")
        answer = "".join(parts).strip() or done_ai_content.strip()
        if not answer:
            raise ApiClientError("Chat stream completed without answer content")
        return answer

    async def send_message(self, conversation_id: str, question: str) -> str:
        async for attempt in self._retrying():
            with attempt:
                return await self._send_message_once(conversation_id, question)
        raise ApiClientError("Chat request exhausted retries")

    async def chat(self, question: str, *, title: str | None = None) -> ChatResult:
        started = time.perf_counter()
        conversation_id = await self.create_conversation(title or "MedAI judge eval")
        try:
            answer = await self.send_message(conversation_id, question)
        finally:
            if not self.config.keep_conversations:
                await self.delete_conversation(conversation_id)
        return ChatResult(
            conversation_id=conversation_id,
            answer=answer,
            latency_ms=(time.perf_counter() - started) * 1000.0,
        )


async def aiter_lines_from_response(response: httpx.Response) -> AsyncIterator[str]:
    """Small helper used by tests to consume line streams predictably."""
    async for line in response.aiter_lines():
        yield line
