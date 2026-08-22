"""FastAPI entry point backed by one reusable DeepSeek Harness runtime."""

from __future__ import annotations

import json
from collections.abc import Iterator
from contextlib import asynccontextmanager
from typing import Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field

from app import config
from app.core.agent import Agent, AgentRequestError
from app.storage import repository


@asynccontextmanager
async def lifespan(app: FastAPI):
    repository.initialize_database()
    agent = Agent()
    agent.start()
    app.state.agent = agent
    try:
        yield
    finally:
        agent.close()


app = FastAPI(title="EyeEye Agent", version="0.2.0", lifespan=lifespan)


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=20_000)
    session_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=128,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]*$",
    )
    user_id: Literal[1] = 1


class ChatResponse(BaseModel):
    reply: str
    tools_used: list[str]
    rounds: int
    session_id: str
    finish_reason: str


def _agent(request: Request) -> Agent:
    return request.app.state.agent


def _agent_error(error: AgentRequestError) -> dict[str, str]:
    return {
        "message": str(error),
        "code": error.code,
        "session_id": error.session_id,
    }


@app.get("/", include_in_schema=False)
def chat_page() -> FileResponse:
    return FileResponse(config.PROJECT_ROOT / "app" / "static" / "index.html")


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/chat", response_model=ChatResponse)
def chat(payload: ChatRequest, request: Request) -> ChatResponse:
    try:
        result = _agent(request).run(
            payload.message,
            session_id=payload.session_id,
            user_id=payload.user_id,
        )
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    except AgentRequestError as error:
        raise HTTPException(status_code=502, detail=_agent_error(error)) from error
    return ChatResponse(
        reply=result.content,
        tools_used=result.tools_used,
        rounds=result.rounds,
        session_id=result.session_id,
        finish_reason=result.finish_reason,
    )


def _sse(event: dict) -> str:
    return f"data: {json.dumps(event, ensure_ascii=False)}\n\n"


@app.post("/chat/stream")
def chat_stream(payload: ChatRequest, request: Request) -> StreamingResponse:
    def event_source() -> Iterator[str]:
        try:
            yield from (
                _sse(event)
                for event in _agent(request).run_events(
                    payload.message,
                    session_id=payload.session_id,
                    user_id=payload.user_id,
                )
            )
        except ValueError as error:
            yield _sse({"type": "error", "message": str(error), "code": "bad-request"})
        except AgentRequestError as error:
            yield _sse({"type": "error", **_agent_error(error)})
        except Exception:
            yield _sse({"type": "error", "message": "Agent request failed", "code": "agent-error"})

    return StreamingResponse(
        event_source(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )
