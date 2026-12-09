import test from 'node:test';
import assert from 'node:assert/strict';
import { beats, parse, plays, problem, reading, playText, rankOf } from '../js/cards.js';

// Build cards from labels: '3' .. '10', 'J', 'Q', 'K', 'A', '2', 'sj', 'bj'. Repeats use new suits.
const ORDER = ['3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A', '2'];
function hand(text) {
  const used = {};
  return text.split(/\s+/).filter(Boolean).map((t) => {
    if (t === 'sj') return 52;
    if (t === 'bj') return 53;
    const r = ORDER.indexOf(t);
    if (r < 0) throw new Error('bad card ' + t);
    used[r] = (used[r] || 0) + 1;
    return r * 4 + used[r] - 1;
  });
}
const types = (text) => parse(hand(text)).map((c) => c.type + (c.len > 1 ? c.len : '') + '@' + c.rank).sort();

test('basic combinations', () => {
  assert.deepEqual(types('7'), ['single@4']);
  assert.deepEqual(types('7 7'), ['pair@4']);
  assert.deepEqual(types('sj bj'), ['rocket@14']);
  assert.deepEqual(types('7 8'), []);
  assert.deepEqual(types('2 2 2'), ['triple@12']);
  assert.deepEqual(types('9 9 9 9'), ['bomb@6']);
  assert.deepEqual(types('9 9 9 4'), ['triple1@6']);
  assert.deepEqual(types('9 9 9 4 4'), ['triple2@6']);
  assert.deepEqual(types('9 9 9 4 5'), []);
});

test('chains run from 3 to A, never through 2 or jokers', () => {
  assert.deepEqual(types('3 4 5 6 7'), ['straight5@0']);
  assert.deepEqual(types('10 J Q K A'), ['straight5@7']);
  assert.deepEqual(types('J Q K A 2'), []);
  assert.deepEqual(types('3 4 5 6'), []);
  assert.deepEqual(types('3 3 4 4 5 5'), ['pairs3@0']);
  assert.deepEqual(types('3 3 4 4'), []);
  assert.deepEqual(types('K K A A 2 2'), []);
  assert.deepEqual(types('5 5 5 6 6 6'), ['plane2@2']);
  assert.deepEqual(types('A A A 2 2 2'), []);
});

test('airplanes with wings and four with two follow the kicker rules', () => {
  assert.deepEqual(types('5 5 5 6 6 6 9 J'), ['plane12@2']);
  assert.deepEqual(types('5 5 5 6 6 6 9 9'), ['plane12@2']);
  assert.deepEqual(types('5 5 5 6 6 6 sj bj'), []); // never both jokers as kickers
  assert.deepEqual(types('5 5 5 6 6 6 5 9'), []); // a kicker can't match the airplane
  assert.deepEqual(types('5 5 5 6 6 6 9 9 J J'), ['plane22@2']);
  assert.deepEqual(types('5 5 5 6 6 6 9 9 9 9'), []); // wing pairs must differ
  assert.deepEqual(types('8 8 8 8 3 4'), ['quad2@5']);
  assert.deepEqual(types('8 8 8 8 sj bj'), []);
  assert.deepEqual(types('8 8 8 8 3 3 4 4'), ['quad4@5']);
  assert.deepEqual(types('3 3 3 3 4 4 4 4'), []);
  // 12 cards that read several ways
  assert.deepEqual(types('3 3 3 4 4 4 5 5 5 6 6 6'), ['plane13@0', 'plane13@1', 'plane4@0']);
});

test('beating', () => {
  const r = (t, last) => reading(hand(t), last ? reading(hand(last)) : null);
  assert.ok(r('8', '7'));
  assert.equal(r('7', '7'), null);
  assert.equal(r('8 8', '7'), null);
  assert.ok(r('2', 'A'));
  assert.ok(r('sj', '2'));
  assert.ok(r('bj', 'sj'));
  assert.ok(r('4 5 6 7 8', '3 4 5 6 7'));
  assert.equal(r('4 5 6 7 8 9', '3 4 5 6 7'), null); // same length only
  assert.ok(r('3 3 3 3', '2 2'));
  assert.ok(r('4 4 4 4', '3 3 3 3'));
  assert.ok(r('sj bj', '2 2 2 2'));
  assert.equal(r('2 2 2 2', 'sj bj'), null);
  assert.ok(r('6 6 6 3', '5 5 5 K'));
  // the 12-card airplane is read as whatever beats the play on the table
  assert.ok(r('3 3 3 4 4 4 5 5 5 6 6 6', '3 3 3 4 4 4 5 5 5 7 8 9'));
});

test('plays lists every legal answer, cheapest first, bombs last', () => {
  const h = hand('3 4 4 5 5 5 9 9 9 9 sj bj');
  const answers = plays(h, reading(hand('4')));
  const texts = answers.map((p) => playText(p.cards, p.combo));
  assert.deepEqual(texts, ['5', '9', 'Small joker', 'Big joker', '9 9 9 9', 'Small joker Big joker']);
  const pairs = plays(h, reading(hand('3 3'))).map((p) => playText(p.cards, p.combo));
  assert.deepEqual(pairs, ['4 4', '5 5', '9 9', '9 9 9 9', 'Small joker Big joker']);
  const t1 = plays(h, reading(hand('3 3 3 K'))).map((p) => playText(p.cards, p.combo));
  assert.deepEqual(t1, ['5 5 5 + 3', '9 9 9 + 3', '9 9 9 9', 'Small joker Big joker']);
  // every listed play really is legal
  for (const p of answers) assert.ok(reading(p.cards, reading(hand('4'))));
});

test('plain-language problems', () => {
  assert.equal(problem([], null), 'Pick some cards first.');
  assert.match(problem(hand('7 8'), null), /don.t make a set/);
  assert.match(problem(hand('5'), reading(hand('7'))), /Not big enough/);
  assert.match(problem(hand('5 5'), reading(hand('7'))), /You need a bigger single/);
  assert.equal(problem(hand('9'), reading(hand('7'))), '');
});

test('card ids', () => {
  assert.equal(rankOf(0), 0);
  assert.equal(rankOf(51), 12);
  assert.equal(rankOf(52), 13);
  assert.equal(rankOf(53), 14);
});
