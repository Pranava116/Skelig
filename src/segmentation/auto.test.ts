import { describe, expect, it } from 'vitest'
import { splitByBones } from './auto'
import type { Joint } from '../kinematics/skeleton'

const j = (id: number, x: number, y: number, parent: number | null): Joint => ({ id, kind: 'shoulder', rest: { x, y }, parent, delta: 0 })

describe('splitByBones', () => {
  const w = 40
  const h = 20
  const joints = [j(1, 5, 10, null), j(2, 20, 10, 1), j(3, 35, 10, 2)]

  it('splits a person mask exclusively between bones', () => {
    const person = new Uint8Array(w * h).fill(255)
    const masks = splitByBones(person, w, h, joints)
    expect(Object.keys(masks).sort()).toEqual(['2', '3'])
    for (let i = 0; i < w * h; i++) expect((masks[2][i] ? 1 : 0) + (masks[3][i] ? 1 : 0)).toBeLessThanOrEqual(1)
    expect(masks[2][10 * w + 10]).toBe(255)
    expect(masks[3][10 * w + 30]).toBe(255)
  })

  it('ignores pixels outside the person mask and far from bones', () => {
    const person = new Uint8Array(w * h)
    person[0] = 255 // corner, far from every bone
    expect(splitByBones(person, w, h, joints)).toEqual({})
  })
})
