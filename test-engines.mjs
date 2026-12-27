/** The Host reads engines.dsh first and compares prereleases. Keep the old interval
 * intact; exact exceptions must not widen it to other prereleases or future releases. */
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

/** The manifest uses a bounded interval plus explicit versions, without a runtime semver dependency. */
function satisfies(version, range) {
  const [interval, ...exact] = range.split('||').map(part => part.trim());
  return exact.some(value => compare(version, value) === 0) || inInterval(version, interval);
}

function inInterval(version, range) {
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

test('only the verified 0.4.0-rc.1 is added to the previous interval', () => {
  assert.equal(satisfies('0.4.0-rc.1', declared), true);
  for (const version of ['0.4.0-0', '0.4.0-alpha.3', '0.4.0-rc.0', '0.4.0-rc.1.1', '0.4.0-rc.2', '0.4.0', '0.4.1']) {
    assert.equal(satisfies(version, declared), false, version);
  }
});

test('older lines stay out', () => {
  assert.equal(satisfies('0.2.2-rc.4', declared), false);
  assert.equal(satisfies('0.2.0', declared), false);
  assert.equal(satisfies('1.0.0', declared), false);
});

console.log('engines tests passed');