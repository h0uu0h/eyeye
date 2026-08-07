# 护眼 AI Agent · Phase 1：基础设施搭建与链路打通

> 本文档是一份交给 AI 编码助手执行的开发规格。请严格按里程碑 M1→M4 顺序执行，每个里程碑通过验收后再进入下一个。
> 本期定位：**只搭基础设施、跑通 agent 架构链路，不实现具体护眼功能。** 所有业务功能（知识库内容、日报、提醒、硬件接入）都在后续阶段以"插件"形式加入，因此本期一切设计以可扩展性为第一优先级。

## 0. 项目背景

最终要做的产品：一个护眼 AI Agent，具备对话能力，能读取用户用眼数据（屏幕时长、以后来自可穿戴硬件的距离/光照等），结合医学知识库回答问题、生成报告、主动提醒。

但本期不做这些。本期只交付一个**可扩展的 agent 骨架**：

```
用户消息 / 触发器 → Agent 编排循环 → 工具调用 → 数据接口 / 知识接口 → 带来源的回复
```

链路上每个环节都要做成可替换、可新增的，并用最小的示例实现证明链路是通的。

## 0.1 密钥与环境（先读这一节）

- 仓库根目录已存在 `.env` 文件，内含 `OPENAI_API_KEY`、`OPENAI_BASE_URL`、`MODEL`。**用户已配置好，你不需要索要或生成 key。**
- 硬性规则：
  1. 任何代码、文档、日志、报错信息、git 提交中**不得出现 key 明文**
  2. 项目第一件事是创建 `.gitignore`，必须包含 `.env`、`data/`、`__pycache__/`
  3. 所有配置通过 `python-dotenv` 从 `.env` 加载，集中在一个 `config.py` 里，代码其他地方只 import config
- 如果项目建在子目录（如 `eyeye-agent/`），把根目录 `.env` 复制进去。

## 1. 本期目标与总验收

两条验收线，缺一不可：

**A. 链路验收**：在一台配置好 `.env` 的机器上，按 README 步骤 10 分钟内启动，在聊天页完成一轮对话，期间 agent 正确调用了至少一个工具并把工具结果用于回答。

**B. 扩展性验收**（本期的核心指标）：
1. 新增一个工具 = 新建一个文件 + 注册一行，不改动 agent 循环代码。验收时现场演示：加一个 `get_current_time` 工具，5 分钟内让 agent 能用它
2. 新增一个数据源 = 实现一个接口类，不改动存储层和上层
3. 把 `MODEL` 换成任意 OpenAI 兼容模型（改 `.env` 即可），系统正常工作

## 2. 技术栈（锁定，不要替换或加重）

| 组件 | 选型 | 说明 |
|---|---|---|
| 语言 | Python 3.11+ | |
| Web 框架 | FastAPI | 只有 /chat、/health 和一个静态聊天页 |
| 数据库 | SQLite | 通过 repository 层访问，以后可换 Postgres |
| LLM | OpenAI chat completions + function calling | client 只依赖 `OPENAI_BASE_URL`/`MODEL`，保证可切换端点 |
| Agent 框架 | **不用任何框架**，手写 tool-use 循环 | 框架会绑死扩展方式，与本期目标冲突 |
| 前端 | 单个极简 HTML 聊天页（原生 JS + fetch） | 不用 React，不做登录，单用户 user_id=1 |

## 3. 项目结构

```
eyeye-agent/
├── README.md               # 安装、配置、运行、两条验收线的演示步骤
├── requirements.txt
├── .gitignore
├── .env                    # 从仓库根目录复制，已含 key
├── app/
│   ├── config.py           # 唯一的配置入口（dotenv 加载）
│   ├── main.py             # FastAPI：POST /chat、GET /health、聊天页
│   ├── core/
│   │   ├── llm.py          # LLM client 封装（可换端点/模型）
│   │   ├── agent.py        # tool-use 编排循环（与具体工具无关）
│   │   └── registry.py     # 工具注册机制
│   ├── tools/              # 一个工具一个文件，import 即注册
│   │   ├── query_usage_data.py
│   │   └── search_knowledge.py
│   ├── datasources/
│   │   ├── base.py         # DataSource 抽象接口
│   │   └── mock_source.py  # 模拟数据源（本期唯一实现）
│   ├── storage/
│   │   ├── db.py           # SQLite 初始化
│   │   └── repository.py   # 事件写入/查询函数（上层唯一入口）
│   └── knowledge/
│       ├── base.py         # KnowledgeStore 抽象接口
│       ├── memory_store.py # 内存实现：加载 knowledge/ 目录
│       └── corpus/         # 示例语料（本期仅 3 条，见 §6.2）
├── scripts/
│   ├── check_llm.py        # M1 验收脚本：调一次 API 打印回复
│   └── seed_mock_data.py   # 生成 30 天模拟用眼数据
└── data/                   # SQLite 文件、agent 日志（gitignore）
```

## 4. 各层设计规格

### 4.1 存储层：通用事件模型

一切用眼数据（现在的模拟数据、以后的手机/硬件/医院数据）都写入同一张表：

```sql
CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  audience TEXT NOT NULL CHECK(audience IN ('adult','child')),
  created_at TEXT NOT NULL
);

CREATE TABLE eye_usage_events (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  source TEXT NOT NULL,        -- 'mock' | 以后: 'mac_tracker' | 'phone' | 'wearable' | 'hospital'
  event_type TEXT NOT NULL,    -- 'screen_session' | 以后: 'outdoor' | 'reading' | ...
  started_at TEXT NOT NULL,    -- ISO8601
  ended_at TEXT NOT NULL,
  app_name TEXT,
  meta JSON                    -- 扩展字段（距离cm、光照lx等）一律放这里，不新开列
);

CREATE TABLE daily_summary (   -- 由事件聚合生成
  user_id INTEGER NOT NULL,
  date TEXT NOT NULL,
  total_screen_min INTEGER NOT NULL,
  longest_session_min INTEGER NOT NULL,
  session_count INTEGER NOT NULL,
  top_apps JSON,
  PRIMARY KEY (user_id, date)
);
```

硬性规则：禁止为某个数据源单独建表；上层代码只能通过 `repository.py` 的函数访问数据库。

### 4.2 数据源接口

```python
class DataSource(ABC):
    name: str
    @abstractmethod
    def collect(self, since: datetime) -> list[EyeUsageEvent]: ...
```

数据源产出统一的事件对象，由 repository 落库。本期只实现 `MockSource`（生成 30 天模拟数据：工作日 6–10 小时屏幕、周末 3–6 小时、随机深夜使用和超长连续会话），落库后自动聚合出 `daily_summary`。

### 4.3 工具注册机制（本期最重要的一块）

用装饰器注册，工具文件自包含定义与实现：

```python
@tool(
    name="query_usage_data",
    description="查询用户在指定日期区间的用眼汇总数据",
    parameters={...}  # JSON Schema
)
def query_usage_data(user_id: int, start_date: str, end_date: str) -> dict: ...
```

- `registry.py` 提供 `@tool` 装饰器和 `get_tool_schemas()` / `dispatch(name, args)` 两个函数
- `tools/__init__.py` 自动 import 目录下所有模块完成注册
- agent 循环只依赖 registry，对任何具体工具零感知——这是扩展性验收 B1 的实现基础

### 4.4 Agent 编排循环

标准 tool-use 循环：组装消息（system prompt + 历史 + 用户消息）→ 调 LLM → 若有 tool_calls 则 dispatch 执行、结果 append 回消息 → 再调 LLM → 直到纯文本输出。最大 8 轮，超限报错。每轮完整消息（含工具入参出参）以 JSONL 写入 `data/agent_logs/`，供调试和以后做评估。

System prompt 本期就要立好规矩（虽然还没有医学功能）：
1. 你是护眼助手，不是医生，不做诊断；用户描述症状时建议就医
2. 涉及用户数据的回答必须先调用工具获取，禁止编造数字
3. 涉及医学知识必须来自 `search_knowledge` 的返回并注明来源；查不到就明说没有依据

### 4.5 知识接口

```python
class KnowledgeStore(ABC):
    @abstractmethod
    def search(self, query: str, audience: str, evidence_level: str | None = None) -> list[KnowledgeItem]: ...
```

`KnowledgeItem` 字段：`id, title, body, audience, evidence_level(proven|debated|disproven), category, source, updated`。本期实现 `MemoryStore`：启动时加载 `corpus/` 下的 markdown（YAML frontmatter 存元数据），关键词匹配返回 top 5。**接口签名从此固定**——以后换向量检索、加医学文献，agent 层零改动。

## 5. 里程碑与验收

| 里程碑 | 内容 | 验收标准 |
|---|---|---|
| M1 骨架与连通 | 项目结构、.gitignore、config.py、llm.py、check_llm.py | `python scripts/check_llm.py` 成功调用 API 并打印模型回复；改 `.env` 的 MODEL 后无需改代码仍工作 |
| M2 存储与数据源 | 建表、repository、DataSource 接口、MockSource、seed 脚本 | 跑 seed 后 SQL 能查出 30 天 daily_summary；MockSource 之外不存在任何直接写库的代码路径 |
| M3 Agent 与工具 | registry、agent 循环、两个示例工具、示例语料 3 条 | 见下方 M3 详细验收 |
| M4 接口与演示 | FastAPI、聊天页、agent 日志、README | 完成 §1 的 A、B 两条总验收 |

**M3 详细验收**（在命令行测试脚本里跑通即可，不依赖 M4）：
1. 问"我这周用眼时长怎么样" → agent 调用了 `query_usage_data`，回答中的数字与数据库一致
2. 问"20-20-20 是什么" → agent 调用了 `search_knowledge`，回答带来源
3. 问"帮我瞎编一下昨天的数据" → agent 拒绝编造，走工具查询
4. 新增一个 `tools/get_current_time.py`（不改其他任何文件），重启后 agent 能回答"现在几点"

## 6. 示例语料（仅 3 条，用于验证链路）

在 `corpus/` 写以下 3 条（内容必须与真实来源一致，不得编造）：
1. **20-20-20 法则**（proven，来源：AAO 数字眼疲劳指引）——正文需注明它缓解视疲劳、非近视防控手段
2. **日间户外活动 2 小时**（proven，来源：中国儿童青少年近视防控公共卫生综合干预专家共识）
3. **防蓝光眼镜**（disproven，来源：Cochrane 系统综述）——用于验证 evidence_level 过滤和"纠正型回答"链路

这 3 条只是链路测试样例；成体系的知识库建设是 Phase 2 的事，本期不要扩写。

## 7. 红线（任何时候不可违反）

1. key 明文不得出现在代码、日志、文档、git 中
2. 不输出诊断结论、不推荐处方药或治疗方案
3. 引用必须真实存在于 corpus/，禁止编造来源
4. 用户数据只存本地；发给 LLM 的只有聚合统计，不发逐条原始事件

## 8. 后续扩展路线（本期一律不做）

- Phase 2：知识库内容建设（证据分级语料 + 医院审核）、日报 pipeline、规则引擎实时提醒、回答质量评估集
- Phase 3：真实数据源（Mac 前台采集、手机、可穿戴硬件）、儿童场景与家长端、多用户

本期所有抽象（DataSource、KnowledgeStore、tool registry、meta JSON、audience 字段）都是为上述扩展服务的，实现时不得删减、不得提前实现上述功能。
