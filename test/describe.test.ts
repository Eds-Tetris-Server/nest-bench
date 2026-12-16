import { test } from "node:test";
import assert from "node:assert/strict";
import { describePlate, inches } from "../src/import/step/describe.ts";
import type { Plate } from "../src/import/step/index.ts";

test("thicknesses in inches when they are 64ths", () => {
  assert.equal(inches(6.35), '1/4"');
  assert.equal(inches(3.175), '1/8"');
  assert.equal(inches(4.7625), '3/16"');
  assert.equal(inches(25.4), '1"');
  assert.equal(inches(31.75), '1 1/4"');
  assert.equal(inches(6), "");
});

test("a plate in words: size, how it lay, holes, half pockets, which side up, its outline", () => {
  const plate = (over: Partial<Plate>): Plate => ({
    name: "p", body: 0, exact: true,
    part: { id: "p", copies: 1, w: 240.03, h: 121, t: 6.35, up: "fixed", outline: [], holes: [[], []] } as never,
    flat: { x: [1, 0, 0], y: [0, -1, 0], up: [0, 0, -1], min: [0, 0, 0] },
    facts: { pockets: [{ side: "top", depth: 3175, floors: 2 }], slanted: 0, outline: "face" }, ...over,
  });
  assert.deepEqual(describePlate(plate({})), [
    '240.03 × 121 mm, 6.35 mm thick (1/4").',
    "In the file: lying flat, upside down (turned over to lie on its largest face).",
    "2 holes through. Half pockets: 2 at 3.175 mm deep from the top.",
    "One side up: pockets on the top only.",
  ]);
  const side = describePlate(plate({ flat: { x: [1, 0, 0], y: [0, 0, 1], up: [0, -1, 0], min: [0, 0, 0] }, facts: { pockets: [], slanted: 0, outline: "cut" } }));
  assert.equal(side[1], "In the file: standing up, its face along −Y (laid down on it).");
  assert.equal(side[2], "2 holes through. No half pockets.");
  assert.equal(side[3], "One side up: curved faces that aren't upright (rounds, countersinks).");
  assert.match(side[4], /cut at half the thickness/);
  assert.deepEqual(describePlate({ name: "s", body: 1, error: "isn't a solid (a surface or a shell)" }), ["Not a part: isn't a solid (a surface or a shell)."]);
});
