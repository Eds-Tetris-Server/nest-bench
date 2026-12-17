import { test } from "node:test";
import assert from "node:assert/strict";
import { LENGTH_UNITS, parseLength, showLength, unitById } from "../src/units.ts";

const mm = unitById("mm"), inch = unitById("in"), ft = unitById("ft"), cm = unitById("cm"), m = unitById("m");

test("a number alone is in the field's unit", () => {
  assert.equal(parseLength("24", inch), 609.6);
  assert.equal(parseLength("609.6", mm), 609.6);
  assert.equal(parseLength("2", ft), 609.6);
  assert.equal(parseLength("61", cm), 610);
  assert.equal(parseLength("1.2", m), 1200);
  assert.equal(parseLength(".5", inch), 12.7);
  assert.equal(parseLength("0,5", inch), 12.7, "a decimal comma");
});

test("a unit typed after the number wins over the field's", () => {
  assert.equal(parseLength("24 in", mm), 609.6);
  assert.equal(parseLength('24"', mm), 609.6);
  assert.equal(parseLength("2ft", mm), 609.6);
  assert.equal(parseLength("2'", mm), 609.6);
  assert.equal(parseLength("610 mm", inch), 610);
  assert.equal(parseLength("61 cm", inch), 610);
  assert.equal(parseLength("2 inches", mm), 50.8);
});

test("fractions: 1/4, 1 1/2", () => {
  assert.equal(parseLength("1/4", inch), 6.35);
  assert.equal(parseLength('1/4"', mm), 6.35);
  assert.equal(parseLength("1 1/2 in", mm), 38.1);
  assert.equal(parseLength("1 1/2", inch), 38.1);
  assert.equal(parseLength("1/0", inch), undefined);
  assert.equal(parseLength("1.5 1/2", inch), undefined);
});

test("negative numbers are read, nonsense is not", () => {
  assert.equal(parseLength("-10", mm), -10);
  for (const t of ["", "abc", "12 parsecs", "1/", "in", "--1"]) assert.equal(parseLength(t, mm), undefined, t);
});

test("shown in the field's unit, rounded so inches don't come out as 23.99999", () => {
  assert.equal(showLength(609.6, inch), "24");
  assert.equal(showLength(609.6, mm), "609.6");
  assert.equal(showLength(6.35, inch), "0.25");
  assert.equal(showLength(1220, ft), "4.00262");
  assert.equal(showLength(1220, m), "1.22");
  assert.equal(showLength(0, inch), "0");
  for (const u of LENGTH_UNITS) for (const v of [0.2, 6.35, 609.6, 2440]) {
    assert.ok(Math.abs(parseLength(showLength(v, u), u)! - v) < 0.01 * (u.id === "ft" ? 1 : 0.1) + 1e-6, `${v} mm in ${u.id}`);
  }
});

test("an unknown unit id is mm", () => assert.equal(unitById("furlong").id, "mm"));
