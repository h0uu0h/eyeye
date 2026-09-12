import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import ts from 'typescript';

// Load the actual production modules without a browser or a separate test bundle.
const urls = {};
for (const name of [
  'terrain',
  'explorer',
  'explorer-sprite',
  'terrain-renderer',
  'terrain-resources',
  'terrain-scene',
]) {
  let source = fs.readFileSync(
    new URL(`../src/child-world/pixel/${name}.ts`, import.meta.url),
    'utf8',
  );
  for (const [dependency, url] of Object.entries(urls))
    source = source.replaceAll(`'./${dependency}'`, JSON.stringify(url));
  const js = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ES2022,
    },
  }).outputText;
  urls[name] =
    `data:text/javascript;base64,${Buffer.from(js).toString('base64')}`;
}
const {
  generateWorld,
  paintTile,
  tileHeight,
  tileMetrics,
  isWater,
  TERRAIN_INFO,
  VILLAGE_BUILDINGS,
  villageBuildingIndex,
} = await import(urls.terrain);
const {
  pixelPolygon,
  pixelLine,
  renderWorld,
  worldBounds,
  getTransform,
  hitTest,
  tilePoints,
  drawTileGround,
  TERRAIN_PALETTES,
} = await import(urls['terrain-renderer']);
const { TERRAIN_RESOURCES, renderResource, resourceWorld } = await import(
  urls['terrain-resources']
);

const {
  createRegions,
  appendRegion,
  replaceRegion,
  sceneLayout,
  sceneTransform,
  hitTestScene,
} = await import(urls['terrain-scene']);
const {
  groundHeight,
  walkBlock,
  canWalkSegment,
  spawnExplorer,
  findWalkPath,
  screenDirection,
  movementFacing,
  advanceExplorer,
} = await import(urls.explorer);
const { drawMapExplorerSprite, explorerPhase, WALK_FRAME_COUNT } = await import(
  urls['explorer-sprite']
);

// Deliberately expose only integer raster operations. Using Canvas paths, scale,
// or clip would fail here instead of silently reintroducing edge antialiasing.
class PixelContext {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.pixels = new Uint8ClampedArray(width * height * 4);
    this.x = 0;
    this.y = 0;
    this.stack = [];
    this.fillStyle = '#000000';
    this.calls = 0;
  }
  save() {
    this.stack.push([this.x, this.y, this.fillStyle]);
  }
  restore() {
    [this.x, this.y, this.fillStyle] = this.stack.pop();
  }
  translate(x, y) {
    assert(Number.isInteger(x) && Number.isInteger(y));
    this.x += x;
    this.y += y;
  }
  clearRect() {
    this.pixels.fill(0);
  }
  fillRect(x, y, width, height) {
    assert(
      [x, y, width, height].every(Number.isInteger),
      'No fractional raster coordinates',
    );
    this.calls++;
    const color = this.fillStyle.slice(1);
    assert([6, 8].includes(color.length));
    const rgba = [0, 2, 4].map((i) => parseInt(color.slice(i, i + 2), 16));
    const alpha =
      color.length === 8 ? parseInt(color.slice(6, 8), 16) / 255 : 1;
    for (
      let py = Math.max(0, y + this.y);
      py < Math.min(this.height, y + this.y + height);
      py++
    )
      for (
        let px = Math.max(0, x + this.x);
        px < Math.min(this.width, x + this.x + width);
        px++
      ) {
        const i = (py * this.width + px) * 4,
          old = this.pixels[i + 3] / 255,
          a = alpha + old * (1 - alpha);
        for (let c = 0; c < 3; c++)
          this.pixels[i + c] =
            (rgba[c] * alpha + this.pixels[i + c] * old * (1 - alpha)) / a;
        this.pixels[i + 3] = a * 255;
      }
  }
}
const polygon = new PixelContext(40, 24);
pixelPolygon(
  polygon,
  [
    { x: 20, y: 2 },
    { x: 36, y: 10 },
    { x: 20, y: 18 },
    { x: 4, y: 10 },
  ],
  '#a1cf78',
);
assert.equal(
  [...polygon.pixels].filter((_, i) => i % 4 === 3 && polygon.pixels[i] === 255)
    .length,
  256,
);
assert(
  [...polygon.pixels].every((v, i) => i % 4 !== 3 || v === 0 || v === 255),
  'Polygon edges must have no antialiased alpha',
);
pixelLine(polygon, { x: 4, y: 2 }, { x: 35, y: 17 }, '#ffffff');

assert.equal(TERRAIN_RESOURCES.length, 43);
assert.equal(new Set(TERRAIN_RESOURCES.map((r) => r.id)).size, 43);
assert.equal(Object.keys(TERRAIN_INFO).length, 12);
const hashes = new Set();
const buildingHashes = new Set();
for (const resource of TERRAIN_RESOURCES) {
  for (let rotation = 0; rotation < 4; rotation++) {
    const context = new PixelContext(64, 64);
    renderResource(context, resource, rotation);
    assert(
      context.pixels.some((v) => v),
      'Every resource must render',
    );
    if (resource.category === 'slope' && rotation === 0)
      hashes.add(createHash('sha256').update(context.pixels).digest('hex'));
    if (resource.id.startsWith('B') && rotation === 0)
      buildingHashes.add(
        createHash('sha256').update(context.pixels).digest('hex'),
      );
  }
}
assert.equal(hashes.size, 16, 'All 16 slopes must have distinct sprites');
assert.equal(
  buildingHashes.size,
  VILLAGE_BUILDINGS.length,
  'Every village building must have a distinct sprite',
);

const ground = (resource, rotation, direction) => {
  const context = new PixelContext(64, 64),
    world = resourceWorld(resource);
  context.translate(32, 36);
  drawTileGround(context, world, world.tiles[0], rotation, direction);
  return context;
};
const pixel = (context, x, y) => {
  const i = (y * context.width + x) * 4;
  return Array.from(context.pixels.slice(i, i + 4));
};
const grass = TERRAIN_RESOURCES.find((r) => r.id === 'T01');
for (let direction = 0; direction < 4; direction++) {
  for (let rotation = 0; rotation < 4; rotation++) {
    // Test actual ground pixels for every material. Random decoration variants
    // must never change the surface's lighting or introduce a diagonal split.
    for (const resource of TERRAIN_RESOURCES.filter(
      (r) => r.category === 'terrain',
    )) {
      const reference = ground(
        { ...resource, variant: 0.05 },
        rotation,
        direction,
      );
      for (const variant of [0.3, 0.55, 0.8, 0.99])
        assert.deepEqual(
          ground({ ...resource, variant }, rotation, direction).pixels,
          reference.pixels,
          `${resource.kind}: ground lighting must not depend on variant`,
        );
    }
    // All interior pixels of low and raised flat grass must be one base color.
    for (const slope of [0, 15]) {
      const context = ground({ ...grass, slope }, rotation, direction),
        centerY = 44 - (slope === 15 ? 8 : 0),
        expected = [1, 3, 5].map((i) =>
          parseInt(TERRAIN_PALETTES.grass[0].slice(i, i + 2), 16),
        );
      for (let y = centerY - 4; y <= centerY + 4; y++)
        for (let x = 27; x <= 36; x++)
          assert.deepEqual(
            pixel(context, x, y),
            [...expected, 255],
            'A flat surface has uniform lighting with no diagonal seam or stripes',
          );
    }
  }
}
// Opposite ramps must exchange their lit and shaded sides when the sun reverses.
const brightness = (slope, direction, rotation = 0) => {
  const resource = { ...grass, slope },
    world = resourceWorld(resource),
    points = tilePoints(world, world.tiles[0], rotation),
    x = Math.round(32 + (points[0].x + points[1].x + points[2].x) / 3),
    y = Math.round(36 + (points[0].y + points[1].y + points[2].y) / 3),
    color = pixel(ground(resource, rotation, direction), x, y);
  return color[0] + color[1] + color[2];
};
assert(
  brightness(6, 0) > brightness(6, 2),
  'Ramp facing the upper-left sun is brighter',
);
assert(
  brightness(9, 0) < brightness(9, 2),
  'Opposite ramp reverses its shading',
);
assert(
  brightness(6, 0, 0) > brightness(6, 0, 2),
  'Rotating a ramp changes lighting under a fixed sun',
);

const world = generateWorld();
assert.deepEqual(world, generateWorld());
const generatedSamples = Array.from({ length: 24 }, (_, i) =>
  generateWorld(824016 + i * 7919),
);
const generatedBuildings = new Set();
const villageFootprints = new Set();
for (const sample of generatedSamples) {
  const homes = sample.tiles.filter((t) => t.kind === 'village');
  const styles = new Set(homes.map((t) => villageBuildingIndex(t.variant)));
  assert(
    homes.every((t) => !t.road && tileMetrics(sample, t).slope < 32),
    'Homes must stay on buildable ground, clear of roads',
  );
  if (homes.length >= 3)
    assert(styles.size >= 3, 'A village must mix building silhouettes');
  styles.forEach((style) => generatedBuildings.add(style));
  if (homes.length) {
    const minX = Math.min(...homes.map((t) => t.x));
    const minY = Math.min(...homes.map((t) => t.y));
    villageFootprints.add(
      homes
        .map((t) => `${t.x - minX},${t.y - minY}`)
        .sort()
        .join(';'),
    );
  }
}
assert.equal(
  generatedBuildings.size,
  VILLAGE_BUILDINGS.length,
  'Seeds collectively use every village building',
);
assert(
  villageFootprints.size >= 3,
  'Village footprints must vary independently of location',
);
const allKinds = new Set(
  generatedSamples.flatMap((w) => w.tiles.map((t) => t.kind)),
);
assert.equal(
  allKinds.size,
  12,
  'Seeded worlds collectively include all terrain types',
);
assert.equal(new Set(generatedSamples.map((w) => w.landform)).size, 4);
const fingerprints = generatedSamples.map((w) => JSON.stringify(w.heights));
assert.equal(
  new Set(fingerprints).size,
  24,
  'Seeds must change the heightfield, not only props',
);
let minimumChanged = 1;
for (let i = 1; i < generatedSamples.length; i++) {
  const a = generatedSamples[i - 1].heights.flat(),
    b = generatedSamples[i].heights.flat();
  const changed = a.filter((h, j) => h !== b[j]).length / a.length;
  minimumChanged = Math.min(minimumChanged, changed);
  assert(
    changed > 0.45,
    `Seed changes need substantial relief differences; got ${changed}`,
  );
  assert.deepEqual(
    generatedSamples[i],
    generateWorld(generatedSamples[i].seed),
  );
}
assert(
  new Set(
    generatedSamples.map((w) =>
      w.tiles
        .filter((t) => isWater(t.kind))
        .map((t) => `${t.x},${t.y}`)
        .join(';'),
    ),
  ).size > 20,
  'Water layouts must vary',
);
assert(
  new Set(
    generatedSamples.map((w) =>
      w.tiles
        .filter((t) => t.kind === 'village')
        .map((t) => `${t.x},${t.y}`)
        .join(';'),
    ),
  ).size > 18,
  'Settlement positions must vary',
);
for (const w of generatedSamples)
  for (const tile of w.tiles.filter((t) => isWater(t.kind)))
    assert.equal(
      tileHeight(w, tile),
      0,
      'All generated water has level shared vertices',
    );
// Physical slope against an analytically known plane: 12 m rise / 24 m run.
const plane = {
  size: 1,
  seed: 1,
  settings: world.settings,
  heights: [
    [0, 0],
    [1, 1],
  ],
  tiles: [{ x: 0, y: 0, kind: 'grass', variant: 0, road: false }],
};
const metrics = tileMetrics(plane, plane.tiles[0]);
assert.deepEqual(metrics.corners, [0, 12, 12, 0]);
assert.equal(metrics.average, 6);
assert(Math.abs(metrics.slope - 26.565051177) < 1e-8);
const regionSet = createRegions();
assert.equal(regionSet.length, 4);
assert.equal(new Set(regionSet.map((r) => r.world.seed)).size, 4);
const expanded = appendRegion(regionSet, 1234567);
assert.equal(expanded.length, 5);
for (let i = 0; i < 4; i++)
  assert.equal(
    expanded[i],
    regionSet[i],
    'Expansion preserves all existing regions',
  );
assert.equal(new Set(expanded.map((r) => `${r.column},${r.row}`)).size, 5);
const modifiedWorld = paintTile(regionSet[2].world, 4, 5, 'snow');
const editedRegions = replaceRegion(regionSet, regionSet[2].id, modifiedWorld);
assert.equal(editedRegions[2].world, modifiedWorld);
for (const i of [0, 1, 3])
  assert.equal(
    editedRegions[i],
    regionSet[i],
    'Painting a region must isolate all other regions',
  );
for (const settings of [
  { elevation: 0, forest: 0, water: 0 },
  { elevation: 100, forest: 100, water: 100 },
]) {
  const generated = generateWorld(824016, settings);
  assert.equal(generated.tiles.length, 324);
  assert(generated.heights.flat().every((h) => h >= 0 && Number.isFinite(h)));
  for (const tile of generated.tiles.filter((t) => isWater(t.kind)))
    assert.equal(tileHeight(generated, tile), 0);
}
for (const resource of TERRAIN_RESOURCES) {
  const edited = paintTile(world, 5, 5, resource.kind, {
    variant: resource.variant,
    slope: resource.slope,
    road: resource.road,
  });
  const tile = edited.tiles.find((t) => t.x === 5 && t.y === 5);
  assert.equal(tile.kind, resource.kind);
  assert.equal(tile.variant, resource.variant);
  assert.equal(tile.road, resource.road ?? false);
  for (const water of edited.tiles.filter((t) => isWater(t.kind)))
    assert.equal(tileHeight(edited, water), 0);
}
let shore = paintTile(world, 5, 5, 'shallow');
shore = paintTile(shore, 5, 6, 'hill');
shore = paintTile(shore, 6, 5, 'grass', { slope: 15 });
assert.equal(
  tileHeight(
    shore,
    shore.tiles.find((t) => t.x === 5 && t.y === 5),
  ),
  0,
);
assert.deepEqual(
  world,
  generateWorld(),
  'Painting cannot mutate the undo snapshot',
);
assert.equal(paintTile(world, -1, 0, 'snow'), world);
const flat = generateWorld(824016, { elevation: 0, forest: 0, water: 0 });
for (let rotation = 0; rotation < 4; rotation++) {
  for (const zoom of [0.5, 1, 2.6]) {
    const view = {
        width: 1200,
        height: 800,
        zoom,
        pan: { x: 19, y: -27 },
        rotation,
        grid: false,
        vegetation: true,
        selected: null,
        hovered: null,
      },
      t = getTransform(flat, view);
    for (const tile of flat.tiles) {
      const points = tilePoints(flat, tile, rotation),
        x = points.reduce((s, p) => s + p.x, 0) / 4,
        y = points.reduce((s, p) => s + p.y, 0) / 4;
      assert.equal(
        hitTest(flat, view, x * t.scale + t.x, y * t.scale + t.y),
        tile,
      );
    }
  }
  const bounds = worldBounds(world),
    context = new PixelContext(bounds.width, bounds.height);
  renderWorld(context, world, {
    rotation,
    grid: true,
    vegetation: true,
    selected: '5,5',
    hovered: '9,11',
  });
  assert(context.calls > 1000);
}
let scenePicks = 0;
const flatRegions = expanded.map((r) => ({ ...r, world: flat }));
for (let rotation = 0; rotation < 4; rotation++) {
  for (const zoom of [0.5, 1, 3, 6]) {
    const camera = {
      width: 1200,
      height: 850,
      zoom,
      rotation,
      pan: { x: -21, y: 38 },
    };
    const t = sceneTransform(flatRegions, camera);
    for (const { region, origin } of sceneLayout(flatRegions, rotation).items) {
      for (const tile of flat.tiles) {
        const p = tilePoints(flat, tile, rotation);
        const x = p.reduce((sum, pt) => sum + pt.x, 0) / 4 + origin.x;
        const y = p.reduce((sum, pt) => sum + pt.y, 0) / 4 + origin.y;
        const hit = hitTestScene(
          flatRegions,
          camera,
          x * t.scale + t.x,
          y * t.scale + t.y,
        );
        assert.equal(hit?.regionId, region.id);
        assert.equal(hit?.tile, tile);
        scenePicks++;
      }
    }
    assert.equal(hitTestScene(flatRegions, camera, -10000, -10000), null);
  }
  for (const mode of ['elevation', 'slope']) {
    const bounds = worldBounds(world),
      context = new PixelContext(bounds.width, bounds.height);
    const view = {
      mode,
      rotation,
      rawMax: 144,
      grid: true,
      vegetation: true,
      selected: '5,5',
      hovered: null,
    };
    renderWorld(context, world, view);
    assert(context.calls > 1000);
    const visible = new Uint8ClampedArray(context.pixels);
    renderWorld(context, world, { ...view, vegetation: false, grid: false });
    assert.deepEqual(
      context.pixels,
      visible,
      'Raw views must show the same bare mesh regardless of vegetation/material grid switches',
    );
  }
}
console.log(
  `PASS: uniform flat surfaces and directional slope lighting; ${TERRAIN_RESOURCES.length} sprites × 4 directions; ${buildingHashes.size} distinct buildings; ${villageFootprints.size} village footprints; 16 slopes; 24 reproducible worlds / 4 landforms / 12 terrain types; minimum ${Math.round(minimumChanged * 100)}% changed height vertices between sampled seeds; level water; physical elevation and slope; immutable region expansion / isolated painting; ${scenePicks} scene picks; 3,888 tile picks; integer pixel rendering in all three views.`,
);

// Movement exercises the production collision/pathfinding code, including the
// same non-planar triangle interpolation that anchors feet to the renderer.
const arena = (size = 7, kind = 'grass') => ({
  ...world,
  size,
  heights: Array.from({ length: size + 1 }, () => Array(size + 1).fill(0)),
  tiles: Array.from({ length: size * size }, (_, i) => ({
    x: i % size,
    y: Math.floor(i / size),
    kind,
    variant: 0.2,
    road: false,
  })),
});
const put = (base, changes) => ({
  ...base,
  tiles: base.tiles.map((t) => ({
    ...t,
    ...changes.find((c) => c.x === t.x && c.y === t.y),
  })),
});
const open = arena(),
  start = { x: 1.5, y: 3.5, facing: 'south', distance: 0, moving: false };
const barrier = put(
  open,
  [1, 2, 3, 4, 5].map((y) => ({ x: 3, y, kind: 'water' })),
);
const detour = findWalkPath(barrier, start, { x: 5.5, y: 3.5 });
assert(
  detour?.some((p) => p.y === 0.5 || p.y === 6.5),
  'Route must go around the lake',
);
let prior = start;
for (const point of detour) {
  assert(
    canWalkSegment(barrier, prior, point),
    'Every route segment is collision safe',
  );
  prior = point;
}
assert.deepEqual(prior, { x: 5.5, y: 3.5 });
const blocked = put(
  open,
  Array.from({ length: 7 }, (_, y) => ({ x: 3, y, kind: 'water' })),
);
assert.equal(findWalkPath(blocked, start, { x: 5.5, y: 3.5 }), null);
const bridge = put(blocked, [{ x: 3, y: 3, road: true }]);
assert(
  findWalkPath(bridge, start, { x: 5.5, y: 3.5 }),
  'A bridge reconnects the banks',
);
assert(walkBlock(barrier, { x: 3.1, y: 3.5 }));
assert(walkBlock(open, { x: 0.05, y: 3.5 }), 'Body cannot cross region edge');
assert.equal(spawnExplorer(arena(7, 'water')), null);
const islands = put(arena(7, 'water'), [
  { x: 0, y: 0, kind: 'grass' },
  ...[3, 4, 5].flatMap((x) => [3, 4, 5].map((y) => ({ x, y, kind: 'grass' }))),
]);
assert(
  spawnExplorer(islands).x >= 3,
  'Spawn chooses the largest connected island',
);
const house = put(open, [{ x: 3, y: 3, kind: 'village' }]);
assert(walkBlock(house, { x: 3.5, y: 3.5 }));
assert.equal(findWalkPath(house, start, { x: 3.5, y: 3.5 }), null);
assert(findWalkPath(house, start, { x: 5.5, y: 3.5 }), 'Walk around a house');
const corners = put(open, [
  { x: 2, y: 1, kind: 'water' },
  { x: 1, y: 2, kind: 'water' },
]);
assert.equal(
  canWalkSegment(corners, { x: 1.5, y: 1.5 }, { x: 2.5, y: 2.5 }),
  false,
  'No cutting obstacle corners',
);
const steep = arena();
steep.heights[4][4] = 5;
assert(walkBlock(steep, { x: 3.5, y: 3.5 }), 'Steep slopes block walking');
const folded = arena(1);
folded.heights = [
  [1, 3],
  [2, 4],
];
assert.equal(groundHeight(folded, { x: 0.75, y: 0.25 }), 2.25);
assert.equal(groundHeight(folded, { x: 0.25, y: 0.75 }), 2.75);
const cliff = arena();
cliff.heights = cliff.heights.map((row) => row.map(() => 1));
const lowWater = put(cliff, [{ x: 2, y: 3, kind: 'shallow' }]);
assert.equal(groundHeight(lowWater, { x: 2.5, y: 3.5 }), 0);
assert.equal(
  canWalkSegment(lowWater, { x: 1.5, y: 3.5 }, { x: 2.5, y: 3.5 }),
  false,
  'No jumping a water-bank cliff',
);
const walked = advanceExplorer(open, start, { x: 1, y: 0 }, 0.05).explorer;
const ran = advanceExplorer(open, start, { x: 1, y: 0 }, 0.05, true).explorer;
assert(ran.distance > walked.distance);
assert.equal(
  advanceExplorer(open, start, { x: 1, y: 0 }, 100).explorer.distance,
  walked.distance,
  'Background time cannot teleport a character',
);
assert.equal(advanceExplorer(open, start, { x: 1, y: 0 }, 0).blocked, null);
for (const kind of ['marsh', 'shallow', 'snow', 'sand', 'forest']) {
  const slow = put(open, [{ x: 1, y: 3, kind }]);
  assert(
    advanceExplorer(slow, start, { x: 1, y: 0 }, 0.05).explorer.distance <
      walked.distance,
  );
}
let walker = start;
for (let i = 0; i < 100; i++)
  walker = advanceExplorer(
    barrier,
    walker,
    { x: 1, y: 0 },
    0.05,
    true,
  ).explorer;
assert(
  walker.x < 2.91 && !walkBlock(barrier, walker),
  'Repeated movement cannot tunnel into water',
);
for (let rotation = 0; rotation < 4; rotation++) {
  for (const [dx, dy, facing] of [
    [1, 0, 'east'],
    [-1, 0, 'west'],
    [0, -1, 'north'],
    [0, 1, 'south'],
  ]) {
    assert.equal(
      movementFacing(screenDirection(dx, dy, rotation), rotation),
      facing,
      'Controls stay screen-relative after rotation',
    );
  }
}
const poses = new Set();
for (const facing of ['north', 'south', 'east', 'west']) {
  const walkingPoses = new Set();
  for (const phase of [
    -1,
    ...Array.from({ length: WALK_FRAME_COUNT }, (_, i) => i),
  ]) {
    const sprite = new PixelContext(32, 32);
    drawMapExplorerSprite(sprite, 16, 28, facing, phase);
    assert(
      sprite.calls > 30,
      'Every direction has a complete native-pixel sprite',
    );
    const hash = createHash('sha256').update(sprite.pixels).digest('hex');
    poses.add(hash);
    if (phase >= 0) {
      walkingPoses.add(hash);
      assert(
        Array.from({ length: 32 }, (_, x) => pixel(sprite, x, 28)).some(
          (color) => color.join(',') === '32,61,59,255',
        ),
        'Every walk frame keeps a planted foot at the terrain anchor',
      );
    }
  }
  assert.equal(
    walkingPoses.size,
    WALK_FRAME_COUNT,
    `${facing}: contact, compression, passing and rise must be distinct for both feet`,
  );
}
assert(
  poses.size >= WALK_FRAME_COUNT * 4,
  'Four directions with complete walking cycles',
);
assert.equal(
  explorerPhase({ ...start, moving: false, distance: 99 }),
  -1,
  'Stopping returns to the balanced idle stance',
);
assert.equal(explorerPhase({ ...start, moving: true, distance: 0.3 }), 2);
assert.equal(
  explorerPhase({ ...start, moving: true, distance: 1.5 }),
  2,
  'Cadence repeats after equal travelled distance',
);
assert.equal(
  explorerPhase({ ...walker, moving: false }),
  -1,
  'A blocked character cannot walk in place',
);
for (const sample of generatedSamples) {
  const spawn = spawnExplorer(sample);
  assert(
    spawn && !walkBlock(sample, spawn),
    'All sampled worlds have a valid spawn',
  );
}
// Splitting the painter order around the actor must not alter terrain pixels.
const depthWorld = put(arena(5), [
  { x: 2, y: 2, kind: 'forest', variant: 0.8 },
  { x: 2, y: 3, kind: 'village' },
]);
for (let rotation = 0; rotation < 4; rotation++)
  for (const objectsInFront of [false, true]) {
    const b = worldBounds(depthWorld),
      view = { rotation, vegetation: true, grid: false };
    const whole = new PixelContext(b.width, b.height),
      back = new PixelContext(b.width, b.height),
      front = new PixelContext(b.width, b.height);
    renderWorld(whole, depthWorld, view);
    renderWorld(back, depthWorld, view, {
      x: 2,
      y: 2,
      front: false,
      objectsInFront,
    });
    renderWorld(front, depthWorld, view, {
      x: 2,
      y: 2,
      front: true,
      objectsInFront,
    });
    for (let i = 0; i < whole.pixels.length; i += 4) {
      const a = front.pixels[i + 3] / 255,
        old = back.pixels[i + 3] / 255,
        alpha = a + old * (1 - a);
      for (let c = 0; c < 4; c++) {
        const composed =
          c === 3
            ? alpha * 255
            : alpha
              ? (front.pixels[i + c] * a + back.pixels[i + c] * old * (1 - a)) /
                alpha
              : 0;
        assert(
          Math.abs(Math.round(composed) - whole.pixels[i + c]) <= 1,
          'Character depth layers preserve the terrain image',
        );
      }
    }
  }
console.log(
  'PASS: explorer spawn / lake and house detours / bridges / body collisions / cliffs and slope limits / slow terrain / running / four rotated controls / 36 sprite poses / planted feet and distance-driven cadence / terrain depth composition.',
);
