import assert from "node:assert/strict";
import test from "node:test";
import * as semver from "semver";
import { satisfiesSemVerRange } from "../../business/plugins/core/semver.js";

const versions = [
  "0.0.0", "0.0.1", "0.0.3", "0.1.0", "0.2.5",
  "1.0.0", "1.2.0", "1.2.3", "1.2.4", "1.2.9", "1.3.0", "1.99.99",
  "2.0.0", "2.1.0", "3.0.0",
  "0.0.3-beta", "0.1.0-alpha", "1.0.0-rc.1", "1.2.3-alpha",
  "1.2.3-beta", "1.2.3-beta.1", "1.2.3-beta.2", "2.0.0-alpha",
];

const fixedRanges = [
  "1", "1.2", "1.2.3", "1.x", "1.2.x", "1.2.*", "X", "1.X", "1.2.X", "*",
  "^1", "^1.2", "^1.2.3", "^0", "^0.0", "^0.2.1", "^0.0.3", "^1.2.3-beta.1",
  "~1", "~1.2", "~1.2.3", "~1.2.3-beta.1",
  ">=1.2.3", "<=1.2.3", ">1.2.3", "<1.2.3", "=1.2.3",
  ">=1.0.0 <2.0.0", "^1.0.0 || ^2.0.0", "~1.2.3 || >=2.0.0",
  ">=1.2.3-beta.1", ">=1.2.3-beta.1 <2.0.0", "1.2.3-beta.1",
];

/** Deterministic LCG so failures reproduce across runs. */
function createRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function choice<T>(random: () => number, values: readonly T[]): T {
  return values[Math.floor(random() * values.length)]!;
}

function partialVersion(random: () => number): string {
  const major = choice(random, [0, 1, 2, 3]);
  const minor = choice(random, [0, 1, 2, 9]);
  const patch = choice(random, [0, 1, 2, 5]);
  return choice(random, [
    `${major}`,
    `${major}.${minor}`,
    `${major}.${minor}.${patch}`,
  ]);
}

function fullVersion(random: () => number): string {
  return `${choice(random, [0, 1, 2, 3])}.${choice(random, [0, 1, 2, 9])}.${choice(random, [0, 1, 2, 5])}`;
}

function singleRange(random: () => number): string {
  const form = choice(random, ["bare", "wildcard", "caret", "tilde", "comparator"]);
  switch (form) {
    case "bare": return partialVersion(random);
    case "wildcard": {
      const major = choice(random, [0, 1, 2, 3]);
      const minor = choice(random, [0, 1, 2]);
      return choice(random, ["*", "x", `${major}.x`, `${major}.X`, `${major}.${minor}.x`, `${major}.*`]);
    }
    case "caret": return `^${partialVersion(random)}`;
    case "tilde": return `~${partialVersion(random)}`;
    default: {
      const operator = choice(random, [">=", "<=", ">", "<", "="]);
      return `${operator}${fullVersion(random)}`;
    }
  }
}

function generatedRanges(seed: number, count: number): string[] {
  const random = createRandom(seed);
  const ranges = new Set<string>();
  while (ranges.size < count) {
    const form = choice(random, ["single", "intersection", "union"]);
    if (form === "single") {
      ranges.add(singleRange(random));
    } else if (form === "intersection") {
      ranges.add(`${singleRange(random)} ${singleRange(random)}`);
    } else {
      ranges.add(`${singleRange(random)} || ${singleRange(random)}`);
    }
  }
  return [...ranges];
}

test("matches npm semver for the supported fixed range set", () => {
  for (const range of fixedRanges) {
    assert.ok(semver.validRange(range), `fixture range is invalid for npm semver: ${range}`);
    for (const version of versions) {
      assert.equal(
        satisfiesSemVerRange(version, range),
        semver.satisfies(version, range),
        `${version} should ${semver.satisfies(version, range) ? "" : "not "}satisfy ${range}`,
      );
    }
  }
});

test("matches npm semver for deterministic generated ranges", () => {
  for (const range of generatedRanges(0x5eed, 400)) {
    assert.ok(semver.validRange(range), `generated range is invalid for npm semver: ${range}`);
    for (const version of versions) {
      assert.equal(
        satisfiesSemVerRange(version, range),
        semver.satisfies(version, range),
        `${version} should ${semver.satisfies(version, range) ? "" : "not "}satisfy ${range}`,
      );
    }
  }
});
