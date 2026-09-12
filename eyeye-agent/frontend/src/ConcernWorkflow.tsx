import { Alert, Badge, Button, Card, CardContent, Dialog, Disclosure, Inline, Stack, Tabs, Text } from "@airjelly/react";
import { useEffect, useRef, useState } from "react";
import { LabeledSelect as Select, LabeledTextarea as Textarea } from "./PrototypeFields";
import { apiForChild, getChildId, type PageMeta } from "./childScope";
import { Page, Pager } from "./PrototypePages";
import type { MedicalRecord } from "./RecordTools";
import { CONCERN_STATUS, EVENT_STATUS, consultConcernRoute, type CandidateEvent, type CheckPrompt, type Concern, type ConcernProblem, type ItemsPage, type RelatedKnowledge } from "./concernTypes";

// Requests and subsequent navigation belong to the child that opened the flow.
function useConcernClient() {
  const child = useRef(getChildId()).current;
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  return { request: <T,>(path: string, init?: RequestInit) => apiForChild<T>(child, path, init), current: () => mounted.current && getChildId() === child };
}

export function CreateConcernDialog({ onClose, onSaved, sourceEvent, concern }: {
  onClose: () => void; onSaved: (id: number) => void;
  sourceEvent?: CandidateEvent; concern?: Concern;
}) {
  const client = useConcernClient();
  const [problems, setProblems] = useState<ConcernProblem[] | null>(null);
  const [problemId, setProblemId] = useState(concern?.problem_id ?? sourceEvent?.kind ?? "");
  const [description, setDescription] = useState("");
  const [observation, setObservation] = useState<boolean | null>(concern ? Boolean(concern.observation_enabled) : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const problem = problems?.find(item => item.id === problemId);
  useEffect(() => {
    let active = true;
    client.request<{ problems: ConcernProblem[] }>("/loop/concern-problems")
      .then(data => { if (active) { setProblems(data.problems); setError(null); } })
      .catch(cause => { if (active) setError(cause.message); });
    return () => { active = false; };
  }, [revision]);
  const save = async () => {
    if (!problem || observation === null || (observation && !problem.observation_supported)) return;
    setBusy(true); setError(null);
    try {
      const result = await client.request<{ id: number }>(concern ? `/loop/concerns/${concern.id}/observation` : "/loop/concerns", {
        method: concern ? "PATCH" : "POST",
        body: JSON.stringify(concern ? { problem_id: problemId, enabled: observation } : { problem_id: problemId, description: description.trim() || null, observation_enabled: observation, source_event_id: sourceEvent?.id }),
      });
      if (client.current()) onSaved(concern?.id ?? result.id);
    } catch (cause) { if (client.current()) setError(cause instanceof Error ? cause.message : "保存失败"); }
    finally { if (client.current()) setBusy(false); }
  };
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }} size="md"
    title={concern ? "设置机器人观察" : "创建关注事项"}
    description={concern ? "选择是否让机器人辅助跟进这个问题。" : "先选一个具体问题，创建后进入详情持续跟进。"}
    actions={<Inline gap="s"><Button variant="secondary" disabled={busy} onClick={onClose}>取消</Button><Button disabled={busy || !problem || observation === null || (observation && !problem.observation_supported)} onClick={() => void save()}>{busy ? "正在保存…" : concern ? "保存观察设置" : "创建并查看详情"}</Button></Inline>}>
    <Stack gap="l">
      {error ? <Alert severity="error" title="未能完成">{error}{!problems ? <Button size="sm" variant="secondary" onClick={() => setRevision(value => value + 1)}>重试问题库</Button> : null}</Alert> : null}
      {problems ? <Select label="选择关注的问题" value={problemId} disabled={busy || Boolean(concern?.problem_id) || Boolean(sourceEvent)} options={[{ value: "", label: "从问题库中选择" }, ...problems.map(item => ({ value: item.id, label: `${item.title} · ${item.category}` }))]} onChange={event => { setProblemId(event.target.value); setObservation(null); }} /> : !error ? <Text>正在读取问题库…</Text> : null}
      {sourceEvent ? <Text variant="text-s" tone="secondary">将关联已确认的观察记录：{sourceEvent.summary}</Text> : null}
      {problem ? <>
        {!concern ? <Textarea label="补充描述（选填）" placeholder={problem.description} rows={3} maxLength={2000} value={description} disabled={busy} onChange={event => setDescription(event.target.value)} /> : null}
        <fieldset className="eyeye-observation-choice"><legend>是否启用机器人辅助观察？</legend>
          <Text as="p" variant="text-s" tone="secondary">{problem.observation_label}</Text>
          <div className="eyeye-observation-choice__options">
            <button type="button" disabled={busy || !problem.observation_supported} aria-pressed={observation === true} onClick={() => setObservation(true)}><strong>启用辅助观察</strong><span>关联近 14 天已有的相关观察，持续跟进变化</span></button>
            <button type="button" disabled={busy} aria-pressed={observation === false} onClick={() => setObservation(false)}><strong>暂不启用，我来记录</strong><span>仍可补充记录、查看知识和咨询医生</span></button>
          </div>
          {observation ? <Text as="p" variant="text-xs" tone="secondary">使用已授权的设备数据；设备未连接时等待数据，不会自动开启新权限。</Text> : null}
        </fieldset>
      </> : null}
    </Stack>
  </Dialog>;
}

function KnowledgeList({ items }: { items: RelatedKnowledge[] }) {
  return <Stack gap="s">
    {!items.some(item => item.review_status === "approved") ? <Text variant="text-s" tone="tertiary">暂无已审核的关联知识。</Text> : null}
    {items.map(item => <Disclosure key={item.id} label={`${item.title}${item.review_status === "approved" ? "" : " · 待审核示例"}`} variant="quiet"><Stack gap="s"><Text variant="text-s">{item.body}</Text><Text variant="text-xs" tone="tertiary">{item.source} · {item.review_status === "approved" ? "已审核" : "待审核"}</Text></Stack></Disclosure>)}
  </Stack>;
}

export function EventReviewDialog({ id, onClose, onUpdated, onCreate }: {
  id: number; onClose: () => void; onUpdated: () => void; onCreate?: (event: CandidateEvent) => void;
}) {
  const client = useConcernClient();
  const [event, setEvent] = useState<CandidateEvent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    client.request<CandidateEvent>(`/loop/candidate-events/${id}`).then(data => { if (active) { setEvent(data); setError(null); } }).catch(cause => { if (active) setError(cause.message); });
    return () => { active = false; };
  }, [id, revision]);
  const decide = async (decision: string) => {
    setBusy(true); setError(null);
    try {
      const result = await client.request<{ event: CandidateEvent }>(`/loop/candidate-events/${id}/decision`, { method: "POST", body: JSON.stringify({ decision }) });
      if (client.current()) { setEvent(result.event); onUpdated(); }
    } catch (cause) { if (client.current()) setError(cause instanceof Error ? cause.message : "记录未能更新"); }
    finally { if (client.current()) setBusy(false); }
  };
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }} title="核对观察记录" size="md" actions={<Button variant="secondary" disabled={busy} onClick={onClose}>完成核对</Button>}>
    <Stack gap="l">
      {error ? <Alert severity="error" title="未能读取或更新">{error}<Button size="sm" variant="secondary" onClick={() => setRevision(value => value + 1)}>重试</Button></Alert> : null}
      {!event && !error ? <Text>正在读取观察记录…</Text> : null}
      {event ? <>
        <Inline gap="s"><Badge size="s" tone={event.status === "pending" ? "notice" : "neutral"}>{EVENT_STATUS[event.status]}</Badge><Text variant="text-s" tone="secondary">{event.window_start} — {event.window_end}</Text></Inline>
        <Text>{event.summary}</Text>
        <div className="eyeye-concern-facts"><div><span>有效观察</span><strong>{event.observed_days} 天</strong></div><div><span>累计覆盖</span><strong>{event.covered_min} 分钟</strong></div><div><span>观察范围</span><strong>桌面用眼场景</strong></div></div>
        <section className="eyeye-concern-empty"><Text as="h3" variant="text-s" weight="semibold">候选短片</Text><Text variant="text-s" tone="secondary">目前仅有观察摘要，短片采集尚未接入，暂无可播放的视频。</Text></section>
        <Inline gap="s"><Button disabled={busy || event.status === "confirmed"} onClick={() => void decide("confirmed")}>确认属实</Button><Button variant="secondary" disabled={busy || event.status === "dismissed"} onClick={() => void decide("dismissed")}>标记识别错误</Button></Inline>
        {event.status === "confirmed" && onCreate ? <Button variant="secondary" onClick={() => onCreate(event)}>围绕这条记录创建关注事项</Button> : null}
      </> : null}
    </Stack>
  </Dialog>;
}

const FACT_LABELS: Record<string, string> = { events: "家长确认记录（次）", observed_days: "累计有效观察日（天）", covered_days: "有效覆盖（天）", window_days: "观察窗口（天）", avg_screen_min: "日均屏幕时长（分钟）", covered_min: "有效覆盖（分钟）", coverage_rate: "覆盖比例" };
export function PromptReviewDialog({ id, concernId, onClose, onUpdated }: { id: number; concernId?: number; onClose: () => void; onUpdated: () => void }) {
  const client = useConcernClient();
  const [prompt, setPrompt] = useState<CheckPrompt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    client.request<CheckPrompt>(`/loop/check-prompts/${id}`).then(data => { if (active) { setPrompt(data); setError(null); } }).catch(cause => { if (active) setError(cause.message); });
    return () => { active = false; };
  }, [id, revision]);
  const acknowledge = async () => {
    setBusy(true);
    try { await client.request(`/loop/check-prompts/${id}/ack`, { method: "POST" }); if (client.current()) { onUpdated(); onClose(); } }
    catch (cause) { if (client.current()) setError(cause instanceof Error ? cause.message : "更新失败"); }
    finally { if (client.current()) setBusy(false); }
  };
  return <Dialog open size="md" title="专业检查提示" onOpenChange={open => { if (!open && !busy) onClose(); }} actions={<Inline gap="s"><Button variant="secondary" disabled={busy || !prompt} onClick={() => void acknowledge()}>我已了解</Button><Button disabled={!prompt || busy} onClick={() => { onClose(); window.location.hash = consultConcernRoute(concernId, id); }}>准备就诊 / 咨询医生</Button></Inline>}>
    <Stack gap="l">
      {error ? <Alert severity="error" title="未能加载">{error}<Button variant="secondary" size="sm" onClick={() => setRevision(value => value + 1)}>重试</Button></Alert> : null}
      {!prompt && !error ? <Text>正在读取触发依据…</Text> : null}
      {prompt ? <>
        <Inline gap="s"><Badge size="s" tone={prompt.rule_reviewed ? "info" : "notice"}>{prompt.rule_reviewed ? "审核规则提示" : "演示提示 · 规则待医生审核"}</Badge><Text variant="text-xs" tone="secondary">{prompt.triggered_at.slice(0, 10)}</Text></Inline>
        <Text>{prompt.message}</Text>
        <section><Text as="h3" variant="heading-xs">触发事实与覆盖</Text><dl className="eyeye-prompt-facts">{Object.entries(prompt.facts).filter(([key]) => FACT_LABELS[key]).map(([key, value]) => <div key={key}><dt>{FACT_LABELS[key]}</dt><dd>{String(value)}</dd></div>)}</dl><Text variant="text-xs" tone="tertiary">以上为触发时保存的事实；未记录的覆盖数据不作补推。</Text></section>
        <section><Text as="h3" variant="heading-xs">相关知识</Text><KnowledgeList items={prompt.knowledge ?? []} /></section>
        <Text variant="text-xs" tone="tertiary">规则依据：{prompt.rule_id} · {prompt.rule_version}</Text>
      </> : null}
    </Stack>
  </Dialog>;
}

export function ObservationInboxDialog({ onClose, onEvent, onPrompt, reviewAt }: { onClose: () => void; onEvent: (id: number) => void; onPrompt: (id: number) => void; reviewAt?: string | null }) {
  const client = useConcernClient();
  const [tab, setTab] = useState("events");
  const [page, setPage] = useState(1);
  const [events, setEvents] = useState<CandidateEvent[]>([]);
  const [prompts, setPrompts] = useState<CheckPrompt[]>([]);
  const [meta, setMeta] = useState<PageMeta | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true; setMeta(null);
    client.request<{ events?: CandidateEvent[]; prompts?: CheckPrompt[]; pagination: PageMeta }>(tab === "events" ? `/loop/candidate-events?status=pending&page=${page}&page_size=5` : `/loop/check-prompts?status=open&page=${page}&page_size=5`)
      .then(data => { if (active) { setEvents(data.events ?? []); setPrompts(data.prompts ?? []); setMeta(data.pagination); setError(null); } })
      .catch(cause => { if (active) setError(cause.message); });
    return () => { active = false; };
  }, [tab, page, revision]);
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }} size="md" title="观察与检查待处理">
    <Stack gap="m">
      {reviewAt ? <button type="button" className="eyeye-summary-row" onClick={() => { onClose(); window.location.hash = "/consult"; }}><span><strong>查看复查安排</strong><small>医生建议复查日期：{reviewAt}</small></span><span aria-hidden="true">→</span></button> : null}
      <Tabs variant="line" label="待处理类型" activeId={tab} onChange={value => { setTab(value); setPage(1); }} items={[{ id: "events", label: "观察记录待确认", content: null }, { id: "prompts", label: "专业检查提示", content: null }]} />
      {error ? <Alert severity="error" title="读取失败">{error}<Button size="sm" onClick={() => setRevision(value => value + 1)}>重试</Button></Alert> : !meta ? <Text>正在读取…</Text> : <>
        {events.map(event => <button type="button" className="eyeye-summary-row" key={event.id} onClick={() => onEvent(event.id)}><span><strong>{event.summary}</strong><small>{event.window_start} — {event.window_end} · {event.observed_days} 个有效观察日</small></span><span aria-hidden="true">→</span></button>)}
        {prompts.map(prompt => <button type="button" className="eyeye-summary-row" key={prompt.id} onClick={() => onPrompt(prompt.id)}><span><strong>{prompt.message}</strong><small>{prompt.triggered_at.slice(0, 10)} · 查看触发事实</small></span><span aria-hidden="true">→</span></button>)}
        {meta.total === 0 ? <Text tone="tertiary">这类事项已全部处理。</Text> : null}<Pager meta={meta} onChange={setPage} label="待处理事项分页" />
      </>}
    </Stack>
  </Dialog>;
}

interface ConcernWorkspace {
  concern: Concern; problem: ConcernProblem | null; knowledge: RelatedKnowledge[];
  observation: { enabled: boolean; source: string; device: { state: string; message: string }; period: { start_date: string; end_date: string }; metric_label: string; unit: string;
    coverage: { covered_days: number; covered_min: number; sufficient: boolean } | null;
    trend: { date: string; value: number | null; covered_min: number; coverage_rate: number }[] };
  events: ItemsPage<CandidateEvent>; prompts: ItemsPage<CheckPrompt>;
  timeline: ItemsPage<{ happened_at: string; kind: string; content: string }>;
  records: ItemsPage<MedicalRecord>;
  replies: ItemsPage<{ id: number; created_at: string; status: string; summary: { consultation: { question: string } | null }; doctor_plan: { doctor_record: string; review_at: string | null; parent_actions: { text: string }[] } | null }>;
}
const TIMELINE_LABELS: Record<string, string> = { created: "开始关注", observation: "系统观察", observation_setting: "观察设置", parent_note: "家长补充", prompt: "检查提示", package: "就诊准备", plan: "医生回复" };

export function ConcernDetailPage({ id }: { id: number }) {
  const client = useConcernClient();
  const [data, setData] = useState<ConcernWorkspace | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [tab, setTab] = useState("overview");
  const [pages, setPages] = useState({ event_page: 1, timeline_page: 1, record_page: 1, reply_page: 1, prompt_page: 1 });
  const [modal, setModal] = useState<{ type: "event" | "prompt"; id: number } | null>(null);
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState("");
  const [noteError, setNoteError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const refresh = () => setRevision(value => value + 1);
  useEffect(() => {
    let active = true;
    const query = new URLSearchParams(Object.entries(pages).map(([key, value]) => [key, String(value)]));
    client.request<ConcernWorkspace>(`/loop/concerns/${id}/workspace?${query}`).then(result => { if (active) { setData(result); setError(null); } }).catch(cause => { if (active) setError(cause.message); });
    return () => { active = false; };
  }, [id, pages, revision]);
  const paginate = (key: keyof typeof pages) => (page: number) => setPages(current => ({ ...current, [key]: page }));
  const addNote = async () => {
    setBusy(true); setNoteError(null);
    try {
      await client.request(`/loop/concerns/${id}/notes`, { method: "POST", body: JSON.stringify({ content: note.trim() }) });
      if (client.current()) { setNote(""); setPages(current => ({ ...current, timeline_page: 1 })); refresh(); }
    } catch (cause) { if (client.current()) setNoteError(cause instanceof Error ? cause.message : "保存失败"); }
    finally { if (client.current()) setBusy(false); }
  };
  const observation = data?.observation;
  const trendMax = Math.max(1, ...(observation?.trend.map(item => item.value ?? 0) ?? []));
  const noteSection = data ? <section className="eyeye-concern-section"><Text as="h2" variant="heading-xs">家长补充与跟进时间线</Text>
    <Textarea label="补充一次观察" placeholder="发生时间、场景、具体表现，以及孩子的原话…" rows={3} maxLength={2000} value={note} disabled={busy} onChange={event => setNote(event.target.value)} />
    {noteError ? <Alert severity="error" title="补充未能保存">{noteError}</Alert> : null}<Button disabled={busy || !note.trim()} onClick={() => void addNote()}>{busy ? "正在保存…" : "保存补充"}</Button>
    <ol className="eyeye-concern-timeline">{data.timeline.items.map((item, index) => <li key={`${item.happened_at}-${index}`}><small>{TIMELINE_LABELS[item.kind] ?? "跟进记录"} · {new Date(item.happened_at).toLocaleString("zh-CN")}</small><p>{item.content}</p></li>)}</ol>
    <Pager meta={data.timeline.pagination} onChange={paginate("timeline_page")} label="关注时间线分页" />
  </section> : null;
  return <Page actions={<Button size="sm" variant="secondary" onClick={() => { window.location.hash = "/family"; }}>返回家长首页</Button>}>
    {error ? <Alert severity="error" title="关注事项暂时无法读取">{error}<Button size="sm" variant="secondary" onClick={refresh}>重新加载</Button></Alert> : null}
    {!data && !error ? <Text>正在整理这件事的跟进记录…</Text> : null}
    {data && observation ? <>
      <section className="eyeye-concern-heading"><Inline gap="s"><Badge size="s" tone={CONCERN_STATUS[data.concern.status]?.tone ?? "neutral"}>{CONCERN_STATUS[data.concern.status]?.label ?? data.concern.status}</Badge><Text variant="text-xs" tone="secondary">开始于 {data.concern.created_at.slice(0, 10)}</Text></Inline><Text as="h2" variant="heading-m">{data.concern.title}</Text><Text as="p" tone="secondary">{data.concern.description || "暂未补充具体场景，可在下方继续记录。"}</Text><Button onClick={() => { window.location.hash = consultConcernRoute(id); }}>围绕这件事咨询医生</Button></section>
      <Tabs variant="line" label="关注事项详情" activeId={tab} onChange={setTab} items={[
        { id: "overview", label: "跟进概览", content: <div className="eyeye-concern-grid"><div className="eyeye-concern-main">
          <section className="eyeye-concern-section"><div className="eyeye-section__heading"><Text as="h2" variant="heading-xs">观察计划</Text><Button size="sm" variant="secondary" onClick={() => setEditing(true)}>设置观察</Button></div>
            <Inline gap="s"><Badge size="s" tone={observation.enabled ? "info" : "neutral"}>{observation.enabled ? "辅助观察已启用" : "家长自行记录"}</Badge>{observation.source === "camera_mock" && observation.enabled ? <Badge size="s" tone="neutral">演示数据</Badge> : null}</Inline>
            <Text>{data.problem?.observation_label ?? "旧关注事项尚未选择问题类型，可通过「设置观察」补全。"}</Text>
            <Text variant="text-s" tone="secondary">{observation.enabled ? "根据所选问题关联近 14 天的已有观察；新增记录需家长核对后才参与后续跟进。" : "未启用时不自动关联新观察，已经关联的记录仍保留。"}</Text>
            {observation.enabled ? <Text variant="text-xs" tone="secondary">设备状态：{observation.device.message}</Text> : null}
          </section>
          <section className="eyeye-concern-section"><Text as="h2" variant="heading-xs">相关趋势</Text>
            {!observation.enabled ? <Text tone="tertiary">启用辅助观察后显示这个问题的相关趋势。</Text> : <>
              <Text variant="text-s" tone="secondary">{observation.period.start_date} — {observation.period.end_date} · {observation.coverage?.covered_days ?? 0} 个有效观察日 · 覆盖 {observation.coverage?.covered_min ?? 0} 分钟</Text>
              {observation.coverage?.sufficient && observation.trend.some(item => item.value !== null) ? <><Text variant="text-s">{observation.metric_label}（{observation.unit}）</Text><div className="eyeye-concern-trend">{observation.trend.map(item => <div key={item.date} aria-label={`${item.date}：${item.value === null ? "覆盖不足" : `${item.value}${observation.unit}`}，有效覆盖 ${item.covered_min} 分钟`}><small>{item.value ?? "—"}</small><div><i style={{ height: item.value === null ? 0 : `${Math.max(2, item.value / trendMax * 100)}%` }} /></div><small>{item.date.slice(5)}</small></div>)}</div><Text variant="text-xs" tone="tertiary">仅呈现有效覆盖的桌面记录；「—」表示该日覆盖不足。</Text></> : <Text tone="tertiary">有效观察不足，暂不生成趋势。家长仍可补充具体场景。</Text>}
            </>}
          </section>{noteSection}
        </div><aside className="eyeye-concern-side"><section className="eyeye-concern-section"><Text as="h2" variant="heading-xs">与这个问题相关的知识</Text><KnowledgeList items={data.knowledge} /></section><section className="eyeye-concern-section"><Text as="h2" variant="heading-xs">下一步跟进</Text><Button variant="secondary" onClick={() => setTab("events")}>查看观察记录与视频 · {data.events.pagination.total}</Button><Button variant="secondary" onClick={() => setTab("medical")}>查看检查与医生回复 · {data.replies.pagination.total}</Button></section></aside></div> },
        { id: "events", label: `观察记录与视频 · ${data.events.pagination.total}`, content: <Stack gap="l">
          <section className="eyeye-concern-section"><Text as="h2" variant="heading-xs">相关观察记录</Text>{data.events.items.length === 0 ? <Text tone="tertiary">还没有关联的观察记录。启用辅助观察后，同类记录会出现在这里。</Text> : data.events.items.map(event => <button type="button" className="eyeye-summary-row" key={event.id} onClick={() => setModal({ type: "event", id: event.id })}><span><strong>{event.summary}</strong><small>{EVENT_STATUS[event.status]} · {event.observed_days} 个有效观察日 · {event.covered_min} 分钟覆盖</small></span><span aria-hidden="true">→</span></button>)}<Pager meta={data.events.pagination} onChange={paginate("event_page")} label="相关观察记录分页" /></section>
          <section className="eyeye-concern-section"><Text as="h2" variant="heading-xs">代表视频</Text><Text tone="tertiary">短片采集尚未接入，当前没有可播放或选择的代表视频。</Text></section>
          <section className="eyeye-concern-section"><Text as="h2" variant="heading-xs">专业检查提示</Text>{data.prompts.items.length === 0 ? <Text tone="tertiary">暂无与这个问题关联的检查提示。</Text> : data.prompts.items.map(prompt => <button type="button" className="eyeye-summary-row" key={prompt.id} onClick={() => setModal({ type: "prompt", id: prompt.id })}><span><strong>{prompt.message}</strong><small>{prompt.triggered_at.slice(0, 10)} · {prompt.status === "open" ? "待查看" : "已了解"} · 查看触发事实和覆盖</small></span><span aria-hidden="true">→</span></button>)}<Pager meta={data.prompts.pagination} onChange={paginate("prompt_page")} label="关联检查提示分页" /></section>
        </Stack> },
        { id: "medical", label: "检查与医生回复", content: <div className="eyeye-concern-grid"><div className="eyeye-concern-main"><section className="eyeye-concern-section"><Text as="h2" variant="heading-xs">围绕这件事的咨询与回复</Text>
          {data.replies.items.length === 0 ? <Text tone="tertiary">还没有关联的咨询记录。准备资料时会带上当前关注事项。</Text> : data.replies.items.map(reply => <Card key={reply.id}><CardContent><Stack gap="s"><Inline gap="s"><Text weight="semibold">咨询 #{reply.id}</Text><Badge size="s" tone={reply.doctor_plan ? "positive" : "notice"}>{reply.doctor_plan ? "医生已回复" : "等待医生回复"}</Badge></Inline><Text variant="text-s" tone="secondary">{reply.created_at.slice(0, 10)}</Text><Text>{reply.summary.consultation?.question ?? "本次关注事项的就诊资料"}</Text>{reply.doctor_plan ? <><Text as="h3" variant="text-s" weight="semibold">医生原文</Text><Text>{reply.doctor_plan.doctor_record}</Text><Text variant="text-s">家庭落实：{reply.doctor_plan.parent_actions.map(item => item.text).join("；") || "暂未安排"}</Text><Text variant="text-s">建议复查：{reply.doctor_plan.review_at ?? "未指定"}</Text></> : null}</Stack></CardContent></Card>)}
          <Pager meta={data.replies.pagination} onChange={paginate("reply_page")} label="关注事项医生回复分页" /><Button onClick={() => { window.location.hash = consultConcernRoute(id); }}>准备资料并咨询医生</Button>
        </section></div><aside className="eyeye-concern-side"><section className="eyeye-concern-section"><Text as="h2" variant="heading-xs">当前儿童的检查档案</Text><Text variant="text-xs" tone="secondary">供本次跟进参考；是否与这个问题相关，由就诊时进一步确认。</Text>{data.records.items.length === 0 ? <Text tone="tertiary">还没有检查资料。</Text> : data.records.items.map(record => <div className="eyeye-concern-record" key={record.id}><strong>{record.data.hospital ?? record.data.original_name ?? "检查记录"}</strong><Text variant="text-s">{record.record_date} · {record.data.review_status ?? "医院记录"}</Text></div>)}<Pager meta={data.records.pagination} onChange={paginate("record_page")} label="相关检查档案分页" /><Button variant="secondary" onClick={() => { window.location.hash = "/records"; }}>查看原件 / 补充检查资料</Button></section></aside></div> },
      ]} />
      {editing ? <CreateConcernDialog concern={data.concern} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); refresh(); }} /> : null}
    </> : null}
    {modal?.type === "event" ? <EventReviewDialog id={modal.id} onClose={() => setModal(null)} onUpdated={refresh} /> : null}
    {modal?.type === "prompt" ? <PromptReviewDialog id={modal.id} concernId={id} onClose={() => setModal(null)} onUpdated={refresh} /> : null}
  </Page>;
}
