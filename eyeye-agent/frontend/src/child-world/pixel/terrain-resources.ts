import {
  DEFAULT_SETTINGS,
  TERRAIN_INFO,
  VILLAGE_BUILDINGS,
  type TerrainKind,
  type World,
} from './terrain';
import {
  drawTileGround,
  drawTileObjects,
  type LightDirection,
} from './terrain-renderer';
export type ResourceCategory = 'terrain' | 'slope' | 'object';
export type TerrainResource = {
  id: string;
  name: string;
  category: ResourceCategory;
  kind: TerrainKind;
  variant: number;
  slope?: number;
  road?: boolean;
  description: string;
  isNew?: boolean;
};
const added: TerrainKind[] = [
  'sand',
  'shallow',
  'marsh',
  'rock',
  'snow',
  'wasteland',
];
const slopes = [
  '平地',
  '北角抬升',
  '东角抬升',
  '东北坡',
  '南角抬升',
  '南北脊',
  '东南坡',
  '西角凹地',
  '西角抬升',
  '西北坡',
  '东西脊',
  '南角凹地',
  '西南坡',
  '东角凹地',
  '北角凹地',
  '抬高平地',
];
export const TERRAIN_RESOURCES: TerrainResource[] = [
  ...(Object.keys(TERRAIN_INFO) as TerrainKind[]).map((kind, i) => ({
    id: `T${String(i + 1).padStart(2, '0')}`,
    name: TERRAIN_INFO[kind].name,
    category: 'terrain' as const,
    kind,
    variant: kind === 'forest' ? 0.78 : kind === 'village' ? 0.0625 : 0.8,
    description: TERRAIN_INFO[kind].description,
    isNew: added.includes(kind),
  })),
  ...slopes.map((name, slope) => ({
    id: `S${String(slope).padStart(2, '0')}`,
    name,
    category: 'slope' as const,
    kind: 'grass' as const,
    variant: 0.8,
    slope,
    description:
      '四角高度决定坡面朝向。迎光面更亮，背光面更暗；平面均匀受光，可直接作为地形画笔。',
  })),
  ...(
    [
      ['P01', '幼松', 'forest', 0.05, '一棵较低的针叶树。'],
      ['P02', '双松', 'forest', 0.48, '两棵错落生长的针叶树。'],
      ['P03', '密林', 'forest', 0.95, '一高一低的茂密针叶树组。'],
      ['O01', '碎岩', 'rock', 0.8, '由明暗两面组成的岩石。'],
      ['O02', '麦田', 'field', 0.8, '按等距网格排列的成片作物。'],
      ['O03', '土路', 'grass', 0.3, '贯穿地块的小路。'],
      ['O04', '木桥', 'shallow', 0.5, '横跨浅滩的木板桥。'],
    ] as const
  ).map(([id, name, kind, variant, description]) => ({
    id,
    name,
    kind,
    variant,
    description,
    category: 'object' as const,
    road: id === 'O03' || id === 'O04',
  })),
  ...VILLAGE_BUILDINGS.map((building, index) => ({
    id: `B${String(index + 1).padStart(2, '0')}`,
    ...building,
    kind: 'village' as const,
    category: 'object' as const,
    variant: (index + 0.5) / VILLAGE_BUILDINGS.length,
    isNew: index >= 2,
  })),
];
export function resourceWorld(resource: TerrainResource): World {
  const h = resource.slope ?? 0;
  return {
    size: 1,
    seed: 0,
    settings: DEFAULT_SETTINGS,
    tiles: [
      {
        x: 0,
        y: 0,
        kind: resource.kind,
        variant: resource.variant,
        road: resource.road ?? false,
      },
    ],
    heights: [
      [(h >> 0) & 1, (h >> 3) & 1],
      [(h >> 1) & 1, (h >> 2) & 1],
    ],
  };
}
export function renderResource(
  ctx: CanvasRenderingContext2D,
  resource: TerrainResource,
  rotation = 0,
  lightDirection?: LightDirection,
) {
  ctx.clearRect(0, 0, 64, 64);
  ctx.save();
  ctx.translate(32, 36);
  const world = resourceWorld(resource),
    tile = world.tiles[0];
  drawTileGround(ctx, world, tile, rotation, lightDirection);
  drawTileObjects(ctx, world, tile, rotation);
  ctx.restore();
}
