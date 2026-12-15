# Sample models

Five models, each written as one [sculta](https://github.com/wrong-nebula/sculta) script. Only the scripts are here: `geumul make` builds the model from one.

| script | area | what | size (m) | triangles |
|---|---|---|---|---|
| `espresso-machine.sculta` | corporate | A countertop espresso machine in enamel green, with a steel fascia, a pressure gauge, a walnut-handled portafilter, a steam wand and a cup on its saucer | 0.35 × 0.43 × 0.42 | 24,894 |
| `pavilion.sculta` | architecture | A Korean garden pavilion (jeongja) on a granite platform, with red columns, teal painted woodwork and a tiled roof whose eaves sweep up at the corners | 7.90 × 5.47 × 7.95 | 42,026 |
| `floating-island.sculta` | video games | A floating island with a crooked stone watchtower, trees, a pond and a waterfall, and glowing crystals in the rock | 12.69 × 14.62 × 11.47 | 22,584 |
| `knot-sculpture.sculta` | art | A bronze trefoil knot with a green patina inner face, on a pale stone plinth | 0.81 × 1.90 × 0.78 | 26,628 |
| `dna-helix.sculta` | science | A display model of B-DNA with 24 color-coded base pairs, on a brass rod and a walnut base | 0.19 × 0.60 × 0.19 | 41,440 |

Sizes are width × height × depth of the built model, which is upright (+Y). The scripts are written Z-up in meters.

Make one in a project of your own, not in this checkout:

```bash
geumul install --sculta                 # once
cp assets/samples/pavilion.sculta ~/my-project/models/
cd ~/my-project
geumul make models/pavilion.sculta      # models/pavilion.glb
geumul render models/pavilion.glb --view 3/4
```

The numbers above are from sculta 0.4.7. sculta is GPL-3.0 and stays a program of its own. These scripts are geumul's, under its license.
