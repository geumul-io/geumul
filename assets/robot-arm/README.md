# Robot arm

A small animated sample: a four-joint arm (turret, shoulder, elbow, wrist, two fingers) with three clips, made in Blender for the viewer's clip bar and the Library's Animation facet.

| clip | length | what |
|---|---|---|
| Idle | 4.0 s | a slow sway, loops |
| Wave | 2.0 s | raises the forearm and waves three times |
| Pick | 4.7 s | turns, reaches down, grips, lifts, turns back, lets go |

Rebuild with `blender -b --factory-startup -P assets/robot-arm/build.py -- <out dir>` (Blender 5.2). It writes `robot-arm.glb` and `ball.glb`; the ball is the Library's mock bouncing ball (`web/public/mock/models/ball.glb`).
