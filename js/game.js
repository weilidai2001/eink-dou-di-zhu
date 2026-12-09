// One deal of Dou Dizhu as plain data, run by the host device. No DOM, no timers.
//
// Seats 0, 1, 2 play in that order (anticlockwise round the table). Each deal: 17 cards each and
// three face down; one round of bidding (1, 2 or 3, each bid higher, a 3 ends it); the landlord
// takes the three and leads. Play goes round until two players in a row pass, and the last player
// to play leads again. First to empty their hand wins for their side.

import { BJ, SJ, beats, fullDeck, hasCards, rankOf, reading, shuffle, sortCards, without } from './cards.js';

export function next(seat) {
  return (seat + 1) % 3;
}

export function newDeal(gid, first, scores, rand) {
  const deck = shuffle(fullDeck(), rand);
  return {
    gid,
    phase: 'bid', // 'bid' | 'play' | 'over'
    hands: [sortCards(deck.slice(0, 17)), sortCards(deck.slice(17, 34)), sortCards(deck.slice(34, 51))],
    kitty: sortCards(deck.slice(51)),
    first,
    turn: first,
    bids: [null, null, null], // null: not yet, 0: pass, 1-3
    bid: 0,
    bidder: -1,
    landlord: -1,
    last: null, // { seat, cards, type, rank, len, size }
    passes: 0,
    trick: [], // this round so far: { s: seat, c: cards or null for a pass }
    prev: [], // the round before
    played: [0, 0, 0], // plays per seat, for spring
    bombs: 0,
    out: [], // every card played, in order
    n: 0, // moves so far; actions carry it so a late one can't land on a new position
    result: null,
    scores: scores ? scores.slice() : [0, 0, 0],
    note: '',
  };
}

// The next deal: the first bidder moves one seat on.
export function nextDeal(g, rand) {
  return newDeal(g.gid + 1, next(g.first), g.scores, rand);
}

function settleLandlord(g, seat) {
  g.landlord = seat;
  g.hands[seat] = sortCards(g.hands[seat].concat(g.kitty));
  g.phase = 'play';
  g.turn = seat;
  g.note = '';
}

// Returns a new game for a re-deal when everyone passes, or true/false for applied/refused.
export function bid(g, seat, value, rand) {
  if (g.phase !== 'bid' || g.turn !== seat) return false;
  const v = Number(value);
  if (!(v === 0 || (v > g.bid && v <= 3))) return false;
  g.bids[seat] = v;
  g.n++;
  if (v > 0) {
    g.bid = v;
    g.bidder = seat;
  }
  if (v === 3) {
    settleLandlord(g, seat);
    return true;
  }
  const after = next(seat);
  if (after === g.first) {
    if (g.bid > 0) settleLandlord(g, g.bidder);
    else {
      const fresh = newDeal(g.gid + 1, next(g.first), g.scores, rand);
      fresh.note = 'redeal';
      return fresh;
    }
  } else g.turn = after;
  return true;
}

export function mustFollow(g) {
  return Boolean(g.last && g.last.seat !== g.turn);
}

export function play(g, seat, cards) {
  if (g.phase !== 'play' || g.turn !== seat || !Array.isArray(cards) || !cards.length) return false;
  if (!hasCards(g.hands[seat], cards)) return false;
  const target = mustFollow(g) ? g.last : null;
  const combo = reading(cards, target);
  if (!combo || (target && !beats(combo, target))) return false;
  const sorted = sortCards(cards);
  g.hands[seat] = without(g.hands[seat], sorted);
  g.out = g.out.concat(sorted);
  g.played[seat]++;
  g.trick.push({ s: seat, c: sorted });
  g.last = { seat, cards: sorted, type: combo.type, rank: combo.rank, len: combo.len, size: combo.size };
  g.passes = 0;
  if (combo.type === 'bomb' || combo.type === 'rocket') g.bombs++;
  g.n++;
  g.note = '';
  if (!g.hands[seat].length) finish(g, seat);
  else g.turn = next(seat);
  return true;
}

export function pass(g, seat) {
  if (g.phase !== 'play' || g.turn !== seat || !mustFollow(g)) return false;
  g.trick.push({ s: seat, c: null });
  g.passes++;
  g.n++;
  g.turn = next(seat);
  if (g.passes >= 2) {
    // Everyone else passed: the round is over and the last player leads anything.
    g.prev = g.trick;
    g.trick = [];
    g.passes = 0;
    g.last = null;
  }
  return true;
}

function finish(g, seat) {
  g.phase = 'over';
  g.turn = -1;
  const L = g.landlord;
  const landlordWon = seat === L;
  const farmers = [0, 1, 2].filter((s) => s !== L);
  const spring = landlordWon && farmers.every((s) => g.played[s] === 0);
  const anti = !landlordWon && g.played[L] === 1;
  let mult = Math.pow(2, g.bombs);
  if (spring || anti) mult *= 2;
  const unit = g.bid * mult;
  const delta = [0, 0, 0];
  delta[L] = landlordWon ? 2 * unit : -2 * unit;
  farmers.forEach((s) => {
    delta[s] = landlordWon ? -unit : unit;
  });
  for (let s = 0; s < 3; s++) g.scores[s] += delta[s];
  g.result = { winner: seat, landlordWon, spring, anti, bombs: g.bombs, mult, base: g.bid, unit, delta };
}

// The stake right now: the bid doubled for every bomb or rocket so far.
export function stake(g) {
  return Math.max(1, g.bid) * Math.pow(2, g.bombs);
}

// Apply an action { k: 'bid'|'play'|'pass', v, cards } for a seat. Returns the game to keep
// (a fresh one after a re-deal) and whether anything happened.
export function act(g, seat, a, rand) {
  if (!a) return { game: g, ok: false };
  if (a.k === 'bid') {
    const r = bid(g, seat, a.v, rand);
    if (r && typeof r === 'object') return { game: r, ok: true };
    return { game: g, ok: r };
  }
  if (a.k === 'play') return { game: g, ok: play(g, seat, a.cards) };
  if (a.k === 'pass') return { game: g, ok: pass(g, seat) };
  return { game: g, ok: false };
}

// What one seat may see: its own hand, everyone's card counts, and all the public play.
// Every hand is shown once the deal is over.
export function viewFor(g, seat) {
  return {
    gid: g.gid,
    phase: g.phase,
    first: g.first,
    turn: g.turn,
    bids: g.bids.slice(),
    bid: g.bid,
    landlord: g.landlord,
    last: g.last,
    trick: g.trick,
    prev: g.prev,
    played: g.played.slice(),
    bombs: g.bombs,
    out: g.out,
    n: g.n,
    result: g.result,
    scores: g.scores.slice(),
    note: g.note,
    counts: g.hands.map((h) => h.length),
    hand: g.hands[seat].slice(),
    kitty: g.phase === 'bid' ? null : g.kitty.slice(),
    hands: g.phase === 'over' ? g.hands.map((h) => h.slice()) : null,
  };
}

// What a seat's computer player is told: the same as a person sees.
export function seeFor(v, seat) {
  return { hand: v.hand, seat, landlord: v.landlord, last: v.last, counts: v.counts, out: v.out };
}

export function hasRocket(hand) {
  return hand.some((x) => rankOf(x) === SJ) && hand.some((x) => rankOf(x) === BJ);
}
