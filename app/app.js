'use strict';
// THHO-App: spricht mit dem THHO-Netz (gleicher Server wie Launcher und Spiel).
// Anmeldung über einen 6-stelligen Code aus dem Launcher (Community → Handy verbinden).
(function () {
  var DEFAULT_NET = 'https://thh-netzweiter.bennoskin02.workers.dev';
  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var store = {
    get: function (k) { try { return localStorage.getItem('thho-app-' + k); } catch (e) { return null; } },
    set: function (k, v) { try { if (v == null) localStorage.removeItem('thho-app-' + k); else localStorage.setItem('thho-app-' + k, v); } catch (e) { } }
  };
  var S = { base: '', token: store.get('token'), me: null, friends: null, admin: false, chat: null, timers: [] };
  // Ersatz-Kopf (Steve), falls ein Skin nicht geladen werden kann
  var STEVE = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8" shape-rendering="crispEdges"><rect width="8" height="8" fill="#b4846c"/><rect width="8" height="2" fill="#2b1e10"/><rect y="2" width="1" height="1" fill="#2b1e10"/><rect x="7" y="2" width="1" height="1" fill="#2b1e10"/><rect x="1" y="4" width="2" height="1" fill="#fff"/><rect x="5" y="4" width="2" height="1" fill="#fff"/><rect x="2" y="4" width="1" height="1" fill="#523d89"/><rect x="5" y="4" width="1" height="1" fill="#523d89"/><rect x="3" y="5" width="2" height="1" fill="#94604a"/><rect x="2" y="6" width="4" height="1" fill="#6a3f2f"/></svg>');
  document.addEventListener('error', function (e) { var i = e.target; if (i && i.tagName === 'IMG' && i.src !== STEVE && /mc-heads/.test(i.src)) i.src = STEVE; }, true);
  var head = function (uuid, size) { return 'https://mc-heads.net/avatar/' + encodeURIComponent(uuid || 'MHF_Steve') + '/' + (size || 64); };

  // ---------- Design ----------
  function setLook(l) {
    if (['schwarz', 'launcher', 'hell'].indexOf(l) < 0) l = 'schwarz';
    document.documentElement.dataset.look = l; store.set('look', l);
    var tc = { schwarz: '#0c0d10', launcher: '#0d0617', hell: '#f4f3ef' }[l];
    var m = document.querySelector('meta[name="theme-color"]'); if (m) m.content = tc;
    $$('#looks button').forEach(function (b) { b.classList.toggle('a', b.dataset.look === l); });
  }
  setLook(store.get('look') || 'schwarz');

  var toastT;
  function toast(t) { var el = $('#toast'); el.textContent = t; el.hidden = false; clearTimeout(toastT); toastT = setTimeout(function () { el.hidden = true; }, 2800); }

  // ---------- Server ----------
  function api(path, body) {
    var opt = { method: body === undefined ? 'GET' : 'POST', headers: {} };
    if (S.token) opt.headers.Authorization = 'Bearer ' + S.token;
    if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    return fetch(S.base + path, opt).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (r.status === 401 && S.token) { logout('Deine Verbindung ist abgelaufen. Bitte neu verbinden.'); throw new Error('abgemeldet'); }
        if (!r.ok) throw new Error(d.error || 'Server nicht erreichbar');
        return d;
      });
    });
  }
  function findBase() {
    var q = new URLSearchParams(location.search).get('net'); // nur zum Testen
    if (q && /^https?:\/\//.test(q)) { S.base = q.replace(/\/+$/, ''); return Promise.resolve(); }
    return fetch('../thho-config.json?t=' + Date.now()).then(function (r) { return r.json(); })
      .then(function (c) { S.base = String((c && c.net) || DEFAULT_NET).replace(/\/+$/, ''); })
      .catch(function () { S.base = DEFAULT_NET; });
  }

  // ---------- Navigation ----------
  var current = '';
  function go(name) {
    if (!S.token && name !== 'connect') name = 'connect';
    current = name;
    $$('.screen').forEach(function (s) { s.hidden = s.id !== 's-' + name; });
    $('#nav').hidden = name === 'connect' || name === 'chat';
    $$('#nav button').forEach(function (b) { b.classList.toggle('a', b.dataset.go === name); });
    if (name !== 'chat') S.chat = null;
    window.scrollTo(0, 0);
    if (name === 'home') loadHome();
    if (name === 'friends') loadFriends();
    if (name === 'profile') renderProfile();
    if (name === 'admin') loadAdmin();
    if (name === 'shop') loadShop();
    if (name === 'top') loadTop();
  }
  document.addEventListener('click', function (e) {
    var hc = e.target.closest('#liveList [data-chat]'); if (hc) { openChat(hc.dataset.chat); return; }
    var g = e.target.closest('[data-go]'); if (g) { go(g.dataset.go); return; }
    var l = e.target.closest('#looks [data-look]'); if (l) setLook(l.dataset.look);
  });

  // ---------- Shop ----------
  // Katalog kommt von der Website (gleich wie Launcher und Spiel). Bezahlt wird im Spiel, weil dort die Kristalle liegen.
  var CAT = null, ALBUMS = null, shopCat = 'special';
  var SLOT = { hat: 'Kopf', face: 'Gesicht', back: 'Flügel', aura: 'Aura', shield: 'Schild', glint: 'Glanz' };
  function hue(id) { var h = 0; for (var i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 360; return h; }
  function loadShop() {
    var cat = CAT ? Promise.resolve(CAT) : fetch('catalog.json?t=' + Date.now()).then(function (r) { return r.json(); }).then(function (c) { CAT = c; return c; });
    if (!ALBUMS) fetch('albums.json?t=' + Date.now()).then(function (r) { return r.json(); }).then(function (a) { ALBUMS = a; if (current === 'shop') renderShop(); }).catch(function () { ALBUMS = []; });
    if (!S.event) loadEvent();
    cat.then(function () { renderShop(); return loadSelf(); }).catch(function () { $('#shopGrid').innerHTML = '<div class="empty">Shop gerade nicht erreichbar.</div>'; });
  }
  function owned(id) { return !!(S.me && S.me.owned && S.me.owned.indexOf(id) >= 0); }
  function pending(id) { return !!(S.me && S.me.pending && S.me.pending.indexOf(id) >= 0); }
  function eventItem(id) { return S.event ? (S.event.items || []).filter(function (x) { return x.id === id; })[0] : null; }
  function inCat(it) {
    if (shopCat === 'event') return !!eventItem(it.id);
    if (shopCat === 'special') return it.kind === 'Emote' && it.special;
    if (shopCat === 'emote') return it.kind === 'Emote' && !it.special;
    if (shopCat === 'cape') return it.kind === 'Cape';
    if (shopCat === 'cosm') return it.kind === 'Kosmetik';
    if (shopCat === 'name') return it.kind === 'Namensfarbe';
    return owned(it.id) || pending(it.id);
  }
  function pic(it) {
    if (it.kind === 'Namensfarbe') {
      var st = it.color2 ? 'background:linear-gradient(90deg,' + it.color + ',' + it.color2 + ');-webkit-background-clip:text;background-clip:text;color:transparent' : 'color:' + it.color;
      return '<span class="nm" style="' + st + '">' + esc(S.me ? S.me.name : it.name) + '</span>';
    }
    if (it.kind === 'Cape') return '<svg viewBox="0 0 10 16"><path d="M1 0h8v16H1z" fill="hsl(' + hue(it.id) + ' 55% 45%)"/><path d="M1 0h8v2H1z" fill="hsl(' + hue(it.id) + ' 55% 30%)"/></svg>';
    if (it.kind === 'Kosmetik') return '<span style="font-size:13px;color:hsl(' + hue(it.id) + ' 70% 60%)">' + esc(SLOT[it.slot] || 'Kosmetik') + '</span>';
    return esc(it.icon || '?');
  }
  function renderShop() {
    if (!CAT) return;
    $('#shopGems').textContent = S.me && S.me.crystals != null ? S.me.crystals.toLocaleString('de-DE') : '–';
    $('#catEvent').hidden = !S.event;
    if (shopCat === 'event' && !S.event) shopCat = 'special';
    $('#catEvent').textContent = S.event ? S.event.name : 'Event';
    $$('#shopCats button').forEach(function (b) { b.classList.toggle('a', b.dataset.cat === shopCat); });
    $('#shopNote').textContent = shopCat === 'event' ? 'Event-Preise gelten beim Kauf im Launcher (Shop → Event). Hier siehst du, was es gibt.'
      : shopCat === 'album' ? 'Sammle alle Teile einer Reihe. Ist ein Album voll, holst du den Bonus im Launcher ab (Shop → Album).'
      : 'Bezahlt wird mit deinen Kristallen im Spiel. Der Kauf kommt beim nächsten Spielstart an.';
    if (shopCat === 'album') return renderAlbums();
    var list = CAT.filter(inCat);
    if (!list.length) {
      var msg = shopCat === 'mine' ? (S.me && S.me.owned ? 'Du hast noch nichts gekauft.' : 'Starte einmal den Launcher, dann siehst du hier deine Sachen.') : 'Hier gibt es noch nichts.';
      $('#shopGrid').innerHTML = '<div class="empty">' + msg + '</div>';
      return;
    }
    $('#shopGrid').innerHTML = list.map(function (it) {
      var ev = shopCat === 'event' ? eventItem(it.id) : null;
      var btn = owned(it.id) ? '<button class="btn own" disabled>Gekauft</button>'
        : pending(it.id) ? '<button class="btn wait" data-cancel="' + esc(it.id) + '">Unterwegs · zurück</button>'
        : ev ? '<button class="btn wait" disabled>' + ev.price.toLocaleString('de-DE') + ' <i class="gemi"></i> im Launcher</button>'
        : '<button class="btn" data-buy="' + esc(it.id) + '">' + it.price.toLocaleString('de-DE') + ' <i class="gemi"></i></button>';
      var g = getGoal(), canGoal = !owned(it.id) && !pending(it.id) && !ev && it.price && !it.pro;
      if (canGoal) btn += '<button class="gl' + (g && g.id === it.id ? ' on' : '') + '" data-goal="' + esc(it.id) + '">' + (g && g.id === it.id ? 'Dein Sparziel' : 'Als Sparziel') + '</button>';
      var sub = it.kind === 'Emote' ? (it.special ? 'Special-Emote' : it.walk ? 'Lauf-Emote' : 'Emote') : it.kind === 'Kosmetik' ? (SLOT[it.slot] || 'Kosmetik') : it.kind;
      return '<div class="sitem"><div class="pic">' + pic(it) + '</div><b>' + esc(it.name) + '</b><small>' + esc(sub) + '</small>' + btn + '</div>';
    }).join('');
  }
  function renderAlbums() {
    if (!ALBUMS) { $('#shopGrid').innerHTML = '<div class="empty">Lädt …</div>'; return; }
    if (!ALBUMS.length) { $('#shopGrid').innerHTML = '<div class="empty">Alben gerade nicht erreichbar.</div>'; return; }
    var known = S.me && S.me.owned;
    $('#shopGrid').innerHTML = ALBUMS.map(function (a) {
      var have = a.items.filter(owned).length, pc = Math.round(have / a.items.length * 100);
      return '<div class="album"><div class="atop"><b>' + esc(a.name) + '</b><span>' + have + ' / ' + a.items.length + '</span></div>' +
        '<div class="meter"><i style="width:' + pc + '%"></i></div>' +
        '<div class="dots">' + a.items.map(function (id) { return '<i class="' + (owned(id) ? 'ok' : '') + '"></i>'; }).join('') + '</div>' +
        (have === a.items.length ? '<small class="done">Komplett! Bonus von ' + a.bonus.toLocaleString('de-DE') + ' Kristallen im Launcher abholen.</small>'
          : '<small>' + (known ? 'Noch ' + (a.items.length - have) + ' Teile' : 'Starte einmal den Launcher, dann siehst du deinen Stand') + ' · Bonus ' + a.bonus.toLocaleString('de-DE') + ' Kristalle</small>') + '</div>';
    }).join('');
  }
  // Sparziel: liegt nur auf diesem Handy
  function getGoal() { try { return JSON.parse(store.get('goal') || 'null'); } catch (e) { return null; } }
  function setGoal(g) { store.set('goal', g ? JSON.stringify(g) : null); renderGoal(); }
  function renderGoal() {
    var g = getGoal(), box = $('#goalBox'); if (!box) return;
    if (g && owned(g.id)) { setGoal(null); toast('Sparziel „' + g.name + '“ geschafft!'); return; }
    if (!g) { box.innerHTML = '<button class="link" data-go="shop">Sparziel festlegen</button><span class="muted small"> – such dir im Shop ein Wunsch-Item aus.</span>'; return; }
    var have = S.me && S.me.crystals != null ? S.me.crystals : 0, pc = Math.min(100, Math.round(have / g.price * 100));
    box.innerHTML = '<div class="gtop"><b>Sparziel: ' + esc(g.name) + '</b><span>' + have.toLocaleString('de-DE') + ' / ' + g.price.toLocaleString('de-DE') + '</span></div>' +
      '<div class="meter" style="margin:0"><i style="width:' + pc + '%"></i></div>' +
      '<div class="x">' + (have >= g.price ? 'Genug Kristalle – du kannst es dir holen!' : 'Noch ' + (g.price - have).toLocaleString('de-DE') + ' Kristalle') + '</div>';
  }
  $('#shopCats').addEventListener('click', function (e) { var b = e.target.closest('button'); if (!b) return; shopCat = b.dataset.cat; renderShop(); });
  $('#shopGrid').addEventListener('click', function (e) {
    var b = e.target.closest('[data-buy]'), c = e.target.closest('[data-cancel]'), gl = e.target.closest('[data-goal]');
    if (gl) {
      var gi = CAT.filter(function (x) { return x.id === gl.dataset.goal; })[0]; if (!gi) return;
      var cur = getGoal();
      if (cur && cur.id === gi.id) { setGoal(null); toast('Sparziel entfernt'); }
      else { setGoal({ id: gi.id, name: gi.name, price: gi.price }); toast('Sparziel: ' + gi.name); }
      renderShop(); return;
    }
    if (b) {
      var it = CAT.filter(function (x) { return x.id === b.dataset.buy; })[0];
      if (!it) return;
      if (S.me && S.me.crystals != null && S.me.crystals < it.price) { toast('Nicht genug Kristalle'); return; }
      if (!confirm(it.name + ' für ' + it.price + ' Kristalle kaufen?\nDer Kauf kommt beim nächsten Spielstart an.')) return;
      b.disabled = true;
      api('/shop/buy', { id: it.id }).then(function () {
        S.me.pending = (S.me.pending || []).concat([it.id]);
        toast('Gekauft – kommt beim nächsten Spielstart an');
        renderShop();
      }).catch(function (er) { b.disabled = false; toast((er && er.message) || 'Ging nicht'); });
    }
    if (c) {
      var id = c.dataset.cancel;
      c.disabled = true;
      api('/shop/cancel', { id: id }).then(function () {
        S.me.pending = (S.me.pending || []).filter(function (x) { return x !== id; });
        toast('Kauf zurückgenommen');
        renderShop();
      }).catch(function () { c.disabled = false; });
    }
  });

  // ---------- Verbinden ----------
  $('#code').addEventListener('input', function (e) {
    var d = e.target.value.replace(/\D/g, '').slice(0, 6);
    e.target.value = d.length > 3 ? d.slice(0, 3) + ' ' + d.slice(3) : d;
    if (d.length === 6) connect();
  });
  $('#connectBtn').addEventListener('click', connect);
  var connecting = false;
  function connect() {
    var code = $('#code').value.replace(/\D/g, '');
    if (code.length !== 6) { $('#connectErr').textContent = 'Der Code hat 6 Ziffern.'; return; }
    if (connecting) return; connecting = true;
    $('#connectErr').textContent = ''; $('#connectBtn').disabled = true;
    api('/pair/claim', { code: code }).then(function (d) {
      S.token = d.token; store.set('token', d.token); store.set('name', d.name); store.set('uuid', d.uuid);
      $('#code').value = '';
      toast('Verbunden als ' + d.name);
      start();
    }).catch(function (e) { $('#connectErr').textContent = e.message; })
      .then(function () { connecting = false; $('#connectBtn').disabled = false; });
  }
  function logout(msg) {
    S.token = null; S.me = null; S.friends = null; S.admin = false;
    store.set('token', null); store.set('name', null); store.set('uuid', null);
    if (store.get('push') === '1' && pushSupported()) navigator.serviceWorker.ready.then(function (r) { return r.pushManager.getSubscription(); }).then(function (s) { if (s) s.unsubscribe(); }).catch(function () { });
    store.set('push', null); saveAuth();
    $('#navAdmin').hidden = true;
    go('connect');
    if (msg) $('#connectErr').textContent = msg;
  }
  $('#logoutBtn').addEventListener('click', function () { if (confirm('Dieses Handy vom THHO Client abmelden?')) logout(); });

  // ---------- Start ----------
  var hours = function (ms) { var h = (ms || 0) / 3600000; return h < 1 ? Math.round(h * 60) + ' Min.' : (h < 10 ? h.toFixed(1).replace('.', ',') : Math.round(h)) + ' Std.'; };
  function loadSelf() {
    return api('/self', {}).then(function (me) {
      S.me = me;
      $('#hello').textContent = 'Hey ' + me.name;
      renderGoal(); renderYear(me.year);
      $('#meHead').src = head(me.uuid, 84);
      $('#gems').textContent = me.crystals == null ? '–' : me.crystals.toLocaleString('de-DE');
      if (current === 'shop') renderShop();
      renderBonus(); renderPc();
      var st = me.stats || {};
      $('#stToday').textContent = hours(st.today); $('#stWeek').textContent = hours(st.week); $('#stTotal').textContent = hours(st.total);
      var goal = 7 * 3600000; // Ziel: 1 Stunde am Tag
      $('#stBar').style.width = Math.min(100, Math.round((st.week || 0) / goal * 100)) + '%';
      $('#stHint').textContent = st.week ? (st.week >= goal ? 'Wochenziel geschafft!' : 'Noch ' + hours(goal - st.week) + ' bis zum Wochenziel (7 Std.)') : 'Starte den THHO Client, dann siehst du hier deine Spielzeit.';
    });
  }
  // ---------- Spiel am PC starten ----------
  var remote = null;
  function renderPc() {
    var pc = (S.me && S.me.pc) || { online: false }, btn = $('#playBtn');
    if (remote) return;
    var ing = pc.online && pc.status === 'ingame';
    $('#pcState').innerHTML = '<span class="dot ' + (ing ? 'ingame' : pc.online ? 'on' : '') + '"></span>' + (ing ? 'Spielt' : pc.online ? 'Launcher offen' : 'Offline');
    $('#pcHint').textContent = ing ? (pc.server ? 'Du spielst gerade auf ' + pc.server + '.' : 'Minecraft läuft gerade auf deinem PC.')
      : pc.online ? 'Ein Tipp, und Minecraft startet auf deinem PC – mit der zuletzt gewählten Version.'
      : 'Öffne den THHO Client am PC und melde dich an, dann kannst du das Spiel von hier starten.';
    btn.disabled = !pc.online || ing; btn.classList.toggle('go', pc.online && !ing);
    btn.textContent = ing ? 'Läuft schon' : 'Spiel am PC starten';
  }
  $('#playBtn').addEventListener('click', function () {
    var btn = $('#playBtn'); btn.disabled = true; btn.textContent = 'Wird gesendet …';
    api('/remote/play', {}).then(function (r) {
      remote = { id: r.id, t0: Date.now() };
      btn.textContent = 'Warte auf deinen PC …'; $('#pcHint').textContent = 'Der Launcher holt den Befehl in den nächsten Sekunden ab.';
      var tick = function () {
        if (!remote) return;
        api('/remote/status', { id: remote.id }).then(function (s) {
          if (s.ack) { toast(s.ack.msg || (s.ack.ok ? 'Minecraft startet' : 'Ging nicht')); return done(); }
          if (Date.now() - remote.t0 > 45000) { toast(s.waiting ? 'Dein PC hat nicht reagiert – ist der Launcher offen?' : 'Keine Antwort vom PC'); return done(); }
          setTimeout(tick, 3000);
        }).catch(function () { done(); });
      };
      var done = function () { remote = null; loadSelf().catch(renderPc); };
      setTimeout(tick, 3000);
    }).catch(function (e) { toast(e.message); remote = null; renderPc(); });
  });
  function bonusAmount(streak) { return 20 + (Math.min(7, streak) - 1) * 5; }
  function renderBonus() {
    var b = (S.me && S.me.bonus) || { today: false, streak: 0 };
    var shown = b.today ? b.streak : b.streak; // abgeholte Tage
    $('#streak').innerHTML = [1, 2, 3, 4, 5, 6, 7].map(function (i) { return '<i class="' + (i <= shown ? 'ok' : '') + '">' + i + '</i>'; }).join('');
    $('#streakTxt').textContent = shown ? 'Tag ' + shown + ' von 7' : '';
    var next = b.today ? Math.min(7, b.streak + 1) : Math.min(7, b.streak + 1);
    var btn = $('#bonusBtn');
    if (b.today) { btn.disabled = true; btn.textContent = 'Morgen +' + bonusAmount(next); }
    else { btn.disabled = false; btn.innerHTML = '+' + bonusAmount(next) + ' <i class="gemi"></i>'; }
  }
  $('#bonusBtn').addEventListener('click', function () {
    var btn = $('#bonusBtn'); btn.disabled = true;
    api('/bonus', {}).then(function (r) {
      if (r.already) toast('Heute schon abgeholt – morgen wieder!');
      else toast('+' + r.amount + ' Kristalle! Sie kommen beim nächsten Spielstart an.');
      S.me.bonus = { today: true, streak: r.streak };
      renderBonus();
    }).catch(function (e) { toast(e.message); btn.disabled = false; });
  });
  var STATUS = { online: 'Im Launcher', ingame: 'Spielt', away: 'Abwesend', dnd: 'Bitte nicht stören', offline: 'Offline' };
  function statusText(f) {
    if (!f.online) return f.seen ? 'Zuletzt ' + ago(f.seen) : 'Offline';
    if (f.status === 'ingame') return f.server ? 'Spielt auf ' + f.server : 'Spielt Minecraft';
    return STATUS[f.status] || 'Online';
  }
  function dotClass(f) { return !f.online ? '' : f.status === 'ingame' ? 'ingame' : f.status === 'away' ? 'away' : f.status === 'dnd' ? 'dnd' : 'on'; }
  function ago(t) {
    var m = Math.round((Date.now() - t) / 60000);
    if (m < 2) return 'gerade eben'; if (m < 60) return 'vor ' + m + ' Min.';
    var h = Math.round(m / 60); if (h < 24) return 'vor ' + h + ' Std.';
    var d = Math.round(h / 24); return d === 1 ? 'gestern' : 'vor ' + d + ' Tagen';
  }
  function loadHome() {
    $('#today').textContent = new Date().toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });
    loadSelf().catch(function (e) { toast(e.message); });
    api('/announce/current').then(function (r) {
      var a = r.announce; $('#announce').hidden = !a;
      if (a) { $('#anTitle').textContent = a.title || ('Ansage von ' + (a.from || 'THHO')); $('#anText').textContent = a.text; }
    }).catch(function () { });
    loadFriendsData().then(renderHomeFriends).catch(function () { });
    loadEvent(); loadInvite();
  }
  // ---------- Event ----------
  var EVTYPE = { motto: 'Event', doppel: 'Doppel-Event', wettbewerb: 'Wettbewerb' };
  function loadEvent() {
    return api('/event').then(function (r) { S.event = r.event || null; renderEvent(); if (current === 'shop') renderShop(); }).catch(function () { });
  }
  function left(t) {
    var m = Math.max(0, Math.round((t - Date.now()) / 60000)), d = Math.floor(m / 1440), h = Math.floor(m % 1440 / 60);
    return d ? 'Noch ' + d + ' T ' + h + ' Std.' : h ? 'Noch ' + h + ' Std. ' + (m % 60) + ' Min.' : 'Noch ' + m + ' Min.';
  }
  function renderEvent() {
    var e = S.event, box = $('#eventBox'); box.hidden = !e; if (!e) return;
    box.style.setProperty('--ev', /^#[0-9a-f]{6}$/i.test(e.accent || '') ? e.accent : '');
    $('#evType').textContent = EVTYPE[e.type] || 'Event'; $('#evLeft').textContent = left(e.until);
    $('#evName').textContent = e.name; $('#evBanner').textContent = e.banner || ''; $('#evBanner').hidden = !e.banner;
    var it = (e.items || []).slice(0, 3);
    $('#evItems').innerHTML = it.map(function (x) { return '<div><span>' + esc(x.name) + '<small>' + esc(x.kind || '') + '</small></span><span class="pr"><i class="gemi"></i>' + x.price.toLocaleString('de-DE') + '</span></div>'; }).join('');
    $('#evItems').hidden = !it.length;
    $('#evShop').hidden = !(e.items || []).length;
  }
  $('#evShop').addEventListener('click', function () { shopCat = 'event'; go('shop'); });
  // ---------- Einladen ----------
  function loadInvite() {
    api('/invite/me', {}).then(function (r) {
      S.invite = r; $('#inviteBox').hidden = false;
      $('#invCode').textContent = r.code; $('#invTheirs').textContent = r.inviteeReward; $('#invMine').textContent = r.inviterReward;
      $('#invCount').textContent = r.invited ? r.invited + (r.invited === 1 ? ' eingeladen' : ' eingeladen') : '';
      $('#invWait').hidden = !r.collectable; $('#invWait').textContent = r.collectable ? r.collectable.toLocaleString('de-DE') + ' Kristalle warten auf dich – im Launcher unter Shop → Einladen abholen.' : '';
      $('#invRedeem').hidden = !!r.used;
    }).catch(function () { $('#inviteBox').hidden = true; });
  }
  $('#invShare').addEventListener('click', function () {
    if (!S.invite) return;
    var text = 'Hol dir den THHO Client und gib meinen Code ' + S.invite.code + ' ein – dann bekommst du ' + S.invite.inviteeReward + ' Kristalle geschenkt!';
    var url = new URL('../', location.href).href;
    if (navigator.share) { navigator.share({ title: 'THHO Client', text: text, url: url }).catch(function () { }); return; }
    (navigator.clipboard ? navigator.clipboard.writeText(text + ' ' + url) : Promise.reject()).then(function () { toast('Code kopiert'); }).catch(function () { toast(S.invite.code); });
  });
  $('#invBtn').addEventListener('click', function () {
    var code = $('#invIn').value.trim().toUpperCase(); if (!code) return toast('Bitte einen Code eingeben');
    $('#invBtn').disabled = true;
    api('/invite/redeem', { code: code }).then(function (r) { toast('+' + r.reward + ' Kristalle! Sie kommen beim nächsten Spielstart an.'); $('#invIn').value = ''; loadInvite(); })
      .catch(function (e) { toast(e.message); }).then(function () { $('#invBtn').disabled = false; });
  });
  // ---------- Jahresrückblick ----------
  var MON = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
  var MONL = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
  function renderYear(y) {
    var box = $('#yearBox'); box.hidden = !(y && y.total > 0); if (box.hidden) return;
    $('#yrTitle').textContent = 'Dein Jahr ' + y.y; $('#yrTotal').textContent = hours(y.total);
    var m = Array.isArray(y.months) && y.months.length === 12 ? y.months : null, mx = m ? Math.max.apply(null, m) || 1 : 1;
    $('#yrChart').innerHTML = m ? '<div class="months">' + m.map(function (v, i) { return '<i class="' + (i === y.topMonth ? 'top' : '') + '" style="height:' + Math.max(4, Math.round(v / mx * 100)) + '%"></i>'; }).join('') + '</div><div class="mlbl">' + MON.map(function (x) { return '<span>' + x[0] + '</span>'; }).join('') + '</div>' : '';
    var cells = [[y.activeDays + ' Tage', 'gespielt'], [y.streak + ' Tage', 'längste Serie'], [y.topMonth >= 0 ? MONL[y.topMonth] : '–', 'stärkster Monat'], [y.topHour >= 0 ? y.topHour + ' Uhr' : '–', 'Lieblingszeit'], [y.sessions, 'Spielrunden'], [y.longest ? hours(y.longest) : '–', 'längste Runde']];
    $('#yrGrid').innerHTML = cells.map(function (c) { return '<div><b>' + esc(c[0]) + '</b><small>' + esc(c[1]) + '</small></div>'; }).join('');
  }
  // ---------- Bestenliste ----------
  var topRange = 'week';
  function loadTop() {
    $$('#topRange button').forEach(function (b) { b.classList.toggle('a', b.dataset.range === topRange); });
    if (!$('#topList').children.length) $('#topList').innerHTML = '<div class="empty">Lädt …</div>';
    api('/leaderboard?range=' + topRange).then(function (r) {
      var me = S.me ? S.me.uuid : store.get('uuid'), p = r.players || [];
      $('#topList').innerHTML = p.length ? p.map(function (x) {
        return '<div class="item' + (x.uuid === me ? ' me' : '') + '"><span class="rank">' + x.rank + '</span><img class="av sm" src="' + head(x.uuid, 40) + '" alt=""><div class="info"><b>' + esc(x.name) + '</b>' +
          (x.pro ? ' <span class="badge">PRO</span>' : '') + '<small>' + (x.online ? '<span class="dot on"></span>online' : (x.uuid === me ? 'Du' : '&nbsp;')) + '</small></div><span class="hrs">' + hours(x.ms) + '</span></div>';
      }).join('') : '<div class="empty">Noch niemand in der Liste.</div>';
    }).catch(function (e) { $('#topList').innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; });
  }
  $('#topRange').addEventListener('click', function (e) { var b = e.target.closest('[data-range]'); if (!b) return; topRange = b.dataset.range; $('#topList').innerHTML = ''; loadTop(); });
  function renderHomeFriends() {
    var all = S.friends.friends || [], on = all.filter(function (f) { return f.online; });
    $('#onCount').textContent = on.length + ' / ' + all.length;
    $('#liveList').innerHTML = on.length ? on.slice(0, 4).map(function (f) {
      return '<div class="row" data-chat="' + esc(f.uuid) + '"><img class="av sm" src="' + head(f.uuid, 40) + '" alt=""><div><b>' + esc(f.name) + '</b><small><span class="dot ' + dotClass(f) + '"></span>' + esc(statusText(f)) + '</small></div></div>';
    }).join('') + (on.length > 4 ? '<div class="row"><small>und ' + (on.length - 4) + ' weitere</small></div>' : '')
      : '<div class="empty">' + (all.length ? 'Gerade ist keiner deiner Freunde online.' : 'Noch keine Freunde – füge jemanden hinzu.') + '</div>';
  }

  // ---------- Freunde ----------
  function loadFriendsData() {
    return Promise.all([api('/friends'), api('/chat/unread').catch(function () { return {}; })]).then(function (r) {
      S.friends = r[0]; S.unread = r[1] || {};
      var n = Object.keys(S.unread).reduce(function (a, k) { return a + (S.unread[k] || 0); }, 0);
      $('#unreadBadge').hidden = !n;
      return S.friends;
    });
  }
  function loadFriends() {
    if (!S.friends) $('#friendList').innerHTML = '<div class="empty">Lädt …</div>';
    loadFriendsData().then(renderFriends).catch(function (e) { $('#friendList').innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; });
  }
  function renderFriends() {
    var d = S.friends, inc = d.incoming || [], out = d.outgoing || [];
    var req = inc.map(function (r) {
      return '<div class="item"><img class="av sm" src="' + head(r.uuid, 40) + '" alt=""><div class="info"><b>' + esc(r.name) + '</b><small>möchte dein Freund sein</small></div>' +
        '<button class="btn" data-acc="' + esc(r.uuid) + '">Annehmen</button><button class="btn ghost" data-dec="' + esc(r.uuid) + '">✕</button></div>';
    }).join('') + out.map(function (r) {
      return '<div class="item"><img class="av sm" src="' + head(r.uuid, 40) + '" alt=""><div class="info"><b>' + esc(r.name) + '</b><small>Anfrage gesendet</small></div></div>';
    }).join('');
    $('#reqs').innerHTML = req ? '<h3 class="sect">Anfragen</h3>' + req + '<h3 class="sect">Deine Freunde</h3>' : '';
    var list = (d.friends || []).slice().sort(function (a, b) { return (b.online - a.online) || ((b.status === 'ingame') - (a.status === 'ingame')) || a.name.localeCompare(b.name); });
    $('#friendList').innerHTML = list.length ? list.map(function (f) {
      var u = (S.unread || {})[f.uuid];
      return '<div class="item" data-chat="' + esc(f.uuid) + '"><img class="av sm" src="' + head(f.uuid, 40) + '" alt="">' +
        '<div class="info"><b>' + esc(f.name) + '</b>' + (f.pro ? ' <span class="badge">PRO</span>' : '') + '<small><span class="dot ' + dotClass(f) + '"></span>' + esc(statusText(f)) + '</small></div>' +
        (u ? '<span class="ubadge">' + u + '</span>' : '') + '</div>';
    }).join('') : '<div class="empty">Noch keine Freunde. Füge oben jemanden mit seinem Minecraft-Namen hinzu.</div>';
  }
  $('#s-friends').addEventListener('click', function (e) {
    var a = e.target.closest('[data-acc]'), d = e.target.closest('[data-dec]'), c = e.target.closest('[data-chat]');
    if (a) return api('/friends/accept', { uuid: a.dataset.acc }).then(function () { toast('Ihr seid jetzt Freunde!'); loadFriends(); }).catch(function (x) { toast(x.message); });
    if (d) return api('/friends/decline', { uuid: d.dataset.dec }).then(loadFriends).catch(function (x) { toast(x.message); });
    if (c) openChat(c.dataset.chat);
  });
  function addFriend() {
    var n = $('#addName').value.trim(); if (!n) return toast('Bitte einen Minecraft-Namen eingeben');
    api('/friends/add', { name: n }).then(function (r) { toast(r.friends ? 'Du und ' + r.name + ' seid jetzt Freunde!' : 'Anfrage an ' + r.name + ' gesendet'); $('#addName').value = ''; loadFriends(); })
      .catch(function (e) { toast(e.message); });
  }
  $('#addBtn').addEventListener('click', addFriend);
  $('#addName').addEventListener('keydown', function (e) { if (e.key === 'Enter') addFriend(); });

  // ---------- Chat ----------
  function openChat(uuid) {
    var f = ((S.friends && S.friends.friends) || []).filter(function (x) { return x.uuid === uuid; })[0]; if (!f) return;
    S.chat = { uuid: uuid, last: '' };
    $('#chatName').textContent = f.name; $('#chatStatus').textContent = statusText(f); $('#chatHead').src = head(uuid, 40);
    $('#msgs').innerHTML = '<div class="empty">Lädt …</div>';
    go('chat'); S.chat = { uuid: uuid, last: '' };
    loadChat();
  }
  function msgHtml(m) {
    var mine = S.me ? m.from === S.me.uuid : m.from === store.get('uuid');
    var t = new Date(m.t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
    var body = m.type === 'text' ? esc(m.text) : m.type === 'image' ? 'Bild – im Launcher ansehen' : m.type === 'clip' ? 'Clip – im Launcher ansehen' : 'Skin-Emote: ' + esc(m.emoteName || m.emote || '');
    return '<div class="msg ' + (mine ? 'me' : '') + (m.type !== 'text' ? ' media' : '') + '">' + body + '<small>' + t + '</small></div>';
  }
  function loadChat() {
    var c = S.chat; if (!c) return;
    api('/chat/' + c.uuid).then(function (r) {
      if (S.chat !== c) return;
      var msgs = r.messages || [], key = msgs.length + ':' + (msgs.length ? msgs[msgs.length - 1].id : '');
      if (key === c.last) return; c.last = key;
      var box = $('#msgs');
      box.innerHTML = msgs.length ? msgs.map(msgHtml).join('') : '<div class="empty">Noch keine Nachrichten. Schreib die erste!</div>';
      box.scrollTop = box.scrollHeight;
      if (S.unread) delete S.unread[c.uuid];
    }).catch(function (e) { toast(e.message); });
  }
  function sendMsg() {
    var c = S.chat, inp = $('#msgIn'), text = inp.value.trim(); if (!c || !text) return;
    inp.value = '';
    api('/chat/send', { to: c.uuid, type: 'text', text: text }).then(function () { c.last = ''; loadChat(); }).catch(function (e) { inp.value = text; toast(e.message); });
  }
  $('#sendBtn').addEventListener('click', sendMsg);
  $('#msgIn').addEventListener('keydown', function (e) { if (e.key === 'Enter') sendMsg(); });
  $('#chatBack').addEventListener('click', function () { go('friends'); });

  // ---------- Profil ----------
  function renderProfile() {
    var me = S.me || { name: store.get('name'), uuid: store.get('uuid') };
    $('#profHead').src = head(me.uuid, 128); $('#profName').textContent = me.name || '';
    $('#profPro').hidden = !me.pro;
    $('#profGems').textContent = me.crystals == null ? '' : me.crystals.toLocaleString('de-DE') + ' Kristalle';
    setLook(store.get('look') || 'schwarz');
    renderNotif();
    var ios = /iPhone|iPad/.test(navigator.userAgent), standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    $('#installHint').innerHTML = standalone ? 'Die App ist auf deinem Startbildschirm.'
      : ios ? 'Tippe in Safari unten auf <b>Teilen</b> und dann auf <b>Zum Home-Bildschirm</b>. Dann öffnet sich THHO wie eine richtige App.'
        : 'Tippe im Browser-Menü auf <b>App installieren</b> bzw. <b>Zum Startbildschirm hinzufügen</b>.';
  }

  // ---------- Benachrichtigungen (Web-Push, kostenlos) ----------
  // Der Server stupst das Handy nur an; die Nachricht selbst holt der Service-Worker mit dem Token ab.
  function pushSupported() { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; }
  function b64ToU8(s) { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; var r = atob(s), u = new Uint8Array(r.length); for (var i = 0; i < r.length; i++) u[i] = r.charCodeAt(i); return u; }
  function saveAuth() { if (!window.caches) return; var k = new URL('auth-data', location.href).href; caches.open('thho-auth').then(function (c) { return S.token ? c.put(k, new Response(JSON.stringify({ base: S.base, token: S.token }))) : c.delete(k); }).catch(function () { }); }
  function prefs() { return { friend: $('#nFriend').checked, event: $('#nEvent').checked }; }
  function getPrefs() { try { return JSON.parse(store.get('pushprefs') || 'null') || { friend: true, event: true }; } catch (e) { return { friend: true, event: true }; } }
  function renderNotif() {
    var p = getPrefs(); $('#nFriend').checked = p.friend; $('#nEvent').checked = p.event;
    var on = store.get('push') === '1', btn = $('#notifBtn'), hint = $('#notifHint');
    var ios = /iPhone|iPad/.test(navigator.userAgent), standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    if (!pushSupported()) { btn.hidden = true; hint.textContent = ios && !standalone ? 'Auf dem iPhone gehen Benachrichtigungen, wenn du die App zum Home-Bildschirm hinzufügst (siehe unten).' : 'Dieser Browser kann keine Benachrichtigungen anzeigen.'; return; }
    btn.hidden = false;
    if (Notification.permission === 'denied') { btn.disabled = true; btn.textContent = 'Blockiert'; hint.textContent = 'Du hast Benachrichtigungen blockiert. Erlaube sie in den Einstellungen deines Handys für diese App.'; return; }
    btn.disabled = false; btn.classList.toggle('ghost', on);
    btn.textContent = on ? 'Benachrichtigungen ausschalten' : 'Benachrichtigungen einschalten';
    hint.textContent = on ? 'Ist an. Du bekommst eine Meldung, auch wenn die App zu ist.' : 'Du bekommst eine Meldung aufs Handy, auch wenn die App zu ist.';
  }
  function pushSub() {
    return navigator.serviceWorker.ready.then(function (reg) {
      return reg.pushManager.getSubscription().then(function (s) {
        return s || api('/push/key').then(function (k) { return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToU8(k.key) }); });
      });
    });
  }
  function pushOn() {
    return Notification.requestPermission().then(function (perm) {
      if (perm !== 'granted') throw new Error('Ohne Erlaubnis gehen keine Benachrichtigungen.');
      return pushSub();
    }).then(function (sub) { saveAuth(); return api('/push/sub', { endpoint: sub.endpoint, prefs: prefs() }); })
      .then(function () { store.set('push', '1'); toast('Benachrichtigungen sind an'); });
  }
  function pushOff() {
    return navigator.serviceWorker.ready.then(function (reg) { return reg.pushManager.getSubscription(); }).then(function (s) {
      store.set('push', null);
      if (!s) return;
      return api('/push/sub', { endpoint: s.endpoint, off: true }).catch(function () { }).then(function () { return s.unsubscribe(); });
    }).then(function () { toast('Benachrichtigungen sind aus'); });
  }
  $('#notifBtn').addEventListener('click', function () {
    var b = $('#notifBtn'); b.disabled = true;
    (store.get('push') === '1' ? pushOff() : pushOn()).catch(function (e) { toast((e && e.message) || 'Ging nicht'); }).then(renderNotif);
  });
  ['#nFriend', '#nEvent'].forEach(function (id) {
    $(id).addEventListener('change', function () {
      store.set('pushprefs', JSON.stringify(prefs()));
      if (store.get('push') !== '1') return;
      pushSub().then(function (sub) { return api('/push/sub', { endpoint: sub.endpoint, prefs: prefs() }); }).then(function () { toast('Gespeichert'); }).catch(function (e) { toast(e.message); });
    });
  });
  if (navigator.serviceWorker) navigator.serviceWorker.addEventListener('message', function (e) { if (e.data && e.data.go && S.token) go(e.data.go); });

  // ---------- Admin ----------
  function loadAdmin() {
    $('#admList').innerHTML = '<div class="empty">Lädt …</div>';
    api('/admin/online').then(function (r) {
      var p = r.players || [];
      $('#admCount').textContent = '(' + p.length + ')';
      $('#admList').innerHTML = p.length ? p.map(function (x) {
        return '<div class="item" data-uuid="' + esc(x.uuid) + '" data-name="' + esc(x.name) + '"><img class="av sm" src="' + head(x.uuid, 40) + '" alt=""><div class="info"><b>' + esc(x.name) + '</b>' +
          (x.pro ? ' <span class="badge">PRO</span>' : '') + '<small>' + esc(x.server || 'Im Launcher') + '</small></div>' +
          '<button class="btn ghost" data-adm="kick">Kick</button><button class="btn red" data-adm="ban">Bann</button></div>';
      }).join('') : '<div class="empty">Gerade ist niemand online.</div>';
    }).catch(function (e) { $('#admList').innerHTML = '<div class="empty">' + esc(e.message) + '</div>'; });
  }
  $('#admList').addEventListener('click', function (e) {
    var b = e.target.closest('[data-adm]'); if (!b) return;
    var row = b.closest('[data-uuid]'), name = row.dataset.name, to = row.dataset.uuid;
    if (b.dataset.adm === 'kick') {
      var why = prompt(name + ' kicken – Grund:', ''); if (why === null) return;
      api('/admin/act', { to: to, kind: 'kick', arg: why }).then(function () { toast(name + ' wird gekickt'); }).catch(function (x) { toast(x.message); });
    } else {
      var reason = prompt(name + ' für 1 Tag sperren – Grund:', ''); if (reason === null) return;
      api('/admin/ban', { to: to, minutes: 1440, reason: reason }).then(function () { toast(name + ' ist 1 Tag gesperrt'); loadAdmin(); }).catch(function (x) { toast(x.message); });
    }
  });
  $('#anSend').addEventListener('click', function () {
    var text = $('#anTextIn').value.trim(); if (!text) return toast('Bitte einen Text eingeben');
    api('/admin/announce', { title: $('#anTitleIn').value.trim(), text: text, seconds: Number($('#anSecs').value) })
      .then(function () { toast('Ansage gesendet'); $('#anTextIn').value = ''; $('#anTitleIn').value = ''; }).catch(function (e) { toast(e.message); });
  });

  // ---------- Start der App ----------
  function start() {
    if (!S.token) { go('connect'); return; }
    saveAuth();
    var to = new URLSearchParams(location.search).get('go');
    go(['shop', 'friends', 'top', 'profile'].indexOf(to) >= 0 ? to : 'home');
    api('/admin/me').then(function (r) { S.admin = !!r.admin; $('#navAdmin').hidden = !S.admin; }).catch(function () { });
  }
  // Regelmäßig auffrischen (nur wenn die App sichtbar ist)
  setInterval(function () {
    if (document.hidden || !S.token) return;
    if (current === 'chat') loadChat();
  }, 4000);
  setInterval(function () { if (!document.hidden && S.token && current === 'home' && !remote) api('/self', {}).then(function (me) { S.me = me; renderPc(); }).catch(function () { }); }, 15000);
  setInterval(function () {
    if (document.hidden || !S.token) return;
    if (current === 'home') loadHome(); else if (current === 'friends') loadFriends(); else loadFriendsData().catch(function () { });
  }, 30000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden && S.token && current === 'home') loadHome(); });

  // ---------- Auto-Update ----------
  // Beim Veröffentlichen der Website bekommt die App eine neue Versionskennung (version.txt).
  // Ist sie anders als beim Start, lädt sich die App selbst neu – nie mitten im Tippen.
  var myVersion = null;
  function checkUpdate() {
    fetch('version.txt?t=' + Date.now(), { cache: 'no-store' }).then(function (r) { return r.ok ? r.text() : null; }).then(function (v) {
      v = (v || '').trim(); if (!/^[0-9a-f]{6,40}$/.test(v)) return;
      if (myVersion === null) { myVersion = v; return; }
      if (v === myVersion) return;
      var typing = document.activeElement && /INPUT|TEXTAREA/.test(document.activeElement.tagName) && document.activeElement.value;
      if (typing) return; // später nochmal
      toast('Neue Version der App – wird geladen …');
      if (swReg) swReg.update().catch(function () { });
      setTimeout(function () { location.reload(); }, 1200);
    }).catch(function () { });
  }
  var swReg = null;
  checkUpdate();
  setInterval(function () { if (!document.hidden) checkUpdate(); }, 10 * 60000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) checkUpdate(); });
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(function (r) { swReg = r; }).catch(function () { });
  findBase().then(start);
})();
