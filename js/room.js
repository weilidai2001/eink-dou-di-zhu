// Keeps up to three devices in step over an unreliable relay. No DOM, no timers: the app calls
// tick() on an interval, which keeps this testable in Node.
//
// The host device runs the game and the computer players. Each guest is told only what its seat
// may see, with a revision number; guests send heartbeats saying which revision they have, and
// the host sends the state again to anyone behind. A guest's move rides on its heartbeats with a
// sequence number until the host's state acknowledges it, so lost, repeated or late messages
// never lose or double a move.

import { act, newDeal, nextDeal, seeFor, viewFor } from './game.js';
import { chooseBid, choosePlay } from './ai.js';

export const PEER_TIMEOUT = 10000;
const RESEND_GAP = 300;

function randomId() {
  return Math.random().toString(36).slice(2, 10);
}

export function cleanName(name) {
  return String(name || '')
    .replace(/[^\w \-'.!]/g, '')
    .trim()
    .slice(0, 14);
}

export function computerName(seat) {
  return 'Computer ' + (seat === 1 ? 'A' : 'B');
}

function computerSeat(seat) {
  return { id: null, name: computerName(seat), ai: true };
}

// A new room, held by the host. Seats 1 and 2 start as computers; guests take them over.
export function newRoom(hostId, name, skill) {
  return {
    epoch: randomId(),
    rev: 0,
    seats: [{ id: hostId, name: cleanName(name) || 'Player 1', ai: false }, computerSeat(1), computerSeat(2)],
    seqs: {},
    game: null,
    opts: { skill: skill === 'easy' ? 'easy' : 'normal' },
  };
}

export class Host {
  // opts: { room, send(msg), now(), rand(), onChange(e) }
  constructor(opts) {
    this.room = opts.room;
    this.send = opts.send || function () {};
    this.now = opts.now || Date.now;
    this.rand = opts.rand || Math.random;
    this.onChange = opts.onChange || function () {};
    this.seen = {};
    this.lastPush = {};
  }

  get game() {
    return this.room.game;
  }

  seatOf(id) {
    for (let i = 1; i < 3; i++) if (id && this.room.seats[i].id === id) return i;
    return -1;
  }

  online(seat) {
    if (seat === 0) return true;
    const id = this.room.seats[seat].id;
    return Boolean(id) && this.now() - (this.seen[id] || 0) < PEER_TIMEOUT;
  }

  seatsPublic() {
    return this.room.seats.map((x, i) => ({ name: x.name, ai: x.ai, online: x.ai || this.online(i) }));
  }

  stateFor(id, seat) {
    const r = this.room;
    return {
      t: 'st',
      to: id,
      epoch: r.epoch,
      rev: r.rev,
      seat,
      seats: this.seatsPublic(),
      opts: r.opts,
      ack: r.seqs[id] || 0,
      view: r.game ? viewFor(r.game, seat) : null,
    };
  }

  // The host's own view, shaped like what a guest receives.
  local() {
    const st = this.stateFor(this.room.seats[0].id, 0);
    return st;
  }

  pushTo(id, seat) {
    this.lastPush[id] = this.now();
    this.send(this.stateFor(id, seat));
  }

  broadcast() {
    for (let i = 1; i < 3; i++) {
      const id = this.room.seats[i].id;
      if (id) this.pushTo(id, i);
    }
  }

  commit() {
    this.room.rev++;
    this.broadcast();
    this.onChange({ public: true });
  }

  tick() {
    this.send({ t: 'hb', epoch: this.room.epoch, rev: this.room.rev, on: this.seatsPublic().map((s) => s.online) });
  }

  handle(msg) {
    if (!msg || !msg.from) return;
    const r = this.room;
    const from = msg.from;
    if (msg.t === 'bye') {
      const seat = this.seatOf(from);
      if (seat > 0) {
        r.seats[seat] = computerSeat(seat);
        this.commit();
      }
      return;
    }
    if (msg.t !== 'hb') return;
    const was = this.online(Math.max(0, this.seatOf(from)));
    this.seen[from] = this.now();
    let seat = this.seatOf(from);
    let changed = false;
    if (seat < 0) {
      for (let i = 1; i < 3 && seat < 0; i++) if (!r.seats[i].id) seat = i;
      if (seat < 0) {
        this.send({ t: 'full', to: from });
        return;
      }
      r.seats[seat] = { id: from, name: cleanName(msg.name) || 'Player ' + (seat + 1), ai: false };
      // Anything the guest sent before joining here is history.
      r.seqs[from] = msg.act && Number(msg.act.seq) > 0 ? Number(msg.act.seq) - 1 : 0;
      changed = true;
    }
    const name = cleanName(msg.name);
    if (name && name !== r.seats[seat].name) {
      r.seats[seat].name = name;
      changed = true;
    }
    if (msg.act && this.apply(seat, from, msg.act)) changed = true;
    if (changed || !was) this.commit();
    else if ((msg.seen !== r.rev || msg.epoch !== r.epoch) && this.now() - (this.lastPush[from] || 0) > RESEND_GAP) {
      this.pushTo(from, seat);
    } else this.onChange({ presence: true });
  }

  // A guest's move. Returns true if anything changed, including just the acknowledgement.
  apply(seat, id, a) {
    const r = this.room;
    const seq = Number(a.seq);
    if (!(seq > (r.seqs[id] || 0))) return false;
    r.seqs[id] = seq;
    this.play(seat, a);
    return true;
  }

  // Apply a move for a seat if it fits the current position. Returns whether it did.
  play(seat, a) {
    const r = this.room;
    const g = r.game;
    if (!g || !a) return false;
    if (a.k === 'next') {
      if (g.phase !== 'over' || a.gid !== g.gid) return false;
      r.game = nextDeal(g, this.rand);
      return true;
    }
    if (a.gid !== g.gid || a.n !== g.n) return false;
    const out = act(g, seat, a, this.rand);
    r.game = out.game;
    return out.ok;
  }

  // The host player's own move (seat 0).
  move(a) {
    const g = this.room.game;
    if (!g) return false;
    const full = Object.assign({ gid: g.gid, n: g.n }, a);
    if (!this.play(0, full)) return false;
    this.commit();
    return true;
  }

  start() {
    if (this.room.game) return false;
    this.room.game = newDeal(1, Math.floor(this.rand() * 3), null, this.rand);
    this.commit();
    return true;
  }

  setSkill(skill) {
    this.room.opts.skill = skill === 'easy' ? 'easy' : 'normal';
    this.commit();
  }

  // Hand an away player's seat to the computer (they can rejoin while a seat is free).
  freeSeat(seat) {
    if (seat < 1 || !this.room.seats[seat].id) return false;
    this.room.seats[seat] = computerSeat(seat);
    this.commit();
    return true;
  }

  // Whose turn is it, and is that a computer?
  computerToMove() {
    const g = this.room.game;
    if (!g || g.phase === 'over' || g.turn < 0) return false;
    return Boolean(this.room.seats[g.turn].ai);
  }

  // Let the computer whose turn it is move. Returns whether it did.
  computerMove() {
    if (!this.computerToMove()) return false;
    const g = this.room.game;
    const seat = g.turn;
    const v = viewFor(g, seat);
    const skill = this.room.opts.skill;
    const a = g.phase === 'bid' ? { k: 'bid', v: chooseBid(v.hand, v.bid, skill) } : choosePlay(seeFor(v, seat), skill);
    a.gid = g.gid;
    a.n = g.n;
    if (!this.play(seat, a)) {
      // Should never happen; never leave the table stuck on a computer.
      const fallback = g.phase === 'bid' ? { k: 'bid', v: 0 } : { k: 'pass' };
      if (!this.play(seat, Object.assign({ gid: g.gid, n: g.n }, fallback))) return false;
    }
    this.commit();
    return true;
  }
}

export class Guest {
  // opts: { id, name, send(msg), now(), saved, onChange(e), onFull() }
  constructor(opts) {
    const s = opts.saved || {};
    this.id = opts.id;
    this.name = opts.name;
    this.send = opts.send || function () {};
    this.now = opts.now || Date.now;
    this.onChange = opts.onChange || function () {};
    this.onFull = opts.onFull || function () {};
    this.epoch = s.epoch || null;
    this.rev = typeof s.rev === 'number' ? s.rev : -1;
    this.seat = typeof s.seat === 'number' ? s.seat : -1;
    this.seats = s.seats || null;
    this.view = s.view || null;
    this.opts = s.opts || { skill: 'normal' };
    this.ack = s.ack || 0;
    this.seq = s.seq || 0;
    this.pending = s.pending || null;
    this.hostSeen = 0;
    this.lastAsk = -Infinity;
  }

  saved() {
    return {
      epoch: this.epoch,
      rev: this.rev,
      seat: this.seat,
      seats: this.seats,
      view: this.view,
      opts: this.opts,
      ack: this.ack,
      seq: this.seq,
      pending: this.pending,
    };
  }

  hostOnline() {
    return this.hostSeen > 0 && this.now() - this.hostSeen < PEER_TIMEOUT;
  }

  tick() {
    this.lastAsk = this.now();
    this.send({ t: 'hb', name: this.name, seen: this.rev, epoch: this.epoch, act: this.pending });
  }

  // Queue a move ({ k, v, cards }); it is sent until the host confirms it.
  act(a) {
    if (this.pending || !this.view) return false;
    this.seq++;
    this.pending = Object.assign({ seq: this.seq, gid: this.view.gid, n: this.view.n }, a);
    this.tick();
    this.onChange({ public: false });
    return true;
  }

  handle(msg) {
    if (!msg) return;
    if (msg.t === 'full') {
      if (msg.to === this.id) this.onFull();
      return;
    }
    if (msg.t === 'hb') {
      this.hostSeen = this.now();
      if (Array.isArray(msg.on) && this.seats) {
        msg.on.forEach((on, i) => {
          if (this.seats[i]) this.seats[i].online = Boolean(on);
        });
      }
      if ((msg.epoch !== this.epoch || msg.rev > this.rev) && this.now() - this.lastAsk > RESEND_GAP) this.tick();
      this.onChange({ presence: true });
      return;
    }
    if (msg.t !== 'st' || msg.to !== this.id) return;
    this.hostSeen = this.now();
    if (msg.epoch === this.epoch && !(msg.rev > this.rev)) {
      this.onChange({ presence: true });
      return;
    }
    this.epoch = msg.epoch;
    this.rev = msg.rev;
    this.seat = msg.seat;
    this.seats = msg.seats;
    this.view = msg.view;
    this.opts = msg.opts || this.opts;
    this.ack = msg.ack || 0;
    if (this.pending && this.ack >= this.pending.seq) this.pending = null;
    if (this.seq < this.ack) this.seq = this.ack;
    this.onChange({ public: true });
  }
}
