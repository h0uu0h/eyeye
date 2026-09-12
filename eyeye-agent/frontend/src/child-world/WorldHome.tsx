import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Badge, Button, Card, CardContent, CardHeader, Icon, Inline, SegmentedControl, Select, Stack, Text } from "@airjelly/react";
import { api } from "../childScope";
import { FeelingsCard, WeeklyReviewCard } from "./ChildCare";
import { openKnowledgeForTask } from "../ChildKnowledgePlay";
import WorldCanvas from "./WorldCanvas";
import { CharacterSprite, ResourceSprite } from "./ResourceSprites";
import { TERRAIN_INFO, type World } from "./pixel/terrain";
import { TERRAIN_RESOURCES } from "./pixel/terrain-resources";
import type { LightDirection } from "./pixel/terrain-renderer";
import type { RegionHit } from "./pixel/terrain-scene";

type Destination = "forest" | "river" | "village";
interface HomeAction { id: string; text: string; origin: "doctor" | "family" | "default"; done: boolean; deferred: boolean }
interface CatalogItem { id: string; name: string; cost: number; sprite: string; group: string; unlock: number }
interface JournalEntry { id: string; title: string; text: string; at: string; destination: Destination }
interface HomeState {
  balance: number; earned_today: number; daily_cap: number; task_reward: number;
  world: World; away: { started_at: string; destination: Destination } | null;
  away_seconds: number; journeys: number; journal: JournalEntry[]; can_undo: boolean;
  catalog: CatalogItem[]; revision: number; builds: number;
  prosperity: number; level: number; level_name: string; next_level_at: number | null;
  today: { actions: HomeAction[]; stage_label: string; feelings_today: string[] };
}
const DESTINATIONS: Record<Destination, string> = { forest: "森林", river: "小河", village: "村庄" };
const ORIGIN_LABEL = { doctor: "医生计划", family: "家庭约定", default: "日常任务" };
const STORY_STEPS = [60, 300, 900];

export function WorldHome({ light }: { light: LightDirection }) {
  const [state, setState] = useState<HomeState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "info"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState("view");
  const [itemId, setItemId] = useState("tree");
  const [zoom, setZoom] = useState(1.8);
  const [rotation, setRotation] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<RegionHit | null>(null);
  const [reset, setReset] = useState(0);
  const [destination, setDestination] = useState<Destination>("forest");
  const [tick, setTick] = useState(Date.now());
  const stateRef = useRef(state);
  const busyRef = useRef(false);
  useEffect(() => { stateRef.current = state; }, [state]);
  const regions = useMemo(() => state ? [{ id: "home", column: 0, row: 0, world: state.world }] : [], [state?.world]);

  const activeRef = useRef(true);
  const refresh = useCallback(async () => {
    if (busyRef.current) return;
    try {
      const next = await api<HomeState>("/loop/child/world");
      if (!activeRef.current) return;
      setState(next); setError(null);
    } catch (cause) { if (activeRef.current) setError(cause instanceof Error ? cause.message : "小世界暂时没有加载出来"); }
    finally { if (activeRef.current) setLoading(false); }
  }, []);
  useEffect(() => {
    activeRef.current = true;
    void refresh();
    const poll = window.setInterval(() => void refresh(), 20000);
    return () => { activeRef.current = false; window.clearInterval(poll); };
  }, [refresh]);
  useEffect(() => {
    if (!state?.away) return;
    const clock = window.setInterval(() => setTick(Date.now()), 1000);
    return () => window.clearInterval(clock);
  }, [state?.away]);

  async function mutate(path: string, body: object, message: (next: HomeState, previous: HomeState | null) => string) {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true);
    try {
      const next = await api<HomeState>(path, { method: "POST", body: JSON.stringify(body) });
      setNotice({ tone: "success", text: message(next, stateRef.current) });
      setState(next); setError(null);
    } catch (cause) {
      setNotice({ tone: "info", text: cause instanceof Error ? cause.message : "这一步没有成功，再试一次吧" });
      try { setState(await api<HomeState>("/loop/child/world")); } catch { /* 保留当前画面，下次轮询再同步 */ }
    } finally { busyRef.current = false; setBusy(false); }
  }
  const catalogItem = state?.catalog.find(item => item.id === itemId);
  function chooseTile(hit: RegionHit) {
    setSelected(`${hit.tile.x},${hit.tile.y}`);
    if (mode !== "build" || !state || !catalogItem) return;
    void mutate("/loop/child/world/build", { item: catalogItem.id, x: hit.tile.x, y: hit.tile.y, revision: state.revision, request_id: crypto.randomUUID() },
      () => `「${catalogItem.name}」建好啦，用了 ${catalogItem.cost} 个建造点`);
  }
  const completeTask = (action: HomeAction) => mutate("/loop/child/world/task", { action_id: action.id }, (next, previous) => {
    const gained = previous ? next.balance - previous.balance : 0;
    return gained > 0 ? `「${action.text}」完成，+${gained} 建造点！` : `「${action.text}」完成！今天的建造点已经领满，明天继续`;
  });
  const startJourney = () => mutate("/loop/child/world/away", { destination }, () => `阿苔出发去${DESTINATIONS[destination]}了，你也放下屏幕休息一会儿吧`);
  const returnHome = () => mutate("/loop/child/world/return", {}, (next, previous) => {
    const stories = next.journal.length - (previous?.journal.length ?? 0);
    return stories > 0 ? `阿苔回家啦，带回 ${stories} 个小故事（旅行 +2 繁荣）` : "阿苔回家啦。下次多走一会儿，就能带回小故事";
  });
  const undoBuild = () => state && mutate("/loop/child/world/undo", { revision: state.revision }, () => "拆掉了刚才的建造，建造点已退回");

  // 自主选择：顺序与延后由孩子决定，只改呈现，不改任务本身。
  const arrange = async (transform: (actions: HomeAction[]) => { order: string[]; deferred: string[] }) => {
    if (busyRef.current || !stateRef.current) return;
    busyRef.current = true; setBusy(true);
    try {
      await api("/loop/child/plan", { method: "POST", body: JSON.stringify(transform(stateRef.current.today.actions)) });
      setState(await api<HomeState>("/loop/child/world")); setError(null);
    } catch (cause) {
      setNotice({ tone: "info", text: cause instanceof Error ? cause.message : "这一步没有成功，再试一次吧" });
    } finally { busyRef.current = false; setBusy(false); }
  };
  const moveFirst = (action: HomeAction) => arrange(current => ({
    order: [action.id, ...current.filter(item => item.id !== action.id).map(item => item.id)],
    deferred: current.filter(item => item.deferred && item.id !== action.id).map(item => item.id),
  }));
  const toggleDefer = (action: HomeAction) => arrange(current => ({
    order: current.map(item => item.id),
    deferred: action.deferred
      ? current.filter(item => item.deferred && item.id !== action.id).map(item => item.id)
      : [...current.filter(item => item.deferred).map(item => item.id), action.id],
  }));

  if (loading) return <Text tone="secondary">正在打开你的小世界…</Text>;
  if (!state) return <Alert severity="error" title="小世界暂时没有加载出来">{error}</Alert>;
  const away = state.away;
  const awaySeconds = away ? Math.max(0, Math.floor((tick - new Date(away.started_at).getTime()) / 1000)) : 0;
  const storyCount = STORY_STEPS.filter(step => awaySeconds >= step).length;
  const focused = hovered ? hovered.tile : selected ? state.world.tiles.find(t => `${t.x},${t.y}` === selected) : undefined;
  const actions = state.today.actions;
  const doneCount = actions.filter(action => action.done).length;
  const progress = state.next_level_at ? Math.min(100, Math.round(state.prosperity / state.next_level_at * 100)) : 100;

  return <Stack gap="m">
    {notice ? <Alert severity={notice.tone} title={notice.text} /> : error ? <Alert severity="warning" title={error} /> : null}
    <div className="ew-home-panels">
      <Card><CardHeader><Inline gap="s"><Text as="h2" variant="heading-xs">今日护眼任务</Text><Badge size="s" tone={doneCount === actions.length && actions.length > 0 ? "positive" : "neutral"}>{doneCount} / {actions.length}</Badge></Inline></CardHeader><CardContent><Stack gap="s">
        <Text variant="text-xs" tone="tertiary">完成一项 +{state.task_reward} 建造点，每天最多 {state.daily_cap} 点。先做哪个、要不要晚点做，都由你决定。</Text>
        {actions.length ? actions.map((action, index) => <div key={action.id} className="ew-task-row">
          <span className="ew-task-text"><Text as="span" variant="text-s" weight={action.done ? undefined : "semibold"}>{action.text}</Text><Badge size="s" tone={action.origin === "doctor" ? "info" : "neutral"}>{ORIGIN_LABEL[action.origin]}</Badge>{action.deferred && !action.done ? <Badge size="s" tone="neutral">晚点做</Badge> : null}</span>
          {action.done ? <Badge size="s" tone="positive">已完成</Badge> : <Inline gap="xs">
            <Button size="sm" variant="quiet" iconOnly label={`为什么要做「${action.text}」`} icon={<Icon name="question" size="s" />} onClick={() => openKnowledgeForTask(action.text)} />
            {!action.deferred && index > 0 ? <Button size="sm" variant="quiet" iconOnly label={`先做「${action.text}」`} icon={<Icon name="arrow-up" size="s" />} disabled={busy} onClick={() => void moveFirst(action)} /> : null}
            <Button size="sm" variant="quiet" disabled={busy} onClick={() => void toggleDefer(action)}>{action.deferred ? "重新想做" : "晚点"}</Button>
            <Button size="sm" variant="secondary" disabled={busy} icon={<Icon name="check" size="s" />} onClick={() => void completeTask(action)}>做到了</Button>
          </Inline>}
        </div>) : <Text variant="text-s" tone="secondary">今天还没有安排任务，休息一下也很好。</Text>}
      </Stack></CardContent></Card>
      <FeelingsCard feelings={state.today.feelings_today} onExpressed={() => void refresh()} />
      <Card><CardHeader><Inline gap="s"><Text as="h2" variant="heading-xs">阿苔的旅行</Text><Badge size="s" tone="neutral">日志 {state.journal.length}</Badge></Inline></CardHeader><CardContent><Stack gap="s">
        {away ? <div className="ew-journey"><CharacterSprite walking scale={2} /><Stack gap="xs">
          <Text variant="text-s" weight="semibold">阿苔正在{DESTINATIONS[away.destination]}旅行 · 已经 {Math.floor(awaySeconds / 60)} 分 {awaySeconds % 60} 秒</Text>
          <Text variant="text-xs" tone="tertiary">已积累 {storyCount} / 3 个小故事（满 1、5、15 分钟各一个）。这段时间你也让眼睛休息一下吧。</Text>
          <Inline gap="s"><Button size="sm" disabled={busy} onClick={() => void returnHome()}>接阿苔回家</Button></Inline>
        </Stack></div> : <div className="ew-journey"><CharacterSprite scale={2} /><Stack gap="xs">
          <Text variant="text-xs" tone="tertiary">要放下屏幕休息时，让阿苔替你出门走走。走得越久，带回的小故事越多，每次旅行 +2 繁荣。</Text>
          <Inline gap="s"><Select label="旅行目的地" size="sm" value={destination} onChange={event => setDestination(event.target.value as Destination)} options={Object.entries(DESTINATIONS).map(([value, label]) => ({ value, label: `去${label}` }))} /><Button size="sm" disabled={busy} icon={<Icon name="sun" size="s" />} onClick={() => void startJourney()}>出发旅行</Button></Inline>
        </Stack></div>}
        {state.journal.length ? <Stack gap="s">{state.journal.slice(0, 3).map(entry => <div key={entry.id} className="ew-journal-entry">
          <Inline gap="s"><Text as="span" variant="text-s" weight="semibold">{entry.title}</Text><Text as="span" variant="text-xs" tone="tertiary">{DESTINATIONS[entry.destination]} · {new Date(entry.at).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</Text></Inline>
          <Text as="p" variant="text-xs" tone="secondary">{entry.text}</Text>
        </div>)}</Stack> : null}
      </Stack></CardContent></Card>
      <WeeklyReviewCard />
    </div>
    <div className="ew-scene-layout"><div className="ew-scene-main">
      <div className="ew-scene-toolbar"><SegmentedControl label="家园操作" size="sm" value={mode} onChange={value => { setMode(value); if (value === "walk") setZoom(2.6); setReset(r => r + 1); }} options={[{ value: "view", label: "参观", icon: <Icon name="eye" size="s" /> }, { value: "build", label: "建造", icon: <Icon name="plus" size="s" /> }, { value: "walk", label: "散步", icon: <Icon name="user" size="s" /> }]} />
        <Inline gap="s"><Button variant="quiet" size="sm" icon={<Icon name="arrows-clockwise" size="s" />} onClick={() => setRotation(value => (value + 1) % 4)}>旋转 {rotation * 90}°</Button><Button variant="quiet" size="sm" disabled={busy || !state.can_undo} icon={<Icon name="arrow-left" size="s" />} onClick={undoBuild}>拆掉重来</Button></Inline>
      </div>
      <div className="ew-world-stage ew-world-stage--home"><WorldCanvas regions={regions} activeId="home" onRegionSelect={() => {}} zoom={zoom} onZoom={setZoom} rotation={rotation} lightDirection={light} grid={mode === "build"} vegetation viewMode="pixel" rawMax={144} selected={selected} onSelect={chooseTile} painting={false} walking={mode === "walk"} resetToken={reset} onHover={setHovered} />
        <div className="ew-map-caption"><Inline gap="xs"><Badge size="s" tone="info">Lv{state.level} · {state.level_name}</Badge><Badge size="s" tone="neutral">建造点 {state.balance}</Badge></Inline></div>
        <div className="ew-zoom-controls"><Button variant="quiet" size="sm" iconOnly label="缩小家园" icon={<Icon name="minus" size="s" />} disabled={zoom <= .5} onClick={() => setZoom(z => Math.max(.5, z - .25))} /><Text variant="text-xs" tone="secondary">{Math.round(zoom * 100)}%</Text><Button variant="quiet" size="sm" iconOnly label="放大家园" icon={<Icon name="plus" size="s" />} disabled={zoom >= 6} onClick={() => setZoom(z => Math.min(6, z + .25))} /><Button variant="quiet" size="sm" onClick={() => { setZoom(1.8); setReset(r => r + 1); }}>复位</Button></div>
      </div>
      <div className="ew-scene-status"><Text variant="text-xs" tone="secondary">{mode === "build" ? away ? "阿苔还在旅行，接它回家后再建造" : catalogItem ? `${catalogItem.name} · 点击地块放置（${catalogItem.cost} 点）` : "先在右边的建造清单里选一样东西" : mode === "walk" ? "点击地面寻路 · WASD 移动" : "拖动平移 · 滚轮缩放 · 点击查看地块"}</Text><Text variant="text-xs" tone="tertiary">{focused ? `${TERRAIN_INFO[focused.kind].name} · ${focused.x + 1}, ${focused.y + 1}` : `${state.world.size} × ${state.world.size} 地块`}</Text></div>
    </div><aside className="ew-scene-sidebar ew-scene-sidebar--home">
      <Card><CardHeader><Text as="h2" variant="heading-xs">家园进度</Text></CardHeader><CardContent><Stack gap="s">
        <Inline gap="s"><Badge size="s" tone="info">Lv{state.level} · {state.level_name}</Badge><Text variant="text-xs" tone="secondary">繁荣 {state.prosperity}{state.next_level_at ? ` / ${state.next_level_at}` : " · 已满级"}</Text></Inline>
        <div className="ew-progress" role="img" aria-label={`繁荣进度 ${progress}%`}><span style={{ width: `${progress}%` }} /></div>
        <div className="ew-stat-grid"><div><Text variant="text-xs" tone="tertiary">建造点</Text><Text weight="semibold">{state.balance}</Text></div><div><Text variant="text-xs" tone="tertiary">今日获得</Text><Text weight="semibold">{state.earned_today} / {state.daily_cap}</Text></div><div><Text variant="text-xs" tone="tertiary">建造次数</Text><Text weight="semibold">{state.builds}</Text></div><div><Text variant="text-xs" tone="tertiary">旅行次数</Text><Text weight="semibold">{state.journeys}</Text></div></div>
        <Text variant="text-xs" tone="tertiary">完成护眼任务 +{state.task_reward} 建造点 · 建造 +1 繁荣 · 旅行 +2 繁荣</Text>
      </Stack></CardContent></Card>
      <Card><CardHeader><Inline gap="s"><Text as="h2" variant="heading-xs">建造清单</Text><Badge size="s" tone="neutral">{state.catalog.length}</Badge></Inline></CardHeader><CardContent><Stack gap="s">
        <div className="ew-shop-list">{state.catalog.map(item => {
          const resource = TERRAIN_RESOURCES.find(r => r.id === item.sprite)!;
          const locked = state.level < item.unlock;
          return <button key={item.id} className={`ew-shop-item ${itemId === item.id ? "is-selected" : ""}`} disabled={locked} aria-pressed={itemId === item.id} onClick={() => { setItemId(item.id); setMode("build"); }}>
            <ResourceSprite resource={resource} lightDirection={light} rotation={rotation} />
            <span className="ew-shop-item-body"><Text as="span" variant="text-s" weight="semibold">{item.name}</Text><Text as="span" variant="text-xs" tone="tertiary">{item.group}{locked ? ` · Lv${item.unlock} 解锁` : ""}</Text></span>
            <Badge size="s" tone={locked ? "neutral" : state.balance >= item.cost ? "positive" : "neutral"}>{item.cost} 点</Badge>
          </button>;
        })}</div>
        <Text variant="text-xs" tone="tertiary">选中后点击地图放置；池塘和山坡会自动改变地势，可以随时拆掉重来。</Text>
      </Stack></CardContent></Card>
    </aside></div>
  </Stack>;
}
