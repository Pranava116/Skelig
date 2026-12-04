import { useEffect, useRef } from 'react'
import type { Doc } from './doc'
import { withJoints } from './doc'
import { addJoint, computePose, connect, dragJoint, isPosed, moveRest, type JointKind, type Vec } from './kinematics/skeleton'
import { editMask, maskOverlay, polygonShape, strokeShape } from './segmentation/mask'
import type { Scene } from './render/scene'

export type Tool = 'select' | 'joint' | 'bone' | 'brush' | 'polygon'

export interface DocApi {
  /** live update, no history entry */
  set(doc: Doc): void
  /** push the current doc onto the undo stack */
  checkpoint(): void
  /** checkpoint + set */
  apply(doc: Doc): void
}

export const KIND_COLOR: Record<JointKind, string> = {
  shoulder: '#ff6b6b',
  elbow: '#ffa94d',
  wrist: '#ffd43b',
  hip: '#4dabf7',
  knee: '#38d9a9',
  ankle: '#b197fc',
}
const REGION_COLORS: [number, number, number][] = [
  [255, 99, 132], [54, 162, 235], [255, 206, 86], [75, 192, 192], [153, 102, 255], [255, 159, 64],
]

interface Props {
  scene: Scene
  doc: Doc
  api: DocApi
  tool: Tool
  selected: number | null
  onSelect(id: number | null): void
  kind: JointKind
  onJointPlaced(): void
  brushSize: number
  erase: boolean
  showSkeleton: boolean
  showRegions: boolean
  showOriginal: boolean
  fitToken: number
}

type Gesture =
  | { type: 'pan'; sx: number; sy: number; tx: number; ty: number; moved: boolean }
  | { type: 'pose'; id: number; off: Vec; started: boolean }
  | { type: 'move'; id: number; off: Vec; started: boolean }
  | { type: 'brush'; pts: Vec[]; erase: boolean }

const HIT = 11

export function Canvas(props: Props) {
  const ref = useRef<HTMLCanvasElement>(null)
  const P = useRef(props)
  P.current = props
  const view = useRef({ scale: 1, tx: 0, ty: 0 })
  const gesture = useRef<Gesture | null>(null)
  const mouse = useRef<Vec | null>(null)
  const polygon = useRef<Vec[]>([])
  const pending = useRef<number | null>(null)
  const space = useRef(false)
  const raf = useRef(0)

  const schedule = () => {
    cancelAnimationFrame(raf.current)
    raf.current = requestAnimationFrame(draw)
  }

  const fit = () => {
    const c = ref.current
    if (!c) return
    const { width, height } = c.getBoundingClientRect()
    const s = Math.min((width - 40) / P.current.scene.width, (height - 40) / P.current.scene.height, 1)
    view.current = {
      scale: s,
      tx: (width - P.current.scene.width * s) / 2,
      ty: (height - P.current.scene.height * s) / 2,
    }
    schedule()
  }

  const toImage = (sx: number, sy: number): Vec => ({
    x: (sx - view.current.tx) / view.current.scale,
    y: (sy - view.current.ty) / view.current.scale,
  })
  const local = (e: { clientX: number; clientY: number }) => {
    const r = ref.current!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }

  const hitJoint = (img: Vec): number | null => {
    const { pos } = computePose(P.current.doc.joints)
    let best: number | null = null
    let bd = HIT / view.current.scale
    for (const [id, p] of pos) {
      const d = Math.hypot(p.x - img.x, p.y - img.y)
      if (d <= bd) {
        bd = d
        best = id
      }
    }
    return best
  }

  function draw() {
    const c = ref.current
    if (!c) return
    const p = P.current
    const dpr = window.devicePixelRatio || 1
    const ctx = c.getContext('2d')!
    const { scale, tx, ty } = view.current
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.fillStyle = '#16181d'
    ctx.fillRect(0, 0, c.width, c.height)
    ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * tx, dpr * ty)
    ctx.imageSmoothingQuality = 'high'
    p.scene.draw(ctx, p.doc, p.showOriginal)
    ctx.strokeStyle = '#444'
    ctx.lineWidth = 1 / scale
    ctx.strokeRect(0, 0, p.scene.width, p.scene.height)
    if (p.showOriginal) return

    const segmenting = p.tool === 'brush' || p.tool === 'polygon'
    if ((segmenting || p.showRegions) && !isPosed(p.doc.joints)) {
      Object.entries(p.doc.masks).forEach(([k, m]) => {
        const id = Number(k)
        ctx.globalAlpha = id === p.selected ? 0.6 : 0.3
        ctx.drawImage(maskOverlay(m, p.scene.width, p.scene.height, REGION_COLORS[id % REGION_COLORS.length]), 0, 0)
      })
      ctx.globalAlpha = 1
    }

    if (p.showSkeleton) {
      const { pos } = computePose(p.doc.joints)
      ctx.lineCap = 'round'
      for (const j of p.doc.joints) {
        if (j.parent === null) continue
        const a = pos.get(j.parent)
        const b = pos.get(j.id)
        if (!a || !b) continue
        const active = j.id === p.selected
        ctx.strokeStyle = active ? '#fff' : 'rgba(255,255,255,0.75)'
        ctx.lineWidth = (active ? 4 : 3) / scale
        ctx.beginPath()
        ctx.moveTo(a.x, a.y)
        ctx.lineTo(b.x, b.y)
        ctx.stroke()
      }
      if (pending.current !== null && mouse.current && p.tool === 'bone') {
        const a = pos.get(pending.current)
        if (a) {
          const m = toImage(mouse.current.x, mouse.current.y)
          ctx.setLineDash([6 / scale, 5 / scale])
          ctx.strokeStyle = '#fff'
          ctx.lineWidth = 2 / scale
          ctx.beginPath()
          ctx.moveTo(a.x, a.y)
          ctx.lineTo(m.x, m.y)
          ctx.stroke()
          ctx.setLineDash([])
        }
      }
      for (const j of p.doc.joints) {
        const q = pos.get(j.id)!
        const sel = j.id === p.selected
        ctx.beginPath()
        ctx.arc(q.x, q.y, (sel ? 8 : 6) / scale, 0, Math.PI * 2)
        ctx.fillStyle = KIND_COLOR[j.kind]
        ctx.fill()
        ctx.lineWidth = (sel ? 3 : 1.5) / scale
        ctx.strokeStyle = sel ? '#fff' : '#111'
        ctx.stroke()
        if (j.id === pending.current) {
          ctx.beginPath()
          ctx.arc(q.x, q.y, 13 / scale, 0, Math.PI * 2)
          ctx.setLineDash([4 / scale, 3 / scale])
          ctx.strokeStyle = '#fff'
          ctx.lineWidth = 1.5 / scale
          ctx.stroke()
          ctx.setLineDash([])
        }
      }
    }

    // Tool previews.
    const g = gesture.current
    if (g?.type === 'brush') {
      ctx.globalAlpha = 0.5
      ctx.strokeStyle = g.erase ? '#f33' : '#3f6'
      strokeShape(g.pts, p.brushSize)(ctx)
      ctx.globalAlpha = 1
    }
    if (p.tool === 'brush' && mouse.current) {
      const m = toImage(mouse.current.x, mouse.current.y)
      ctx.beginPath()
      ctx.arc(m.x, m.y, p.brushSize / 2, 0, Math.PI * 2)
      ctx.strokeStyle = '#fff'
      ctx.lineWidth = 1 / scale
      ctx.stroke()
    }
    if (p.tool === 'polygon' && polygon.current.length) {
      const pts = polygon.current
      ctx.strokeStyle = p.erase ? '#f33' : '#3f6'
      ctx.lineWidth = 2 / scale
      ctx.beginPath()
      pts.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)))
      if (mouse.current) {
        const m = toImage(mouse.current.x, mouse.current.y)
        ctx.lineTo(m.x, m.y)
      }
      ctx.stroke()
      pts.forEach((q, i) => {
        ctx.beginPath()
        ctx.arc(q.x, q.y, (i ? 3 : 6) / scale, 0, Math.PI * 2)
        ctx.fillStyle = '#fff'
        ctx.fill()
      })
    }
  }

  const commitPolygon = () => {
    const p = P.current
    const pts = polygon.current
    polygon.current = []
    if (pts.length >= 3 && p.selected !== null && p.doc.joints.find((j) => j.id === p.selected)?.parent != null) {
      p.api.apply({ ...p.doc, masks: editMask(p.doc.masks, p.selected, p.scene.width, p.scene.height, polygonShape(pts), p.erase) })
    }
    schedule()
  }

  const down = (e: React.PointerEvent) => {
    const p = P.current
    const c = ref.current!
    const s = local(e)
    const img = toImage(s.x, s.y)
    c.setPointerCapture(e.pointerId)
    if (e.button === 1 || e.button === 2 || space.current) {
      gesture.current = { type: 'pan', sx: s.x, sy: s.y, tx: view.current.tx, ty: view.current.ty, moved: false }
      return
    }
    if (e.button !== 0) return
    const hit = hitJoint(img)
    const posOf = (id: number) => computePose(p.doc.joints).pos.get(id)!

    switch (p.tool) {
      case 'select':
        if (hit !== null) {
          p.onSelect(hit)
          const q = posOf(hit)
          gesture.current = { type: 'pose', id: hit, off: { x: q.x - img.x, y: q.y - img.y }, started: false }
        } else gesture.current = { type: 'pan', sx: s.x, sy: s.y, tx: view.current.tx, ty: view.current.ty, moved: false }
        break
      case 'joint':
        if (hit !== null) {
          p.onSelect(hit)
          const q = posOf(hit)
          gesture.current = { type: 'move', id: hit, off: { x: q.x - img.x, y: q.y - img.y }, started: false }
        } else if (img.x >= 0 && img.y >= 0 && img.x <= p.scene.width && img.y <= p.scene.height) {
          const joints = addJoint(p.doc.joints, p.kind, img)
          p.api.apply(withJoints(p.doc, joints))
          p.onSelect(joints[joints.length - 1].id)
          p.onJointPlaced()
        }
        break
      case 'bone':
        if (hit === null) pending.current = null
        else if (pending.current === null) {
          pending.current = hit
          p.onSelect(hit)
        } else if (pending.current === hit) pending.current = null
        else {
          const joints = connect(p.doc.joints, pending.current, hit)
          if (joints !== p.doc.joints) p.api.apply(withJoints(p.doc, joints))
          p.onSelect(hit)
          pending.current = null
        }
        break
      case 'brush':
        gesture.current = { type: 'brush', pts: [img], erase: p.erase || e.altKey }
        break
      case 'polygon': {
        const pts = polygon.current
        if (pts.length >= 3 && Math.hypot(pts[0].x - img.x, pts[0].y - img.y) < HIT / view.current.scale) commitPolygon()
        else pts.push(img)
        break
      }
    }
    schedule()
  }

  const move = (e: React.PointerEvent) => {
    const p = P.current
    const s = local(e)
    mouse.current = s
    const g = gesture.current
    const img = toImage(s.x, s.y)
    if (g?.type === 'pan') {
      if (Math.hypot(s.x - g.sx, s.y - g.sy) > 3) g.moved = true
      view.current.tx = g.tx + s.x - g.sx
      view.current.ty = g.ty + s.y - g.sy
    } else if (g?.type === 'pose') {
      if (!g.started) {
        p.api.checkpoint()
        g.started = true
      }
      const target = { x: img.x + g.off.x, y: img.y + g.off.y }
      p.api.set(withJoints(p.doc, dragJoint(p.doc.joints, g.id, target)))
    } else if (g?.type === 'move') {
      if (!g.started) {
        p.api.checkpoint()
        g.started = true
      }
      p.api.set(withJoints(p.doc, moveRest(p.doc.joints, g.id, { x: img.x + g.off.x, y: img.y + g.off.y })))
    } else if (g?.type === 'brush') {
      g.pts.push(img)
    }
    schedule()
  }

  const up = (e: React.PointerEvent) => {
    const p = P.current
    const g = gesture.current
    gesture.current = null
    ref.current?.releasePointerCapture(e.pointerId)
    if (g?.type === 'pan' && !g.moved && p.tool === 'select' && e.button === 0) p.onSelect(null)
    if (g?.type === 'brush' && p.selected !== null && p.doc.joints.find((j) => j.id === p.selected)?.parent != null) {
      p.api.apply({
        ...p.doc,
        masks: editMask(p.doc.masks, p.selected, p.scene.width, p.scene.height, strokeShape(g.pts, p.brushSize), g.erase),
      })
    }
    schedule()
  }

  // Wheel zoom needs a non-passive listener.
  useEffect(() => {
    const c = ref.current!
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const s = local(e)
      const v = view.current
      const k = Math.min(20, Math.max(0.05, v.scale * Math.pow(1.0015, -e.deltaY))) / v.scale
      v.tx = s.x - (s.x - v.tx) * k
      v.ty = s.y - (s.y - v.ty) * k
      v.scale *= k
      schedule()
    }
    c.addEventListener('wheel', wheel, { passive: false })
    const ro = new ResizeObserver(() => {
      const r = c.getBoundingClientRect()
      const dpr = window.devicePixelRatio || 1
      c.width = Math.round(r.width * dpr)
      c.height = Math.round(r.height * dpr)
      schedule()
    })
    ro.observe(c)
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT' || (e.target as HTMLElement)?.tagName === 'SELECT') return
      if (e.code === 'Space') {
        space.current = e.type === 'keydown'
        if (e.type === 'keydown') e.preventDefault()
      }
      if (e.type !== 'keydown') return
      if (e.key === 'Enter' && P.current.tool === 'polygon') commitPolygon()
      if (e.key === 'Escape') {
        polygon.current = []
        pending.current = null
        schedule()
      }
      if (e.key === 'Backspace' && P.current.tool === 'polygon') {
        polygon.current.pop()
        schedule()
      }
    }
    window.addEventListener('keydown', key)
    window.addEventListener('keyup', key)
    return () => {
      c.removeEventListener('wheel', wheel)
      ro.disconnect()
      window.removeEventListener('keydown', key)
      window.removeEventListener('keyup', key)
      cancelAnimationFrame(raf.current)
    }
  }, [])

  useEffect(fit, [props.scene, props.fitToken])
  useEffect(() => {
    const scene = props.scene
    scene.onUpdate = schedule
    return () => {
      scene.onUpdate = null
    }
  }, [props.scene])
  useEffect(() => {
    polygon.current = []
    pending.current = null
  }, [props.tool, props.selected === null])
  useEffect(schedule)

  return (
    <canvas
      ref={ref}
      className="stage"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerLeave={() => {
        mouse.current = null
        schedule()
      }}
      onDoubleClick={() => P.current.tool === 'polygon' && polygon.current.length >= 3 && commitPolygon()}
      onContextMenu={(e) => e.preventDefault()}
    />
  )
}
