# EyeEye 护眼 Agent · DeepSeek Harness 桌面版

EyeEye 现在以 macOS 桌面 App 作为产品入口。App 启动时会在本机自动拉起 FastAPI、DeepSeek Harness 与摄像头行为采集，关闭 App 时先落盘采集事件再停止整个进程树；四个本地业务工具通过 stdio MCP 接入，模型只能查询聚合数据和证据语料，不能直接访问 SQLite、文件系统或采集进程。

## 运行要求

- Python 3.11 或更高版本（`deepseek-harness-sdk==0.1.1rc1`）
- 项目根目录 `.env` 包含 `OPENAI_API_KEY`、`OPENAI_BASE_URL`、`MODEL`
- `OPENAI_BASE_URL` 指向支持 Chat Completions 与 function calling 的 OpenAI 兼容端点

密钥仅由 `app/config.py` 读取并通过环境变量交给 dsh 的 `llm-pi-ai` adapter；`cordis.yml` 不保存密钥。不要把 `.env`、`data/` 或会话日志提交到版本库。

本机通过环境代理访问外网时，应用默认给捆绑 Node runtime 设置 `NODE_USE_ENV_PROXY=1`。可直连的部署无需额外配置。

## 桌面 App（推荐）

后端环境安装完成后，从仓库根目录 `/Users/mac/eyeye` 启动桌面应用：

```bash
bun run dev
```

`bun start`、`bun run app` 和根目录的 `EyeEye.command` 均打开同一个 Electron 桌面应用。
首次安装桌面依赖时使用 `bun install --cwd eyeye-agent/desktop`，前端依赖使用 `bun install --cwd eyeye-agent/frontend`。
网页调试仅使用显式的 `web` / `backend` 命令，不注册默认浏览器预览入口。

在 `eyeye-agent/desktop/` 目录生成本机可双击打开的 App：

```bash
bun run pack:local
```

产物位于 `desktop/dist/mac-arm64/EyeEye.app`。当前是本机开发包，会使用 `~/eyeye/eyeye-agent` 中的 `.env`、`.venv`、数据和静态前端，不是可复制到其他电脑直接运行的签名安装包。后端日志写入 `~/Library/Logs/EyeEye/eyeye-backend.log`，摄像头采集日志写入 `~/Library/Logs/EyeEye/eyeye-camera.log`。缺少视觉依赖或系统权限时不会阻止主界面启动，「眼部与行为数据」页面会显示当前采集状态和处理方式。调试时可设置 `EYEYE_CAMERA_DISABLED=1` 关闭自动采集。

## 三端产品壳与主闭环

当前桌面端以同一套原生 React/Loom 壳支持医生、家长和儿童角色，并实现了确认稿的主闭环
「日常感知 → 家长理解 → 医疗决策 → 回流家庭」（`/loop/*` API）：

- 家长端「家长首页」：一句结论 + 有效观察覆盖 + 待办（候选事件确认、专业检查提示）+ 关注事项时间线 + 就诊资料包生成。
- 家长端「我的家庭」：分步授权、儿童档案、身份确认、分页/搜索和档案编辑；档案写入 SQLite，顶部切换儿童，原有儿童数据保留。家人邀请可模拟接受/撤回，名单按儿童独立保存；权限与协作角色是演示元数据，不是系统权限或账号鉴权。
- 家长端「档案与资料」：检查单模拟导入，保留首次模拟识别值，支持逐字段纠错、草稿/确认、搜索和分页；未核对资料不进入数据概览或医生摘要。已核对结果同步「眼部与行为数据」「用眼档案解读」，成长时间线串联检查、关注、计划、行动、感受与复查。
- 家长端「咨询与就诊准备」：问题与共享范围预览、资料包发送、历史快照/原计划查询；完整门诊分页、选择关联资料包、预约/取消、模拟到诊并核对复查结果。到诊创建新资料包，医生回复后自动将预约标为完成，不覆盖原咨询；只进入本机工作台，不向真实医生发送。
- 医生端「医生工作台」：临床事件队列 → 一分钟事实摘要（含 hospital_mock 的演示检查记录）→ 录一次管理计划、三层下发；阶段切换只发生在医生提交计划时。
- 儿童端「我的今天」：今日状态、医生计划与家庭计划合并成的适龄行动、感受表达；「护眼伙伴」显式选择行动，接受只进入执行，确认做完才记账。5 分钟协商保存服务端截止时间，刷新后恢复，到期自动恢复邀请；退出不计数，新计划/跨日使旧邀请失效，重复完成只记一次。
- 家长/儿童「知识中心」：按阶段、场景、关键词筛选的短内容与分页原型，明确标注为待医院审核的测试内容。
- 家庭行动计划：家长在首页制定亲子护眼行为（每天/周末），不需要医生确认；
  出现在儿童端行动列表，完成情况按稳定行动 ID 回流家长首页，同名计划不会串记录、同一项当天重复点击只记一次（`/loop/family-plan`）。
- 三端共用：眼部数据与行为数据页面、护眼助手对话（写入 SQLite，刷新可恢复）。
- 列表接口统一返回 `pagination: {page, page_size, total, total_pages}`；关注事项、家庭计划、档案、咨询、医生队列、儿童档案、家人协作、成长时间线、门诊时段和对话列表均有分页 UI。对话搜索覆盖完整历史，删除末页内容会校正页码。

儿童归属使用请求头 `X-EyeEye-Child`，未传时兼容 `user_id` / 默认儿童 1；冲突的归属返回 422，不存在的儿童/跨儿童对象返回 404。对话运行时与工具进程按儿童绑定。这里实现的是本机数据分区，不是多账号认证；没有把旧儿童的演示数据复制给新儿童。

回归验证（不访问真实模型，不改动使用中的 demo 数据库）：

```bash
cd eyeye-agent/frontend
bun test
bun run build
cd ..
.venv/bin/python -m unittest discover -s tests -v
```

`tests/test_prototype_completion.py` 用临时 SQLite 覆盖多儿童并发隔离、跨儿童拒绝、检查快照纠错、分页、对话流、预约/复查事务、重复提交、延后恢复和过期邀请。医院、OCR、身份、设备与家人邀请仍为假数据接口；真实原件不上传。

真实数据接不进来的部分留了适配器接口、用 mock 顶（界面均标注演示数据）：
医院病历走 `app/datasources/hospital_adapter.py`，手表户外/感受走 `watch_adapter.py`。
专业检查提示只能由 `app/rules/check_rules.json` 的版本化固定规则触发（当前为 draft
占位阈值，待眼科医生确认）；有效观察覆盖由 `app/core/coverage.py` 统一计算，是所有
对外比率的唯一分母。「特殊表现」候选事件由 `app/core/detect.py` 从摄像头分钟数据
按个人基线检测（阈值为工程默认待校准），必须经家长确认才参与规则评估与医生摘要；
seed 脚本的待确认候选也走这条真实检测路径，不再手工编造。

摄像头统计由同一个覆盖门槛控制：人脸在场率至少 50% 的分钟才参与计算，单日覆盖率不足 20% 的日期不参与统计或趋势；区间统计需累计至少 60 分钟有效观察、至少 3 个覆盖充分的日期（查询不足 3 天时按查询天数），且区间覆盖率至少 20%。这些仍是工程阈值。统计不足时，数据页、关注事项、医生资料包和助手工具统一返回空值及原因，不把空值当成 0；屏幕时长、检查档案和行动记录保留各自来源的事实。眨眼按有效分钟计算，视距按有效分钟加权，趋势在无效日期处断开。资料包保存覆盖证据与统计版本；旧版本未经校验的摄像头统计仅在读取时隐藏，不重写历史快照，需要新摘要时重新生成资料包。

跑通完整演示链路：

```bash
python scripts/seed_loop_demo.py
```

该命令只写入 `data/demo/eyeye-demo.sqlite3`，摄像头演示事件使用
`camera_mock` 来源，不会删除或混入正式库的真实摄像头数据。要打开这份演示库：

```bash
EYEYE_DATA_DIR=data/demo \
EYEYE_DATABASE_PATH=data/demo/eyeye-demo.sqlite3 \
EYEYE_CAMERA_SOURCE=camera_mock \
bun --cwd desktop run dev
```

角色切换只改变信息架构和表达粒度，不改变医疗边界、证据标准或本地数据隔离方式。

## 首次安装后端环境

在 `eyeye-agent/` 目录执行：

```bash
python3.11 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
```

当前交付目录已经从父目录复制了 `.env`。如果在新机器上部署，请自行把已配置的 `.env` 放到本目录；不要把密钥粘贴到命令、文档或日志中。

先验证 MCP、模型链路，再按需生成可重复的 30 天模拟数据：

```bash
python scripts/check_mcp_tools.py
python scripts/check_llm.py
python scripts/seed_mock_data.py
```

以下方式只用于单独调试 Web 服务：

```bash
uvicorn app.main:app --reload
```

调试页为 [http://127.0.0.1:8000](http://127.0.0.1:8000)，健康检查为 `GET /health`；正常使用请从 EyeEye 桌面 App 进入。

## 链路验收 A

1. 运行 `python scripts/seed_mock_data.py`，输出应显示 30 条 daily summaries。
2. 启动 Web 服务，在聊天页问“我这周用眼时长怎么样”。
3. 回复下方应显示调用了 `query_usage_data`；dsh 日志中的完整工具名是 `mcp__eyeye__query_usage_data`，数字来自本地 `daily_summary`。
4. 再问“20-20-20 是什么”，应调用 `mcp__eyeye__search_knowledge` 且回复注明来源。

也可在命令行完成 M3 验收：

```bash
# 验证四个 MCP schema 与旧业务函数的 JSON 逐字节等价，不调用模型
python scripts/check_mcp_tools.py

# 使用 .env 中的真实模型跑完整 dsh 验收
python scripts/check_agent.py

# 验证 FastAPI SSE 工具流与跨请求持久会话
python scripts/check_api.py
```

真实验收覆盖本周数据、20-20-20、拒绝编造昨日数据、当前时间、眨眼/视距/离屏统计，以及不靠前端回传历史的持久多轮会话。API 验收还会校验 SSE 的工具调用/结果 `call_id` 配对，并用同一个 `session_id` 继续普通 `/chat` 请求。

## 扩展性验收 B

### 新增工具

业务函数仍放在 `app/tools/` 下，保持无框架依赖。MCP 名称、描述和原有 JSON Schema 在 `app/mcp_server.py` 的 `TOOL_SPECS` 中显式注册；不再使用装饰器和 `pkgutil` 自动发现。

新增工具时先创建纯业务函数，再把它加入 `TOOL_SPECS`。所有返回值必须可 JSON 序列化；涉及用户行为的数据只能返回聚合，数据库访问仍必须经 `app/storage/repository.py`。

### 新增数据源

实现 `app/datasources/base.py` 中固定的接口：

```python
class NewSource(DataSource):
    name = "new_source"

    def collect(self, since: datetime) -> list[EyeUsageEvent]:
        ...
```

数据源只产出统一事件，不直接访问 SQLite。采集流程把事件交给 `storage/repository.py` 落库和聚合；禁止给单个来源新建专用表。

## 真实数据采集（Phase 1.5）

Phase 1 的 mock 之外，现在有两个真实数据源。摄像头采集由桌面 App 自动管理，也可使用下方脚本单独调试；采集事件按来源和分钟桶幂等更新，不会覆盖当天较早运行的数据。Mac 屏幕使用采集仍由独立脚本启动。

### Mac 屏幕使用（mac_tracker）

```bash
python scripts/track_mac_usage.py --purge-mock
```

通过 `lsappinfo`（前台 app）和 `ioreg`（空闲时长）采样，无需任何系统权限。连续无输入超过 3 分钟自动断开会话；会话内按前台 app 分段，产出 `screen_session` 事件并重建 `daily_summary`。`--purge-mock` 会清掉覆盖日期内的 mock 数据以免重复计数。

### 摄像头行为（camera）

```bash
pip install -r requirements-vision.txt
python scripts/track_camera.py
```

由仓库根目录的 blink_detect.py 原型演化而来：MediaPipe FaceMesh + EAR 眨眼判定（替代原 CNN 模型，无 TensorFlow 依赖），虹膜直径估算视距。每分钟产出一条 `camera_minute` 事件（在屏比例、眨眼数、平均/最小视距），人脸消失 ≥20 秒产出 `screen_break` 事件——后者是"提醒后验证是否真的休息"这一行为闭环的感知基础。原始帧不落盘、不出进程，仅存分钟级聚合。首次运行需在系统设置中给终端授权摄像头。

对应的查询工具是 `app/tools/query_behavior_stats.py`（`query_behavior_stats`），聊天中询问眨眼、视距、离屏休息即会触发。

### 更换模型或端点

只修改 `.env` 中的 `MODEL`，或同时修改 `OPENAI_BASE_URL`，重启进程即可。`cordis.yml` 的 `openai` route 通过 `llm-pi-ai` 使用 Chat Completions 协议。可再次运行 `python scripts/check_llm.py` 验证。

## API

- `GET /`：静态聊天页
- `GET /health`：返回 `{"status":"ok"}`
- `POST /chat`：首轮请求体为 `{"message":"...", "user_id":1}`；后续轮次增加服务端返回的 `session_id`
- `POST /chat/stream`：同一请求语义的 SSE 接口，实时返回 reasoning、工具调用/结果和最终 reply

默认兼容 `user_id=1`；界面用 `X-EyeEye-Child` 选择儿童，每个儿童拥有独立对话与工具运行时。前端按 `conversation_id` 发送增量消息，历史由 SQLite 保留；服务重启后会恢复该儿童该会话的历史上下文，不混入其他儿童的数据。

## 设计边界

- SQLite 使用统一 `eye_usage_events` 和 `daily_summary`；业务代码只能经 repository 访问。
- LLM 只收到工具返回的每日/区间聚合，不收到逐条原始事件。
- `KnowledgeStore.search(query, audience, evidence_level)` 接口固定；当前 `MemoryStore` 仅加载三条示例语料。
- `cordis.yml` 不挂载 bash 或文件系统工具，避免模型绕过聚合工具读取原始数据；保留子代理、JSONL/Zstd 会话持久化、语义 checkpoint 和内建压缩。
- 当前不开放 Code Mode：它会增加接近通用代码执行的能力，与本服务只允许读取聚合数据的边界冲突。需要时应先设计隔离环境和最小绑定，再单独启用。
- 当前不开放定时任务：Harness 内的 timer 只能在活会话中触发，而现有 Python SDK + HTTP/SSE 接口没有可靠的后台结果投递通道；在补齐投递与重启恢复前不对外承诺该能力。
- dsh 会话写入 `data/sessions/`，目录默认忽略。`SYSTEM_PROMPT` 保持字节级恒定；当前日期和 `user_id` 只进入新会话的第一条用户上下文。
- 助手不是医生，不做诊断、不推荐处方药或治疗方案；知识库无结果时应明确说明没有依据。

## 当前 Harness 限制

`deepseek-harness-sdk==0.1.1rc1` 在同一个 FastAPI/dsh 进程内可以按 `session_id` 持续多轮，但 Python JSON-RPC 入口尚未暴露 `resume`、`fork`、`replay`：

- 服务重启后，旧 `session_id` 会返回 `resume-unsupported`，前端会提示用户新建对话。
- fork/replay 暂不作为 API 暴露。
- Code Mode 与定时任务暂不挂载；这两项不是当前降级迁移的已交付能力。
- 完整 Phase 0 证据与复跑方式见仓库的 `spike/dsh/FINDINGS.md`。

迁移在独立分支 `agent/migrate-to-dsh` 上进行；`main` 保留旧手写 runtime，作为 dsh developer preview 期间的回退路径。

## 示例语料来源

- [AAO EyeWiki：Computer Vision Syndrome (Digital Eye Strain)](https://eyewiki.aao.org/Computer_Vision_Syndrome_(Digital_Eye_Strain))
- [国家疾控局：《儿童青少年近视防控公共卫生综合干预技术指南》](https://www.ndcpa.gov.cn/jbkzzx/c100014/common/content/content_1698993133712699392.html)
- [Cochrane Review CD013244：Blue-light filtering spectacle lenses](https://www.cochrane.org/evidence/CD013244_blue-light-filtering-spectacle-lenses-visual-performance-macular-back-part-eye-protection-and)
