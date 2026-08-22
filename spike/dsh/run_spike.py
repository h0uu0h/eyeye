"""Exercise the Phase 0 DeepSeek Harness migration gates against the real model."""

from __future__ import annotations

import json
import time
from importlib.metadata import version
from pathlib import Path
from typing import Any

from deepseek_harness import DeepSeekHarness
from dotenv import dotenv_values
from pydantic import BaseModel, ConfigDict


REPOSITORY_ROOT = Path(__file__).resolve().parents[2]
AGENT_ROOT = REPOSITORY_ROOT / "eyeye-agent"
SPIKE_ROOT = Path(__file__).resolve().parent
SESSION_ROOT = SPIKE_ROOT / "sessions"
CORDIS_PATH = SPIKE_ROOT / "cordis.yml"
MCP_SERVER_PATH = SPIKE_ROOT / "time_server.py"


class AnyObject(BaseModel):
    model_config = ConfigDict(extra="allow")


def required_env() -> tuple[dict[str, str], str]:
    values = dotenv_values(AGENT_ROOT / ".env")
    required = ("OPENAI_API_KEY", "OPENAI_BASE_URL", "MODEL")
    missing = [name for name in required if not values.get(name)]
    if missing:
        raise RuntimeError(f"Missing required .env keys: {', '.join(missing)}")

    model = str(values["MODEL"])
    runtime_env = {
        "OPENAI_API_KEY": str(values["OPENAI_API_KEY"]),
        "OPENAI_BASE_URL": str(values["OPENAI_BASE_URL"]),
        "MODEL": model,
        # The bundled Node runtime does not opt into ambient proxy variables by
        # default; this host reaches external APIs through its configured proxy.
        "NODE_USE_ENV_PROXY": "1",
        "DSH_SPIKE_PYTHON": str(SPIKE_ROOT / ".venv" / "bin" / "python"),
        "DSH_SPIKE_MCP_SERVER": str(MCP_SERVER_PATH),
        "DSH_EYEYE_AGENT_ROOT": str(AGENT_ROOT),
    }
    return runtime_env, model


def harness_options(runtime_env: dict[str, str], model: str) -> dict[str, Any]:
    return {
        "provider": "openai",
        "model": model,
        "max_tokens": 2048,
        "cwd": str(AGENT_ROOT),
        "session_root": str(SESSION_ROOT),
        "cordis": str(CORDIS_PATH),
        "env": runtime_env,
        "request_timeout_seconds": 180,
    }


def event_types(result: Any) -> list[str]:
    return [
        str(event.get("type"))
        for event in result.events
        if isinstance(event, dict) and event.get("type")
    ]


def tool_names(result: Any) -> list[str]:
    names: list[str] = []
    for event in result.events:
        if not isinstance(event, dict) or event.get("type") != "tool/call":
            continue
        data = event.get("data")
        if not isinstance(data, dict):
            continue
        name = data.get("name") or data.get("toolName")
        if isinstance(name, str):
            names.append(name)
    return names


def turn_error(result: Any) -> dict[str, Any] | None:
    for event in reversed(result.events):
        if not isinstance(event, dict) or event.get("type") != "turn/end":
            continue
        data = event.get("data")
        reason = data.get("reason") if isinstance(data, dict) else None
        error = reason.get("error") if isinstance(reason, dict) else None
        return error if isinstance(error, dict) else None
    return None


def run() -> None:
    runtime_env, model = required_env()
    SESSION_ROOT.mkdir(parents=True, exist_ok=True)
    run_id = str(time.time_ns())
    tool_session_id = f"dsh-spike-tool-{run_id}"
    conversation_session_id = f"dsh-spike-conversation-{run_id}"
    results: dict[str, Any] = {
        "sdk_version": version("deepseek-harness-sdk"),
        "provider": "openai",
        "endpoint_test": {},
        "mcp_test": {},
        "same_process_multiturn": {},
        "restart_resume": {},
        "wire_methods": {},
    }

    options = harness_options(runtime_env, model)
    with DeepSeekHarness(**options) as harness:
        endpoint_result = harness.run(
            "只回复：DSH_OPENAI_ENDPOINT_OK",
            session_id=f"dsh-spike-endpoint-{run_id}",
        )
        results["endpoint_test"] = {
            "finish_reason": endpoint_result.finish_reason,
            "marker_seen": "DSH_OPENAI_ENDPOINT_OK" in endpoint_result.final_response,
            "event_types": event_types(endpoint_result),
        }

        tool_result = harness.run(
            "必须调用 mcp__eyeye__get_current_time；调用后只回复工具返回的 datetime 和 timezone。",
            session_id=tool_session_id,
        )
        results["mcp_test"] = {
            "finish_reason": tool_result.finish_reason,
            "tool_names": tool_names(tool_result),
            "response_nonempty": bool(tool_result.final_response.strip()),
        }

        first = harness.run(
            "本次测试代号是 EYEYE-CONTEXT-731。请只回复：已记住。",
            session_id=conversation_session_id,
        )
        second = harness.run(
            "刚才的测试代号是什么？只回复代号。",
            session_id=conversation_session_id,
        )
        results["same_process_multiturn"] = {
            "first_finish_reason": first.finish_reason,
            "second_finish_reason": second.finish_reason,
            "remembered": "EYEYE-CONTEXT-731" in second.final_response,
        }

        for method, params in (
            (
                "session/fork",
                {"sessionId": tool_session_id, "childSessionId": f"dsh-spike-fork-{run_id}"},
            ),
            ("session/replay", {"sessionId": tool_session_id}),
            ("session/resume", {"sessionId": conversation_session_id}),
        ):
            try:
                harness.client.request(method, params, response_model=AnyObject)
            except Exception as error:  # The precise protocol rejection is the evidence.
                results["wire_methods"][method] = {
                    "available": False,
                    "error_type": type(error).__name__,
                    "error": str(error),
                }
            else:
                results["wire_methods"][method] = {"available": True}

    with DeepSeekHarness(**options) as restarted_harness:
        restarted = restarted_harness.run(
            "进程重启后，刚才的测试代号是什么？只回复代号。",
            session_id=conversation_session_id,
        )
        results["restart_resume"] = {
            "finish_reason": restarted.finish_reason,
            "remembered": "EYEYE-CONTEXT-731" in restarted.final_response,
            "response_nonempty": bool(restarted.final_response.strip()),
            "error": turn_error(restarted),
            "event_types": event_types(restarted),
        }

    results["session_files"] = sorted(
        str(path.relative_to(SESSION_ROOT))
        for path in SESSION_ROOT.rglob("*")
        if path.is_file() and run_id in str(path)
    )
    print(json.dumps(results, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    run()
