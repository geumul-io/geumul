// The scene format as the studio and the mock read and write it: lengths,
// paths, reading and checking a file, writing a value into one, and describing
// a change. geumul-cli has the same writer, held to the same cases
// (tests/test_edit.py).
import { describe, expect, it } from "vitest";
import { describeChange, diffScenes } from "./changes.ts";
import { applySceneEdits, parseAssignment } from "./edit.ts";
import { formatPath, parsePath } from "./paths.ts";
import { toMetres } from "./units.ts";
import { readScene } from "./validate.ts";

const errors = (text: string, exists?: (f: string) => boolean) =>
  readScene(text, { exists })
    .problems.filter((p) => p.level === "error")
    .map((p) => (p.path ? `${p.path}: ${p.message}` : p.message));

const warnings = (text: string) =>
  readScene(text)
    .problems.filter((p) => p.level === "warn")
    .map((p) => `${p.path}: ${p.message}`);

const MINIMAL = `{
  // a comment, as JSON with comments allows
  "geumul": 1,
  "objects": { "cube": { "build": { "primitive": "box", "size": "20cm" } } },
  "lights": { "sun": { "type": "directional", "intensity": 3 } },
}`;

describe("lengths", () => {
  it("reads bare numbers in the file's units, and strings with their own", () => {
    expect(toMetres(2, "m")).toBe(2);
    expect(toMetres(44, "cm")).toBeCloseTo(0.44);
    expect(toMetres("44cm", "m")).toBeCloseTo(0.44);
    expect(toMetres("1.2 m", "mm")).toBeCloseTo(1.2);
    expect(toMetres("-3mm", "m")).toBeCloseTo(-0.003);
    expect(toMetres("2in", "m")).toBeCloseTo(0.0508);
  });

  it("says what's wrong with a length that isn't one", () => {
    expect(toMetres("44 apples", "m")).toMatch(/isn't a length/);
    expect(toMetres(true, "m")).toMatch(/must be a length/);
  });
});

describe("paths", () => {
  it("round-trips plain names, indices and names that need quoting", () => {
    for (const p of [["lights", "key", "intensity"], ["objects", "seat", "at", 1], ["objects", "key light", "at"]]) {
      expect(parsePath(formatPath(p))).toEqual(p);
    }
    expect(formatPath(["objects", "key light", "at", 0])).toBe('objects["key light"].at.0');
  });
});

describe("reading a scene", () => {
  it("fills in defaults and converts units", () => {
    const { scene, problems } = readScene(MINIMAL);
    expect(problems).toEqual([]);
    expect(scene!.objects.cube.build).toEqual({ primitive: "box", size: [0.2, 0.2, 0.2] });
    expect(scene!.objects.cube.at).toEqual([0, 0, 0]);
    expect(scene!.look).toEqual({ toneMapping: "pbr-neutral", exposure: 0 });
    expect(scene!.camera.view).toBe("iso");
  });

  it("reads the design doc's example scene", () => {
    const { scene, problems } = readScene(`{
      "geumul": 1, "units": "m", "up": "+y",
      "objects": {
        "seat": { "source": "parts/seat.glb", "at": [0, "44cm", 0], "material": "oak" },
        "back": { "source": "parts/back.glb", "at": [0, "63cm", "-22cm"], "rotate": [-8, 0, 0], "material": "oak" }
      },
      "materials": {
        "oak": { "baseColor": "#b7864f", "roughness": 0.55, "baseColorTexture": "textures/oak.png" },
        "steel": { "baseColor": "#9aa0a6", "roughness": 0.3, "metallic": 1 }
      },
      "lights": {
        "key": { "type": "spot", "color": "#fff4e8", "intensity": 900, "at": ["1.2m", "1.8m", "1.5m"], "target": "seat", "shadow": true },
        "sun": { "type": "directional", "intensity": 3, "direction": [-0.4, -1, -0.3] }
      },
      "environment": { "hdri": "studio", "intensity": 1, "rotate": 0 },
      "look": { "toneMapping": "pbr-neutral", "exposure": 0 },
      "camera": { "view": "iso", "fit": 0.8, "fov": 35, "size": [1600, 1200], "background": "transparent" },
      "checks": { "size": ["46cm", "82cm", "51cm"], "tolerance": "1%" }
    }`);
    expect(problems.filter((p) => p.level === "error")).toEqual([]);
    expect(scene!.objects.back.at[2]).toBeCloseTo(-0.22);
    expect(scene!.lights.key.target).toBe("seat");
  });

  it("names the line and column when the file isn't JSON", () => {
    expect(errors('{\n  "geumul": 1,\n  "objects": { "a": }\n}')).toEqual(["line 3, column 21: expected a value"]);
  });

  it("gives one error per problem, each with its path", () => {
    expect(
      errors(`{
        "geumul": 1,
        "objects": {
          "seat": { "source": "seat.glb", "material": "oak", "at": [0, "tall", 0] },
          "both": { "source": "a.glb", "build": { "primitive": "box" } },
          "blob": { "build": { "primitive": "blob" } }
        },
        "materials": { "wire": { "roughness": 2, "baseColor": "blue" } },
        "lights": { "key": { "type": "area" }, "spot": { "type": "spot", "target": "nothing" } },
        "camera": { "view": "sideways" }
      }`, (f) => f !== "seat.glb"),
    ).toEqual([
      'materials.wire.baseColor: must be a hex color such as "#d9d9d9"',
      "materials.wire.roughness: must be between 0 and 1",
      "objects.seat.source: no such file seat.glb",
      'objects.seat.at.1: "tall" isn\'t a length; write a number, or one with a unit such as "44cm"',
      "objects.both: has both source and build; give it one",
      "objects.blob.build.primitive: must be one of box, sphere, cylinder, cone, torus, plane",
      'lights.key.type: must be "point", "spot" or "directional" (glTF\'s light types)',
      'objects.seat.material: no material named "oak" in materials',
      'lights.spot.target: no object named "nothing"',
      "camera.view: must be one of front, back, left, right, top, iso, or [azimuth, elevation] in degrees",
    ]);
  });

  it("refuses a missing version and a path outside the project", () => {
    expect(errors(`{ "objects": { "a": { "source": "/etc/a.glb" } } }`)).toEqual([
      'geumul: missing; the first line should be "geumul": 1',
      "objects.a.source: must be a path inside the project, not an absolute path or URL",
    ]);
  });

  it("warns, without failing, about fields it doesn't know and half-metal materials", () => {
    const text = `{ "geumul": 1, "colour": "red",
      "objects": { "a": { "build": { "primitive": "sphere", "radius": 1, "size": 2 } } },
      "materials": { "m": { "metallic": 0.5 } },
      "lights": { "l": { "type": "point" } } }`;
    expect(readScene(text).scene).toBeDefined();
    expect(warnings(text)).toEqual([
      "colour: isn't a scene field; Geumul ignores it",
      "materials.m.metallic: is between 0.1 and 0.9; real materials are metal (1) or not (0)",
      "objects.a.build.size: isn't a sphere field; expected radius",
    ]);
  });

  it("checks each variant against its base, and won't let one add an object", () => {
    expect(
      errors(`{ "geumul": 1,
        "objects": { "a": { "build": { "primitive": "box" } } },
        "lights": { "l": { "type": "point" } },
        "variants": {
          "A": { "objects": { "a": { "at": [0, "1m", 0] } } },
          "B": { "objects": { "new": { "build": { "primitive": "box" } } } },
          "C": { "lights": { "l": { "intensity": -1 } } }
        } }`),
    ).toEqual([
      'variants.B.objects.new: the base scene has no object named "new"; a variant can only change what\'s there',
      "variants.C → lights.l.intensity: must be at least 0",
    ]);
  });

  it("says a scale must be more than 0, not at least the least number above it", () => {
    expect(errors(`{ "geumul": 1, "objects": { "a": { "build": { "primitive": "box" }, "scale": 0 } } }`)).toEqual(["objects.a.scale: must be more than 0"]);
    expect(errors(`{ "geumul": 1, "objects": { "a": { "build": { "primitive": "box" }, "scale": [1, -2, 1] } } }`)).toEqual(["objects.a.scale.1: must be more than 0"]);
  });
});

describe("writing a scene", () => {
  const FILE = `{
  // the logo scene
  "geumul": 1,
  "objects": {
    "net": { "source": "parts/net.glb", "at": [0, "44cm", 0] } // the wire net
  },
  "lights": {
    "key": { "type": "spot", "intensity": 900 /* candela */ }
  }
}
`;

  it("changes only the value it names, keeping comments and layout", () => {
    const out = applySceneEdits(FILE, [{ path: ["lights", "key", "intensity"], value: 5 }]);
    expect(out).toBe(FILE.replace("900", "5"));
  });

  it("writes a list on one line", () => {
    const out = applySceneEdits(FILE, [{ path: ["objects", "net", "at"], value: [0, "50cm", 0] }]);
    expect(out).toBe(FILE.replace('[0, "44cm", 0]', '[0, "50cm", 0]'));
    expect(applySceneEdits(FILE, [{ path: ["objects", "net", "at", 1], value: "1m" }])).toBe(FILE.replace('"44cm"', '"1m"'));
  });

  it("adds a value that isn't there, indented as the file is", () => {
    const out = applySceneEdits(FILE, [{ path: ["look", "exposure"], value: 1 }]);
    expect(out).toContain('"look": {\n    "exposure": 1\n  }');
    expect(out).toContain("// the wire net");
    expect(readScene(out).scene!.look.exposure).toBe(1);
  });

  it("adds a key to an object written on one line, on that line", () => {
    const out = applySceneEdits(FILE, [{ path: ["lights", "key", "color"], value: "#fff4e8" }]);
    expect(out).toBe(FILE.replace('"intensity": 900 /* candela */ }', '"intensity": 900, "color": "#fff4e8" /* candela */ }'));
    const empty = '{ "geumul": 1, "look": {} }';
    expect(applySceneEdits(empty, [{ path: ["look", "exposure"], value: 1 }])).toBe('{ "geumul": 1, "look": { "exposure": 1 } }');
  });

  it("adds a key to an object over many lines on a line of its own, moving nothing else", () => {
    const file = `{
  "materials": {
    "paper": { "baseColor": "#f2efe8", "roughness": 0.9 } // the floor
  }
}
`;
    const out = applySceneEdits(file, [{ path: ["materials", "wire.red"], value: { baseColor: "#f2b600", roughness: 0.35 } }]);
    expect(out).toBe(`{
  "materials": {
    "paper": { "baseColor": "#f2efe8", "roughness": 0.9 }, // the floor
    "wire.red": { "baseColor": "#f2b600", "roughness": 0.35 }
  }
}
`);
    const crlf = file.replaceAll("\n", "\r\n");
    expect(applySceneEdits(crlf, [{ path: ["materials", "clay"], value: { roughness: 1 } }])).toBe(
      crlf.replace("// the floor\r\n", '// the floor\r\n    "clay": { "roughness": 1 }\r\n').replace("0.9 } //", "0.9 }, //"),
    );
  });

  it("refuses an index into a list that isn't there", () => {
    expect(() => applySceneEdits(FILE, [{ path: ["objects", "net", "rotate", 0], value: 5 }])).toThrow(/no objects.net.rotate/);
  });

  it("reads path=value the way a shell passes it", () => {
    expect(parseAssignment("materials.wire.roughness=0.2")).toEqual({ path: ["materials", "wire", "roughness"], value: 0.2 });
    expect(parseAssignment("lights.key.color=#fff4e8").value).toBe("#fff4e8");
    expect(parseAssignment("objects.net.at=[0, 1, 0]").value).toEqual([0, 1, 0]);
    expect(parseAssignment("objects.net.at.1=44cm")).toEqual({ path: ["objects", "net", "at", 1], value: "44cm" });
    expect(parseAssignment("objects.net.visible=false").value).toBe(false);
    expect(() => parseAssignment("roughness")).toThrow(/path=value/);
  });
});

// The same cases as geumul-cli/tests/test_edit.py's: the two writers take a key out byte for byte alike.
describe("taking a key out (the studio's undo of a value the file didn't have)", () => {
  const REMOVE = `{
  "geumul": 1,
  "look": {
    "exposure": 1, // brighter
    "toneMapping": "pbr-neutral",
    "background": "#000"
  },
  "lights": { "key": { "type": "spot", "intensity": 900 } }
}
`;
  const remove = (text: string, path: (string | number)[]) => applySceneEdits(text, [{ path, value: undefined, remove: true }]);

  it("takes a key out with the comma before it", () => {
    expect(remove(REMOVE, ["look", "background"])).toBe(REMOVE.replace(',\n    "background": "#000"', ""));
    expect(remove(REMOVE, ["lights", "key", "intensity"])).toBe(REMOVE.replace(', "intensity": 900', ""));
  });

  it("takes the first key out up to the next", () => {
    expect(remove(REMOVE, ["look", "exposure"])).toBe(REMOVE.replace('"exposure": 1, // brighter\n    ', ""));
  });

  it("leaves an object it empties as braces", () => {
    expect(remove('{ "geumul": 1, "look": { "exposure": 1 } }', ["look", "exposure"])).toBe('{ "geumul": 1, "look": {} }');
  });

  it("leaves the text alone when the key isn't there", () => {
    expect(remove(REMOVE, ["look", "nope"])).toBe(REMOVE);
    expect(remove(REMOVE, ["nothing", "here"])).toBe(REMOVE);
  });

  it("refuses to take out a list item", () => {
    expect(() => remove('{ "a": [1, 2] }', ["a", 0])).toThrow(/isn't a key of an object/);
  });
});

describe("changes", () => {
  it("lists each changed leaf, with lists as one value", () => {
    const before = { lights: { key: { intensity: 3 } }, objects: { a: { at: [0, 0, 0] } } };
    const after = { lights: { key: { intensity: 5 } }, objects: { a: { at: [0, "1m", 0] }, b: { build: { primitive: "box" } } } };
    const changes = diffScenes(before, after);
    expect(changes.map(describeChange)).toEqual([
      "lights.key.intensity 3 → 5",
      "objects.a.at [0, 0, 0] → [0, 1m, 0]",
      "added objects.b",
    ]);
  });
});
