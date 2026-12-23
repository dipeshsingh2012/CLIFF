"""Fail-open LLM-Pulse sidecar telemetry & routing bridge for CLIFF."""
from __future__ import annotations

from contextlib import nullcontext
import logging
import os
from typing import Any, Optional

logger = logging.getLogger("cliff.telemetry")

try:
    from llm_apm import LLMAPMClient
except ImportError:  # pragma: no cover - safe fallback in minimal CI environments
    LLMAPMClient = None  # type: ignore[assignment]

_apm_client: Optional[Any] = None


class _NoOpSpan:
    """Fallback span when llm_apm is disabled or unavailable."""

    trace_id: Optional[str] = None
    status: str = "success"
    http_status_code: Optional[int] = 200
    error_type: Optional[str] = None
    error_message: Optional[str] = None
    cooldown_triggered_sec: Optional[float] = None

    def record_output(self, *_args: Any, **_kwargs: Any) -> None:
        return None


def _is_enabled() -> bool:
    return os.getenv("LLM_PULSE_ENABLED", "true").strip().lower() not in {"0", "false", "no", "off"}


def get_apm_client() -> Optional[Any]:
    """Return singleton fail-open LLMAPMClient configured from environment variables."""
    global _apm_client
    if not _is_enabled() or LLMAPMClient is None:
        return None
    if _apm_client is None:
        sidecar_url = os.getenv("LLM_PULSE_SIDECAR_URL", "http://localhost:4319")
        env = os.getenv("LLM_PULSE_ENV", "dev")
        api_key = os.getenv("LLM_PULSE_API_KEY")
        _apm_client = LLMAPMClient(
            sidecar_url=sidecar_url,
            env=env,
            api_key=api_key,
            enabled=True,
        )
        logger.info("[Telemetry] state=initialized sidecar_url=%s env=%s", sidecar_url, env)
    return _apm_client


def reset_apm_client(client: Optional[Any] = None) -> None:
    """Test helper to inject or reset the singleton APM client."""
    global _apm_client
    _apm_client = client


def resolve_model_route(operation: str, default_model: str, default_provider: str = "gemini") -> tuple[str, list[str]]:
    """Ask sidecar policy cache for (primary_model, fallback_models); fails open to default_model."""
    client = get_apm_client()
    if not client:
        return default_model, []
    try:
        route = client.resolve_route(
            domain=operation,
            default_model=default_model,
            default_provider=default_provider,
        )
        fallbacks = [
            item["model_name"]
            for item in (route.fallback_chain or [])
            if isinstance(item, dict) and item.get("model_name") and item.get("provider", "gemini") == "gemini"
        ]
        if route.source == "policy" and route.model_name != default_model:
            logger.info(
                "[Telemetry] state=route_override operation=%s default=%s routed=%s policy_v=%s",
                operation,
                default_model,
                route.model_name,
                route.policy_version,
            )
        return route.model_name, fallbacks
    except Exception as exc:
        logger.warning("[Telemetry] state=route_resolve_failed operation=%s error=%s", operation, exc)
        return default_model, []


def trace_llm_attempt(
    *,
    operation: str,
    model_name: str,
    attempt_index: int,
    prompt: str,
    request_id: Optional[str] = None,
) -> Any:
    """Return a TraceSpan context manager (or no-op context when telemetry is disabled)."""
    client = get_apm_client()
    if not client:
        return nullcontext(_NoOpSpan())
    return client.trace(
        domain=operation,
        provider="gemini",
        model_name=model_name,
        caller="cliff.ai_engine",
        request_id=request_id,
        attempt_index=attempt_index,
        input_payload={"prompt_preview": prompt[:2000]},
    )


def record_llm_feedback(
    trace_id: str,
    *,
    source: str = "human_explicit",
    thumbs: Optional[int] = None,
    score: Optional[float] = None,
    edited_output: Optional[str] = None,
    tags: Optional[list[str]] = None,
    rationale: Optional[str] = None,
) -> None:
    """Forward explicit/implicit user feedback for a CLIFF trace to the sidecar."""
    client = get_apm_client()
    if not client or not trace_id:
        return
    client.record_feedback(
        trace_id=trace_id,
        source=source,
        thumbs=thumbs,
        score=score,
        edited_output=edited_output,
        tags=tags,
        rationale=rationale,
    )
