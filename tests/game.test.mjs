import test from 'node:test';
import assert from 'node:assert/strict';
import { act, newDeal, nextDeal, seeFor, viewFor } from '../js/game.js';
import { analyze, chooseBid, choosePlay, hints } from '../js/ai.js';
import { counts, parse, reading } from '../js/cards.js';

// Small seeded random so failures can be replayed.
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function playDeal(g, skills, rand) {
  let steps = 0;
  while (g.phase !== 'over') {
    const s = g.turn;
    const v = viewFor(g, s);
    const a = g.phase === 'bid' ? { k: 'bid', v: chooseBid(v.hand, v.bid, skills[s]) } : choosePlay(seeFor(v, s), skills[s]);
    const r = act(g, s, a, rand);
    assert.ok(r.ok, 'computer move refused: ' + JSON.stringify(a));
    g = r.game;
    if (++steps > 500) throw new Error('deal never ended');
  }
  return g;
}

test('a deal: 17 cards each, 3 face down, the landlord takes them', () => {
  const g = newDeal(1, 0, null, rng(1));
  assert.deepEqual(g.hands.map((h) => h.length), [17, 17, 17]);
  assert.equal(g.kitty.length, 3);
  const all = g.hands[0].concat(g.hands[1], g.hands[2], g.kitty).sort((a, b) => a - b);
  assert.deepEqual(all, Array.from({ length: 54 }, (_, i) => i));
  assert.equal(viewFor(g, 1).kitty, null); // hidden while bidding
  assert.equal(act(g, 1, { k: 'bid', v: 1 }).ok, false); // not seat 1's turn
  assert.ok(act(g, 0, { k: 'bid', v: 1 }).ok);
  assert.equal(act(g, 1, { k: 'bid', v: 1 }).ok, false); // must bid higher
  assert.ok(act(g, 1, { k: 'bid', v: 3 }).ok); // a 3 ends the bidding
  assert.equal(g.landlord, 1);
  assert.equal(g.hands[1].length, 20);
  assert.equal(g.turn, 1);
  assert.equal(act(g, 1, { k: 'pass' }).ok, false); // the leader can't pass
});

test('everyone passing means a new deal with the next first bidder', () => {
  const g = newDeal(4, 2, [5, -2, -3], rng(2));
  act(g, 2, { k: 'bid', v: 0 });
  act(g, 0, { k: 'bid', v: 0 });
  const r = act(g, 1, { k: 'bid', v: 0 });
  assert.notEqual(r.game, g);
  assert.equal(r.game.gid, 5);
  assert.equal(r.game.first, 0);
  assert.equal(r.game.note, 'redeal');
  assert.deepEqual(r.game.scores, [5, -2, -3]);
});

test('a round ends after two passes and the last player leads', () => {
  const g = newDeal(1, 0, null, rng(3));
  act(g, 0, { k: 'bid', v: 3 });
  const low = g.hands[0][0];
  assert.ok(act(g, 0, { k: 'play', cards: [low] }).ok);
  assert.ok(act(g, 1, { k: 'pass' }).ok);
  assert.ok(act(g, 2, { k: 'pass' }).ok);
  assert.equal(g.turn, 0);
  assert.equal(g.last, null);
  assert.equal(g.prev.length, 3);
});

test('scoring: bid, doubled per bomb, landlord against each farmer', () => {
  const rand = rng(7);
  let g = newDeal(1, 0, null, rand);
  for (let i = 0; i < 40; i++) {
    g = playDeal(g, ['normal', 'normal', 'normal'], rand);
    const r = g.result;
    const L = g.landlord;
    assert.equal(r.unit, g.bid * Math.pow(2, g.bombs) * (r.spring || r.anti ? 2 : 1));
    assert.equal(r.delta[L], (r.landlordWon ? 2 : -2) * r.unit);
    assert.equal(r.delta[0] + r.delta[1] + r.delta[2], 0);
    assert.equal(g.scores[0] + g.scores[1] + g.scores[2], 0);
    assert.equal(g.hands[r.winner].length, 0);
    g = nextDeal(g, rand);
  }
});

test('computer players finish 300 deals with only legal moves', () => {
  const rand = rng(11);
  let g = newDeal(1, 0, null, rand);
  let landlordWins = 0;
  for (let i = 0; i < 300; i++) {
    g = playDeal(g, i % 2 ? ['easy', 'normal', 'easy'] : ['normal', 'normal', 'normal'], rand);
    if (g.result.landlordWon) landlordWins++;
    g = nextDeal(g, rand);
  }
  // Sanity, not a target: neither side should win almost always.
  assert.ok(landlordWins > 90 && landlordWins < 270, 'landlord won ' + landlordWins);
});

test('hand analysis finds chains and attaches kickers', () => {
  // 3 4 5 6 7 straight, 9 9 9 + kicker, K K pair, 2, big joker
  const hand = [0, 4, 8, 12, 16, 24, 25, 26, 40, 41, 48, 53, 44];
  const a = analyze(counts(hand));
  const types = a.groups.map((x) => x.type).sort();
  assert.ok(types.indexOf('straight') >= 0, types.join());
  assert.ok(types.indexOf('triple1') >= 0 || types.indexOf('triple2') >= 0, types.join());
});

test('hints are legal and start with the computer’s choice', () => {
  const rand = rng(5);
  const g = newDeal(1, 0, null, rand);
  act(g, 0, { k: 'bid', v: 3 });
  const v = viewFor(g, 0);
  const h = hints(seeFor(v, 0));
  assert.ok(h.length > 5);
  h.forEach((cards) => assert.ok(parse(cards).length));
  act(g, 0, { k: 'play', cards: h[0] });
  const v1 = viewFor(g, 1);
  hints(seeFor(v1, 1)).forEach((cards) => assert.ok(reading(cards, v1.last)));
});
