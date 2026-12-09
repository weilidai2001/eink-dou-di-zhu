// Cards, combinations and comparisons for Dou Dizhu. Plain data, no DOM.
//
// A card is a number 0..53. The 52 suited cards are rank * 4 + suit, where rank 0 is the 3 and
// rank 12 is the 2 (3 4 5 6 7 8 9 10 J Q K A 2 from low to high). 52 is the small (black) joker,
// rank 13, and 53 the big (red) joker, rank 14. Suits never matter in play.

export const ACE = 11;
export const TWO = 12;
export const SJ = 13;
export const BJ = 14;
export const LABELS = ['3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A', '2', 'Joker', 'JOKER'];
export const SUITS = ['♠', '♡', '♣', '♢']; // spade, heart, club, diamond (outlined = red)

export function rankOf(card) {
  return card < 52 ? card >> 2 : card - 39;
}

export function suitOf(card) {
  return card < 52 ? card & 3 : -1;
}

export function counts(cards) {
  const c = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < cards.length; i++) c[rankOf(cards[i])]++;
  return c;
}

// Low to high, suits in a fixed order so a hand never jumps around.
export function sortCards(cards) {
  return cards.slice().sort((a, b) => a - b);
}

export function fullDeck() {
  const d = [];
  for (let i = 0; i < 54; i++) d.push(i);
  return d;
}

export function shuffle(deck, rand) {
  const r = rand || Math.random;
  const d = deck.slice();
  for (let i = d.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    const t = d[i];
    d[i] = d[j];
    d[j] = t;
  }
  return d;
}

// ---- combinations ----------------------------------------------------------------
//
// A combination is { type, rank, len, size }: rank is the rank of the main part (the lowest rank
// of a chain), len the number of ranks in a chain (1 otherwise) and size the number of cards.

export const NAMES = {
  single: 'Single',
  pair: 'Pair',
  triple: 'Three of a kind',
  triple1: 'Three + one',
  triple2: 'Three + pair',
  straight: 'Straight',
  pairs: 'Pairs in a row',
  plane: 'Airplane',
  plane1: 'Airplane + wings',
  plane2: 'Airplane + pair wings',
  quad2: 'Four + two',
  quad4: 'Four + two pairs',
  bomb: 'Bomb',
  rocket: 'Rocket',
};

// Chains (straights, pairs in a row, airplanes) run from 3 up to A: never a 2 or a joker.
function isRun(ranks) {
  for (let i = 1; i < ranks.length; i++) if (ranks[i] !== ranks[i - 1] + 1) return false;
  return ranks[ranks.length - 1] <= ACE;
}

function presentRanks(c) {
  const out = [];
  for (let r = 0; r < 15; r++) if (c[r]) out.push(r);
  return out;
}

// Every way to read these cards as a combination; empty if they make none. Kickers follow the
// Pagat rules: never the rank of the main part, never both jokers, wing pairs all different.
export function parse(cards) {
  const n = cards.length;
  const out = [];
  if (!n) return out;
  const c = counts(cards);
  const ranks = presentRanks(c);
  const add = (type, rank, len) => out.push({ type, rank, len: len || 1, size: n });

  if (n === 1) {
    add('single', ranks[0]);
    return out;
  }
  if (n === 2) {
    if (c[SJ] && c[BJ]) add('rocket', BJ);
    else if (ranks.length === 1) add('pair', ranks[0]);
    return out;
  }
  if (ranks.length === 1) {
    if (n === 3) add('triple', ranks[0]);
    else if (n === 4) add('bomb', ranks[0]);
    return out;
  }
  const all = (k) => ranks.every((r) => c[r] === k);
  if (n >= 5 && ranks.length === n && isRun(ranks)) add('straight', ranks[0], n);
  if (n >= 6 && n % 2 === 0 && ranks.length === n / 2 && all(2) && isRun(ranks)) add('pairs', ranks[0], n / 2);
  if (n >= 6 && n % 3 === 0 && ranks.length === n / 3 && all(3) && isRun(ranks)) add('plane', ranks[0], n / 3);

  if (n === 4 && ranks.length === 2) {
    ranks.forEach((r) => {
      if (c[r] === 3) add('triple1', r);
    });
  }
  if (n === 5 && ranks.length === 2) {
    const t = ranks.filter((r) => c[r] === 3)[0];
    const p = ranks.filter((r) => c[r] === 2)[0];
    if (t !== undefined && p !== undefined) add('triple2', t);
  }
  if (n === 6) {
    ranks.forEach((r) => {
      if (c[r] === 4 && !(c[SJ] && c[BJ])) add('quad2', r);
    });
  }
  if (n === 8) {
    ranks.forEach((r) => {
      if (c[r] !== 4) return;
      const rest = ranks.filter((x) => x !== r);
      if (rest.length === 2 && rest.every((x) => c[x] === 2)) add('quad4', r);
    });
  }
  // Airplanes with wings: k triples in a row plus k singles or k different pairs.
  if (n >= 8 && n % 4 === 0) {
    const k = n / 4;
    for (let s = 0; s + k - 1 <= ACE; s++) {
      let ok = true;
      for (let r = s; r < s + k; r++) if (c[r] !== 3) ok = false;
      if (!ok) continue;
      if (c[SJ] && c[BJ]) continue;
      add('plane1', s, k);
    }
  }
  if (n >= 10 && n % 5 === 0) {
    const k = n / 5;
    for (let s = 0; s + k - 1 <= ACE; s++) {
      let ok = true;
      for (let r = s; r < s + k; r++) if (c[r] !== 3) ok = false;
      if (!ok) continue;
      const rest = ranks.filter((r) => r < s || r >= s + k);
      if (rest.length === k && rest.every((r) => c[r] === 2)) add('plane2', s, k);
    }
  }
  return out;
}

// Does combination a beat combination b?
export function beats(a, b) {
  if (!b) return true;
  if (a.type === 'rocket') return true;
  if (b.type === 'rocket') return false;
  if (a.type === 'bomb' && b.type !== 'bomb') return true;
  if (a.type !== 'bomb' && b.type === 'bomb') return false;
  return a.type === b.type && a.len === b.len && a.size === b.size && a.rank > b.rank;
}

// How to read cards played now: against `last`, the reading that beats it; leading, the plainest
// reading (an airplane without wings before one with wings), then the strongest.
export function reading(cards, last) {
  const all = parse(cards);
  if (last) {
    const ok = all.filter((x) => beats(x, last));
    ok.sort((a, b) => b.rank - a.rank);
    return ok[0] || null;
  }
  if (!all.length) return null;
  const order = ['rocket', 'bomb', 'straight', 'pairs', 'plane'];
  all.sort((a, b) => {
    const pa = order.indexOf(a.type) >= 0 ? 0 : 1;
    const pb = order.indexOf(b.type) >= 0 ? 0 : 1;
    return pa - pb || b.rank - a.rank;
  });
  return all[0];
}

// Why cards can't be played, in a few plain words, or '' if they can.
export function problem(cards, last) {
  if (!cards.length) return 'Pick some cards first.';
  const all = parse(cards);
  if (!all.length) return 'Those cards don’t make a set.';
  if (last && !reading(cards, last)) {
    if (all.some((x) => x.type === last.type)) return 'Not big enough to beat ' + describe(last) + '.';
    return 'You need ' + article(last) + ', a bomb or the rocket.';
  }
  return '';
}

function article(combo) {
  const name = NAMES[combo.type].toLowerCase();
  if (combo.len > 1 && (combo.type === 'straight' || combo.type === 'pairs' || combo.type.indexOf('plane') === 0)) {
    return 'a bigger ' + name + ' of the same length';
  }
  return 'a bigger ' + name;
}

export function cardText(card) {
  const r = rankOf(card);
  if (r === BJ) return 'Big joker';
  if (r === SJ) return 'Small joker';
  return LABELS[r];
}

// "7 7 7 + 4" style text for a play.
export function playText(cards, combo) {
  const sorted = sortCards(cards);
  const c = counts(sorted);
  let main = [];
  let rest = [];
  if (combo && /^(triple[12]|plane[12]|quad[24])$/.test(combo.type)) {
    const k = combo.type.indexOf('quad') === 0 ? 4 : 3;
    const took = c.map(() => 0);
    sorted.forEach((x) => {
      const r = rankOf(x);
      if (r >= combo.rank && r < combo.rank + combo.len && took[r] < k) {
        took[r]++;
        main.push(x);
      } else rest.push(x);
    });
  } else main = sorted;
  const words = (list) => list.map((x) => (rankOf(x) >= SJ ? cardText(x) : LABELS[rankOf(x)])).join(' ');
  return words(main) + (rest.length ? ' + ' + words(rest) : '');
}

export function describe(combo) {
  return NAMES[combo.type].toLowerCase();
}

// ---- finding plays -------------------------------------------------------------------

// Cheapest kickers: lone low cards first, then cards from pairs, never both jokers, 2s and
// jokers only when nothing else will do. Returns a list of ranks (with repeats) or null.
function pickSingles(c, banned, k) {
  const left = c.slice();
  const out = [];
  for (let i = 0; i < k; i++) {
    let best = -1;
    let bestKey = Infinity;
    for (let r = 0; r < 15; r++) {
      if (!left[r] || banned[r]) continue;
      if ((r === SJ && out.indexOf(BJ) >= 0) || (r === BJ && out.indexOf(SJ) >= 0)) continue;
      const key = (left[r] === 1 ? 0 : left[r] === 2 ? 20 : left[r] === 3 ? 40 : 60) + (r >= TWO ? 100 : 0) + r;
      if (key < bestKey) {
        bestKey = key;
        best = r;
      }
    }
    if (best < 0) return null;
    out.push(best);
    left[best]--;
  }
  return out;
}

function pickPairs(c, banned, k) {
  const options = [];
  for (let r = 0; r <= TWO; r++) {
    if (c[r] >= 2 && !banned[r]) options.push({ r, key: (c[r] === 2 ? 0 : c[r] === 3 ? 20 : 40) + (r >= TWO ? 100 : 0) + r });
  }
  if (options.length < k) return null;
  options.sort((a, b) => a.key - b.key);
  const out = [];
  for (let i = 0; i < k; i++) out.push(options[i].r, options[i].r);
  return out;
}

// Turn a list of ranks (with repeats) into actual cards from the hand.
export function cardsForRanks(hand, ranks) {
  const pool = sortCards(hand);
  const out = [];
  ranks.forEach((r) => {
    for (let i = 0; i < pool.length; i++) {
      if (rankOf(pool[i]) === r) {
        out.push(pool[i]);
        pool.splice(i, 1);
        return;
      }
    }
  });
  return out.length === ranks.length ? out : null;
}

function repeat(r, k) {
  const out = [];
  for (let i = 0; i < k; i++) out.push(r);
  return out;
}

function runRanks(s, len, k) {
  let out = [];
  for (let r = s; r < s + len; r++) out = out.concat(repeat(r, k));
  return out;
}

function banList(lo, hi) {
  const b = [];
  for (let r = 0; r < 15; r++) b.push(r >= lo && r <= hi);
  return b;
}

// Plays of one type (and chain length) from counts c with main rank above minRank, as rank lists.
function ofType(c, type, len, minRank) {
  const out = [];
  const from = minRank + 1;
  const chain = (k, minLen) => {
    const lens = len ? [len] : [];
    if (!len) for (let L = minLen; L <= 12; L++) lens.push(L);
    lens.forEach((L) => {
      for (let s = from; s + L - 1 <= ACE; s++) {
        let ok = true;
        for (let r = s; r < s + L; r++) if (c[r] < k) ok = false;
        if (ok) out.push({ s, L, ranks: runRanks(s, L, k) });
      }
    });
  };
  if (type === 'single') {
    for (let r = from; r < 15; r++) if (c[r] >= 1) out.push({ s: r, L: 1, ranks: [r] });
  } else if (type === 'pair' || type === 'triple' || type === 'triple1' || type === 'triple2') {
    const k = type === 'pair' ? 2 : 3;
    for (let r = from; r <= TWO; r++) {
      if (c[r] < k) continue;
      let ranks = repeat(r, k);
      if (type === 'triple1' || type === 'triple2') {
        const banned = banList(r, r);
        const kick = type === 'triple1' ? pickSingles(c, banned, 1) : pickPairs(c, banned, 1);
        if (!kick) continue;
        ranks = ranks.concat(kick);
      }
      out.push({ s: r, L: 1, ranks });
    }
  } else if (type === 'straight') chain(1, 5);
  else if (type === 'pairs') chain(2, 3);
  else if (type === 'plane' || type === 'plane1' || type === 'plane2') {
    const before = out.length;
    chain(3, 2);
    if (type !== 'plane') {
      const planes = out.splice(before);
      planes.forEach((p) => {
        const banned = banList(p.s, p.s + p.L - 1);
        const kick = type === 'plane1' ? pickSingles(c, banned, p.L) : pickPairs(c, banned, p.L);
        if (kick) out.push({ s: p.s, L: p.L, ranks: p.ranks.concat(kick) });
      });
    }
  } else if (type === 'quad2' || type === 'quad4' || type === 'bomb') {
    for (let r = from; r <= TWO; r++) {
      if (c[r] !== 4) continue;
      let ranks = repeat(r, 4);
      if (type !== 'bomb') {
        const banned = banList(r, r);
        const kick = type === 'quad2' ? pickSingles(c, banned, 2) : pickPairs(c, banned, 2);
        if (!kick) continue;
        ranks = ranks.concat(kick);
      }
      out.push({ s: r, L: 1, ranks });
    }
  } else if (type === 'rocket') {
    if (c[SJ] && c[BJ]) out.push({ s: BJ, L: 1, ranks: [SJ, BJ] });
  }
  return out;
}

const ALL_TYPES = ['single', 'pair', 'triple', 'triple1', 'triple2', 'straight', 'pairs', 'plane', 'plane1', 'plane2', 'quad2', 'quad4'];

// Every play from `hand` that may follow `last` (or lead, if last is null), one choice of
// kickers each, as { cards, combo }. Ordered from the cheapest; bombs and the rocket last.
export function plays(hand, last) {
  const c = counts(hand);
  const found = [];
  const take = (type, len, minRank) => {
    ofType(c, type, len, minRank).forEach((p) => {
      const cards = cardsForRanks(hand, p.ranks);
      if (!cards) return;
      const combo = reading(cards, last && type !== 'bomb' && type !== 'rocket' ? last : null);
      if (!combo) return;
      if (last && !beats(combo, last)) return;
      found.push({ cards, combo });
    });
  };
  if (!last) {
    ALL_TYPES.forEach((t) => take(t, 0, -1));
    take('bomb', 0, -1);
    take('rocket', 0, -1);
  } else if (last.type !== 'rocket') {
    if (last.type !== 'bomb') take(last.type, last.len, last.rank);
    take('bomb', 0, last.type === 'bomb' ? last.rank : -1);
    take('rocket', 0, -1);
  }
  const weight = (x) => (x.combo.type === 'rocket' ? 200 : x.combo.type === 'bomb' ? 100 : 0);
  found.sort((a, b) => weight(a) - weight(b) || a.combo.rank - b.combo.rank || a.cards.length - b.cards.length);
  return found;
}

export function hasCards(hand, cards) {
  const pool = hand.slice();
  for (let i = 0; i < cards.length; i++) {
    const k = pool.indexOf(cards[i]);
    if (k < 0) return false;
    pool.splice(k, 1);
  }
  return true;
}

export function without(hand, cards) {
  return hand.filter((x) => cards.indexOf(x) < 0);
}
