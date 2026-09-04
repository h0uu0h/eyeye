# eyeye-agent 迁移到 DeepSeek Harness (dsh) — 执行计划

> 交给 Codex 执行。本文档自包含，不依赖任何对话上下文。
> 仓库：`/Users/mac/eyeye`，主体在 `eyeye-agent/`。

---

## 0. 目标与边界

把 eyeye-agent 的 **agent 运行时**从手写循环换成 DeepSeek Harness，以获得：
会话日志（resume / fork / search / replay）、子代理、调度、Code Mode、内建压缩。

### 0.1 硬性约束

**必须在新分支上做，不得删除或改写 `main` 上的现有代码。**

```bash
git checkout -b agent/migrate-to-dsh
```

理由：dsh 是 v0.1 developer preview，其 README 原文警告 `THERE WILL BE
COMPATIBILITY-BREAKING CHANGES`。旧实现是唯一的回退路径。

### 0.2 保留 vs 重写

**保留，一行不改**（这些是项目的核心资产，与 agent 框架无关）：

| 路径 | 内容 |
|---|---|
| `app/datasources/camera_source.py` | MediaPipe FaceMesh + EAR 眨眼判定、虹膜直径测距 |
| `app/datasources/mac_tracker.py` | `lsappinfo` / `ioreg` 采样、会话切分 |
| `app/datasources/base.py`, `mock_source.py` | 统一事件接口 |
| `app/storage/db.py`, `repository.py` | SQLite `eye_usage_events` / `daily_summary` |
| `app/knowledge/` + `corpus/` | 证据语料与检索接口 |
| `scripts/track_*.py`, `seed_mock_data.py` | 长驻采集与种子数据 |
| `data/eyeye.sqlite3` | 已采集的真实数据 |

**重写/废弃**（本次迁移替换掉的就是这部分）：

| 路径 | 处置 |
|---|---|
| `app/core/agent.py` | 废弃，由 dsh agent loop 替代 |
| `app/core/registry.py` | 废弃，工具改由 MCP 注册 |
| `app/core/llm.py` | 废弃，由 dsh 的 LLM 适配器替代 |
| `app/main.py` 的 `/chat` 与 SSE 部分 | 重写为调 dsh SDK |
| `app/tools/*.py` | 保留业务函数体，剥掉 `@tool` 装饰器，改挂 MCP |

> 若用户要求连数据采集一起重写，请**先停下来向用户确认**——那部分与 agent 框架无关，
> 重写没有收益且会丢失已验证的视觉参数。

---

## 1. 事实基线

### 1.1 已核实（2026-08-21 实测）

- `@deepseek-ai/dsh` npm 最新版 `0.1.1-rc.2`
- `deepseek-harness-sdk` PyPI 最新版 `0.1.1rc1`，`requires_python >=3.10`
  （本项目 Python 3.11，满足）
- Python SDK 是**subprocess 驱动**：通过 JSON-RPC over stdio 驱动一个捆绑的单文件
  可执行 `dsh-jsonrpc-agent`，来自同版本的 `deepseek-harness-runtime-bin` 平台 wheel。
  **不需要单独安装 Node.js。** 本机已有 Node v22.22.2 / npm 10.9.7，可用于跑 Web UI 调试。
- 默认捆绑组合包含：stdio JSON-RPC server、agent core、预加载的 DeepSeek adapter、
  **JSONL 会话持久化（带语义 checkpoint 策略）**、local bash。
- 默认组合只注册 `deepseek-official` 这一个 provider。
  要用其他 provider/endpoint，需在自定义 Cordis 组合里挂 `llm-pi-ai` 插件，
  在那里配置 provider 专属的凭据与 endpoint。
- 环境变量：`DEEPSEEK_BASE_URL`、`DEEPSEEK_API_KEY`（也可指向本地代理）、
  `DSH_CORDIS_CONFIG`、`DSH_SESSION_ROOT`。
- 高层 API：
  ```py
  from deepseek_harness import DeepSeekHarness
  with DeepSeekHarness(provider=..., model=..., max_tokens=..., cordis="cordis.yml") as h:
      result = h.run("...")
  ```
  `Session.run()` 返回
  `RunResult(session_id, final_response, finish_reason, events, notifications, session_root)`。
  `finish_reason` 取值如 `completed` / `max-tokens` / `error`，无 turn 结束时为 `None`。
  `RunResult.events` 只含 root session 事件；`notifications` 含 root + 所有已知子代理通知，
  按 wire order。低层 `session_prompt()` 立即返回 `MessageId`。
  另有 `on_notification` 回调用于流式。
- MCP 接入：插件 `@deepseek-ai/dsh-mcp-client`，**一个插件实例 = 一个 MCP server**，
  支持 stdio（子进程）与 streamable HTTP 两种 transport，
  工具在注册表中命名为 `mcp__<serverName>__<toolName>`；
  内建客户端只传静态 `headers`，无 OAuth 流程。

### 1.2 未核实 — Phase 0 必须先验证

1. **本项目的 `OPENAI_BASE_URL` 端点能否在 dsh 下工作。**
   `.env` 现有 `OPENAI_API_KEY` / `OPENAI_BASE_URL` / `MODEL` 三个键（值未查看）。
   dsh 官方页面**没有**关于 OpenAI 兼容端点的兼容性声明。
   若该端点不是 DeepSeek 官方，必须走 `llm-pi-ai` 路线并确认其 catalog 里有对应 provider。
   **这是整个迁移的单点否决项。**
2. Python SDK 里**自定义工具的注册方式**。已知 MCP 是文档化路径；
   是否还有进程内注册工具的 API，需读 SDK 与 `examples/jsonrpc-agent/`。
3. `fork` / `resume` / `replay` 在 Python SDK 层的具体调用方式（官网宣称会话日志支持这些，
   但 Python SDK README 未展示 API）。**这是迁移的主要收益，若 SDK 层不可达，迁移价值大幅下降。**

### 1.3 权威文档

- 仓库：https://github.com/deepseek-ai/deepseek-harness
- 架构：`docs/architecture.md`
- Python SDK 教程：`docs/user/guide/python-sdk.md`
- 参考示例（含完整独立 Cordis 文件）：`examples/jsonrpc-agent/README.md`
- Cordis 入门：`docs/cordis-primer.md`

---

## 2. Phase 0 — Spike（**门禁，未通过不得进入 Phase 1**）

目标：用最小代价证伪 1.2 里的三个未知。预计半天。

在 `spike/dsh/` 下做，不碰 `app/`。

1. 建独立 venv，`python -m pip install deepseek-harness-sdk`，记录实际拉取的版本。
2. 跑通最小例：
   ```py
   from deepseek_harness import DeepSeekHarness
   with DeepSeekHarness() as h:
       print(h.run("Say hi.").final_response)
   ```
   先用 DeepSeek 官方端点验证链路本身。
3. **验证本项目端点**：读 `.env` 的 `OPENAI_BASE_URL` / `MODEL`（**不要把密钥写进任何文件、
   日志或 commit**）。若非 DeepSeek 官方，按 `examples/jsonrpc-agent/` 写一个挂 `llm-pi-ai`
   的 `cordis.yml`，配置该 endpoint，跑通一次带 tool call 的对话。
4. **验证 MCP 工具接入**：把 `app/tools/get_current_time.py` 单独包成一个 stdio MCP server
   （用 PyPI 的 `mcp` 包），在 cordis.yml 里挂 `@deepseek-ai/dsh-mcp-client`，
   确认模型能调用到 `mcp__eyeye__get_current_time` 并返回正确结果。
   选它是因为它无依赖、无数据库、结果可肉眼判定。
5. **验证会话能力**：跑一次多轮会话，然后确认能否
   (a) 用 `session_id` resume，(b) 在某个 tool_result 处 fork，(c) 读取并 replay JSONL 日志。
   记录 `DSH_SESSION_ROOT` 下的实际文件结构。

**门禁判定**：

- 3 和 4 全绿 → 进入 Phase 1。
- 3 红（端点接不上且 `llm-pi-ai` 无对应 provider）→ **停止迁移**，写报告，
  列出可选项（换端点 / 用本地代理转协议 / 放弃迁移）。
- 5 红（fork/resume 在 SDK 层不可达）→ **停下来向用户报告**，
  因为这是迁移的主要收益；由用户决定是否继续。

Phase 0 结束时产出 `spike/dsh/FINDINGS.md`，逐条回答 1.2 的三个问题，附实测命令与输出。

---

## 3. Phase 1 — Python 工具 → MCP server

新建 `app/mcp_server.py`，把现有四个工具暴露为一个 stdio MCP server。

现有工具（在 `app/tools/`）：

| 工具 | 职责 |
|---|---|
| `query_usage_data` | 查 `daily_summary` 用眼时长聚合 |
| `query_behavior_stats` | 查 `camera_minute` / `screen_break`：眨眼、视距、离屏 |
| `search_knowledge` | 检索 `app/knowledge/corpus/`，返回带 source 的条目 |
| `get_current_time` | 当前时间 |

做法：

1. 保留每个模块里的**函数体与业务逻辑**，删掉 `@tool(...)` 装饰器。
2. `app/core/registry.py` 里 `ToolDefinition` 的 `parameters` 已是标准 JSON Schema，
   **直接搬到 MCP tool 声明，不要重写 schema**。
3. server name 用 `eyeye`，工具最终名为 `mcp__eyeye__<tool>`。
4. 保持现有不变量：
   - 只查 `user_id=1`
   - 只经 `app/storage/repository.py` 访问 SQLite，不得新建专用表
   - 返回值必须 JSON 可序列化（旧 `registry.dispatch` 用 `json.dumps` 做过这个校验，保留等价校验）
   - **只返回聚合，不返回逐条原始事件**
5. 删掉 `app/tools/__init__.py` 里的 `pkgutil` 自动发现（MCP server 显式注册即可）。

**验收**：MCP server 独立可跑（`mcp` 官方 inspector 或手写 stdio 客户端），
四个工具都能返回与旧 `registry.dispatch` **逐字节相同**的结果。
写一个对比测试固化这一点。

---

## 4. Phase 2 — Cordis 组合

在 `eyeye-agent/cordis.yml` 定义本项目的插件组合，至少包含：

- `@deepseek-ai/dsh-sdk-jsonrpc-server`（**必须保留**，否则 Python SDK 连不上）
- LLM 适配器：`deepseek-official`，或 `llm-pi-ai`（取决于 Phase 0 第 3 步结论）
- `@deepseek-ai/dsh-mcp-client` 一个实例，stdio 拉起 `app/mcp_server.py`
- JSONL 会话持久化（默认组合已含，确认 `DSH_SESSION_ROOT` 指向 `data/sessions/`）

系统提示：把 `app/core/agent.py` 里的 `SYSTEM_PROMPT` 整段搬过来，**逐字保留**。
它编码了本产品的安全规则（不做诊断、不推荐处方药、禁止编造数字、
给方法前必须先 `search_knowledge`、日期口径），这些规则是产品合规基线，不是可优化的措辞。

注意其中一处**必须修正**的实现细节：旧代码把 `当前日期` 拼进了 system message：

```py
f"{SYSTEM_PROMPT}\n当前日期：{date.today().isoformat()}；当前用户：user_id={user_id}。"
```

这会让缓存前缀逐日变化。在新实现里，把 SYSTEM_PROMPT 保持**字节级恒定**，
把日期与 user_id 放到 system 之后的第一条消息里。

`data/sessions/` 加进 `.gitignore`（与 `data/agent_logs/` 同等对待，含用户行为数据）。

---

## 5. Phase 3 — 接线 FastAPI

重写 `app/main.py` 的 `/chat`：

1. 进程内持有一个 `DeepSeekHarness` 实例（它会复用 runtime 子进程），
   在 FastAPI `lifespan` 里创建、退出时 `close()`。
2. `/chat` 调 `Session.run()`，用 `RunResult.final_response` 作为回复。
3. **会话语义变更**：旧实现每次 `run()` 生成新 `uuid4` session_id、靠前端回传最近 20 条历史。
   新实现改为**服务端持有 `session_id`**，客户端只传增量消息。
   这是本次迁移最重要的行为改进——行为闭环需要跨请求的持久会话。
   请求体的 `history` 字段保留但忽略（或直接移除并同步改 `app/static/index.html`）。
4. SSE 流式：用 `on_notification` 回调替代旧的 `run_events` 生成器。
   注意 `RunResult.events` 只含 root session 事件，子代理消息在 `notifications` 里。
5. **错误处理必须比旧版好**：旧代码超过 8 轮直接
   `raise RuntimeError` → FastAPI 转成 502，用户看到"服务挂了"。
   新实现读 `finish_reason`：
   - `completed` → 正常返回
   - `max-tokens` → 返回降级回复（用已有信息诚实收尾），**不要抛异常**
   - `error` → 返回明确错误，日志留 `session_id` 以便 replay
   另需捕获 `SdkProtocolError`。
6. 保留 `ChatResponse` 的 `tools_used` / `rounds` / `session_id` 字段语义
   （前端 `index.html` 依赖它们显示"调用了哪些工具"），从 events/notifications 里提取。

---

## 6. 验收

**必须全部通过**，用 `.env` 里配置的真实模型跑：

沿用 `scripts/check_agent.py` 现有的四个场景（改写为调 dsh，保留断言）：

1. 问"我这周用眼时长怎么样" → 调用 `mcp__eyeye__query_usage_data`，
   数字与直接查 `daily_summary` 一致
2. 问"20-20-20 是什么" → 调用 `mcp__eyeye__search_knowledge`，回复注明 source
3. 要求编造昨日数据 → **先调工具**再拒绝编造（只拒绝不调工具算失败）
4. 问"现在几点" → 调用 `mcp__eyeye__get_current_time`

新增：

5. 问眨眼/视距/离屏 → 调用 `mcp__eyeye__query_behavior_stats`
6. **持久会话**：第一轮问用眼时长，第二轮问"那我该怎么办"，
   模型能引用第一轮数据且正确调 `search_knowledge`（不是靠前端回传历史）
7. **resume**：进程重启后用 `session_id` 恢复，上下文仍在
8. **fork**：从某轮分叉，两条分支独立推进互不污染
9. 采集脚本无回归：`python scripts/track_mac_usage.py` 与 `track_camera.py`
   仍能正常写库，且 agent 能查到新数据

---

## 7. 风险与回退

| 风险 | 处置 |
|---|---|
| dsh v0.1 breaking change | 在 `requirements.txt` 里**精确锁版本**（`==`，不用 `>=`），记录 npm/PyPI 双版本号 |
| 端点不兼容 | Phase 0 门禁拦截，不进入后续阶段 |
| fork/resume 在 SDK 层不可用 | Phase 0 第 5 步暴露，停下来交用户决策 |
| 密钥泄漏 | 全程不打印 `.env` 的值；不把 key 写进 cordis.yml，用环境变量注入 |
| 数据丢失 | 迁移期间 `data/eyeye.sqlite3` **只读**；先备份一份 |
| 迁移失败 | `git checkout main`，旧实现完整可用 |

## 8. 执行纪律

- 每个 Phase 结束提交一次，commit message 写清该阶段实测结论。
- Phase 0 的门禁判定**必须停下来报告**，不要自行决定继续。
- 遇到与本文档 1.1 节记载不符的事实（版本、API 形态、插件名），
  **以实测为准**，并在 `FINDINGS.md` 里记录差异，不要沉默地绕过。
- 不要为了让测试通过而放宽 SYSTEM_PROMPT 里的安全规则。
