# Sample models

Six models, each written as one [sculta](https://github.com/wrong-nebula/sculta) script. Only the scripts are here: `geumul make` builds the model from one.

| script | area | what | size (m) | triangles |
|---|---|---|---|---|
| `espresso-machine.sculta` | corporate | A countertop espresso machine in enamel green, with a steel fascia, a pressure gauge, a walnut-handled portafilter, a steam wand and a cup on its saucer | 0.35 × 0.43 × 0.42 | 24,894 |
| `pavilion.sculta` | architecture | A Korean garden pavilion (jeongja) on a granite platform, with red columns, teal painted woodwork and a tiled roof whose eaves sweep up at the corners | 7.90 × 5.47 × 7.95 | 42,026 |
| `floating-island.sculta` | video games | A floating island with a crooked stone watchtower, trees, a pond and a waterfall, and glowing crystals in the rock | 12.69 × 14.62 × 11.47 | 22,584 |
| `knot-sculpture.sculta` | art | A bronze trefoil knot with a green patina inner face, on a pale stone plinth | 0.81 × 1.90 × 0.78 | 26,628 |
| `dna-helix.sculta` | science | A display model of B-DNA with 24 color-coded base pairs, on a brass rod and a walnut base | 0.19 × 0.60 × 0.19 | 41,440 |
| `sunflower.sculta` | nature | A sunflower 1.85 m tall: 1,500 seeds in its spiral, 34 petals in two layers, a stem that arches into the head with a bud on a side branch, and 7 veined leaves, the lowest turning yellow | 0.76 × 1.85 × 0.64 | 157,928 |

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

## In the app's mock

The mock (`npm run dev:mock`) and its screenshots show these models, built from the scripts here: no model file is committed. `npm run samples` (web/samples/samples.ts) builds each one that's missing or older than its script into `.cache/samples/`, which is gitignored. dev:mock and `npm run screenshots` run it first. It needs sculta 0.4.7, found as `geumul make` finds it; `geumul install --sculta` gets it.

`samples.json` has a line for each sample: what's written by hand (its `area`, the file `names` and `tags` the mock's busy machine gives it, the render's `view`, and `portrait` for a tall one), and what `npm run samples -- --write` measures (the model's SHA-256, size and stats, and its render's size). The still (`web/public/mock/api/<name>.webp`) and the render (`web/public/mock/thumbs/<name>.png`) are committed.

To add a sample:

1. Put its script here as `<name>.sculta`.
2. Add its line to `samples.json`, with at least `{ "area": "…" }`.
3. Run `npm run samples -- --write <name>`. It builds the model, fills in the line, and makes the still and the render.
4. Commit the script, `samples.json`, and the still and render it made.

The mock then shows it in the showcase project and on the busy machine. The models are byte for byte the same on every machine with sculta 0.4.7; if one isn't, `npm run samples` says so.
