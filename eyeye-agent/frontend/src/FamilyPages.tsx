import { Alert, AutoGrid, Badge, Button, Card, CardContent, CardHeader, Inline, Stack, Text } from "@airjelly/react";
import { LabeledInput as Input, LabeledSelect as Select } from "./PrototypeFields";
import { useCallback, useEffect, useState } from "react";
import { api, getChildId, selectChild, type PageMeta } from "./childScope";
import { Page, Pager, WindowBarActions } from "./PrototypePages";

export interface ChildProfile { id: number; nickname: string; age: number | null; relationship: string | null; permissions: string[]; bound: boolean; legacy?: boolean }
const permissions = [
  ["camera", "摄像头行为观察"], ["microphone", "语音表达"],
  ["identity", "儿童身份识别"], ["clips", "代表事件片段"],
];
export function useChildren() {
  const [children, setChildren] = useState<ChildProfile[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    try {
      const all: ChildProfile[] = [];
      let page = 1, count = 1;
      do {
        const result = await api<{ children: ChildProfile[]; pagination: PageMeta }>(`/loop/children?page=${page}&page_size=50`);
        all.push(...result.children); count = result.pagination.total_pages; page += 1;
      } while (page <= count);
      setChildren(all);
      const remembered = Number(window.localStorage.getItem("eyeye-selected-child") || 1);
      const id = all.find(child => child.id === remembered)?.id ?? all[0]?.id ?? 1;
      selectChild(id); setSelected(id); setError(null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "儿童档案读取失败"); }
  }, []);
  useEffect(() => {
    void refresh();
    const change = () => setSelected(getChildId());
    const reload = () => { void refresh(); };
    window.addEventListener("eyeye-child-changed", change);
    window.addEventListener("eyeye-profiles-updated", reload);
    return () => {
      window.removeEventListener("eyeye-child-changed", change);
      window.removeEventListener("eyeye-profiles-updated", reload);
    };
  }, [refresh]);
  return { children, selected, error, refresh };
}

interface Member { id: number; name: string; role: string; status: "invited" | "active" | "revoked" }
export function FamilyProfilePage() {
  const [items, setItems] = useState<ChildProfile[]>([]);
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState("");
  const [meta, setMeta] = useState<PageMeta | null>(null);
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [name, setName] = useState("");
  const [age, setAge] = useState("8");
  const [relation, setRelation] = useState("妈妈");
  const [grants, setGrants] = useState<string[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [step, setStep] = useState(1);
  const [members, setMembers] = useState<Member[]>([]);
  const [memberPage, setMemberPage] = useState(1);
  const [memberMeta, setMemberMeta] = useState<PageMeta | null>(null);
  const [memberName, setMemberName] = useState("");
  const [memberRole, setMemberRole] = useState("caregiver");
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    api<{ children: ChildProfile[]; pagination: PageMeta }>(`/loop/children?page=${page}&page_size=6&query=${encodeURIComponent(query)}`)
      .then(result => { if (active) { setItems(result.children); setMeta(result.pagination); setError(null); } })
      .catch(cause => { if (active) setError(cause.message); });
    api<{ children: ChildProfile[]; pagination: PageMeta }>("/loop/children?page_size=1")
      .then(result => result.pagination.total > 0 ? api<{ members: Member[]; pagination: PageMeta }>(`/loop/family-members?page=${memberPage}&page_size=4`) : null)
      .then(result => { if (active && result) { setMembers(result.members); setMemberMeta(result.pagination); } })
      .catch(cause => { if (active) setError(cause.message); });
    return () => { active = false; };
  }, [page, query, memberPage, revision]);
  async function mutate(work: () => Promise<unknown>, success: string) {
    setBusy(true); setError(null);
    try { await work(); setMessage(success); setRevision(value => value + 1); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "操作失败"); }
    finally { setBusy(false); }
  }
  function edit(profile?: ChildProfile) {
    setEditing(profile?.id ?? "new"); setName(profile?.nickname ?? ""); setAge(String(profile?.age ?? 8));
    setRelation(profile?.relationship ?? "妈妈"); setGrants(profile?.permissions ?? []); setConfirmed(false); setStep(1);
  }
  async function save() {
    await mutate(async () => {
      const profile = await api<ChildProfile>(editing === "new" ? "/loop/children" : `/loop/children/${editing}`, {
        method: editing === "new" ? "POST" : "PATCH",
        body: JSON.stringify({ nickname: name, age: Number(age), relationship: relation, permissions: grants, bound: true }),
      });
      setEditing(null); setPage(1); setQuery("");
      // Switch only after the server returns the new identity. No old data is copied.
      selectChild(profile.id);
      window.dispatchEvent(new Event("eyeye-profiles-updated"));
    }, "档案已保存。");
  }
  return <Page>
    <WindowBarActions><Button size="sm" onClick={() => edit()}>添加孩子</Button></WindowBarActions>
    {error ? <Alert severity="error" title="操作未完成">{error}<Button size="sm" variant="secondary" onClick={() => setRevision(value => value + 1)}>重新加载</Button></Alert> : null}
    {message ? <Alert severity="success" title="已更新">{message}</Alert> : null}
    {editing !== null ? <Card><CardHeader><Text as="h2" variant="heading-xs">{editing === "new" ? "添加儿童档案" : "编辑档案与授权"} · {step}/3</Text></CardHeader><CardContent><Stack gap="m">
      {step === 1 ? <><Text>模拟授权</Text><Inline gap="s">{permissions.map(([value, label]) => <Button key={value} variant={grants.includes(value) ? "primary" : "secondary"} onClick={() => setGrants(current => current.includes(value) ? current.filter(item => item !== value) : [...current, value])}>{grants.includes(value) ? "✓ " : ""}{label}</Button>)}</Inline><Button onClick={() => setStep(2)}>保存选择并继续</Button></> : null}
      {step === 2 ? <><Input label="孩子昵称" value={name} onChange={event => setName(event.target.value)} /><Input label="年龄（1–18 岁）" type="number" value={age} onChange={event => setAge(event.target.value)} /><Input label="你与孩子的关系" value={relation} onChange={event => setRelation(event.target.value)} /><Button disabled={!name.trim() || !relation.trim() || !Number.isInteger(Number(age)) || Number(age) < 1 || Number(age) > 18} onClick={() => setStep(3)}>继续确认身份</Button></> : null}
      {step === 3 ? <><Text>确认儿童：{name}</Text><Button variant={confirmed ? "primary" : "secondary"} onClick={() => setConfirmed(!confirmed)}>{confirmed ? "✓ 已确认儿童身份" : "我确认是这个孩子"}</Button><Button disabled={busy || !confirmed} onClick={() => void save()}>保存并切换到这个孩子</Button></> : null}
      <Inline gap="s">{step > 1 ? <Button variant="secondary" disabled={busy} onClick={() => setStep(step - 1)}>上一步</Button> : null}<Button variant="secondary" disabled={busy} onClick={() => setEditing(null)}>取消</Button></Inline>
    </Stack></CardContent></Card> : null}
    <Input label="搜索儿童档案" placeholder="按昵称搜索" value={query} onChange={event => { setQuery(event.target.value); setPage(1); }} />
    {!meta && !error ? <Text>正在读取档案…</Text> : items.length === 0 ? <Text tone="tertiary">没有匹配的儿童档案</Text> : <AutoGrid min="comfortable" gap="m">{items.map(profile => <Card key={profile.id}><CardHeader><Inline gap="s"><Text as="h2" variant="heading-xs">{profile.nickname}</Text><Badge size="s" tone={getChildId() === profile.id ? "positive" : "neutral"}>{getChildId() === profile.id ? "当前儿童" : "独立档案"}</Badge></Inline></CardHeader><CardContent><Stack gap="s"><Text>{profile.age ? `${profile.age} 岁 · ${profile.relationship}` : "演示档案"}</Text><Text variant="text-s" tone="secondary">{profile.permissions.length} 项模拟授权 · #{profile.id}</Text><Inline gap="s"><Button size="sm" variant="secondary" onClick={() => { selectChild(profile.id); window.location.hash = "/family"; }}>查看这个孩子</Button><Button size="sm" variant="secondary" onClick={() => edit(profile)}>编辑档案 / 授权</Button></Inline></Stack></CardContent></Card>)}</AutoGrid>}
    <Pager meta={meta} onChange={setPage} label="儿童档案分页" />
    {meta && meta.total > 0 ? <section className="eyeye-section"><Text as="h2" variant="heading-xs">当前儿童的家人协作</Text>
      <Inline gap="s"><Input label="家人称呼" placeholder="例如：爸爸" value={memberName} onChange={event => setMemberName(event.target.value)} /><Select label="协作权限" value={memberRole} options={[{ value: "caregiver", label: "共同照护（模拟）" }, { value: "viewer", label: "仅查看（模拟）" }]} onChange={event => setMemberRole(event.target.value)} /><Button disabled={busy || !memberName.trim()} onClick={() => void mutate(async () => { await api("/loop/family-members", { method: "POST", body: JSON.stringify({ name: memberName, role: memberRole }) }); setMemberName(""); setMemberPage(1); }, "模拟邀请已创建。")}>创建模拟邀请</Button></Inline>
      {members.length === 0 ? <Text tone="tertiary">还没有家人协作记录。</Text> : members.map(member => <Card key={member.id}><CardContent><Inline gap="s"><Text>{member.name} · {member.role === "viewer" ? "仅查看" : "共同照护"}</Text><Badge size="s" tone={member.status === "active" ? "positive" : "neutral"}>{{ invited: "待接受", active: "协作中", revoked: "已撤回" }[member.status]}</Badge>{member.status !== "revoked" ? <>{member.status === "invited" ? <Button size="sm" disabled={busy} onClick={() => void mutate(() => api(`/loop/family-members/${member.id}/decision`, { method: "POST", body: JSON.stringify({ decision: "accept" }) }), "家人已模拟接受邀请。")}>模拟接受</Button> : null}<Button size="sm" variant="secondary" disabled={busy} onClick={() => void mutate(() => api(`/loop/family-members/${member.id}/decision`, { method: "POST", body: JSON.stringify({ decision: "revoke" }) }), "已撤回。")}>撤回</Button></> : null}</Inline></CardContent></Card>)}
      <Pager meta={memberMeta} onChange={setMemberPage} label="家人协作分页" />
    </section> : null}
  </Page>;
}
