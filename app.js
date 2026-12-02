/* Tarot entre potes — interface + réseau pair-à-pair (PeerJS).
   Le téléphone de l'hôte fait tourner la partie ; les autres s'y connectent avec le code. */
(function () {
  const T = window.Tarot;
  const PREFIX = 'tarotpotes-v1-';
  const AVATARS = ['🦊', '🐻', '🐼', '🐸', '🦁', '🐯', '🐙', '🦄', '🐧', '🦉', '🐺', '🐗', '🐢', '🦀', '🐝', '🐳'];
  const LS = {
    get(k) { try { return JSON.parse(localStorage.getItem('tarot.' + k)); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem('tarot.' + k, JSON.stringify(v)); } catch (e) {} },
    del(k) { try { localStorage.removeItem('tarot.' + k); } catch (e) {} },
  };
  const $app = document.getElementById('app');
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

  const S = {
    profile: LS.get('profile'),
    screen: 'home', // home | profile | connecting | lobby | game
    role: null, // 'host' | 'guest'
    code: null,
    peer: null,
    conn: null, // guest -> host
    conns: {}, // host : pid -> conn
    host: null, // host : { code, lobby:[profiles], game }
    view: null,
    selected: [],
    poignee: -1,
    status: '',
    modal: null,
    wasMyTurn: false,
    retry: null,
  };

  // ---------- Rendu des cartes ----------
  const SUIT_SYM = { S: '♠', H: '♥', D: '♦', C: '♣' };
  const RANK_TXT = { 1: '1', 11: 'V', 12: 'C', 13: 'D', 14: 'R' };
  function cardHTML(c, cls = '', extra = '') {
    if (!c) return `<div class="card back ${cls}"></div>`;
    if (c === 'EX') return `<div class="card excuse ${cls}" data-card="EX" ${extra}><span class="r">★</span><span class="s">Excuse</span></div>`;
    if (T.isTrump(c)) {
      const r = T.rankOf(c);
      return `<div class="card trump ${T.isOudler(c) ? 'oudler' : ''} ${cls}" data-card="${c}" ${extra}><span class="r">${r}</span><span class="s">atout</span></div>`;
    }
    const s = c[0], r = T.rankOf(c);
    const red = s === 'H' || s === 'D';
    return `<div class="card ${red ? 'red' : 'black'} ${cls}" data-card="${c}" ${extra}><span class="r">${RANK_TXT[r] || r}</span><span class="s">${SUIT_SYM[s]}</span></div>`;
  }

  // ---------- Réseau ----------
  function newPeer(id) {
    const opts = { debug: location.search.includes('debug') ? 2 : 0 };
    return id ? new Peer(id, opts) : new Peer(opts);
  }
  function genCode() {
    const L = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    return Array.from({ length: 4 }, () => L[Math.floor(Math.random() * L.length)]).join('');
  }

  // ===== HÔTE =====
  function hostCreate() {
    leaveCurrent(true);
    const code = genCode();
    S.host = { code, lobby: [S.profile], game: null };
    LS.set('host', S.host);
    hostStart();
  }
  function hostResume() {
    S.host = LS.get('host');
    if (!S.host) return;
    hostStart();
  }
  function hostStart() {
    S.role = 'host';
    S.code = S.host.code;
    S.screen = 'connecting';
    S.status = 'Ouverture de la table…';
    render();
    const open = () => {
      if (S.role !== 'host') return;
      const peer = newPeer(PREFIX + S.code);
      S.peer = peer;
      peer.on('open', () => { S.status = ''; hostBroadcast(); });
      peer.on('connection', conn => {
        conn.on('data', msg => hostOnMsg(conn, msg));
        conn.on('close', () => { if (conn.pid && S.conns[conn.pid] === conn) { delete S.conns[conn.pid]; hostBroadcast(); } });
        conn.on('error', () => {});
      });
      peer.on('disconnected', () => { if (!peer.destroyed) setTimeout(() => { try { peer.reconnect(); } catch (e) {} }, 1000); });
      peer.on('error', err => {
        if (err.type === 'unavailable-id') {
          // la table précédente n'est pas encore libérée côté serveur : on réessaie
          S.status = 'Reprise de la table… (quelques secondes)';
          render();
          peer.destroy();
          S.retry = setTimeout(open, 3000);
        } else if (err.type === 'network' || err.type === 'server-error' || err.type === 'socket-error') {
          S.status = 'Connexion perdue, nouvel essai…';
          render();
          peer.destroy();
          S.retry = setTimeout(open, 3000);
        }
      });
    };
    open();
  }
  function hostOnMsg(conn, msg) {
    const H = S.host;
    if (!msg || !H) return;
    if (msg.type === 'hello') {
      const prof = msg.profile;
      conn.pid = prof.id;
      if (H.game) {
        const idx = H.game.players.findIndex(p => p.id === prof.id);
        if (idx < 0) { conn.send({ type: 'error', msg: 'La partie a déjà commencé sans toi.' }); return; }
        H.game.players[idx].name = prof.name; H.game.players[idx].avatar = prof.avatar;
      } else {
        const i = H.lobby.findIndex(p => p.id === prof.id);
        if (i >= 0) H.lobby[i] = prof;
        else if (H.lobby.length >= 5) { conn.send({ type: 'error', msg: 'Table pleine (5 joueurs max).' }); return; }
        else H.lobby.push(prof);
      }
      if (S.conns[prof.id] && S.conns[prof.id] !== conn) { try { S.conns[prof.id].close(); } catch (e) {} }
      S.conns[prof.id] = conn;
      hostBroadcast();
    } else if (msg.type === 'action') {
      hostAction(conn.pid, msg.action, conn);
    } else if (msg.type === 'leave') {
      if (!H.game) { H.lobby = H.lobby.filter(p => p.id !== conn.pid); }
      delete S.conns[conn.pid];
      hostBroadcast();
    }
  }
  function hostAction(pid, action, conn) {
    const H = S.host;
    try {
      if (action.type === 'start') {
        if (pid !== S.profile.id) return;
        if (H.lobby.length < 3) throw new Error('Il faut au moins 3 joueurs');
        H.game = T.newGame(H.lobby.map(p => ({ id: p.id, name: p.name, avatar: p.avatar })));
        T.startGame(H.game);
      } else if (action.type === 'kick') {
        if (pid !== S.profile.id || H.game) return;
        H.lobby = H.lobby.filter(p => p.id !== action.id);
        if (S.conns[action.id]) { S.conns[action.id].send({ type: 'kicked' }); }
      } else if (action.type === 'shuffleSeats') {
        if (pid !== S.profile.id || H.game) return;
        const me = H.lobby[0];
        const rest = H.lobby.slice(1).sort(() => Math.random() - 0.5);
        H.lobby = [me, ...rest];
      } else {
        if (!H.game) return;
        const idx = H.game.players.findIndex(p => p.id === pid);
        if (idx < 0) return;
        T.applyAction(H.game, idx, action);
      }
    } catch (e) {
      if (conn) conn.send({ type: 'error', msg: e.message });
      else toast(e.message);
      return;
    }
    hostBroadcast();
  }
  function lobbyView(meId) {
    const H = S.host;
    return {
      phase: 'lobby', code: H.code,
      players: H.lobby.map(p => ({ id: p.id, name: p.name, avatar: p.avatar, online: p.id === S.profile.id || !!S.conns[p.id] })),
      isHost: meId === S.profile.id,
    };
  }
  function hostBroadcast() {
    const H = S.host;
    if (!H) return;
    LS.set('host', H);
    if (H.game) {
      H.game.players.forEach((p, i) => {
        const v = T.viewFor(H.game, i);
        v.code = H.code;
        v.online = H.game.players.map(q => q.id === S.profile.id || !!S.conns[q.id]);
        v.isHost = p.id === S.profile.id;
        if (p.id === S.profile.id) setView(v);
        else if (S.conns[p.id] && S.conns[p.id].open) S.conns[p.id].send({ type: 'state', view: v });
      });
    } else {
      H.lobby.forEach(p => {
        const v = lobbyView(p.id);
        if (p.id === S.profile.id) setView(v);
        else if (S.conns[p.id] && S.conns[p.id].open) S.conns[p.id].send({ type: 'state', view: v });
      });
    }
  }

  // ===== INVITÉ =====
  function guestJoin(code) {
    code = (code || '').toUpperCase().replace(/[^A-Z]/g, '');
    if (code.length !== 4) return toast('Le code fait 4 lettres');
    if (S.host && S.host.code === code) return hostResume();
    leaveCurrent(true);
    S.role = 'guest';
    S.code = code;
    LS.set('guest', { code });
    S.screen = 'connecting';
    S.status = `Connexion à la table ${code}…`;
    render();
    guestConnect();
  }
  function guestConnect() {
    if (S.role !== 'guest') return;
    clearTimeout(S.retry);
    const retry = (why) => {
      if (S.role !== 'guest') return;
      S.status = why || 'Connexion perdue, reconnexion…';
      if (!S.view) render(); else renderStatus();
      clearTimeout(S.retry);
      S.retry = setTimeout(guestConnect, 2500);
    };
    const go = () => {
      const conn = S.peer.connect(PREFIX + S.code, { reliable: true });
      S.conn = conn;
      const t = setTimeout(() => { if (!conn.open) { try { conn.close(); } catch (e) {} retry("L'hôte ne répond pas, nouvel essai…"); } }, 8000);
      conn.on('open', () => { clearTimeout(t); S.status = ''; conn.send({ type: 'hello', profile: S.profile }); renderStatus(); });
      conn.on('data', msg => {
        if (msg.type === 'state') setView(msg.view);
        else if (msg.type === 'error') { toast(msg.msg); if (!S.view) { leaveCurrent(); } }
        else if (msg.type === 'kicked') { toast("L'hôte t'a retiré de la table."); leaveCurrent(); }
      });
      conn.on('close', () => { clearTimeout(t); if (S.conn === conn) retry(); });
      conn.on('error', () => {});
    };
    if (S.peer && !S.peer.destroyed && S.peer.open) return go();
    if (S.peer) try { S.peer.destroy(); } catch (e) {}
    S.peer = newPeer();
    S.peer.on('open', go);
    S.peer.on('error', err => {
      if (err.type === 'peer-unavailable') retry(`Table ${S.code} introuvable — l'hôte a-t-il l'appli ouverte ? Nouvel essai…`);
      else retry();
    });
    S.peer.on('disconnected', () => { try { S.peer.reconnect(); } catch (e) {} });
  }

  function send(action) {
    if (S.role === 'host') hostAction(S.profile.id, action, null);
    else if (S.conn && S.conn.open) S.conn.send({ type: 'action', action });
    else toast('Pas connecté à la table…');
  }

  function leaveCurrent(silent) {
    clearTimeout(S.retry);
    if (S.role === 'guest' && S.conn && S.conn.open) try { S.conn.send({ type: 'leave' }); } catch (e) {}
    if (S.peer) try { S.peer.destroy(); } catch (e) {}
    if (S.role === 'host') LS.del('host');
    LS.del('guest');
    Object.assign(S, { role: null, code: null, peer: null, conn: null, conns: {}, host: null, view: null, selected: [], screen: 'home', status: '' });
    if (!silent) render();
  }

  // ---------- État de vue ----------
  function setView(v) {
    const prev = S.view;
    S.view = v;
    S.screen = v.phase === 'lobby' ? 'lobby' : 'game';
    if (!prev || prev.phase !== v.phase || prev.handNo !== v.handNo) { S.selected = []; S.poignee = -1; }
    if (v.hand) S.selected = S.selected.filter(c => v.hand.includes(c));
    const myTurn = isMyTurn(v);
    if (myTurn && !S.wasMyTurn && navigator.vibrate) navigator.vibrate(60);
    S.wasMyTurn = myTurn;
    render();
  }
  function isMyTurn(v) {
    if (!v) return false;
    return (v.phase === 'playing' && v.turn === v.me) || (v.phase === 'bidding' && v.bidder === v.me) ||
      ((v.phase === 'calling' || v.phase === 'discard') && v.taker === v.me);
  }

  // ---------- Écrans ----------
  function render() {
    if (!S.profile || S.screen === 'profile') return renderProfile();
    if (S.screen === 'home') return renderHome();
    if (S.screen === 'connecting') return renderConnecting();
    if (S.screen === 'lobby') return renderLobby();
    if (S.screen === 'game') return renderGame();
  }
  function renderStatus() {
    const el = document.getElementById('netstatus');
    if (el) { el.textContent = S.status; el.style.display = S.status ? 'block' : 'none'; }
    else render();
  }

  function renderProfile() {
    const p = S.profile || { name: '', avatar: AVATARS[Math.floor(Math.random() * AVATARS.length)] };
    $app.innerHTML = `
      <div class="screen center">
        <h1 class="logo">Tarot <span>entre potes</span></h1>
        <div class="panel">
          <h2>Ton profil</h2>
          <label>Pseudo<input id="pname" maxlength="14" value="${esc(p.name)}" placeholder="ex : Jean" autocomplete="off"></label>
          <div class="avatars">${AVATARS.map(a => `<button class="av ${a === p.avatar ? 'sel' : ''}" data-av="${a}">${a}</button>`).join('')}</div>
          <button class="btn primary" id="psave">C'est parti</button>
        </div>
      </div>`;
    let av = p.avatar;
    $app.querySelectorAll('.av').forEach(b => b.onclick = () => {
      av = b.dataset.av;
      $app.querySelectorAll('.av').forEach(x => x.classList.toggle('sel', x === b));
    });
    document.getElementById('psave').onclick = () => {
      const name = document.getElementById('pname').value.trim();
      if (!name) return toast('Choisis un pseudo');
      S.profile = { id: (S.profile && S.profile.id) || uid(), name, avatar: av };
      LS.set('profile', S.profile);
      S.screen = 'home';
      const j = new URLSearchParams(location.search).get('join');
      if (j && !S.role) return guestJoin(j);
      render();
    };
  }

  function renderHome() {
    const hostSaved = LS.get('host');
    const guestSaved = LS.get('guest');
    const join = new URLSearchParams(location.search).get('join') || '';
    $app.innerHTML = `
      <div class="screen center">
        <h1 class="logo">Tarot <span>entre potes</span></h1>
        <button class="me" id="editprof">${S.profile.avatar} ${esc(S.profile.name)} <small>modifier</small></button>
        ${hostSaved ? `<div class="panel resume"><p>Ta table <b>${hostSaved.code}</b> est en cours.</p><button class="btn primary" id="resumeHost">Reprendre ma table</button></div>` : ''}
        ${guestSaved ? `<div class="panel resume"><p>Tu étais à la table <b>${guestSaved.code}</b>.</p><button class="btn primary" id="resumeGuest">Revenir à la table</button></div>` : ''}
        <div class="panel">
          <h2>Rejoindre une table</h2>
          <div class="row"><input id="jcode" maxlength="4" placeholder="CODE" value="${esc(join)}" autocapitalize="characters" autocomplete="off"><button class="btn primary" id="jbtn">Rejoindre</button></div>
        </div>
        <div class="panel">
          <h2>Ouvrir une table</h2>
          <p class="hint">Ton téléphone héberge la partie : garde l'appli ouverte pendant qu'on joue.</p>
          <button class="btn" id="cbtn">Créer une table</button>
        </div>
        <p class="foot">3, 4 ou 5 joueurs · règles FFT · une table à la fois</p>
      </div>`;
    document.getElementById('editprof').onclick = () => { S.screen = 'profile'; render(); };
    document.getElementById('jbtn').onclick = () => guestJoin(document.getElementById('jcode').value);
    document.getElementById('jcode').onkeydown = e => { if (e.key === 'Enter') guestJoin(e.target.value); };
    document.getElementById('cbtn').onclick = () => {
      if ((hostSaved || guestSaved) && !confirm('Quitter ta table actuelle pour en créer une nouvelle ?')) return;
      hostCreate();
    };
    if (hostSaved) document.getElementById('resumeHost').onclick = hostResume;
    if (guestSaved) document.getElementById('resumeGuest').onclick = () => guestJoin(guestSaved.code);
  }

  function renderConnecting() {
    $app.innerHTML = `
      <div class="screen center">
        <h1 class="logo">Tarot <span>entre potes</span></h1>
        <div class="panel"><div class="spinner"></div><p id="netstatus">${esc(S.status)}</p>
        <button class="btn ghost" id="cancel">Annuler</button></div>
      </div>`;
    document.getElementById('cancel').onclick = () => leaveCurrent();
  }

  function shareLink() {
    return location.origin + location.pathname + '?join=' + S.code;
  }

  function renderLobby() {
    const v = S.view;
    const n = v.players.length;
    $app.innerHTML = `
      <div class="screen center">
        <div id="netstatus" class="netstatus" style="display:${S.status ? 'block' : 'none'}">${esc(S.status)}</div>
        <div class="panel">
          <p class="hint">Code de la table</p>
          <div class="bigcode">${v.code}</div>
          <button class="btn" id="share">Inviter les potes</button>
        </div>
        <div class="panel">
          <h2>Joueurs (${n}/5)</h2>
          <ul class="plist">${v.players.map((p, i) => `
            <li><span class="pav">${p.avatar}</span> ${esc(p.name)} ${i === 0 ? '<small>hôte</small>' : ''}
            <span class="dot ${p.online ? 'on' : ''}"></span>
            ${v.isHost && i > 0 ? `<button class="x" data-kick="${p.id}">✕</button>` : ''}</li>`).join('')}
          </ul>
          ${v.isHost
            ? `<button class="btn ghost small" id="shuffle">Mélanger les places</button>
               <button class="btn primary" id="start" ${n < 3 ? 'disabled' : ''}>${n < 3 ? `Encore ${3 - n} joueur${3 - n > 1 ? 's' : ''}…` : `Lancer à ${n}`}</button>`
            : `<p class="hint">L'hôte lance la partie quand tout le monde est là.</p>`}
        </div>
        <button class="btn ghost" id="quit">Quitter la table</button>
      </div>`;
    document.getElementById('share').onclick = async () => {
      const url = shareLink();
      if (navigator.share) { try { await navigator.share({ title: 'Tarot', text: `Viens jouer au tarot ! Table ${v.code}`, url }); return; } catch (e) {} }
      try { await navigator.clipboard.writeText(url); toast('Lien copié !'); } catch (e) { prompt('Lien à partager :', url); }
    };
    document.getElementById('quit').onclick = () => { if (confirm('Quitter la table ?')) leaveCurrent(); };
    if (v.isHost) {
      document.getElementById('start').onclick = () => send({ type: 'start' });
      document.getElementById('shuffle').onclick = () => send({ type: 'shuffleSeats' });
      $app.querySelectorAll('[data-kick]').forEach(b => b.onclick = () => send({ type: 'kick', id: b.dataset.kick }));
    }
  }

  // ----- Table de jeu -----
  function seatOrder(v) {
    const o = [];
    for (let k = 1; k < v.n; k++) o.push((v.me + k) % v.n);
    return o;
  }
  function roleBadges(v, i) {
    const b = [];
    if (i === v.dealer) b.push('<span class="badge dealer">D</span>');
    if (v.taker === i && v.phase !== 'bidding') b.push(`<span class="badge taker">${T.CONTRACTS[v.contract]}</span>`);
    if (v.phase === 'bidding' && v.bids && v.bids[i] !== null) b.push(`<span class="badge ${v.bids[i] ? 'taker' : 'pass'}">${v.bids[i] ? T.CONTRACTS[v.bids[i]] : 'Passe'}</span>`);
    if (v.partner === i && v.partner !== null) b.push('<span class="badge partner">Partenaire</span>');
    if (v.poignees && v.poignees[i]) b.push(`<span class="badge poig">${T.POIGNEE_NAMES[v.poignees[i].level].split(' ')[0]} poignée</span>`);
    return b.join('');
  }
  function whoTurn(v) {
    if (v.phase === 'bidding') return v.bidder;
    if (v.phase === 'playing') return v.turn;
    if (v.phase === 'calling' || v.phase === 'discard') return v.taker;
    return -1;
  }
  function statusLine(v) {
    const nm = i => (i === v.me ? 'Toi' : esc(v.players[i].name));
    switch (v.phase) {
      case 'bidding': return v.bidder === v.me ? 'À toi de parler' : `${nm(v.bidder)} réfléchit…`;
      case 'calling': return v.taker === v.me ? 'Appelle un roi' : `${nm(v.taker)} choisit qui appeler…`;
      case 'discard': return v.taker === v.me ? `Fais ton écart : ${v.chienShown.length} cartes` : `${nm(v.taker)} fait son écart…`;
      case 'playing': return v.turn === v.me ? 'À toi de jouer' : `${nm(v.turn)} joue…`;
      case 'handEnd': return 'Fin de la donne';
    }
    return '';
  }

  function renderGame() {
    const v = S.view;
    const turn = whoTurn(v);
    const others = seatOrder(v);
    const iAmSecretPartner = v.n === 5 && v.calledCard && !v.partnerRevealed && v.hand && v.hand.includes(v.calledCard) && v.taker !== v.me;

    // centre
    let center = '';
    if (v.phase === 'discard' && v.chienShown) {
      center = `<div class="trick-label">Le chien</div><div class="trick chien">${v.chienShown.map(c => cardHTML(c)).join('')}</div>`;
    } else if (v.phase === 'playing' || v.phase === 'handEnd') {
      if (v.trick.length) {
        center = `<div class="trick">${v.trick.map((t, k) => `<div class="played ${k === v.trick.length - 1 ? 'new' : ''}">${cardHTML(t.c)}<span>${t.p === v.me ? 'Toi' : esc(v.players[t.p].name)}</span></div>`).join('')}</div>`;
      } else if (v.lastTrick) {
        center = `<div class="trick-label">Dernier pli → ${v.lastTrick.winner === v.me ? 'toi' : esc(v.players[v.lastTrick.winner].name)}</div>
          <div class="trick faded">${v.lastTrick.cards.map(t => `<div class="played">${cardHTML(t.c)}<span>${t.p === v.me ? 'Toi' : esc(v.players[t.p].name)}</span></div>`).join('')}</div>`;
      }
    }
    if (v.calledCard && v.phase !== 'calling') center = `<div class="called">Roi appelé : ${cardHTML(v.calledCard, 'mini')}</div>` + center;

    // poignées montrées pendant le premier tour
    let poigShow = '';
    if (v.poignees && v.trickNo <= 1 && v.phase === 'playing') {
      v.poignees.forEach((pg, i) => {
        if (pg) poigShow += `<div class="poigshow"><b>${esc(v.players[i].name)}</b> montre : ${pg.shown.map(c => cardHTML(c, 'mini')).join('')}</div>`;
      });
    }

    // actions
    let actions = '';
    if (v.phase === 'bidding' && v.bidder === v.me) {
      actions = `<div class="actions">
        <button class="btn" data-bid="0">Passe</button>
        ${[1, 2, 3, 4].filter(x => x > v.highestBid).map(x => `<button class="btn primary" data-bid="${x}">${T.CONTRACTS[x]}</button>`).join('')}
      </div>`;
    } else if (v.phase === 'calling' && v.callable) {
      actions = `<div class="actions"><span>Appeler :</span>${v.callable.map(c => `<button class="callbtn" data-call="${c}">${cardHTML(c, 'mini')}</button>`).join('')}</div>`;
    } else if (v.phase === 'discard' && v.discardInfo) {
      const k = v.discardInfo.k;
      actions = `<div class="actions"><span>${S.selected.length}/${k} cartes</span>
        <button class="btn primary" id="doDiscard" ${S.selected.length !== k ? 'disabled' : ''}>Valider l'écart</button></div>`;
    } else if (v.phase === 'playing' && v.turn === v.me) {
      const lvl = v.myPoignee;
      actions = `<div class="actions">
        ${lvl >= 0 ? `<select id="poig"><option value="-1">Pas de poignée</option>${T.POIGNEE_NAMES.slice(0, lvl + 1).map((nm, i) => `<option value="${i}" ${S.poignee === i ? 'selected' : ''}>${nm} (${T.POIGNEE[v.n][i]} atouts)</option>`).join('')}</select>` : ''}
        <span class="hint">${S.selected.length ? 'Touche encore pour jouer' : 'Touche une carte'}</span>
        ${S.selected.length ? '<button class="btn primary" id="playSel">Jouer</button>' : ''}</div>`;
    } else if (v.phase === 'handEnd') {
      actions = `<div class="actions"><button class="btn primary" id="nextHand">Donne suivante</button></div>`;
    }

    // main
    let handHTML = '';
    if (v.hand) {
      const discardable = v.discardInfo ? v.discardInfo.cards : null;
      handHTML = v.hand.map(c => {
        let cls = '';
        if (v.phase === 'playing' && v.turn === v.me) cls = v.legal.includes(c) ? 'playable' : 'dim';
        if (discardable) cls = discardable.includes(c) ? 'playable' : 'dim';
        if (S.selected.includes(c)) cls += ' sel';
        return cardHTML(c, cls);
      }).join('');
    }

    const resultHTML = v.phase === 'handEnd' && v.result ? renderResult(v) : '';

    $app.innerHTML = `
      <div class="game">
        <header>
          <span class="code">Table ${v.code}</span>
          <span class="hn">Donne ${v.handNo}</span>
          <button class="hbtn" id="scores">Scores</button>
          <button class="hbtn" id="menu">☰</button>
        </header>
        <div id="netstatus" class="netstatus" style="display:${S.status ? 'block' : 'none'}">${esc(S.status)}</div>
        <div class="opps opps${others.length}">${others.map(i => `
          <div class="opp ${turn === i ? 'turn' : ''} ${v.online && !v.online[i] ? 'off' : ''}">
            <div class="oav">${v.players[i].avatar}</div>
            <div class="oname">${esc(v.players[i].name)}</div>
            <div class="ometa">${v.players[i].cards} 🂠 · ${fmt(v.players[i].score)}</div>
            <div class="obadges">${roleBadges(v, i)}</div>
          </div>`).join('')}
        </div>
        <div class="tablemid">
          <div class="status ${turn === v.me ? 'mine' : ''}">${statusLine(v)}</div>
          ${iAmSecretPartner ? '<div class="secret">🤫 Tu as le roi appelé : tu es le partenaire secret</div>' : ''}
          ${center}
          ${poigShow}
          <div class="log">${(v.log || []).slice(-3).map(l => `<div>${esc(l)}</div>`).join('')}</div>
        </div>
        ${resultHTML}
        <div class="bottom">
          ${actions}
          <div class="mebar ${turn === v.me ? 'turn' : ''}">${S.profile.avatar} ${esc(v.players[v.me].name)} · ${fmt(v.players[v.me].score)} pts ${roleBadges(v, v.me)}</div>
          <div class="hand ${v.hand && v.hand.length > 18 ? 'big' : ''}">${handHTML}</div>
        </div>
      </div>
      ${S.modal ? renderModal(v) : ''}`;
    bindGame(v);
    requestWakeLock();
  }

  function fmt(x) { return (x > 0 ? '+' : '') + x; }

  function renderResult(v) {
    const r = v.result;
    const name = i => (i === v.me ? 'Toi' : esc(v.players[i].name));
    return `<div class="result ${r.won ? 'won' : 'lost'}">
      <h3>${r.taker === v.me ? (r.won ? 'Tu gagnes ta' : 'Tu chutes ta') : `${name(r.taker)} ${r.won ? 'gagne' : 'chute'} sa`} ${T.CONTRACTS[r.contract]} ${r.partner !== null && r.partner !== undefined ? `avec ${name(r.partner)}` : ''}</h3>
      <p>${r.points} points · ${r.oudlers} bout${r.oudlers > 1 ? 's' : ''} → il fallait ${r.needed} (${r.diff >= 0 ? '+' : ''}${r.diff})</p>
      <p class="small">(25 + ${r.base - 25}) × ${r.mult}${r.pab ? ` · petit au bout ${fmt(r.pab)}` : ''}${r.poig ? ` · poignée ${r.poig}` : ''}</p>
      <div class="deltas">${v.players.map((p, i) => `<span class="${r.deltas[i] >= 0 ? 'pos' : 'neg'}">${p.avatar} ${esc(p.name)} <b>${fmt(r.deltas[i])}</b></span>`).join('')}</div>
      ${v.chienFinal ? `<div class="small">Chien : ${v.chienFinal.map(c => cardHTML(c, 'mini')).join('')}</div>` : ''}
    </div>`;
  }

  function renderModal(v) {
    if (S.modal === 'scores') {
      const h = v.history || [];
      return `<div class="modal" id="modalbg"><div class="mbox">
        <h2>Scores</h2>
        <div class="tablewrap"><table>
          <tr><th>#</th><th>Contrat</th>${v.players.map(p => `<th>${p.avatar}<br>${esc(p.name)}</th>`).join('')}</tr>
          ${h.map(x => `<tr><td>${x.handNo}</td><td>${esc(v.players[x.taker].name)}<br><small>${T.CONTRACTS[x.contract]} ${x.won ? '✓' : '✗'}</small></td>${x.deltas.map(d => `<td class="${d >= 0 ? 'pos' : 'neg'}">${fmt(d)}</td>`).join('')}</tr>`).join('')}
          <tr class="tot"><td colspan="2">Total</td>${v.players.map(p => `<td>${fmt(p.score)}</td>`).join('')}</tr>
        </table></div>
        <button class="btn" id="mclose">Fermer</button></div></div>`;
    }
    if (S.modal === 'menu') {
      return `<div class="modal" id="modalbg"><div class="mbox">
        <h2>Table ${v.code}</h2>
        <button class="btn" id="mshare">Copier le lien d'invitation</button>
        <button class="btn" id="mrules">Rappel des règles</button>
        <button class="btn ghost" id="mquit">${v.isHost ? 'Fermer la table (fin de partie pour tous)' : 'Quitter la table'}</button>
        <button class="btn" id="mclose">Retour au jeu</button></div></div>`;
    }
    if (S.modal === 'rules') {
      return `<div class="modal" id="modalbg"><div class="mbox rules">
        <h2>Règles express</h2>
        <p><b>Contrats</b> : Petite ×1, Garde ×2, Garde sans ×4 (chien au preneur, non vu), Garde contre ×6 (chien à la défense).</p>
        <p><b>Points à faire</b> : 56 sans bout, 51 avec 1, 41 avec 2, 36 avec 3. Bouts = Petit (1), 21, Excuse.</p>
        <p><b>Jeu</b> : on fournit la couleur ; sinon on coupe ; on monte à l'atout si on peut. L'Excuse se joue n'importe quand et reste à son camp.</p>
        <p><b>Marque</b> : (25 + écart) × multiplicateur, + petit au bout (10 × mult.), + poignée (20/30/40).</p>
        <p><b>Écart</b> : ni roi ni bout ; atouts seulement si on n'a pas le choix.</p>
        <p><b>À 5</b> : le preneur appelle un roi ; son détenteur est son partenaire secret.</p>
        <button class="btn" id="mclose">OK</button></div></div>`;
    }
    return '';
  }

  function bindGame(v) {
    const on = (id, f) => { const el = document.getElementById(id); if (el) el.onclick = f; };
    on('scores', () => { S.modal = 'scores'; render(); });
    on('menu', () => { S.modal = 'menu'; render(); });
    on('mclose', () => { S.modal = null; render(); });
    on('mrules', () => { S.modal = 'rules'; render(); });
    on('mshare', async () => { try { await navigator.clipboard.writeText(shareLink()); toast('Lien copié !'); } catch (e) { prompt('Lien :', shareLink()); } });
    on('mquit', () => { if (confirm(v.isHost ? 'Fermer la table pour tout le monde ?' : 'Quitter la table ?')) { S.modal = null; leaveCurrent(); } });
    const bg = document.getElementById('modalbg');
    if (bg) bg.onclick = e => { if (e.target === bg) { S.modal = null; render(); } };
    $app.querySelectorAll('[data-bid]').forEach(b => b.onclick = () => send({ type: 'bid', value: +b.dataset.bid }));
    $app.querySelectorAll('[data-call]').forEach(b => b.onclick = () => send({ type: 'call', card: b.dataset.call }));
    on('doDiscard', () => send({ type: 'discard', cards: S.selected.slice() }));
    on('nextHand', () => send({ type: 'next' }));
    on('playSel', () => playCard(S.selected[0]));
    const sel = document.getElementById('poig');
    if (sel) sel.onchange = () => { S.poignee = +sel.value; };
    $app.querySelectorAll('.hand .card').forEach(el => el.onclick = () => onCardTap(v, el.dataset.card));
  }

  function playCard(c) {
    const a = { type: 'play', card: c };
    if (S.poignee >= 0) a.poignee = S.poignee;
    S.selected = [];
    send(a);
  }

  function onCardTap(v, c) {
    if (v.phase === 'discard' && v.discardInfo) {
      if (!v.discardInfo.cards.includes(c)) return toast("Pas de roi ni de bout à l'écart");
      if (S.selected.includes(c)) S.selected = S.selected.filter(x => x !== c);
      else if (S.selected.length < v.discardInfo.k) S.selected.push(c);
      else return toast(`Déjà ${v.discardInfo.k} cartes`);
      return render();
    }
    if (v.phase === 'playing' && v.turn === v.me) {
      if (!v.legal.includes(c)) return toast('Tu ne peux pas jouer cette carte');
      if (S.selected[0] === c) return playCard(c);
      S.selected = [c];
      return render();
    }
  }

  // ---------- Divers ----------
  let toastT;
  function toast(msg) {
    let el = document.getElementById('toast');
    if (!el) { el = document.createElement('div'); el.id = 'toast'; document.body.appendChild(el); }
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastT);
    toastT = setTimeout(() => el.classList.remove('show'), 2500);
  }
  let wakeLock = null;
  async function requestWakeLock() {
    if (wakeLock || !('wakeLock' in navigator)) return;
    try { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } catch (e) {}
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    requestWakeLock();
    // retour sur l'appli : on vérifie la connexion
    if (S.role === 'guest' && (!S.conn || !S.conn.open)) guestConnect();
    if (S.role === 'host' && S.peer && S.peer.disconnected && !S.peer.destroyed) try { S.peer.reconnect(); } catch (e) {}
  });

  // ---------- Démarrage ----------
  function boot() {
    if (typeof Peer === 'undefined') {
      $app.innerHTML = '<div class="screen center"><div class="panel">Impossible de charger le module réseau. Vérifie ta connexion et recharge la page.</div></div>';
      return;
    }
    if (!S.profile) { S.screen = 'profile'; return render(); }
    const j = new URLSearchParams(location.search).get('join');
    const hostSaved = LS.get('host');
    const guestSaved = LS.get('guest');
    if (j && !(hostSaved && hostSaved.code === j.toUpperCase()) && !(guestSaved && guestSaved.code === j.toUpperCase())) {
      if (!hostSaved && !guestSaved) return guestJoin(j);
      return render(); // une autre table est en cours : l'accueil propose les deux
    }
    if (hostSaved) return hostResume();
    if (guestSaved) return guestJoin(guestSaved.code);
    render();
  }
  boot();
})();
