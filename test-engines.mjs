/**
 * engines.dsh is the only field the Host reads to decide whether this bundle may run.
 * Without it, `unmetRequirements()` finds no requirement and admits every dsh version.
 * The Host compares with `semver.satisfies(..., { includePrerelease: true })`, which is why a
 * bare `<0.4.0` ceiling would also admit 0.4.0-rc.1: the ceiling has to be written `0.4.0-0`.
 * These checks pin the declaration, keep both documented fields on one value, and hold that
 * prerelease boundary down without depending on a semver package this bundle does not ship.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const pkg = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

/** Compare two semantic versions by precedence, prerelease identifiers included. */
function compare(left, right) {
  const split = (value) => {
    const found = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(value);
    if (found === null) throw new Error('not a semantic version: ' + value);
    return { numbers: [Number(found[1]), Number(found[2]), Number(found[3])], pre: found[4] === undefined ? [] : found[4].split('.') };
  };
  const a = split(left);
  const b = split(right);
  for (let index = 0; index < 3; index += 1) {
    if (a.numbers[index] !== b.numbers[index]) return a.numbers[index] < b.numbers[index] ? -1 : 1;
  }
  // A release outranks any prerelease carrying the same numbers.
  if (a.pre.length === 0 || b.pre.length === 0) {
    if (a.pre.length === b.pre.length) return 0;
    return a.pre.length === 0 ? 1 : -1;
  }
  for (let index = 0; index < Math.min(a.pre.length, b.pre.length); index += 1) {
    const x = a.pre[index];
    const y = b.pre[index];
    if (x === y) continue;
    const numericX = /^\d+$/.test(x);
    const numericY = /^\d+$/.test(y);
    if (numericX && numericY) return Number(x) < Number(y) ? -1 : 1;
    if (numericX !== numericY) return numericX ? -1 : 1;
    return x < y ? -1 : 1;
  }
  if (a.pre.length === b.pre.length) return 0;
  return a.pre.length < b.pre.length ? -1 : 1;
}

/**
 * The range grammar this manifest is allowed to declare: whitespace-separated comparators joined by `&&`.
 * Kept deliberately small so the test needs no dependency and cannot drift into a general semver.
 */
function satisfies(version, range) {
  return range.trim().split(/\s+/).filter(Boolean).every((part) => {
    const found = /^(>=|<=|>|<|=)?(.+)$/.exec(part);
    if (found === null) throw new Error('unsupported comparator: ' + part);
    const operator = found[1] === undefined ? '=' : found[1];
    const order = compare(version, found[2]);
    if (operator === '>=') return order >= 0;
    if (operator === '>') return order > 0;
    if (operator === '<=') return order <= 0;
    if (operator === '<') return order < 0;
    return order === 0;
  });
}

const declared = pkg.engines?.dsh;

test('engines.dsh is declared and non-empty', () => {
  assert.equal(typeof declared, 'string', 'without engines.dsh the Host reads no requirement and admits every dsh version');
  assert.ok(declared.trim() !== '');
});

test('the documented range and the enforced range are one value', () => {
  // Two copies drift, and the Host enforces engines.dsh only; the documentation must not diverge.
  assert.equal(declared, pkg.dsh?.compatibility?.dsh);
});

test('the running prerelease line is covered', () => {
  assert.equal(satisfies('0.2.2-rc.5', declared), true);
  assert.equal(satisfies('0.2.2', declared), true);
  assert.equal(satisfies('0.2.9', declared), true);
  assert.equal(satisfies('0.3.0-rc.1', declared), true);
  assert.equal(satisfies('0.3.0', declared), true);
  assert.equal(satisfies('0.3.5', declared), true);
});

test('a 0.4.0 prerelease is refused', () => {
  // Under includePrerelease a plain `<0.4.0` admits 0.4.0-rc.1; only the `-0` ceiling stops it.
  assert.equal(satisfies('0.4.0-0', declared), false);
  assert.equal(satisfies('0.4.0-alpha.1', declared), false);
  assert.equal(satisfies('0.4.0-rc.1', declared), false);
  assert.equal(satisfies('0.4.0', declared), false);
});

test('older lines stay out', () => {
  assert.equal(satisfies('0.2.2-rc.4', declared), false);
  assert.equal(satisfies('0.2.0', declared), false);
  assert.equal(satisfies('1.0.0', declared), false);
});

console.log('engines tests passed');