# 护眼 AI Agent · Phase 1

一个可扩展的护眼 Agent 骨架：用户消息进入手写 tool-use 循环，模型按需查询本地聚合数据或证据语料，再生成带数据或来源的回复。本阶段不实现提醒、日报、真实硬件接入或完整医学知识库。

## 运行要求

- Python 3.11 或更高版本
- 项目根目录 `.env` 包含 `OPENAI_API_KEY`、`OPENAI_BASE_URL`、`MODEL`
- `OPENAI_BASE_URL` 指向支持 Chat Completions 与 function calling 的 OpenAI 兼容端点

密钥仅由 `app/config.py` 通过 `python-dotenv` 读取；不要把 `.env`、`data/` 或运行日志提交到版本库。

## 10 分钟启动

在 `eyeye-agent/` 目录执行：

```bash
python3.11 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
```

当前交付目录已经从父目录复制了 `.env`。如果在新机器上部署，请自行把已配置的 `.env` 放到本目录；不要把密钥粘贴到命令、文档或日志中。

先验证模型并生成可重复的 30 天模拟数据：

```bash
python scripts/check_llm.py
python scripts/seed_mock_data.py
```

启动服务：

```bash
uvicorn app.main:app --reload
```

浏览器打开 [http://127.0.0.1:8000](http://127.0.0.1:8000)，健康检查为 `GET /health`。

## 链路验收 A

1. 运行 `python scripts/seed_mock_data.py`，输出应显示 30 条 daily summaries。
2. 启动 Web 服务，在聊天页问“我这周用眼时长怎么样”。
3. 回复下方应显示调用了 `query_usage_data`，数字来自本地 `daily_summary`。
4. 再问“20-20-20 是什么”，应调用 `search_knowledge` 且回复注明来源。

也可在命令行完成 M3 验收：

```bash
# 确定性模型：验证真实 agent 循环、registry、工具和数据库，不产生 API 调用
python scripts/check_agent.py

# 使用 .env 中配置的真实模型验证 function calling
python scripts/check_agent.py --live
```

脚本覆盖本周数据、20-20-20、拒绝编造昨日数据和当前时间四种场景。

## 扩展性验收 B

### 新增工具

一个工具就是 `app/tools/` 下的一个自包含文件：在函数上使用 `@tool(...)` 同时完成 schema 声明和注册。`app/tools/__init__.py` 会在启动时自动发现模块，Agent 只依赖 registry，无需改循环。

`app/tools/get_current_time.py` 是扩展演示：它没有对应的 core 改动，重启后问“现在几点”即可看到 `get_current_time` 调用。新增其他工具时照此新建一个文件即可。

### 新增数据源

实现 `app/datasources/base.py` 中固定的接口：

```python
class NewSource(DataSource):
    name = "new_source"

    def collect(self, since: datetime) -> list[EyeUsageEvent]:
        ...
```

数据源只产出统一事件，不直接访问 SQLite。采集流程把事件交给 `storage/repository.py` 落库和聚合；禁止给单个来源新建专用表。

### 更换模型或端点

只修改 `.env` 中的 `MODEL`，或同时修改 `OPENAI_BASE_URL`，重启进程即可。上层代码不引用具体模型名或服务地址。可再次运行 `python scripts/check_llm.py` 验证。

## API

- `GET /`：静态聊天页
- `GET /health`：返回 `{"status":"ok"}`
- `POST /chat`：请求体为 `{"message":"...", "history":[], "user_id":1}`；返回回复、调用过的工具、轮数和本地日志 session ID

Phase 1 固定单用户 `user_id=1`。前端最多回传最近 20 条 user/assistant 历史；工具调用消息由服务端管理，不接受客户端伪造。

## 设计边界

- SQLite 使用统一 `eye_usage_events` 和 `daily_summary`；业务代码只能经 repository 访问。
- LLM 只收到工具返回的每日/区间聚合，不收到逐条原始事件。
- `KnowledgeStore.search(query, audience, evidence_level)` 接口固定；当前 `MemoryStore` 仅加载三条示例语料。
- Agent 最多运行 8 轮。每轮完整消息及工具入参/出参写入 `data/agent_logs/*.jsonl`，目录默认忽略。
- 助手不是医生，不做诊断、不推荐处方药或治疗方案；知识库无结果时应明确说明没有依据。

## 示例语料来源

- [AAO EyeWiki：Computer Vision Syndrome (Digital Eye Strain)](https://eyewiki.aao.org/Computer_Vision_Syndrome_(Digital_Eye_Strain))
- [国家疾控局：《儿童青少年近视防控公共卫生综合干预技术指南》](https://www.ndcpa.gov.cn/jbkzzx/c100014/common/content/content_1698993133712699392.html)
- [Cochrane Review CD013244：Blue-light filtering spectacle lenses](https://www.cochrane.org/evidence/CD013244_blue-light-filtering-spectacle-lenses-visual-performance-macular-back-part-eye-protection-and)
