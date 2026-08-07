"""Small OpenAI-compatible Chat Completions client wrapper."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from openai import OpenAI

from app import config


class LLMClient:
    """Talk to the configured endpoint without exposing endpoint details upstream."""

    def __init__(self) -> None:
        self._client = OpenAI(
            api_key=config.settings.openai_api_key,
            base_url=config.settings.openai_base_url,
            timeout=60.0,
            max_retries=2,
        )

    def complete(
        self,
        messages: Sequence[dict[str, Any]],
        tools: Sequence[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        request: dict[str, Any] = {
            "model": config.settings.model,
            "messages": list(messages),
        }
        if tools:
            request["tools"] = list(tools)
            request["tool_choice"] = "auto"

        response = self._client.chat.completions.create(**request)
        message = response.choices[0].message
        return message.model_dump(exclude_none=True)
