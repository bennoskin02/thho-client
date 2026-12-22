'use strict';
/* global THREE, Preview3D, THHO_BILDER, THHO_EMOTES */
(function () {
  const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
  const RUHIG = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // bg = Hintergrund, w = großes Wort, ink = Text, g = Schrift auf dem Knopf, z = Abstand der Kamera, y = Höhe der Mitte
  const LOOKS = {
    ritter: { n: 'Ritter', bild: 'ritterhelm', bg: '#33415c', w: '#c9d3e6', ink: '#fff', g: '#1d2536', teile: { k_ritterhelm: 'Ritterhelm', k_ritterschwert: 'Ritterschwert' }, z: .86, y: 2 },
    samurai: { n: 'Samurai', bild: 'kabuto', bg: '#5b1420', w: '#e8b04a', ink: '#fff', g: '#5b1420', teile: { k_kabuto: 'Samurai-Helm', k_onimaske: 'Oni-Maske', k_katana: 'Katana' }, z: .92, y: 3 },
    pirat: { n: 'Pirat', bild: 'piratehat', bg: '#e4d3ae', w: '#a33420', ink: '#1b1712', g: '#fff', teile: { k_piratehat: 'Piratenhut', k_eyepatch: 'Augenklappe', k_parrot: 'Papagei' }, z: .86, y: 1.5 },
    hexe: { n: 'Hexe', bild: 'witchhat', bg: '#d9b23a', w: '#4a2a7a', ink: '#1d1430', g: '#fff', teile: { k_witchhat: 'Hexenhut', k_scythe: 'Sense' }, z: .95, y: 3.5 },
    drache: { n: 'Drache', bild: 'dragonhorns', bg: '#c9d8b4', w: '#1f5a37', ink: '#12241a', g: '#fff', teile: { k_dragonhorns: 'Drachenhörner', k_dragonmask: 'Drachenmaske', k_dragon: 'Drachenflügel' }, z: .92, y: 2.5 },
    wikinger: { n: 'Wikinger', bild: 'vikinghelm', bg: '#2f6f62', w: '#ecdfc2', ink: '#fff', g: '#17423a', teile: { k_vikinghelm: 'Wikingerhelm', k_vikingbart: 'Wikingerbart', k_vikingaxt: 'Wikingeraxt' }, z: .86, y: 1.5 },
    koenig: { n: 'König', bild: 'crown', bg: '#1d5fae', w: '#f2c84b', ink: '#fff', g: '#12396a', teile: { k_crown: 'Krone', k_goldwings: 'Goldflügel' }, z: .92, y: 2.5 },
    pharao: { n: 'Pharao', bild: 'pharaohaube', bg: '#c8553d', w: '#f6dfa8', ink: '#fff', g: '#8a2f1d', teile: { k_pharaohaube: 'Pharaonenhaube' }, z: .82, y: .5 },
    frosch: { n: 'Frosch', bild: 'froschhut', bg: '#9fd0d8', w: '#1f6b34', ink: '#0f2a2e', g: '#fff', teile: { k_froschhut: 'Froschhut', k_taucherbrille: 'Taucherbrille' }, z: .86, y: 1.5 },
    daemon: { n: 'Dämon', bild: 'skullmask', bg: '#3b2a63', w: '#ef8f6b', ink: '#fff', g: '#3b2a63', teile: { k_skullmask: 'Totenkopfmaske', k_devilwings: 'Teufelsflügel' }, z: .88, y: 1.5 },
  };
  const held = $('.held'), wort = $('#wort'), wahl = $('#wahl');
  let look = 'pirat', heldFigur = null, zeichner = null;

  function wortPassen() {
    const schmal = innerWidth <= 900, platz = schmal ? innerWidth - 2 * wort.offsetLeft : innerWidth * .62 - wort.offsetLeft;
    wort.style.fontSize = '100px';
    wort.style.fontSize = Math.min(schmal ? 190 : held.clientHeight * .37, platz / wort.offsetWidth * 100).toFixed(1) + 'px';
  }
  function anziehen(id, fest) {
    const L = LOOKS[id]; if (!L) return; look = id;
    for (const [k, v] of [['--bg', L.bg], ['--wort', L.w], ['--ink', L.ink], ['--gegen', L.g]]) held.style.setProperty(k, v);
    $('meta[name=theme-color]').content = L.bg;
    wort.textContent = L.n.toUpperCase(); wortPassen();
    $('#teile').replaceChildren(...Object.values(L.teile).map(t => Object.assign(document.createElement('li'), { textContent: t })));
    $('#heldFigur').setAttribute('aria-label', `Minecraft-Figur mit dem Look ${L.n}`);
    for (const b of wahl.children) { const an = b.dataset.look === id; b.setAttribute('aria-pressed', an); if (an && fest) wahl.scrollTo({ left: b.offsetLeft - wahl.clientWidth / 2 + 42, behavior: 'smooth' }); }
    if (!zeichner && fest) $('#heldFigur').style.backgroundImage = `url(t-${L.bild}.webp)`;
    if (heldFigur) { heldFigur.zieh(id); heldFigur.dreh = RUHIG ? 0 : 1; neu(heldFigur); }
  }
  for (const [id, L] of Object.entries(LOOKS)) {
    const b = document.createElement('button'); b.type = 'button'; b.dataset.look = id; b.title = L.n; b.setAttribute('aria-label', L.n);
    b.style.setProperty('--wahl', L.bg); b.innerHTML = `<img src="t-${L.bild}.webp" alt="" width="192" height="160">`; b.onclick = () => anziehen(id, true); wahl.append(b);
  }
  anziehen('pirat'); addEventListener('resize', wortPassen); document.fonts?.ready.then(wortPassen);
  for (const b of $$('[data-anziehen]')) b.onclick = () => { held.scrollIntoView({ behavior: RUHIG ? 'auto' : 'smooth' }); anziehen(b.dataset.anziehen, true); };

  // ===== 3D: ein WebGL-Zeichner malt alle Figuren nacheinander in normale Zeichenflächen =====
  const figuren = [];
  try {
    const gl = document.createElement('canvas'), renderer = new THREE.WebGLRenderer({ canvas: gl, alpha: true, antialias: true });
    renderer.setPixelRatio(1); renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.setSize(64, 64, false);
    zeichner = { renderer, male(p) {
      const c = p.canvas, w = c.width, h = c.height; if (!w || !h) return;
      if (gl.width < w || gl.height < h) renderer.setSize(Math.max(gl.width, w), Math.max(gl.height, h), false);
      renderer.setViewport(0, 0, w, h); renderer.setScissor(0, 0, w, h); renderer.setScissorTest(true); renderer.clear();
      renderer.render(p.scene, p.camera);
      p.stift.clearRect(0, 0, w, h); p.stift.drawImage(gl, 0, gl.height - h, w, h, 0, 0, w, h);
    } };
  } catch { document.documentElement.classList.add('ohne3d'); }

  const bild = src => new Promise((ok, no) => { const i = new Image(); if (/^http/.test(src)) i.crossOrigin = 'anonymous'; i.onload = () => ok(i); i.onerror = no; i.src = src; });
  const skins = {}; const skin = n => skins[n] = skins[n] || bild(THHO_BILDER.skins[n]);
  const HALTUNG = {
    stolz: (m, t) => { m.rightArm.zRot = .42 + Math.sin(t * 1.3) * .03; m.rightArm.xRot = .3; m.rightLeg.xRot = -.14; m.leftLeg.xRot = .18; m.head.yRot = .12 + Math.sin(t * .7) * .1; },
    ruhig: (m, t) => { m.rightArm.zRot = .1 + Math.sin(t) * .02; m.leftArm.zRot = -.1 - Math.sin(t) * .02; m.head.yRot = Math.sin(t * .6) * .12; },
  };
  function figur(canvas, o) {
    const p = new Preview3D.Klasse(canvas, { thumb: true, zeichner }); p.stift = canvas.getContext('2d'); p.auto = false;
    Object.assign(p, { yaw0: o.yaw ?? -.4, pitch: o.pitch ?? .06, zoom: o.z || 1, focusY: o.y || 0, wiegen: o.wiegen ?? .12, dreh: 0, zug: 0, sichtbar: false, dirty: true });
    p.zieh = id => { const L = LOOKS[id]; p.setCosmetics(Object.keys(L.teile)); p.zoom = L.z * (o.zf || 1); p.focusY = L.y + (o.yf || 0); };
    p.setEmote({ dur: 0, pose: HALTUNG[o.haltung || 'ruhig'] });
    new IntersectionObserver(l => { p.sichtbar = l[l.length - 1].isIntersecting; p.dirty = true; }, { rootMargin: '80px' }).observe(canvas);
    figuren.push(p); return p;
  }
  const neu = p => { p.dirty = true; };
  function masse(p) {
    const c = p.canvas, d = Math.min(2, devicePixelRatio || 1), w = Math.round(c.clientWidth * d), h = Math.round(c.clientHeight * d);
    if (w && h && (c.width !== w || c.height !== h)) { c.width = w; c.height = h; p.camera.aspect = w / h; p.camera.updateProjectionMatrix(); p.dirty = true; }
  }
  let vorher = performance.now();
  function takt(jetzt) {
    const dt = Math.min(.05, (jetzt - vorher) / 1000); vorher = jetzt;
    for (const p of figuren) {
      if (!p.sichtbar || !p.bereit) continue;
      masse(p); if (RUHIG && !p.dirty) continue;
      p.dreh = Math.max(0, p.dreh - dt * 1.7); const k = p.dreh * p.dreh * (3 - 2 * p.dreh);
      p.yaw = p.yaw0 + p.zug + (RUHIG ? 0 : Math.sin(jetzt / 1900) * p.wiegen) + k * Math.PI * 2;
      if (p.cape) p.cape(jetzt); p.frame(); p.dirty = false; if (!p.gemalt) { p.gemalt = true; p.canvas.classList.remove('still'); }
    }
    requestAnimationFrame(takt);
  }

  // ===== Cape als bewegte Rückseite =====
  function capeAn(p, img) {
    const tex = new THREE.Texture(img); tex.colorSpace = THREE.SRGBColorSpace; tex.minFilter = THREE.LinearFilter; tex.generateMipmaps = false; tex.repeat.set(1 / 6, 1 / 4); tex.needsUpdate = true;
    const g = new THREE.Group(); g.position.z = 2;
    const rand = new THREE.Mesh(new THREE.BoxGeometry(10, 16, 1), new THREE.MeshLambertMaterial({ color: 0x15161c })); rand.position.set(0, 8, .5);
    const geo = new THREE.PlaneGeometry(10, 16), uv = geo.attributes.uv; for (let i = 0; i < 4; i++) uv.setY(i, 1 - uv.getY(i)); // Modell steht auf dem Kopf (Y nach unten)
    const bildchen = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ map: tex, side: THREE.DoubleSide })); bildchen.position.set(0, 8, 1.02);
    g.add(rand, bildchen); p.bones.body.add(g);
    p.cape = t => { const f = RUHIG ? 0 : Math.floor(t % 3200 / 3200 * 24); tex.offset.set(f % 6 / 6, 1 - (Math.floor(f / 6) + 1) / 4); g.rotation.x = .16 + (RUHIG ? 0 : Math.sin(t / 700 + p.yaw0 * 9) * .05); };
  }

  async function los() {
    await Preview3D.ready;
    const steve = await skin('steve');
    heldFigur = figur($('#heldFigur'), { haltung: 'stolz', yaw: -.42 }); heldFigur.setSkin(steve, false); heldFigur.zieh(look); heldFigur.bereit = true; ziehen(heldFigur);
    const plakate = $$('[data-figur]').map(c => { const re = c.parentElement.classList.contains('rechts'); const p = figur(c, { haltung: 'stolz', yaw: re ? -.3 : -.42, zf: .74, yf: 3.2 }); p.setSkin(steve, false); p.zieh(c.dataset.figur); p.bereit = true; return p; });
    requestAnimationFrame(takt);

    // Capes erst laden, wenn man in die Nähe kommt
    const CAPES = [['koi', 'Koi-Teich', 'kai'], ['nordlicht', 'Nordlicht', 'steve'], ['hanami', 'Kirschblütenzweig', 'alex'], ['blackhole', 'Schwarzes Loch', 'efe'], ['vulkan', 'Vulkan', 'noor']];
    const reihe = $('#capeReihe'), wand = [];
    for (const [id, name, s] of CAPES) {
      const f = document.createElement('figure'), c = document.createElement('canvas'), t = document.createElement('figcaption'); t.textContent = name; c.setAttribute('role', 'img'); c.setAttribute('aria-label', `Spieler von hinten mit dem Cape ${name}`); f.append(c, t); reihe.append(f);
      const p = figur(c, { yaw: Math.PI - .2, z: .74, y: 4, wiegen: .16, pitch: .03 }); p.setSkin(await skin(s), false); wand.push([p, id]);
    }
    const io = new IntersectionObserver(l => { if (!l.some(e => e.isIntersecting)) return; io.disconnect();
      const s = document.createElement('script'); s.src = 'capes.js'; s.onload = async () => { for (const [p, id] of wand) { capeAn(p, await bild(window.THHO_CAPES[id])); p.bereit = true; neu(p); } }; s.onerror = () => { for (const [p] of wand) p.bereit = true; }; document.body.append(s); }, { rootMargin: '900px' }); io.observe(reihe);

    // Tanzfläche
    const TANZ = [['#e5533d', 'steve', ['k_starvisor'], ['dab', 'hype', 'victory']], ['#f2bf27', 'sunny', ['k_catears'], ['floss', 'chicken', 'shuffle']], ['#2f9e6b', 'noor', ['k_flamecrown'], ['ldance', 'headbang', 'jumpstyle']],
      ['#4f8ff7', 'efe', ['k_headband', 'k_ninjamask'], ['karate', 'kungfu', 'boxing']], ['#e889a6', 'alex', ['k_heartglasses'], ['disco', 'macarena', 'twist']], ['#f3efe4', 'zuri', ['k_partyhut'], ['jack', 'robot', 'salsa']]];
    for (const [farbe, s, teile, liste] of TANZ) {
      const b = document.createElement('button'), c = document.createElement('canvas'), t = document.createElement('span'); b.type = 'button'; b.style.setProperty('--f', farbe); b.append(c, t); $('#felder').append(b);
      const p = figur(c, { yaw: -.3, z: 1, y: 1.5, wiegen: 0 }); p.setSkin(await skin(s), false); p.setCosmetics(teile); let i = 0;
      const tanz = () => { const e = THHO_EMOTES[liste[i]]; p.setEmote(e, e.walk); if (RUHIG) p.start -= .6; t.textContent = e.name; neu(p); }; tanz(); p.bereit = true;
      b.onclick = () => { i = (i + 1) % liste.length; tanz(); };
    }

    // Eigener Skin
    const info = $('#nameInfo'), feld = $('#name'), knopf = $('#nameForm button'); let eigen = false;
    const alle = (img, slim) => { for (const p of [heldFigur, ...plakate]) { p.setSkin(img, slim); neu(p); } };
    feld.oninput = () => { if (eigen) { eigen = false; knopf.textContent = 'Zeigen'; } };
    $('#nameForm').onsubmit = async e => {
      e.preventDefault();
      if (eigen) { eigen = false; feld.value = ''; knopf.textContent = 'Zeigen'; alle(steve, false); info.textContent = 'Wieder Steve.'; return; }
      const n = feld.value.trim();
      if (!/^\w{2,16}$/.test(n)) { info.textContent = 'Namen haben 2 bis 16 Zeichen: Buchstaben, Zahlen und _.'; feld.focus(); return; }
      knopf.disabled = true; info.textContent = 'Skin wird gesucht …';
      try {
        const r = await fetch('https://playerdb.co/api/player/minecraft/' + encodeURIComponent(n), { signal: AbortSignal.timeout(9000) }), d = await r.json().catch(() => ({})), pl = d.data && d.data.player;
        if (!pl) { info.textContent = r.status === 400 || r.status === 404 ? `Den Namen „${n}“ gibt es nicht.` : 'Die Suche antwortet gerade nicht. Versuch es gleich noch mal.'; return; }
        const img = await bild('https://mc-heads.net/skin/' + pl.raw_id); alle(img, schmal(img)); heldFigur.dreh = RUHIG ? 0 : 1; eigen = true; knopf.textContent = 'Zurück';
        info.textContent = `Das bist du, ${pl.username}. Weiter unten auch.`;
      } catch { info.textContent = 'Der Skin lädt gerade nicht. Versuch es gleich noch mal.'; } finally { knopf.disabled = false; }
    };
  }
  /** Schmale Arme (Alex-Form): der Streifen neben dem rechten Arm ist dann leer. */
  function schmal(img) { if (img.height < 64) return false; const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0, 64, 64); return x.getImageData(54, 20, 1, 1).data[3] === 0; }
  function ziehen(p) {
    let an = null; const c = p.canvas;
    c.addEventListener('pointerdown', e => { an = [e.clientX, p.zug]; c.setPointerCapture(e.pointerId); });
    c.addEventListener('pointermove', e => { if (an) { p.zug = an[1] + (e.clientX - an[0]) * .011; neu(p); } });
    for (const t of ['pointerup', 'pointercancel']) c.addEventListener(t, () => { an = null; });
  }
  if (zeichner) los();

  // ===== Downloads: erst thho-config.json (gleiche Website), sonst das neueste GitHub-Release =====
  const setze = (win, linux, arm, intel) => {
    if (!win || !win.url) return false;
    for (const [k, a] of [['.dlWin', win], ['.dlLinux', linux], ['.dlMac', arm || intel], ['.dlMacIntel', intel]]) if (a && a.url) for (const l of $$(k)) l.href = a.url;
    if (win.size) $('#version').textContent = `Setup für Windows: ${Math.round(win.size / 1048576)} MB`;
    return true;
  };
  const vonGithub = async () => {
    const list = await (await fetch(`https://api.github.com/repos/${document.body.dataset.repo}/releases`)).json();
    for (const r of Array.isArray(list) ? list : []) {
      const f = re => { const a = (r.assets || []).find(x => re.test(x.name) && x.size > 1e6); return a && { url: a.browser_download_url, size: a.size }; };
      if (setze(f(/\.exe$/i), f(/linux.*\.tar\.gz$/i), f(/mac-arm64.*\.zip$/i), f(/mac-x64.*\.zip$/i))) return;
    }
  };
  fetch('thho-config.json?t=' + Date.now()).then(r => r.json()).then(c => { const l = c.latest || {}, m = l.mac || {}; return setze(l, l.linux, m.arm64, m.x64); }).catch(() => false).then(ok => ok || vonGithub()).catch(() => {});
})();
