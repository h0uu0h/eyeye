"""Live FastAPI acceptance check for streaming tools and persistent sessions."""

from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path
from typing import Any

import httpx


PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))

from app.main import app  # noqa: E402


def parse_sse(response_text: str) -> list[dict[str, Any]]:
    events: list[dict[str, Any]] = []
    for line in response_text.splitlines():
        if line.startswith("data: "):
            payload = json.loads(line.removeprefix("data: "))
            if not isinstance(payload, dict):
                raise AssertionError("SSE payload must be a JSON object")
            events.append(payload)
    return events


def require_event(events: list[dict[str, Any]], event_type: str) -> dict[str, Any]:
    try:
        return next(event for event in events if event.get("type") == event_type)
    except StopIteration as error:
        raise AssertionError(f"Missing SSE event: {event_type}; got {events}") from error


async def check_api() -> None:
    transport = httpx.ASGITransport(app=app)
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(
            transport=transport,
            base_url="http://eyeye.test",
        ) as client:
            streamed = await client.post(
                "/chat/stream",
                json={"message": "现在几点？", "user_id": 1},
            )
            streamed.raise_for_status()
            events = parse_sse(streamed.text)
            tool_call = require_event(events, "tool_call")
            tool_result = require_event(events, "tool_result")
            reply = require_event(events, "reply")

            if tool_call.get("name") != "get_current_time":
                raise AssertionError(f"Unexpected tool call: {tool_call}")
            if (
                not tool_call.get("call_id")
                or tool_result.get("call_id") != tool_call["call_id"]
            ):
                raise AssertionError("Tool result did not preserve its call_id")
            if not tool_result.get("ok"):
                raise AssertionError(f"Tool call failed: {tool_result}")

            session_id = reply.get("session_id")
            if not isinstance(session_id, str) or not session_id:
                raise AssertionError("Streaming reply omitted session_id")

            continued = await client.post(
                "/chat",
                json={
                    "message": "上一轮我问了什么？只回答问题内容。",
                    "session_id": session_id,
                    "user_id": 1,
                },
            )
            continued.raise_for_status()
            body = continued.json()
            if body.get("session_id") != session_id:
                raise AssertionError("Persistent conversation changed session_id")
            if "现在几点" not in str(body.get("reply", "")):
                raise AssertionError("Second request did not retain the first request context")


def main() -> None:
    asyncio.run(check_api())

    print("FastAPI SSE tool flow and persistent-session check passed.")


if __name__ == "__main__":
    main()
