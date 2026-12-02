/* Moteur de Tarot (règles FFT simplifiées) — pur JS, sans dépendance.
   Cartes : "S1".."S14" (♠), "H.." (♥), "D.." (♦), "C.." (♣) ; 11=V 12=C 13=D 14=R
            "T1".."T21" atouts ; "EX" l'Excuse. */
(function (root) {
  const SUITS = ['S', 'H', 'C', 'D'];
  const CONTRACTS = [null, 'Petite', 'Garde', 'Garde sans', 'Garde contre'];
  const MULT = [0, 1, 2, 4, 6];
  const CHIEN = { 3: 6, 4: 6, 5: 3 };
  const POIGNEE = { 3: [13, 15, 18], 4: [10, 13, 15], 5: [8, 10, 13] };
  const POIGNEE_PTS = [20, 30, 40];
  const POIGNEE_NAMES = ['Simple poignée', 'Double poignée', 'Triple poignée'];
  const NEEDED = [56, 51, 41, 36];

  const suitOf = c => (c === 'EX' ? 'EX' : c[0]);
  const rankOf = c => (c === 'EX' ? 0 : parseInt(c.slice(1), 10));
  const isTrump = c => c[0] === 'T';
  const isOudler = c => c === 'EX' || c === 'T1' || c === 'T21';
  const isKing = c => !isTrump(c) && c !== 'EX' && rankOf(c) === 14;
  function points(c) {
    if (isOudler(c)) return 4.5;
    if (isTrump(c)) return 0.5;
    return { 14: 4.5, 13: 3.5, 12: 2.5, 11: 1.5 }[rankOf(c)] || 0.5;
  }

  function fullDeck() {
    const d = [];
    for (const s of SUITS) for (let r = 1; r <= 14; r++) d.push(s + r);
    for (let r = 1; r <= 21; r++) d.push('T' + r);
    d.push('EX');
    return d;
  }
  function shuffle(a) {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }
  function sortHand(h) {
    const order = c => {
      if (c === 'EX') return 1000;
      if (isTrump(c)) return 900 + rankOf(c);
      return SUITS.indexOf(c[0]) * 100 + rankOf(c);
    };
    return h.slice().sort((a, b) => order(a) - order(b));
  }

  function newGame(players) {
    return {
      players, // [{id,name,avatar}]
      n: players.length,
      dealer: Math.floor(Math.random() * players.length),
      scores: players.map(() => 0),
      history: [],
      handNo: 0,
      phase: 'lobby',
      log: [],
    };
  }

  function say(g, msg) {
    g.log.push(msg);
    if (g.log.length > 30) g.log.shift();
  }

  function deal(g) {
    const n = g.n;
    let hands, chien;
    for (let attempt = 0; attempt < 50; attempt++) {
      const d = shuffle(fullDeck());
      chien = d.slice(0, CHIEN[n]);
      const per = (78 - CHIEN[n]) / n;
      hands = [];
      for (let i = 0; i < n; i++) hands.push(d.slice(CHIEN[n] + i * per, CHIEN[n] + (i + 1) * per));
      // Petit sec : petit seul atout, sans excuse -> on redistribue
      const sec = hands.findIndex(h => h.includes('T1') && !h.includes('EX') && h.filter(isTrump).length === 1);
      if (sec < 0) break;
      say(g, `Petit sec chez ${g.players[sec].name} : on redistribue.`);
    }
    g.handNo++;
    g.hands = hands.map(sortHand);
    g.chien = chien;
    g.phase = 'bidding';
    g.bids = g.players.map(() => null); // null = pas encore parlé, 0 = passe, 1..4
    g.highestBid = 0;
    g.taker = null;
    g.contract = 0;
    g.bidder = (g.dealer + 1) % g.n;
    g.calledCard = null;
    g.partner = null;
    g.partnerRevealed = false;
    g.chienShown = null;
    g.discard = [];
    g.trick = [];
    g.trickLeader = (g.dealer + 1) % g.n;
    g.turn = g.trickLeader;
    g.trickNo = 0;
    g.lastTrick = null;
    g.won = g.players.map(() => []);
    g.excuseDebts = []; // {owner, winner}
    g.poignees = g.players.map(() => null); // {level, trumps}
    g.petitAuBout = null; // 'taker' | 'defense'
    g.result = null;
    say(g, `Donne n°${g.handNo} — ${g.players[g.dealer].name} distribue.`);
  }

  function startGame(g) {
    if (g.n < 3 || g.n > 5) throw new Error('Il faut 3, 4 ou 5 joueurs');
    deal(g);
  }

  function nextBidder(g) {
    for (let k = 1; k <= g.n; k++) {
      const p = (g.bidder + k) % g.n;
      if (g.bids[p] === null) {
        if (g.highestBid === 4) { g.bids[p] = 0; continue; } // rien au-dessus de la garde contre
        return p;
      }
    }
    return null;
  }

  function bid(g, p, value) {
    if (g.phase !== 'bidding' || p !== g.bidder) throw new Error("Ce n'est pas ton tour");
    if (value !== 0 && (value <= g.highestBid || value > 4)) throw new Error('Enchère trop basse');
    g.bids[p] = value;
    say(g, `${g.players[p].name} : ${value ? CONTRACTS[value] : 'passe'}`);
    if (value) { g.highestBid = value; g.taker = p; }
    const nb = nextBidder(g);
    if (nb !== null) { g.bidder = nb; return; }
    // fin des enchères
    if (!g.highestBid) {
      say(g, 'Tout le monde passe : nouvelle donne.');
      g.dealer = (g.dealer + 1) % g.n;
      deal(g);
      return;
    }
    g.contract = g.highestBid;
    say(g, `${g.players[g.taker].name} prend une ${CONTRACTS[g.contract]}.`);
    if (g.n === 5) { g.phase = 'calling'; return; }
    afterCall(g);
  }

  function callableCards(g) {
    const h = g.hands[g.taker];
    for (const r of [14, 13, 12, 11]) {
      if (!SUITS.every(s => h.includes(s + r))) return SUITS.map(s => s + r);
    }
    return SUITS.map(s => s + 14);
  }

  function callCard(g, p, card) {
    if (g.phase !== 'calling' || p !== g.taker) throw new Error("Ce n'est pas à toi d'appeler");
    if (!callableCards(g).includes(card)) throw new Error('Carte non appelable');
    g.calledCard = card;
    const holder = g.hands.findIndex(h => h.includes(card));
    g.partner = holder >= 0 && holder !== g.taker ? holder : null; // dans le chien ou chez le preneur => seul
    say(g, `${g.players[p].name} appelle le ${cardName(card)}.`);
    afterCall(g);
  }

  function afterCall(g) {
    if (g.contract <= 2) {
      g.chienShown = g.chien.slice();
      g.hands[g.taker] = sortHand(g.hands[g.taker].concat(g.chien));
      g.phase = 'discard';
    } else {
      say(g, g.contract === 3 ? 'Le chien va au preneur sans être vu.' : 'Le chien va à la défense.');
      startPlay(g);
    }
  }

  function discardAllowed(hand, k) {
    const normal = hand.filter(c => !isTrump(c) && c !== 'EX' && !isKing(c));
    if (normal.length >= k) return { cards: normal, trumpsOk: false };
    return { cards: normal.concat(hand.filter(c => isTrump(c) && !isOudler(c))), trumpsOk: true };
  }

  function doDiscard(g, p, cards) {
    if (g.phase !== 'discard' || p !== g.taker) throw new Error("Ce n'est pas à toi d'écarter");
    const k = g.chien.length;
    const hand = g.hands[p];
    if (!Array.isArray(cards) || cards.length !== k || new Set(cards).size !== k) throw new Error(`Il faut écarter ${k} cartes`);
    if (!cards.every(c => hand.includes(c))) throw new Error('Carte absente');
    if (cards.some(c => isKing(c) || isOudler(c))) throw new Error("Pas de roi ni de bout à l'écart");
    const normal = hand.filter(c => !isTrump(c) && c !== 'EX' && !isKing(c));
    const trumps = cards.filter(isTrump);
    if (trumps.length && !normal.every(c => cards.includes(c))) throw new Error("Atouts à l'écart seulement si on ne peut pas faire autrement");
    g.discard = cards.slice();
    g.hands[p] = hand.filter(c => !cards.includes(c));
    if (trumps.length) say(g, `Atout(s) à l'écart : ${trumps.map(cardName).join(', ')}`);
    startPlay(g);
  }

  function startPlay(g) {
    g.phase = 'playing';
    g.trickLeader = (g.dealer + 1) % g.n;
    g.turn = g.trickLeader;
    g.trick = [];
  }

  function legalMoves(g, p) {
    const hand = g.hands[p];
    if (g.phase !== 'playing' || p !== g.turn) return [];
    const played = g.trick.map(t => t.c).filter(c => c !== 'EX');
    if (!played.length) return hand.slice();
    const lead = suitOf(played[0]);
    const maxTrump = Math.max(0, ...played.filter(isTrump).map(rankOf));
    const myTrumps = hand.filter(isTrump);
    const overTrumps = myTrumps.filter(c => rankOf(c) > maxTrump);
    const withEx = arr => (hand.includes('EX') ? arr.concat('EX') : arr);
    if (lead !== 'T') {
      const follow = hand.filter(c => suitOf(c) === lead);
      if (follow.length) return withEx(follow);
    }
    if (myTrumps.length) return withEx(overTrumps.length ? overTrumps : myTrumps);
    return hand.slice();
  }

  function trickWinner(trick) {
    const real = trick.filter(t => t.c !== 'EX');
    if (!real.length) return trick[0].p;
    const trumps = real.filter(t => isTrump(t.c));
    if (trumps.length) return trumps.reduce((a, b) => (rankOf(b.c) > rankOf(a.c) ? b : a)).p;
    const lead = suitOf(real[0].c);
    return real.filter(t => suitOf(t.c) === lead).reduce((a, b) => (rankOf(b.c) > rankOf(a.c) ? b : a)).p;
  }

  function poigneeLevel(g, p) {
    const t = g.hands[p].filter(c => isTrump(c) || c === 'EX').length;
    const th = POIGNEE[g.n];
    let lvl = -1;
    th.forEach((v, i) => { if (t >= v) lvl = i; });
    return lvl;
  }

  function play(g, p, card, poignee) {
    if (!legalMoves(g, p).includes(card)) throw new Error('Carte non jouable');
    if (poignee !== undefined && poignee !== null && g.trickNo === 0 && !g.poignees[p]) {
      const max = poigneeLevel(g, p);
      if (poignee >= 0 && poignee <= max) {
        const need = POIGNEE[g.n][poignee];
        const trumps = sortHand(g.hands[p].filter(c => isTrump(c) || c === 'EX'));
        // on montre les atouts (l'excuse seulement si nécessaire)
        let shown = trumps.filter(c => c !== 'EX');
        shown = shown.length >= need ? shown.slice(shown.length - need) : trumps;
        g.poignees[p] = { level: poignee, shown };
        say(g, `${g.players[p].name} annonce une ${POIGNEE_NAMES[poignee]} !`);
      }
    }
    g.hands[p] = g.hands[p].filter(c => c !== card);
    g.trick.push({ p, c: card });
    if (card === g.calledCard && !g.partnerRevealed) {
      g.partnerRevealed = true;
      say(g, g.partner === null ? `${cardName(card)} : le preneur joue seul !` : `${g.players[p].name} est le partenaire !`);
    }
    if (g.trick.length < g.n) { g.turn = (g.turn + 1) % g.n; return; }
    // pli complet
    const w = trickWinner(g.trick);
    const last = g.hands.every(h => h.length === 0);
    const cards = g.trick.map(t => t.c);
    const ex = g.trick.find(t => t.c === 'EX');
    if (ex && !last) {
      g.won[ex.p].push('EX');
      g.won[w].push(...cards.filter(c => c !== 'EX'));
      g.excuseDebts.push({ owner: ex.p, winner: w });
    } else g.won[w].push(...cards);
    if (last && cards.includes('T1')) {
      g.petitAuBout = isTakerCamp(g, w) ? 'taker' : 'defense';
    }
    g.lastTrick = { cards: g.trick.slice(), winner: w };
    g.trickNo++;
    g.trick = [];
    g.trickLeader = w;
    g.turn = w;
    if (last) endHand(g);
  }

  function isTakerCamp(g, p) {
    return p === g.taker || (g.partner !== null && p === g.partner);
  }

  function endHand(g) {
    if (g.n === 5 && g.calledCard && !g.partnerRevealed) g.partnerRevealed = true;
    let takerCards = [], defCards = [];
    g.won.forEach((cards, p) => (isTakerCamp(g, p) ? takerCards : defCards).push(...cards));
    if (g.contract <= 3) takerCards.push(...(g.contract <= 2 ? g.discard : g.chien));
    else defCards.push(...g.chien);
    let tp = takerCards.reduce((s, c) => s + points(c), 0);
    // échange de l'excuse : le camp qui la garde donne une petite carte (0,5) au camp qui a gagné le pli
    for (const d of g.excuseDebts) {
      const ownerT = isTakerCamp(g, d.owner), winT = isTakerCamp(g, d.winner);
      if (ownerT && !winT) tp -= 0.5;
      if (!ownerT && winT) tp += 0.5;
    }
    const oudlers = takerCards.filter(isOudler).length;
    const needed = NEEDED[oudlers];
    const diff = tp - needed;
    const won = diff >= 0;
    const mult = MULT[g.contract];
    const sign = won ? 1 : -1;
    const base = Math.ceil(25 + Math.abs(diff)); // arrondi au point supérieur
    let pab = 0;
    if (g.petitAuBout) pab = (g.petitAuBout === 'taker' ? 1 : -1) * 10 * mult;
    let poig = 0;
    g.poignees.forEach(pg => { if (pg) poig += POIGNEE_PTS[pg.level]; });
    const S = sign * base * mult + pab + sign * poig;
    const deltas = g.players.map(() => -S);
    const defenders = g.players.map((_, i) => i).filter(i => !isTakerCamp(g, i)).length;
    if (g.partner !== null) {
      deltas[g.partner] = S;
      deltas[g.taker] = S * (defenders - 1);
    } else deltas[g.taker] = S * defenders;
    deltas.forEach((d, i) => (g.scores[i] += d));
    g.result = {
      taker: g.taker, partner: g.partner, contract: g.contract, points: tp, oudlers, needed, won,
      diff, base, mult, pab, poig, S, deltas, petitAuBout: g.petitAuBout,
    };
    g.history.push({ handNo: g.handNo, taker: g.taker, partner: g.partner, contract: g.contract, won, points: tp, needed, deltas });
    say(g, `${g.players[g.taker].name} ${won ? 'gagne' : 'chute'} : ${tp} points pour ${needed} (${diff >= 0 ? '+' : ''}${diff}).`);
    g.phase = 'handEnd';
  }

  function nextHand(g) {
    if (g.phase !== 'handEnd') return;
    g.dealer = (g.dealer + 1) % g.n;
    deal(g);
  }

  function cardName(c) {
    if (c === 'EX') return 'Excuse';
    if (isTrump(c)) return c === 'T1' ? 'Petit' : rankOf(c) + " d'atout";
    const r = rankOf(c);
    const rn = { 1: 'As', 11: 'Valet', 12: 'Cavalier', 13: 'Dame', 14: 'Roi' }[r] || r;
    const sn = { S: 'pique', H: 'cœur', C: 'trèfle', D: 'carreau' }[c[0]];
    return `${rn} de ${sn}`;
  }

  // Vue personnalisée envoyée à un joueur (ne révèle pas les autres mains)
  function viewFor(g, me) {
    const v = {
      phase: g.phase, n: g.n, me, handNo: g.handNo, dealer: g.dealer,
      players: g.players.map((p, i) => ({ name: p.name, avatar: p.avatar, score: g.scores[i], cards: g.hands ? g.hands[i].length : 0 })),
      log: g.log.slice(-6), history: g.history,
    };
    if (g.phase === 'lobby') return v;
    Object.assign(v, {
      hand: g.hands[me], bids: g.bids, bidder: g.bidder, highestBid: g.highestBid,
      taker: g.taker, contract: g.contract, calledCard: g.calledCard,
      partner: g.partnerRevealed || g.phase === 'handEnd' ? g.partner : undefined,
      partnerRevealed: g.partnerRevealed,
      chienShown: g.phase === 'discard' ? g.chienShown : null,
      trick: g.trick, turn: g.turn, trickNo: g.trickNo, lastTrick: g.lastTrick,
      legal: legalMoves(g, me), poignees: g.poignees,
      myPoignee: g.phase === 'playing' && g.trickNo === 0 && !g.poignees[me] && g.turn === me ? poigneeLevel(g, me) : -1,
      callable: g.phase === 'calling' && me === g.taker ? callableCards(g) : null,
      discardInfo: g.phase === 'discard' && me === g.taker ? { k: g.chien.length, ...discardAllowed(g.hands[me], g.chien.length) } : null,
      result: g.result,
      tricksTaken: g.won.map(w => w.length),
    });
    if (g.phase === 'handEnd') { v.chienFinal = g.chien; v.discard = g.discard; }
    return v;
  }

  function applyAction(g, p, a) {
    switch (a.type) {
      case 'bid': return bid(g, p, a.value);
      case 'call': return callCard(g, p, a.card);
      case 'discard': return doDiscard(g, p, a.cards);
      case 'play': return play(g, p, a.card, a.poignee);
      case 'next': return nextHand(g);
      default: throw new Error('Action inconnue');
    }
  }

  const Tarot = {
    CONTRACTS, MULT, POIGNEE, POIGNEE_NAMES, SUITS,
    suitOf, rankOf, isTrump, isOudler, isKing, points, fullDeck, sortHand, cardName,
    newGame, startGame, applyAction, legalMoves, viewFor, trickWinner,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = Tarot;
  else root.Tarot = Tarot;
})(this);
