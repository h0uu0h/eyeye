import { isWater, tileMetrics, type Tile, type World } from './terrain';

export type Position = { x: number; y: number };
export type Facing = 'north' | 'south' | 'east' | 'west';
export type Explorer = Position & {
  facing: Facing;
  distance: number;
  moving: boolean;
};
const RADIUS = 0.1;
const terrainCache = new WeakMap<
  World,
  Map<string, { tile: Tile; slope: number }>
>();
const key = (x: number, y: number) => `${Math.floor(x)},${Math.floor(y)}`;
function terrain(world: World) {
  let map = terrainCache.get(world);
  if (!map) {
    map = new Map(
      world.tiles.map((tile) => [
        key(tile.x, tile.y),
        { tile, slope: tileMetrics(world, tile).slope },
      ]),
    );
    terrainCache.set(world, map);
  }
  return map;
}
export function explorerTile(world: World, position: Position) {
  return terrain(world).get(key(position.x, position.y))?.tile;
}
// The same V0–V2 triangles used by the terrain rasterizer, not an average
// tile height: feet stay on the surface while crossing each sloped tile.
export function groundHeight(world: World, { x, y }: Position) {
  const tile = explorerTile(world, { x, y });
  if (!tile || isWater(tile.kind)) return 0;
  const u = x - tile.x,
    v = y - tile.y;
  const a = world.heights[tile.x][tile.y],
    b = world.heights[tile.x + 1][tile.y];
  const c = world.heights[tile.x + 1][tile.y + 1],
    d = world.heights[tile.x][tile.y + 1];
  return u >= v ? a + u * (b - a) + v * (c - b) : a + u * (c - d) + v * (d - a);
}
function pointBlock(world: World, { x, y }: Position): string | null {
  const cell = terrain(world).get(key(x, y));
  if (!cell || x < 0 || y < 0 || x >= world.size || y >= world.size)
    return '已到区域边缘';
  if (cell.tile.kind === 'water' && !cell.tile.road)
    return '深水无法通行，试试绕路或走桥';
  if (cell.slope > 42) return '坡面太陡，换条缓一些的路';
  if (
    cell.tile.kind === 'village' &&
    Math.abs(x - cell.tile.x - 0.5) < 0.34 &&
    Math.abs(y - cell.tile.y - 0.5) < 0.34
  )
    return '房屋挡住了去路';
  return null;
}
export function walkBlock(world: World, position: Position): string | null {
  for (const [dx, dy] of [
    [0, 0],
    [-RADIUS, -RADIUS],
    [RADIUS, -RADIUS],
    [RADIUS, RADIUS],
    [-RADIUS, RADIUS],
  ]) {
    const reason = pointBlock(world, {
      x: position.x + dx,
      y: position.y + dy,
    });
    if (reason) return reason;
  }
  return null;
}
export function canWalkSegment(world: World, from: Position, to: Position) {
  const steps = Math.max(
    1,
    Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / 0.07),
  );
  let previous = groundHeight(world, from);
  for (let i = 1; i <= steps; i++) {
    const point = {
      x: from.x + ((to.x - from.x) * i) / steps,
      y: from.y + ((to.y - from.y) * i) / steps,
    };
    const height = groundHeight(world, point);
    if (walkBlock(world, point) || Math.abs(height - previous) > 0.25)
      return false;
    previous = height;
  }
  return true;
}
const neighbors = (p: Position) =>
  [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ].map(([dx, dy]) => ({ x: p.x + dx, y: p.y + dy }));
export function spawnExplorer(world: World): Explorer | null {
  // Pick the largest connected walkable area, so the first spawn is never a
  // random, isolated rock surrounded by water.
  const available = new Map(
    world.tiles
      .map((tile) => ({ x: tile.x + 0.5, y: tile.y + 0.5 }))
      .filter((p) => !walkBlock(world, p))
      .map((p) => [key(p.x, p.y), p]),
  );
  let largest: Position[] = [];
  while (available.size) {
    const start = available.values().next().value!;
    const group = [start];
    available.delete(key(start.x, start.y));
    for (let i = 0; i < group.length; i++)
      for (const next of neighbors(group[i])) {
        const id = key(next.x, next.y);
        if (available.has(id) && canWalkSegment(world, group[i], next)) {
          available.delete(id);
          group.push(next);
        }
      }
    if (group.length > largest.length) largest = group;
  }
  const score = (p: Position) =>
    Math.hypot(p.x - world.size / 2, p.y - world.size / 2) +
    (explorerTile(world, p)?.kind === 'forest' ? 5 : 0);
  const point = largest.sort((a, b) => score(a) - score(b))[0];
  return point
    ? { ...point, facing: 'south', distance: 0, moving: false }
    : null;
}
export function findWalkPath(
  world: World,
  from: Position,
  destination: Position,
): Position[] | null {
  const goal = {
    x: Math.floor(destination.x) + 0.5,
    y: Math.floor(destination.y) + 0.5,
  };
  if (walkBlock(world, goal)) return null;
  const startKey = key(from.x, from.y),
    goalKey = key(goal.x, goal.y);
  if (startKey === goalKey)
    return canWalkSegment(world, from, goal) ? [goal] : null;
  const queue = [from],
    previous = new Map<string, string | null>([[startKey, null]]);
  for (let i = 0; i < queue.length; i++) {
    const at = queue[i];
    const center = { x: Math.floor(at.x) + 0.5, y: Math.floor(at.y) + 0.5 };
    for (const next of neighbors(center)) {
      const id = key(next.x, next.y);
      if (previous.has(id) || !canWalkSegment(world, at, next)) continue;
      previous.set(id, key(at.x, at.y));
      if (id === goalKey) {
        const path: Position[] = [];
        let cursor = id;
        while (cursor !== startKey) {
          const [x, y] = cursor.split(',').map(Number);
          path.unshift({ x: x + 0.5, y: y + 0.5 });
          cursor = previous.get(cursor)!;
        }
        return path;
      }
      queue.push(next);
    }
  }
  return null;
}
export function screenDirection(
  dx: number,
  dy: number,
  rotation: number,
): Position {
  let x = dx + dy,
    y = dy - dx;
  for (let i = 0; i < rotation; i++) [x, y] = [y, -x];
  const length = Math.hypot(x, y) || 1;
  return { x: x / length, y: y / length };
}
export function movementFacing(direction: Position, rotation: number): Facing {
  let { x, y } = direction;
  for (let i = 0; i < rotation; i++) [x, y] = [-y, x];
  const sx = x - y,
    sy = (x + y) / 2;
  return Math.abs(sx) > Math.abs(sy) * 1.5
    ? sx > 0
      ? 'east'
      : 'west'
    : sy > 0
      ? 'south'
      : 'north';
}
export function advanceExplorer(
  world: World,
  explorer: Explorer,
  direction: Position,
  seconds: number,
  running = false,
  rotation = 0,
) {
  const tile = explorerTile(world, explorer);
  const speed = tile?.road
    ? 1
    : tile?.kind === 'marsh'
      ? 0.5
      : tile?.kind === 'shallow'
        ? 0.55
        : tile?.kind === 'forest' || tile?.kind === 'snow'
          ? 0.7
          : tile?.kind === 'sand'
            ? 0.8
            : 1;
  const length = Math.hypot(direction.x, direction.y);
  if (!length || seconds <= 0)
    return { explorer: { ...explorer, moving: false }, blocked: null };
  const distance =
    Math.min(0.05, Math.max(0, seconds)) * (running ? 3.3 : 2) * speed;
  const steps = Math.max(1, Math.ceil(distance / 0.06));
  const dx = ((direction.x / length) * distance) / steps,
    dy = ((direction.y / length) * distance) / steps;
  let point: Position = explorer,
    blocked: string | null = null,
    travelled = 0;
  for (let i = 0; i < steps; i++) {
    const target = { x: point.x + dx, y: point.y + dy };
    const options = [
      target,
      { x: target.x, y: point.y },
      { x: point.x, y: target.y },
    ];
    const next = options.find(
      (p) =>
        Math.hypot(p.x - point.x, p.y - point.y) > 0.0001 &&
        canWalkSegment(world, point, p),
    );
    if (!next) {
      blocked = walkBlock(world, target) ?? '前方高差太大，换条路试试';
      break;
    }
    travelled += Math.hypot(next.x - point.x, next.y - point.y);
    point = next;
  }
  return {
    explorer: {
      ...explorer,
      ...point,
      facing: movementFacing(direction, rotation),
      distance: explorer.distance + travelled,
      moving: travelled > 0.0001,
    },
    blocked,
  };
}
