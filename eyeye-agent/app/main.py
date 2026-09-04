"""FastAPI entry point backed by one reusable DeepSeek Harness runtime."""

from __future__ import annotations

import json
import shutil
from collections.abc import Iterator
from contextlib import asynccontextmanager
from datetime import date, timedelta
from typing import Literal

from fastapi import FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from app import config
from app.core.agent import Agent, AgentRequestError
from app.loop_api import router as loop_router
from app.storage import repository
from app.tools.query_behavior_stats import query_behavior_stats
from app.tools.query_usage_data import query_usage_data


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
app.include_router(loop_router)
app.mount(
    "/assets",
    StaticFiles(directory=config.PROJECT_ROOT / "app" / "static" / "assets"),
    name="assets",
)


Audience = Literal["doctor", "parent", "child"]


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=20_000)
    session_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=128,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]*$",
    )
    user_id: Literal[1] = 1
    audience: Audience = "parent"


class ChatResponse(BaseModel):
    reply: str
    tools_used: list[str]
    rounds: int
    session_id: str
    finish_reason: str


class ConversationCreate(BaseModel):
    first_message: str | None = Field(default=None, max_length=20_000)
    user_id: Literal[1] = 1
    audience: Audience = "parent"


class ConversationUpdate(BaseModel):
    title: str = Field(min_length=1, max_length=80)
    user_id: Literal[1] = 1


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


@app.get("/dashboard")
def dashboard(
    days: int = Query(default=14, ge=1, le=30),
    user_id: int = 1,
) -> dict:
    """Return the same local aggregates used by the agent tools for product pages."""
    end = date.today()
    start = end - timedelta(days=days - 1)
    return {
        "period": {"start_date": start.isoformat(), "end_date": end.isoformat()},
        "user": repository.get_user(user_id),
        "usage": query_usage_data(user_id, start.isoformat(), end.isoformat()),
        "behavior": query_behavior_stats(user_id, start.isoformat(), end.isoformat()),
    }


@app.get("/conversations")
def conversations(user_id: int = 1) -> dict:
    return {"conversations": repository.list_conversations(user_id=user_id)}


@app.post("/conversations", status_code=201)
def create_conversation(payload: ConversationCreate) -> dict:
    return repository.create_conversation(
        user_id=payload.user_id,
        audience=payload.audience,
        first_message=payload.first_message,
    )


@app.get("/conversations/{conversation_id}")
def conversation_detail(conversation_id: str, user_id: int = 1) -> dict:
    conversation = repository.get_conversation(
        conversation_id=conversation_id,
        user_id=user_id,
    )
    if conversation is None:
        raise HTTPException(status_code=404, detail="Conversation not found")
    conversation.pop("runtime_session_id", None)
    return conversation


@app.patch("/conversations/{conversation_id}")
def rename_conversation(conversation_id: str, payload: ConversationUpdate) -> dict:
    try:
        conversation = repository.rename_conversation(
            conversation_id=conversation_id,
            user_id=payload.user_id,
            title=payload.title,
        )
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    if conversation is None:
        raise HTTPException(status_code=404, detail="Conversation not found")
    return conversation


@app.delete("/conversations/{conversation_id}", status_code=204)
def delete_conversation(
    conversation_id: str,
    request: Request,
    user_id: int = 1,
) -> Response:
    runtime_session_ids = repository.conversation_runtime_session_ids(
        conversation_id=conversation_id,
        user_id=user_id,
    )
    if not repository.delete_conversation(
        conversation_id=conversation_id,
        user_id=user_id,
    ):
        raise HTTPException(status_code=404, detail="Conversation not found")
    for session_id in runtime_session_ids:
        _agent(request).forget_session(session_id)
        for session_dir in config.SESSION_ROOT.glob(f"*/{session_id}"):
            if session_dir.is_dir() and session_dir.parent.parent == config.SESSION_ROOT:
                shutil.rmtree(session_dir)
    return Response(status_code=204)


@app.post("/chat", response_model=ChatResponse)
def chat(payload: ChatRequest, request: Request) -> ChatResponse:
    try:
        result = _agent(request).run(
            _message_with_history([], payload.message, payload.audience),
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


def _message_with_history(
    messages: list[dict],
    current_message: str,
    audience: str,
) -> str:
    """Create a bounded replay prompt when a runtime session cannot be resumed."""
    audience_label = {"doctor": "医生", "parent": "家长", "child": "儿童"}[audience]
    remaining = max(0, 30_000 - len(current_message))
    selected: list[dict[str, str]] = []
    for message in reversed(messages):
        item = {
            "role": str(message["role"]),
            "content": str(message["content"]),
        }
        size = len(json.dumps(item, ensure_ascii=False))
        if selected and size > remaining:
            break
        if size > remaining:
            continue
        selected.append(item)
        remaining -= size
    selected.reverse()
    history = json.dumps(selected, ensure_ascii=False)
    history_block = (
        "<restored-conversation-history>\n"
        "这是该本地会话此前的用户与助手消息。请延续上下文，不要逐条复述。\n"
        f"{history}\n"
        "</restored-conversation-history>\n\n"
        if selected
        else ""
    )
    return (
        "<eyeye-audience-context>\n"
        f"当前使用者角色：{audience_label}。请调整表达粒度，但保持医疗边界与证据标准不变。\n"
        "</eyeye-audience-context>\n\n"
        f"{history_block}"
        "<current-user-message>\n"
        f"{current_message}\n"
        "</current-user-message>"
    )


@app.post("/chat/stream")
def chat_stream(payload: ChatRequest, request: Request) -> StreamingResponse:
    def event_source() -> Iterator[str]:
        try:
            yield from (
                _sse(event)
                for event in _agent(request).run_events(
                    _message_with_history([], payload.message, payload.audience),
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


@app.post("/conversations/{conversation_id}/chat/stream")
def conversation_chat_stream(
    conversation_id: str,
    payload: ChatRequest,
    request: Request,
) -> StreamingResponse:
    conversation = repository.get_conversation(
        conversation_id=conversation_id,
        user_id=payload.user_id,
    )
    if conversation is None:
        raise HTTPException(status_code=404, detail="Conversation not found")

    prior_messages = conversation["messages"]
    runtime_session_id = conversation.get("runtime_session_id")
    if not _agent(request).has_live_session(runtime_session_id):
        runtime_session_id = None
    agent_message = (
        payload.message
        if runtime_session_id
        else _message_with_history(
            prior_messages,
            payload.message,
            str(conversation["audience"]),
        )
    )

    def event_source() -> Iterator[str]:
        step_events: list[dict] = []
        try:
            repository.append_conversation_message(
                conversation_id=conversation_id,
                user_id=payload.user_id,
                role="user",
                content=payload.message,
            )
            for event in _agent(request).run_events(
                agent_message,
                session_id=runtime_session_id,
                user_id=payload.user_id,
            ):
                if event.get("type") in {"reasoning", "tool_call", "tool_result"}:
                    step_events.append(event)
                if event.get("type") == "reply":
                    repository.append_conversation_message(
                        conversation_id=conversation_id,
                        user_id=payload.user_id,
                        role="assistant",
                        content=str(event.get("content") or ""),
                        steps=step_events,
                    )
                    session_id = event.get("session_id")
                    if isinstance(session_id, str):
                        repository.set_conversation_runtime_session(
                            conversation_id=conversation_id,
                            user_id=payload.user_id,
                            runtime_session_id=session_id,
                        )
                    event = {**event, "conversation_id": conversation_id}
                yield _sse(event)
        except ValueError as error:
            yield _sse({"type": "error", "message": str(error), "code": "bad-request"})
        except AgentRequestError as error:
            yield _sse({"type": "error", **_agent_error(error)})
        except Exception:
            yield _sse(
                {"type": "error", "message": "Agent request failed", "code": "agent-error"}
            )

    return StreamingResponse(
        event_source(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )
