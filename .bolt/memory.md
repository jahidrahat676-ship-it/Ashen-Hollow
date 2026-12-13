# Project memory

## Product intent & audience

- First-person 3D room walkthrough built with Vite + React + Babylon.js, edited solely in `src/App.tsx`.
- Optimized for touch (mobile-first): left joystick to move, right-side drag to look; must run 30–60 fps on a mid-range Android phone.
- Room is evolving from bedroom toward a Victorian hallway aesthetic with horror-game-screenshot look; must be clearly visible from anywhere (no dark walls, no unreadable furniture). Future rooms will follow the same rules and shared helpers.

## Brand personality & voice

- Victorian, moody, horror-tinged realism: visible detail everywhere, blue damask + dark wood + cream palette, low-but-present darkness rather than black voids.

## Visual design & UX direction

- Real-world scale: 1 Babylon unit = 1 metre; `EYE_HEIGHT = 1.65`; room 7.5 × 9 × 2.8 m.
- Brightened "readable Victorian" palette (explicit user-specified values):
  - Wallpaper: medium dusty blue damask — base `#5c6f8f`, pattern `#7186a8`, darker accents `#4a5b78`; wall stains greatly reduced.
  - Wainscoting/lower panel & trim: medium-dark wood brown `#5a3a28`.
  - Sofas/armchair cream `#d8cdb4`; wood furniture `#6b4429`; rug brighter red `#8a2f2f`; picture frames gold `#c9a24a`.
- Emissive rule: every furniture and wall material gets small emissive ≈ 0.08 × its own color so nothing renders fully black.
- Lighting (exact, ≤ 4 real lights, no per-frame randomness): hemispheric ambient intensity 1.1, diffuse (0.75, 0.8, 0.9), groundColor (0.4, 0.37, 0.36); ceiling point light intensity 1.8 range 14 (flicker base matched); moonlight spot intensity 1.6 range 14; bedside lamp intensity 0.7 range 5 (flicker base matched).
- Post/mood: exposure 2.0, contrast 1.0; Exp2 fog density 0.005, color (0.14, 0.16, 0.2); clearColor (0.06, 0.08, 0.11); very light vignette — rgba(0,0,0,0.08) at 80%, rgba(0,0,0,0.2) at 100%.
- Movement: `MOVE_SPEED = 3.2` (keyboard and joystick), joystick curve `strength^1.1`, velocity smoothing `1 - exp(-delta * 12)`.
- Player starts at (0, EYE_HEIGHT, -3.4).

## Decisions, constraints & rationale

- Only `src/App.tsx` (and `.bolt/memory.md`) may be edited.
- Fullscreen landscape flow with touch controls is a fixed constraint.
- Camera: no gravity, `position.y` pinned to `EYE_HEIGHT` each frame, y-free cameraDirection, delta clamped to 0.05 s; look drag applies once per touch move, no post-release smoothing; joystick dead zone 12%.
- Anti-flicker/z-fighting rules: overlays offset ≥ 0.01 m, smooth two-sine light flicker (±5%) only, never `Math.random` per frame, PCF shadows (1024, low quality) from one light only, no material/texture/hardware-scaling changes in the render loop.
- Furniture pattern: TransformNode with origin at y = 0, grounded via `getHierarchyBoundingVectors()` + shift, wall-intersection check, `checkCollisions = true` with invisible box collider; wall-relative placement tracks `halfW`/`halfL`.
- Helpers `createRoom` / `addFurniture` / `groundFurniture` enforce scale, grounding, colliders, lighting, and emissive-floor rules for future rooms.
- Damask wallpaper + wood wainscoting was chosen by user to give a readable Victorian look; dimmest-night values were deliberately raised so the scene reads like a horror-game screenshot.
- Typecheck and build pass after the latest lighting/material rework.

## Open questions & assumptions

- Exact Victorian hallway set-dressing (mirrors, paintings placement) beyond the stated wall-item list is still being refined; oval mirrors and framed paintings must be easy to see from anywhere.
- Unresolved: when/how new rooms will be added and whether previously flagged dependency security updates should be applied.
- Unknown: any explicit product goals, audience details, or branding beyond the Victorian horror aesthetic.