import { createRegions, type TerrainRegion } from "./pixel/terrain-scene";
import { TERRAIN_INFO, type World } from "./pixel/terrain";

const storageKey = (child: number) => `eyeye-pixel-resources-v1:${child}`;
function validWorld(value: unknown): value is World {
  if (!value || typeof value !== "object") return false;
  const w = value as World;
  return w.size === 18 && Number.isFinite(w.seed) && !!w.settings &&
    [w.settings.water, w.settings.forest, w.settings.elevation].every(Number.isFinite) &&
    Array.isArray(w.tiles) && w.tiles.length === w.size ** 2 &&
    new Set(w.tiles.map(t => `${t.x},${t.y}`)).size === w.tiles.length &&
    w.tiles.every(t => Number.isInteger(t.x) && Number.isInteger(t.y) && t.x >= 0 && t.y >= 0 && t.x < w.size && t.y < w.size && Object.hasOwn(TERRAIN_INFO, t.kind) && Number.isFinite(t.variant) && typeof t.road === "boolean") &&
    Array.isArray(w.heights) && w.heights.length === w.size + 1 &&
    w.heights.every(row => Array.isArray(row) && row.length === w.size + 1 && row.every(h => Number.isFinite(h) && h >= 0 && h <= 100));
}
export function readResourceWorkspace(child: number): { regions: TerrainRegion[]; error: string | null } {
  try {
    const value = window.localStorage.getItem(storageKey(child));
    if (!value) return { regions: createRegions(), error: null };
    const data = JSON.parse(value) as { version: number; regions: TerrainRegion[] };
    if (data.version !== 1 || !Array.isArray(data.regions) || data.regions.length !== 4 ||
      data.regions.some((r, i) => r.id !== `region-${i + 1}` || !Number.isInteger(r.column) || !Number.isInteger(r.row) || r.column < 0 || r.column > 1 || r.row < 0 || r.row > 1 || !validWorld(r.world)) ||
      new Set(data.regions.map(r => `${r.column},${r.row}`)).size !== 4) throw new Error("invalid snapshot");
    return { regions: data.regions, error: null };
  } catch { return { regions: createRegions(), error: "上次场景未能读取，已打开初始预览。继续编辑后会保存新的场景。" }; }
}
export function saveResourceWorkspace(child: number, regions: TerrainRegion[]): string | null {
  try { window.localStorage.setItem(storageKey(child), JSON.stringify({ version: 1, regions })); return null; }
  catch { return "这次改动暂时没有保存。请保留页面，释放存储空间后重试保存。"; }
}
