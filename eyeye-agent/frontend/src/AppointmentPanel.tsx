import { Alert, Badge, Button, Card, CardContent, CardHeader, Inline, Stack, Text } from "@airjelly/react";
import { useEffect, useState } from "react";
import { api, type PageMeta } from "./childScope";
import { ExamForm, mockExam } from "./RecordTools";
import { Pager } from "./PrototypePages";

interface Slot { starts_at: string; label: string; doctor_name: string; available: boolean }
interface Appointment {
  id: number; package_id: number | null; doctor_name: string; starts_at: string;
  status: "booked" | "cancelled" | "completed";
  recheck_id: number | null; recheck_status: string | null; recheck_package_id: number | null; plan_id: number | null;
}
export function AppointmentPanel({ packageId, onUpdated }: { packageId: number | null; onUpdated: () => void }) {
  const [slots, setSlots] = useState<Slot[]>([]);
  const [slotPage, setSlotPage] = useState(1);
  const [slotMeta, setSlotMeta] = useState<PageMeta | null>(null);
  const [selectedSlot, setSelectedSlot] = useState<string | null>(null);
  const [items, setItems] = useState<Appointment[]>([]);
  const [page, setPage] = useState(1);
  const [meta, setMeta] = useState<PageMeta | null>(null);
  const [attending, setAttending] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    Promise.all([
      api<{ slots: Slot[]; pagination: PageMeta }>(`/loop/appointment-slots?page=${slotPage}&page_size=3`),
      api<{ appointments: Appointment[]; pagination: PageMeta }>(`/loop/appointments?page=${page}&page_size=3`),
    ]).then(([schedule, appointments]) => {
      if (!active) return;
      setSlots(schedule.slots); setSlotMeta(schedule.pagination); setItems(appointments.appointments); setMeta(appointments.pagination); setError(null);
    }).catch(cause => { if (active) setError(cause.message); });
    return () => { active = false; };
  }, [slotPage, page, revision]);
  async function mutate(path: string, body: object | undefined, success: string) {
    setBusy(true); setError(null);
    try {
      await api(path, { method: "POST", body: body ? JSON.stringify(body) : undefined });
      setMessage(success); setRevision(value => value + 1); setSelectedSlot(null); onUpdated();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "操作失败"); }
    finally { setBusy(false); }
  }
  return <section className="eyeye-section"><Inline gap="s"><Text as="h2" variant="heading-xs">预约与复查</Text><Badge size="s" tone="neutral">演示预约</Badge><Button size="sm" variant="secondary" onClick={() => setRevision(value => value + 1)}>刷新预约状态</Button></Inline>
    {error ? <Alert severity="error" title="未能更新预约">{error}</Alert> : null}
    {message ? <Alert severity="success" title="预约状态已更新">{message}</Alert> : null}
    {!slotMeta && !error ? <Text>正在读取排班…</Text> : <>
      <div className="eyeye-choice-grid">{slots.map(slot => <Button key={slot.starts_at} variant={selectedSlot === slot.starts_at ? "primary" : "secondary"} disabled={!slot.available || busy} onClick={() => setSelectedSlot(slot.starts_at)}>{slot.label} · {slot.available ? slot.doctor_name : "已预约"}</Button>)}</div>
      <Pager meta={slotMeta} onChange={next => { setSlotPage(next); setSelectedSlot(null); }} label="门诊时段分页" />
      <Text variant="text-s">{packageId ? `关联资料包 #${packageId}` : "未关联资料包"}</Text>
      <Button disabled={!selectedSlot || busy} onClick={() => void mutate("/loop/appointments", { package_id: packageId, doctor_name: "林医生", starts_at: selectedSlot }, "演示时段已预约。")}>确认预约所选时段</Button>
    </>}
    {meta && items.length === 0 ? <Text tone="tertiary">还没有预约记录。</Text> : <Stack gap="s">{items.map(item => <Card key={item.id}><CardContent><Stack gap="s"><Inline gap="s"><Text weight="semibold">预约 #{item.id} · {new Date(item.starts_at).toLocaleString("zh-CN")}</Text><Badge size="s" tone={item.status === "completed" ? "positive" : "neutral"}>{item.status === "completed" ? "已完成复查" : item.status === "cancelled" ? "已取消" : item.recheck_id ? "已到诊 · 等待新计划" : "已预约"}</Badge></Inline>
      <Text variant="text-s" tone="secondary">{item.doctor_name}{item.package_id ? ` · 原资料包 #${item.package_id}` : " · 未关联原资料包"}{item.recheck_package_id ? ` · 复查资料包 #${item.recheck_package_id}` : ""}</Text>
      {item.status === "booked" && !item.recheck_id ? <Inline gap="s"><Button size="sm" disabled={busy} onClick={() => setAttending(item.id)}>模拟到诊并录入复查</Button><Button size="sm" variant="secondary" disabled={busy} onClick={() => void mutate(`/loop/appointments/${item.id}/cancel`, undefined, "预约已取消。")}>取消预约</Button></Inline> : item.status === "completed" ? <Button size="sm" variant="secondary" onClick={() => { window.location.hash = "/family"; }}>查看回流后的计划</Button> : item.recheck_id ? <Text variant="text-s">复查资料包 #{item.recheck_package_id} · 待医生回复</Text> : null}
    </Stack></CardContent></Card>)}</Stack>}
    <Pager meta={meta} onChange={setPage} label="预约记录分页" />
    {attending !== null ? <Card><CardHeader><Inline gap="s"><Text as="h3" variant="heading-xs">模拟复查 · 预约 #{attending}</Text><Button size="sm" variant="secondary" onClick={() => setAttending(null)}>收起</Button></Inline></CardHeader><CardContent><Stack gap="m"><ExamForm key={attending} initial={mockExam()} allowDraft={false} confirmLabel="确认结果并模拟到诊 / 共享" onSave={async values => {
      await api(`/loop/appointments/${attending}/attend`, { method: "POST", body: JSON.stringify(values) });
      setAttending(null); setMessage("复查结果已提交，等待医生回复。"); setRevision(value => value + 1); onUpdated();
    }} /></Stack></CardContent></Card> : null}
  </section>;
}
