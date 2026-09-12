import {
  Alert, AutoGrid, Badge, Button, Card, CardContent, Dialog, Inline,
  Input, Pagination, SegmentedControl, Stack, Tabs, Text, Textarea,
} from "@airjelly/react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Audience } from "./model";
import { api, type PageMeta } from "./childScope";
import { GrowthTimeline, RecordReview, type MedicalRecord } from "./RecordTools";
import { AppointmentPanel } from "./AppointmentPanel";
import { CARE_STAGES, useCareStage, type CareStageValue } from "./CareStage";
import { KnowledgePlay, clearKnowledgeRequest, peekKnowledgeRequest, type PlayKind } from "./ChildKnowledgePlay";
import type { Concern, CheckPrompt } from "./concernTypes";

export function WindowBarActions({ children }: { children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => { setSlot(document.getElementById("eyeye-window-bar-actions")); }, []);
  return slot ? createPortal(children, slot) : null;
}

export function Page({ children, actions }: {
  children: ReactNode; actions?: ReactNode;
}) {
  return <section className="eyeye-page eyeye-parent-page">
    {actions ? <div className="eyeye-page__toolbar">{actions}</div> : null}
    <div className="eyeye-page__body">{children}</div>
  </section>;
}

export function Pager({ meta, onChange, label }: { meta: PageMeta | null; onChange: (page: number) => void; label: string }) {
  if (!meta) return null;
  return <div className="eyeye-pagination-row">
    <Text variant="text-xs" tone="tertiary">共 {meta.total} 条 · 第 {meta.page}/{meta.total_pages} 页</Text>
    {meta.total_pages > 1 ? <Pagination page={meta.page} count={meta.total_pages} onPageChange={onChange} size="sm" label={label} /> : null}
  </div>;
}


export function RecordsPage() {
  const stage = useCareStage();
  const config = stage ? CARE_STAGES[stage.value] : null;
  const [tab, setTab] = useState("library");
  useEffect(() => { if (stage) setTab(stage.value === "myopia_control" ? "timeline" : "library"); }, [stage?.value]);
  const [items, setItems] = useState<MedicalRecord[]>([]);
  const [meta, setMeta] = useState<PageMeta | null>(null);
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "exam" | "uploaded">("all");
  const [selected, setSelected] = useState<MedicalRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let active = true; setLoading(true);
    api<{ records: MedicalRecord[]; pagination: PageMeta }>(`/loop/records?page=${page}&page_size=5&record_type=${filter}&query=${encodeURIComponent(query)}`)
      .then((data) => { if (active) { setItems(data.records); setMeta(data.pagination); setError(null); } })
      .catch((cause) => { if (active) setError(String(cause.message)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [page, filter, query, revision]);
  const importFile = async (name: string) => {
    try {
      await api("/loop/records/import-demo", { method: "POST", body: JSON.stringify({ file_name: name }) });
      setMessage(`「${name}」已归档 · 模拟识别，待核对。`);
      setPage(1); setFilter("all"); setQuery(""); setRevision((value) => value + 1);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "导入失败"); }
  };
  const library = <Stack gap="l">
    <Inline gap="m" align="center"><Input placeholder="搜索日期、医院或文件名" value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} /><SegmentedControl label="资料类型" size="sm" value={filter} onChange={(value) => { setFilter(value); setPage(1); }} options={[{ value: "all", label: "全部" }, { value: "exam", label: "医院检查" }, { value: "uploaded", label: "家长上传" }]} /></Inline>
    {loading ? <Text tone="tertiary">正在整理档案…</Text> : items.length === 0 ? <Alert severity="info" title={query || filter !== "all" ? "没有匹配的资料" : "还没有资料"}><Button size="sm" variant="secondary" onClick={() => void importFile("演示检查单.pdf")}>导入演示检查单</Button></Alert> : <Stack gap="s">{items.map((item) => <Card key={item.id}><CardContent><div className="eyeye-record-row"><div><Inline gap="s" align="center"><Text weight="semibold">{item.data.original_name ?? item.data.hospital ?? "眼科检查"}</Text><Badge size="s" tone="neutral">演示数据</Badge>{item.data.review_status ? <Badge size="s" tone={item.data.review_status === "已核对" ? "positive" : "notice"}>{item.data.review_status}</Badge> : null}</Inline><Text as="p" variant="text-s" tone="secondary">{item.record_date} · {item.record_type === "uploaded" ? "家长上传 · 模拟识别" : "医院检查"}</Text></div><Button size="sm" variant="secondary" onClick={() => setSelected(item)}>查看原件与结果</Button></div></CardContent></Card>)}</Stack>}
    <Pager meta={meta} onChange={setPage} label="档案列表分页" />
  </Stack>;
  return <Page>
    <WindowBarActions><Button size="sm" onClick={() => fileInput.current?.click()}>上传演示资料</Button></WindowBarActions>
    <input className="eyeye-native-file-input" ref={fileInput} type="file" accept="image/*,.pdf" onChange={(event) => { const file = event.target.files?.[0]; if (file) void importFile(file.name); event.target.value = ""; }} />
    {error ? <Alert severity="error" title="暂时无法读取">{error}</Alert> : null}
    {message ? <Alert severity="success" title="已导入">{message}</Alert> : null}
    <Tabs
      variant="line"
      label="档案视图"
      activeId={tab}
      onChange={setTab}
      items={[
        { id: "library", label: "资料库", badge: meta ? <Badge size="s" tone="neutral">{meta.total}</Badge> : undefined, content: library },
        { id: "timeline", label: "成长时间线", content: <GrowthTimeline revision={revision} /> },
      ]}
    />
    <Dialog
      open={selected !== null}
      onOpenChange={(open) => { if (!open) setSelected(null); }}
      size="lg"
      title="原件对照与结果核对"
      description={selected ? `${selected.record_date} · ${selected.data.original_name ?? selected.data.hospital ?? "眼科检查"}` : undefined}
    >
      {selected ? <RecordReview key={selected.id} record={selected} onSaved={record => { setSelected(record); setMessage(record.data.review_status === "已核对" ? "已核对。" : "草稿已保存 · 未共享。"); setRevision(value => value + 1); }} /> : null}
    </Dialog>
  </Page>;
}

interface VisitPackage {
  id: number; created_at: string; status: string; concern_title: string | null;
  question: string | null; replied_at: string | null; reply_preview: string | null;
}
interface PackageHistory {
  id: number; status: string;
  summary: { consultation: { question: string } | null; medical_records: MedicalRecord[] };
  doctor_plan: { doctor_record: string; parent_actions: { text: string }[]; child_actions: { text: string }[]; review_at: string | null } | null;
}
const SHARE_SECTIONS = [
  { value: "concern", label: "本次问题与关注事项" },
  { value: "behavior", label: "近期行为摘要与有效覆盖" },
  { value: "medical_records", label: "历史检查资料" },
  { value: "feelings", label: "孩子的感受表达" },
  { value: "representative_events", label: "家长确认的代表事件" },
];

type MailFolder = "inbox" | "outbox";
type MailView = "compose" | MailFolder | "appointment";

export function ConsultationPage({ concernId, promptId }: { concernId?: number; promptId?: number } = {}) {
  const stage = useCareStage();
  const config = stage ? CARE_STAGES[stage.value] : null;
  const [view, setView] = useState<MailView>("compose");
  const [openId, setOpenId] = useState<number | null>(null);
  const go = (next: MailView) => { setView(next); setOpenId(null); setHistory(null); setPage(1); };
  useEffect(() => { if (stage) setView(stage.value === "myopia_control" && !concernId && !promptId ? "appointment" : "compose"); }, [stage?.value, concernId, promptId]);
  const [question, setQuestion] = useState("");
  const [contextConcern, setContextConcern] = useState<Concern | null>(null);
  const [contextPrompt, setContextPrompt] = useState<CheckPrompt | null>(null);
  const [contextError, setContextError] = useState<string | null>(null);
  const contextReady = (!concernId || contextConcern !== null) && (!promptId || contextPrompt !== null) && !contextError;
  useEffect(() => {
    let active = true;
    Promise.all([concernId ? api<Concern>(`/loop/concerns/${concernId}`) : null, promptId ? api<CheckPrompt>(`/loop/check-prompts/${promptId}`) : null])
      .then(([concern, prompt]) => { if (active) { setContextConcern(concern); setContextPrompt(prompt); setContextError(null); } })
      .catch(cause => { if (active) setContextError(cause.message); });
    return () => { active = false; };
  }, [concernId, promptId]);
  const [shared, setShared] = useState(["concern", "behavior", "medical_records"]);
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [packages, setPackages] = useState<VisitPackage[]>([]);
  const [page, setPage] = useState(1);
  const [meta, setMeta] = useState<PageMeta | null>(null);
  const [latestPackageId, setLatestPackageId] = useState<number | null>(null);
  const [history, setHistory] = useState<PackageHistory | null>(null);
  const [counts, setCounts] = useState<{ inbox: number; outbox: number }>({ inbox: 0, outbox: 0 });
  const [readIds, setReadIds] = useState<number[]>([]);
  const [revision, setRevision] = useState(0);
  const folder: MailFolder | null = view === "inbox" || view === "outbox" ? view : null;
  useEffect(() => {
    if (!folder) return;
    let active = true;
    api<{ packages: VisitPackage[]; pagination: PageMeta }>(`/loop/visit-packages?page=${page}&page_size=5&box=${folder}`)
      .then((packageData) => { if (active) {
        setPackages(packageData.packages); setMeta(packageData.pagination);
        setError(null);
      } })
      .catch((cause) => { if (active) setError(cause.message); });
    return () => { active = false; };
  }, [folder, page, revision]);
  useEffect(() => {
    let active = true;
    Promise.all([
      api<{ pagination: PageMeta }>("/loop/visit-packages?page=1&page_size=1&box=inbox"),
      api<{ pagination: PageMeta }>("/loop/visit-packages?page=1&page_size=1&box=outbox"),
    ]).then(([inbox, outbox]) => { if (active) setCounts({ inbox: inbox.pagination.total, outbox: outbox.pagination.total }); })
      .catch(() => { /* 角标计数失败不阻塞信箱本身 */ });
    return () => { active = false; };
  }, [revision]);
  const send = async () => {
    setBusy(true);
    try {
      const result = await api<{ id: number }>("/loop/visit-packages", { method: "POST", body: JSON.stringify({ question: question.trim(), shared_sections: shared, concern_id: concernId, prompt_id: promptId }) });
      setLatestPackageId(result.id);
      setMessage(`咨询 #${result.id} 已寄出，医生回信后会出现在收件箱。`);
      setQuestion(""); setPreview(false); setRevision((value) => value + 1); setError(null);
      go("outbox");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "发送失败"); } finally { setBusy(false); }
  };
  const openLetter = async (id: number) => {
    try {
      setHistory(await api<PackageHistory>(`/loop/visit-packages/${id}`));
      setOpenId(id); setError(null);
      setReadIds((ids) => ids.includes(id) ? ids : [...ids, id]);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "读取信件失败"); }
  };
  const composeView = <Stack gap="l">
    <Card><CardContent><Inline gap="s" align="center"><Text variant="text-s" tone="secondary">收件人</Text><Text weight="semibold">林医生</Text><Badge size="s" tone="positive">儿童眼科 · 演示连接</Badge><Text variant="text-s" tone="secondary">异步咨询，不用于急诊</Text></Inline></CardContent></Card>
    {!preview ? <Card><CardContent><Stack gap="m"><Textarea label="咨询问题" rows={4} placeholder={config?.question ?? "描述你的问题"} value={question} onChange={(event) => setQuestion(event.target.value)} /><Text variant="text-s" weight="semibold">随信共享的内容</Text><div className="eyeye-choice-grid">{SHARE_SECTIONS.map((section) => <button key={section.value} type="button" disabled={Boolean((concernId || promptId) && section.value === "concern")} className={`eyeye-choice-card${shared.includes(section.value) ? " is-selected" : ""}`} aria-pressed={shared.includes(section.value)} onClick={() => setShared((current) => current.includes(section.value) ? current.filter((value) => value !== section.value) : [...current, section.value])}><strong>{shared.includes(section.value) ? "✓ " : "+ "}{section.label}</strong></button>)}</div><Button disabled={!question.trim() || shared.length === 0 || !contextReady} onClick={() => setPreview(true)}>预览后再寄出</Button></Stack></CardContent></Card> : <Card><CardContent><Stack gap="m"><Text as="h2" variant="heading-xs" weight="semibold">寄出前预览</Text><Text>{question}</Text><Text variant="text-s" tone="secondary">收件人：林医生（本机原型）</Text><Text variant="text-s">随信共享：{SHARE_SECTIONS.filter((section) => shared.includes(section.value)).map((section) => section.label).join("、")}</Text><Inline gap="s"><Button disabled={busy || !contextReady} onClick={() => void send()}>确认范围并寄出</Button><Button disabled={busy} variant="secondary" onClick={() => setPreview(false)}>返回修改</Button></Inline></Stack></CardContent></Card>}
  </Stack>;
  const appointmentView = <Stack gap="l">
    {latestPackageId ? <Alert severity="info" title={`下次预约将关联咨询 #${latestPackageId}`}><Button size="sm" variant="secondary" onClick={() => setLatestPackageId(null)}>取消关联</Button></Alert> : null}
    <AppointmentPanel packageId={latestPackageId} onUpdated={() => setRevision(value => value + 1)} />
  </Stack>;
  const letterView = folder && openId !== null && history ? <Stack gap="l">
    <Inline gap="s">
      <Button size="sm" variant="secondary" onClick={() => { setOpenId(null); setHistory(null); }}>← 返回{folder === "inbox" ? "收件箱" : "发件箱"}</Button>
      <Button size="sm" variant="secondary" onClick={() => { setLatestPackageId(history.id); go("appointment"); }}>{latestPackageId === history.id ? "已关联下次预约" : "用于下次预约"}</Button>
    </Inline>
    <div className="eyeye-mail-letter">
      <div className="eyeye-mail-letter__meta"><Inline gap="s" align="center"><Text weight="semibold">我 → 林医生</Text><Badge size="s" tone="neutral">咨询 #{history.id}</Badge></Inline><Text variant="text-s" tone="tertiary">{packages.find(item => item.id === openId)?.created_at.slice(0, 10)}</Text></div>
      <Text>{history.summary.consultation?.question ?? "综合就诊资料"}</Text>
      <Text variant="text-s" tone="secondary">随信共享了 {history.summary.medical_records.length} 份检查资料</Text>
    </div>
    {history.doctor_plan ? <div className="eyeye-mail-letter eyeye-mail-letter--reply">
      <div className="eyeye-mail-letter__meta"><Inline gap="s" align="center"><Text weight="semibold">林医生的回信</Text><Badge size="s" tone="positive">已回复</Badge></Inline></div>
      <Text>{history.doctor_plan.doctor_record}</Text>
      <Text variant="text-s">家庭落实：{history.doctor_plan.parent_actions.map(action => action.text).join("；") || "无"}</Text>
      <Text variant="text-s">儿童行动：{history.doctor_plan.child_actions.map(action => action.text).join("；") || "无"}</Text>
      <Text variant="text-s">建议复查：{history.doctor_plan.review_at ?? "未指定"}</Text>
    </div> : <div className="eyeye-mail-letter eyeye-mail-letter--pending"><Text tone="tertiary">林医生还没有回信，回信后会出现在收件箱。</Text></div>}
  </Stack> : null;
  const listView = folder ? <Stack gap="m">
    <Inline gap="s" align="center">
      <Text variant="text-s" tone="secondary">{folder === "inbox" ? "林医生的回信" : "已寄出的咨询"}</Text>
      <Button size="sm" variant="quiet" onClick={() => setRevision(value => value + 1)}>刷新</Button>
    </Inline>
    {!meta && !error ? <Text>正在收取信件…</Text> : packages.length === 0 ? <Text tone="tertiary">{folder === "inbox" ? "收件箱是空的：医生回信后会出现在这里。" : "发件箱是空的：写一封咨询寄给医生吧。"}</Text> : <div className="eyeye-mail-list">{packages.map(item => {
      const unread = folder === "inbox" && !readIds.includes(item.id);
      return <button key={item.id} type="button" className={`eyeye-mail-row${unread ? " is-unread" : ""}`} onClick={() => void openLetter(item.id)}>
        <span className="eyeye-mail-row__dot" data-state={item.status} aria-hidden />
        <span className="eyeye-mail-row__body">
          <span className="eyeye-mail-row__from">{folder === "inbox" ? "林医生" : "我 → 林医生"}{item.concern_title ? ` · ${item.concern_title}` : ""}</span>
          <span className="eyeye-mail-row__subject">{item.question?.trim() || item.concern_title || `咨询资料包 #${item.id}`}</span>
          <span className="eyeye-mail-row__snippet">{folder === "inbox" ? item.reply_preview ?? "医生已回复" : item.status === "ready" ? "已寄出，等待医生回信" : item.reply_preview ?? "医生已回信"}</span>
        </span>
        <span className="eyeye-mail-row__meta">
          <span>{(folder === "inbox" ? item.replied_at ?? item.created_at : item.created_at).slice(0, 10)}</span>
          <Badge size="s" tone={item.status === "ready" ? "notice" : "positive"}>{item.status === "ready" ? "待回复" : "已回复"}</Badge>
        </span>
      </button>;
    })}</div>}
    <Pager meta={meta} onChange={setPage} label={folder === "inbox" ? "收件箱分页" : "发件箱分页"} />
  </Stack> : null;
  return <Page>
    {concernId || promptId ? <Card><CardContent><Stack gap="s"><Text weight="semibold">本次关联的跟进内容</Text>
      {contextError ? <Alert severity="error" title="关联内容无法读取">{contextError}</Alert> : !contextReady ? <Text>正在读取关联事项…</Text> : <>
        {contextConcern ? <Text>关注事项：{contextConcern.title}</Text> : null}
        {contextPrompt ? <Text variant="text-s">检查提示：{contextPrompt.message}</Text> : null}
        <Text variant="text-xs" tone="secondary">本次关联内容将随咨询共享给医生，回复会回到对应的关注事项。</Text>
      </>}
      <Inline gap="s">{concernId ? <Button size="sm" variant="secondary" onClick={() => { window.location.hash = `/concerns/${concernId}`; }}>返回关注事项</Button> : null}<Button size="sm" variant="quiet" onClick={() => { window.location.hash = "/consult"; }}>取消关联，重新发起咨询</Button></Inline>
    </Stack></CardContent></Card> : null}
    {message ? <Alert severity="success" title="流程状态已更新">{message}</Alert> : null}
    {error ? <Alert severity="error" title="操作未完成">{error}</Alert> : null}
    <div className="eyeye-mailbox">
      <nav className="eyeye-mailbox__nav" aria-label="咨询信箱">
        <Button onClick={() => go("compose")} variant={view === "compose" ? "primary" : "secondary"}>✎ 写咨询</Button>
        {([
          { id: "inbox" as const, label: "收件箱", count: counts.inbox },
          { id: "outbox" as const, label: "发件箱", count: counts.outbox },
          { id: "appointment" as const, label: "预约与复查", count: null },
        ]).map(item => <button key={item.id} type="button" className={`eyeye-mail-folder${view === item.id ? " is-active" : ""}`} aria-current={view === item.id ? "true" : undefined} onClick={() => go(item.id)}>
          <span>{item.label}</span>
          {item.id === "appointment" ? (latestPackageId ? <Badge size="s" tone="info">#{latestPackageId}</Badge> : null) : <Badge size="s" tone="neutral">{item.count}</Badge>}
        </button>)}
      </nav>
      <div className="eyeye-mailbox__main">
        {view === "compose" ? composeView : view === "appointment" ? appointmentView : openId !== null && history ? letterView : listView}
      </div>
    </div>
  </Page>;
}

const KNOWLEDGE = [
  ["和孩子一起找休息点", "prevention", "家庭沟通", "把休息放在自然断点：先听孩子正在做什么，再一起决定下一步。"],
  ["一次舒服的户外邀请", "prevention", "亲子户外", "用可选择的小任务邀请孩子，而不是比较、排名或惩罚。"],
  ["观察覆盖是什么意思", "prevention", "理解数据", "先核对记录覆盖了哪些时段，再看变化；没有观察到不等于没有发生。"],
  ["让孩子说出真实感受", "prevention", "感受表达", "允许孩子表达累、不舒服或不愿意，记录原话，不把感受变成成绩。"],
  ["如何描述一次担心", "risk_watch", "关注事项", "记录时间、场景、具体表现和已经尝试的方法，帮助后续沟通。"],
  ["代表片段如何选择", "risk_watch", "就诊准备", "只选择与本次问题有关、身份明确且已确认的片段。"],
  ["检查单与行为数据", "risk_watch", "档案解读", "把检查原件与日常观察分开保存，专业判断以医生确认的检查为依据。"],
  ["一次简短的每周回顾", "risk_watch", "亲子回顾", "问一个具体问题，听孩子描述变化；不要求孩子给出医学结论。"],
  ["把医生计划变成日常行动", "myopia_control", "计划落实", "保留医生原文，再分别列出家庭落实事项和儿童能理解的行动。"],
  ["未完成也值得记录", "myopia_control", "使用记录", "记录真实原因和孩子体验，让下次沟通基于事实，而不是只看完成率。"],
  ["复查前整理什么", "myopia_control", "复查准备", "汇总本次问题、检查变化、有效观察与执行体验，发送前核对共享范围。"],
  ["不舒服时怎么告诉家人", "myopia_control", "儿童表达", "孩子可以随时表达主观体验；原型不会据此自行改变医生方案。"],
] as const;

/* 儿童版知识卡：一分钟能读完的「为什么」，用孩子的话讲，不布置作业、不吓唬。 */
const CHILD_KNOWLEDGE: readonly (readonly [string, CareStageValue, string, string, string, PlayKind?])[] = [
  ["眼睛也要下课", "prevention", "🛝", "为什么要休息", "眼睛里有小小的肌肉，一直看近处它就一直用力。看看远的地方，就是让它下课休息一会儿。"],
  ["窗外的大树是眼保健操", "prevention", "🌳", "看远的秘密", "看很远的东西时，眼睛最放松。找到窗外最远的一样东西，盯着它慢慢数 20 秒吧。", "lookfar"],
  ["阳光是眼睛的好朋友", "prevention", "☀️", "户外的魔法", "白天在外面玩的时候，阳光会帮眼睛长得更结实。所以出门旅行的阿苔，也是在帮你记得这件事。"],
  ["一条手臂的小规则", "prevention", "📏", "距离的秘密", "写字看书时，让眼睛离书大约一条手臂那么远。凑得太近，眼睛的小肌肉会偷偷喊累。", "distance"],
  ["为什么每周聊一次", "risk_watch", "🗓️", "每周回顾", "你的感觉只有你自己知道。每周说一次看得清不清楚，能帮家人和医生更早发现小变化。"],
  ["眯眼睛是在报信", "risk_watch", "👀", "身体的信号", "看不清的时候，人会不自觉地眯眼睛。如果发现自己最近老眯眼，告诉爸爸妈妈——这是很棒的观察。", "quiz-squint"],
  ["医生的计划像升级装备", "myopia_control", "🛡️", "为什么要坚持", "眼镜、眼药水都是帮眼睛的装备。每天记得用它们，就像每天给你的家园攒建造点。"],
  ["不舒服要说出来", "myopia_control", "💬", "感受很重要", "如果装备戴着不舒服，随时说出来。这不是抱怨，是帮医生把计划调整得更适合你。", "quiz-speakup"],
] as const;

function ChildKnowledgePage() {
  const currentStage = useCareStage();
  // 任务行的「为什么」带着目标卡片跳进来时，直接打开它，并且不让阶段同步把它冲掉。
  const pendingRef = useRef(peekKnowledgeRequest());
  const [stage, setStage] = useState<"all" | CareStageValue>(pendingRef.current ? "all" : currentStage?.value ?? "all");
  const [selected, setSelected] = useState<number | null>(() => {
    const index = pendingRef.current ? CHILD_KNOWLEDGE.findIndex((item) => item[0] === pendingRef.current) : -1;
    return index >= 0 ? index : null;
  });
  useEffect(() => { clearKnowledgeRequest(); }, []);
  useEffect(() => {
    if (!currentStage || pendingRef.current) return;
    setStage(currentStage.value); setSelected(null);
  }, [currentStage?.value]);
  const cards = CHILD_KNOWLEDGE.map((item, id) => ({ item, id })).filter(({ item }) => stage === "all" || item[1] === stage);
  const article = selected === null ? null : CHILD_KNOWLEDGE[selected];
  return <Page>
    <SegmentedControl size="sm" label="知识阶段" value={stage} onChange={setStage} options={[{ value: "all", label: "全部" }, { value: "prevention", label: "护眼小知识" }, { value: "risk_watch", label: "观察小知识" }, { value: "myopia_control", label: "装备小知识" }]} />
    {cards.length === 0 ? <Text tone="tertiary">这里暂时还没有内容</Text> : <AutoGrid min="comfortable" gap="m">{cards.map(({ item, id }) => <Card key={item[0]}><CardContent><Stack gap="s">
      <Text as="span" variant="heading-m" aria-hidden="true">{item[2]}</Text>
      <Text as="h2" variant="heading-xs" weight="semibold">{item[0]}</Text>
      <Inline gap="xs"><Badge size="s" tone="neutral">{item[3]}</Badge>{item[5] ? <Badge size="s" tone="info">可以玩</Badge> : null}</Inline>
      <Button size="sm" variant="secondary" onClick={() => setSelected(id)}>{item[5] ? "玩一玩" : "讲给我听"}</Button>
    </Stack></CardContent></Card>)}</AutoGrid>}
    <Dialog
      open={article !== null}
      onOpenChange={(open) => { if (!open) setSelected(null); }}
      size="md"
      title={article ? `${article[2]} ${article[0]}` : undefined}
      actions={(close) => <Inline gap="s"><Button size="sm" onClick={() => { close(); window.location.hash = "/child"; }}>回到我的小世界</Button><Button size="sm" variant="secondary" onClick={() => { close(); window.location.hash = "/chat"; }}>我还想问问</Button></Inline>}
    >
      {article ? <Stack gap="m"><Badge size="s" tone="neutral">{article[3]}</Badge><Text variant="text-m">{article[4]}</Text>{article[5] ? <KnowledgePlay kind={article[5]} /> : null}</Stack> : null}
    </Dialog>
  </Page>;
}

export function KnowledgeCenterPage({ audience }: { audience: Audience }) {
  if (audience === "child") return <ChildKnowledgePage />;
  return <ParentKnowledgePage audience={audience} />;
}

function ParentKnowledgePage({ audience }: { audience: Audience }) {
  const [query, setQuery] = useState("");
  const currentStage = useCareStage();
  const [stage, setStage] = useState<"all" | CareStageValue>(currentStage?.value ?? "all");
  useEffect(() => { if (currentStage) { setStage(currentStage.value); setPage(1); setSelected(null); } }, [currentStage?.value]);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<number | null>(null);
  const filtered = useMemo(() => KNOWLEDGE.map((item, id) => ({ item, id })).filter(({ item }) => (stage === "all" || item[1] === stage) && `${item[0]} ${item[2]}`.includes(query.trim())), [query, stage]);
  const totalPages = Math.max(1, Math.ceil(filtered.length / 4));
  const article = selected === null ? null : KNOWLEDGE[selected];
  return <Page>
    <Inline gap="m" align="center"><Input placeholder="搜索问题或场景" value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} /><SegmentedControl size="sm" label="知识阶段" value={stage} onChange={(value) => { setStage(value); setPage(1); }} options={[{ value: "all", label: "全部" }, { value: "prevention", label: "常规预防" }, { value: "risk_watch", label: "风险观察" }, { value: "myopia_control", label: "近视防控" }]} /></Inline>
    {filtered.length === 0 ? <Text tone="tertiary">暂时没有匹配内容</Text> : <AutoGrid min="comfortable" gap="m">{filtered.slice((page - 1) * 4, page * 4).map(({ item, id }) => <Card key={item[0]}><CardContent><Stack gap="s"><Badge size="s" tone="neutral">{item[2]}</Badge><Text as="h2" variant="heading-xs" weight="semibold">{item[0]}</Text><Text variant="text-s" tone="secondary">约 1 分钟 · 示例互动卡</Text><Button size="sm" variant="secondary" onClick={() => setSelected(id)}>打开看看</Button></Stack></CardContent></Card>)}</AutoGrid>}
    <Pager meta={{ page, page_size: 4, total: filtered.length, total_pages: totalPages }} onChange={setPage} label="知识内容分页" />
    <Dialog
      open={article !== null}
      onOpenChange={(open) => { if (!open) setSelected(null); }}
      size="md"
      title={article?.[0]}
      actions={(close) => <Inline gap="s"><Button size="sm" onClick={() => { close(); window.location.hash = audience === "child" ? "/child" : "/family"; }}>回到行动计划</Button><Button size="sm" variant="secondary" onClick={() => { close(); window.location.hash = "/chat"; }}>我还想问问</Button></Inline>}
    >
      {article ? <Stack gap="m">
        <Badge size="s" tone="neutral">{article[2]}</Badge>
        <Text>{article[3]}</Text>
        <Text variant="text-xs" tone="tertiary">来源：EyeEye 原型内容库 · 审核状态：待医院审核 · 更新时间：2026-09-05</Text>
      </Stack> : null}
    </Dialog>
  </Page>;
}
