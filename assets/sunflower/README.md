# Sunflower

A still sample: a sunflower 1.85 m tall, made by an agent with [sculta](https://github.com/wrong-nebula/sculta) from a script, then added to geumul and placed like any other model.

| part | what |
|---|---|
| seed head | 1,500 seeds in the sunflower's spiral, green in the middle, then brown, then near black, with a ring of gold at the edge |
| petals | 34, in two layers, each a little different in length, width, droop and color |
| stem | tapers and arches into the back of the head, with a closed bud on a side branch |
| leaves | 7, veined, the lowest one turning yellow |

It is 0.76 × 1.85 × 0.64 m, upright (+Y), with 57 colors and no textures: 157,928 triangles, most of them the seeds.

Make it again with `npx -y sculta-3d@0.4.7 eval --scene --out sunflower.glb assets/sunflower/sunflower.sculta`. The script is written Z-up in meters; sculta writes the .glb Y-up, and sculta 0.4.7 makes the same file byte for byte. Only the script and the model it made are here, not sculta itself (GPL-3.0). The Library's mock shows this file: `web/public/mock/models/sunflower.glb` links to it.
