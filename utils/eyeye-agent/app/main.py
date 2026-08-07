"""FastAPI entry point for the Phase 1 chat demo."""

from __future__ import annotations

import json
from collections.abc import Iterator
from contextlib import asynccontextmanager
from typing import Literal

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field

from app import config
from app.core.agent import Agent
from app.storage import repository


@asynccontextmanager
async def lifespan(_: FastAPI):
    repository.initialize_database()
    yield


app = FastAPI(title="EyeEye Agent", version="0.1.0", lifespan=lifespan)
agent = Agent()


class HistoryMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=20_000)


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=20_000)
    history: list[HistoryMessage] = Field(default_factory=list, max_length=20)
    user_id: Literal[1] = 1


class ChatResponse(BaseModel):
    reply: str
    tools_used: list[str]
    rounds: int
    session_id: str


@app.get("/", include_in_schema=False)
def chat_page() -> FileResponse:
    return FileResponse(config.PROJECT_ROOT / "app" / "static" / "index.html")


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/chat", response_model=ChatResponse)
def chat(request: ChatRequest) -> ChatResponse:
    try:
        result = agent.run(
            request.message,
            [message.model_dump() for message in request.history],
            request.user_id,
        )
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    except Exception as error:
        raise HTTPException(status_code=502, detail="Agent request failed") from error
    return ChatResponse(
        reply=result.content,
        tools_used=result.tools_used,
        rounds=result.rounds,
        session_id=result.session_id,
    )


def _sse(event: dict) -> str:
    return f"data: {json.dumps(event, ensure_ascii=False)}\n\n"


@app.post("/chat/stream")
def chat_stream(request: ChatRequest) -> StreamingResponse:
    def event_source() -> Iterator[str]:
        try:
            for event in agent.run_events(
                request.message,
                [message.model_dump() for message in request.history],
                request.user_id,
            ):
                yield _sse(event)
        except ValueError as error:
            yield _sse({"type": "error", "message": str(error)})
        except Exception:
            yield _sse({"type": "error", "message": "Agent request failed"})

    return StreamingResponse(
        event_source(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )
