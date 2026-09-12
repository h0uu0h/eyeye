export type TerrainKind =
  | 'grass'
  | 'forest'
  | 'hill'
  | 'water'
  | 'village'
  | 'field'
  | 'sand'
  | 'shallow'
  | 'marsh'
  | 'rock'
  | 'snow'
  | 'wasteland';
export type Tile = {
  x: number;
  y: number;
  kind: TerrainKind;
  variant: number;
  road: boolean;
};
// Shared by seeded settlements, the renderer and the resource brushes.
export const VILLAGE_BUILDINGS = [
  { name: '河谷民居', description: '白灰墙、暖褐瓦顶，门前有石阶与花箱。' },
  { name: '高顶民居', description: '陡峭的灰蓝屋顶、木构山墙与细长烟囱。' },
  { name: '茅草农舍', description: '低矮的金黄茅草顶，篱笆旁堆放着干草。' },
  { name: '林间木屋', description: '原木外墙、苔绿屋顶，屋旁码着木柴。' },
  { name: '红瓦楼房', description: '两层浅色墙面与红瓦屋顶，窗下点缀花箱。' },
  { name: '连排民居', description: '一高一低的两间小屋，共用门前的石子路。' },
  { name: '乡间粮仓', description: '宽阔木门与交叉支架，仓外放着谷袋。' },
  { name: '集市棚', description: '条纹布篷下摆着蔬果摊，旁边堆着木箱。' },
] as const;
export function villageBuildingIndex(variant: number) {
  return Math.max(
    0,
    Math.min(
      VILLAGE_BUILDINGS.length - 1,
      Math.floor(variant * VILLAGE_BUILDINGS.length),
    ),
  );
}
export type WorldSettings = {
  elevation: number;
  forest: number;
  water: number;
};
export type World = {
  size: number;
  seed: number;
  settings: WorldSettings;
  tiles: Tile[];
  heights: number[][];
  landform?: string;
};
export const DEFAULT_SETTINGS: WorldSettings = {
  elevation: 65,
  forest: 48,
  water: 35,
};
export const TERRAIN_INFO: Record<
  TerrainKind,
  { name: string; color: string; description: string; cost: string }
> = {
  grass: {
    name: '草地',
    color: '#86bd69',
    description: '开阔的平原，适合建设与行军。',
    cost: '1',
  },
  forest: {
    name: '森林',
    color: '#287b49',
    description: '茂密的针叶林，可提供木材与掩护。',
    cost: '2',
  },
  hill: {
    name: '丘陵',
    color: '#bad18b',
    description: '起伏的高地，拥有更开阔的视野。',
    cost: '3',
  },
  water: {
    name: '水域',
    color: '#649fa5',
    description: '清澈的河流与湖泊，需要水上通行。',
    cost: '—',
  },
  village: {
    name: '村落',
    color: '#d5b68a',
    description: '山林间的小小聚落，旅程由此开始。',
    cost: '1',
  },
  field: {
    name: '农田',
    color: '#c6cc71',
    description: '整齐的作物田垄，可供后续粮食生产。',
    cost: '1',
  },
  sand: {
    name: '沙地',
    color: '#c8b478',
    description: '细沙堆积的岸滩，夹杂风吹出的浅色沙纹。',
    cost: '2',
  },
  shallow: {
    name: '浅滩',
    color: '#8cbcac',
    description: '水底可见的浅滩，连接河岸与深水。',
    cost: '2',
  },
  marsh: {
    name: '湿地',
    color: '#73895b',
    description: '芦苇和水洼交错的低地，行进缓慢。',
    cost: '3',
  },
  rock: {
    name: '岩地',
    color: '#8c978a',
    description: '裸露的灰色岩层与碎石地面。',
    cost: '3',
  },
  snow: {
    name: '雪地',
    color: '#dce8da',
    description: '山顶的积雪，背光面呈冷色。',
    cost: '3',
  },
  wasteland: {
    name: '荒地',
    color: '#a59269',
    description: '干燥而稀疏的土地，零星长着枯草。',
    cost: '2',
  },
};
export function isWater(kind: TerrainKind) {
  return kind === 'water' || kind === 'shallow';
}
export function randomAt(x: number, y: number, seed: number) {
  let n =
    Math.imul(x + 101, 374761393) +
    Math.imul(y + 97, 668265263) +
    Math.imul(seed, 1274126177);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
// A height unit is 12 metres; a tile spans 24 metres on each ground axis.
export const HEIGHT_METERS = 12;
export const TILE_METERS = 24;

function seededRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function noise(x: number, y: number, seed: number) {
  const ix = Math.floor(x),
    iy = Math.floor(y);
  const smooth = (t: number) => t * t * (3 - 2 * t);
  const u = smooth(x - ix),
    v = smooth(y - iy);
  const mix = (a: number, b: number, t: number) => a + (b - a) * t;
  return mix(
    mix(randomAt(ix, iy, seed), randomAt(ix + 1, iy, seed), u),
    mix(randomAt(ix, iy + 1, seed), randomAt(ix + 1, iy + 1, seed), u),
    v,
  );
}
export function generateWorld(
  seed = 824016,
  settings = DEFAULT_SETTINGS,
  size = 18,
): World {
  const rng = seededRandom(seed);
  const profile = Math.floor(rng() * 4);
  const landform = ['群山', '丘陵', '湖盆', '河谷'][profile];
  const peaks = Array.from({ length: 2 + Math.floor(rng() * 4) }, () => ({
    x: size * (0.1 + rng() * 0.8),
    y: size * (0.1 + rng() * 0.8),
    radius: size * (0.13 + rng() * 0.18),
    height:
      (2.5 + rng() * 4) * (profile === 0 ? 1.25 : profile === 1 ? 0.7 : 1),
  }));
  const angle = rng() * Math.PI * 2,
    phase = rng() * Math.PI * 2;
  const offset = (rng() - 0.5) * size * 0.55;
  const bend = size * (0.07 + rng() * 0.13);
  const frequency = 0.2 + rng() * 0.25;
  const lake = {
    x: size * (0.2 + rng() * 0.6),
    y: size * (0.2 + rng() * 0.6),
    rx: size * (0.09 + rng() * 0.12),
    ry: size * (0.09 + rng() * 0.13),
  };
  const riverDistance = (x: number, y: number) => {
    const dx = x - size / 2,
      dy = y - size / 2;
    const along = dx * Math.cos(angle) + dy * Math.sin(angle);
    const across = -dx * Math.sin(angle) + dy * Math.cos(angle);
    return Math.abs(
      across - offset - Math.sin(along * frequency + phase) * bend,
    );
  };
  const wet = settings.water / 100;
  const waterCells = new Set<string>();
  for (let x = 0; x < size; x++)
    for (let y = 0; y < size; y++) {
      const river =
        riverDistance(x + 0.5, y + 0.5) < wet * (profile === 3 ? 3 : 1.7);
      const basin =
        ((x + 0.5 - lake.x) / lake.rx) ** 2 +
        ((y + 0.5 - lake.y) / lake.ry) ** 2;
      if (wet > 0 && (river || basin < wet * (profile === 2 ? 3.8 : 1.3)))
        waterCells.add(`${x},${y}`);
    }
  const heights = Array.from({ length: size + 1 }, (_, x) =>
    Array.from({ length: size + 1 }, (_, y) => {
      let h = peaks.reduce(
        (sum, p) =>
          sum +
          p.height *
            Math.exp(-((x - p.x) ** 2 + (y - p.y) ** 2) / p.radius ** 2),
        0,
      );
      h += (noise(x / 4, y / 4, seed + 71) - 0.5) * 1.6;
      h += (noise(x / 2, y / 2, seed + 313) - 0.5) * 0.6;
      if (wet > 0) h *= Math.min(1, riverDistance(x, y) / (1.5 + wet * 2));
      // Quarter-height steps project to exact two-pixel increments.
      return Math.max(0, Math.round(((h * settings.elevation) / 65) * 4) / 4);
    }),
  );
  // Carve all water before classifying land: neighbouring tiles share vertices.
  for (const key of waterCells) {
    const [x, y] = key.split(',').map(Number);
    for (const [vx, vy] of [
      [x, y],
      [x + 1, y],
      [x + 1, y + 1],
      [x, y + 1],
    ])
      heights[vx][vy] = 0;
  }
  const neighbours = (x: number, y: number) => [
    [x - 1, y],
    [x + 1, y],
    [x, y - 1],
    [x, y + 1],
  ];
  const tiles: Tile[] = [];
  for (let x = 0; x < size; x++)
    for (let y = 0; y < size; y++) {
      const r = randomAt(x, y, seed);
      const h =
        (heights[x][y] +
          heights[x + 1][y] +
          heights[x + 1][y + 1] +
          heights[x][y + 1]) /
        4;
      let kind: TerrainKind = 'grass';
      if (waterCells.has(`${x},${y}`)) {
        const shore = neighbours(x, y).some(
          ([a, b]) =>
            a >= 0 &&
            b >= 0 &&
            a < size &&
            b < size &&
            !waterCells.has(`${a},${b}`),
        );
        kind = shore && r > 0.25 ? 'shallow' : 'water';
      } else if (h > 6.2) kind = 'snow';
      else if (h > 4.2 && r > 0.5) kind = 'rock';
      else if (h > 3.3) kind = 'hill';
      else if (
        h < 1.1 &&
        neighbours(x, y).some(([a, b]) => waterCells.has(`${a},${b}`))
      )
        kind = r > 0.45 ? 'sand' : 'marsh';
      else if (
        r <
        (settings.forest / 100) * (0.5 + noise(x / 5, y / 5, seed + 907))
      )
        kind = 'forest';
      else if (noise(x / 5, y / 5, seed + 1771) > 0.65) kind = 'wasteland';
      tiles.push({ x, y, kind, variant: r, road: false });
    }
  const world: World = {
    size,
    seed,
    settings: { ...settings },
    tiles,
    heights,
    landform,
  };
  // Roads and homes form three different footprints, rotated and mirrored by
  // the seed. Prefer sites that fit the whole village without changing relief.
  const layouts = [
    {
      roads: [
        [-3, 0],
        [-2, 0],
        [-1, 0],
        [0, 0],
        [1, 0],
        [2, 0],
        [3, 0],
      ],
      homes: [
        [-2, -1],
        [0, -1],
        [2, -1],
        [-1, 1],
        [2, 1],
      ],
      fields: [
        [-2, 1],
        [-2, 2],
        [-1, 2],
        [1, -2],
        [2, -2],
      ],
    },
    {
      roads: [
        [-2, 0],
        [-1, 0],
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
        [-1, 1],
        [0, 2],
        [0, 3],
      ],
      homes: [
        [-1, -1],
        [1, -1],
        [-2, 1],
        [2, 1],
      ],
      fields: [
        [-2, -2],
        [-1, -2],
        [2, -1],
        [2, -2],
        [-2, 2],
      ],
    },
    {
      roads: [
        [-3, -1],
        [-2, -1],
        [-1, -1],
        [-1, 0],
        [0, 0],
        [1, 0],
        [1, 1],
        [2, 1],
        [3, 1],
      ],
      homes: [
        [-2, -2],
        [-2, 0],
        [0, -1],
        [0, 1],
        [2, 0],
        [2, 2],
      ],
      fields: [
        [-1, -2],
        [0, -2],
        [-2, 1],
        [-2, 2],
        [-1, 2],
      ],
    },
  ];
  const layout = layouts[Math.floor(rng() * layouts.length)];
  const vertical = rng() > 0.5,
    mirror = rng() > 0.5 ? 1 : -1;
  const at = (centre: Tile, dx: number, dy: number) => {
    const x = centre.x + (vertical ? dy : dx * mirror);
    const y = centre.y + (vertical ? dx * mirror : dy);
    return tiles.find((t) => t.x === x && t.y === y);
  };
  const buildable = (tile: Tile | undefined): tile is Tile =>
    !!tile && !isWater(tile.kind) && tileMetrics(world, tile).slope < 32;
  const candidates = tiles.filter(
    (t) =>
      t.x >= 3 && t.y >= 3 && t.x < size - 3 && t.y < size - 3 && buildable(t),
  );
  const score = (t: Tile) =>
    layout.homes.filter(([dx, dy]) => !buildable(at(t, dx, dy))).length * 6 +
    layout.roads.filter(([dx, dy]) => !buildable(at(t, dx, dy))).length * 2 +
    tileHeight(world, t) +
    tileMetrics(world, t).slope / 25 -
    randomAt(t.x, t.y, seed + 6001) * 3;
  const ranked = candidates.map((tile) => ({ tile, score: score(tile) }));
  ranked.sort((a, b) => a.score - b.score);
  const centre = ranked[0]?.tile;
  if (centre) {
    const put = (dx: number, dy: number, kind: TerrainKind, road = false) => {
      const tile = at(centre, dx, dy);
      if (!buildable(tile)) return;
      tile.kind = kind;
      tile.road = road;
      return tile;
    };
    for (const [dx, dy] of layout.roads) put(dx, dy, 'grass', true);
    const homes = layout.homes.flatMap(([dx, dy]) => {
      const tile = put(dx, dy, 'village');
      return tile ? [tile] : [];
    });
    const firstHome = Math.floor(rng() * 6);
    homes.forEach((tile, i) => {
      // Keep a mix of homes in each village, plus a granary or market at its end.
      const style =
        i === homes.length - 1 && homes.length >= 4
          ? 6 + Math.floor(rng() * 2)
          : (firstHome + i) % 6;
      tile.variant =
        (style + 0.2 + randomAt(tile.x, tile.y, seed + 7001) * 0.6) /
        VILLAGE_BUILDINGS.length;
    });
    for (const [dx, dy] of layout.fields) put(dx, dy, 'field');
  }
  return world;
}

export function tileMetrics(world: World, tile: Tile) {
  const { x, y } = tile;
  const corners = [
    world.heights[x][y],
    world.heights[x + 1][y],
    world.heights[x + 1][y + 1],
    world.heights[x][y + 1],
  ].map((h) => h * HEIGHT_METERS);
  // Two triangles share diagonal 0–2, matching the Raw mesh renderer.
  const [a, b, c, d] = corners;
  const gradients = [Math.hypot(b - a, c - b), Math.hypot(c - d, d - a)];
  const slope =
    (Math.atan(Math.max(...gradients) / TILE_METERS) * 180) / Math.PI;
  return {
    corners,
    average: corners.reduce((sum, h) => sum + h, 0) / 4,
    min: Math.min(...corners),
    max: Math.max(...corners),
    slope,
  };
}
export function tileHeight(world: World, tile: Tile) {
  const { x, y } = tile;
  return (
    (world.heights[x][y] +
      world.heights[x + 1][y] +
      world.heights[x][y + 1] +
      world.heights[x + 1][y + 1]) /
    4
  );
}
export function paintTile(
  world: World,
  x: number,
  y: number,
  kind: TerrainKind,
  options?: { variant?: number; slope?: number; road?: boolean },
): World {
  if (
    !Number.isInteger(x) ||
    !Number.isInteger(y) ||
    x < 0 ||
    y < 0 ||
    x >= world.size ||
    y >= world.size ||
    !Object.hasOwn(TERRAIN_INFO, kind)
  )
    return world;
  const current = world.tiles.find((t) => t.x === x && t.y === y)!;
  if (
    options?.slope === undefined &&
    current.kind === kind &&
    current.variant === (options?.variant ?? current.variant) &&
    current.road === (options?.road ?? false)
  )
    return world;
  const next = {
    ...world,
    tiles: world.tiles.map((t) =>
      t.x === x && t.y === y
        ? {
            ...t,
            kind,
            road: options?.road ?? false,
            variant: options?.variant ?? t.variant,
          }
        : t,
    ),
    heights: world.heights.map((row) => [...row]),
  };
  if (isWater(kind))
    for (const [vx, vy] of [
      [x, y],
      [x + 1, y],
      [x, y + 1],
      [x + 1, y + 1],
    ])
      next.heights[vx][vy] = 0;
  if (kind === 'hill')
    for (const [vx, vy] of [
      [x, y],
      [x + 1, y],
      [x, y + 1],
      [x + 1, y + 1],
    ]) {
      const touchesWater = next.tiles.some(
        (t) =>
          isWater(t.kind) &&
          (t.x === vx || t.x + 1 === vx) &&
          (t.y === vy || t.y + 1 === vy),
      );
      if (!touchesWater)
        next.heights[vx][vy] = Math.max(2, next.heights[vx][vy]);
    }
  if (
    options?.slope !== undefined &&
    Number.isInteger(options.slope) &&
    options.slope >= 0 &&
    options.slope <= 15 &&
    !isWater(kind)
  ) {
    const corners = [
      [x, y],
      [x + 1, y],
      [x + 1, y + 1],
      [x, y + 1],
    ];
    const base = Math.floor(
      Math.min(...corners.map(([vx, vy]) => world.heights[vx][vy])),
    );
    for (const [index, [vx, vy]] of corners.entries()) {
      const touchesWater = next.tiles.some(
        (t) =>
          isWater(t.kind) &&
          (t.x === vx || t.x + 1 === vx) &&
          (t.y === vy || t.y + 1 === vy),
      );
      next.heights[vx][vy] = touchesWater
        ? 0
        : base + ((options.slope >> index) & 1);
    }
  }
  return next;
}
