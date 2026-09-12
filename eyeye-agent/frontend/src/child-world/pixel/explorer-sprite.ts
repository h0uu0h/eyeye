import type { Explorer, Facing } from './explorer';

// A native 13 × 22 pixel sprite. The feet are the shared anchor in every pose.
// Jade hood, amber scarf, canvas backpack and dark boots stay legible at 2×.
// Faces are plain skin-color blocks, with no eyes, nose or mouth at either size.
// The scarf is a small collar accent; shoulders use the tunic palette.
const palette: Record<string, string> = {
  o: '#203d3b',
  h: '#438c77',
  l: '#7bc29b',
  d: '#2e675d',
  f: '#f4d7aa',
  s: '#d9ad83',
  c: '#f2ad5c',
  a: '#c77844',
  b: '#bfa373',
  B: '#ead1a0',
  p: '#304b56',
};
const front = [
  '.....ooo.....',
  '....ohhho....',
  '...ohlllho...',
  '...ohfffho...',
  '....offfo....',
  '....offfo....',
  '...ohcccho...',
  '..odhhahhdo..',
  '.obdhhhhhdso.',
  '.oBdhhhhhdfo.',
  '.obdhhhhhdfo.',
  '.ofdhlllhdfo.',
  '.ofdhhhhhdfo.',
  '..odhlllhdo..',
  '..odhhhhddo..',
  '..odhhhhddo..',
  '...odhhhdo...',
  '...oddddho...',
];
const back = [
  '.....ooo.....',
  '....ohhho....',
  '...ohlllho...',
  '...ohdddho...',
  '....odddo....',
  '....odddo....',
  '...ohhchho...',
  '...oBBBBBo...',
  '..odBbbBBdo..',
  '.ofdoBBBodho.',
  '.osdobbbodfo.',
  '.ofdoBbBodfo.',
  '.ofdoBBBodfo.',
  '.ofdobbbodfo.',
  '..odobbbodo..',
  '..odBBBBBdo..',
  '...odhhhdo...',
  '...oddddho...',
];
const side = [
  '.....ooo.....',
  '....ohhho....',
  '...ohllhho...',
  '...ohhfffo...',
  '....odfffo...',
  '....odfffo...',
  '...obohhco...',
  '..oBBohhhho..',
  '..obBodhho...',
  '..obBodhfso..',
  '..obBodhffo..',
  '..obBodhhho..',
  '..obBodhhho..',
  '..obBodhhdo..',
  '...obodhhdo..',
  '...obdhhhdo..',
  '....odhhdo...',
  '....odddho...',
];
// Map scale is deliberately smaller than the portrait: a 7 × 11 pixel
// traveller sits below a cottage's eaves instead of matching its roof height.
// A three-pixel head, broad torso and short, one-pixel-wide legs keep the
// proportions compact without a large head or chunky boots.
const mapFront = [
  '..hhh..',
  '..hfh..',
  '..fff..',
  '.hhchh.',
  'dhhhhhd',
  'fhhhhhf',
  'fhhlhdf',
  'shhhhdf',
  '.dhhhd.',
];
const mapBack = [
  '..hhh..',
  '..hlh..',
  '..ddd..',
  '.hhchh.',
  '.hhdhh.',
  'fbbBBbf',
  'fbbBbbf',
  'fbbbbbf',
  '.dhhhd.',
];
const mapSide = [
  '..hhh..',
  '..hff..',
  '..dff..',
  '.bhch..',
  '.bhhhhd',
  'bBbhhs.',
  'bBbhhf.',
  'bbbhhd.',
  '..dhdd.',
];
export const WALK_FRAME_COUNT = 8;
const WALK_CYCLE_DISTANCE = 1.2;
// Contact, weight down, passing, rise; then the opposite foot repeats.
const walkCycle = [
  { stride: 2, bob: 0, leftLift: 0, rightLift: 0 },
  { stride: 1, bob: 1, leftLift: 0, rightLift: 1 },
  { stride: 0, bob: 0, leftLift: 0, rightLift: 1 },
  { stride: -1, bob: 0, leftLift: 0, rightLift: 1 },
  { stride: -2, bob: 0, leftLift: 0, rightLift: 0 },
  { stride: -1, bob: 1, leftLift: 1, rightLift: 0 },
  { stride: 0, bob: 0, leftLift: 1, rightLift: 0 },
  { stride: 1, bob: 0, leftLift: 1, rightLift: 0 },
];
export function drawMapExplorerSprite(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  facing: Facing = 'south',
  phase = -1,
) {
  x = Math.round(x);
  y = Math.round(y);
  const walking = phase >= 0;
  const pose = walkCycle[Math.floor(Math.max(0, phase)) % WALK_FRAME_COUNT];
  const sideView = facing === 'east' || facing === 'west';
  const mirror = facing === 'west' ? -1 : 1;
  const bob = walking ? pose.bob : 0;
  const lean = walking && sideView ? 1 : 0;
  const dot = (dx: number, dy: number, color: string) => {
    ctx.fillStyle = color;
    ctx.fillRect(x + dx * mirror, y + dy, 1, 1);
  };
  // Short limbs remain single-pixel strokes, including diagonal poses.
  const limb = (
    ax: number,
    ay: number,
    bx: number,
    by: number,
    color: string,
  ) => {
    const steps = Math.max(Math.abs(bx - ax), Math.abs(by - ay), 1);
    for (let i = 0; i <= steps; i++)
      dot(
        Math.round(ax + ((bx - ax) * i) / steps),
        Math.round(ay + ((by - ay) * i) / steps),
        color,
      );
  };
  const leg = (hip: number, foot: number, lift: number, color: string) => {
    limb(hip + lean, -2 + bob, foot, -lift, color);
    dot(foot, -lift, palette.o);
  };
  const sideArm = (near: boolean) => {
    const swing = Math.round(pose.stride * 0.75) * (near ? -1 : 1);
    const shoulder = lean + (near ? 1 : -1);
    const handX = lean + swing;
    const handY = -3 + bob - (swing > 0 ? 1 : 0);
    limb(shoulder, -6 + bob, handX, handY - 1, near ? palette.h : palette.d);
    dot(handX, handY, near ? palette.f : palette.s);
  };
  ctx.fillStyle = '#172f2e55';
  ctx.fillRect(x - 3, y, 6, 1);
  if (walking) {
    if (sideView) {
      // Far limbs are behind the body; the leading arm crosses its silhouette.
      leg(0, lean - pose.stride, pose.rightLift, palette.o);
      sideArm(false);
      leg(0, lean + pose.stride, pose.leftLift, palette.p);
    } else {
      const spread = pose.stride === 0 ? 1 : 2;
      leg(-1, -spread, pose.leftLift, palette.p);
      leg(1, spread, pose.rightLift, palette.p);
    }
  }
  const rows =
    facing === 'north' ? mapBack : facing === 'south' ? mapFront : mapSide;
  for (let row = 0; row < rows.length; row++)
    for (let col = 0; col < rows[row].length; col++) {
      const color = palette[rows[row][col]];
      if (!color) continue;
      // Replace the idle hands with articulated arms while walking.
      if (
        walking &&
        (sideView
          ? col === 5 && (row === 5 || row === 6)
          : (col === 0 || col === 6) && row >= 5 && row <= 7)
      )
        continue;
      dot(col - 3 + lean, row - 10 + bob, color);
    }
  if (walking) {
    if (sideView) sideArm(true);
    else
      for (const side of [-1, 1]) {
        const handY = -3 + bob + side * Math.sign(pose.stride);
        limb(side * 3, -6 + bob, side * 3, handY - 1, palette.h);
        dot(side * 3, handY, facing === 'north' ? palette.s : palette.f);
      }
  } else {
    // Stop on a balanced stance, with both short feet on the ground.
    for (const side of [-1, 1]) {
      dot(side * 2, -1, palette.p);
      dot(side * 2, 0, palette.o);
    }
  }
}
export function drawExplorerSprite(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  facing: Facing = 'south',
  phase = 0,
) {
  const gait = Math.floor(phase) % 4;
  const walking = phase >= 0;
  const bob = walking && (gait === 1 || gait === 3) ? -1 : 0;
  x = Math.round(x);
  y = Math.round(y);
  ctx.fillStyle = '#172f2e55';
  ctx.fillRect(x - 5, y - 1, 10, 2);
  const rows = facing === 'north' ? back : facing === 'south' ? front : side;
  for (let row = 0; row < rows.length; row++)
    for (let col = 0; col < rows[row].length; col++) {
      const color = palette[rows[row][col]];
      if (!color) continue;
      ctx.fillStyle = color;
      ctx.fillRect(
        x + (facing === 'west' ? 12 - col : col) - 6,
        y - 21 + row + bob,
        1,
        1,
      );
    }
  ctx.fillStyle = palette.p;
  const left = walking && gait === 1 ? -1 : walking && gait === 3 ? 1 : 0;
  ctx.fillRect(x - 3, y - 3 + left, 1, 2);
  ctx.fillRect(x + 2, y - 3 - left, 1, 2);
  ctx.fillStyle = palette.o;
  ctx.fillRect(x - 3, y - 1 + left, 1, 1);
  ctx.fillRect(x + 2, y - 1 - left, 1, 1);
}
export function explorerPhase(explorer: Explorer) {
  // Distance drives cadence: slow terrain slows the gait; running speeds it
  // up. No wall-clock animation can keep stepping against a blocked route.
  return explorer.moving
    ? Math.floor((explorer.distance / WALK_CYCLE_DISTANCE) * WALK_FRAME_COUNT) %
        WALK_FRAME_COUNT
    : -1;
}
