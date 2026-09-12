import {
  generateWorld,
  type Tile,
  type World,
  type WorldSettings,
} from './terrain';
import {
  hitTestNative,
  project,
  rotate,
  worldBounds,
  type Point,
} from './terrain-renderer';

export type TerrainRegion = {
  id: string;
  column: number;
  row: number;
  world: World;
};
export type RegionHit = { regionId: string; tile: Tile };
export type SceneCamera = {
  width: number;
  height: number;
  zoom: number;
  pan: Point;
  rotation: number;
};

// Square shells retain existing positions when more regions are added.
export function appendRegion(
  regions: TerrainRegion[],
  seed: number,
  settings?: WorldSettings,
): TerrainRegion[] {
  let column = 0,
    row = 0;
  search: for (let shell = 0; ; shell++) {
    for (let x = 0; x <= shell; x++)
      for (let y = 0; y <= shell; y++) {
        if (Math.max(x, y) !== shell) continue;
        if (!regions.some((r) => r.column === x && r.row === y)) {
          column = x;
          row = y;
          break search;
        }
      }
  }
  const id = `region-${Math.max(0, ...regions.map((r) => Number(r.id.split('-')[1]))) + 1}`;
  return [
    ...regions,
    { id, column, row, world: generateWorld(seed, settings) },
  ];
}
export function createRegions() {
  return [824016, 271828, 618033, 314159].reduce(
    (regions, seed) => appendRegion(regions, seed),
    [] as TerrainRegion[],
  );
}
export function replaceRegion(
  regions: TerrainRegion[],
  id: string,
  world: World,
) {
  return regions.map((r) => (r.id === id ? { ...r, world } : r));
}
export function regionLabel(region: TerrainRegion) {
  return `${String(Number(region.id.split('-')[1])).padStart(2, '0')} · ${region.world.landform ?? '原野'}`;
}
export function sceneLayout(regions: TerrainRegion[], rotation: number) {
  const stride = Math.max(...regions.map((r) => r.world.size)) + 4;
  const extent =
    (Math.max(...regions.map((r) => Math.max(r.column, r.row))) + 1) * stride -
    4;
  const items = regions
    .map((region) => {
      const global = project(
        ...rotate(
          region.column * stride,
          region.row * stride,
          extent,
          rotation,
        ),
      );
      const local = project(...rotate(0, 0, region.world.size, rotation));
      const origin = { x: global.x - local.x, y: global.y - local.y };
      const b = worldBounds(region.world);
      return {
        region,
        origin,
        bounds: { ...b, x: origin.x + b.x, y: origin.y + b.y },
      };
    })
    .sort((a, b) => a.origin.y - b.origin.y);
  const x = Math.min(...items.map((i) => i.bounds.x)),
    y = Math.min(...items.map((i) => i.bounds.y));
  return {
    items,
    bounds: {
      x,
      y,
      width: Math.max(...items.map((i) => i.bounds.x + i.bounds.width)) - x,
      height: Math.max(...items.map((i) => i.bounds.y + i.bounds.height)) - y,
    },
  };
}
export function sceneTransform(regions: TerrainRegion[], camera: SceneCamera) {
  const { bounds } = sceneLayout(regions, camera.rotation);
  const scale =
    Math.max(
      0.08,
      Math.min(
        (camera.width - 90) / bounds.width,
        (camera.height - 200) / bounds.height,
      ),
    ) * camera.zoom;
  return {
    scale,
    x: camera.width / 2 - (bounds.x + bounds.width / 2) * scale + camera.pan.x,
    y:
      camera.height / 2 -
      (bounds.y + bounds.height / 2) * scale +
      camera.pan.y +
      10,
  };
}
export function hitTestScene(
  regions: TerrainRegion[],
  camera: SceneCamera,
  x: number,
  y: number,
): RegionHit | null {
  const t = sceneTransform(regions, camera);
  const point = { x: (x - t.x) / t.scale, y: (y - t.y) / t.scale };
  for (const item of sceneLayout(regions, camera.rotation).items.reverse()) {
    const b = item.bounds;
    if (
      point.x < b.x ||
      point.x > b.x + b.width ||
      point.y < b.y ||
      point.y > b.y + b.height
    )
      continue;
    const tile = hitTestNative(item.region.world, camera.rotation, {
      x: point.x - item.origin.x,
      y: point.y - item.origin.y,
    });
    if (tile) return { regionId: item.region.id, tile };
  }
  return null;
}
