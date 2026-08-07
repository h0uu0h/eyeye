"""M1 smoke test: perform one request against the configured model."""

from __future__ import annotations

import sys
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))

from app.core.llm import LLMClient  # noqa: E402


def main() -> None:
    reply = LLMClient().complete(
        [{"role": "user", "content": "请只回复：LLM 链路正常"}]
    )
    print(reply.get("content", ""))


if __name__ == "__main__":
    main()
