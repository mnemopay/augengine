/**
 * Arena geometry for the simulation: a rectangle of walkable ground plus axis-aligned box
 * obstacles. Some obstacles are finisher props (a wall, a railing, a generator cabinet): a
 * held enemy near one can be slammed into it. Collision is circle-vs-box push-out, which is all
 * a melee crowd needs and keeps the fight deterministic and headless (no physics engine).
 */

/** Free-form prop kind ("wall", "railing", "generator", "shutter", "crate", "pillar", ...): the view picks the look and sound by it. */
export type PropKind = string;

export interface Prop {
  id: string;
  kind: PropKind;
  /** Box centre and half extents on the ground plane. */
  x: number;
  z: number;
  hw: number;
  hd: number;
  /** Height (view only). */
  h: number;
  /** A held enemy can be slammed into it. */
  finisher: boolean;
  /** Short verb for the prompt, e.g. "SLAM". */
  prompt?: string;
  /** A flying body smashes it (MeleeRules.launch): it leaves the arena's collision. */
  breakable?: boolean;
}

export interface ArenaDef {
  name: string;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  props: Prop[];
  playerSpawn: [number, number];
  /** Where enemies walk in from. */
  enemySpawns: Array<[number, number]>;
}

/** Signed distance from point to the box surface (negative inside) and the outward normal. */
export function boxDistance(p: Prop, x: number, z: number): { d: number; nx: number; nz: number } {
  const dx = x - p.x, dz = z - p.z;
  const qx = Math.abs(dx) - p.hw, qz = Math.abs(dz) - p.hd;
  if (qx > 0 || qz > 0) {
    const ox = Math.max(qx, 0), oz = Math.max(qz, 0);
    const d = Math.hypot(ox, oz);
    return { d, nx: (ox * Math.sign(dx)) / (d || 1), nz: (oz * Math.sign(dz)) / (d || 1) };
  }
  // Inside: push out along the shallower axis.
  if (qx > qz) return { d: qx, nx: Math.sign(dx) || 1, nz: 0 };
  return { d: qz, nx: 0, nz: Math.sign(dz) || 1 };
}

/** Push a circle out of every prop and keep it inside the arena. Returns true if it touched a solid. */
export function collide(arena: ArenaDef, pos: { x: number; z: number }, r: number): boolean {
  let touched = false;
  for (const p of arena.props) {
    const { d, nx, nz } = boxDistance(p, pos.x, pos.z);
    if (d < r) {
      pos.x += nx * (r - d);
      pos.z += nz * (r - d);
      touched = true;
    }
  }
  if (pos.x < arena.minX + r) { pos.x = arena.minX + r; touched = true; }
  if (pos.x > arena.maxX - r) { pos.x = arena.maxX - r; touched = true; }
  if (pos.z < arena.minZ + r) { pos.z = arena.minZ + r; touched = true; }
  if (pos.z > arena.maxZ - r) { pos.z = arena.maxZ - r; touched = true; }
  return touched;
}

/**
 * The finisher prop a held enemy (at hx, hz) can be slammed into, seen from the player at
 * (px, pz) facing `yaw`: the nearest finisher prop within `reach` of the held enemy whose
 * closest point lies within `arcDeg` of the player's facing.
 */
export function finisherPropFor(arena: ArenaDef, px: number, pz: number, yaw: number, hx: number, hz: number, reach: number, arcDeg: number): { prop: Prop; cx: number; cz: number } | null {
  let best: { prop: Prop; cx: number; cz: number } | null = null;
  let bestD = Infinity;
  const fx = Math.sin(yaw), fz = Math.cos(yaw);
  const cosMax = Math.cos(((arcDeg / 2) * Math.PI) / 180);
  for (const p of arena.props) {
    if (!p.finisher) continue;
    const { d } = boxDistance(p, hx, hz);
    if (d > reach || d >= bestD) continue;
    // Closest point on the box to the held enemy.
    const cx = Math.max(p.x - p.hw, Math.min(p.x + p.hw, hx));
    const cz = Math.max(p.z - p.hd, Math.min(p.z + p.hd, hz));
    const vx = cx - px, vz = cz - pz;
    const l = Math.hypot(vx, vz);
    if (l > 1e-4 && (vx * fx + vz * fz) / l < cosMax) continue;
    best = { prop: p, cx, cz };
    bestD = d;
  }
  return best;
}
