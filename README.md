# E-ink Dou Dizhu

Dou Dizhu (斗地主, Fight the Landlord) for one to three players, made for a black-and-white e-ink
tablet (Boox Note Air 2) and laptops. Static files, no build step, no server of its own.

**Play:** https://weilidai2001.github.io/eink-dou-di-zhu/

- **Play with computers**: you against two computer players (Easy or Normal), works offline.
- **Host a game for friends**: other devices tap **Join** and enter the four-digit room code;
  computers fill any empty seat, so 2 people + 1 computer or 3 people both work.

Built for e-ink: pure black and white, no animation, tap-only. Cards use the "Classic, bigger"
face from [eink-pao-de-kuai](https://github.com/weilidai2001/eink-pao-de-kuai): a big number in both
corners and pips as on a printed deck, with suits drawn as shapes (hearts and diamonds hollow, so
they differ from spades and clubs without colour). Small cards on the table show just the corner
number. Picked cards turn black. **Hint** suggests plays; the menu has a card counter, "Pass for me
when I can't beat" and **Clear ghosting**. When a new version is published, open pages reload once
so every device runs the same code.
Devices meet through public MQTT relays (one on port 443), like eink-battleship; the host runs the
game and each device only sees its own hand.

## Development

```bash
npm test     # rules, computer players, and 3-device games over a lossy relay (Node 18+)
npm start    # http://localhost:8651 (add ?seat=b for a second player in another tab)
```

Rules follow Wikipedia and Pagat (1-2-3 bidding, kickers never match the main rank, bombs and the
rocket double the score, spring doubles). When you change a cached file, bump `CACHE` in `sw.js`.
