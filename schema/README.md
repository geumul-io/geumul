# The scene format, as a JSON Schema

`scene.schema.json` describes a `*.scene.json` file as written (JSON Schema draft 2020-12). It was derived from `web/src/scene/types.ts` and `web/src/scene/validate.ts`, and both the studio and the Python CLI read it. Point an editor at it with `"$schema"` in the scene, or through the editor's own settings. The `$id` is where it will be published; it isn't served there yet.

- **A scene is JSONC.** Comments and trailing commas are allowed, so parse it with a JSONC reader before validating.
- **The schema accepts what geumul accepts**, including what geumul only warns about:
  - fields it doesn't know
  - `metallic` between 0.1 and 0.9
  - a scene with no lights and no environment
  - `at` on a directional light, or `direction` on a point or spot light
  - a `build` made by a script, which v0 leaves out
- **Defaults are given as `default`.** geumul fills them in and turns every length into metres.

`parity/run.py --only schema` checks it in two ways:

- Every fixture scene validates.
- For each of the 120 scenes in `parity/schema-cases/`, the schema agrees with `geumul inspect`. `valid-*` must pass both, and `invalid-*` must fail both. `beyond-*` must pass the schema and fail geumul: they are the cases below.

## What a schema can't say

`validate.ts` checks these. A schema can't, so a file that validates can still be refused:

1. **Names that must exist.** `objects.*.material` must be a key of `materials`, and a spot light's `target`, when it is a string, must be a key of `objects`.
2. **Files that must exist.** `source`, `baseColorTexture` and an `environment.hdri` file must exist inside the project. A path starting with `./` or `../` is from the scene's folder; any other is from the project's top. The schema checks only that it is relative, not a URL, and has the right extension.
3. **Variants laid over the base.**
   - A variant can only change the objects, lights and materials the base already has.
   - The base with the variant laid over it must itself be a valid scene. A variant that gives an object a `source` when the base gave it a `build` fails: the object ends up with both.
   - The schema checks only that each variant is an object with no `variants` of its own. Here it is slightly stricter than geumul, which also accepts an empty object nested inside a variant's `variants`.
4. **Positive lengths written as strings.** The schema refuses a minus sign and an all-zero number ("0cm", "0e5mm"). It still accepts a value too small for a double, such as "1e-400cm", which geumul reads as 0 and refuses.
5. **A layout's own rules.**
   - Its `of` must be an object in the scene or a model file that exists, and its `facing`, when it is a string, an object in the scene.
   - Each aisle comes after a seat (or column) number less than `seats` (or `columns`), each more than the one before.
   - Its `names` take only `{of}`, `{row}`, `{seat}` (`{column}` in a grid) and `{n}`, and name each apart. Along a path or scattered, only `{of}` and `{n}`, and `{n}` is a must.
   - It places at most 10,000 objects: `rows` × `seats` (or `columns`); along a path, one more than its length over `pitch`.
