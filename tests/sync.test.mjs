import test from 'node:test';
import assert from 'node:assert/strict';
import { Guest, Host, newRoom } from '../js/room.js';
import { chooseBid, choosePlay } from '../js/ai.js';
import { seeFor } from '../js/game.js';

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// A relay that drops, duplicates and reorders messages, with a fake clock.
function network(opts) {
  const rand = rng(opts.seed);
  let now = 1000;
  const queue = [];
  const subs = { h2g: [], g2h: [] };
  return {
    now: () => now,
    sub(topic, fn) {
      subs[topic].push(fn);
    },
    pub(topic, msg) {
      const text = JSON.stringify(msg);
      const copies = rand() < opts.drop ? 0 : rand() < opts.dup ? 2 : 1;
      for (let i = 0; i < copies; i++) queue.push({ at: now + 20 + Math.floor(rand() * 200), topic, text });
    },
    step(ms) {
      now += ms;
      queue.sort((a, b) => a.at - b.at);
      while (queue.length && queue[0].at <= now) {
        const m = queue.shift();
        subs[m.topic].forEach((fn) => fn(JSON.parse(m.text)));
      }
    },
  };
}

function table(seed, guests, drop) {
  const net = network({ seed, drop: drop === undefined ? 0.25 : drop, dup: 0.2 });
  const rand = rng(seed + 1);
  const host = new Host({
    room: newRoom('host1', 'Panda', 'normal'),
    now: net.now,
    rand,
    send: (m) => net.pub('h2g', Object.assign({ from: 'host1' }, m)),
  });
  net.sub('g2h', (m) => host.handle(m));
  const gs = [];
  for (let i = 0; i < guests; i++) {
    const id = 'guest' + i;
    const g = new Guest({ id, name: 'Kid' + i, now: net.now, send: (m) => net.pub('g2h', Object.assign({ from: id }, m)) });
    net.sub('h2g', (m) => g.handle(m));
    gs.push(g);
  }
  return { net, host, gs };
}

// One "second" of the world: heartbeats every 2.5 s, people and computers act when it's their turn.
function run(t, maxSeconds, until) {
  const { net, host, gs } = t;
  let lastBeat = 0;
  for (let ms = 0; ms < maxSeconds * 1000; ms += 250) {
    net.step(250);
    if (ms - lastBeat >= 2500) {
      lastBeat = ms;
      host.tick();
      gs.forEach((g) => g.tick());
    }
    if (host.computerToMove() && ms % 1000 === 0) host.computerMove();
    const g = host.game;
    if (g && g.phase !== 'over' && g.turn === 0) {
      const v = host.local().view;
      host.move(g.phase === 'bid' ? { k: 'bid', v: chooseBid(v.hand, v.bid) } : choosePlay(seeFor(v, 0)));
    }
    gs.forEach((guest) => {
      const v = guest.view;
      if (!v || guest.pending || v.phase === 'over' || v.turn !== guest.seat) return;
      guest.act(v.phase === 'bid' ? { k: 'bid', v: chooseBid(v.hand, v.bid) } : choosePlay(seeFor(v, guest.seat)));
    });
    if (until()) return true;
  }
  return false;
}

test('three devices finish several deals over a lossy relay', () => {
  const t = table(42, 2);
  const { net, host, gs } = t;
  // guests find the room
  run(t, 20, () => gs.every((g) => g.seat > 0));
  assert.deepEqual(gs.map((g) => g.seat).sort(), [1, 2]);
  assert.deepEqual(host.room.seats.map((s) => s.ai), [false, false, false]);
  host.start();
  let deals = 0;
  for (let d = 0; d < 5; d++) {
    const gid = host.game.gid;
    const done = run(t, 900, () => host.game.phase === 'over' && gs.every((g) => g.view && g.view.gid === host.game.gid && g.view.phase === 'over'));
    assert.ok(done, 'deal ' + gid + ' did not finish on every device');
    deals++;
    // everyone agrees on the result and the scores
    gs.forEach((g) => {
      assert.deepEqual(g.view.scores, host.game.scores);
      assert.deepEqual(g.view.result, host.game.result);
    });
    // a guest asks for the next deal
    gs[d % 2].act({ k: 'next' });
    run(t, 60, () => host.game.phase !== 'over');
  }
  assert.equal(deals, 5);
  // the guests really played: dozens of their moves were acknowledged each
  gs.forEach((g) => assert.ok(host.room.seqs[g.id] > 20, 'guest moves: ' + host.room.seqs[g.id]));
  net.step(5000);
});

test('a guest only ever sees its own hand', () => {
  const t = table(7, 2, 0);
  run(t, 10, () => t.gs.every((g) => g.seat > 0));
  t.host.start();
  run(t, 5, () => t.gs.every((g) => g.view));
  t.gs.forEach((g) => {
    assert.equal(g.view.hands, null);
    assert.equal(g.view.hand.length, 17);
    assert.deepEqual(g.view.hand, t.host.game.hands[g.seat]);
  });
});

test('one guest and a computer; a fourth device is turned away', () => {
  const t = table(9, 1, 0.1);
  run(t, 15, () => t.gs[0].seat > 0);
  assert.equal(t.host.room.seats[2].ai, true);
  t.host.start();
  assert.ok(run(t, 900, () => t.host.game.phase === 'over'));
  // a second and third guest arrive: one gets seat 2, the next is told the room is full
  let full = 0;
  const late = ['late1', 'late2'].map((id) => {
    const g = new Guest({ id, name: id, now: t.net.now, send: (m) => t.net.pub('g2h', Object.assign({ from: id }, m)), onFull: () => full++ });
    t.net.sub('h2g', (m) => g.handle(m));
    t.gs.push(g);
    return g;
  });
  run(t, 30, () => late.some((g) => g.seat === 2) && full > 0);
  assert.equal(late.filter((g) => g.seat === 2).length, 1);
  assert.ok(full > 0);
});

test('a guest leaving hands its seat to the computer mid-deal', () => {
  const t = table(13, 2, 0);
  run(t, 10, () => t.gs.every((g) => g.seat > 0));
  t.host.start();
  run(t, 20, () => t.host.game.phase === 'play');
  const leaver = t.gs.pop();
  leaver.handle = () => {}; // its page is closed
  t.net.pub('g2h', { t: 'bye', from: leaver.id });
  t.net.step(500);
  assert.equal(t.host.room.seats[leaver.seat].ai, true);
  assert.ok(run(t, 900, () => t.host.game.phase === 'over'));
});

test('a move is applied once even if its message repeats', () => {
  const t = table(21, 1, 0);
  run(t, 10, () => t.gs[0].seat > 0);
  t.host.start();
  // hand the first bid to the guest's seat by playing until it is their turn
  run(t, 30, () => t.host.game.phase === 'play');
  const n = t.host.game.n;
  const g = t.gs[0];
  // replay an old acknowledged move: nothing changes
  t.host.handle({ t: 'hb', from: g.id, name: g.name, seen: g.rev, epoch: g.epoch, act: { seq: 1, k: 'pass', gid: t.host.game.gid, n } });
  assert.equal(t.host.game.n, n);
});
