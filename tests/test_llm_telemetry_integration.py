"""Offline unit tests verifying CLIFF's LLM-Pulse sidecar telemetry & routing bridge."""
from __future__ import annotations

import json
from types import SimpleNamespace

import httpx

import ai_engine
import llm_telemetry
from llm_apm import LLMAPMClient


class _FakeGenAIClient:
    def __init__(self, response_text: str = '{"answer": "Built distributed queues."}') -> None:
        self.called_models: list[str] = []
        self._response_text = response_text
        self.models = self

    def generate_content(self, *, model: str, contents: str, config):
        self.called_models.append(model)
        usage = SimpleNamespace(prompt_token_count=120, candidates_token_count=35)
        return SimpleNamespace(text=self._response_text, usage_metadata=usage)


def test_cliff_ai_engine_emits_trace_and_respects_sidecar_policy(monkeypatch):
    received: list[tuple[str, dict]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/route/resolve":
            return httpx.Response(
                200,
                json={
                    "provider": "gemini",
                    "model_name": "gemini-2.5-pro",
                    "fallback_chain": [{"provider": "gemini", "model_name": "gemini-2.5-flash"}],
                    "policy_version": 3,
                    "source": "policy",
                },
            )
        received.append((request.url.path, json.loads(request.read().decode("utf-8"))))
        return httpx.Response(200, json={"status": "queued"})

    mock_sdk = LLMAPMClient(
        sidecar_url="http://mock-sidecar",
        env="test",
        http_client=httpx.Client(transport=httpx.MockTransport(handler)),
    )
    fake_genai = _FakeGenAIClient()
    llm_telemetry.reset_apm_client(mock_sdk)
    monkeypatch.setattr(ai_engine, "get_genai_client", lambda: fake_genai)

    try:
        parsed, telemetry = ai_engine._call_llm_json_with_telemetry(
            prompt="Why do you want to join?",
            operation="draft_answer",
            allow_heuristic_fallback=False,
        )
        assert parsed == {"answer": "Built distributed queues."}
        assert fake_genai.called_models == ["gemini-2.5-pro"]
        assert telemetry["model"] == "gemini-2.5-pro"
        assert telemetry["trace_id"]

        llm_telemetry.record_llm_feedback(
            telemetry["trace_id"],
            thumbs=1,
            edited_output="Built Kafka + Redis queues at 50k msg/s.",
            tags=["applied"],
        )
        mock_sdk.flush(timeout=2.0)

        paths = [p for p, _ in received]
        assert "/v1/ingest" in paths
        assert "/v1/feedback" in paths
        trace_ev = next(body for p, body in received if p == "/v1/ingest")
        assert trace_ev["domain"] == "draft_answer"
        assert trace_ev["model_name"] == "gemini-2.5-pro"
        assert trace_ev["prompt_tokens"] == 120
        assert trace_ev["completion_tokens"] == 35
    finally:
        llm_telemetry.reset_apm_client(None)


def test_cliff_ai_engine_fails_open_when_sidecar_unreachable(monkeypatch):
    def fail_handler(_request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("sidecar offline")

    mock_sdk = LLMAPMClient(
        sidecar_url="http://127.0.0.1:4319",
        env="test",
        http_client=httpx.Client(transport=httpx.MockTransport(fail_handler)),
    )
    fake_genai = _FakeGenAIClient('{"ok": true}')
    llm_telemetry.reset_apm_client(mock_sdk)
    monkeypatch.setattr(ai_engine, "get_genai_client", lambda: fake_genai)

    try:
        parsed, telemetry = ai_engine._call_llm_json_with_telemetry(
            prompt="Summarize role",
            operation="extract_job_intelligence",
        )
        assert parsed == {"ok": True}
        assert telemetry["model"] == ai_engine.DRAFT_MODEL
        mock_sdk.flush(timeout=1.0)
    finally:
        llm_telemetry.reset_apm_client(None)
