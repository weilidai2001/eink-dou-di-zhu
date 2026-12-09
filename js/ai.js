// Computer players. No DOM, no timers: given what a seat can see, pick a bid or a play.
//
// The core is a hand analysis: split the cards into the fewest groups that can each be played
// in one go (chains, triples with kickers, pairs, singles, bombs). Fewer groups means fewer turns
// needed to go out. A play is good if what is left analyses well; passing is good if the play to
// beat comes from a partner or there's no hurry. "Easy" players skip most of the thinking.

import { ACE, BJ, SJ, TWO, cardsForRanks, counts, parse, plays, rankOf, reading, sortCards } from './cards.js';

// Possible chains in a hand: straights (5+), pairs in a row (3+), airplanes (2+ triples).
function chainOptions(c) {
  const out = [];
  const add = (k, minLen, type) => {
    for (let s = 0; s <= ACE; s++) {
      for (let e = s; e <= ACE && c[e] >= k; e++) {
        const L = e - s + 1;
        if (L >= minLen) out.push({ type, s, L, k });
      }
    }
  };
  add(1, 5, 'straight');
  add(2, 3, 'pairs');
  add(3, 2, 'plane');
  return out;
}

function low(r) {
  return r < ACE ? (ACE - r) * 0.05 : 0;
}

// Group what's left after chains are taken out, attaching low singles and pairs to triples.
function settle(c, chains) {
  const singles = [];
  const pairs = [];
  const triples = [];
  for (let r = 0; r < 15; r++) {
    if (c[r] === 1) singles.push(r);
    else if (c[r] === 2) pairs.push(r);
    else if (c[r] === 3) triples.push(r);
  }
  const groups = [];
  let cost = 0;
  const lowSingles = singles.filter((r) => r < TWO);
  const lowPairs = pairs.filter((r) => r < TWO);
  const usedS = {};
  const usedP = {};
  chains.forEach((ch) => {
    const g = { type: ch.type, rank: ch.s, len: ch.L, ranks: [] };
    for (let r = ch.s; r < ch.s + ch.L; r++) for (let i = 0; i < ch.k; i++) g.ranks.push(r);
    if (ch.type === 'plane') {
      const freeS = lowSingles.filter((r) => !usedS[r]);
      const freeP = lowPairs.filter((r) => !usedP[r]);
      if (freeS.length >= ch.L) {
        freeS.slice(0, ch.L).forEach((r) => {
          usedS[r] = true;
          g.ranks.push(r);
        });
        g.type = 'plane1';
      } else if (freeP.length >= ch.L) {
        freeP.slice(0, ch.L).forEach((r) => {
          usedP[r] = true;
          g.ranks.push(r, r);
        });
        g.type = 'plane2';
      }
    }
    groups.push(g);
    cost += 1 + low(ch.s) * 0.4;
  });
  triples.forEach((r) => {
    const g = { type: 'triple', rank: r, len: 1, ranks: [r, r, r] };
    const s = lowSingles.filter((x) => !usedS[x])[0];
    const p = lowPairs.filter((x) => !usedP[x])[0];
    if (s !== undefined && (p === undefined || s <= p)) {
      usedS[s] = true;
      g.ranks.push(s);
      g.type = 'triple1';
    } else if (p !== undefined) {
      usedP[p] = true;
      g.ranks.push(p, p);
      g.type = 'triple2';
    }
    groups.push(g);
    cost += r >= TWO ? 0.6 : 1 + low(r) * 0.4;
  });
  pairs.forEach((r) => {
    if (usedP[r]) return;
    groups.push({ type: 'pair', rank: r, len: 1, ranks: [r, r] });
    cost += r >= TWO ? 0.6 : 1 + low(r);
  });
  singles.forEach((r) => {
    if (usedS[r]) return;
    groups.push({ type: 'single', rank: r, len: 1, ranks: [r] });
    cost += r === BJ ? 0.3 : r >= TWO ? 0.6 : 1 + low(r);
  });
  return { cost, groups };
}

// Best split of a hand (counts) into groups. Returns { cost, groups }; lower cost is better.
export function analyze(c0) {
  const c = c0.slice();
  const fixed = [];
  let base = 0;
  if (c[SJ] && c[BJ]) {
    fixed.push({ type: 'rocket', rank: BJ, len: 1, ranks: [SJ, BJ] });
    c[SJ] = 0;
    c[BJ] = 0;
    base -= 1;
  }
  for (let r = 0; r <= TWO; r++) {
    if (c[r] === 4) {
      fixed.push({ type: 'bomb', rank: r, len: 1, ranks: [r, r, r, r] });
      c[r] = 0;
      base -= 0.5;
    }
  }
  const options = chainOptions(c);
  const memo = new Map();
  const search = (cc, from) => {
    const key = cc.join('') + ':' + from;
    if (memo.has(key)) return memo.get(key);
    let best = { cost: settle(cc, []).cost, chains: [] };
    for (let i = from; i < options.length; i++) {
      const o = options[i];
      let ok = true;
      for (let r = o.s; r < o.s + o.L; r++) if (cc[r] < o.k) ok = false;
      if (!ok) continue;
      const next = cc.slice();
      for (let r = o.s; r < o.s + o.L; r++) next[r] -= o.k;
      const sub = search(next, i);
      const cost = sub.cost + 1 + low(o.s) * 0.4 - (o.type === 'plane' ? planeBonus(next, o) : 0);
      if (cost < best.cost - 1e-9) best = { cost, chains: [o].concat(sub.chains) };
    }
    memo.set(key, best);
    return best;
  };
  const best = search(c, 0);
  // Recount with the chosen chains so kickers attach properly.
  const rest = c.slice();
  best.chains.forEach((o) => {
    for (let r = o.s; r < o.s + o.L; r++) rest[r] -= o.k;
  });
  const final = settle(rest, best.chains);
  return { cost: final.cost + base, groups: fixed.concat(final.groups) };
}

// An airplane can carry wings: roughly, it saves as many groups as low cards it can carry.
function planeBonus(c, o) {
  let singles = 0;
  let pairs = 0;
  for (let r = 0; r < TWO; r++) {
    if (c[r] === 1) singles++;
    else if (c[r] === 2) pairs++;
  }
  return Math.min(o.L, Math.max(singles, pairs)) * 0.9;
}

export function handCost(hand) {
  return analyze(counts(hand)).cost;
}

// ---- bidding ---------------------------------------------------------------------------

export function strength(hand) {
  const c = counts(hand);
  let s = 0;
  if (c[BJ]) s += 3;
  if (c[SJ]) s += 2;
  s += c[TWO] * 1.5;
  s += c[ACE] * 0.5;
  for (let r = 0; r <= TWO; r++) if (c[r] === 4) s += 3;
  s += (8 - analyze(c).cost) * 0.9;
  return s;
}

// Returns 0 (pass) or a bid above `current`, up to 3.
export function chooseBid(hand, current, skill) {
  const s = strength(hand) - (skill === 'easy' ? 1 : 0);
  let want = 0;
  if (s >= T.b3) want = 3;
  else if (s >= T.b2) want = 2;
  else if (s >= T.b1) want = 1;
  return want > current ? want : 0;
}

// Tuning, from simulated games (tests/ai.test.mjs plays them): bid thresholds, how much each
// side dislikes passing, and the farmers' teamwork moves.
export const T = { llPass: 0.7, farmerPass: 0.7, b1: 3.5, b2: 5, b3: 7, block: true, blockPass: 0.3, feedPair: true };

// ---- playing ----------------------------------------------------------------------------
//
// `see` is what the seat knows: { hand, seat, landlord, last (with .seat), counts (cards left per
// seat), out (cards played so far) }.

function isPartner(see, other) {
  return other !== see.seat && see.seat !== see.landlord && other !== see.landlord;
}

function enemies(see) {
  const out = [];
  for (let s = 0; s < 3; s++) if (s !== see.seat && !isPartner(see, s)) out.push(s);
  return out;
}

function fewestEnemyCards(see) {
  return Math.min.apply(null, enemies(see).map((s) => see.counts[s]));
}

// Highest rank still out of my sight (in other hands), for "is my single the boss?".
function topUnseen(see) {
  const seen = counts(see.hand.concat(see.out || []));
  const total = [4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 1, 1];
  for (let r = 14; r >= 0; r--) if (seen[r] < total[r]) return r;
  return -1;
}

function finishes(hand, cards) {
  return cards.length === hand.length;
}

function spendCost(combo, urgent) {
  if (combo.type === 'rocket') return urgent ? 0 : 2.2;
  if (combo.type === 'bomb') return urgent ? 0 : 1.6;
  return 0;
}

function controlCost(cards, urgent) {
  if (urgent) return 0;
  let k = 0;
  cards.forEach((x) => {
    const r = rankOf(x);
    if (r === TWO) k += 0.35;
    else if (r >= SJ) k += 0.6;
  });
  return k;
}

function groupCards(hand, g) {
  return cardsForRanks(hand, g.ranks);
}

export function chooseLead(see, skill) {
  const hand = see.hand;
  // Go out in one go if possible.
  if (parse(hand).length) return sortCards(hand);
  const a = analyze(counts(hand));
  const enemyMin = fewestEnemyCards(see);
  const partner = [0, 1, 2].filter((s) => isPartner(see, s))[0];
  // Help a partner with one card left: lead my lowest single.
  if (partner !== undefined && see.counts[partner] === 1) {
    return [sortCards(hand)[0]];
  }
  // ...or a low pair when the partner is down to two cards.
  if (partner !== undefined && see.counts[partner] === 2 && T.feedPair) {
    const c = counts(hand);
    for (let r = 0; r < TWO; r++) if (c[r] >= 2) return cardsForRanks(hand, [r, r]);
  }
  const top = topUnseen(see);
  const scored = a.groups.map((g) => {
    const cards = groupCards(hand, g);
    let score = g.rank - (cards.length - 1) * 1.2;
    if (g.rank >= TWO && g.type !== 'bomb' && g.type !== 'rocket') score += 6;
    if (g.type === 'bomb') score += 20;
    if (g.type === 'rocket') score += 25;
    if (enemyMin === 1 && g.type === 'single') score += 12 - (g.rank >= top ? 12 : 0);
    if (enemyMin === 2 && g.type === 'pair') score += 8;
    return { cards, score, g };
  });
  // Two groups left and one can't be beaten: play that first, then the other.
  if (a.groups.length === 2) {
    const boss = scored.filter((x) => x.g.type === 'rocket' || x.g.type === 'bomb' || (x.g.type === 'single' && x.g.rank >= top))[0];
    if (boss) return boss.cards;
  }
  scored.sort((x, y) => x.score - y.score);
  if (enemyMin === 1 && scored[0].g.type === 'single') {
    // Forced to lead a single into an enemy with one card: lead the biggest.
    const big = sortCards(hand)[hand.length - 1];
    return [big];
  }
  if (skill === 'easy' && scored.length > 1 && Math.random() < 0.4) return scored[1].cards;
  return scored[0].cards;
}

export function chooseFollow(see, skill) {
  const hand = see.hand;
  const last = see.last;
  const options = plays(hand, last);
  if (!options.length) return null;
  const win = options.filter((o) => finishes(hand, o.cards))[0];
  if (win) return win.cards;

  const fromPartner = isPartner(see, last.seat);
  const enemyMin = fewestEnemyCards(see);
  const lastPlayerCards = see.counts[last.seat];
  const urgent = !fromPartner && lastPlayerCards <= 2;

  if (skill === 'easy') {
    if (fromPartner) return null;
    const plain = options.filter((o) => o.combo.type !== 'bomb' && o.combo.type !== 'rocket');
    if (plain.length) return Math.random() < 0.2 && enemyMin > 3 ? null : plain[0].cards;
    return enemyMin <= 2 ? options[0].cards : null;
  }

  const nowCost = handCost(hand);
  let bestCards = null;
  let bestValue;
  // Passing: fine on a partner's play, costly when an enemy is close to going out.
  let passValue = nowCost;
  // Sitting just before the landlord, top a partner's small single or pair so the landlord
  // can't get rid of a low card cheaply.
  const block =
    T.block && fromPartner && (see.seat + 1) % 3 === see.landlord && (last.type === 'single' || last.type === 'pair') && last.rank < 8;
  if (block) passValue += T.blockPass;
  else if (fromPartner) passValue -= 1.2;
  else {
    // Farmers must keep the landlord in check; the landlord can afford to wait a little.
    passValue += see.seat === see.landlord ? T.llPass : T.farmerPass;
    if (lastPlayerCards <= 2) passValue += 6;
    else if (enemyMin <= 2) passValue += 3;
    else if (lastPlayerCards <= 5) passValue += 1.2;
  }
  bestValue = passValue;
  const top = topUnseen(see);
  options.forEach((o) => {
    const left = hand.filter((x) => o.cards.indexOf(x) < 0);
    let v = handCost(left) + spendCost(o.combo, urgent || enemyMin <= 3) + controlCost(o.cards, urgent);
    if (block) v += o.combo.rank < 9 ? 1.5 : -o.combo.rank * 0.05;
    if (fromPartner) {
      // Only take over a partner's play cheaply, never with bombs.
      if (o.combo.type === 'bomb' || o.combo.type === 'rocket') v += 10;
      if (last.rank >= 8 && !block) v += 2;
    }
    if (enemyMin === 1 && o.combo.type === 'single') v -= (rankOf(o.cards[0]) >= top ? 3 : 0) + o.combo.rank * 0.15;
    if (v < bestValue - 1e-9) {
      bestValue = v;
      bestCards = o.cards;
    }
  });
  return bestCards;
}

// The whole decision for the seat whose turn it is.
export function choosePlay(see, skill) {
  const free = !see.last || see.last.seat === see.seat;
  if (free) return { k: 'play', cards: chooseLead(see, skill) };
  const cards = chooseFollow(see, skill);
  return cards ? { k: 'play', cards } : { k: 'pass' };
}

// For the Hint button: the computer's choice first, then every other legal play.
export function hints(see) {
  const free = !see.last || see.last.seat === see.seat;
  const last = free ? null : see.last;
  const list = [];
  const keyOf = (cards) => sortCards(cards).join(',');
  const seen = {};
  const push = (cards) => {
    if (!cards || !cards.length) return;
    const k = keyOf(cards);
    if (seen[k] || !reading(cards, last)) return;
    seen[k] = true;
    list.push(sortCards(cards));
  };
  if (free) {
    push(chooseLead(see, 'normal'));
    analyze(counts(see.hand)).groups.forEach((g) => push(cardsForRanks(see.hand, g.ranks)));
  } else push(chooseFollow(see, 'normal'));
  plays(see.hand, last).forEach((o) => push(o.cards));
  return list;
}
