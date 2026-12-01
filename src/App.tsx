import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Canvas, KIND_COLOR, type DocApi, type Tool } from './Canvas'
import { deleteJoint, disconnectJoint, emptyDoc, withJoints, type Doc } from './doc'
import { JOINT_KINDS, isPosed, resetPose, setKind, type JointKind } from './kinematics/skeleton'
import { Scene } from './render/scene'
import { segmentPerson, splitByBones } from './segmentation/auto'

const MAX_SIDE = 2560
const HISTORY_LIMIT = 100

const TOOLS: { id: Tool; label: string; hint: string }[] = [
  { id: 'select', label: 'Select / Pose', hint: 'Drag a joint to pose it (IK). Roots stay fixed. Drag empty space to pan.' },
  { id: 'joint', label: 'Joint', hint: 'Click image to place the chosen joint. Drag a joint to reposition it.' },
  { id: 'bone', label: 'Bone', hint: 'Click parent joint, then child joint. Esc cancels.' },
  { id: 'brush', label: 'Brush', hint: 'Select a bone (its child joint), then paint its body region. Alt = erase.' },
  { id: 'polygon', label: 'Polygon', hint: 'Click points, click first point / Enter / double-click to close. Backspace undoes a point, Esc cancels.' },
]

interface History {
  past: Doc[]
  present: Doc
  future: Doc[]
}

function loadImage(file: File): Promise<HTMLCanvasElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      const k = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight))
      const c = document.createElement('canvas')
      c.width = Math.round(img.naturalWidth * k)
      c.height = Math.round(img.naturalHeight * k)
      c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height)
      URL.revokeObjectURL(url)
      resolve(c)
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('Could not decode image'))
    }
    img.src = url
  })
}

export function App() {
  const [scene, setScene] = useState<Scene | null>(null)
  const [hist, setHist] = useState<History>({ past: [], present: emptyDoc, future: [] })
  const [tool, setTool] = useState<Tool>('select')
  const [selected, setSelected] = useState<number | null>(null)
  const [kind, setKind_] = useState<JointKind>('shoulder')
  const [brushSize, setBrushSize] = useState(24)
  const [erase, setErase] = useState(false)
  const [showSkeleton, setShowSkeleton] = useState(true)
  const [showRegions, setShowRegions] = useState(false)
  const [showOriginal, setShowOriginal] = useState(false)
  const [fitToken, setFitToken] = useState(0)
  const [exportCanvas, setExportCanvas] = useState<HTMLCanvasElement | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const doc = hist.present

  const api: DocApi = useMemo(
    () => ({
      set: (d) => setHist((h) => ({ ...h, present: d })),
      checkpoint: () =>
        setHist((h) => ({ past: [...h.past, h.present].slice(-HISTORY_LIMIT), present: h.present, future: [] })),
      apply: (d) =>
        setHist((h) => ({ past: [...h.past, h.present].slice(-HISTORY_LIMIT), present: d, future: [] })),
    }),
    [],
  )
  const undo = useCallback(
    () => setHist((h) => (h.past.length ? { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future] } : h)),
    [],
  )
  const redo = useCallback(
    () => setHist((h) => (h.future.length ? { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) } : h)),
    [],
  )

  const open = async (file: File | undefined) => {
    if (!file) return
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return setError('Use a JPG, PNG or WebP image.')
    try {
      const canvas = await loadImage(file)
      setError('')
      setScene(new Scene(canvas))
      setHist({ past: [], present: emptyDoc, future: [] })
      setSelected(null)
      setTool('select')
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e))
    }
  }

  const selectTool = (t: Tool) => {
    // Rig and region editing happen in the rest pose.
    if (t !== 'select' && isPosed(doc.joints)) api.apply(withJoints(doc, resetPose(doc.joints)))
    setTool(t)
  }

  const autoRegions = async () => {
    if (!scene) return
    setBusy(true)
    setError('')
    try {
      const person = await segmentPerson(scene.image)
      const masks = splitByBones(person, scene.width, scene.height, doc.joints)
      if (!Object.keys(masks).length) setError('No person found near the bones. Check joint placement.')
      else {
        api.apply({ ...doc, masks })
        setShowRegions(true)
      }
    } catch (e) {
      setError(`Auto regions failed: ${e instanceof Error ? e.message : e}`)
    } finally {
      setBusy(false)
    }
  }

  const removeSelected = () => selected !== null && (api.apply(deleteJoint(doc, selected)), setSelected(null))

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'SELECT') return
      const mod = e.ctrlKey || e.metaKey
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        e.shiftKey ? redo() : undo()
      } else if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault()
        redo()
      } else if (e.key === 'Delete') removeSelected()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  const sel = doc.joints.find((j) => j.id === selected)
  const hint = TOOLS.find((t) => t.id === tool)!.hint
  const needsBone = (tool === 'brush' || tool === 'polygon') && !(sel && sel.parent !== null)

  return (
    <div
      className="app"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        open(e.dataTransfer.files[0])
      }}
    >
      <header className="bar">
        <strong>ImagePose</strong>
        <button onClick={() => fileInput.current?.click()}>{scene ? 'Replace image' : 'Upload image'}</button>
        <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => { open(e.target.files?.[0]); e.target.value = '' }} />
        <span className="sep" />
        {TOOLS.map((t) => (
          <button key={t.id} className={tool === t.id ? 'on' : ''} disabled={!scene} onClick={() => selectTool(t.id)}>
            {t.label}
          </button>
        ))}
        <span className="sep" />
        <button disabled={!hist.past.length} onClick={undo}>Undo</button>
        <button disabled={!hist.future.length} onClick={redo}>Redo</button>
        <button disabled={!isPosed(doc.joints)} onClick={() => api.apply(withJoints(doc, resetPose(doc.joints)))}>Reset pose</button>
        <button disabled={!scene || busy || !doc.joints.some((j) => j.parent !== null)} onClick={autoRegions}>
          {busy ? 'Segmenting…' : 'Auto regions'}
        </button>
        <button disabled={!doc.joints.length} onClick={() => { api.apply(emptyDoc); setSelected(null) }}>Clear skeleton</button>
        <button disabled={!scene} onClick={() => setFitToken((n) => n + 1)}>Fit view</button>
        <button
          disabled={!scene}
          className={showOriginal ? 'on' : ''}
          onPointerDown={() => setShowOriginal(true)}
          onPointerUp={() => setShowOriginal(false)}
          onPointerLeave={() => setShowOriginal(false)}
        >
          Hold: original
        </button>
        <span className="grow" />
        <button className="primary" disabled={!scene} onClick={() => scene && setExportCanvas(scene.renderExport(doc))}>Export…</button>
      </header>

      <main className="main">
        <section className="work">
          {scene ? (
            <Canvas
              scene={scene}
              doc={doc}
              api={api}
              tool={tool}
              selected={selected}
              onSelect={setSelected}
              kind={kind}
              onJointPlaced={() => setKind_((k) => JOINT_KINDS[(JOINT_KINDS.indexOf(k) + 1) % JOINT_KINDS.length])}
              brushSize={brushSize}
              erase={erase}
              showSkeleton={showSkeleton}
              showRegions={showRegions}
              showOriginal={showOriginal}
              fitToken={fitToken}
            />
          ) : (
            <div className="empty" onClick={() => fileInput.current?.click()}>
              <p>Drop a photo here or click to upload</p>
              <small>JPG · PNG · WebP — stays in your browser</small>
            </div>
          )}
          {error && <div className="error">{error}</div>}
        </section>

        <aside className="side">
          {scene && (
            <>
              <p className="hint">{hint}</p>
              {needsBone && <p className="warn">Select a joint that has a parent (a bone) to edit its region.</p>}
              {tool === 'joint' && (
                <label>
                  Joint to place
                  <select value={kind} onChange={(e) => setKind_(e.target.value as JointKind)}>
                    {JOINT_KINDS.map((k) => <option key={k}>{k}</option>)}
                  </select>
                </label>
              )}
              {(tool === 'brush' || tool === 'polygon') && (
                <>
                  {tool === 'brush' && (
                    <label>
                      Brush size {brushSize}px
                      <input type="range" min={2} max={200} value={brushSize} onChange={(e) => setBrushSize(+e.target.value)} />
                    </label>
                  )}
                  <label className="row">
                    <input type="checkbox" checked={erase} onChange={(e) => setErase(e.target.checked)} /> Erase mode
                  </label>
                </>
              )}
              <label className="row"><input type="checkbox" checked={showSkeleton} onChange={(e) => setShowSkeleton(e.target.checked)} /> Show skeleton</label>
              <label className="row"><input type="checkbox" checked={showRegions} onChange={(e) => setShowRegions(e.target.checked)} /> Show regions</label>

              <h4>Joints</h4>
              {!doc.joints.length && <p className="muted">None yet. Use the Joint tool.</p>}
              <ul className="joints">
                {doc.joints.map((j) => (
                  <li key={j.id} className={j.id === selected ? 'on' : ''} onClick={() => setSelected(j.id)}>
                    <i style={{ background: KIND_COLOR[j.kind] }} />
                    {j.kind} #{j.id}
                    <small>{j.parent === null ? 'root' : `→ #${j.parent}`}{doc.masks[j.id] ? ' · region' : ''}</small>
                  </li>
                ))}
              </ul>
              {sel && (
                <div className="props">
                  <label>
                    Type
                    <select value={sel.kind} onChange={(e) => api.apply(withJoints(doc, setKind(doc.joints, sel.id, e.target.value as JointKind)))}>
                      {JOINT_KINDS.map((k) => <option key={k}>{k}</option>)}
                    </select>
                  </label>
                  <div className="buttons">
                    <button disabled={sel.parent === null} onClick={() => api.apply(disconnectJoint(doc, sel.id))}>Disconnect</button>
                    <button disabled={!doc.masks[sel.id]} onClick={() => { const { [sel.id]: _, ...masks } = doc.masks; api.apply({ ...doc, masks }) }}>Clear region</button>
                    <button onClick={removeSelected}>Delete</button>
                  </div>
                </div>
              )}
              <p className="muted small">
                Wheel zoom · Space/right/middle drag pan · Ctrl+Z / Ctrl+Shift+Z · Del removes joint.
                Joint, bone and region tools work in rest pose (pose resets on switch).
              </p>
            </>
          )}
        </aside>
      </main>

      {exportCanvas && <ExportDialog canvas={exportCanvas} onClose={() => setExportCanvas(null)} />}
    </div>
  )
}

function ExportDialog({ canvas, onClose }: { canvas: HTMLCanvasElement; onClose(): void }) {
  const url = useMemo(() => canvas.toDataURL('image/png'), [canvas])
  return (
    <div className="modal" onClick={onClose}>
      <div className="dialog" onClick={(e) => e.stopPropagation()}>
        <h3>Export preview</h3>
        <img src={url} alt="Export preview" />
        <p className="muted small">{canvas.width} × {canvas.height} PNG</p>
        <div className="buttons">
          <a className="btn primary" href={url} download="imagepose.png" onClick={onClose}>Download PNG</a>
          <button onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  )
}
