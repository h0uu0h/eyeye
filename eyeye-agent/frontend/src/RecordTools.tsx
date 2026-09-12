import { Alert, AutoGrid, Badge, Button, Card, CardContent, Inline, Select, Stack, Text } from "@airjelly/react";
import { LabeledInput as Input, LabeledTextarea as Textarea } from "./PrototypeFields";
import { useEffect, useState } from "react";
import { api, type PageMeta } from "./childScope";
import { Pager } from "./PrototypePages";
import { CARE_STAGES, isCareStage } from "./CareStage";

export interface MedicalRecord {
  id: number; record_date: string; record_type: string; source: string;
  data: Record<string, string> & { original_snapshot?: Record<string, string> };
}
const FIELDS = [
  ["hospital", "检查机构"], ["va_right", "右眼视力"], ["va_left", "左眼视力"],
  ["se_right", "右眼等效球镜（D）"], ["se_left", "左眼等效球镜（D）"],
  ["axial_right", "右眼眼轴（mm）"], ["axial_left", "左眼眼轴（mm）"],
] as const;
export function todayDate() {
  const current = new Date();
  return `${current.getFullYear()}-${String(current.getMonth() + 1).padStart(2, "0")}-${String(current.getDate()).padStart(2, "0")}`;
}
export const mockExam = () => ({ record_date: todayDate(), hospital: "演示眼科门诊", va_right: "5.0", va_left: "5.0", se_right: "+0.25D", se_left: "+0.25D", axial_right: "23.0mm", axial_left: "23.1mm", note: "用于交互测试的假数据" });
export function ExamForm({ initial, onSave, confirmLabel = "保存纠错并确认结果", allowDraft = true }: {
  initial: Record<string, string>; onSave: (data: Record<string, string | boolean>) => Promise<void>; confirmLabel?: string; allowDraft?: boolean;
}) {
  const [values, setValues] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(values.record_date ?? "") && values.record_date <= todayDate() && FIELDS.every(([key]) => values[key]?.trim());
  async function save(confirm: boolean) {
    setBusy(true); setError(null);
    try { await onSave({ ...values, confirm }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "保存失败"); }
    finally { setBusy(false); }
  }
  return <Stack gap="m">
    {error ? <Alert severity="error" title="未能保存">{error}</Alert> : null}
    <Input label="检查日期（YYYY-MM-DD）" placeholder="例如：2026-09-08" value={values.record_date} onChange={event => setValues({ ...values, record_date: event.target.value })} />
    <AutoGrid min="compact" gap="s">{FIELDS.map(([key, label]) => <Input key={key} label={label} value={values[key] ?? ""} onChange={event => setValues({ ...values, [key]: event.target.value })} />)}</AutoGrid>
    <Textarea rows={2} label="核对备注" value={values.note ?? ""} onChange={event => setValues({ ...values, note: event.target.value })} />
    <Inline gap="s"><Button disabled={busy || !valid} onClick={() => void save(true)}>{confirmLabel}</Button>{allowDraft ? <Button disabled={busy || !valid} variant="secondary" onClick={() => void save(false)}>仅保存草稿，暂不共享</Button> : null}</Inline>
  </Stack>;
}

export function RecordReview({ record, onSaved }: { record: MedicalRecord; onSaved: (record: MedicalRecord) => void }) {
  const original: Record<string, string> = record.data.original_snapshot ?? { ...Object.fromEntries(FIELDS.map(([key]) => [key, record.data[key] ?? ""])), record_date: record.record_date };
  const fields = Object.fromEntries(FIELDS.map(([key]) => [key, record.data[key] ?? ""]));
  return <AutoGrid min="comfortable" gap="m">
    <Card><CardContent><Stack gap="s"><Badge size="s" tone="neutral">模拟原始检查单 · 非真实上传文件</Badge><Text weight="semibold">{record.data.original_name ?? "医院演示检查"}</Text><Text variant="text-s">{original.record_date ?? record.record_date}</Text>{FIELDS.map(([key, label]) => <Text key={key} variant="text-s">{label}：{original[key] ?? "—"}</Text>)}</Stack></CardContent></Card>
    <Stack gap="m"><Badge size="s" tone={record.data.review_status === "已核对" ? "positive" : "notice"}>{record.data.review_status ?? "医院演示记录"}</Badge>{record.record_type === "uploaded" ? <ExamForm key={record.id} initial={{ record_date: record.record_date, ...fields, note: record.data.note ?? "" }} onSave={async values => {
      const result = await api<{ record: MedicalRecord }>(`/loop/records/${record.id}`, { method: "PATCH", body: JSON.stringify(values) });
      onSaved(result.record);
    }} /> : <Text variant="text-s">医院检查 · 只读</Text>}<Button size="sm" variant="secondary" onClick={() => { window.location.hash = "/consult"; }}>带上已核对资料咨询医生</Button></Stack>
  </AutoGrid>;
}

interface TimelineItem { id: number; kind: string; at: string; title: string; detail: string | number }
const KINDS: Record<string, string> = { record: "检查档案", plan: "医生计划", action: "行动完成", feeling: "感受表达", recheck: "到诊复查", concern: "关注进展" };
const LABELS: Record<string, string> = { fine: "感觉挺舒服", tired: "有时候会累", blurry: "有时看不清", waiting: "已到诊，等待医生更新计划", completed: "复查闭环已完成", self: "自主完成", prompted: "提醒后完成", invited: "伙伴邀请后完成", negotiated: "协商后完成" };
/** 时间线圆点按记录类型着色，同 AirJelly 按应用给事件点配色。 */
const KIND_TONES: Record<string, string> = { record: "#5b8def", plan: "#8b6fc9", action: "#4f7d73", feeling: "#e2a03f", recheck: "#3f8ea3", concern: "#d97757" };
export function GrowthTimeline({ revision }: { revision: number }) {
  const [page, setPage] = useState(1);
  const [kind, setKind] = useState("all");
  const [items, setItems] = useState<TimelineItem[]>([]);
  const [meta, setMeta] = useState<PageMeta | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    api<{ events: TimelineItem[]; pagination: PageMeta }>(`/loop/timeline?page=${page}&page_size=6&kind=${kind}`)
      .then(result => { if (active) { setItems(result.events); setMeta(result.pagination); setError(null); } })
      .catch(cause => { if (active) setError(cause.message); });
    return () => { active = false; };
  }, [page, kind, revision, retry]);
  return <section className="eyeye-section"><Inline gap="m"><Text as="h2" variant="heading-xs">成长时间线</Text><Select label="时间线类型" value={kind} options={[{ value: "all", label: "全部记录" }, ...Object.entries(KINDS).map(([value, label]) => ({ value, label }))]} onChange={event => { setKind(event.target.value); setPage(1); }} /><Button size="sm" variant="secondary" onClick={() => setRetry(value => value + 1)}>刷新时间线</Button></Inline>
    {error ? <Alert severity="error" title="时间线读取失败">{error}</Alert> : !meta ? <Text>正在读取时间线…</Text> : items.length === 0 ? <Text tone="tertiary">这类记录还没有内容。</Text> : <div className="eyeye-timeline">{items.map((item, index) => {
      const at = new Date(item.at);
      const previous = index > 0 ? new Date(items[index - 1].at) : null;
      const showDate = !previous || previous.toDateString() !== at.toDateString();
      const detail = item.kind === "plan" && isCareStage(item.detail) ? CARE_STAGES[item.detail].label : item.kind === "recheck" ? `资料包 #${item.detail}` : LABELS[item.detail] ?? item.detail;
      return <div key={`${item.kind}:${item.id}`} className="eyeye-timeline__item">
        <div className="eyeye-timeline__when">
          {showDate ? <Text as="span" variant="text-s" weight="semibold" tone="secondary">{`${at.getMonth() + 1}月${at.getDate()}日`}</Text> : null}
          <Text as="span" variant="text-xs" tone="tertiary" className="eyeye-timeline__clock">{`${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`}</Text>
        </div>
        <div className="eyeye-timeline__track"><i className="eyeye-timeline__dot" style={{ background: KIND_TONES[item.kind] }} />{index < items.length - 1 ? <i className="eyeye-timeline__line" /> : null}</div>
        <div className="eyeye-timeline__content">
          <Text variant="text-xs" tone="tertiary">{KINDS[item.kind]}</Text>
          <Text weight="semibold">{LABELS[item.title] ?? item.title}</Text>
          <Text variant="text-s" tone="secondary">{detail}</Text>
        </div>
      </div>;
    })}</div>}
    <Pager meta={meta} onChange={setPage} label="成长时间线分页" />
  </section>;
}
