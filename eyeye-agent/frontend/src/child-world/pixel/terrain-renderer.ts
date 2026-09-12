import {
  isWater,
  villageBuildingIndex,
  tileHeight,
  tileMetrics,
  type Tile,
  type World,
  type TerrainKind,
} from './terrain';
export type TerrainViewMode = 'pixel' | 'elevation' | 'slope';
export const RAW_PALETTES = {
  elevation: [
    '#316d85',
    '#3f9196',
    '#6aaf98',
    '#a4c58a',
    '#d2cf91',
    '#c6a36b',
    '#ad7d60',
    '#bcac9b',
    '#f0ebe0',
  ],
  slope: [
    '#567f8a',
    '#6fa89a',
    '#a5c18a',
    '#d4cb85',
    '#d1a267',
    '#ca7d5c',
    '#b85453',
    '#884759',
    '#653b54',
  ],
};
export type Point = { x: number; y: number };
type Vector3 = { x: number; y: number; z: number };
export const LIGHT_DIRECTIONS = [
  { label: '左上', x: -1, y: 0.5 },
  { label: '右上', x: -0.5, y: -1 },
  { label: '右下', x: 1, y: -0.5 },
  { label: '左下', x: 0.5, y: 1 },
] as const;
export type LightDirection = 0 | 1 | 2 | 3;
export const DEFAULT_LIGHT_DIRECTION: LightDirection = 0;
const LIGHT_HEIGHT = 1.25;
const LIGHT_LENGTH = Math.hypot(1, 0.5, LIGHT_HEIGHT);
const FLAT_LIGHT = LIGHT_HEIGHT / LIGHT_LENGTH;
function surfaceNormal(a: Vector3, b: Vector3, c: Vector3): Vector3 {
  const u = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z },
    v = { x: c.x - a.x, y: c.y - a.y, z: c.z - a.z },
    n = {
      x: u.y * v.z - u.z * v.y,
      y: u.z * v.x - u.x * v.z,
      z: u.x * v.y - u.y * v.x,
    },
    length = Math.hypot(n.x, n.y, n.z);
  return { x: n.x / length, y: n.y / length, z: n.z / length };
}
function incidentLight(normal: Vector3, direction: LightDirection) {
  const light = LIGHT_DIRECTIONS[direction];
  return Math.max(
    0,
    (normal.x * light.x + normal.y * light.y + normal.z * LIGHT_HEIGHT) /
      LIGHT_LENGTH,
  );
}
function mixColor(base: string, tint: string, amount: number) {
  const t = Math.min(1, Math.max(0, amount));
  return `#${[1, 3, 5]
    .map((i) => {
      const a = parseInt(base.slice(i, i + 2), 16),
        b = parseInt(tint.slice(i, i + 2), 16);
      return Math.round(a + (b - a) * t)
        .toString(16)
        .padStart(2, '0');
    })
    .join('')}`;
}
export type View = {
  width: number;
  height: number;
  zoom: number;
  pan: Point;
  rotation: number;
  lightDirection?: LightDirection;
  grid: boolean;
  vegetation: boolean;
  selected: string | null;
  hovered: string | null;
};
export const TW = 32,
  TH = 16,
  EH = 8;
export function rotate(
  x: number,
  y: number,
  n: number,
  r: number,
): [number, number] {
  for (let i = 0; i < r; i++) [x, y] = [n - y, x];
  return [x, y];
}
export function project(x: number, y: number, h = 0): Point {
  return { x: ((x - y) * TW) / 2, y: ((x + y) * TH) / 2 - h * EH };
}
export function getTransform(world: World, view: View) {
  const fit = Math.min(
    (view.width - 80) / (world.size * TW),
    (view.height - 150) / (world.size * TH + 75),
  );
  const scale = Math.max(0.15, fit) * view.zoom;
  return {
    scale,
    x: view.width / 2 + view.pan.x,
    y:
      view.height / 2 -
      ((world.size * TH) / 2) * scale +
      30 * scale +
      view.pan.y,
  };
}
export function tilePoints(
  world: World,
  tile: Tile,
  rotation: number,
): Point[] {
  const { x, y } = tile;
  return [
    [x, y],
    [x + 1, y],
    [x + 1, y + 1],
    [x, y + 1],
  ].map(([vx, vy]) => {
    const [rx, ry] = rotate(vx, vy, world.size, rotation);
    return project(rx, ry, isWater(tile.kind) ? 0 : world.heights[vx][vy]);
  });
}
// Scanline fills and Bresenham edges write whole pixels only. Canvas path
// antialiasing cannot be disabled by imageSmoothingEnabled (that affects images).
export function pixelPolygon(
  ctx: CanvasRenderingContext2D,
  points: Point[],
  fill: string,
  striped = false,
) {
  const vertices = points.map((p) => ({
    x: Math.round(p.x),
    y: Math.round(p.y),
  }));
  const minY = Math.min(...vertices.map((p) => p.y)),
    maxY = Math.max(...vertices.map((p) => p.y));
  ctx.fillStyle = fill;
  for (let y = minY; y < maxY; y++) {
    const scan = y + 0.5,
      crossings: number[] = [];
    for (let i = 0; i < vertices.length; i++) {
      const a = vertices[i],
        b = vertices[(i + 1) % vertices.length];
      if ((a.y <= scan && b.y > scan) || (b.y <= scan && a.y > scan))
        crossings.push(a.x + ((scan - a.y) * (b.x - a.x)) / (b.y - a.y));
    }
    crossings.sort((a, b) => a - b);
    for (let i = 0; i + 1 < crossings.length; i += 2) {
      const left = Math.ceil(crossings[i] - 0.5),
        right = Math.ceil(crossings[i + 1] - 0.5);
      if (striped) {
        for (let x = left; x < right; x++)
          if (x % 2 === 0) ctx.fillRect(x, y, 1, 1);
      } else if (right > left) ctx.fillRect(left, y, right - left, 1);
    }
  }
}
const poly = pixelPolygon;
export function pixelLine(
  ctx: CanvasRenderingContext2D,
  a: Point,
  b: Point,
  color: string,
) {
  let x = Math.round(a.x),
    y = Math.round(a.y);
  const bx = Math.round(b.x),
    by = Math.round(b.y),
    dx = Math.abs(bx - x),
    dy = -Math.abs(by - y),
    sx = x < bx ? 1 : -1,
    sy = y < by ? 1 : -1;
  let error = dx + dy;
  ctx.fillStyle = color;
  for (;;) {
    ctx.fillRect(x, y, 1, 1);
    if (x === bx && y === by) break;
    const e = 2 * error;
    if (e >= dy) {
      error += dy;
      x += sx;
    }
    if (e <= dx) {
      error += dx;
      y += sy;
    }
  }
}
function outline(ctx: CanvasRenderingContext2D, p: Point[], color: string) {
  p.forEach((a, i) => pixelLine(ctx, a, p[(i + 1) % p.length], color));
}
function rect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  c: string,
) {
  ctx.fillStyle = c;
  ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
}
function tree(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  tall: number,
  variant: number,
) {
  poly(
    ctx,
    [
      { x: x - 2, y: y + 1 },
      { x: x + 10, y: y - 3 },
      { x: x + 14, y: y - 1 },
      { x: x + 2, y: y + 3 },
    ],
    '#124d374d',
  );
  rect(ctx, x - 1, y - 6, 2, 7, '#786e46');
  const h = tall,
    w = h * 0.27;
  const left = variant > 0.45 ? '#397d45' : '#4b914d';
  poly(
    ctx,
    [
      { x, y: y - h },
      { x: x - w * 0.65, y: y - h * 0.55 },
      { x: x - w * 0.4, y: y - h * 0.55 },
      { x: x - w, y: y - 4 },
      { x, y: y - 1 },
    ],
    left,
  );
  poly(
    ctx,
    [
      { x, y: y - h },
      { x: x + w * 0.5, y: y - h * 0.55 },
      { x: x + w * 0.3, y: y - h * 0.55 },
      { x: x + w * 0.85, y: y - 5 },
      { x, y: y - 1 },
    ],
    '#236440',
  );
  rect(ctx, x - 1, y - h + 4, 1, 7, '#82b66a');
}
type HousePalette = readonly [string, string, string, string, string];
const HOUSE_PALETTES: HousePalette[] = [
  ['#eee6c9', '#bbc9ac', '#c79969', '#88634e', '#ead5aa'],
  ['#e4e4cc', '#aabfb5', '#859d9c', '#536e78', '#c1d0bd'],
  ['#dfcea0', '#b2b481', '#d6bd72', '#a38b4e', '#edda91'],
  ['#bb9564', '#897d56', '#8caa72', '#547854', '#bfd29a'],
  ['#f0dbb6', '#c1bba0', '#c98567', '#93594d', '#e8b18a'],
  ['#e2ddbd', '#acbfa5', '#bd9f78', '#7e7761', '#d8c7a0'],
  ['#c4a370', '#99805a', '#a18d69', '#73674e', '#d4c49a'],
];
type WallFace = Point & { slope: number };
// u runs along a wall; z is the height above its foot. Facade details use
// the same 2:1 axes as the building, then rasterize to whole pixels once.
function wallPoint(face: WallFace, u: number, z: number): Point {
  return { x: face.x + u, y: face.y + u * face.slope - z };
}
function wallPanel(
  ctx: CanvasRenderingContext2D,
  face: WallFace,
  u: number,
  z: number,
  width: number,
  height: number,
  color: string,
) {
  poly(
    ctx,
    [
      wallPoint(face, u, z),
      wallPoint(face, u + width, z),
      wallPoint(face, u + width, z + height),
      wallPoint(face, u, z + height),
    ],
    color,
  );
}
function wallLedge(
  ctx: CanvasRenderingContext2D,
  face: WallFace,
  u: number,
  z: number,
  width: number,
  thickness: number,
  color: string,
  topColor: string,
) {
  const a = wallPoint(face, u, z),
    b = wallPoint(face, u + width, z);
  // Project a ledge out of the wall: left faces extend down-left, right
  // faces down-right. Its front retains the wall's horizontal axis.
  const dx = face.slope > 0 ? -2 : 2;
  const front = { ...face, x: face.x + dx, y: face.y + 1 };
  wallPanel(ctx, front, u, z - thickness, width, thickness, color);
  poly(
    ctx,
    [a, b, { x: b.x + dx, y: b.y + 1 }, { x: a.x + dx, y: a.y + 1 }],
    topColor,
  );
}
function wallWindow(
  ctx: CanvasRenderingContext2D,
  face: WallFace,
  u: number,
  z: number,
  width: number,
  trim: string,
) {
  wallPanel(ctx, face, u, z, width, 4, '#668d89');
  wallPanel(ctx, face, u, z + 3, width, 1, '#bad1bc');
  wallPanel(ctx, face, u, z, 1, 3, '#587b77');
  wallLedge(ctx, face, u - 1, z - 1, width + 2, 1, '#a8aa84', trim);
}
function flowerBox(
  ctx: CanvasRenderingContext2D,
  face: WallFace,
  u: number,
  z: number,
  width: number,
) {
  wallLedge(ctx, face, u, z, width, 2, '#8d8e5c', '#aaba77');
  const a = wallPoint(face, u + 1, z + 1);
  const b = wallPoint(face, u + width - 1, z + 1);
  rect(ctx, a.x - 1, a.y, 1, 1, '#d28e77');
  rect(ctx, b.x - 1, b.y, 1, 1, '#edcf8e');
}
function chimney(ctx: CanvasRenderingContext2D, x: number, y: number) {
  // A square shaft and projecting rim share the roof's 2:1 ground axes.
  const left = { x: x - 2, y: y + 7, slope: 0.5 };
  const right = { x, y: y + 8, slope: -0.5 };
  wallPanel(ctx, left, 0, 0, 2, 7, '#d7d8ba');
  wallPanel(ctx, right, 0, 0, 2, 7, '#97ab9c');
  wallPanel(ctx, { x: x - 3, y: y + 1, slope: 0.5 }, 0, 0, 3, 1, '#929b83');
  wallPanel(ctx, { x, y: y + 2.5, slope: -0.5 }, 0, 0, 3, 1, '#687b6c');
  poly(
    ctx,
    [
      { x, y: y - 1.5 },
      { x: x + 3, y },
      { x, y: y + 1.5 },
      { x: x - 3, y },
    ],
    '#bdc3a5',
  );
  poly(
    ctx,
    [
      { x, y: y - 0.5 },
      { x: x + 1, y },
      { x, y: y + 0.5 },
      { x: x - 1, y },
    ],
    '#4b6055',
  );
}
function cottage(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  pitch: number,
  palette: HousePalette,
  timber = false,
) {
  const depth = width / 2;
  const p = (points: number[][], color: string) =>
    poly(
      ctx,
      points.map(([px, py]) => ({ x: x + px, y: y + py })),
      color,
    );
  const line = (
    ax: number,
    ay: number,
    bx: number,
    by: number,
    color: string,
  ) =>
    pixelLine(ctx, { x: x + ax, y: y + ay }, { x: x + bx, y: y + by }, color);
  const [wall, side, roof, roofShade, trim] = palette;
  p(
    [
      [-width, -height],
      [0, depth - height],
      [0, depth],
      [-width, 0],
    ],
    wall,
  );
  p(
    [
      [0, depth - height],
      [width, -height],
      [width, 0],
      [0, depth],
    ],
    side,
  );
  line(-width, -1, 0, depth - 1, '#a2a486');
  line(0, depth - 1, width, -1, '#7d9278');
  if (timber) {
    for (let h = 3; h < height; h += 3) {
      line(-width, -h, 0, depth - h, '#967e58');
      line(0, depth - h, width, -h, '#746e4f');
    }
  }
  // The front gable sits below a continuous ridge; each roof face has one shade.
  const back = [-width / 2, -depth / 2 - height - pitch];
  const front = [width / 2, depth / 2 - height - pitch];
  p([[0, depth - height], front, [width, -height]], wall);
  p([back, [0, -depth - height - 1], [width + 1, -height], front], roofShade);
  p([[-width - 1, -height], back, front, [0, depth - height + 1]], roof);
  line(-width - 1, -height, 0, depth - height + 1, trim);
  line(0, depth - height + 1, front[0], front[1], trim);
  line(front[0], front[1], width + 1, -height, roofShade);
  line(back[0], back[1], front[0], front[1], trim);
  for (let i = 1; i <= 2; i++) {
    const t = i / 3;
    line(
      -width - 1 + (back[0] + width + 1) * t,
      -height + (back[1] + height) * t,
      front[0] * t,
      depth - height + 1 + (front[1] - depth + height - 1) * t,
      i === 1 ? roofShade : trim,
    );
  }
  const left = { x: x - width, y, slope: 0.5 };
  const right = { x, y: y + depth, slope: -0.5 };
  const doorWidth = width < 9 ? 3 : 4;
  const doorU = Math.floor((width - doorWidth) / 2);
  wallPanel(ctx, right, doorU - 1, 0, doorWidth + 2, 7, trim);
  wallPanel(ctx, right, doorU, 0, doorWidth, 6, '#52665a');
  wallPanel(ctx, right, doorU, 0, 1, 6, '#425a50');
  const handle = wallPoint(right, doorU + doorWidth - 1, 3);
  rect(ctx, handle.x, handle.y, 1, 1, '#d4bd7e');
  wallLedge(ctx, right, doorU - 1, 0, doorWidth + 2, 1, '#9da489', '#d4cba5');
  wallWindow(ctx, left, 3, height - 7, width < 9 ? 3 : 4, trim);
}
function house(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  variant: number,
) {
  const style = villageBuildingIndex(variant);
  ctx.save();
  ctx.translate(Math.round(x), Math.round(y));
  const p = (points: number[][], color: string) =>
    poly(
      ctx,
      points.map(([px, py]) => ({ x: px, y: py })),
      color,
    );
  const line = (
    ax: number,
    ay: number,
    bx: number,
    by: number,
    color: string,
  ) => pixelLine(ctx, { x: ax, y: ay }, { x: bx, y: by }, color);
  const box = (bx: number, by: number, w: number, h: number, color: string) =>
    rect(ctx, bx, by, w, h, color);
  p(
    [
      [-12, 1],
      [1, -6],
      [17, 0],
      [3, 8],
    ],
    '#25492d55',
  );
  p(
    [
      [-8, 2],
      [0, -2],
      [11, 3],
      [3, 7],
    ],
    '#bbbf90',
  );
  if (style === 7) {
    // An open stall, with a cloth canopy and produce instead of solid walls.
    for (const [sx, sy] of [
      [-10, -3],
      [9, -3],
      [1, 4],
    ]) {
      box(sx, sy - 12, 1, 13, '#7d7453');
      box(sx + 1, sy - 12, 1, 12, '#bbaa77');
    }
    p(
      [
        [-10, -16],
        [-1, -21],
        [11, -15],
        [1, -10],
      ],
      '#efe1b2',
    );
    for (let i = 0; i < 3; i++) {
      const sx = -10 + i * 4;
      p(
        [
          [sx, -16 + i * 2],
          [sx + 9, -21 + i * 2],
          [sx + 11, -20 + i * 2],
          [sx + 2, -15 + i * 2],
        ],
        '#899b69',
      );
    }
    p(
      [
        [-10, -16],
        [1, -10],
        [1, -7],
        [-10, -13],
      ],
      '#d3bd86',
    );
    for (let i = 0; i < 3; i++) box(-9 + i * 4, -14 + i * 2, 2, 2, '#7e9463');
    p(
      [
        [-8, -3],
        [0, -7],
        [9, -2],
        [1, 2],
      ],
      '#d3b77a',
    );
    p(
      [
        [-8, -3],
        [1, 2],
        [1, 5],
        [-8, 0],
      ],
      '#ab8759',
    );
    p(
      [
        [1, 2],
        [9, -2],
        [9, 1],
        [1, 5],
      ],
      '#7c7650',
    );
    for (const [sx, sy, color] of [
      [-5, -4, '#b7c37b'],
      [-1, -3, '#d39b6e'],
      [3, -2, '#dacf87'],
    ] as const) {
      box(sx, sy, 3, 2, color);
      box(sx + 1, sy - 1, 1, 1, '#6a884b');
    }
    box(11, 1, 4, 4, '#b69b6a');
    box(11, 2, 4, 1, '#837951');
    box(12, 1, 1, 4, '#d9c18a');
  } else if (style === 5) {
    cottage(ctx, 5, -4, 7, 13, 6, HOUSE_PALETTES[1]);
    cottage(ctx, -5, 2, 7, 10, 5, HOUSE_PALETTES[5]);
    flowerBox(ctx, { x: -12, y: 2, slope: 0.5 }, 2, 1, 5);
  } else {
    const width = style === 2 || style === 6 ? 11 : style === 4 ? 9 : 10;
    const height = style === 4 ? 21 : style === 2 ? 9 : style === 6 ? 13 : 12;
    const pitch = style === 1 ? 12 : style === 2 ? 6 : 8;
    const left = { x: -1 - width, y: 0, slope: 0.5 };
    const right = { x: -1, y: width / 2, slope: -0.5 };
    cottage(
      ctx,
      -1,
      0,
      width,
      height,
      pitch,
      HOUSE_PALETTES[style],
      style === 3 || style === 6,
    );
    if (style === 0 || style === 1 || style === 4) {
      chimney(ctx, -3, -height - pitch - 4);
    }
    if (style === 0 || style === 4) {
      flowerBox(ctx, left, 2, height - 8, 6);
    }
    if (style === 1) {
      line(0, -8, 4, -22, '#8d8a71');
      line(4, -22, 9, -13, '#8d8a71');
      wallPanel(ctx, right, 4, height + 3, 2, 3, '#58757a');
    }
    if (style === 2) {
      for (let i = 0; i < 3; i++) {
        box(-12 + i * 4, 1 + i * 2, 1, 4, '#9b9567');
        box(-12 + i * 4, 2 + i * 2, 4, 1, '#d1c08a');
      }
      box(10, 0, 4, 3, '#d0b569');
      box(11, -1, 2, 1, '#e6ce83');
    }
    if (style === 3) {
      for (let i = 0; i < 3; i++) {
        box(9, -2 + i * 2, 5, 2, '#807453');
        box(9, -2 + i * 2, 2, 2, '#c7ab76');
      }
    }
    if (style === 4) {
      wallPanel(ctx, left, 0, 9, width, 1, '#c2a27d');
      wallPanel(ctx, right, 0, 9, width, 1, '#9e9e82');
      wallWindow(ctx, left, 3, 3, 4, HOUSE_PALETTES[style][4]);
      wallWindow(ctx, right, 3, height - 7, 4, HOUSE_PALETTES[style][4]);
    }
    if (style === 6) {
      wallPanel(ctx, right, 1, 0, 8, 10, '#776d4d');
      pixelLine(
        ctx,
        wallPoint(right, 1, 0),
        wallPoint(right, 9, 10),
        '#c8b17a',
      );
      pixelLine(
        ctx,
        wallPoint(right, 1, 10),
        wallPoint(right, 9, 0),
        '#c8b17a',
      );
      wallPanel(ctx, right, 5, 0, 1, 10, '#a39163');
      box(-9, 0, 3, 4, '#d4c48b');
      box(-8, -1, 1, 1, '#8f8659');
      box(-5, 2, 3, 3, '#b8ad76');
    }
  }
  ctx.restore();
}
function rock(ctx: CanvasRenderingContext2D, x: number, y: number) {
  poly(
    ctx,
    [
      { x: x - 4, y },
      { x: x - 3, y: y - 4 },
      { x: x + 1, y: y - 6 },
      { x: x + 5, y: y - 1 },
      { x: x + 1, y: y + 2 },
    ],
    '#819b75',
  );
  poly(
    ctx,
    [
      { x: x - 3, y: y - 4 },
      { x: x + 1, y: y - 6 },
      { x: x + 1, y: y + 2 },
      { x: x - 4, y },
    ],
    '#b3c49b',
  );
}
export function sortedTiles(world: World, rotation: number) {
  return [...world.tiles].sort((a, b) => {
    const [ax, ay] = rotate(a.x + 0.5, a.y + 0.5, world.size, rotation),
      [bx, by] = rotate(b.x + 0.5, b.y + 0.5, world.size, rotation);
    return ax + ay - bx - by || ax - bx;
  });
}
export const TERRAIN_PALETTES: Record<
  TerrainKind,
  readonly [string, string, string, string]
> = {
  grass: ['#69aa59', '#95ce78', '#166640', '#a7dc86'],
  forest: ['#548f4c', '#78ad60', '#185d3c', '#8db970'],
  hill: ['#689a51', '#a6ce78', '#266443', '#badb8c'],
  water: ['#4b8991', '#68a2a8', '#397680', '#91c4bf'],
  village: ['#78ae60', '#9acb7b', '#327a45', '#abd88c'],
  field: ['#638544', '#9cae5d', '#485f37', '#d6d78c'],
  sand: ['#c8b478', '#e1cf92', '#a69766', '#ece0ab'],
  shallow: ['#7aaa9c', '#99c6ae', '#639b91', '#c0d6b3'],
  marsh: ['#718754', '#93a164', '#4c6e50', '#b5bd7c'],
  rock: ['#849082', '#a5ae9a', '#5b6f64', '#c1c6ad'],
  snow: ['#dce7d8', '#f1f2df', '#a5c5c0', '#f9f7e8'],
  wasteland: ['#a28e64', '#c0a877', '#796f50', '#d6c18b'],
};
export function drawTileGround(
  ctx: CanvasRenderingContext2D,
  world: World,
  tile: Tile,
  rotation: number,
  lightDirection: LightDirection = DEFAULT_LIGHT_DIRECTION,
) {
  const p = tilePoints(world, tile, rotation),
    colors = TERRAIN_PALETTES[tile.kind];
  const orig = [
    [tile.x, tile.y],
    [tile.x + 1, tile.y],
    [tile.x + 1, tile.y + 1],
    [tile.x, tile.y + 1],
  ];
  // Rotate geometry into view space before lighting. The sun stays at the
  // selected screen direction while the terrain turns beneath it.
  const vertices = orig.map(([x, y]) => {
    const [rx, ry] = rotate(x, y, world.size, rotation);
    return {
      x: rx,
      y: ry,
      z: isWater(tile.kind) ? 0 : (world.heights[x][y] * EH) / (TW / 2),
    };
  });
  for (let i = 0; i < 4; i++) {
    const a = p[i],
      b = p[(i + 1) % 4],
      aa = rotate(...(orig[i] as [number, number]), world.size, rotation),
      bb = rotate(
        ...(orig[(i + 1) % 4] as [number, number]),
        world.size,
        rotation,
      );
    if (
      (aa[0] === world.size && bb[0] === world.size) ||
      (aa[1] === world.size && bb[1] === world.size)
    ) {
      const ba = project(...aa),
        be = project(...bb);
      poly(
        ctx,
        [a, b, { x: be.x, y: be.y + 6 }, { x: ba.x, y: ba.y + 6 }],
        mixColor(
          '#294431',
          '#61744a',
          incidentLight(
            { x: bb[1] - aa[1], y: aa[0] - bb[0], z: 0 },
            lightDirection,
          ),
        ),
      );
      poly(
        ctx,
        [a, b, { x: b.x, y: b.y + 1 }, { x: a.x, y: a.y + 1 }],
        colors[2],
      );
    }
  }
  // Both coplanar triangles receive exactly the same light, regardless of
  // material variant. Only actual slopes can acquire facet shading or hatching.
  for (const indices of [
    [0, 1, 2],
    [0, 2, 3],
  ]) {
    const normal = surfaceNormal(
        vertices[indices[0]],
        vertices[indices[1]],
        vertices[indices[2]],
      ),
      light = incidentLight(normal, lightDirection),
      delta = light - FLAT_LIGHT,
      fill = mixColor(
        colors[0],
        delta >= 0 ? colors[1] : colors[2],
        Math.abs(delta) * (delta >= 0 ? 3 : 1.2),
      ),
      points = indices.map((i) => p[i]);
    poly(ctx, points, fill);
    if (
      !isWater(tile.kind) &&
      tile.kind !== 'field' &&
      normal.z < 0.995 &&
      delta > 0.04
    )
      poly(
        ctx,
        points,
        mixColor(fill, colors[3], Math.min(0.65, delta * 2.5)),
        true,
      );
  }
  const [rx, ry] = rotate(tile.x + 0.5, tile.y + 0.5, world.size, rotation),
    c = project(rx, ry, isWater(tile.kind) ? 0 : tileHeight(world, tile));
  if (isWater(tile.kind)) {
    rect(ctx, c.x - 5, c.y, 6, 1, colors[3]);
    rect(ctx, c.x + 4, c.y - 3, 3, 1, colors[1]);
    if (tile.kind === 'shallow') {
      rect(ctx, c.x - 7, c.y + 2, 2, 1, '#cad2a0');
      rect(ctx, c.x + 7, c.y, 1, 1, '#cad2a0');
    }
  }
  if (tile.kind === 'sand') {
    pixelLine(
      ctx,
      { x: c.x - 8, y: c.y },
      { x: c.x - 2, y: c.y + 3 },
      colors[3],
    );
    pixelLine(
      ctx,
      { x: c.x + 2, y: c.y - 3 },
      { x: c.x + 7, y: c.y - 1 },
      colors[2],
    );
  }
  if (tile.kind === 'marsh') {
    poly(
      ctx,
      [
        { x: c.x - 10, y: c.y },
        { x: c.x - 4, y: c.y - 3 },
        { x: c.x + 3, y: c.y },
        { x: c.x - 3, y: c.y + 3 },
      ],
      '#587e70',
    );
    for (const [dx, dy] of [
      [5, 1],
      [8, -2],
      [-3, 3],
    ]) {
      rect(ctx, c.x + dx, c.y + dy - 5, 1, 5, '#bcc47c');
      rect(ctx, c.x + dx + 1, c.y + dy - 3, 1, 2, '#8eab60');
    }
  }
  if (tile.kind === 'rock') {
    pixelLine(
      ctx,
      { x: c.x - 9, y: c.y - 1 },
      { x: c.x - 2, y: c.y + 2 },
      colors[2],
    );
    pixelLine(
      ctx,
      { x: c.x - 2, y: c.y + 2 },
      { x: c.x + 7, y: c.y - 3 },
      colors[2],
    );
  }
  if (tile.kind === 'snow') {
    rect(ctx, c.x - 6, c.y, 3, 1, colors[3]);
    rect(ctx, c.x + 5, c.y - 3, 2, 1, colors[2]);
  }
  if (tile.kind === 'wasteland') {
    pixelLine(
      ctx,
      { x: c.x - 7, y: c.y - 2 },
      { x: c.x - 1, y: c.y + 1 },
      colors[2],
    );
    pixelLine(
      ctx,
      { x: c.x - 1, y: c.y + 1 },
      { x: c.x + 1, y: c.y + 4 },
      colors[2],
    );
    rect(ctx, c.x + 7, c.y - 3, 1, 3, colors[3]);
  }
  if (tile.road) {
    const mid = (a: Point, b: Point, k: number) => ({
      x: a.x + (b.x - a.x) * k,
      y: a.y + (b.y - a.y) * k,
    });
    const color = isWater(tile.kind) ? '#b39864' : '#b9c993';
    const connects = (dx: number, dy: number) =>
      world.tiles.some(
        (t) => t.x === tile.x + dx && t.y === tile.y + dy && t.road,
      );
    const alongX = connects(-1, 0) || connects(1, 0);
    const alongY = connects(0, -1) || connects(0, 1);
    if (alongX || !alongY)
      poly(
        ctx,
        [
          mid(p[0], p[3], 0.35),
          mid(p[1], p[2], 0.35),
          mid(p[1], p[2], 0.65),
          mid(p[0], p[3], 0.65),
        ],
        color,
      );
    if (alongY)
      poly(
        ctx,
        [
          mid(p[0], p[1], 0.35),
          mid(p[3], p[2], 0.35),
          mid(p[3], p[2], 0.65),
          mid(p[0], p[1], 0.65),
        ],
        color,
      );
    if (isWater(tile.kind))
      for (let i = 0; i < 5; i++) {
        const a = mid(p[0], p[1], 0.1 + i * 0.2),
          b = mid(p[3], p[2], 0.1 + i * 0.2);
        pixelLine(ctx, mid(a, b, 0.38), mid(a, b, 0.62), '#796b48');
      }
  }
  if (tile.kind === 'field')
    for (let i = 0; i < 6; i++)
      for (let j = 0; j < 5; j++) {
        const [fx, fy] = rotate(
            tile.x + 0.12 + i * 0.15,
            tile.y + 0.14 + j * 0.16,
            world.size,
            rotation,
          ),
          q = project(fx, fy, tileHeight(world, tile));
        rect(
          ctx,
          q.x,
          q.y - 2,
          1,
          3,
          (i + j) % 3 === 0 ? '#e5df9b' : '#b6d679',
        );
      }
}
export function drawTileObjects(
  ctx: CanvasRenderingContext2D,
  world: World,
  tile: Tile,
  rotation: number,
  vegetation = true,
) {
  const [rx, ry] = rotate(tile.x + 0.5, tile.y + 0.5, world.size, rotation),
    c = project(rx, ry, tileHeight(world, tile));
  if (tile.kind === 'forest' && vegetation) {
    tree(ctx, c.x - 3, c.y + 1, 18 + tile.variant * 15, tile.variant);
    if (tile.variant > 0.36)
      tree(ctx, c.x + 7, c.y + 2, 14 + tile.variant * 9, 1 - tile.variant);
  }
  if (tile.kind === 'village') house(ctx, c.x, c.y - 1, tile.variant);
  if ((tile.kind === 'hill' && tile.variant > 0.7) || tile.kind === 'rock')
    rock(ctx, c.x, c.y);
  if (tile.kind === 'grass' && !tile.road && tile.variant > 0.96 && vegetation)
    tree(ctx, c.x, c.y, 15, tile.variant);
}
export function rawColor(
  value: number,
  max: number,
  mode: 'elevation' | 'slope',
) {
  const colors = RAW_PALETTES[mode];
  return colors[
    Math.min(
      colors.length - 1,
      Math.max(0, Math.floor((value / Math.max(1, max)) * colors.length)),
    )
  ];
}
function drawRawGround(
  ctx: CanvasRenderingContext2D,
  world: World,
  tile: Tile,
  rotation: number,
  mode: 'elevation' | 'slope',
  max: number,
) {
  const points = tilePoints(world, tile, rotation);
  const metrics = tileMetrics(world, tile);
  for (const indices of [
    [0, 1, 2],
    [0, 2, 3],
  ]) {
    const value =
      mode === 'slope'
        ? metrics.slope
        : indices.reduce((s, i) => s + metrics.corners[i], 0) / 3;
    poly(
      ctx,
      indices.map((i) => points[i]),
      rawColor(value, mode === 'slope' ? 60 : max, mode),
    );
  }
  outline(ctx, points, '#172e3660');
  pixelLine(ctx, points[0], points[2], '#172e3638');
}
export function worldBounds(world: World) {
  const headroom = Math.ceil(Math.max(...world.heights.flat()) * EH) + 40;
  return {
    x: (-world.size * TW) / 2 - 24,
    y: -headroom,
    width: world.size * TW + 48,
    height: world.size * TH + headroom + 32,
  };
}
// Render at native resolution. Viewport resizing and zooming never rerasterize
// vectors: the caller scales this bitmap with nearest-neighbor sampling.
export function renderWorld(
  ctx: CanvasRenderingContext2D,
  world: World,
  view: Pick<
    View,
    | 'rotation'
    | 'lightDirection'
    | 'grid'
    | 'vegetation'
    | 'selected'
    | 'hovered'
  > & { mode?: TerrainViewMode; rawMax?: number },
  split?: { x: number; y: number; front: boolean; objectsInFront: boolean },
) {
  const bounds = worldBounds(world);
  ctx.clearRect(0, 0, bounds.width, bounds.height);
  ctx.save();
  ctx.translate(-bounds.x, -bounds.y);
  const corners = [
    project(0, 0),
    project(world.size, 0),
    project(world.size, world.size),
    project(0, world.size),
  ];
  if (!split?.front)
    poly(
      ctx,
      corners.map((p) => ({ x: p.x + 8, y: p.y + 13 })),
      '#0c100e',
    );
  const tiles = sortedTiles(world, view.rotation);
  const splitIndex = split
    ? tiles.findIndex((tile) => tile.x === split.x && tile.y === split.y)
    : -1;
  for (const [index, tile] of tiles.entries()) {
    const groundVisible =
      !split || (split.front ? index > splitIndex : index <= splitIndex);
    const objectsVisible =
      !split ||
      (index === splitIndex
        ? split.front === split.objectsInFront
        : split.front
          ? index > splitIndex
          : index < splitIndex);
    if (groundVisible) {
      if (!view.mode || view.mode === 'pixel')
        drawTileGround(ctx, world, tile, view.rotation, view.lightDirection);
      else
        drawRawGround(
          ctx,
          world,
          tile,
          view.rotation,
          view.mode,
          view.rawMax ?? 144,
        );
      const key = `${tile.x},${tile.y}`,
        points = tilePoints(world, tile, view.rotation);
      if (view.grid && (!view.mode || view.mode === 'pixel'))
        outline(ctx, points, '#a6ca8570');
      if (key === view.selected || key === view.hovered) {
        outline(ctx, points, '#fff6c8');
        if (view.mode && view.mode !== 'pixel')
          for (const p of points) rect(ctx, p.x - 1, p.y - 1, 3, 3, '#fff6c8');
      }
    }
    if (objectsVisible && (!view.mode || view.mode === 'pixel'))
      drawTileObjects(ctx, world, tile, view.rotation, view.vegetation);
  }
  ctx.restore();
}
export function hitTest(
  world: World,
  view: View,
  screenX: number,
  screenY: number,
): Tile | null {
  const t = getTransform(world, view),
    point = { x: (screenX - t.x) / t.scale, y: (screenY - t.y) / t.scale };
  return hitTestNative(world, view.rotation, point);
}
export function hitTestNative(
  world: World,
  rotation: number,
  point: Point,
): Tile | null {
  for (const tile of sortedTiles(world, rotation).reverse()) {
    const p = tilePoints(world, tile, rotation);
    let inside = false;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++)
      if (
        p[i].y > point.y !== p[j].y > point.y &&
        point.x <
          ((p[j].x - p[i].x) * (point.y - p[i].y)) / (p[j].y - p[i].y) + p[i].x
      )
        inside = !inside;
    if (inside) return tile;
  }
  return null;
}
