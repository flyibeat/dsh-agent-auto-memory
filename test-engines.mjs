/** The Host checks engines.dsh with prereleases included. */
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

/** Check the bounded interval used by the manifest without adding a runtime dependency. */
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
  assert.equal(satisfies('0.3.0-rc.5', declared), true);
  assert.equal(satisfies('0.3.0', declared), true);
  assert.equal(satisfies('0.3.5', declared), true);
});

test('all 0.4.0 prereleases and the stable release are admitted', () => {
  for (const version of ['0.4.0-0', '0.4.0-alpha.3', '0.4.0-beta.1', '0.4.0-rc.1', '0.4.0-rc.2', '0.4.0-rc.99', '0.4.0']) {
    assert.equal(satisfies(version, declared), true, version);
  }
});

test('even the earliest 0.4.1 prerelease is outside the range', () => {
  for (const version of ['0.4.1-0', '0.4.1-alpha.1', '0.4.1-rc.1', '0.4.1', '0.5.0', '1.0.0']) {
    assert.equal(satisfies(version, declared), false, version);
  }
});

test('older lines stay out', () => {
  assert.equal(satisfies('0.2.2-rc.4', declared), false);
  assert.equal(satisfies('0.2.0', declared), false);
});

console.log('engines tests passed');
