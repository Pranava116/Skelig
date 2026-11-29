export interface Vec {
  x: number
  y: number
}

export const JOINT_KINDS = ['shoulder', 'elbow', 'wrist', 'hip', 'knee', 'ankle'] as const
export type JointKind = (typeof JOINT_KINDS)[number]

/**
 * Skeleton joint. `rest` is the bind pose position. The current pose is stored
 * as `delta`: rotation (radians) of the bone parent->joint relative to its
 * rest direction, on top of the parent's accumulated rotation. Bone lengths are
 * therefore preserved by construction; positions come from forward kinematics.
 * Root joints (parent === null) never move in pose mode.
 */
export interface Joint {
  id: number
  kind: JointKind
  rest: Vec
  parent: number | null
  delta: number
}

export interface PoseResult {
  pos: Map<number, Vec>
  /** accumulated rotation of the bone parent->joint (0 for roots) */
  acc: Map<number, number>
}

const dist = (a: Vec, b: Vec) => Math.hypot(b.x - a.x, b.y - a.y)
const angle = (a: Vec, b: Vec) => Math.atan2(b.y - a.y, b.x - a.x)
const cross = (a: Vec, b: Vec) => a.x * b.y - a.y * b.x

export const byId = (joints: Joint[]) => new Map(joints.map((j) => [j.id, j]))

export function computePose(joints: Joint[]): PoseResult {
  const map = byId(joints)
  const pos = new Map<number, Vec>()
  const acc = new Map<number, number>()
  const visit = (j: Joint, depth: number): void => {
    if (pos.has(j.id)) return
    const p = j.parent === null ? undefined : map.get(j.parent)
    if (!p || depth > joints.length) {
      pos.set(j.id, { ...j.rest })
      acc.set(j.id, 0)
      return
    }
    visit(p, depth + 1)
    const a = (acc.get(p.id) ?? 0) + j.delta
    const th = angle(p.rest, j.rest) + a
    const len = dist(p.rest, j.rest)
    const pp = pos.get(p.id)!
    pos.set(j.id, { x: pp.x + len * Math.cos(th), y: pp.y + len * Math.sin(th) })
    acc.set(j.id, a)
  }
  joints.forEach((j) => visit(j, 0))
  return { pos, acc }
}

export const isPosed = (joints: Joint[]) => joints.some((j) => j.delta !== 0)

export const resetPose = (joints: Joint[]): Joint[] =>
  isPosed(joints) ? joints.map((j) => (j.delta === 0 ? j : { ...j, delta: 0 })) : joints

/**
 * Drag `id` towards `target`. Parent fixed. With a grandparent: analytic
 * two-link IK (the middle joint is solved, keeping its current bend side).
 * With only a parent: single-link rotation. Roots do not move.
 */
export function dragJoint(joints: Joint[], id: number, target: Vec): Joint[] {
  const map = byId(joints)
  const j = map.get(id)
  const p = j && j.parent !== null ? map.get(j.parent) : undefined
  if (!j || !p) return joints
  const { pos, acc } = computePose(joints)
  const patch = new Map<number, number>()

  const g = p.parent !== null ? map.get(p.parent) : undefined
  if (!g) {
    // One link: rotate bone p->j towards target.
    patch.set(j.id, angle(pos.get(p.id)!, target) - angle(p.rest, j.rest) - (acc.get(p.id) ?? 0))
  } else {
    const G = pos.get(g.id)!
    const P = pos.get(p.id)!
    const J = pos.get(j.id)!
    const l1 = dist(g.rest, p.rest)
    const l2 = dist(p.rest, j.rest)
    const eps = 1e-3 * (l1 + l2)
    const dx = target.x - G.x
    const dy = target.y - G.y
    const dRaw = Math.hypot(dx, dy)
    const d = Math.min(Math.max(dRaw, Math.abs(l1 - l2) + eps), l1 + l2 - eps)
    const u = dRaw > 1e-9 ? { x: dx / dRaw, y: dy / dRaw } : { x: 1, y: 0 }
    const a = (l1 * l1 - l2 * l2 + d * d) / (2 * d)
    const h = Math.sqrt(Math.max(0, l1 * l1 - a * a))
    // Keep the bend on the side it is currently on (fallback: rest side).
    let side = Math.sign(cross({ x: J.x - G.x, y: J.y - G.y }, { x: P.x - G.x, y: P.y - G.y }))
    if (Math.abs(side) < 1e-9) {
      side = Math.sign(cross({ x: j.rest.x - g.rest.x, y: j.rest.y - g.rest.y }, { x: p.rest.x - g.rest.x, y: p.rest.y - g.rest.y })) || 1
    }
    // perpendicular of u is (-u.y, u.x)
    const E = { x: G.x + a * u.x - side * h * u.y, y: G.y + a * u.y + side * h * u.x }
    const T = { x: G.x + u.x * d, y: G.y + u.y * d }

    const deltaP = angle(G, E) - angle(g.rest, p.rest) - (acc.get(g.id) ?? 0)
    const accP = (acc.get(g.id) ?? 0) + deltaP
    patch.set(p.id, deltaP)
    patch.set(j.id, angle(E, T) - angle(p.rest, j.rest) - accP)
  }

  return joints.map((x) => (patch.has(x.id) ? { ...x, delta: patch.get(x.id)! } : x))
}

let idCounter = 1
export const nextJointId = (joints: Joint[]) => {
  idCounter = Math.max(idCounter, ...joints.map((j) => j.id + 1))
  return idCounter++
}

export const addJoint = (joints: Joint[], kind: JointKind, at: Vec): Joint[] => [
  ...resetPose(joints),
  { id: nextJointId(joints), kind, rest: at, parent: null, delta: 0 },
]

export const moveRest = (joints: Joint[], id: number, at: Vec): Joint[] =>
  joints.map((j) => (j.id === id ? { ...j, rest: at } : j))

export const setKind = (joints: Joint[], id: number, kind: JointKind): Joint[] =>
  joints.map((j) => (j.id === id ? { ...j, kind } : j))

export function isAncestor(joints: Joint[], ancestor: number, of: number): boolean {
  const map = byId(joints)
  let cur: number | null = of
  for (let i = 0; cur !== null && i <= joints.length; i++) {
    if (cur === ancestor) return true
    cur = map.get(cur)?.parent ?? null
  }
  return false
}

/** Make `parent` the parent of `child`. Rejects self-links and cycles. */
export function connect(joints: Joint[], parent: number, child: number): Joint[] {
  if (parent === child || isAncestor(joints, child, parent)) return joints
  return resetPose(joints).map((j) => (j.id === child ? { ...j, parent, delta: 0 } : j))
}

export const disconnect = (joints: Joint[], child: number): Joint[] =>
  resetPose(joints).map((j) => (j.id === child ? { ...j, parent: null } : j))

export const removeJoint = (joints: Joint[], id: number): Joint[] =>
  resetPose(joints)
    .filter((j) => j.id !== id)
    .map((j) => (j.parent === id ? { ...j, parent: null } : j))
