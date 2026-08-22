# DeepSeek Harness 迁移 Phase 0 实测结论

实测日期：2026-08-21
分支：`agent/migrate-to-dsh`
Phase 0 结论：**门禁未通过；resume / fork / replay 不可达。** 2026-08-22 用户在知晓该限制后明确要求继续，因此后续按“仅保证同一服务进程内持久会话”的降级边界完成了生产迁移。

## 1. 环境与版本

- Python：3.11.15
- `deepseek-harness-sdk`：`0.1.1rc1`
- `deepseek-harness-runtime-bin`：`0.1.1rc1`
- `@deepseek-ai/dsh` npm 最新版本：`0.1.1-rc.2`
- 核对的 DeepSeek Harness 仓库提交：`b150a551b8d465e31e418e1b2eaf5e79bbb7d28e`
- 本项目端点类型：OpenAI 官方端点；密钥和完整 `.env` 值未写入代码、日志或本文档

隔离环境安装：

```bash
./eyeye-agent/.venv/bin/python -m venv spike/dsh/.venv
./spike/dsh/.venv/bin/python -m pip install -r spike/dsh/requirements.txt
```

本机没有配置 `DEEPSEEK_API_KEY`，因此没有执行 DeepSeek 官方端点的最小例；本项目实际使用的 OpenAI 端点已完成真实调用验证。

## 2. 未知项一：现有端点能否接入 dsh

**结论：可以，但必须走 `@deepseek-ai/dsh-llm-pi-ai` 的 `openai` 路由。**

`spike/dsh/cordis.yml` 使用：

- provider：`openai`
- API 协议：`openai-completions`
- endpoint：只从 `OPENAI_BASE_URL` 环境变量读取
- credential：只用 `apiKeyEnv: OPENAI_API_KEY` 引用
- model：只从 `MODEL` 环境变量读取

真实模型曾返回标记 `DSH_OPENAI_ENDPOINT_OK`，MCP 工具调用和同进程多轮也通过了同一条模型路由。另一次独立端点探测遇到一次 `TRANSPORT` 错误，随后工具和多轮请求成功，判定为瞬时链路错误，不是协议不兼容。

本机外网经环境代理访问。捆绑 Node 运行时默认不启用环境代理时，每次请求约 10 秒后以 `TIMEOUT` 失败；给运行时设置 `NODE_USE_ENV_PROXY=1` 后调用成功。部署时必须保留这一环境设置，或保证运行环境可以直连端点。

## 3. 未知项二：自定义工具如何注册

**结论：Python SDK 没有进程内工具注册 API；文档化且实测可用的路径是 MCP。**

`spike/dsh/time_server.py` 用 PyPI `mcp` 包把现有 `app/tools/get_current_time.py` 业务函数暴露为 stdio MCP 工具，没有复制它的业务实现。

独立 MCP 客户端实测：

```text
tool_names = ["get_current_time"]
is_error = false
structured_content = true
```

接入 dsh 后，真实模型实际调用：

```text
mcp__eyeye__get_current_time
```

首次接入还暴露出旧 `app/tools/__init__.py` 的副作用：导入一个工具会触发全量 `pkgutil` 自动发现，导致 spike 的隔离环境被迫加载其他工具依赖。spike 通过只加载目标模块绕开；若未来进入 Phase 1，应该按计划移除自动发现并显式注册四个 MCP 工具。

## 4. 未知项三：resume / fork / replay 是否可从 Python SDK 到达

**结论：不可达。这是本次门禁失败项。**

### 4.1 同一运行时内的多轮会话

复用同一个 `DeepSeekHarness` 实例和 `session_id` 时，两轮都以 `completed` 结束，第二轮能回忆第一轮给出的测试代号。说明服务进程不重启时，SDK 的多轮会话可用。

### 4.2 进程重启后的 resume

关闭 Harness 后创建新实例，再用相同 `session_id` 发送消息，实测结果：

```text
finish_reason = error
final_response = ""
error = session "..." already has a persisted log on disk that does not match this live session (id collision)
```

因此当前 Python SDK 的持久化日志不能在新进程中恢复为可继续对话的会话。

### 4.3 fork 与 replay

已安装 SDK 的高层对象只有 `run` / `start_session`，没有 `fork`、`resume` 或 `replay` 方法。对 JSON-RPC 运行时直接发请求也被明确拒绝：

```text
session/fork   -> unknown DeepSeek Harness SDK runtime method: session/fork
session/replay -> unknown DeepSeek Harness SDK runtime method: session/replay
session/resume -> unknown DeepSeek Harness SDK runtime method: session/resume
```

当前 SDK JSON-RPC server 的源码分发器只接受：

```text
initialize
session/prompt
shutdown
```

所以 Harness 内部虽有 session store 的 fork/resume 能力，Python SDK 使用的 JSON-RPC 入口没有把它们暴露出来。

### 4.4 JSONL 文件结构

实际结构：

```text
spike/dsh/sessions/
└── --Users-mac-eyeye-eyeye-agent--/
    └── <session_id>/
        └── session.jsonl
```

`session.jsonl` 首行是 session header，后续是带递增 `seq` 的事件，包括 `user/message`、`request/header`、`request/context`、`assistant/chunk`、`assistant/message`、`tool/call`、`tool/result`、`turn/end` 等。文件可以作为普通 JSONL 读取和搜索，但 Python SDK 没有把它重新 replay/resume 成活会话的 API；“能读文件”不等于“SDK replay 可用”。

运行生成的会话目录已加入 `.gitignore`，不会提交用户对话或行为数据。

## 5. 门禁判定

| 门禁项 | 结果 |
|---|---|
| 本项目真实模型端点 | 通过；需 `llm-pi-ai` + Node 环境代理开关 |
| MCP 工具接入 | 通过；独立客户端与真实模型工具调用均成功 |
| 同进程持久多轮 | 通过 |
| 进程重启 resume | **失败**；持久日志 ID collision |
| fork | **失败**；Python SDK / JSON-RPC 未暴露 |
| replay | **失败**；Python SDK / JSON-RPC 未暴露 |

迁移计划明确规定第 5 项为红时先停下来报告，因为 fork/resume/replay 是换用 dsh 的主要收益。Phase 0 报告完成时，以下生产代码均尚未改动；得到用户“继续”的明确决定后才进入降级迁移：

- `eyeye-agent/app/core/agent.py`
- `eyeye-agent/app/core/registry.py`
- `eyeye-agent/app/core/llm.py`
- `eyeye-agent/app/main.py`
- `eyeye-agent/app/tools/*.py`
- 数据采集、存储、知识库和真实数据库

## 6. 当时的可选下一步与决定

1. **等待/升级到 Python SDK 与 JSON-RPC server 正式暴露 resume、fork、replay 的版本，再继续 Phase 1。** 这最符合原迁移目标，回退成本最低。
2. 接受能力缩水，只使用同一进程内的持久多轮继续迁移。服务重启会丢失可恢复性，fork/replay 也不可用，不建议把它当作原计划完成。
3. 自行扩展或维护一套 JSON-RPC server，把 Harness 内部 session API 暴露给 Python。可获得目标能力，但会显著增加对 v0.1 内部接口的耦合和后续维护成本，应作为独立技术决策，不应悄悄塞进本次迁移。

用户选择了第 2 项。实现没有伪装 fork/replay 已可用：同进程多轮正常工作；服务重启后复用旧 `session_id` 会显式返回 `resume-unsupported`，提示新建对话。

## 7. 复跑

```bash
./spike/dsh/.venv/bin/python spike/dsh/run_spike.py
```

脚本只报告版本、完成状态、事件类型、工具名和协议错误，不输出 API key 或完整 endpoint。

## 8. 核对资料

- DeepSeek Harness Python SDK：<https://github.com/deepseek-ai/deepseek-harness/blob/master/python/sdk/README.md>
- Python SDK 实际 API：<https://github.com/deepseek-ai/deepseek-harness/blob/master/python/sdk/src/deepseek_harness/api.py>
- JSON-RPC server：<https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/sdk/server/src/server.ts>
- `llm-pi-ai`：<https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/llm/llm-pi-ai/README.md>
- MCP client：<https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/mcp/mcp-client/README.md>

## 9. 降级迁移实施结果

已完成：

- 四个纯业务工具移除旧 `@tool` 装饰器，由 `eyeye-agent/app/mcp_server.py` 显式暴露为 stdio MCP。
- `eyeye-agent/cordis.yml` 组合 JSON-RPC server、`llm-pi-ai`、MCP、Zstd 会话持久化、checkpoint、压缩和前台子代理；不挂载 bash/文件系统，避免绕过聚合数据边界。
- `app/core/agent.py` 改为进程内复用一个 `DeepSeekHarness`，系统提示与旧版字节级相同；日期和 `user_id` 位于新会话第一条用户上下文。
- FastAPI lifespan 负责启动/关闭 runtime；`/chat` 与 `/chat/stream` 改为客户端只传增量消息和 `session_id`。
- 前端“新对话”重置 `session_id`，不再回传最近 20 条历史。
- `requirements.txt` 精确锁定 `deepseek-harness-sdk==0.1.1rc1` 与 `mcp==1.12.4`。
- `scripts/check_mcp_tools.py` 固化四工具 schema 与业务 JSON 等价；`scripts/check_agent.py` 使用真实模型覆盖数据、知识、拒绝编造、时间、行为统计和持久多轮。

实测通过：

- Cordis 生产组合启动。
- 四工具独立 MCP list/call 与逐字节业务结果对比。
- 真实模型完整七轮验收。
- FastAPI SSE 实际收到 `tool_call`、`tool_result`、`reply`。
- Mac 采集短跑写入了一条 `mac_tracker` / `screen_session` 记录；但最终代码按计划保留原存储层后，这条午夜附近记录会受下述 UTC 日期问题影响，Agent 回查新聚合没有形成最终闭环。因此原计划第 9 项只能算部分通过。
- 摄像头脚本成功走到设备打开阶段，但当前终端没有 macOS 摄像头权限，因此无法完成真实帧采集；脚本给出了预期的权限错误，未写入原始帧或行为数据。
- 基础 Harness/MCP 依赖可正常安装和运行。共享开发环境的可选视觉依赖另有既存冲突：`opencv-python 5.0.0.93` 要求 NumPy 2，而 `requirements-vision.txt` 为 MediaPipe 固定了 `numpy<2`。本次没有改写采集依赖，摄像头完整验收还需单独收紧 OpenCV 版本并处理系统权限。

采集验证还发现一个迁移范围外的问题：SQLite 的 `date(started_at)` 会把带 `+08:00` 的 ISO 时间转换成 UTC，午夜附近的数据可能落到前一天。本次计划明确要求存储层保持不变，因此没有把日期口径修复混入 Harness 迁移；建议后续单独改为本地日期比较，并补边界测试。

没有作为本次降级迁移能力开放：

- Code Mode。它提供接近通用代码执行的能力，会扩大本服务的本机执行面，并可能绕开“只由 MCP 返回聚合数据”的隐私边界。当前四个只读业务工具不需要它。
- 定时任务。Harness timer 依赖活会话触发，而当前 Python SDK + HTTP/SSE 接口没有后台结果投递通道；同时旧会话在服务重启后不能 resume。现在开放会产生不可兑现的用户预期，待 SDK 恢复和异步投递设计完成后再单独接入。
