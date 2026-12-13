# Project memory

## Product intent & audience

- First-person 3D bedroom walkthrough built with Vite + React + Babylon.js, edited solely in `src/App.tsx`.
- Optimized for touch (mobile-first): left joystick to move, right-side drag to look; must run 30–60 fps on a mid-range Android phone.
- Future direction: additional rooms will be added later using the same rules and shared helpers.

## Brand personality & voice

- Low-poly but moody night-time atmosphere: dark blue-grey tones, warm/cool light contrast, subtle fog and vignette.

## Visual design & UX direction

- Real-world scale: 1 Babylon unit = 1 metre; `EYE_HEIGHT = 1.65`.
- Room 5 × 6 × 2.8 m with realistic furniture dimensions (bed 1.6×2.0, sofa 2.0×0.9 seat 0.45, etc.).
- Wallpaper texture tiled 1/m with subtle stains; wooden plank floor at real scale.
- Wall items restricted to: framed pictures, 2 cloth-shade wall lamps, window with curtains, door, skirting board, crown trim. No decorative black boxes/plates.
- Mood/quality: ACES tone mapping (~1.4 exposure, 1.15 contrast), Exp2 fog ~0.02 dark blue-grey, vignette edge ≤ 0.4.
- Lighting pattern: ≤ 4 real lights (hemispheric ambient, warm ceiling point light, cool moonlight spot from window, weak bedside lamp); other lamps are emissive only.

## Decisions, constraints & rationale

- Only `src/App.tsx` may be edited; no new project, no enemies/flashlight/extra rooms yet.
- Fullscreen landscape flow with touch controls is a fixed constraint.
- Movement: `MOVE_SPEED = 1.1`, joystick dead zone 12%, speed curve `MOVE_SPEED * strength^1.4`, exponential velocity smoothing (`1 - e^(-delta*8)`); keyboard shares the same speed.
- Camera: no gravity, `position.y` pinned to `EYE_HEIGHT` each frame, y-free cameraDirection, delta clamped to 0.05 s; look drag applies once per touch move, no post-release smoothing.
- Anti-flicker/z-fighting rules: overlays offset ≥ 0.01 m, smooth two-sine light flicker (±5%), never `Math.random` per frame, PCF shadows (1024, low quality) from one light only, no material/texture/hardware-scaling changes in the render loop.
- Furniture pattern: every piece is a TransformNode with origin at y = 0, grounded via `getHierarchyBoundingVectors()` + shift, wall-intersection check, `checkCollisions = true` with invisible box collider.
- Reusable helpers `createRoom` / `addFurniture` / `groundFurniture` exist so future rooms can't reintroduce scale, floating, collider, or lighting problems; any new room must follow the same rule set (metre scale, EYE_HEIGHT, grounded nodes, colliders, no decorative wall boxes, no per-frame random values, 0.01 m offsets, ≤ 4 real lights).
- Typecheck and build pass after the latest rework.

## Open questions & assumptions

- Assumed default Vite starter context is outdated; project is now a Babylon scene with the implemented bedroom.
- Unresolved: when/how new rooms will be added and whether the previously flagged dependency security updates should be applied.
- Unknown: any explicit product goals, audience details, or branding beyond the moody night aesthetic.