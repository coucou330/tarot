/* Tarot entre potes — interface + réseau (relais MQTT public, aucun serveur à nous).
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
    lastSeen: {}, timer: null, netDown: false,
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

  // ---------- Réseau : relais MQTT public (doublé sur 2 serveurs pour la fiabilité) ----------
  const BROKERS = (new URLSearchParams(location.search).get('broker') || 'wss://broker.emqx.io:8084/mqtt,wss://broker.hivemq.com:8884/mqtt').split(',');
  const B = 'tarotpotes/v2/';
  const Net = {
    clients: [], subs: new Set(), handlers: [], seen: new Set(), seenQ: [],
    start() {
      this.clients = BROKERS.map(url => {
        const c = mqtt.connect(url, { clientId: 'tp_' + uid(), keepalive: 20, reconnectPeriod: 2000, connectTimeout: 8000, clean: true });
        c.on('connect', () => {
          if (this.subs.size) c.subscribe([...this.subs]);
          this.onStatus();
          if (this.connCb) this.connCb();
        });
        c.on('close', () => this.onStatus());
        c.on('error', () => {});
        c.on('message', (topic, buf) => {
          let m;
          try { m = buf.length ? JSON.parse(buf.toString()) : null; } catch (e) { return; }
          if (m && m.mid) {
            if (this.seen.has(m.mid)) return;
            this.seen.add(m.mid); this.seenQ.push(m.mid);
            if (this.seenQ.length > 500) this.seen.delete(this.seenQ.shift());
          }
          this.handlers.forEach(h => h(topic, m));
        });
        return c;
      });
    },
    connected() { return this.clients.some(c => c.connected); },
    onStatus() {
      const was = this._ok;
      this._ok = this.connected();
      if (was !== this._ok) {
        S.netDown = !this._ok;
        updateStatus();
      }
    },
    sub(t) { this.subs.add(t); this.clients.forEach(c => c.connected && c.subscribe(t)); },
    unsub(t) { this.subs.delete(t); this.clients.forEach(c => c.connected && c.unsubscribe(t)); },
    pub(t, obj, retain) {
      const payload = obj === null ? '' : JSON.stringify(Object.assign({ mid: uid() }, obj));
      this.clients.forEach(c => { if (c.connected) c.publish(t, payload, { qos: 0, retain: !!retain }); });
    },
    on(h) { this.handlers.push(h); },
  };

  function genCode() {
    const L = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    return Array.from({ length: 4 }, () => L[Math.floor(Math.random() * L.length)]).join('');
  }

  // Tables ouvertes (annonces retenues sur le relais)
  const tables = {};
  Net.on((topic, m) => {
    if (!topic.startsWith(B + 'tables/')) return;
    const code = topic.slice((B + 'tables/').length);
    if (!m) delete tables[code]; else tables[code] = m;
    if (S.screen === 'home') renderHome();
  });

  function announceTable() {
    const H = S.host;
    if (!H) return;
    const players = H.game ? H.game.players : H.lobby;
    Net.pub(B + 'tables/' + H.code, {
      code: H.code, host: S.profile.name, avatar: S.profile.avatar, started: !!H.game,
      players: players.map(p => p.name), ids: players.map(p => p.id), ts: Date.now(),
    }, true);
  }

  // ===== HÔTE =====
  function hostCreate() {
    leaveCurrent(true);
    S.host = { code: genCode(), lobby: [S.profile], game: null };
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
    S.lastSeen = {};
    Net.sub(B + S.code + '/h');
    announceTable();
    hostBroadcast();
    clearInterval(S.timer);
    S.timer = setInterval(() => { announceTable(); hostBroadcast(); }, 8000);
  }
  function isOnline(pid) {
    return pid === S.profile.id || (S.lastSeen && Date.now() - (S.lastSeen[pid] || 0) < 25000);
  }
  function hostOnMsg(msg) {
    const H = S.host;
    if (!msg || !H || !msg.from) return;
    const pid = msg.from;
    const wasOnline = isOnline(pid);
    S.lastSeen[pid] = Date.now();
    if (msg.type === 'hello') {
      const prof = msg.profile;
      if (H.game) {
        const idx = H.game.players.findIndex(p => p.id === pid);
        if (idx < 0) return sendTo(pid, { type: 'error', msg: 'La partie a déjà commencé sans toi.' });
        H.game.players[idx].name = prof.name; H.game.players[idx].avatar = prof.avatar;
        if (!wasOnline) notify(`${prof.name} est de retour`);
      } else {
        const i = H.lobby.findIndex(p => p.id === pid);
        if (i >= 0) H.lobby[i] = prof;
        else if (H.lobby.length >= 5) return sendTo(pid, { type: 'error', msg: 'Table pleine (5 joueurs max).' });
        else { H.lobby.push(prof); notify(`${prof.avatar} ${prof.name} a rejoint la table !`); }
      }
      announceTable();
      hostBroadcast();
    } else if (msg.type === 'ping') {
      if (!wasOnline) hostBroadcast();
    } else if (msg.type === 'action') {
      hostAction(pid, msg.action);
    } else if (msg.type === 'leave') {
      delete S.lastSeen[pid];
      if (!H.game) { H.lobby = H.lobby.filter(p => p.id !== pid); announceTable(); }
      hostBroadcast();
    }
  }
  function sendTo(pid, msg) { Net.pub(B + S.code + '/p/' + pid, msg); }
  function hostAction(pid, action) {
    const H = S.host;
    const fail = m => (pid === S.profile.id ? toast(m) : sendTo(pid, { type: 'error', msg: m }));
    try {
      if (action.type === 'start') {
        if (pid !== S.profile.id) return;
        if (H.lobby.length < 3) throw new Error('Il faut au moins 3 joueurs');
        H.game = T.newGame(H.lobby.map(p => ({ id: p.id, name: p.name, avatar: p.avatar })));
        T.startGame(H.game);
        announceTable();
      } else if (action.type === 'kick') {
        if (pid !== S.profile.id || H.game) return;
        H.lobby = H.lobby.filter(p => p.id !== action.id);
        sendTo(action.id, { type: 'kicked' });
        announceTable();
      } else if (action.type === 'shuffleSeats') {
        if (pid !== S.profile.id || H.game) return;
        const rest = H.lobby.slice(1).sort(() => Math.random() - 0.5);
        H.lobby = [H.lobby[0], ...rest];
      } else {
        if (!H.game) return;
        const idx = H.game.players.findIndex(p => p.id === pid);
        if (idx < 0) return;
        T.applyAction(H.game, idx, action);
      }
    } catch (e) { return fail(e.message); }
    hostBroadcast();
  }
  function lobbyView(meId) {
    const H = S.host;
    return {
      phase: 'lobby', code: H.code,
      players: H.lobby.map(p => ({ id: p.id, name: p.name, avatar: p.avatar, online: isOnline(p.id) })),
      isHost: meId === S.profile.id,
    };
  }
  function hostBroadcast() {
    const H = S.host;
    if (!H) return;
    LS.set('host', H);
    const list = H.game ? H.game.players : H.lobby;
    list.forEach((p, i) => {
      let v;
      if (H.game) {
        v = T.viewFor(H.game, i);
        v.code = H.code;
        v.online = H.game.players.map(q => isOnline(q.id));
        v.isHost = p.id === S.profile.id;
      } else v = lobbyView(p.id);
      if (p.id === S.profile.id) setView(v);
      else sendTo(p.id, { type: 'state', view: v });
    });
  }

  // ===== INVITÉ =====
  function guestJoin(code) {
    code = (code || '').toUpperCase().replace(/[^A-Z]/g, '');
    if (code.length !== 4) return toast('Table introuvable');
    if (S.host && S.host.code === code) return;
    if (LS.get('host') && LS.get('host').code === code) return hostResume();
    leaveCurrent(true);
    S.role = 'guest';
    S.code = code;
    S.lastHost = Date.now();
    LS.set('guest', { code });
    S.screen = 'connecting';
    S.status = 'Connexion à la table…';
    render();
    Net.sub(B + code + '/p/' + S.profile.id);
    guestHello();
    clearInterval(S.timer);
    S.timer = setInterval(() => {
      if (S.role !== 'guest') return;
      Net.pub(B + S.code + '/h', { type: S.view ? 'ping' : 'hello', from: S.profile.id, profile: S.profile });
      const silent = Date.now() - S.lastHost > 25000;
      const st = silent ? "L'hôte ne répond pas (son téléphone est peut-être en veille)…" : '';
      if (st !== S.status) { S.status = st; updateStatus(); }
    }, 5000);
  }
  function guestHello() {
    if (S.role === 'guest') Net.pub(B + S.code + '/h', { type: 'hello', from: S.profile.id, profile: S.profile });
  }
  function guestOnMsg(msg) {
    if (!msg) return;
    S.lastHost = Date.now();
    if (S.status) { S.status = ''; updateStatus(); }
    if (msg.type === 'state') setView(msg.view);
    else if (msg.type === 'error') { toast(msg.msg); if (!S.view) leaveCurrent(); }
    else if (msg.type === 'kicked') { toast("L'hôte t'a retiré de la table."); leaveCurrent(); }
  }

  Net.on((topic, m) => {
    if (S.role === 'host' && topic === B + S.code + '/h') hostOnMsg(m);
    else if (S.role === 'guest' && topic === B + S.code + '/p/' + S.profile.id) guestOnMsg(m);
  });
  Net.connCb = () => {
    // (re)connexion au relais : on se ré-annonce
    if (S.role === 'host') { announceTable(); hostBroadcast(); }
    if (S.role === 'guest') guestHello();
  };

  function send(action) {
    if (S.role === 'host') hostAction(S.profile.id, action);
    else if (S.role === 'guest') Net.pub(B + S.code + '/h', { type: 'action', from: S.profile.id, action });
  }

  function leaveCurrent(silent) {
    clearInterval(S.timer);
    if (S.role === 'guest') {
      Net.pub(B + S.code + '/h', { type: 'leave', from: S.profile.id });
      Net.unsub(B + S.code + '/p/' + S.profile.id);
    }
    if (S.role === 'host') {
      Net.pub(B + 'tables/' + S.code, null, true); // retire l'annonce
      Net.unsub(B + S.code + '/h');
      LS.del('host');
    }
    LS.del('guest');
    Object.assign(S, { role: null, code: null, host: null, view: null, selected: [], screen: 'home', status: '' });
    if (!silent) render();
  }

  function notify(msg) {
    toast(msg);
    if (navigator.vibrate) navigator.vibrate([80, 60, 80]);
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
  function statusText() {
    return S.netDown ? 'Connexion internet perdue, reconnexion…' : S.status;
  }
  function updateStatus() {
    const el = document.getElementById('netstatus');
    if (el) { const t = statusText(); el.textContent = t; el.style.display = t ? 'block' : 'none'; }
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
    const now = Date.now();
    const open = Object.values(tables).filter(t => t && now - t.ts < 40000 && (!hostSaved || t.code !== hostSaved.code) && (!t.started || (t.ids || []).includes(S.profile.id)))
      .sort((x, y) => (x.started - y.started) || (y.ts - x.ts));
    $app.innerHTML = `
      <div class="screen center">
        <h1 class="logo">Tarot <span>entre potes</span></h1>
        <button class="me" id="editprof">${S.profile.avatar} ${esc(S.profile.name)} <small>modifier</small></button>
        <div id="netstatus" class="netstatus" style="display:${statusText() ? 'block' : 'none'}">${esc(statusText())}</div>
        ${hostSaved ? `<div class="panel resume"><p>Ta table est en cours.</p><button class="btn primary" id="resumeHost">Reprendre ma table</button></div>` : ''}
        ${guestSaved && !hostSaved ? `<div class="panel resume"><p>Tu étais à une table.</p><button class="btn primary" id="resumeGuest">Revenir à la table</button></div>` : ''}
        <div class="panel">
          <h2>Tables ouvertes</h2>
          ${open.length ? `<ul class="tlist">${open.map(t => `
            <li><button class="tbtn" data-join="${esc(t.code)}">
              <span class="pav">${esc(t.avatar)}</span>
              <span class="tinfo"><b>Table de ${esc(t.host)}</b><small>${t.players.map(esc).join(', ')} · ${t.started ? 'en cours' : 'en attente'}</small></span>
              <span class="tgo">${t.started ? 'Revenir' : 'Rejoindre'}</span>
            </button></li>`).join('')}</ul>`
            : `<p class="hint">${Net.connected() ? "Aucune table pour l'instant. Crée-en une, ou attends que ton pote crée la sienne : elle apparaîtra ici." : 'Connexion…'}</p>`}
        </div>
        <button class="btn" id="cbtn">Créer une table</button>
        <p class="foot">3, 4 ou 5 joueurs · règles FFT · une table à la fois<br>Le téléphone de celui qui crée la table héberge la partie : il doit garder l'appli ouverte.</p>
      </div>`;
    document.getElementById('editprof').onclick = () => { S.screen = 'profile'; render(); };
    document.getElementById('cbtn').onclick = () => {
      if ((hostSaved || guestSaved) && !confirm('Quitter ta table actuelle pour en créer une nouvelle ?')) return;
      hostCreate();
    };
    $app.querySelectorAll('[data-join]').forEach(b => b.onclick = () => guestJoin(b.dataset.join));
    if (hostSaved) document.getElementById('resumeHost').onclick = hostResume;
    if (guestSaved && !hostSaved) document.getElementById('resumeGuest').onclick = () => guestJoin(guestSaved.code);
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
        <div id="netstatus" class="netstatus" style="display:${statusText() ? 'block' : 'none'}">${esc(statusText())}</div>
        <div class="panel">
          <p class="hint">Tes potes voient ta table sur l'accueil du site. Tu peux aussi leur envoyer le lien :</p>
          <button class="btn" id="share">Envoyer le lien</button>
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
      if (navigator.share) { try { await navigator.share({ title: 'Tarot', text: 'Viens jouer au tarot !', url }); return; } catch (e) {} }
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
          <span class="code">Tarot</span>
          <span class="hn">Donne ${v.handNo}</span>
          <button class="hbtn" id="scores">Scores</button>
          <button class="hbtn" id="menu">☰</button>
        </header>
        <div id="netstatus" class="netstatus" style="display:${statusText() ? 'block' : 'none'}">${esc(statusText())}</div>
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
        <h2>Menu</h2>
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
    // retour sur l'appli : on se ré-annonce tout de suite
    if (S.role === 'host') { announceTable(); hostBroadcast(); }
    if (S.role === 'guest') guestHello();
  });
  setInterval(() => { if (S.screen === 'home') renderHome(); }, 10000);

  // ---------- Démarrage ----------
  function boot() {
    if (typeof mqtt === 'undefined') {
      $app.innerHTML = '<div class="screen center"><div class="panel">Impossible de charger le module réseau. Vérifie ta connexion et recharge la page.</div></div>';
      return;
    }
    Net.start();
    Net.sub(B + 'tables/+');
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
