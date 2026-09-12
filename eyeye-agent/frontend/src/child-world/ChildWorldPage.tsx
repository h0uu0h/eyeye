import { useRef, useState } from "react";
import { Alert, Badge, Button, Card, CardContent, CardHeader, Field, Icon, Inline, Input, SegmentedControl, Select, Stack, Switch, Tabs, Text } from "@airjelly/react";
import { getChildId } from "../childScope";
import WorldCanvas, { MiniMap } from "./WorldCanvas";
import { ResourceLibrary } from "./ResourceLibrary";
import { CharacterSprite, ResourceSprite } from "./ResourceSprites";
import { readResourceWorkspace, saveResourceWorkspace } from "./resourceWorkspace";
import { WorldHome } from "./WorldHome";
import { generateWorld, paintTile, TERRAIN_INFO, type World } from "./pixel/terrain";
import { TERRAIN_RESOURCES, type TerrainResource } from "./pixel/terrain-resources";
import type { LightDirection } from "./pixel/terrain-renderer";
import { replaceRegion, type RegionHit, type TerrainRegion } from "./pixel/terrain-scene";
import "./child-world.css";

export function ChildWorldPage() {
  const child = useRef(getChildId()).current;
  const [initial] = useState(() => readResourceWorkspace(child));
  const [regions, setRegions] = useState(initial.regions);
  const latestRegions = useRef(regions);
  const [error, setError] = useState(initial.error);
  const [saved, setSaved] = useState(false);
  const [screen, setScreen] = useState("home");
  const [activeId, setActiveId] = useState(regions[0].id);
  const [allRegions, setAllRegions] = useState(false);
  const [mode, setMode] = useState("view");
  const [brush, setBrush] = useState<TerrainResource>(() => TERRAIN_RESOURCES.find(r => r.id === "B04")!);
  const [zoom, setZoom] = useState(1.5);
  const [rotation, setRotation] = useState(0);
  const light: LightDirection = 0;
  const [grid, setGrid] = useState(false);
  const [vegetation, setVegetation] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<RegionHit | null>(null);
  const [reset, setReset] = useState(0);
  const [seed, setSeed] = useState(String(regions[0].world.seed));
  const [seedError, setSeedError] = useState<string | undefined>();
  const history = useRef<TerrainRegion[][]>([]);
  const [undoCount, setUndoCount] = useState(0);
  const region = regions.find(r => r.id === activeId)!;
  const world = region.world;
  const focused = hovered?.regionId === activeId ? hovered.tile : selected ? world.tiles.find(t => `${t.x},${t.y}` === selected) : undefined;

  function save(next: TerrainRegion[]) {
    const result = saveResourceWorkspace(child, next);
    setError(result); setSaved(!result);
  }
  function applyWorld(next: World, id = activeId) {
    const current = latestRegions.current;
    if (next === current.find(r => r.id === id)?.world) return;
    history.current = [...history.current.slice(-39), current];
    const updated = replaceRegion(current, id, next);
    latestRegions.current = updated; setRegions(updated); setUndoCount(history.current.length); save(updated);
  }
  function undo() {
    const previous = history.current.pop();
    if (!previous) return;
    latestRegions.current = previous; setRegions(previous); setUndoCount(history.current.length);
    setSeed(String(previous.find(r => r.id === activeId)!.world.seed)); setSelected(null); save(previous);
  }
  function chooseRegion(id: string) {
    setActiveId(id); setSelected(null); setHovered(null);
    setSeedError(undefined);
    setSeed(String(latestRegions.current.find(r => r.id === id)!.world.seed)); setReset(r => r + 1);
  }
  function chooseTile(hit: RegionHit) {
    if (hit.regionId !== activeId) chooseRegion(hit.regionId);
    setSelected(`${hit.tile.x},${hit.tile.y}`);
    if (mode === "paint") {
      const target = latestRegions.current.find(r => r.id === hit.regionId)!.world;
      applyWorld(paintTile(target, hit.tile.x, hit.tile.y, brush.kind, { variant: brush.variant, road: brush.road, slope: brush.slope }), hit.regionId);
    }
  }
  function useResource(resource: TerrainResource) {
    setBrush(resource); setMode("paint"); setScreen("scene"); setVegetation(true); setReset(r => r + 1);
  }
  function explore() {
    setScreen("scene"); setMode("walk"); setAllRegions(false); setZoom(2.6); setReset(r => r + 1);
  }
  function regenerate() {
    const value = Number(seed);
    if (!/^\d+$/.test(seed) || !Number.isSafeInteger(value) || value > 0xffffffff) { setSeedError("请输入 0 到 4294967295 之间的整数。"); return; }
    setSeedError(undefined);
    applyWorld(generateWorld(value, world.settings)); setSelected(null); setReset(r => r + 1);
  }
  const scene = <div className="ew-scene-layout"><div className="ew-scene-main">
    <div className="ew-scene-toolbar"><SegmentedControl label="场景操作" size="sm" value={mode} onChange={value => { setMode(value); if (value === "walk") { setAllRegions(false); setZoom(2.6); } setReset(r => r + 1); }} options={[{ value: "view", label: "查看", icon: <Icon name="eye" size="s" /> }, { value: "paint", label: "放置", icon: <Icon name="pencil-simple" size="s" /> }, { value: "walk", label: "角色", icon: <Icon name="user" size="s" /> }]} />
      <Inline gap="s"><Button variant="quiet" size="sm" icon={<Icon name="arrows-clockwise" size="s" />} onClick={() => setRotation(value => (value + 1) % 4)}>旋转 {rotation * 90}°</Button><Button variant="quiet" size="sm" disabled={!undoCount} icon={<Icon name="arrow-left" size="s" />} onClick={undo}>撤销</Button></Inline>
    </div>
    <div className="ew-world-stage"><WorldCanvas regions={allRegions ? regions : [region]} activeId={activeId} onRegionSelect={chooseRegion} zoom={zoom} onZoom={setZoom} rotation={rotation} lightDirection={light} grid={grid || mode === "paint"} vegetation={vegetation} viewMode="pixel" rawMax={144} selected={selected} onSelect={chooseTile} painting={mode === "paint"} walking={mode === "walk"} resetToken={reset} onHover={setHovered} />
      <div className="ew-map-caption"><Badge size="s" tone="neutral">{allRegions ? "全部区域" : world.landform ?? "地形预览"}</Badge></div>
      <div className="ew-zoom-controls"><Button variant="quiet" size="sm" iconOnly label="缩小场景" icon={<Icon name="minus" size="s" />} disabled={zoom <= .5} onClick={() => setZoom(z => Math.max(.5, z - .25))} /><Text variant="text-xs" tone="secondary">{Math.round(zoom * 100)}%</Text><Button variant="quiet" size="sm" iconOnly label="放大场景" icon={<Icon name="plus" size="s" />} disabled={zoom >= 6} onClick={() => setZoom(z => Math.min(6, z + .25))} /><Button variant="quiet" size="sm" onClick={() => { setZoom(allRegions ? 1 : 1.5); setReset(r => r + 1); }}>复位</Button></div>
    </div>
    <div className="ew-scene-status"><Text variant="text-xs" tone="secondary">{mode === "paint" ? `${brush.name} · 点击或拖动放置，空格拖动平移` : mode === "walk" ? "点击地面寻路 · WASD 移动" : "拖动平移 · 滚轮缩放 · 方向键选地块，回车确认"}</Text><Text variant="text-xs" tone="tertiary">{focused ? `${TERRAIN_INFO[focused.kind].name} · ${focused.x + 1}, ${focused.y + 1}` : `${world.size} × ${world.size} 地块`}</Text></div>
  </div><aside className="ew-scene-sidebar"><Card><CardHeader><Text as="h2" variant="heading-xs">场景</Text></CardHeader><CardContent><Stack gap="m"><Select label="当前地形区域" size="sm" value={activeId} onChange={event => chooseRegion(event.target.value)} options={regions.map((r, i) => ({ value: r.id, label: `区域 ${i + 1} · ${r.world.landform ?? "地形"}` }))} /><div className="ew-minimap"><MiniMap world={world} selected={selected} /></div><Switch checked={allRegions} disabled={mode === "walk"} label="查看全部区域" onChange={event => { setAllRegions(event.target.checked); setZoom(event.target.checked ? 1.2 : 1.5); setReset(r => r + 1); }} size="sm" /><div className="ew-switches"><Switch checked={grid} onChange={event => setGrid(event.target.checked)} label="地块网格" size="sm" /><Switch checked={vegetation} onChange={event => setVegetation(event.target.checked)} label="显示植被" size="sm" /></div></Stack></CardContent></Card>
    <Card><CardHeader><Inline gap="s"><Text as="h2" variant="heading-xs">{mode === "walk" ? "场景角色" : "当前资源"}</Text><Badge size="s" tone="neutral">{mode === "walk" ? "C01" : brush.id}</Badge></Inline></CardHeader><CardContent><Stack gap="m"><div className="ew-current-resource">{mode === "walk" ? <CharacterSprite /> : <ResourceSprite resource={brush} lightDirection={light} rotation={rotation} />}<div><Text weight="semibold">{mode === "walk" ? "阿苔" : brush.name}</Text><Text as="p" variant="text-xs" tone="tertiary">{mode === "walk" ? "林间旅人" : brush.category === "slope" ? "坡面变体" : brush.category === "terrain" ? "基础地形" : "场景物件"}</Text></div></div><Button variant="secondary" size="sm" icon={<Icon name="squares-four" size="s" />} onClick={() => setScreen("resources")}>打开完整资源图鉴</Button></Stack></CardContent></Card>
    <Card><CardHeader><Text as="h2" variant="heading-xs">地形生成</Text></CardHeader><CardContent><Stack gap="s"><Field label="场景种子" htmlFor="ew-scene-seed" error={seedError}><Input id="ew-scene-seed" label="场景种子" size="sm" value={seed} invalid={!!seedError} onChange={event => { setSeed(event.target.value); setSeedError(undefined); }} /></Field><Button variant="secondary" size="sm" icon={<Icon name="arrows-clockwise" size="s" />} onClick={regenerate}>按种子重建当前区域</Button><Text variant="text-xs" tone="tertiary">相同种子还原相同地形；重建可撤销。</Text></Stack></CardContent></Card>
  </aside></div>;

  return <section className="eyeye-page eyeye-parent-page ew-page">
    <div className="eyeye-page__body ew-page-body">{error ? <Alert severity="warning" title={error}><Button variant="quiet" size="sm" onClick={() => save(latestRegions.current)}>重试保存</Button></Alert> : null}<Tabs label="小世界视图" activeId={screen} onChange={setScreen} variant="line" items={[{ id: "home", label: "我的家园", icon: <Icon name="sun" size="s" />, content: <WorldHome light={light} /> }, { id: "scene", label: "创作沙盒", icon: <Icon name="cube" size="s" />, content: scene }, { id: "resources", label: "资源图鉴", icon: <Icon name="squares-four" size="s" />, badge: <Badge size="s" tone="neutral">{TERRAIN_RESOURCES.length + 1}</Badge>, content: <ResourceLibrary lightDirection={light} onUse={useResource} onExplore={explore} /> }]} />
      <div className="ew-footer"><Text variant="text-xs" tone="tertiary">PixelDump · {TERRAIN_RESOURCES.length} 项地形与物件 · 1 个角色</Text><Text variant="text-xs" tone="tertiary">{error ? "有改动尚未保存" : saved ? "场景已保存" : "场景预览"}</Text></div>
    </div>
  </section>;
}
