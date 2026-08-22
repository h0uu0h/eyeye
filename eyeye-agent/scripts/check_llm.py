"""Minimal live-model smoke test through the production dsh composition."""

from __future__ import annotations

import sys
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))

from app.core.agent import Agent  # noqa: E402


def main() -> None:
    agent = Agent()
    try:
        result = agent.run("请只回复：LLM 链路正常")
    finally:
        agent.close()
    if "LLM 链路正常" not in result.content:
        raise AssertionError(f"Unexpected model reply: {result.content!r}")
    print(result.content)


if __name__ == "__main__":
    main()
