import { Alert, Badge, Button, Card, CardContent, Inline, Select, SegmentedControl, Stack, Text } from "@airjelly/react";
import { useEffect, useState } from "react";
import { api } from "./childScope";
import { Page } from "./PrototypePages";
import { FeelingsCard } from "./child-world/ChildCare";

interface Action { id: string; text: string; done: boolean }
interface PartnerSession {
  id: number; action_text: string; action_id: string;
  state: "offered" | "snoozed" | "active" | "completed" | "cancelled";
  due_at: string | null; reminder: "light" | "voice" | "watch";
}
const REMINDER = { light: "亮一下灯", voice: "轻声邀请", watch: "手表震动" };
export function ChildPartnerPage() {
  const [session, setSession] = useState<PartnerSession | null>(null);
  const [actions, setActions] = useState<Action[]>([]);
  const [feelings, setFeelings] = useState<string[]>([]);
  const [actionId, setActionId] = useState("");
  const [reminder, setReminder] = useState<PartnerSession["reminder"]>("light");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [tick, setTick] = useState(Date.now());
  const [offset, setOffset] = useState(0);
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const [partner, today] = await Promise.all([
          api<{ session: PartnerSession | null; server_now: string }>("/loop/child/partner"),
          api<{ actions: Action[]; feelings_today: string[] }>("/loop/child/today"),
        ]);
        if (!active) return;
        setSession(partner.session); setActions(today.actions); setFeelings(today.feelings_today ?? []);
        setOffset(new Date(partner.server_now).getTime() - Date.now());
        setActionId(current => today.actions.some(action => action.id === current && !action.done) ? current : today.actions.find(action => !action.done)?.id ?? "");
        setError(null);
      } catch (cause) { if (active) setError(cause instanceof Error ? cause.message : "邀请状态读取失败"); }
      finally { if (active) setLoading(false); }
    };
    void refresh();
    const poll = window.setInterval(() => void refresh(), 5000);
    const clock = window.setInterval(() => setTick(Date.now()), 1000);
    return () => { active = false; window.clearInterval(poll); window.clearInterval(clock); };
  }, [revision]);
  const active = !!session && ["offered", "snoozed", "active"].includes(session.state);
  const remaining = session?.due_at ? Math.max(0, Math.ceil((new Date(session.due_at).getTime() - tick - offset) / 1000)) : 0;
  async function mutate(path: string, body: object, success: string) {
    setBusy(true); setError(null);
    try { await api(path, { method: "POST", body: JSON.stringify(body) }); setMessage(success); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "这次还没记下来"); }
    finally { setBusy(false); setRevision(value => value + 1); }
  }
  const decision = (value: string, success: string) => session && mutate(`/loop/child/partner/${session.id}/decision`, { decision: value }, success);
  return <Page actions={<Badge size="s" tone="neutral">设备模拟</Badge>}>
    {error ? <Alert severity="error" title="还没记下来">{error}<Button size="sm" variant="secondary" onClick={() => setRevision(value => value + 1)}>重试</Button></Alert> : null}
    {message ? <Alert severity="success" title="收到啦">{message}</Alert> : null}
    {loading ? <Text>正在找回你的邀请…</Text> : <Card><CardContent><Stack gap="m">
      {active && session ? <>
        <Inline gap="s"><Badge size="s" tone="info">{{ offered: "等待你的选择", snoozed: "稍后再提醒", active: "正在行动", completed: "已完成", cancelled: "已退出" }[session.state]}</Badge><Text variant="text-s" tone="secondary">{REMINDER[session.reminder]} · 模拟</Text></Inline>
        <Text as="h2" variant="heading-s">{session.action_text}</Text>
        {session.state === "offered" ? <><Inline gap="s"><Button disabled={busy} onClick={() => void decision("accept", "开始啦！")}>好，开始这项行动</Button><Button disabled={busy} variant="secondary" onClick={() => void decision("snooze", "5 分钟后再提醒。")}>等我 5 分钟</Button></Inline></> : null}
        {session.state === "snoozed" ? <><Text as="h2" variant="heading-s" aria-live="polite">还有 {Math.floor(remaining / 60)} 分 {remaining % 60} 秒</Text><Button disabled={busy} onClick={() => void decision("resume", "收到啦！")}>我现在方便了</Button></> : null}
        {session.state === "active" ? <><Button disabled={busy} onClick={() => void decision("complete", "完成啦！")}>我做完了，记录完成</Button></> : null}
        <Button disabled={busy} variant="secondary" onClick={() => void decision("cancel", "已结束这次邀请。")}>这次先不做</Button>
      </> : <>
        {session ? <Badge size="s" tone={session.state === "completed" ? "positive" : "neutral"}>{session.state === "completed" ? "上一项行动已完成" : "上一次邀请已结束"}</Badge> : null}
        <Text as="h2" variant="heading-s">一起选一项今天的行动</Text>
        {actions.some(action => !action.done) ? <><Select label="要邀请的行动" value={actionId} options={actions.filter(action => !action.done).map(action => ({ value: action.id, label: action.text }))} onChange={event => setActionId(event.target.value)} /><SegmentedControl label="提醒方式" value={reminder} onChange={setReminder} options={Object.entries(REMINDER).map(([value, label]) => ({ value: value as PartnerSession["reminder"], label }))} /><Button disabled={busy || !actionId} onClick={() => void mutate("/loop/child/partner", { action_id: actionId, reminder }, "邀请已发出。")}>模拟发出邀请</Button></> : <Alert severity="success" title="今天的行动都完成了" />}
      </>}
    </Stack></CardContent></Card>}
    <FeelingsCard feelings={feelings} onExpressed={() => setRevision(value => value + 1)} />
    <Inline gap="s"><Button variant="secondary" onClick={() => { window.location.hash = "/child"; }}>回到我的小世界</Button></Inline>
  </Page>;
}
