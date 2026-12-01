# ImagePose

A browser-based tool for posing people in photographs. Upload a photo, place skeleton joints on the body, paint the body part each bone controls, then drag a joint. Inverse kinematics moves the skeleton and the photo deforms to follow.

Everything runs locally in the browser. Photos are never uploaded anywhere.

## Quick start

```bash
npm install
npm run dev      # development server
npm run build    # typecheck + production build into dist/
npm test         # unit tests (kinematics)
```

Requires Node 18+ and a modern desktop browser.

## How to use

The image only moves once the skeleton has bones and each bone has a painted region.

1. **Upload** a JPG, PNG or WebP image (click the button or drag a file onto the page).
2. **Joint tool**: click the image to place joints (for example shoulder, elbow, wrist). The joint type advances automatically; change it in the side panel. Drag an existing joint to reposition it.
3. **Bone tool**: click a parent joint, then its child joint to connect them. Connect shoulder to elbow and elbow to wrist. The first joint of a chain is the root and stays fixed when posing.
4. **Brush / Polygon tool**: select a bone by clicking its child joint in the side-panel list (the elbow selects the upper arm, the wrist selects the forearm). Paint or outline the body part that bone controls. Hold Alt, or tick "Erase mode", to remove area. Turn on "Show regions" to check coverage.
   Shortcut: **Auto regions** (toolbar) segments the person (local MediaPipe selfie model) and splits it among the bones by nearest distance. Refine with brush/polygon.
5. **Select / Pose tool**: drag a joint. Dragging the wrist solves the elbow position with two-link IK while the shoulder stays put, and the painted regions deform.
6. **Export**: opens a preview, then downloads a PNG.

Dragging joints in the Joint tool only edits the rig's rest position; it does not move the image. Use the Select / Pose tool for that.

### Controls

| Action | Input |
| --- | --- |
| Zoom | Mouse wheel |
| Pan | Space + drag, middle or right mouse drag, or drag empty space in Select tool |
| Undo / redo | Ctrl+Z / Ctrl+Shift+Z (or Ctrl+Y) |
| Delete selected joint | Delete key |
| Cancel bone or polygon in progress | Esc |
| Close polygon | Click first point, Enter, or double-click |
| Remove last polygon point | Backspace |
| Compare with original | Hold the "Hold: original" button |

Other toolbar actions: Reset pose, Clear skeleton, Fit view, Replace image.

## How it works

- **Skeleton** (`src/kinematics/skeleton.ts`): joints form a parent-child hierarchy. The pose is stored as one rotation per joint, so bone lengths are preserved by construction. Dragging a joint with a grandparent uses an analytic two-link IK solver that keeps the current bend side. Roots never move.
- **Segmentation** (`src/segmentation/mask.ts`): each bone owns one binary mask, edited with a brush or polygon. Regions are exclusive; painting into one bone removes those pixels from the others.
- **Rendering** (`src/render/`): each region becomes a triangle mesh. Vertices are skinned to the bone's own, parent and child bones with inverse-distance weights, so joints bend smoothly. Triangles are drawn as affine-textured patches on a 2D canvas. The area under each region is filled in from its surroundings by diffusion so the original limb does not show through.
- **UI** (`src/App.tsx`, `src/Canvas.tsx`): React and TypeScript with a custom canvas interaction layer. Undo and redo keep snapshots of the skeleton, pose and masks.

The kinematics and segmentation modules do not depend on each other; only `src/render/scene.ts` joins them.

## Limitations (V1)

- Joints and regions are placed manually. There is no automatic pose detection or segmentation.
- Hidden areas are not reconstructed. The background fill under a moved limb is a blurry approximation, not inpainting.
- Large bends and overlapping limbs can produce distortion and volume loss. There is no muscle or clothing modelling.
- Images larger than 2560 px on the longest side are downscaled on upload, so exports are at that working resolution.
- Joint, bone and region tools work in the rest pose; switching to them resets any current pose.
- Only PNG export is supported.

## Possible future work

Automatic joint detection, AI segmentation (such as SAM 2), inpainting for occluded areas, full-body rigs, pose timelines, and GIF or video export.
