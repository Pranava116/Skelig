import { describe, expect, it } from 'vitest'
import { computePose, connect, dragJoint, type Joint } from './skeleton'

const arm = (): Joint[] => {
  const base: Joint[] = [
    { id: 1, kind: 'shoulder', rest: { x: 0, y: 0 }, parent: null, delta: 0 },
    { id: 2, kind: 'elbow', rest: { x: 100, y: 0 }, parent: null, delta: 0 },
    { id: 3, kind: 'wrist', rest: { x: 200, y: 0 }, parent: null, delta: 0 },
  ]
  return connect(connect(base, 1, 2), 2, 3)
}
const d = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y)

describe('skeleton', () => {
  it('rest pose equals rest positions', () => {
    const { pos } = computePose(arm())
    expect(pos.get(3)!.x).toBeCloseTo(200)
  })

  it('rejects cycles', () => {
    const j = arm()
    expect(connect(j, 3, 1)).toBe(j)
  })

  it('wrist drag: reaches target, keeps lengths, shoulder fixed', () => {
    const j = dragJoint(arm(), 3, { x: 100, y: 100 })
    const { pos } = computePose(j)
    expect(pos.get(1)).toEqual({ x: 0, y: 0 })
    expect(d(pos.get(1)!, pos.get(2)!)).toBeCloseTo(100)
    expect(d(pos.get(2)!, pos.get(3)!)).toBeCloseTo(100)
    expect(d(pos.get(3)!, { x: 100, y: 100 })).toBeLessThan(1e-6)
  })

  it('unreachable target clamps along the line', () => {
    const { pos } = computePose(dragJoint(arm(), 3, { x: 0, y: 1000 }))
    expect(pos.get(3)!.y).toBeGreaterThan(199)
    expect(Math.abs(pos.get(3)!.x)).toBeLessThan(1)
  })

  it('elbow keeps bend side across drags', () => {
    const side = (j: Joint[]) => {
      const { pos } = computePose(j)
      const [g, e, w] = [pos.get(1)!, pos.get(2)!, pos.get(3)!]
      return Math.sign((w.x - g.x) * (e.y - g.y) - (w.y - g.y) * (e.x - g.x))
    }
    const a = dragJoint(arm(), 3, { x: 100, y: 100 })
    const b = dragJoint(a, 3, { x: 100, y: -100 })
    const c = dragJoint(b, 3, { x: -50, y: 20 })
    expect(side(a)).toBe(side(b))
    expect(side(b)).toBe(side(c))
  })

  it('elbow drag rotates single link, wrist follows rigidly', () => {
    const { pos } = computePose(dragJoint(arm(), 2, { x: 0, y: 50 }))
    expect(pos.get(2)!.x).toBeCloseTo(0)
    expect(pos.get(2)!.y).toBeCloseTo(100)
    expect(d(pos.get(2)!, pos.get(3)!)).toBeCloseTo(100)
    expect(pos.get(3)!.y).toBeCloseTo(200)
  })

  it('root does not move', () => {
    const j = arm()
    expect(dragJoint(j, 1, { x: 50, y: 50 })).toBe(j)
  })
})
