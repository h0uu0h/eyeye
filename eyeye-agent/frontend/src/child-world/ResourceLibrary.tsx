import { useMemo, useState } from "react";
import { Badge, Button, Card, CardContent, CardHeader, EmptyState, Icon, Inline, Pagination, SearchField, SegmentedControl, Stack, Text } from "@airjelly/react";
import { TERRAIN_RESOURCES, type TerrainResource } from "./pixel/terrain-resources";
import { TERRAIN_PALETTES, type LightDirection } from "./pixel/terrain-renderer";
import type { Facing } from "./pixel/explorer";
import { CharacterSprite, ResourceSprite } from "./ResourceSprites";

export const RESOURCE_CATEGORIES = [
  { value: "all", label: `全部 · ${TERRAIN_RESOURCES.length + 1}` },
  { value: "terrain", label: `基础地形 · ${TERRAIN_RESOURCES.filter(r => r.category === "terrain").length}` },
  { value: "slope", label: `坡面 · ${TERRAIN_RESOURCES.filter(r => r.category === "slope").length}` },
  { value: "object", label: `物件 · ${TERRAIN_RESOURCES.filter(r => r.category === "object").length}` },
  { value: "character", label: "角色 · 1" },
];
const CATEGORY_NAME = { terrain: "基础地形", slope: "坡面变体", object: "场景物件" };
export function ResourceLibrary({ lightDirection, onUse, onExplore }: {
  lightDirection: LightDirection; onUse: (resource: TerrainResource) => void; onExplore: () => void;
}) {
  const [category, setCategory] = useState("all");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState(TERRAIN_RESOURCES[0].id);
  const [rotation, setRotation] = useState(0);
  const [walking, setWalking] = useState(false);
  const resource = TERRAIN_RESOURCES.find(r => r.id === selected);
  const character = selected === "C01";
  const facing = (["south", "west", "north", "east"] as Facing[])[rotation];
  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    const items = TERRAIN_RESOURCES.filter(r => (category === "all" || category === r.category) && `${r.id} ${r.name} ${r.description}`.toLocaleLowerCase().includes(needle)).map(r => r.id);
    if ((category === "all" || category === "character") && "c01 阿苔 角色 林间旅人 青绿兜帽 橙色围巾".includes(needle)) items.push("C01");
    return items;
  }, [category, query]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / 12));
  const current = Math.min(page, pageCount);
  return <div className="ew-library"><div className="ew-library-main">
    <div className="ew-library-filter"><div className="ew-search"><SearchField label="搜索游戏资源" placeholder="搜索名称或编号" value={query} onValueChange={value => { setQuery(value); setPage(1); }} /></div><Text variant="text-s" tone="tertiary">{filtered.length} 项资源</Text></div>
    <div className="ew-category-scroll"><SegmentedControl label="资源分类" size="sm" value={category} onChange={value => { setCategory(value); setPage(1); const first = TERRAIN_RESOURCES.find(r => value === "all" || r.category === value); setSelected(value === "character" ? "C01" : first?.id ?? "B04"); setRotation(0); }} options={RESOURCE_CATEGORIES} /></div>
    {filtered.length ? <div className="ew-resource-grid">{filtered.slice((current - 1) * 12, current * 12).map(id => {
      const item = TERRAIN_RESOURCES.find(r => r.id === id);
      return <button key={id} className={`ew-resource-card ${selected === id ? "is-selected" : ""}`} aria-pressed={selected === id} aria-label={`查看${item?.name ?? "阿苔"} ${id}`} onClick={() => { setSelected(id); setRotation(0); setWalking(false); }}>
        <span className="ew-resource-card-top"><Text as="span" variant="text-xs" tone="tertiary">{id}</Text>{selected === id ? <Icon name="check" size="s" /> : null}</span>
        <span className="ew-resource-card-art">{item ? <ResourceSprite resource={item} lightDirection={lightDirection} /> : <CharacterSprite scale={4} />}</span>
        <Text as="span" variant="text-s" weight="semibold">{item?.name ?? "阿苔"}</Text>
        <Text as="span" variant="text-xs" tone="tertiary">{item ? CATEGORY_NAME[item.category] : "角色 · 四向动画"}</Text>
      </button>;
    })}</div> : <EmptyState icon="magnifying-glass" title="没有找到这个资源" description="可以试试「木屋」「松树」，或资源编号。" actions={<Button variant="secondary" size="sm" onClick={() => { setQuery(""); setCategory("all"); }}>查看全部资源</Button>} />}
    {filtered.length > 12 ? <div className="ew-pagination"><Text variant="text-xs" tone="tertiary">第 {current} / {pageCount} 页</Text><Pagination label="资源图鉴分页" page={current} count={pageCount} onPageChange={setPage} size="sm" /></div> : null}
  </div><aside className="ew-resource-detail"><Card><CardHeader><Inline gap="s"><Text as="h2" variant="heading-xs">{resource?.name ?? "阿苔"}</Text><Badge size="s" tone="neutral">{selected}</Badge></Inline></CardHeader><CardContent><Stack gap="m">
    <div className="ew-detail-art">{resource ? <ResourceSprite resource={resource} rotation={rotation} lightDirection={lightDirection} scale={3} /> : <CharacterSprite facing={facing} walking={walking} scale={6} />}</div>
    <SegmentedControl label="资源预览方向" size="sm" fullWidth value={String(rotation)} onChange={value => setRotation(Number(value))} options={[{ value: "0", label: character ? "正面" : "0°" }, { value: "1", label: character ? "左侧" : "90°" }, { value: "2", label: character ? "背面" : "180°" }, { value: "3", label: character ? "右侧" : "270°" }]} />
    <Text variant="text-s" tone="secondary">{resource?.description ?? "青绿兜帽、橙色围巾的林间旅人。包含四个朝向、站立姿态和八帧行走动画。"}</Text>
    {resource ? <><div className="ew-resource-properties"><Text variant="text-xs" tone="tertiary">类型</Text><Text variant="text-s">{CATEGORY_NAME[resource.category]}</Text><Text variant="text-xs" tone="tertiary">尺寸</Text><Text variant="text-s">原始 64 × 64</Text></div><div className="ew-palette" aria-label="资源配色">{TERRAIN_PALETTES[resource.kind].map(color => <span key={color} style={{ background: color }} title={color} />)}</div>{resource.slope !== undefined ? <Inline gap="s"><Text variant="text-xs" tone="tertiary">顶点高度</Text>{[0, 1, 2, 3].map(bit => <Badge key={bit} size="s" tone="neutral">{(resource.slope! >> bit) & 1}</Badge>)}</Inline> : null}<Button icon={<Icon name="plus" size="s" />} onClick={() => onUse(resource)}>放到场景里</Button></> : <><SegmentedControl label="角色动画" size="sm" value={walking ? "walk" : "idle"} onChange={value => setWalking(value === "walk")} options={[{ value: "idle", label: "站立" }, { value: "walk", label: "行走" }]} /><Button icon={<Icon name="user" size="s" />} onClick={onExplore}>在场景中查看角色</Button></>}
  </Stack></CardContent></Card></aside></div>;
}
