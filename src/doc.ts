import { type Joint, removeJoint, disconnect, connect } from './kinematics/skeleton'
import type { Mask } from './segmentation/mask'

/** Editable document: skeleton + one region mask per bone (keyed by the bone's child joint id). */
export interface Doc {
  joints: Joint[]
  masks: Record<number, Mask>
}

export const emptyDoc: Doc = { joints: [], masks: {} }

/** Drop masks whose bone no longer exists (joint gone or has no parent). */
export function prune(doc: Doc): Doc {
  const valid = new Set(doc.joints.filter((j) => j.parent !== null).map((j) => j.id))
  const keys = Object.keys(doc.masks).map(Number)
  if (keys.every((k) => valid.has(k))) return doc
  return { ...doc, masks: Object.fromEntries(keys.filter((k) => valid.has(k)).map((k) => [k, doc.masks[k]])) }
}

export const withJoints = (doc: Doc, joints: Joint[]): Doc => (joints === doc.joints ? doc : prune({ ...doc, joints }))

export const deleteJoint = (doc: Doc, id: number) => withJoints(doc, removeJoint(doc.joints, id))
export const disconnectJoint = (doc: Doc, id: number) => withJoints(doc, disconnect(doc.joints, id))
export const connectJoints = (doc: Doc, parent: number, child: number) => withJoints(doc, connect(doc.joints, parent, child))
