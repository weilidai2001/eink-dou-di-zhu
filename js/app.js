// The interface: screens, the card table, taps, and the room connection.
// E-ink rules of thumb: no animation, no hover, big targets, and only repaint what changed.

import { BJ, LABELS, NAMES, SJ, counts, problem, rankOf, reading, sortCards, suitOf } from './cards.js';
import { hints } from './ai.js';
import { seeFor, stake } from './game.js';
import { Guest, Host, cleanName, newRoom } from './room.js';
import { Relay } from './net.js';

const params = new URLSearchParams(location.search);
// ?seat=b keeps a second copy apart, so several tabs on one computer can play each other.
const SEAT_KEY = params.get('seat') ? ':' + params.get('seat').replace(/\W/g, '') : '';
const KEY = 'eink-doudizhu:v1' + SEAT_KEY;
const ANIMALS = ['Panda', 'Tiger', 'Rabbit', 'Dragon', 'Monkey', 'Koala', 'Penguin', 'Fox', 'Owl', 'Dolphin', 'Lion', 'Turtle'];
const COMPUTER_DELAY = 1300;

const $ = (sel, root) => (root || document).querySelector(sel);

let store = load();
let host = null;
let guest = null;
let relay = null;
let beat = null;
let aiTimer = null;
let autoTimer = null;
let view = 'home'; // outside a room: 'home' | 'join'
let helpOpen = false;
let joinCode = '';
let sel = []; // selected cards
let hintList = null; // legal plays for the Hint button, worked out when first needed
let hintAt = -1;
let say = ''; // a one-off message, e.g. why a play was refused
let lastN = null;
let lastGid = null;
let wakeLock = null;

function randomId() {
  return Math.random().toString(36).slice(2, 10);
}

// ---- DOM helpers: touch the DOM only when something changed ----------------------

function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

function setHTML(el, html) {
  if (el.dataset.html !== html) {
    el.innerHTML = html;
    el.dataset.html = html;
  }
}

function toggle(el, cls, on) {
  if (el.classList.contains(cls) !== Boolean(on)) el.classList.toggle(cls, Boolean(on));
}

function show(el, on) {
  if (el.hidden !== !on) el.hidden = !on;
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
}

// ---- storage ---------------------------------------------------------------------

function load() {
  let d = null;
  try {
    d = JSON.parse(localStorage.getItem(KEY));
  } catch (err) {
    d = null;
  }
  if (!d || d.v !== 1) d = { v: 1 };
  if (!d.name) d.name = ANIMALS[Math.floor(Math.random() * ANIMALS.length)];
  d.settings = Object.assign({ counter: false, bigFirst: false, autoPass: false }, d.settings);
  if (d.skill !== 'normal') d.skill = 'easy';
  if (!d.mode || (d.mode !== 'guest' && !d.room) || (d.mode === 'guest' && !d.code)) {
    d.mode = null;
    d.room = null;
    d.guest = null;
  }
  return d;
}

function save() {
  if (host) store.room = host.room;
  if (guest) store.guest = guest.saved();
  try {
    localStorage.setItem(KEY, JSON.stringify(store));
  } catch (err) {
    // private mode or full storage: the game still works, it just won't survive a reload
  }
}

// ---- rooms -----------------------------------------------------------------------

function inRoom() {
  return Boolean(store.mode);
}

function online() {
  return store.mode === 'host' || store.mode === 'guest';
}

function startLocal() {
  closeRoom(); // never let an old room's save overwrite the new one
  store.mode = 'local';
  store.code = null;
  store.id = 'h' + randomId();
  store.room = newRoom(store.id, store.name, store.skill);
  store.guest = null;
  save();
  openRoom();
  host.start();
}

function startHost() {
  closeRoom(); // never let an old room's save overwrite the new one
  store.mode = 'host';
  store.code = String(1000 + Math.floor(Math.random() * 9000));
  store.id = 'h' + randomId();
  store.room = newRoom(store.id, store.name, store.skill);
  store.guest = null;
  save();
  openRoom();
}

function startGuest(code) {
  closeRoom(); // never let an old room's save overwrite the new one
  store.mode = 'guest';
  store.code = code;
  store.id = 'g' + randomId();
  store.room = null;
  store.guest = null;
  save();
  openRoom();
}

function openRoom() {
  closeRoom();
  resetHand();
  say = '';
  if (store.mode === 'guest') {
    guest = new Guest({
      id: store.id,
      name: store.name,
      saved: store.guest,
      send: (msg) => {
        if (relay) relay.send(msg);
      },
      onChange,
      onFull,
    });
  } else {
    host = new Host({
      room: store.room,
      send: (msg) => {
        if (relay) relay.send(msg);
      },
      onChange,
    });
    host.room.seats[0].name = store.name;
  }
  if (online()) {
    relay = new Relay({
      code: store.code,
      role: store.mode === 'host' ? 'h' : 'g',
      id: store.id,
      onMessage: onNet,
      onStatus: () => render(),
      onUp: () => {
        if (host) {
          host.tick();
          host.broadcast();
        }
        if (guest) guest.tick();
      },
    });
    relay.start();
    beat = setInterval(() => {
      if (host) host.tick();
      if (guest) guest.tick();
      render();
    }, 2500);
  }
  requestWakeLock();
  render();
}

function closeRoom() {
  if (beat) clearInterval(beat);
  beat = null;
  if (aiTimer) clearTimeout(aiTimer);
  aiTimer = null;
  if (autoTimer) clearTimeout(autoTimer);
  autoTimer = null;
  if (relay) relay.stop();
  relay = null;
  host = null;
  guest = null;
  releaseWakeLock();
}

function leaveRoom(sayBye) {
  const r = relay;
  if (r && sayBye !== false) r.send({ t: 'bye' });
  relay = null;
  closeRoom();
  if (r) setTimeout(() => r.stop(), 500);
  store.mode = null;
  store.room = null;
  store.guest = null;
  store.code = null;
  save();
  view = 'home';
  helpOpen = false;
  if (location.search) history.replaceState(null, '', location.pathname + (SEAT_KEY ? '?seat=' + params.get('seat') : ''));
  render();
}

function onNet(msg) {
  if (host) host.handle(msg);
  else if (guest) {
    if (msg.t === 'bye' && msg.from && msg.from.charAt(0) === 'h') {
      leaveRoom(false);
      openModal({
        title: 'The host left',
        body: '<p>The host device ended the game.</p>',
        buttons: [{ label: 'OK', value: true, primary: true }],
      });
      return;
    }
    guest.handle(msg);
  }
}

function onFull() {
  if (!guest || guest.seat >= 0) return;
  const code = store.code;
  leaveRoom(false);
  openModal({
    title: 'Room is full',
    body: '<p>Room ' + esc(code) + ' already has three players. Check the code on the host device.</p>',
    buttons: [{ label: 'OK', value: true, primary: true }],
  });
}

function onChange(e) {
  if (!e || !e.presence) save();
  render();
  scheduleComputer();
}

// The computer whose turn it is moves after a short pause, so people can follow along.
function scheduleComputer() {
  if (!host || aiTimer || !host.computerToMove()) return;
  aiTimer = setTimeout(() => {
    aiTimer = null;
    if (host) host.computerMove();
  }, COMPUTER_DELAY);
}

// Everything the screen needs, the same shape on the host and on a guest.
function state() {
  if (host) {
    const st = host.local();
    st.pending = null;
    return st;
  }
  if (guest) {
    return { seat: guest.seat, seats: guest.seats, view: guest.view, opts: guest.opts, pending: guest.pending };
  }
  return null;
}

function send(a) {
  say = '';
  if (host) return host.move(a);
  if (guest) return guest.act(a);
  return false;
}

// ---- cards -----------------------------------------------------------------------

// Card faces are the "A2 Classic, bigger" design from eink-pao-de-kuai: a corner index at both
// ends and pips laid out as on a printed card. Suits are drawn, not font glyphs, so they look the
// same on every device (and never turn into colour emoji), and hearts and diamonds are hollow so
// e-ink tells them apart without red. Shapes on a 100 x 100 grid; every subpath runs clockwise so
// the club's parts merge. Suit order matches cards.js: spade, heart, club, diamond.
const SUIT_PATHS = [
  'M50 4C62 22 94 38 94 62C94 76 84 84 72 84C63 84 57 80 53 74C54 84 58 90 66 95L34 95C42 90 46 84 47 74C43 80 37 84 28 84C16 84 6 76 6 62C6 38 38 22 50 4Z',
  'M50 92C34 76 6 60 6 34C6 18 17 8 30 8C40 8 47 14 50 22C53 14 60 8 70 8C83 8 94 18 94 34C94 60 66 76 50 92Z',
  'M50 7a20 20 0 1 1 0 40a20 20 0 1 1 0-40ZM27 38a20 20 0 1 1 0 40a20 20 0 1 1 0-40ZM73 38a20 20 0 1 1 0 40a20 20 0 1 1 0-40ZM40 42L60 42L63 62L37 62ZM53 60C53 78 56 88 64 95L36 95C44 88 47 78 47 60Z',
  'M50 4C60 22 72 36 87 50C72 64 60 78 50 96C40 78 28 64 13 50C28 36 40 22 50 4Z',
];

const CARD_STAR =
  '<svg class="star" viewBox="-6 -6 112 112" aria-hidden="true">' +
  '<path d="M50 6l12.6 27.5 30.1 3.3-22.4 20.3 6.2 29.6L50 71.6 23.5 86.7l6.2-29.6L7.3 36.8l30.1-3.3z"/></svg>';

// Where the pips of 2 ... 10 go, as [x, y] fractions of the pip field. Pips below the middle are
// upside down, as on a printed card.
const SPOTS = {
  2: [[0.5, 0], [0.5, 1]],
  3: [[0.5, 0], [0.5, 0.5], [0.5, 1]],
  4: [[0, 0], [1, 0], [0, 1], [1, 1]],
  5: [[0, 0], [1, 0], [0.5, 0.5], [0, 1], [1, 1]],
  6: [[0, 0], [1, 0], [0, 0.5], [1, 0.5], [0, 1], [1, 1]],
  7: [[0, 0], [1, 0], [0.5, 0.25], [0, 0.5], [1, 0.5], [0, 1], [1, 1]],
  8: [[0, 0], [1, 0], [0.5, 0.25], [0, 0.5], [1, 0.5], [0.5, 0.75], [0, 1], [1, 1]],
  9: [[0, 0], [1, 0], [0, 1 / 3], [1, 1 / 3], [0.5, 0.5], [0, 2 / 3], [1, 2 / 3], [0, 1], [1, 1]],
  10: [[0, 0], [1, 0], [0.5, 1 / 6], [0, 1 / 3], [1, 1 / 3], [0, 2 / 3], [1, 2 / 3], [0.5, 5 / 6], [0, 1], [1, 1]],
};

function suitSVG(s, cls, style) {
  const red = s === 1 || s === 3;
  return (
    '<svg class="pip' + (red ? ' rs' : '') + (cls ? ' ' + cls : '') + '"' + (style ? ' style="' + style + '"' : '') +
    ' viewBox="-8 -8 116 116" aria-hidden="true"><path d="' + SUIT_PATHS[s] + '"/></svg>'
  );
}

// The card element's classes: the rank (9s and 10s get smaller pips), red suits, jokers.
function cardClass(card) {
  const r = rankOf(card);
  if (r >= SJ) return 'card joker ' + (r === BJ ? 'big' : 'small');
  const s = suitOf(card);
  return 'card r' + LABELS[r] + (s === 1 || s === 3 ? ' red' : '');
}

// What goes inside a card. Everything is a span, so it may sit inside a button.
function faceHTML(card) {
  const r = rankOf(card);
  if (r >= SJ) {
    const word = '<b>J</b><b>O</b><b>K</b><b>E</b><b>R</b>';
    return (
      '<span class="ix">' + word + '</span><span class="ix br">' + word + '</span>' +
      '<span class="jstar">' + CARD_STAR + '<span>' + (r === BJ ? 'BIG' : 'SMALL') + '</span></span>'
    );
  }
  const lab = LABELS[r];
  const s = suitOf(card);
  const index = '<b' + (lab === '10' ? ' class="ten"' : '') + '>' + lab + '</b>' + suitSVG(s);
  let field;
  if (lab === 'A') field = suitSVG(s, 'ace');
  else if (lab === 'J' || lab === 'Q' || lab === 'K') {
    field = '<span class="court">' + suitSVG(s, 'cs') + '<span class="cl">' + lab + '</span>' + suitSVG(s, 'cs dn') + '</span>';
  } else {
    field = SPOTS[lab]
      .map((p) => suitSVG(s, p[1] > 0.5 ? 'spot dn' : 'spot', 'left:' + Math.round(p[0] * 1000) / 10 + '%;top:' + Math.round(p[1] * 1000) / 10 + '%'))
      .join('');
  }
  return '<span class="ix">' + index + '</span><span class="ix br">' + index + '</span><span class="field">' + field + '</span>';
}

// Below this width a card has no room for pips: it shows just its two corner indexes, bigger.
const COMPACT = 64;

function cardLabel(card) {
  const r = rankOf(card);
  if (r === BJ) return 'big joker';
  if (r === SJ) return 'small joker';
  return LABELS[r];
}

function miniHTML(cards, cls) {
  return (
    '<div class="minis compact' + (cls ? ' ' + cls : '') + '">' +
    sortCards(cards)
      .map((c) => '<span class="' + cardClass(c) + ' mini" aria-label="' + cardLabel(c) + '">' + faceHTML(c) + '</span>')
      .join('') +
    '</div>'
  );
}

function backsHTML(n) {
  let s = '<div class="minis">';
  for (let i = 0; i < n; i++) s += '<span class="card mini back"></span>';
  return s + '</div>';
}

function ordered(hand) {
  const h = sortCards(hand);
  return store.settings.bigFirst ? h.reverse() : h;
}

function resetHand() {
  sel = [];
  hintList = null;
  hintAt = -1;
}

// ---- screens -----------------------------------------------------------------------

function screenName() {
  if (helpOpen) return 'help';
  if (!inRoom()) return view;
  const st = state();
  if (!st || !st.view) return 'lobby';
  return 'play';
}

function connText() {
  if (store.mode === 'local') return 'Playing with computers';
  const room = 'Room ' + store.code + ' · ';
  if (!relay || relay.up() === 0) return room + 'offline, reconnecting';
  if (guest) {
    if (guest.seat < 0) return room + 'joining';
    return room + (guest.hostOnline() ? 'connected' : 'host away');
  }
  const humans = host.room.seats.filter((s, i) => i > 0 && !s.ai).length;
  return room + (humans ? humans + 1 + ' players' : 'waiting for friends');
}

function render() {
  const name = screenName();
  ['home', 'join', 'lobby', 'play', 'help'].forEach((s) => show($('#' + s), s === name));
  show($('#menu-btn'), inRoom());
  show($('#bar'), inRoom());
  setText($('#room-line'), inRoom() ? connText() : '');

  let status = '';
  let on = false;
  let actions = [];
  if (name === 'home') setText($('#my-name'), store.name);
  else if (name === 'join') renderJoin();
  else if (name === 'help') status = 'How to play';
  else if (name === 'lobby') {
    const out = renderLobby();
    status = out.status;
    actions = out.actions;
  } else if (name === 'play') {
    const out = renderPlay();
    status = out.status;
    on = out.on;
    actions = out.actions;
  }
  setText($('#status'), status);
  toggle($('#bar'), 'on', on);
  renderActions(name === 'help' ? [] : actions);
  document.title = (on ? '● ' : '') + 'E-ink Dou Dizhu';
  layout();
}

function renderJoin() {
  let boxes = '';
  for (let k = 0; k < 4; k++) boxes += '<span class="digit">' + (joinCode[k] || '') + '</span>';
  setHTML($('#code-boxes'), boxes);
  const btn = $('#keypad [data-key="join"]');
  if (btn) btn.disabled = joinCode.length !== 4;
}

function seatListHTML(seats, me) {
  return seats
    .map((s, i) => {
      let note;
      if (i === me) note = 'you, on this device';
      else if (i === 0) note = 'host';
      else if (s.ai) note = i === 0 ? '' : 'a friend can join here';
      else note = s.online ? 'joined' : 'away';
      const name = s.name;
      return (
        '<div class="seat-row' + (s.ai ? ' cpu' : '') + '"><span class="num">' + (i + 1) + '</span><span><b>' + esc(name) +
        '</b> <span class="note">' + esc(note) + '</span></span></div>'
      );
    })
    .join('');
}

function skillSeg(skill) {
  return [
    ['easy', 'Easy', 'good for learning'],
    ['normal', 'Normal', 'plays to win'],
  ]
    .map((x) => '<button type="button" data-skill="' + x[0] + '"' + (skill === x[0] ? ' class="on"' : '') + '>' + x[1] + '<br><span class="small">' + x[2] + '</span></button>')
    .join('');
}

function renderLobby() {
  const st = state();
  const isHost = Boolean(host);
  show($('#lobby-host'), isHost);
  show($('#lobby-guest'), !isHost);
  show($('#lobby-skill'), isHost);
  if (isHost) {
    setText($('#lobby-url'), location.host + location.pathname.replace(/index\.html$/, ''));
    setText($('#lobby-code'), store.code);
    setHTML($('#seat-list'), seatListHTML(st.seats, 0));
    setHTML($('#skill-seg'), skillSeg(host.room.opts.skill));
    const humans = st.seats.filter((s, i) => i > 0 && !s.ai).length;
    return {
      status: humans ? 'Ready when you are' : 'Waiting for friends',
      actions: [
        { act: 'leave', label: 'Cancel' },
        { act: 'start', label: humans === 2 ? 'Start game' : 'Start (computers fill in)', primary: true },
      ],
    };
  }
  setText($('#guest-code'), store.code);
  let note;
  if (!relay || relay.up() === 0) note = 'Connecting…';
  else if (!st || st.seat < 0) note = 'Looking for room ' + store.code + '… Is the host’s screen showing this code?';
  else note = 'You’re in! Waiting for the host to start.';
  setText($('#guest-note'), note);
  setHTML($('#seat-list'), st && st.seats ? seatListHTML(st.seats, st.seat) : '');
  return { status: st && st.seat >= 0 ? 'Joined room ' + store.code : 'Joining room ' + store.code, actions: [{ act: 'leave', label: 'Leave' }] };
}

// ---- the table ---------------------------------------------------------------------

function nameOf(st, i) {
  if (i === st.seat) return 'You';
  return st.seats[i] ? st.seats[i].name : '';
}

// The plays shown on the table: this round, or the round just won if a new one hasn't started.
function shownTrick(v) {
  return v.trick.length ? { list: v.trick, old: false } : { list: v.prev, old: true };
}

function lastBy(list, seat) {
  let out;
  list.forEach((x) => {
    if (x.s === seat) out = x;
  });
  return out;
}

function scoreText(n) {
  return (n > 0 ? '+' : '') + n;
}

function roleHTML(v, i) {
  if (v.landlord < 0) return '';
  return v.landlord === i ? '<span class="role ll">♛ Landlord</span>' : '<span class="role">Farmer</span>';
}

function saidHTML(v, i) {
  if (v.phase === 'bid') {
    const b = v.bids[i];
    if (b === null || b === undefined) return '';
    return '<span class="said">' + (b ? 'Bid ' + b : 'Pass') + '</span>';
  }
  if (v.phase === 'over') {
    const left = v.hands ? v.hands[i] : [];
    if (!left.length) return '<span class="said">Out!</span>';
    return '<span class="cap">Left:</span>' + miniHTML(left, 'left');
  }
  const t = shownTrick(v);
  const x = lastBy(t.list, i);
  if (!x) return '';
  if (!x.c) return '<span class="said' + (t.old ? ' old' : '') + '">Pass</span>';
  return miniHTML(x.c, t.old ? 'old' : '');
}

function oppHTML(st, i) {
  const v = st.view;
  const s = st.seats[i];
  const n = v.counts[i];
  const turn = v.turn === i;
  let tag = '';
  if (turn) tag = s.ai ? 'thinking…' : 'their turn';
  else if (!s.ai && !s.online) tag = 'away';
  return (
    '<div class="opp-top"><b class="nm">' + esc(nameOf(st, i)) + '</b>' + roleHTML(v, i) + '</div>' +
    '<div class="opp-mid"><span class="count' + (n <= 2 && v.phase === 'play' ? ' warn' : '') + '"><span class="card mini back"></span>' + n +
    (n <= 2 && v.phase === 'play' ? ' left!' : '') + '</span><span class="score">Score ' + scoreText(v.scores[i]) + '</span>' +
    (tag ? '<span class="tag">' + esc(tag) + '</span>' : '') + '</div>' +
    '<div class="opp-play">' + saidHTML(v, i) + '</div>'
  );
}

function kittyHTML(st) {
  const v = st.view;
  if (v.phase === 'bid') {
    return '<div class="kit"><span class="cap">Landlord’s cards</span>' + backsHTML(3) + '</div><div class="stake">' + esc(bidSummaryText(st)) + '</div>';
  }
  const s = stake(v);
  let stakeText = 'Bid ' + v.bid;
  if (v.bombs) stakeText += ' × ' + Math.pow(2, v.bombs) + ' (bomb' + (v.bombs > 1 ? 's' : '') + ') = ' + s;
  return '<div class="kit"><span class="cap">Landlord’s cards</span>' + miniHTML(v.kitty || []) + '</div><div class="stake">' + esc(stakeText) + '</div>';
}

function bidSummaryText(st) {
  const v = st.view;
  let best = -1;
  for (let i = 0; i < 3; i++) if (v.bids[i] && v.bids[i] === v.bid) best = i;
  return v.bid > 0 ? 'Top bid ' + v.bid + ': ' + nameOf(st, best) : 'No bids yet';
}

function counterHTML(v) {
  if (!store.settings.counter || v.phase === 'bid') return '';
  // Cards not yet seen: not in my hand and not played.
  const seen = counts(v.hand.concat(v.out));
  const total = [4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 1, 1];
  let html = '<div class="ctr"><span class="cap">Still out:</span>';
  for (let r = 14; r >= 0; r--) {
    const left = total[r] - seen[r];
    const label = r === BJ ? '★' : r === SJ ? '☆' : LABELS[r];
    html += '<span class="cc' + (left ? '' : ' none') + '"><b>' + label + '</b>' + left + '</span>';
  }
  return html + '</div>';
}

function resultHTML(st) {
  const v = st.view;
  const r = v.result;
  const me = st.seat;
  const iWon = (me === v.landlord) === r.landlordWon;
  let head = r.landlordWon ? 'The landlord wins!' : 'The farmers win!';
  head = (iWon ? 'You win! ' : 'You lose. ') + head;
  let why = 'Bid ' + r.base;
  if (r.bombs) why += ' × ' + Math.pow(2, r.bombs) + ' for ' + r.bombs + ' bomb' + (r.bombs > 1 ? 's' : '');
  if (r.spring) why += ' × 2: the farmers never played (spring)';
  if (r.anti) why += ' × 2: the landlord played only once';
  why += ' = ' + r.unit + ' each';
  let rows = '';
  for (let i = 0; i < 3; i++) {
    rows +=
      '<div class="res-row"><span>' + esc(nameOf(st, i)) + (i === v.landlord ? ' ♛' : '') + '</span><b>' + scoreText(r.delta[i]) +
      '</b><span class="tot">total ' + scoreText(v.scores[i]) + '</span></div>';
  }
  return '<div class="result"><h2>' + esc(head) + '</h2><p>' + esc(why) + '</p>' + rows + '</div>';
}

function comboName(cards, last) {
  const c = reading(cards, last);
  if (!c) return '';
  if (c.type === 'single') return cardLabel(cards[0]);
  if (c.type === 'pair') return 'pair of ' + LABELS[c.rank] + 's';
  return NAMES[c.type].toLowerCase();
}

function renderPlay() {
  const st = state();
  const v = st.view;
  const me = st.seat;
  const left = (me + 2) % 3;
  const right = (me + 1) % 3;

  // A new position: forget hints, keep only selected cards still in hand.
  if (v.n !== lastN || v.gid !== lastGid) {
    if (v.gid !== lastGid) {
      resetHand();
      say = '';
    }
    hintList = null;
    hintAt = -1;
    sel = sel.filter((c) => v.hand.indexOf(c) >= 0);
    if (v.n !== lastN) say = '';
    lastN = v.n;
    lastGid = v.gid;
  }

  const opps = [
    [$('#opp-l'), left],
    [$('#opp-r'), right],
  ];
  opps.forEach((o) => {
    setHTML(o[0], oppHTML(st, o[1]));
    toggle(o[0], 'turn', v.turn === o[1]);
    toggle(o[0], 'll', v.landlord === o[1]);
  });

  const myTurn = v.turn === me && v.phase !== 'over' && !st.pending;
  const follow = v.phase === 'play' && v.last && v.last.seat !== me;
  const canBeat = myTurn && follow ? hasAnswer(st) : true;

  // middle: the landlord's cards and stake, a message, the card counter, or the result
  if (v.phase === 'over') {
    setHTML($('#kitty'), kittyHTML(st));
    setHTML($('#msg'), resultHTML(st));
  } else {
    setHTML($('#kitty'), kittyHTML(st));
    setHTML($('#msg'), '<p>' + esc(message(st, myTurn, follow, canBeat)) + '</p>');
  }
  setHTML($('#counter'), counterHTML(v));

  // my row: what I did this round, my role and score
  let mine = '<div class="mine-top"><b>You</b>' + roleHTML(v, me) + '<span class="score">Score ' + scoreText(v.scores[me]) + '</span>';
  mine += '<span class="count">' + v.hand.length + ' card' + (v.hand.length === 1 ? '' : 's') + '</span></div>';
  mine += '<div class="mine-play">' + (v.phase === 'over' ? '' : saidHTML(v, me)) + '</div>';
  setHTML($('#mine'), mine);
  toggle($('#mine'), 'turn', myTurn);

  // my hand
  const fresh = v.phase === 'play' && v.landlord === me && v.played[me] === 0 && v.kitty ? v.kitty : [];
  const cards = ordered(v.hand)
    .map(
      (c) =>
        '<button type="button" class="' + cardClass(c) + (sel.indexOf(c) >= 0 ? ' sel' : '') + (fresh.indexOf(c) >= 0 ? ' new' : '') + '" data-c="' + c +
        '" aria-pressed="' + (sel.indexOf(c) >= 0) + '" aria-label="' + cardLabel(c) + '">' + faceHTML(c) + '</button>',
    )
    .join('');
  setHTML($('#hand'), cards);

  // actions and the status line
  let status;
  let actions;
  if (v.phase === 'over') {
    status = v.result.winner === me ? 'You played all your cards!' : nameOf(st, v.result.winner) + ' played all their cards';
    actions = [{ act: 'next', label: 'Deal again', primary: true, disabled: Boolean(st.pending) }];
  } else if (v.phase === 'bid') {
    status = myTurn ? 'Your bid' : st.pending ? 'Sending…' : nameOf(st, v.turn) + ' is bidding';
    actions = [0, 1, 2, 3].map((b) => ({
      act: 'bid' + b,
      label: b ? 'Bid ' + b : 'Pass',
      disabled: !myTurn || (b > 0 && b <= v.bid),
      primary: false,
    }));
  } else {
    if (st.pending) status = 'Sending…';
    else if (myTurn) status = follow ? (canBeat ? 'Your turn: beat it or pass' : 'Your turn: pass') : 'Your turn: play anything';
    else status = nameOf(st, v.turn) + (v.turn === me ? '' : st.seats[v.turn].ai ? ' is thinking' : '’s turn');
    const valid = sel.length && !problem(sel, follow ? v.last : null);
    actions = [
      { act: 'pass', label: 'Pass', disabled: !myTurn || !follow, primary: myTurn && follow && !canBeat },
      { act: 'clear', label: 'Clear', disabled: !sel.length },
      { act: 'hint', label: 'Hint', disabled: !myTurn || !canBeat },
      { act: 'play', label: 'Play', disabled: !myTurn || !sel.length, primary: Boolean(myTurn && valid) },
    ];
  }
  scheduleAutoPass(myTurn && follow && !canBeat);
  return { status, on: myTurn, actions };
}

// "Pass for me when I can't beat" (menu): pass after a pause long enough to see the play.
function scheduleAutoPass(want) {
  if (!want || !store.settings.autoPass) {
    if (autoTimer) clearTimeout(autoTimer);
    autoTimer = null;
    return;
  }
  if (autoTimer) return;
  autoTimer = setTimeout(() => {
    autoTimer = null;
    const st = state();
    if (!st || !st.view || st.pending) return;
    const v = st.view;
    if (v.phase === 'play' && v.turn === st.seat && follows(st) && !hasAnswer(st)) {
      sel = [];
      send({ k: 'pass' });
      render();
    }
  }, 1500);
}

function hasAnswer(st) {
  if (!hintList) hintList = hints(seeFor(st.view, st.seat));
  return hintList.length > 0;
}

function message(st, myTurn, follow, canBeat) {
  const v = st.view;
  if (say) return say;
  if (v.phase === 'bid') {
    const note = v.note === 'redeal' ? 'Nobody bid, so the cards were dealt again. ' : '';
    if (myTurn) {
      return note + (v.bid ? 'Bid higher than ' + v.bid + ' to become the landlord, or pass.' : 'Bid 1, 2 or 3 to become the landlord, or pass. Higher bids win more (and lose more).');
    }
    return note + 'Bidding to be the landlord.';
  }
  if (sel.length && myTurn) {
    const p = problem(sel, follow ? v.last : null);
    if (p) return p;
    return 'Play ' + comboName(sel, follow ? v.last : null) + '? Tap Play.';
  }
  if (v.phase === 'play' && v.played[v.landlord] === 0 && v.turn === v.landlord && !v.last) {
    return v.landlord === st.seat ? 'You are the landlord! The three cards marked with a dot are now yours. Play first.' : nameOf(st, v.landlord) + ' is the landlord and plays first.';
  }
  if (myTurn && follow) {
    const what = nameOf(st, v.last.seat) + ' played ' + comboName(v.last.cards, null) + '.';
    if (canBeat) return what + ' Beat it, or pass.';
    return what + (store.settings.autoPass ? ' You can’t beat it, so you pass.' : ' You can’t beat it: tap Pass.');
  }
  if (myTurn) {
    const t = v.prev.length ? 'Everyone passed, so you start. ' : '';
    return t + 'Play any set. Stuck? Tap Hint.';
  }
  if (v.last) return nameOf(st, v.last.seat) + ' played ' + comboName(v.last.cards, null) + '.';
  return nameOf(st, v.turn) + ' starts a new round.';
}

function renderActions(actions) {
  let html = '';
  actions.forEach((a) => {
    html +=
      '<button type="button" data-act="' + a.act + '"' + (a.primary ? ' class="primary"' : '') + (a.disabled ? ' disabled' : '') + '>' +
      esc(a.label) + '</button>';
  });
  const nav = $('#actions');
  setHTML(nav, html);
  show(nav, actions.length > 0);
  [1, 2, 3, 4].forEach((n) => toggle(nav, 'n' + n, n === actions.length));
}

// ---- layout: size the cards to the screen -------------------------------------------------

function layout() {
  const app = $('#app');
  const W = window.innerWidth;
  const H = window.innerHeight;
  document.documentElement.style.setProperty('--app-h', H + 'px');
  const landscape = W > H * 1.15;
  toggle(app, 'landscape', landscape);
  toggle(app, 'portrait', !landscape);
  const play = $('#play');
  if (play.hidden) return;
  const st = state();
  if (!st || !st.view) return;
  const n = Math.max(1, st.view.hand.length);
  const availW = W - 16;
  // The hand gets what's left after the other rows; up to three rows of cards.
  const barH = $('#bar').offsetHeight;
  const actH = $('#actions').hidden ? 0 : $('#actions').offsetHeight;
  const opps = Math.max($('#opp-l').offsetHeight, $('#opp-r').offsetHeight);
  const others = (landscape ? Math.max(opps, $('#mid').offsetHeight) : opps + $('#mid').offsetHeight) + $('#mine').offsetHeight;
  const availH = H - barH - actH - others - 16 - 8 * (landscape ? 4 : 5);
  let best = 0;
  let bestRows = 1;
  // More rows only if that makes the cards clearly bigger: one long row reads best.
  for (let rows = 1; rows <= 3; rows++) {
    const perRow = Math.ceil(n / rows);
    const byW = Math.floor(availW / perRow) - 4;
    const byH = Math.floor((availH / rows - 14) / 1.4);
    const w = Math.min(byW, byH, 100);
    if (w > best + (rows === 3 ? 12 : 6)) {
      best = w;
      bestRows = rows;
    }
  }
  const cw = Math.max(34, best);
  setVar($('#hand'), '--w', cw);
  toggle($('#hand'), 'compact', cw < COMPACT);
  setVar($('#hand'), '--per', Math.ceil(n / bestRows));
  // Played cards are smaller (the compact face: just the corner number and suit); panels hold
  // eight in a row, and longer plays wrap.
  const panelW = landscape ? W / 3 - 24 : W / 2 - 24;
  const mw = Math.max(26, Math.min(52, Math.floor(panelW / 8) - 3, Math.floor(cw * 0.66)));
  setVar(app, '--mw', mw);
}

function setVar(el, name, px) {
  const v = px + 'px';
  if (el.style.getPropertyValue(name) !== v) el.style.setProperty(name, v);
}

// ---- taps ---------------------------------------------------------------------------

function tapCard(c) {
  const k = sel.indexOf(c);
  if (k >= 0) sel.splice(k, 1);
  else sel.push(c);
  say = '';
  hintAt = -1;
  render();
}

function onAction(act) {
  const st = state();
  if (act === 'leave') return confirmLeave();
  if (act === 'start') {
    if (host) host.start();
    return;
  }
  if (!st || !st.view) return;
  const v = st.view;
  if (act === 'next') {
    resetHand();
    send({ k: 'next', gid: v.gid });
    render();
    return;
  }
  if (act.indexOf('bid') === 0) {
    send({ k: 'bid', v: Number(act.slice(3)) });
    render();
    return;
  }
  if (act === 'clear') {
    sel = [];
    hintAt = -1;
    say = '';
    render();
    return;
  }
  if (act === 'hint') {
    hasAnswer(st);
    if (!hintList.length) {
      say = 'Nothing in your hand can beat that. Tap Pass.';
      render();
      return;
    }
    hintAt = (hintAt + 1) % hintList.length;
    sel = hintList[hintAt].slice();
    const of = hintList.length > 1 && hintList.length < 10 ? ' of ' + hintList.length : '';
    const what = comboName(sel, follows(st) ? v.last : null);
    say = (hintList.length > 1 ? 'Idea ' + (hintAt + 1) + of + ': ' : 'Idea: ') + what + '. Tap Play' + (hintList.length > 1 ? ', or Hint for another.' : '.');
    render();
    return;
  }
  if (act === 'pass') {
    sel = [];
    send({ k: 'pass' });
    render();
    return;
  }
  if (act === 'play') {
    const last = follows(st) ? v.last : null;
    const p = problem(sel, last);
    if (p) {
      say = p;
      render();
      return;
    }
    const cards = sel.slice();
    if (send({ k: 'play', cards })) sel = [];
    render();
  }
}

function follows(st) {
  const v = st.view;
  return v.phase === 'play' && v.last && v.last.seat !== st.seat;
}

// Keyboard on a laptop: rank keys pick cards, Enter plays, P passes, H hints, Esc clears.
function onKey(event) {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (!$('#modal').hidden) {
    if (event.key === 'Escape') closeModal(null);
    return;
  }
  if (screenName() === 'join') {
    if (/^\d$/.test(event.key)) pressKey(event.key);
    else if (event.key === 'Backspace') pressKey('del');
    else if (event.key === 'Enter') pressKey('join');
    return;
  }
  if (screenName() !== 'play') return;
  const st = state();
  const v = st.view;
  const k = event.key.toLowerCase();
  if (v.phase === 'bid') {
    if (/^[0-3]$/.test(k)) onAction('bid' + k);
    return;
  }
  if (k === 'enter') onAction(v.phase === 'over' ? 'next' : 'play');
  else if (k === 'p' || k === ' ') onAction('pass');
  else if (k === 'h') onAction('hint');
  else if (k === 'escape' || k === 'backspace') onAction('clear');
  else {
    const map = { 0: 7, j: 8, q: 9, k: 10, a: 11, 2: 12, x: 13, z: 14 };
    let r = map[k];
    if (r === undefined && /^[3-9]$/.test(k)) r = Number(k) - 3;
    if (r === undefined) return;
    event.preventDefault();
    const ofRank = sortCards(v.hand).filter((c) => rankOf(c) === r);
    const free = ofRank.filter((c) => sel.indexOf(c) < 0);
    if (free.length) sel.push(free[0]);
    else sel = sel.filter((c) => rankOf(c) !== r);
    say = '';
    render();
  }
}

// ---- menu ----------------------------------------------------------------------------

async function openMenu() {
  const items = [['help', 'How to play']];
  if (host) {
    const skill = host.room.opts.skill;
    items.push(['skill', 'Computer players: ' + (skill === 'easy' ? 'Easy' : 'Normal') + ' (change)']);
    host.room.seats.forEach((s, i) => {
      if (i > 0 && !s.ai && !host.online(i)) items.push(['free' + i, 'Let the computer play for ' + s.name]);
    });
  }
  items.push(['counter', 'Card counter: ' + (store.settings.counter ? 'on' : 'off')]);
  items.push(['auto', 'Pass for me when I can’t beat: ' + (store.settings.autoPass ? 'on' : 'off')]);
  items.push(['order', store.settings.bigFirst ? 'Show small cards first' : 'Show big cards first']);
  items.push(['flash', 'Clear ghosting']);
  items.push(['leave', store.mode === 'local' ? 'Quit to the start' : 'Leave the game']);
  const pick = await openModal({
    title: 'Menu',
    body: '<div class="menu-list">' + items.map((it) => '<button type="button" data-value="' + it[0] + '">' + esc(it[1]) + '</button>').join('') + '</div>',
    buttons: [{ label: 'Close', value: null }],
  });
  if (pick === 'help') {
    helpOpen = true;
    render();
  } else if (pick === 'skill') {
    host.setSkill(host.room.opts.skill === 'easy' ? 'normal' : 'easy');
    store.skill = host.room.opts.skill;
    save();
  } else if (pick && pick.indexOf('free') === 0) host.freeSeat(Number(pick.slice(4)));
  else if (pick === 'counter' || pick === 'auto') {
    if (pick === 'counter') store.settings.counter = !store.settings.counter;
    else store.settings.autoPass = !store.settings.autoPass;
    save();
    render();
  } else if (pick === 'order') {
    store.settings.bigFirst = !store.settings.bigFirst;
    save();
    render();
  } else if (pick === 'flash') flashScreen();
  else if (pick === 'leave') confirmLeave();
}

async function confirmLeave() {
  const st = state();
  const playing = st && st.view && st.view.phase !== 'over';
  if (playing || (host && store.mode === 'host')) {
    const ok = await openModal({
      title: store.mode === 'local' ? 'Quit this game?' : 'Leave the game?',
      body: host && store.mode === 'host' ? '<p>The game ends for everyone in the room.</p>' : '<p>A computer takes over your cards.</p>',
      buttons: [
        { label: 'Stay', value: false },
        { label: 'Leave', value: true, primary: true },
      ],
    });
    if (!ok) return;
  }
  leaveRoom();
}

async function chooseName() {
  const pick = await openModal({
    title: 'Pick your name',
    body:
      '<div class="name-grid">' + ANIMALS.map((a) => '<button type="button" data-value="' + a + '"' + (a === store.name ? ' class="on"' : '') + '>' + a + '</button>').join('') +
      '</div><button type="button" class="type-name" data-value="__type">Type my own name</button>',
    buttons: [{ label: 'Cancel', value: null }],
  });
  let name = pick;
  if (pick === '__type') name = window.prompt('Your name', store.name);
  name = cleanName(name);
  if (!name) return;
  store.name = name;
  save();
  render();
}

async function chooseSkill() {
  const pick = await openModal({
    title: 'Play with computers',
    body: '<p>How strong should the two computer players be?</p><div class="seg modal-seg">' + skillSeg(store.skill) + '</div>',
    buttons: [{ label: 'Cancel', value: null }],
    onClick: (btn) => {
      if (btn.dataset.skill) {
        closeModal(btn.dataset.skill);
        return true;
      }
      return false;
    },
  });
  if (!pick) return;
  store.skill = pick;
  save();
  startLocal();
}

// ---- join keypad -------------------------------------------------------------------

function buildKeypad() {
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'del', '0', 'join'];
  $('#keypad').innerHTML = keys
    .map((k) => {
      const label = k === 'del' ? 'Delete' : k === 'join' ? 'Join' : k;
      return '<button type="button" data-key="' + k + '"' + (k === 'join' ? ' class="primary"' : '') + '>' + label + '</button>';
    })
    .join('');
}

function pressKey(k) {
  if (k === 'del') joinCode = joinCode.slice(0, -1);
  else if (k === 'join') {
    if (joinCode.length === 4) {
      const code = joinCode;
      joinCode = '';
      startGuest(code);
      return;
    }
  } else if (joinCode.length < 4) joinCode += k;
  render();
}

// ---- modal -----------------------------------------------------------------------

let modalDone = null;
let modalClick = null;

function openModal(opts) {
  if (modalDone) closeModal(null);
  const modal = $('#modal');
  setText($('#modal-title'), opts.title);
  $('.modal-body', modal).innerHTML = opts.body || '';
  $('.modal-buttons', modal).innerHTML = (opts.buttons || [])
    .map((b, k) => '<button type="button" data-btn="' + k + '"' + (b.primary ? ' class="primary"' : '') + '>' + esc(b.label) + '</button>')
    .join('');
  modal.hidden = false;
  modalClick = opts.onClick || null;
  return new Promise((resolve) => {
    modalDone = (value) => resolve(value);
    modal._buttons = opts.buttons || [];
  });
}

function closeModal(value) {
  const modal = $('#modal');
  modal.hidden = true;
  const done = modalDone;
  modalDone = null;
  modalClick = null;
  if (done) done(value);
}

function onModalClick(event) {
  const btn = event.target.closest('button');
  if (!btn) return;
  if (modalClick && modalClick(btn)) return;
  if (btn.dataset.btn !== undefined) {
    const b = $('#modal')._buttons[Number(btn.dataset.btn)];
    closeModal(b ? b.value : null);
  } else if (btn.dataset.value !== undefined) closeModal(btn.dataset.value);
}

// ---- e-ink helpers ---------------------------------------------------------------

// Full-screen black then white: clears ghosting on e-ink panels.
function flashScreen() {
  const flash = $('#flash');
  flash.className = '';
  flash.hidden = false;
  setTimeout(() => {
    flash.className = 'white';
    setTimeout(() => {
      flash.hidden = true;
    }, 250);
  }, 250);
}

async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator && document.visibilityState === 'visible' && inRoom()) {
      wakeLock = await navigator.wakeLock.request('screen');
    }
  } catch (err) {
    wakeLock = null;
  }
}

function releaseWakeLock() {
  if (wakeLock) wakeLock.release().catch(() => {});
  wakeLock = null;
}

// ---- start -----------------------------------------------------------------------

function onGo(go) {
  if (go === 'local') chooseSkill();
  else if (go === 'host') startHost();
  else if (go === 'join') {
    view = 'join';
    joinCode = '';
    render();
  } else if (go === 'home') {
    view = 'home';
    render();
  } else if (go === 'help') {
    helpOpen = true;
    render();
  } else if (go === 'back') {
    helpOpen = false;
    render();
  } else if (go === 'name') chooseName();
}

function init() {
  buildKeypad();
  document.addEventListener('click', (event) => {
    const t = event.target.closest('button');
    if (!t || t.closest('#modal')) return;
    if (t.dataset.c !== undefined) tapCard(Number(t.dataset.c));
    else if (t.dataset.go) onGo(t.dataset.go);
    else if (t.dataset.act) onAction(t.dataset.act);
    else if (t.dataset.key) pressKey(t.dataset.key);
    else if (t.dataset.skill && host && screenName() === 'lobby') {
      host.setSkill(t.dataset.skill);
      store.skill = t.dataset.skill;
      save();
    } else if (t.id === 'menu-btn') openMenu();
  });
  $('#modal').addEventListener('click', onModalClick);
  document.addEventListener('keydown', onKey);

  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(layout, 120);
  });
  const wake = () => {
    if (relay) relay.wake();
    if (host) {
      host.tick();
      host.broadcast();
    }
    if (guest) guest.tick();
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      wake();
      requestWakeLock();
      render();
    }
  });
  window.addEventListener('online', wake);
  window.addEventListener('pageshow', wake);

  const join = (params.get('join') || '').replace(/\D/g, '');
  if (inRoom()) {
    if (join.length === 4 && join !== store.code && store.mode !== 'host') startGuest(join);
    else {
      openRoom();
      scheduleComputer();
    }
  } else if (join.length === 4) startGuest(join);
  else render();

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    // When a new version takes over, reload once so every device runs the same code (as in
    // eink-pao-de-kuai). The game is saved, so a reload mid-game is safe. No reload on the very
    // first visit, when there is no old version.
    if (navigator.serviceWorker.controller) {
      let reloading = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (reloading) return;
        reloading = true;
        location.reload();
      });
    }
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

init();
