// THHO-Netz: Capes, Tänze (Emotes), Freunde, Chats, Bestenliste, Live-Liste und öffentliche Profile für alle THHO-Spieler.
// Läuft kostenlos auf Deno Deploy (mit Deno KV) – oder lokal mit Node 22: `node main.js`.
// Anmeldung über den echten Minecraft-Account (Mojang "hasJoined"-Prüfung) – niemand kann sich als jemand anderes ausgeben.

const isDeno = typeof Deno !== 'undefined';
const VERSION = 37;
const MAX_IDS = 120;
const env = k => (isDeno ? Deno.env.get(k) : typeof process !== 'undefined' ? process.env[k] : '') || '';
// Fingerabdruck (SHA-256) des Bot-Geheimnisses aus discord-bot/.env – das Geheimnis selbst steht nirgends im Code.
// So braucht der Bot kein Cloudflare-Secret; ein gesetztes Secret THHO_BOT_SECRET gilt zusätzlich.
const BOT_KEY_SHA256 = 'cdf63c06a07c8d6366504e283f518a25f9f6c1a25a9d2614f537d116a86fbaab';
const MOJANG = env('THHO_MOJANG') || 'https://sessionserver.mojang.com'; // Override nur für Tests

// ---------------- Speicher ----------------
function memoryStore() {
  const m = new Map();
  return {
    kind: 'memory',
    async get(k) { const e = m.get(k.join('/')); if (!e) return null; if (e.exp && e.exp < Date.now()) { m.delete(k.join('/')); return null; } return e.v; },
    async set(k, v, ttl) { m.set(k.join('/'), { v, exp: ttl ? Date.now() + ttl : 0 }); },
    async many(keys) { return Promise.all(keys.map(k => this.get(k))); },
    async del(k) { m.delete(k.join('/')); },
    async keysBy(prefixes, text, where) { const out = []; for (const [k, e] of m) { const a = k.split('/'); if (prefixes.includes(a[0]) && (where === 'k' ? k : JSON.stringify(e.v)).includes(text)) out.push(a); } return out; },
    async drop(keys) { for (const k of keys) m.delete(k.join('/')); },
    async delAll(prefix) { const pre = prefix.join('/') + '/'; for (const k of [...m.keys()]) if (k.startsWith(pre)) m.delete(k); },
    async add(k, v) { if (await this.get(k) !== null) return false; await this.set(k, v); return true; },
    async count(prefix) { return (await this.list(prefix, 1e9)).length; },
    async starts(prefix, s, limit) { const pre = prefix.join('/') + '/' + s, out = []; for (const [k, e] of m) if (k.startsWith(pre) && (!e.exp || e.exp > Date.now())) out.push(e.v); return out.slice(0, limit); },
    async list(prefix, limit = 5000) { const pre = prefix.join('/') + '/', out = []; for (const [k, e] of [...m].sort((a, b) => a[0] < b[0] ? -1 : 1)) if (k.startsWith(pre) && (!e.exp || e.exp > Date.now())) out.push(e.v); return out.slice(-limit); },
  };
}
async function kvStore() {
  const kv = await Deno.openKv();
  return {
    kind: 'kv',
    async get(k) { return (await kv.get(k)).value ?? null; },
    async set(k, v, ttl) { await kv.set(k, v, ttl ? { expireIn: ttl } : undefined); },
    async del(k) { await kv.delete(k); },
    async keysBy(prefixes, text, where) { const out = []; for (const p of prefixes) for await (const e of kv.list({ prefix: [p] })) if ((where === 'k' ? e.key.join('/') : JSON.stringify(e.value)).includes(text)) out.push(e.key); return out; },
    async drop(keys) { for (const k of keys) await kv.delete(k); },
    async delAll(prefix) { for await (const e of kv.list({ prefix })) await kv.delete(e.key); },
    async add(k, v) { return (await kv.atomic().check({ key: k, versionstamp: null }).set(k, v).commit()).ok; }, // nur anlegen, nie überschreiben
    async count(prefix) { let n = 0; for await (const _ of kv.list({ prefix })) n++; return n; },
    async starts(prefix, s, limit) { const out = []; for await (const e of kv.list({ start: [...prefix, s], end: [...prefix, s + '\uffff'] }, { limit })) out.push(e.value); return out; },
    async many(keys) {
      const out = [];
      for (let i = 0; i < keys.length; i += 10) out.push(...(await kv.getMany(keys.slice(i, i + 10))).map(e => e.value ?? null));
      return out;
    },
    async list(prefix, limit = 5000) { const out = []; for await (const e of kv.list({ prefix }, { limit, reverse: limit < 5000 })) out.push(e.value); return limit < 5000 ? out.reverse() : out; },
  };
}
// Cloudflare D1 (SQLite): eine Tabelle als Schlüssel-Wert-Speicher
async function d1Store(d1) {
  await d1.prepare('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL, exp INTEGER NOT NULL DEFAULT 0)').run();
  const key = k => k.map(String).join('\u0001');
  const b64 = u => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const enc = v => v instanceof Uint8Array ? 'b:' + b64(v) : 'j:' + JSON.stringify(v);
  const dec = s => s.startsWith('b:') ? unb64(s.slice(2)) : JSON.parse(s.slice(2));
  const live = r => r && (!r.exp || r.exp > Date.now());
  return {
    kind: 'd1',
    async get(k) { const r = await d1.prepare('SELECT v, exp FROM kv WHERE k = ?').bind(key(k)).first(); return live(r) ? dec(r.v) : null; },
    async set(k, v, ttl) { await d1.prepare('INSERT OR REPLACE INTO kv (k, v, exp) VALUES (?, ?, ?)').bind(key(k), enc(v), ttl ? Date.now() + ttl : 0).run(); },
    async del(k) { await d1.prepare('DELETE FROM kv WHERE k = ?').bind(key(k)).run(); },
    /** Schlüssel, in denen text vorkommt (where 'k' = im Schlüssel, 'v' = im Inhalt), nur unter den genannten Arten. */
    async keysBy(prefixes, text, where) {
      const { results } = await d1.prepare(`SELECT k FROM kv WHERE (${prefixes.map(() => '(k >= ? AND k < ?)').join(' OR ')}) AND instr(${where === 'k' ? 'k' : 'v'}, ?) > 0`).bind(...prefixes.flatMap(p => [p + '\u0001', p + '\u0002']), text).all();
      return results.map(r => r.k.split('\u0001'));
    },
    async drop(keys) { for (let i = 0; i < keys.length; i += 90) { const part = keys.slice(i, i + 90).map(key); await d1.prepare(`DELETE FROM kv WHERE k IN (${part.map(() => '?').join(',')})`).bind(...part).run(); } },
    async delAll(prefix) { await d1.prepare('DELETE FROM kv WHERE k >= ? AND k < ?').bind(key(prefix) + '\u0001', key(prefix) + '\u0002').run(); },
    async add(k, v) { // nur anlegen, nie überschreiben (verhindert doppelte Einträge auch bei gleichzeitigen Anfragen)
      const r = await d1.prepare('INSERT INTO kv (k, v, exp) VALUES (?, ?, 0) ON CONFLICT(k) DO NOTHING').bind(key(k), enc(v)).run();
      return ((r && r.meta && r.meta.changes) || 0) > 0;
    },
    async count(prefix) { const r = await d1.prepare('SELECT COUNT(*) AS n FROM kv WHERE k >= ? AND k < ? AND (exp = 0 OR exp > ?)').bind(key(prefix) + '\u0001', key(prefix) + '\u0002', Date.now()).first(); return (r && r.n) || 0; },
    async starts(prefix, s, limit) {
      const pre = key(prefix) + '\u0001' + s;
      const { results } = await d1.prepare('SELECT v, exp FROM kv WHERE k >= ? AND k < ? ORDER BY k LIMIT ?').bind(pre, pre + '\uffff', limit).all();
      return results.filter(live).map(r => dec(r.v));
    },
    async many(keys) {
      if (!keys.length) return [];
      const ks = keys.map(key), out = new Map();
      for (let i = 0; i < ks.length; i += 50) {
        const part = ks.slice(i, i + 50);
        const { results } = await d1.prepare(`SELECT k, v, exp FROM kv WHERE k IN (${part.map(() => '?').join(',')})`).bind(...part).all();
        for (const r of results) if (live(r)) out.set(r.k, dec(r.v));
      }
      return ks.map(k => out.has(k) ? out.get(k) : null);
    },
    async list(prefix, limit = 5000) {
      const pre = key(prefix) + '\u0001';
      const { results } = await d1.prepare(`SELECT v, exp FROM kv WHERE k >= ? AND k < ? ORDER BY k ${limit < 5000 ? 'DESC' : 'ASC'} LIMIT ?`).bind(pre, key(prefix) + '\u0002', limit).all();
      const vals = results.filter(live).map(r => dec(r.v));
      return limit < 5000 ? vals.reverse() : vals;
    },
  };
}
let dbp = null;
const db = () => (dbp ||= (async () => {
  if (globalThis.__THHO_D1) return d1Store(globalThis.__THHO_D1);
  try { if (isDeno && Deno.openKv) return await kvStore(); } catch {}
  return memoryStore();
})());

// ---------------- Hilfen ----------------
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };
const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json', ...CORS } });
const fail = (msg, s = 400) => json({ error: msg }, s);
const uuidOk = u => /^[0-9a-f]{32}$/.test(u);
const idOk = s => s === null || (typeof s === 'string' && /^[a-z0-9_-]{1,40}$/.test(s));
const randomToken = () => [...crypto.getRandomValues(new Uint8Array(24))].map(b => b.toString(16).padStart(2, '0')).join('');
async function body(req) { try { const t = await req.text(); return t.length > 8000 ? {} : JSON.parse(t || '{}'); } catch { return {}; } }
/** E-Mail nur gekürzt speichern (be…@web.de): reicht zum Erkennen, verrät aber nicht die ganze Adresse. */
const shortMail = m => { const [a, b] = String(m || '').split('@'); return a ? a.slice(0, 2) + '…' + (b ? '@' + b : '') : ''; };
async function sha256hex(t) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))].map(b => b.toString(16).padStart(2, '0')).join(''); }
function clientIp(req) { const h = req.headers; return (h.get('cf-connecting-ip') || h.get('x-forwarded-for') || h.get('x-real-ip') || '').split(',')[0].trim(); }
/** IP als kurzes Kürzel (Hash) – zum Erkennen von Bann-Umgehung. Die echte IP wird nur bei Einbruchsversuchen gespeichert (logIntrusion). */
async function ipTag(req, me) { if (me && me.uuid === TEST_ID) return ''; const ip = clientIp(req); return ip ? ('ip_' + (await sha256hex('thho-ip|' + ip)).slice(0, 32)) : ''; }

/** Alte Einträge (bis Server 36) enthielten die volle IP-Adresse: in kleinen Schritten durch das Kürzel ersetzen. */
let ipsClean = false;
async function stripIps(store) {
  if (ipsClean) return;
  if (await store.get(['ipmig'])) { ipsClean = true; return; }
  const old = (await store.list(['iplog'])).filter(v => v && v.ip);
  for (const { ip, ...v } of old.slice(0, 15)) await store.set(['iplog', v.uuid], { ...v, net: 'ip_' + (await sha256hex('thho-ip|' + ip)).slice(0, 32) }, Math.max(60_000, v.at + 60 * DAY_MS - Date.now()));
  if (old.length <= 15) { await store.set(['ipmig'], Date.now()); ipsClean = true; }
}

// ---------- Einladungen: Belohnung für den Werber erst nach 1 Stunde Spielzeit des Freundes ----------
const INVITE_REWARD = 75, INVITE_PLAY_MS = 60 * 60 * 1000, INVITE_MONTH_MAX = 10;
async function inviteSettle(owner) {
  const store = await db();
  const wait = (await store.get(['invwait', owner])) || [];
  if (!wait.length) return;
  const month = new Date().toISOString().slice(0, 7);
  const m = (await store.get(['invmonth', owner])) || { month, n: 0 };
  if (m.month !== month) { m.month = month; m.n = 0; }
  const keep = [];
  let add = 0;
  for (const w of wait) {
    const pl = await store.get(['p', w.uuid]);
    const played = (pl && pl.stats && pl.stats.total) || 0;
    if (played < INVITE_PLAY_MS) { if (Date.now() - w.at < 1000 * 60 * 60 * 24 * 60) keep.push(w); continue; }
    if (m.n >= INVITE_MONTH_MAX) { keep.push(w); continue; } // nächsten Monat
    m.n++; add += INVITE_REWARD;
  }
  if (add) await store.set(['invpending', owner], ((await store.get(['invpending', owner])) || 0) + add);
  await store.set(['invmonth', owner], m, 1000 * 60 * 60 * 24 * 40);
  await store.set(['invwait', owner], keep, 1000 * 60 * 60 * 24 * 60);
}

// ---------- Handy-App: Benachrichtigungen per Web-Push (kostenlos, ohne fremden Dienst) ----------
// Der Push selbst ist leer; die App holt die Nachricht danach mit ihrem Token ab (/push/pull).
// Den VAPID-Schlüssel erzeugt der Server beim ersten Mal selbst und legt ihn im Speicher ab.
const b64u = u8 => btoa(String.fromCharCode(...new Uint8Array(u8))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const PUSH_HOST = /^https:\/\/([a-z0-9-]+\.)*(googleapis\.com|mozilla\.com|push\.apple\.com|notify\.windows\.com)\//;
async function vapidKeys() {
  const store = await db();
  let k = await store.get(['vapid']);
  if (!k) {
    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    k = { priv: await crypto.subtle.exportKey('jwk', kp.privateKey), pub: b64u(await crypto.subtle.exportKey('raw', kp.publicKey)) };
    await store.set(['vapid'], k);
  }
  return k;
}
async function webPush(sub) {
  try {
    const k = await vapidKeys(), te = new TextEncoder(), enc = o => b64u(te.encode(JSON.stringify(o)));
    const head = enc({ typ: 'JWT', alg: 'ES256' }) + '.' + enc({ aud: new URL(sub.endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'https://bennoskin02.github.io/thho-client/' });
    const key = await crypto.subtle.importKey('jwk', { ...k.priv, key_ops: ['sign'] }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, te.encode(head));
    const r = await fetch(sub.endpoint, { method: 'POST', headers: { Authorization: `vapid t=${head}.${b64u(sig)}, k=${k.pub}`, TTL: '3600', Urgency: 'normal' }, body: '', signal: AbortSignal.timeout(5000) });
    return r.status;
  } catch { return 0; }
}
// Nachricht für einen Spieler ablegen und seine Handys anstupsen. kind: 'friend' | 'event'
async function notify(uuid, n) {
  const store = await db();
  const subs = (await store.get(['push', uuid])) || [];
  const want = subs.filter(s => !s.prefs || s.prefs[n.kind] !== false);
  if (!want.length) return 0;
  const q = (await store.get(['pushq', uuid])) || [];
  q.push({ kind: n.kind, title: String(n.title).slice(0, 80), body: String(n.body || '').slice(0, 160), at: Date.now() });
  await store.set(['pushq', uuid], q.slice(-8), 1000 * 60 * 60 * 24);
  let keep = subs;
  for (const s of want) { const st = await webPush(s); if (st === 404 || st === 410) keep = keep.filter(x => x.endpoint !== s.endpoint); }
  if (keep.length !== subs.length) await store.set(['push', uuid], keep, 1000 * 60 * 60 * 24 * 90);
  return want.length;
}

// ---------- Testkonto des Besitzers: gibt es nur im THHO-Netz, nie bei Minecraft ----------
// Der Bindestrich im Namen und die ID sind bei echten Konten unmöglich, es kann also nie jemand anderem gehören.
// Seine Internet-Adresse wird nie gespeichert: Es läuft auf dem PC des Besitzers, ein Bann würde sonst ihn selbst treffen.
const TEST_ID = '7e570000000000000000000000000001', TEST_NAME = 'Test-Konto', TEST_MS = 12 * 60 * 60_000;
/** Das darf ein Testkonto nicht: alles, was bei echten Spielern oder nach außen ankommt. */
const TEST_GATE = ['/ai', '/chat/', '/media/', '/friends/', '/cape/', '/invite/', '/bridge/', '/creator', '/pair/', '/event/', '/rain/', '/entry', '/bonus', '/honeypot'];
const TEST_ADMIN = ['/admin/me', '/admin/mytask', '/admin/dash', '/admin/players', '/admin/bans', '/admin/banlog', '/admin/log', '/admin/online', '/admin/intrusions', '/admin/servers', '/admin/members', '/admin/creators', '/admin/creator', '/admin/ban', '/admin/unban'];
async function who(req) {
  const a = req.headers.get('authorization') || '';
  const tok = a.startsWith('Bearer ') ? a.slice(7) : '';
  if (!/^[0-9a-f]{48}$/.test(tok)) return null;
  return (await db()).get(['tok', tok]);
}

// everyone = auch Fremde sehen Status, Server und Spielzeit. Am Anfang aus: dann sehen das nur Freunde.
const priv = v => ({ showServer: true, showPlaytime: true, allowJoin: true, public: true, live: true, everyone: false, ...(v.privacy || {}) });
const HEX = /^#[0-9a-fA-F]{6}$/;
const BANNERS = ['aurora', 'galaxy', 'sunset', 'neon', 'ocean', 'lava', 'sakura', 'matrix'];
function cleanProfile(p) {
  const out = { bio: String(p.bio || '').replace(/[<>]/g, '').slice(0, 160) };
  const bn = p.banner || {};
  if (BANNERS.includes(bn.preset)) out.banner = { preset: bn.preset };
  else if (HEX.test(bn.c1 || '') && HEX.test(bn.c2 || '')) out.banner = { c1: bn.c1, c2: bn.c2 };
  if (HEX.test(p.accent || '')) out.accent = p.accent;
  return out;
}
const isOnline = v => v.seen && Date.now() - v.seen < 150_000 && v.status !== 'invisible';
/** Öffentliche Sicht auf einen Spieler (respektiert seine Privatsphäre-Einstellungen). */
function publicView(v, friend = false) {
  const pv = priv(v), open = friend || pv.everyone, on = open && isOnline(v);
  return {
    uuid: v.uuid, name: v.name, pro: !!v.pro, online: !!on, status: on ? v.status || 'online' : 'offline',
    server: on && pv.showServer ? v.server || null : null, joinable: !!(on && pv.showServer && pv.allowJoin && v.server),
    mc: on ? v.mc || null : null, seen: open ? v.seen || 0 : 0, cape: v.cape || null,
    stats: open && pv.showPlaytime ? v.stats || null : null,
    profile: { bio: v.profile?.bio || '', banner: v.pro ? v.profile?.banner || null : null, accent: v.profile?.accent || null },
  };
}
let cacheAll = { t: 0, v: [] };
async function allPlayers(store) {
  if (Date.now() - cacheAll.t < 30_000) return cacheAll.v;
  const v = (await store.list(['p'])).filter(x => x && x.uuid && x.name);
  cacheAll = { t: Date.now(), v };
  return v;
}
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtH = ms => { const h = Math.floor(ms / 3600000), m = Math.round(ms % 3600000 / 60000); return h ? `${h} Std. ${m} Min.` : `${m} Min.`; };
const BANNER_CSS = { aurora: 'linear-gradient(120deg,#34d399,#22d3ee,#a78bfa)', galaxy: 'radial-gradient(circle at 30% 40%,#f0abfc,#7c3aed 40%,#020617)', sunset: 'linear-gradient(120deg,#f97316,#e11d48,#7c3aed)', neon: 'linear-gradient(120deg,#22d3ee,#f472b6,#a3e635)', ocean: 'linear-gradient(120deg,#0ea5e9,#1d4ed8,#0f172a)', lava: 'linear-gradient(120deg,#fde047,#f97316,#7f1d1d)', sakura: 'linear-gradient(120deg,#fdf2f8,#f9a8d4,#ec4899)', matrix: 'linear-gradient(120deg,#022c22,#16a34a,#020a04)' };
function profilePage(v) {
  const a = v.profile.accent || '#3b82f6';
  const bn = v.profile.banner ? (v.profile.banner.preset ? BANNER_CSS[v.profile.banner.preset] : `linear-gradient(120deg,${v.profile.banner.c1},${v.profile.banner.c2})`) : `linear-gradient(120deg,${a},#0b1020)`;
  const st = v.online ? (v.status === 'ingame' ? 'Spielt gerade' + (v.server ? ' auf ' + esc(v.server) : '') : v.status === 'away' ? 'Abwesend' : v.status === 'dnd' ? 'Bitte nicht stören' : 'Im THHO Client') : 'Offline';
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(v.name)} – THHO Client</title>
<style>body{margin:0;background:#070b16;color:#e8eefc;font-family:Inter,"Segoe UI",system-ui,sans-serif}.wrap{max-width:760px;margin:40px auto;padding:0 16px}.card{border-radius:20px;overflow:hidden;background:#0c111d;border:1px solid rgba(148,170,220,.14)}.banner{height:170px;background:${bn};background-size:cover}.head{display:flex;gap:18px;align-items:flex-end;padding:0 24px;margin-top:-48px}.head img{width:96px;height:96px;border-radius:16px;border:4px solid #0c111d;image-rendering:pixelated;background:#111}.head h1{margin:0 0 6px;font-size:30px}.pro{display:inline-block;margin-left:8px;padding:3px 8px;border-radius:7px;font-size:12px;font-weight:800;background:linear-gradient(90deg,#f59e0b,#ec4899);vertical-align:middle}.body{padding:18px 24px 26px}.st{color:#8d9bbb}.dot{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:6px;background:${v.online ? (v.status === 'ingame' ? a : v.status === 'away' ? '#f59e0b' : v.status === 'dnd' ? '#ef4444' : '#22c55e') : '#64748b'}}.bio{margin:14px 0 0;white-space:pre-wrap}.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-top:18px}.stats div{padding:14px;border-radius:12px;background:rgba(255,255,255,.04)}.stats b{display:block;font-size:20px}.stats small{color:#8d9bbb}img.skin{float:right;height:150px;margin:-30px 0 8px 18px;image-rendering:pixelated;filter:drop-shadow(0 8px 14px rgba(0,0,0,.5))}footer{text-align:center;color:#8d9bbb;font-size:13px;margin:22px 0}</style></head>
<body><div class="wrap"><div class="card"><div class="banner"></div><div class="head"><img src="https://mc-heads.net/avatar/${esc(v.uuid)}/96" alt=""><div><h1>${esc(v.name)}${v.pro ? '<span class="pro">★ PRO</span>' : ''}</h1><div class="st"><span class="dot"></span>${st}</div></div></div>
<div class="body"><img class="skin" src="https://mc-heads.net/body/${esc(v.uuid)}/150" alt="Skin">${v.profile.bio ? `<p class="bio">${esc(v.profile.bio)}</p>` : ''}${v.stats ? `<div class="stats"><div><b>${fmtH(v.stats.today)}</b><small>Heute</small></div><div><b>${fmtH(v.stats.week)}</b><small>Diese Woche</small></div><div><b>${fmtH(v.stats.total)}</b><small>Gesamt</small></div></div>` : ''}</div></div>
<footer>THHO Client · Profil</footer></div></body></html>`;
}

// Öffentliche Schlüssel von Mojang (https://api.minecraftservices.com/publickeys) – damit prüft der Server ohne Mojang-Anfrage
const MOJANG_CERT_KEYS = [
  'MIICIjANBgkqhkiG9w0BAQEFAAOCAg8AMIICCgKCAgEAylB4B6m5lz7jwrcFz6Fd/fnfUhcvlxsTSn5kIK/2aGG1C3kMy4VjhwlxF6BFUSnfxhNswPjh3ZitkBxEAFY25uzkJFRwHwVA9mdwjashXILtR6OqdLXXFVyUPIURLOSWqGNBtb08EN5fMnG8iFLgEJIBMxs9BvF3s3/FhuHyPKiVTZmXY0WY4ZyYqvoKR+XjaTRPPvBsDa4WI2u1zxXMeHlodT3lnCzVvyOYBLXL6CJgByuOxccJ8hnXfF9yY4F0aeL080Jz/3+EBNG8RO4ByhtBf4Ny8NQ6stWsjfeUIvH7bU/4zCYcYOq4WrInXHqS8qruDmIl7P5XXGcabuzQstPf/h2CRAUpP/PlHXcMlvewjmGU6MfDK+lifScNYwjPxRo4nKTGFZf/0aqHCh/EAsQyLKrOIYRE0lDG3bzBh8ogIMLAugsAfBb6M3mqCqKaTMAf/VAjh5FFJnjS+7bE+bZEV0qwax1CEoPPJL1fIQjOS8zj086gjpGRCtSy9+bTPTfTR/SJ+VUB5G2IeCItkNHpJX2ygojFZ9n5Fnj7R9ZnOM+L8nyIjPu3aePvtcrXlyLhH/hvOfIOjPxOlqW+O5QwSFP4OEcyLAUgDdUgyW36Z5mB285uKW/ighzZsOTevVUG2QwDItObIV6i8RCxFbN2oDHyPaO5j1tTaBNyVt8CAwEAAQ==',
  'MIICIjANBgkqhkiG9w0BAQEFAAOCAg8AMIICCgKCAgEAt4t9NPuu7cktclnaH7eZj0omkLcJHeLz5MKsyJEntHZ0INtuBjSSul3Pp3pBeJN8k3ADdcdBLUN90bcAi7WsQqTx3Ft363q3W7TbM8j2iTEdp/0uVspoRt/DP1tkaWFs/w2WwUv9jbVoBUzfUc4pSTIxRwdjmqjZQfvjwKNDbOx3IhP2H0WXodbISejPi1wBZqNW4m1rnZAXp/EpUguxA8mobCa4vUCBkyFDyXdl69/wUSJHyCPmgcMJ364OlAhIqtwVPShBZObvrK/f0BYk6ShJD3N7TFDatSYsIIdcTKRknaIm91s+EsMrdB9U4Yw+ZJ/pyCB4S3vk8zfDCnb0DWIxYH3/EMzaxl77djmTmMzi/JDITup5z3jfWtRZmrAhU2/+W5IO5hEpo3/bCS9PXIY5xb41Lmp2ZO8dXKtyD66Chchy0W129n8vPl2GIruOdrxsjZAHnneyAb9jm0uaGaphwnEnuecX/qgHY6ZMtayvLLsPst8PO6R1vufMy8WqjK+j7LnC1krL7CPDg0NEhyQTmw5l+NCNjSlvB1juM9V4PARg0bYCOkGXm7ydRCjSSH8CJXZpwnd5cBB5WKAX3KPzutRgMi/LFwNSMZzFuUyXaYOZPpD259yqph1LmGqegEdDriACVU+dVEONFMm8eIuBofe7ljmsAFKW9BINwK0CAwEAAQ==',
];
const MOJANG_PROFILE_KEYS = [
  'MIICIjANBgkqhkiG9w0BAQEFAAOCAg8AMIICCgKCAgEAylB4B6m5lz7jwrcFz6Fd/fnfUhcvlxsTSn5kIK/2aGG1C3kMy4VjhwlxF6BFUSnfxhNswPjh3ZitkBxEAFY25uzkJFRwHwVA9mdwjashXILtR6OqdLXXFVyUPIURLOSWqGNBtb08EN5fMnG8iFLgEJIBMxs9BvF3s3/FhuHyPKiVTZmXY0WY4ZyYqvoKR+XjaTRPPvBsDa4WI2u1zxXMeHlodT3lnCzVvyOYBLXL6CJgByuOxccJ8hnXfF9yY4F0aeL080Jz/3+EBNG8RO4ByhtBf4Ny8NQ6stWsjfeUIvH7bU/4zCYcYOq4WrInXHqS8qruDmIl7P5XXGcabuzQstPf/h2CRAUpP/PlHXcMlvewjmGU6MfDK+lifScNYwjPxRo4nKTGFZf/0aqHCh/EAsQyLKrOIYRE0lDG3bzBh8ogIMLAugsAfBb6M3mqCqKaTMAf/VAjh5FFJnjS+7bE+bZEV0qwax1CEoPPJL1fIQjOS8zj086gjpGRCtSy9+bTPTfTR/SJ+VUB5G2IeCItkNHpJX2ygojFZ9n5Fnj7R9ZnOM+L8nyIjPu3aePvtcrXlyLhH/hvOfIOjPxOlqW+O5QwSFP4OEcyLAUgDdUgyW36Z5mB285uKW/ighzZsOTevVUG2QwDItObIV6i8RCxFbN2oDHyPaO5j1tTaBNyVt8CAwEAAQ==',
  'MIICIjANBgkqhkiG9w0BAQEFAAOCAg8AMIICCgKCAgEAra4Y2wu3rWEW7cDTDRRd4IvUD140Y12SaG3k4V3UwT/pDnnX5itOcYiZA0qf4VCpJDp2PifOL+Pr/ph/G9/6ZoIxkBeGENo+S7i9BqizJy9cmZocpyx+RkZaw9+frCGNLuYLrxziNWiXFACJSg2mHACR7+6NkGN8d/16/3PxMnvGSyLT7JKGUgqj1Q3oW7k+NLXR9sw6oRELOcnUvZVa2bcglv8vlcyPqqnBhydLfHI85Z5WnIYZviZ3Bb4dv5Fme726BGOtEY7kz40RfiwjT3xYKYKPJUS3/crPX6eugmWyrWdddKaePrW88bp17Z5NIStlJ5KJJk4coha8O+P7onDqmbHwLqPTeR51njkgZ+DJWT6fz8ku9OWQn6I/FxqN14iYIghDJijmKvEwsI7FJ5X2ttPXEvBYLmpj2j0lQQcUIqH7hkiZ+mCW0GYawJgbAeNAraM9sP+76MyAGITtAsXv1IQmah+7OeDJOToG2Kb1Dl0Va+HiP9MPpcnO7kbn6dqAyhNvRNmHnsUOiEcLhW9Rk7xz87IBV/cGKbUDgxu8cYY0P512DWt5+Jmr8W10FDFdLmkJt1taWxNxApM2CiFPCimk02koyLZDW9nqpWNw6qS/TOYPdz438qEuamtYUJ+u6WhBjK8xAJEAt5k3gDKX+nlTiG3N6se09D62fS8CAwEAAQ==',
];
const TEST_KEYS = env('THHO_TEST_KEYS') ? JSON.parse(env('THHO_TEST_KEYS')) : null; // nur für lokale Tests
const b64bytes = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
// Köder-Login ("Fallen-Login"): sieht aus wie ein echter Admin-Login, ist aber eine Falle.
// Niemand Ehrliches landet hier. Das eingegebene Passwort wird NIE gespeichert – nur Zeit, IP und E-Mail.
function trapPage(msg) {
  return `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Admin-Login</title>
<style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0f1115;color:#e6e8eb;font-family:system-ui,Segoe UI,sans-serif}
.box{width:330px;padding:30px;background:#171a21;border:1px solid #262b36;border-radius:14px}
h1{font-size:19px;margin:0 0 4px}.sub{color:#9aa0ab;font-size:13px;margin:0 0 20px}
label{display:block;font-size:12px;color:#9aa0ab;margin:14px 0 5px}
input{width:100%;padding:11px;border:1px solid #2b3240;border-radius:9px;background:#0f1115;color:#e6e8eb;font-size:14px}
button{width:100%;margin-top:20px;padding:12px;border:0;border-radius:9px;background:#3b82f6;color:#fff;font-weight:600;font-size:14px;cursor:pointer}
.err{color:#f87171;font-size:13px;margin:12px 0 0;min-height:17px;text-align:center}</style></head>
<body><form class="box" method="post" autocomplete="off"><h1>Admin-Bereich</h1><div class="sub">Bitte melden Sie sich an.</div>
<label>E-Mail</label><input type="email" name="email" required>
<label>Passwort</label><input type="password" name="password" required>
<button type="submit">Anmelden</button><div class="err">${msg || ''}</div></form></body></html>`;
}

async function rsaVerify(keyB64, hash, sigB64, data) {
  try {
    const key = await crypto.subtle.importKey('spki', b64bytes(keyB64), { name: 'RSASSA-PKCS1-v1_5', hash }, false, ['verify']);
    return await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64bytes(sigB64), data);
  } catch { return false; }
}
const anyKey = async (keys, hash, sig, data) => { for (const k of keys) if (await rsaVerify(k, hash, sig, data)) return true; return false; };
/**
 * Anmeldung ohne Anfrage bei Mojang (Mojang/Microsoft blockieren manche Server-Anbieter):
 * 1) Spieler-Zertifikat von Mojang (Schlüsselpaar des Spielers, von Mojang signiert) beweist die UUID,
 * 2) der Launcher signiert mit dem privaten Spieler-Schlüssel eine Nachricht mit Zeitstempel,
 * 3) die von Mojang signierten Profil-Daten (textures) beweisen den Namen.
 */
async function verifyCertAuth(b) {
  const uuid = String(b.uuid || '').replace(/-/g, '').toLowerCase();
  if (!uuidOk(uuid)) return { why: 'uuid' };
  const c = b.cert || {}, exp = Number(c.expiresAt);
  if (!(exp > Date.now()) || typeof c.publicKey !== 'string' || typeof c.signatureV2 !== 'string') return { why: 'cert' };
  const pub = b64bytes(c.publicKey);
  const data = new Uint8Array(24 + pub.length), dv = new DataView(data.buffer);
  for (let i = 0; i < 16; i++) data[i] = parseInt(uuid.slice(i * 2, i * 2 + 2), 16);
  dv.setBigInt64(16, BigInt(exp));
  data.set(pub, 24);
  if (!await anyKey(TEST_KEYS?.cert || MOJANG_CERT_KEYS, 'SHA-1', c.signatureV2, data)) return { why: 'cert-sig' };
  const ts = Number(b.ts);
  if (!(Math.abs(Date.now() - ts) < 5 * 60_000)) return { why: 'zeit' };
  if (!await rsaVerify(c.publicKey, 'SHA-256', String(b.sig || ''), new TextEncoder().encode(`thho:${uuid}:${ts}`))) return { why: 'sig' };
  const t = b.textures || {};
  if (typeof t.value !== 'string' || typeof t.signature !== 'string') return { why: 'textures' };
  if (!await anyKey(TEST_KEYS?.profile || MOJANG_PROFILE_KEYS, 'SHA-1', t.signature, new TextEncoder().encode(t.value))) return { why: 'textures-sig' };
  let tx; try { tx = JSON.parse(new TextDecoder().decode(b64bytes(t.value))); } catch { return { why: 'textures-json' }; }
  if (String(tx.profileId || '').toLowerCase() !== uuid || !/^[A-Za-z0-9_]{1,16}$/.test(tx.profileName || '')) return { why: 'textures-profil' };
  return { prof: { id: uuid, name: tx.profileName } };
}

// ---------------- Honeypot: Wer versucht, an Admin-Funktionen zu kommen? ----------------
const adminNames = () => String(globalThis.__THHO_ADMINS || env('THHO_ADMINS')).toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
async function logIntrusion(store, req, me, reason) {
  if (!me || me.uuid === TEST_ID || adminNames().includes(String(me.name).toLowerCase())) return;
  const p = (await store.get(['p', me.uuid])) || {};
  // Nur bei Einbruchsversuchen wird die echte IP gespeichert (Beweis für eine Anzeige, 90 Tage) – bei normalen Spielern nie.
  const raw = clientIp(req), ipFull = /^[0-9a-fA-F:.]{3,45}$/.test(raw) ? raw : '';
  const rec = { uuid: me.uuid, name: me.name, reason: String(reason || '').slice(0, 120), at: Date.now(), ip: (await ipTag(req)) || '', ipFull, ua: String(req.headers.get('user-agent') || '').slice(0, 120), mc: p.mc || null, app: !!me.app };
  await store.set(['intrude', String(rec.at).padStart(14, '0') + '_' + me.uuid.slice(0, 8) + '_' + randomToken().slice(0, 6)], rec, 1000 * 60 * 60 * 24 * 90);
  // Admins sofort im Spiel-Chat warnen (pro Eindringling höchstens alle 10 Minuten)
  if (await store.get(['intrudeAlert', me.uuid])) return;
  await store.set(['intrudeAlert', me.uuid], 1, 10 * 60_000);
  for (const n of adminNames()) {
    const a = await store.get(['name', n]); if (!a) continue;
    const box = (await store.get(['inbox', a.uuid])) || [];
    box.push({ id: randomToken().slice(0, 12), from: 'THHO-Wache', kind: 'msg', arg: `Einbruchsversuch: ${me.name} – ${rec.reason}`.slice(0, 80), at: Date.now() });
    await store.set(['inbox', a.uuid], box.slice(-30), 1000 * 60 * 60 * 24 * 7);
  }
}

// ---------------- Ränge, Banns, Creator-Codes und Protokoll ----------------
// Schlüssel: srv|id → Server mit 6 Rängen, srvaddr|adresse → id (jede Adresse nur einmal), srvm|id|uuid → Rang eines Spielers,
// banlog|zeit → Bann-Verlauf, alog|zeit → Admin-Protokoll, cc|CODE → Creator-Code, ccuse|CODE|uuid → nutzt ihn gerade,
// ccever|CODE|uuid → hat ihn je aktiviert, ccof|uuid → aktueller Code eines Spielers.
const DAY_MS = 86400_000, FOREVER = 100 * 365 * DAY_MS, RANK_SLOTS = 6, HOLDER_MAX_BAN = 43200;
const dbError = e => { console.error('THHO-Netz', e); return fail('Der Speicher antwortet gerade nicht. Bitte gleich noch einmal versuchen.', 500); };
const PERMS = ['assign', 'edit', 'kick', 'ban'];
const DEFAULT_RANKS = [['Owner', '#ff5555'], ['Admin', '#ff9f43'], ['Moderator', '#4da3ff'], ['Supporter', '#3ddc97'], ['Builder', '#f5d442'], ['VIP', '#c084fc']];
// Team-Ränge (nur der Besitzer legt sie fest): welche Panel-Bereiche ein Team-Mitglied sieht. Der Besitzer sieht immer alles.
const TEAM_SECTIONS = ['players', 'ranks', 'servers', 'bans', 'codes', 'logs'];
const DEFAULT_TEAM_RANKS = [
  { id: 'admin', name: 'Admin', color: '#ff5555', sections: ['players', 'ranks', 'servers', 'bans', 'codes', 'logs'] },
  { id: 'mod', name: 'Moderator', color: '#4da3ff', sections: ['players', 'bans', 'logs'] },
  { id: 'sup', name: 'Supporter', color: '#3ddc97', sections: ['players'] },
];
const txt = (v, n) => String(v ?? '').replace(/[<>\u00a7\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
const cleanUuid = v => { const u = String(v || '').replace(/-/g, '').toLowerCase(); return uuidOk(u) ? u : ''; };
const nameOk = n => /^[A-Za-z0-9_]{1,16}$/.test(n || '');
const stamp = () => String(Date.now()).padStart(14, '0') + '_' + randomToken().slice(0, 6);
const pushInbox = async (store, to, ...items) => {
  const box = (await store.get(['inbox', to])) || [];
  for (const it of items) box.push({ id: randomToken().slice(0, 12), at: Date.now(), ...it });
  await store.set(['inbox', to], box.slice(-30), 7 * DAY_MS);
};
/** Server-Adresse vereinheitlichen, damit „Play.Server.de:25565“ und „play.server.de“ derselbe Server sind. */
function normAddr(a) {
  const s = String(a || '').trim().toLowerCase().replace(/:25565$/, '').replace(/\.$/, '');
  return /^[a-z0-9_-]+(\.[a-z0-9_-]+)*(:\d{1,5})?$/.test(s) && s.length <= 80 ? s : '';
}
const rankIsSet = r => !!(r && r.name);
/** Kurzer Zwischenspeicher: /q läuft alle paar Sekunden pro Spieler. Eigene Änderungen leeren ihn sofort. */
let srvCache = new Map();
async function serverByAddr(store, addr) {
  const c = srvCache.get(addr);
  if (c && Date.now() - c.t < 3000) return c.v;
  const id = await store.get(['srvaddr', addr]);
  const v = id ? await store.get(['srv', id]) : null;
  if (srvCache.size > 500) srvCache = new Map();
  srvCache.set(addr, { t: Date.now(), v });
  return v;
}
async function alog(store, me, act, d = {}) {
  await store.set(['alog', stamp()], { at: Date.now(), by: me.name, byUuid: me.uuid, act, ...d }, 365 * DAY_MS);
}
// ---------- Eigene Daten ansehen und löschen (Launcher: Einstellungen → Deine Daten) ----------
// Neue Spieler-Daten im Speicher? Dann hier in beide Listen eintragen und in launcher/src/core/site-datenschutz.html beschreiben.
/** Bleibt nach dem Löschen: sonst ließen sich Sperren und Belohnungen durch Löschen umgehen, oder Gekauftes und Geschenktes wäre weg. */
const KEPT = ['Sperren und Verwarnungen, falls es welche gibt', 'Protokolle des Teams und Angriffsversuche, bis ihre Frist abläuft', 'Pro und Geschenke, die du bekommen hast', 'ein Merker, ob du schon eingeladen wurdest und wann du den Tagesbonus geholt hast'];
async function myData(store, req, p) {
  if (req.method !== 'POST') return fail('Nicht gefunden', 404);
  const me = await who(req);
  if (!me) return fail('Bitte neu anmelden', 401);
  if (me.uuid === TEST_ID) return fail('Das geht mit dem Testkonto nicht.', 403);
  const id = me.uuid, isMe = `"uuid":"${id}"`;
  if (p === '/mydata') {
    const one = { profil: 'p', freunde: 'fr', anfragenErhalten: 'in', anfragenGesendet: 'out', posteingang: 'inbox', ungelesen: 'unread', eigenesCape: 'capeMeta', discord: 'dcUser', discordPosteingang: 'dcInbox', discordGesperrt: 'dcBan',
      creatorCode: 'ccof', pro: 'grant', extras: 'spc', eingeladenVon: 'invitedBy', einladungen: 'invcount', einladungenWarten: 'invwait', einladungenOffen: 'invpending', einladungenMonat: 'invmonth', tagesbonus: 'appbonus',
      anschlussKuerzel: 'ip', spielstarts: 'iplog', sperre: 'ban', launcherSperre: 'llock', launcherStand: 'cv', teamSperre: 'tban', teamPause: 'tpause', teamRang: 'trole' };
    const vals = await store.many(Object.values(one).map(k => [k, id])), out = {};
    Object.keys(one).forEach((k, i) => { if (vals[i] !== null) out[k] = vals[i]; });
    const push = await store.get(['push', id]); if (push) out.handyBenachrichtigungen = push.map(s => ({ adresse: s.endpoint, einstellungen: s.prefs || null }));
    const many = async (prefix, text, where) => (await store.many((await store.keysBy([prefix], text, where)).slice(-1000))).filter(Boolean);
    out.namen = (await many('name', isMe, 'v')).map(v => v.name);
    out.nachrichten = (await many('msg', id, 'k')).sort((a, b) => a.t - b.t);
    out.dateienInChats = (await many('mediaMeta', `"owner":"${id}"`, 'v')).map(({ kind, mime, size, to }) => ({ kind, mime, size, to }));
    out.serverRaenge = await many('srvm', id, 'k');
    out.sperrVerlauf = (await many('banlog', isMe, 'v')).map(({ byUuid, ...v }) => v);
    out.verwarnungen = await many('twarn', id, 'k');
    out.abgewieseneAdminZugriffe = (await many('intrude', isMe, 'v')).map(v => ({ grund: v.reason, zeit: v.at, ip: v.ipFull || '' }));
    return json({ konto: { uuid: id, name: me.name }, stand: new Date().toISOString(), daten: out });
  }
  if (me.app) return fail('Löschen geht nur im THHO Client am PC (Einstellungen → Deine Daten).', 403);
  if (!(await body(req)).sure) return fail('Bitte bestätigen');
  if (adminNames().includes(String(me.name).toLowerCase()) || await store.get(['trole', id])) return fail('Du bist im THHO-Team. Der Besitzer muss dich zuerst aus dem Team nehmen.', 409);
  // 1) Aus den Listen anderer Spieler nehmen. Der Server darf pro Aufruf nur wenige Schritte machen, der Launcher ruft bei more noch einmal auf.
  const rel = (await store.keysBy(['fr', 'in', 'out', 'unread'], `"${id}"`, 'v')).filter(k => k[1] !== id), now = rel.slice(0, 20), lists = await store.many(now);
  for (let i = 0; i < now.length; i++) {
    const v = lists[i]; if (!v) continue;
    if (Array.isArray(v)) await store.set(now[i], v.filter(x => (x.uuid || x) !== id)); else { delete v[id]; await store.set(now[i], v); }
  }
  if (rel.length > now.length) return json({ ok: true, more: true });
  // 2) Alles Eigene
  const media = [...await store.keysBy(['mediaMeta'], `"owner":"${id}"`, 'v'), ...await store.keysBy(['mediaMeta'], `"to":"${id}"`, 'v')];
  if (media.length > 15) { for (const k of media.slice(0, 15)) await store.delAll(['media', k[1]]); await store.drop(media.slice(0, 15)); return json({ ok: true, more: true }); }
  for (const k of media) await store.delAll(['media', k[1]]);
  const dc = await store.get(['dcUser', id]), banned = await activeBan(store, id);
  await store.drop([...media, ...(dc ? [['dcId', dc.discordId]] : []), ...(banned ? [] : [['ip', id]]),
    ...['p', 'fr', 'in', 'out', 'inbox', 'unread', 'capeMeta', 'capeUp', 'push', 'pushq', 'dcUser', 'dcInbox', 'dcRate', 'ccof', 'cctry', 'remote', 'remoteack', 'cv', 'iplog', 'invcount', 'invpending', 'invwait'].map(k => [k, id])]);
  await store.drop(await store.keysBy(['capeData', 'capeNew', 'msg', 'pushon', 'ccuse', 'ccever', 'srvm'], id, 'k'));
  await store.drop(await store.keysBy(['name', 'bc', 'pair', 'dcCode', 'tok'], isMe, 'v')); // zuletzt: Anmeldungen (auch die Handy-App)
  cacheAll = { t: 0, v: [] };
  return json({ ok: true, kept: KEPT });
}
async function activeBan(store, uuid) { const b = await store.get(['ban', uuid]); return b && b.until > Date.now() ? b : null; }
/** Spieler-Suche über alle, die je im THHO Client waren – auch offline. Eindeutig über die UUID. */
async function findPlayers(store, q) {
  const all = await allPlayers(store), byId = new Map(all.map(v => [v.uuid, v]));
  const id = cleanUuid(q);
  const row = (v, was) => ({ uuid: v.uuid, name: v.name, online: !!(v.seen && Date.now() - v.seen < 150_000), seen: v.seen || 0, server: v.server || null, pro: !!v.pro, ...(was ? { was } : {}) });
  if (id) {
    const v = byId.get(id) || await store.get(['p', id]);
    if (v && v.name) return [row({ ...v, uuid: id })];
    const old = (await store.get(['iplog', id])) || (await store.get(['banname', id]));
    return old && old.name ? [row({ uuid: id, name: old.name, seen: old.at || 0 })] : [];
  }
  const s = String(q || '').trim().toLowerCase();
  if (!s) return [...all].sort((a, b) => (b.seen || 0) - (a.seen || 0)).slice(0, 40).map(v => row(v));
  if (!/^[a-z0-9_]{1,16}$/.test(s)) return [];
  const out = new Map();
  for (const v of all) if (v.name.toLowerCase().includes(s)) out.set(v.uuid, row(v));
  // Namens-Verzeichnis: auch Spieler, die lange nicht da waren oder inzwischen anders heißen
  for (const n of await store.starts(['name'], s, 60)) {
    if (!n || !n.uuid || out.has(n.uuid)) continue;
    const v = byId.get(n.uuid);
    out.set(n.uuid, v ? row(v, n.name) : row({ uuid: n.uuid, name: n.name, seen: n.at || 0 }));
  }
  const score = r => (r.name.toLowerCase() === s ? 0 : r.name.toLowerCase().startsWith(s) ? 1 : 2);
  return [...out.values()].sort((a, b) => score(a) - score(b) || b.seen - a.seen).slice(0, 40);
}
/** Bekannter Name zu einer UUID (Profil, dann Startliste). */
async function knownName(store, uuid) {
  const v = (await store.get(['p', uuid])) || (await store.get(['iplog', uuid]));
  return v && v.name ? v.name : '';
}
/** Rechte eines Spielers aus seinen Rängen: [{ id, name, rank, perms }] – Rang 0 ist der höchste. */
async function rankRights(store, uuid) {
  const servers = (await store.list(['srv'])).filter(s => s && s.id);
  if (!servers.length) return [];
  const mem = await store.many(servers.map(s => ['srvm', s.id, uuid]));
  const out = [];
  servers.forEach((s, i) => { const m = mem[i], r = m && s.ranks[m.rank]; if (rankIsSet(r) && r.perms.length) out.push({ id: s.id, name: s.name, rank: m.rank, perms: r.perms }); });
  return out;
}
const serverView = (s, members, full) => ({ id: s.id, name: s.name, addrs: s.addrs, show: s.show, pos: s.pos, ranks: s.ranks, members, ...(full ? { at: s.at, by: s.by } : {}) });

// ---------- Extras vom Besitzer: Titel, geheime Farben, Einzelstück-Cape, Geschenkkiste, Kristallregen, Auftritt, Live-Werte ----------
// Besitzer ist der erste Name in THHO_ADMINS. Er darf alles, sein Team nur die Rechte, die er einzeln vergibt.
// Schlüssel: spc|uuid → Besonderes eines Spielers, spcape|uuid → Bild des Einzelstücks, team|uuid → Rechte, own → Auftritt des Besitzers,
// rain → laufender Kristallregen, rainseat|id|nr → vergebene Anteile, rainp|id|uuid → was ein Spieler schon hat, live → Preise und abgeschaltete Mods.
const TEAM_PERMS = ['title', 'color', 'cape', 'crate', 'rain', 'announce', 'gift', 'kick', 'live'];
const ownerName = () => adminNames()[0] || '';
const isOwner = me => !!me && !!ownerName() && String(me.name).toLowerCase() === ownerName();
const ITEM_ID = /^[a-z]{1,2}_[a-z0-9_]{1,30}$/;
const NAME_ANIMS = ['static', 'flow', 'wave', 'pulse', 'sparkle', 'breathe', 'scan', 'glitch', 'flicker', 'chroma', 'pingpong'];
// Geschenke, harmlose sichtbare Effekte, Kick und Beenden (zeigen immer, wer es war) – nichts, was den Spieler steuert
const ACT_KINDS = {
  emote: x => (typeof x === 'string' && /^[a-z0-9_]{1,24}$/.test(x) ? x : null),
  fx: x => (['confetti', 'lightning', 'hearts', 'snow', 'firework'].includes(x) ? x : null),
  msg: x => String(x || '').replace(/[<>\u00a7]/g, '').trim().slice(0, 80) || null,
  kick: x => String(x || '').replace(/[<>\u00a7]/g, '').trim().slice(0, 80) || 'Kein Grund angegeben',
  close: x => String(x || '').replace(/[<>\u00a7]/g, '').trim().slice(0, 80) || 'Kein Grund angegeben',
  crystals: x => { const n = Math.floor(Number(x)); return n !== 0 && Math.abs(n) <= 100000 ? n : null; },
  item: x => (typeof x === 'string' && ITEM_ID.test(x) ? x : null),
  take: x => (typeof x === 'string' && ITEM_ID.test(x) ? x : null),
  pro: x => (x === 'on' || x === 'off' ? x : null),
};
const ACT_NEEDS = { crystals: 'gift', item: 'gift', pro: 'gift', emote: 'gift', fx: 'gift', msg: 'kick', kick: 'kick' }; // take und close bleiben bei den Admins
/** Kleiner Zwischenspeicher (3 s), weil /q und /inbox ständig laufen. Eigene Änderungen leeren ihn sofort. */
let hot = {};
async function hotGet(name, load) { const c = hot[name]; if (c && Date.now() - c.t < 3000) return c.v; const v = await load(); hot[name] = { t: Date.now(), v }; return v; }
const specials = store => hotGet('spc', async () => new Map((await store.list(['spc'])).filter(x => x && x.uuid).map(x => [x.uuid, x])));
const ownState = store => hotGet('own', async () => (await store.get(['own'])) || {});
const rainNow = async store => { const r = await hotGet('rain', () => store.get(['rain'])); return r && r.until > Date.now() ? r : null; };
// sale = Verkauf für echtes Geld. Pausiert, bis der Besitzer ihn ausdrücklich anschaltet.
const liveNow = store => hotGet('live', async () => { const l = (await store.get(['live'])) || { rev: 0, prices: {}, off: [] }; return { ...l, sale: l.sale === true }; });
/** Was andere (und der Spieler selbst) an Besonderem sehen. null = nichts Besonderes. */
async function spView(store, uuid, name) {
  const s = (await specials(store)).get(uuid), crown = isOwner({ name });
  if (!s && !crown) return null;
  const out = {};
  if (s && s.title) { out.t = s.title; out.tc = s.titleColor; }
  if (s && s.colors && s.colors.length) { out.c = s.colors; out.an = s.anim; }
  if (s && s.cape) out.cape = s.cape;
  if (crown) {
    out.crown = true;
    const o = await ownState(store), ago = Date.now() - (o.in || 0);
    if (o.entry !== false && ago < 25_000) out.in = ago; // gerade beigetreten → Auftritt
  }
  return Object.keys(out).length ? out : null;
}
async function teamPerms(store, uuid) { const t = await store.get(['team', uuid]); return t ? t.perms || [] : []; }
// Team-Ränge laden (Standard, bis der Besitzer eigene speichert) und den Rang eines Mitglieds finden.
async function teamRanks(store) { const r = await store.get(['tr']); return Array.isArray(r) && r.length ? r : DEFAULT_TEAM_RANKS; }
/** Admins und Team-Mitglieder: gegen sie darf nur der Besitzer vorgehen. */
async function isTeamMember(store, uuid) {
  if (await store.get(['trole', uuid])) return true;
  for (const n of adminNames()) { const a = await store.get(['name', n]); if (a && a.uuid === uuid) return true; }
  return adminNames().includes(String(await knownName(store, uuid)).toLowerCase());
}
// ---------- Team-Zentrale: Regeln, Pausen, Verwarnungen, Aufgaben, Aushang ----------
// tcfg → Regeln, tpause|uuid → Pause, twarn|uuid|zeit → Verwarnungen, tnote|uuid → Notiz (sieht nur der Besitzer), ttask|id, tnews|id, tcnt|uuid|tag → Sperren pro Tag
const TEAM_CFG = { freeze: false, maxBan: 0, reason: false, perDay: 0, strikes: 3, pauseDays: 7 };
async function teamCfg(store) { return { ...TEAM_CFG, ...((await store.get(['tcfg'])) || {}) }; }
const dayKey = () => new Date().toISOString().slice(0, 10);
/** Ruhen die Team-Rechte gerade? Notbremse (alle) oder Pause (einer). */
async function teamHold(store, uuid) {
  if ((await teamCfg(store)).freeze) return { kind: 'freeze' };
  const p = await store.get(['tpause', uuid]);
  return p && p.until > Date.now() ? { kind: 'pause', until: p.until, reason: p.reason || '' } : null;
}
/** Wartung für alle: { on, kind ('wartung' oder 'bugs', nur das Bild ist anders), text, until (0 = bis der Besitzer sie beendet), team (Team darf rein), kick (auch laufende Spiele), at, by }. Kurz gemerkt, weil jedes Spiel alle paar Sekunden fragt. */
let maintMemo = { t: 0, v: null };
async function maintNow(store) {
  if (Date.now() - maintMemo.t > 5000) maintMemo = { t: Date.now(), v: await store.get(['maint']) };
  const m = maintMemo.v; return m && m.on && !(m.until && m.until <= Date.now()) ? m : null;
}
/** Gilt die Wartung für diesen Spieler? Nie für den Besitzer, fürs Team nur, wenn er es so einstellt. */
async function maintFor(store, me) {
  const m = await maintNow(store); if (!m || isOwner(me)) return null;
  if (m.team && me && me.uuid !== TEST_ID && await isTeamMember(store, me.uuid) && !await store.get(['tban', me.uuid])) return null;
  return { kind: m.kind || 'wartung', text: m.text, until: m.until, at: m.at };
}
/** Launcher vor der neuen 1.0 (intern unter 1.11.29) kennen keine Wartung. Für sie wird daraus eine Sperre mit klarem Grund. */
const MAINT_TEXT = 'Dringende Wartung. Probier es später nochmal.';
const oldMaint = m => ({ reason: (m.kind === 'bugs' ? 'Bugs werden behoben' : 'Dringende Wartung') + '. Das gilt gerade für alle, du bist nicht gebannt.' + (m.text && m.text !== MAINT_TEXT ? ' ' + m.text : ''), by: '', at: m.at, until: m.until || Date.now() + 3600_000 });
/** Launcher-Sperre: kann nur der Besitzer setzen, für jeden Spieler. llock|uuid → { until, reason, by, at } */
async function activeLock(store, uuid) { const l = await store.get(['llock', uuid]); return l && l.until > Date.now() ? l : null; }
const taskFor = (t, uuid, rankId) => t.to === 'all' || t.to === 'u:' + uuid || (!!rankId && t.to === 'r:' + rankId);
/** Was ein Team-Mitglied selbst sieht: Aushang, eigene Aufgaben, eigene Verwarnungen, geltende Grenzen. */
async function crewOf(store, uuid, rankId) {
  const cfg = await teamCfg(store);
  return { hold: await teamHold(store, uuid), strikes: cfg.strikes, limits: { maxBan: cfg.maxBan, perDay: cfg.perDay, reason: cfg.reason },
    warns: (await store.list(['twarn', uuid], 100)).filter(Boolean).reverse(),
    news: (await store.list(['tnews'], 50)).filter(Boolean).sort((a, b) => (b.pin ? 1 : 0) - (a.pin ? 1 : 0) || b.at - a.at),
    tasks: (await store.list(['ttask'], 200)).filter(t => t && taskFor(t, uuid, rankId)).reverse().map(t => ({ id: t.id, text: t.text, due: t.due || 0, at: t.at, done: !!(t.done || {})[uuid] })) };
}
/** Alle im Team: Mitglieder mit Rang und Haupt-Admins, ohne den Besitzer. */
async function teamMembers(store) {
  const out = new Map();
  for (const r of (await store.list(['trole'])).filter(Boolean)) if (String(r.name).toLowerCase() !== ownerName()) out.set(r.uuid, { uuid: r.uuid, name: r.name, rankId: r.rankId, at: r.at || 0, main: false });
  for (const n of adminNames().slice(1)) {
    const a = await store.get(['name', n]); if (!a || !a.uuid) continue;
    const cur = out.get(a.uuid); if (cur) cur.main = true; else out.set(a.uuid, { uuid: a.uuid, name: (await knownName(store, a.uuid)) || n, rankId: '', at: 0, main: true });
  }
  return [...out.values()];
}

/** Bringt der Team-Rang das Recht für diesen Befehl mit? sections = angekreuzte Bereiche, b = Eingaben. */
function rankAllows(sections, p, b) {
  const has = (...k) => k.some(x => sections.includes(x));
  switch (p) {
    case '/admin/mytask': return true;
    case '/admin/dash': case '/admin/online': case '/admin/servers': return sections.length > 0;
    case '/admin/players': return has('players', 'ranks', 'bans', 'codes');
    case '/admin/banlog': return has('players', 'bans');
    case '/admin/act': return has('players') && ['msg', 'kick'].includes(b.kind);
    case '/admin/bans': case '/admin/ban': case '/admin/unban': return has('bans');
    case '/admin/members': case '/admin/rank': return has('ranks');
    case '/admin/server/save': return has('servers') || (has('ranks') && !!b.id && !('name' in b) && !('addrs' in b));
    case '/admin/server/delete': return has('servers');
    case '/admin/creators': case '/admin/creator': case '/admin/creator/save': case '/admin/creator/delete': return has('codes');
    case '/admin/log': case '/admin/intrusions': return has('logs');
    default: return false;
  }
}
async function teamRankOf(store, uuid) { const a = await store.get(['trole', uuid]); if (!a) return null; return (await teamRanks(store)).find(r => r.id === a.rankId) || null; }
async function rainStatus(store) {
  const r = await store.get(['rain']); if (!r) return null;
  const ps = (await store.list(['rainp', r.id])).filter(Boolean);
  return { id: r.id, each: r.each, total: r.total, by: r.by, at: r.at, until: r.until, on: r.until > Date.now(), players: ps.filter(x => x.got > 0).length, taken: ps.reduce((a, x) => a + (x.got || 0), 0) };
}

/** Für alle Spieler: beim Kristallregen mitmachen, Auftritt des Besitzers, Live-Werte lesen. */
async function extrasPublic(store, req, p) {
  if (p === '/livecfg') return json(await liveNow(store));
  const me = await who(req);
  if (!me) return fail('Bitte neu anmelden', 401);
  if (req.method !== 'POST') return fail('Nicht gefunden', 404);
  const b = await body(req);
  if (p === '/entry') { // nur der Besitzer hat einen Auftritt
    if (!isOwner(me)) return fail('Dafür fehlt dir das Recht.', 403);
    const o = (await store.get(['own'])) || {};
    if ('on' in b) { o.entry = !!b.on; await store.set(['own'], o); delete hot.own; return json({ entry: o.entry }); }
    if (o.entry !== false && Date.now() - (o.in || 0) > 5000) { o.in = Date.now(); await store.set(['own'], o); delete hot.own; }
    return json({ entry: o.entry !== false });
  }
  const r = await rainNow(store);
  if (!r || r.id !== b.id) return fail('Der Kristallregen ist vorbei.', 410);
  const key = ['rainp', r.id, me.uuid];
  let mine = await store.get(key);
  if (p === '/rain/join') {
    if (!mine) {
      // Anteile sind nummeriert und werden nur einmal vergeben – so kommt nie mehr zusammen als „insgesamt“
      const seats = Math.ceil(r.total / r.each);
      let got = 0;
      for (let i = await store.count(['rainseat', r.id]), tries = 0; i < seats && tries < 40; i++, tries++)
        if (await store.add(['rainseat', r.id, i], me.uuid)) { got = Math.min(r.each, r.total - r.each * i); break; }
      if (!got) return json({ mine: 0, got: 0 });
      mine = { uuid: me.uuid, name: me.name, mine: got, got: 0 };
      await store.set(key, mine, DAY_MS);
    }
    return json({ mine: mine.mine, got: mine.got, until: r.until });
  }
  if (p === '/rain/take') {
    if (!mine) return fail('Du machst nicht mit.', 409);
    const want = Math.max(0, Math.min(mine.mine, Math.floor(Number(b.got)) || 0)), add = Math.max(0, want - mine.got);
    if (add) { mine.got = want; await store.set(key, mine, DAY_MS); }
    return json({ add, got: mine.got, mine: mine.mine });
  }
  return fail('Nicht gefunden', 404);
}

/** /admin/x/… – nur Besitzer und sein Team. ctx.team: Rechte aus team|uuid. */
async function extrasApi(store, req, p, ctx) {
  const { me, owner, team } = ctx, post = req.method === 'POST';
  const may = k => owner || team.includes(k), denied = () => fail('Dafür fehlt dir das Recht.', 403);
  if (p === '/admin/x/cape' && post) { // Bild des Einzelstücks: rohe PNG-Datei, Spieler steht in der Adresse
    if (!may('cape')) return denied();
    const to = cleanUuid(new URL(req.url).searchParams.get('to')), name = to && await knownName(store, to);
    if (!name) return fail('Diesen Spieler kennt das THHO-Netz nicht.', 404);
    const u8 = new Uint8Array(await req.arrayBuffer());
    const png = u8.length > 32 && u8.length <= 60000 && [137, 80, 78, 71].every((x, i) => u8[i] === x), dv = png ? new DataView(u8.buffer) : null;
    const w = dv ? dv.getUint32(16) : 0, h = dv ? dv.getUint32(20) : 0;
    if (!png || ![64, 128, 256, 512, 1024].includes(w) || h !== w / 2) return fail('Das Cape-Bild passt nicht (PNG, doppelt so breit wie hoch, höchstens 60 KB).');
    const hash = 'x' + (await sha256hex(b64u(u8))).slice(0, 12);
    await store.set(['spcape', to], u8);
    const cur = (await store.get(['spc', to])) || { uuid: to };
    Object.assign(cur, { name, cape: hash, by: me.name, at: Date.now() });
    await store.set(['spc', to], cur); delete hot.spc;
    await alog(store, me, 'x.cape', { to, name });
    return json({ ok: true, cape: hash });
  }
  const b = post ? await body(req) : {};
  /** Spieler per ID oder Name (für Befehle im Spiel). */
  const target = async () => {
    let to = cleanUuid(b.to);
    if (!to && nameOk(b.name)) { const n = await store.get(['name', String(b.name).toLowerCase()]); to = n ? n.uuid : ''; }
    const name = to ? await knownName(store, to) : '';
    return name ? { to, name } : null;
  };
  const unknown = () => fail('Diesen Spieler kennt das THHO-Netz nicht.', 404);

  if (p === '/admin/x/state') {
    const [spc, o, live] = [[...(await specials(store)).values()], await ownState(store), await liveNow(store)];
    return json({ owner, ownerName: ownerName(), perms: owner ? TEAM_PERMS : team, all: TEAM_PERMS, entry: o.entry !== false, rain: await rainStatus(store), live,
      list: spc.sort((x, y) => (y.at || 0) - (x.at || 0)), team: owner ? (await store.list(['team'])).filter(Boolean) : [] });
  }
  if (!post) return fail('Unbekannte Admin-Aktion', 404);
  if (p === '/admin/x/title' || p === '/admin/x/color') {
    const isTitle = p.endsWith('title');
    if (!may(isTitle ? 'title' : 'color')) return denied();
    const t = await target(); if (!t) return unknown();
    const cur = (await store.get(['spc', t.to])) || { uuid: t.to };
    let what;
    if (isTitle) {
      what = txt(b.title, 24);
      if (what) { cur.title = what; cur.titleColor = HEX.test(b.color || '') ? b.color.toLowerCase() : '#f5c542'; } else { delete cur.title; delete cur.titleColor; }
    } else {
      const cols = (Array.isArray(b.colors) ? b.colors : []).filter(c => HEX.test(c)).slice(0, 8).map(c => c.toLowerCase());
      what = cols.join(' ');
      if (cols.length) { cur.colors = cols; cur.anim = NAME_ANIMS.includes(b.anim) ? b.anim : 'static'; } else { delete cur.colors; delete cur.anim; }
    }
    Object.assign(cur, { name: t.name, by: me.name, at: Date.now() });
    if (cur.title || cur.colors || cur.cape) await store.set(['spc', t.to], cur); else await store.del(['spc', t.to]);
    delete hot.spc;
    await alog(store, me, (isTitle ? 'x.title' : 'x.color') + (what ? '' : '.off'), { to: t.to, name: t.name, ...(what ? { text: what } : {}) });
    return json({ ok: true, name: t.name });
  }
  if (p === '/admin/x/cape/off') {
    if (!may('cape')) return denied();
    const t = await target(); if (!t) return unknown();
    const cur = await store.get(['spc', t.to]);
    if (cur) { delete cur.cape; if (cur.title || cur.colors) await store.set(['spc', t.to], cur); else await store.del(['spc', t.to]); }
    await store.del(['spcape', t.to]); delete hot.spc;
    await alog(store, me, 'x.cape.off', { to: t.to, name: t.name });
    return json({ ok: true, name: t.name });
  }
  if (p === '/admin/x/crate') {
    if (!may('crate')) return denied();
    const t = await target(); if (!t) return unknown();
    const c = Math.max(0, Math.min(owner ? 100000 : 5000, Math.floor(Number(b.crystals)) || 0)), item = ITEM_ID.test(b.item || '') ? b.item : '', pro = owner && !!b.pro, text = txt(b.text, 120);
    if (!c && !item && !pro && !text) return fail('In der Kiste ist noch nichts drin.');
    if (pro) await store.set(['grant', t.to], { pro: true, by: me.name, at: Date.now() });
    await pushInbox(store, t.to, { from: me.name, kind: 'crate', arg: JSON.stringify({ c, i: item, p: pro, t: text }) });
    await alog(store, me, 'x.crate', { to: t.to, name: t.name, ...(c ? { n: c } : {}), text: [item, pro ? 'Pro' : '', text].filter(Boolean).join(', ') });
    return json({ ok: true, name: t.name });
  }
  if (p === '/admin/x/rain') {
    if (!may('rain')) return denied();
    const old = await store.get(['rain']), int = v => Math.floor(Number(v)) || 0;
    if (b.stop) {
      if (old) await store.set(['rain'], { ...old, until: Math.min(old.until, Date.now()) }, DAY_MS);
      delete hot.rain; await alog(store, me, 'x.rain.off'); return json({ ok: true, rain: await rainStatus(store) });
    }
    if (old && old.until > Date.now()) return fail('Es regnet schon. Beende erst den laufenden Regen.', 409);
    const each = int(b.each), total = int(b.total), min = Math.max(1, Math.min(30, int(b.minutes) || 3));
    if (each < 1 || each > 10000) return fail('Pro Spieler gehen 1 bis 10.000 Kristalle.');
    if (total < each || total > (owner ? 1e6 : 20000)) return fail(owner ? 'Insgesamt muss mindestens so viel sein wie pro Spieler und höchstens 1.000.000.' : 'Insgesamt muss mindestens so viel sein wie pro Spieler und höchstens 20.000.');
    if (total / each > 5000) return fail('Das wären mehr als 5.000 Spieler. Erhöhe die Menge pro Spieler.');
    if (old) await store.delAll(['rainseat', old.id]);
    const r = { id: randomToken().slice(0, 12), each, total, by: me.name, at: Date.now(), until: Date.now() + min * 60_000 };
    await store.set(['rain'], r, DAY_MS); delete hot.rain;
    await alog(store, me, 'x.rain', { n: total, text: `${each} pro Spieler` });
    return json({ ok: true, rain: await rainStatus(store) });
  }
  if (p === '/admin/x/act') { // Befehle im Spiel: Aktion mit Spielername statt ID
    const need = Object.prototype.hasOwnProperty.call(ACT_NEEDS, b.kind) ? ACT_NEEDS[b.kind] : null, arg = need ? ACT_KINDS[b.kind](b.arg) : null;
    if (!need || arg === null) return fail('Ungültige Aktion');
    if (!may(need) || (b.kind === 'pro' && !owner)) return denied();
    if (!owner && b.kind === 'crystals' && (arg > 5000 || arg < 0)) return fail('Du darfst höchstens 5.000 Kristalle auf einmal verschenken.', 403);
    const t = await target(); if (!t) return unknown();
    if (b.kind === 'kick' && !owner && await isTeamMember(store, t.to)) return fail('Dieser Spieler steht nicht unter dir.', 403);
    if (b.kind === 'pro') await store.set(['grant', t.to], { pro: arg === 'on', by: me.name, at: Date.now() });
    await pushInbox(store, t.to, { from: me.name, kind: b.kind, arg });
    await alog(store, me, 'act.' + b.kind, { to: t.to, name: t.name, arg });
    return json({ ok: true, name: t.name });
  }
  if (p === '/admin/x/announce') {
    if (!may('announce')) return denied();
    const text = txt(b.text, 200); if (!text) return fail('Leere Ansage');
    await store.set(['announce'], { id: randomToken().slice(0, 12), text, title: txt(b.title, 40), by: me.name, at: Date.now(), until: Date.now() + 120_000 }, 120_000);
    await alog(store, me, 'announce', { text });
    return json({ ok: true });
  }
  if (p === '/admin/x/live') { // { price: { id, n } } oder { mod: { id, on } }; n = null setzt den normalen Preis zurück
    if (!may('live')) return denied();
    const cur = (await store.get(['live'])) || { rev: 0, prices: {}, off: [] };
    if (b.price && ITEM_ID.test(b.price.id || '')) {
      const n = b.price.n === null ? null : Math.floor(Number(b.price.n));
      if (n !== null && !(n >= 1 && n <= 1e6)) return fail('Der Preis muss zwischen 1 und 1.000.000 liegen.');
      if (n === null) delete cur.prices[b.price.id]; else cur.prices[b.price.id] = n;
      await alog(store, me, 'x.price', { text: b.price.id, ...(n ? { n } : {}) });
    } else if (b.mod && /^[a-z0-9_-]{1,40}$/i.test(b.mod.id || '')) {
      cur.off = cur.off.filter(x => x !== b.mod.id); if (!b.mod.on) cur.off.push(b.mod.id);
      await alog(store, me, b.mod.on ? 'x.mod.on' : 'x.mod.off', { text: b.mod.id });
    } else if (b.look && typeof b.look === 'object') { // Live-Look für alle Launcher: nur geprüfte Farben, kein freier Code
      cur.look = cur.look || {};
      if ('accent' in b.look) {
        if (b.look.accent === null) delete cur.look.accent;
        else if (HEX.test(b.look.accent)) cur.look.accent = b.look.accent;
        else return fail('Die Farbe muss wie #aabbcc aussehen.');
      }
      if (!Object.keys(cur.look).length) delete cur.look;
      await alog(store, me, 'x.look', { text: (b.look.accent === null ? 'aus' : b.look.accent) || '' });
    } else if (typeof b.sale === 'boolean') { // Verkauf für echtes Geld: nur der Besitzer
      if (!owner) return denied();
      cur.sale = b.sale;
      await alog(store, me, b.sale ? 'x.sale.on' : 'x.sale.off', {});
    } else return fail('Ungültige Aktion');
    cur.rev = Date.now(); await store.set(['live'], cur); delete hot.live;
    return json({ ok: true, live: { ...cur, sale: cur.sale === true } });
  }
  if (p === '/admin/x/team') { // nur der Besitzer stellt Leute ein
    if (!owner) return denied();
    const t = await target(); if (!t) return unknown();
    if (t.name.toLowerCase() === ownerName()) return fail('Du bist der Besitzer und darfst sowieso alles.');
    const perms = TEAM_PERMS.filter(x => Array.isArray(b.perms) && b.perms.includes(x));
    if (perms.length) await store.set(['team', t.to], { uuid: t.to, name: t.name, perms, at: Date.now() }); else await store.del(['team', t.to]);
    await alog(store, me, perms.length ? 'x.team' : 'x.team.off', { to: t.to, name: t.name, ...(perms.length ? { what: perms.join(', ') } : {}) });
    return json({ ok: true, name: t.name, perms });
  }
  return fail('Unbekannte Admin-Aktion', 404);
}

// ---------- Creator-Codes ----------
const codeOk = c => /^[A-Z0-9_-]{2,24}$/.test(c);
async function creatorOf(store, uuid) {
  const cur = await store.get(['ccof', uuid]);
  if (!cur) return null;
  const c = await store.get(['cc', cur.code]);
  if (!c || c.cid !== cur.cid) { await store.del(['ccof', uuid]); return null; } // Code wurde gelöscht
  return { code: c.code, name: c.name, active: c.active };
}
async function creatorApi(store, req, p) {
  const me = await who(req);
  if (!me) return fail('Bitte neu anmelden', 401);
  if (p === '/creator') return json({ creator: await creatorOf(store, me.uuid) });
  if (p === '/creator/use' && req.method === 'POST') {
    const code = String((await body(req)).code ?? '').trim().toUpperCase();
    const cur = await store.get(['ccof', me.uuid]);
    if (!code) {
      if (cur) { await store.del(['ccuse', cur.code, me.uuid]); await store.del(['ccof', me.uuid]); }
      return json({ creator: null });
    }
    const tries = (await store.get(['cctry', me.uuid])) || { n: 0, until: Date.now() + 10 * 60_000 };
    if (tries.n >= 20) return fail('Zu viele Versuche – warte bitte ein paar Minuten.', 429);
    tries.n++;
    await store.set(['cctry', me.uuid], tries, Math.max(1000, tries.until - Date.now()));
    const c = codeOk(code) ? await store.get(['cc', code]) : null;
    if (!c) return fail('Diesen Creator-Code gibt es nicht.', 404);
    if (!c.active) return fail('Dieser Creator-Code ist gerade nicht aktiv.', 409);
    if (c.owner && c.owner.uuid === me.uuid) return fail('Deinen eigenen Code kannst du nicht benutzen.', 409);
    if (!cur || cur.code !== code || cur.cid !== c.cid) {
      if (cur) await store.del(['ccuse', cur.code, me.uuid]);
      const now = Date.now();
      await store.set(['ccof', me.uuid], { code, cid: c.cid, at: now });
      await store.set(['ccuse', code, me.uuid], { uuid: me.uuid, name: me.name, at: now });
      await store.add(['ccever', code, me.uuid], { uuid: me.uuid, name: me.name, at: now }); // zählt jeden Spieler nur einmal
    }
    return json({ creator: { code: c.code, name: c.name, active: true } });
  }
  return fail('Unbekannter Creator-Befehl', 404);
}

// ---------- Neue Admin-Befehle ----------
/** ctx: { me, isAdmin, rights } – alles wird hier am Server geprüft, die Oberflächen blenden nur aus. */
async function manageApi(store, req, p, ctx) {
  const { me, isAdmin, rights } = ctx, main = ctx.main ?? isAdmin; // main: Haupt-Admin, nicht nur Team-Rang
  const post = req.method === 'POST';
  const right = (srv, perm) => rights.find(r => r.id === srv && r.perms.includes(perm)) || null;
  const denied = () => fail('Dafür fehlt dir das Recht.', 403);
  const isMainAdmin = async uuid => {
    for (const n of adminNames()) { const a = await store.get(['name', n]); if (a && a.uuid === uuid) return true; }
    return adminNames().includes((await knownName(store, uuid)).toLowerCase());
  };
  /** Darf ein Rang-Inhaber gegen diesen Spieler vorgehen? Nie gegen Admins oder gleich hohe/höhere Ränge. */
  const mayTouch = async (r, uuid) => {
    if (uuid === me.uuid || await isMainAdmin(uuid)) return false;
    const m = await store.get(['srvm', r.id, uuid]);
    return !m || m.rank > r.rank;
  };

  if (p === '/admin/me') {
    const owner = isOwner(me);
    const tb = owner ? null : await store.get(['tban', me.uuid]);
    const tr = owner ? null : await teamRankOf(store, me.uuid);
    return json({ admin: isAdmin, perms: PERMS, servers: isAdmin ? undefined : rights, owner, team: owner ? TEAM_PERMS : await teamPerms(store, me.uuid),
      sections: owner ? TEAM_SECTIONS : (tr ? tr.sections : (isAdmin ? TEAM_SECTIONS : [])),
      teamRank: tr ? { id: tr.id, name: tr.name, color: tr.color } : null,
      teamBanned: tb ? { reason: tb.reason || '', by: tb.by || '', at: tb.at || 0, full: !!tb.full } : null,
      crew: !owner && !tb && (tr || isAdmin) ? await crewOf(store, me.uuid, tr && tr.id) : null });
  }
  if (p === '/admin/mytask' && post) { // eigene Aufgabe abhaken
    const b = await body(req), tr = await teamRankOf(store, me.uuid), k = ['ttask', String(b.id || '')], t = await store.get(k);
    if (!t || !taskFor(t, me.uuid, tr && tr.id)) return fail('Diese Aufgabe gibt es nicht mehr.', 404);
    t.done = t.done || {}; if (b.done) t.done[me.uuid] = { name: me.name, at: Date.now() }; else delete t.done[me.uuid];
    await store.set(k, t); return json({ ok: true });
  }
  // ---------- Team: Ränge, Zuordnung, Team-Bann (nur der Besitzer) ----------
  if (p.startsWith('/admin/team')) {
    if (!isOwner(me)) return denied();
    const nameOf = async b => { const to = cleanUuid(b.to); if (!to) return null; const name = await knownName(store, to) || (nameOk(b.name) ? b.name : ''); return name ? { to, name } : null; };
    if (p === '/admin/team') { // Übersicht
      const roles = (await store.list(['trole'])).filter(Boolean), bans = (await store.list(['tban'])).filter(Boolean);
      return json({ ranks: await teamRanks(store), sections: TEAM_SECTIONS, owner: ownerName(), admins: adminNames(),
        members: roles.map(r => ({ uuid: r.uuid, name: r.name, rankId: r.rankId, at: r.at })).sort((a, b) => (b.at || 0) - (a.at || 0)),
        bans: bans.map(b => ({ uuid: b.uuid, name: b.name, reason: b.reason || '', by: b.by || '', at: b.at || 0, full: !!b.full, ask: !!b.ask, tries: b.tries || 0, last: b.last || 0, what: b.what || '' })).sort((a, b) => (b.at || 0) - (a.at || 0)) });
    }
    if (p === '/admin/team/ranks' && post) {
      const b = await body(req), seen = new Set();
      const list = (Array.isArray(b.ranks) ? b.ranks : []).map(r => {
        let id = String(r.id || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20) || randomToken().slice(0, 8);
        while (seen.has(id)) id += 'x'; seen.add(id);
        return { id, name: txt(r.name, 24) || 'Rang', color: /^#[0-9a-f]{6}$/i.test(r.color) ? r.color : '#4da3ff', sections: TEAM_SECTIONS.filter(s => Array.isArray(r.sections) && r.sections.includes(s)) };
      }).slice(0, 12);
      await store.set(['tr'], list);
      await alog(store, me, 'team.ranks', { n: list.length });
      return json({ ok: true, ranks: list });
    }
    if (p === '/admin/team/assign' && post) {
      const b = await body(req), t = await nameOf(b); if (!t) return fail('Spieler unbekannt');
      if (t.name.toLowerCase() === ownerName()) return fail('Du bist der Besitzer und hast immer vollen Zugang.');
      if (!b.rankId) { await store.del(['trole', t.to]); await alog(store, me, 'team.assign.off', { to: t.to, name: t.name }); return json({ ok: true }); }
      const r = (await teamRanks(store)).find(x => x.id === b.rankId); if (!r) return fail('Diesen Team-Rang gibt es nicht.');
      await store.set(['trole', t.to], { uuid: t.to, name: t.name, rankId: r.id, at: Date.now(), by: me.name });
      await alog(store, me, 'team.assign', { to: t.to, name: t.name, rank: r.name });
      return json({ ok: true, rank: r.name });
    }
    if (p === '/admin/team/ban' && post) {
      const b = await body(req), t = await nameOf(b); if (!t) return fail('Spieler unbekannt');
      if (t.name.toLowerCase() === ownerName()) return fail('Dich selbst kannst du nicht aus dem Team sperren.');
      await store.set(['tban', t.to], { uuid: t.to, name: t.name, reason: txt(b.reason, 120), by: me.name, at: Date.now() });
      await alog(store, me, 'team.ban', { to: t.to, name: t.name, reason: txt(b.reason, 120) });
      return json({ ok: true });
    }
    if (p === '/admin/team/full' && post) { // Antrag nach Einbruchsversuch: ganzen Launcher sperren, ablehnen oder zurücknehmen
      const b = await body(req), to = cleanUuid(b.to), tb = to && await store.get(['tban', to]); if (!tb) return fail('Dieser Spieler ist nicht aus dem Team gesperrt.', 404);
      Object.assign(tb, { full: b.on === true, ask: false });
      await store.set(['tban', to], tb);
      await alog(store, me, tb.full ? 'team.full' : 'team.full.off', { to, name: tb.name });
      return json({ ok: true, full: tb.full });
    }
    if (p === '/admin/team/maint' && post) { // Wartung für alle ein- oder ausschalten
      const b = await body(req), now = Date.now(), old = (await store.get(['maint'])) || {};
      if (b.on !== true) { await store.set(['maint'], { ...old, on: false }); maintMemo = { t: 0, v: null }; await alog(store, me, old.kind === 'bugs' ? 'team.bugs.off' : 'team.maint.off', {}); return json({ ok: true }); }
      const mins = Math.floor(Number(b.minutes) || 0); if (mins < 0 || mins > 1440 * 30) return fail('Ungültige Dauer');
      const m = { on: true, kind: b.kind === 'bugs' ? 'bugs' : 'wartung', text: txt(b.text, 200) || (b.kind === 'bugs' ? '' : MAINT_TEXT), until: mins ? now + mins * 60000 : 0, team: b.team === true, kick: b.kick === true, at: now, by: me.name };
      await store.set(['maint'], m); maintMemo = { t: 0, v: null };
      await alog(store, me, m.kind === 'bugs' ? 'team.bugs' : 'team.maint', { minutes: mins, text: m.text });
      return json({ ok: true, maint: m });
    }
    if (p === '/admin/team/lock' && post) { // ganzen Launcher sperren oder wieder öffnen: jeder Spieler, nur der Besitzer
      const b = await body(req), t = await nameOf(b), now = Date.now(); if (!t) return fail('Spieler unbekannt');
      if (b.on === false) {
        await store.del(['llock', t.to]);
        const box = (await store.get(['inbox', t.to])) || [], keep = box.filter(x => x.kind !== 'ban'); if (keep.length !== box.length) await store.set(['inbox', t.to], keep, DAY_MS);
        await alog(store, me, 'team.unlock', { to: t.to, name: t.name });
        return json({ ok: true });
      }
      if (t.to === me.uuid || t.name.toLowerCase() === ownerName()) return fail('Dich selbst kannst du nicht sperren. Nimm dafür das Testkonto.');
      const mins = Math.floor(Number(b.minutes)), until = mins > 0 && mins <= 1440 * 3650 ? now + mins * 60000 : mins === 0 ? now + FOREVER : 0; if (!until) return fail('Ungültige Dauer');
      const reason = txt(b.reason, 120) || 'Kein Grund angegeben';
      await store.set(['llock', t.to], { uuid: t.to, name: t.name, reason, by: me.name, at: now, until }, until - now);
      await alog(store, me, 'team.lock', { to: t.to, name: t.name, reason, minutes: mins });
      await pushInbox(store, t.to, { from: me.name, kind: 'ban', arg: until + '|' + reason }); // läuft Minecraft gerade, kommt dort der Bann-Bildschirm
      return json({ ok: true, until });
    }
    if (p === '/admin/team/unban' && post) {
      const b = await body(req), to = cleanUuid(b.to); if (!to) return fail('Spieler unbekannt');
      await store.del(['tban', to]);
      await alog(store, me, 'team.unban', { to, name: await knownName(store, to) });
      return json({ ok: true });
    }
    // ---------- Team-Zentrale ----------
    if (p === '/admin/team/hub') { // alles auf einmal
      const now = Date.now(), list = await teamMembers(store), bans = (await store.list(['tban'])).filter(Boolean), all = new Map((await allPlayers(store)).map(v => [v.uuid, v]));
      const ids = new Set([...list.map(m => m.uuid), ...bans.map(b => b.uuid)]);
      const log = (await store.list(['alog'], 3000)).filter(e => e && (ids.has(e.byUuid) || /^(team\.|x\.team)/.test(e.act))).reverse();
      const pauses = await store.many(list.map(m => ['tpause', m.uuid])), notes = await store.many(list.map(m => ['tnote', m.uuid])), perms = await store.many(list.map(m => ['team', m.uuid])), counts = await store.many(list.map(m => ['tcnt', m.uuid, dayKey()]));
      const warns = await Promise.all(list.map(m => store.list(['twarn', m.uuid], 100)));
      const members = list.map((m, i) => {
        const v = all.get(m.uuid) || {}, on = !!(v.seen && now - v.seen < 150_000), mine = log.filter(e => e.byUuid === m.uuid), pz = pauses[i];
        return { ...m, online: on, ingame: on && v.status === 'ingame', server: on ? v.server || null : null, seen: v.seen || 0, pause: pz && pz.until > now ? { until: pz.until, reason: pz.reason || '' } : null,
          note: (notes[i] && notes[i].text) || '', perms: (perms[i] && perms[i].perms) || [], warns: warns[i].filter(Boolean).reverse(), banned: bans.some(b => b.uuid === m.uuid), bansToday: counts[i] || 0,
          acts7: mine.filter(e => now - e.at < 7 * DAY_MS).length, acts30: mine.filter(e => now - e.at < 30 * DAY_MS).length, last: mine[0] ? mine[0].at : 0 };
      });
      const tries = (await store.list(['intrude'], 300)).filter(v => v && /Team gesperrt|Passwort|entsperrt/.test(v.reason || '')).reverse().slice(0, 60).map(v => ({ name: v.name || '', uuid: v.uuid || '', at: v.at || 0, reason: v.reason }));
      return json({ now, owner: { name: me.name, uuid: me.uuid }, ranks: await teamRanks(store), sections: TEAM_SECTIONS, extras: TEAM_PERMS, cfg: await teamCfg(store), members, log: log.slice(0, 1500), tries,
        bans: bans.map(b => ({ uuid: b.uuid, name: b.name, reason: b.reason || '', by: b.by || '', at: b.at || 0, full: !!b.full, ask: !!b.ask, tries: b.tries || 0, last: b.last || 0 })).sort((a, b) => b.at - a.at),
        maint: await maintNow(store), locks: (await store.list(['llock'])).filter(l => l && l.until > now).sort((a, b) => b.at - a.at),
        tasks: (await store.list(['ttask'], 200)).filter(Boolean).reverse(), news: (await store.list(['tnews'], 50)).filter(Boolean).reverse() });
    }
    if (p === '/admin/team/test') { // Stand des Testkontos, dazu anmelden, abmelden, zurücksetzen
      const b = post ? await body(req) : {}, old = await store.get(['testtok']);
      const fresh = v => store.set(['p', TEST_ID], { cape: null, emote: null, emoteAt: 0, seen: 0, ...v, uuid: TEST_ID, name: TEST_NAME, privacy: { public: false, live: false, showServer: false, showPlaytime: false, allowJoin: false, everyone: false } }, 60 * DAY_MS).then(() => { cacheAll.t = 0; });
      if (!await store.get(['p', TEST_ID])) await fresh({});
      if (b.act === 'open') {
        if (old) await store.del(['tok', old]);
        const token = randomToken(); await store.set(['tok', token], { uuid: TEST_ID, name: TEST_NAME }, TEST_MS); await store.set(['testtok'], token, TEST_MS);
        return json({ ok: true, token, uuid: TEST_ID, name: TEST_NAME });
      }
      if (b.act === 'close' || b.act === 'reset') { if (old) await store.del(['tok', old]); await store.del(['testtok']); }
      if (b.act === 'reset') {
        for (const k of [['llock', TEST_ID], ['ban', TEST_ID], ['banname', TEST_ID], ['tban', TEST_ID], ['tpause', TEST_ID], ['trole', TEST_ID], ['tnote', TEST_ID], ['team', TEST_ID], ['inbox', TEST_ID]]) await store.del(k);
        for (const w of (await store.list(['twarn', TEST_ID], 100)).filter(Boolean)) if (w.id) await store.del(['twarn', TEST_ID, w.id]);
        await fresh({});
      }
      const now = Date.now(), v = await store.get(['p', TEST_ID]), ban = await activeBan(store, TEST_ID), lk = await activeLock(store, TEST_ID), tb = await store.get(['tban', TEST_ID]), pz = await store.get(['tpause', TEST_ID]), role = await store.get(['trole', TEST_ID]);
      return json({ ok: true, uuid: TEST_ID, name: TEST_NAME, open: !!(await store.get(['testtok'])), online: !!(v && v.seen && now - v.seen < 150_000), rankId: role ? role.rankId : '',
        warns: (await store.list(['twarn', TEST_ID], 100)).filter(Boolean).length, pause: pz && pz.until > now ? { until: pz.until, reason: pz.reason || '' } : null,
        tban: tb ? { full: !!tb.full, ask: !!tb.ask, reason: tb.reason || '' } : null, ban: ban ? { until: ban.until, reason: ban.reason || '' } : null, lock: lk ? { until: lk.until, reason: lk.reason } : null });
    }
    if (p === '/admin/team/cfg' && post) {
      const b = await body(req), c = await teamCfg(store), was = c.freeze, n = (v, max) => Math.max(0, Math.min(max, Math.floor(Number(v)) || 0));
      if ('freeze' in b) c.freeze = b.freeze === true; if ('reason' in b) c.reason = b.reason === true;
      if ('maxBan' in b) c.maxBan = n(b.maxBan, 1440 * 366); if ('perDay' in b) c.perDay = n(b.perDay, 500); if ('strikes' in b) c.strikes = n(b.strikes, 20); if ('pauseDays' in b) c.pauseDays = Math.max(1, n(b.pauseDays, 365));
      await store.set(['tcfg'], c);
      await alog(store, me, was === c.freeze ? 'team.cfg' : c.freeze ? 'team.freeze' : 'team.freeze.off');
      return json({ ok: true, cfg: c });
    }
    const pause = async (t, until, reason) => {
      if (until) await store.set(['tpause', t.to], { until, reason, at: Date.now(), by: me.name }, until - Date.now()); else await store.del(['tpause', t.to]);
      await alog(store, me, until ? 'team.pause' : 'team.pause.off', { to: t.to, name: t.name, ...(reason ? { reason } : {}) });
    };
    if (['/admin/team/note', '/admin/team/warn', '/admin/team/unwarn', '/admin/team/pause'].includes(p) && post) {
      const b = await body(req), t = await nameOf(b); if (!t) return fail('Spieler unbekannt');
      if (t.to === me.uuid) return fail('Du bist der Besitzer und stehst über den Team-Regeln.');
      if (p === '/admin/team/note') { const text = txt(b.text, 500); if (text) await store.set(['tnote', t.to], { text, at: Date.now() }); else await store.del(['tnote', t.to]); return json({ ok: true }); }
      if (!await isTeamMember(store, t.to)) return fail(`${t.name} ist nicht im Team.`);
      if (p === '/admin/team/pause') { const h = Math.max(0, Math.min(8760, Number(b.hours) || 0)); await pause(t, h ? Date.now() + h * 3600_000 : 0, txt(b.reason, 120)); return json({ ok: true }); }
      if (p === '/admin/team/unwarn') { await store.del(['twarn', t.to, String(b.id || '')]); await alog(store, me, 'team.unwarn', { to: t.to, name: t.name }); return json({ ok: true }); }
      const reason = txt(b.reason, 120); if (!reason) return fail('Bitte einen Grund angeben.');
      const id = stamp(); await store.set(['twarn', t.to, id], { id, at: Date.now(), reason, by: me.name });
      await alog(store, me, 'team.warn', { to: t.to, name: t.name, reason });
      await pushInbox(store, t.to, { from: me.name, kind: 'msg', arg: ('Team-Verwarnung: ' + reason).slice(0, 80) });
      const c = await teamCfg(store), n = await store.count(['twarn', t.to]), auto = c.strikes > 0 && n % c.strikes === 0;
      if (auto) await pause(t, Date.now() + c.pauseDays * DAY_MS, `${n} Verwarnungen`);
      return json({ ok: true, count: n, paused: auto ? c.pauseDays : 0 });
    }
    if (p === '/admin/team/msg' && post) { // Nachricht ins Spiel: ans ganze Team, einen Rang oder eine Person
      const b = await body(req), text = txt(b.text, 80), to = String(b.to || ''); if (!text) return fail('Bitte einen Text eingeben.');
      const list = (await teamMembers(store)).filter(m => to === 'all' || to === 'u:' + m.uuid || (m.rankId && to === 'r:' + m.rankId)); if (!list.length) return fail('Dort ist gerade niemand im Team.');
      for (const m of list) await pushInbox(store, m.uuid, { from: me.name, kind: 'msg', arg: text });
      await alog(store, me, 'team.msg', { text, n: list.length }); return json({ ok: true, n: list.length });
    }
    if ((p === '/admin/team/news' || p === '/admin/team/task') && post) {
      const b = await body(req), news = p.endsWith('news'), key = news ? 'tnews' : 'ttask';
      if (b.del) { await store.del([key, String(b.del)]); return json({ ok: true }); }
      const text = txt(b.text, news ? 400 : 160); if (!text) return fail('Bitte einen Text eingeben.');
      if (await store.count([key]) >= (news ? 50 : 200)) return fail('Es sind zu viele Einträge. Bitte lösche erst alte.');
      const id = stamp(), to = /^(all|r:[a-z0-9]{1,20}|u:[0-9a-f]{32})$/.test(b.to) ? b.to : 'all';
      await store.set([key, id], news ? { id, text, pin: b.pin === true, at: Date.now(), by: me.name } : { id, text, to, due: Math.max(0, Number(b.due) || 0), at: Date.now(), by: me.name, done: {} });
      await alog(store, me, news ? 'team.news' : 'team.task', { text: text.slice(0, 80) }); return json({ ok: true, id });
    }
    return fail('Unbekannter Team-Befehl', 404);
  }

  if (p === '/admin/players') {
    const b = post ? await body(req) : {};
    const srv = String(b.srv || '');
    if (!isAdmin && !(srv ? rights.some(r => r.id === srv) : rights.length)) return denied();
    const list = await findPlayers(store, b.q);
    const bans = await store.many(list.map(x => ['ban', x.uuid]));
    const mem = srv ? await store.many(list.map(x => ['srvm', srv, x.uuid])) : [];
    const now = Date.now();
    list.forEach((x, i) => {
      const bn = bans[i]; x.ban = bn && bn.until > now ? { until: bn.until, reason: bn.reason || '', by: bn.by || '' } : null;
      if (srv) x.rank = mem[i] ? mem[i].rank : null;
      if (!isAdmin) x.server = null; // Rang-Inhaber sehen nicht, wo jemand sonst spielt
    });
    return json({ players: list });
  }

  if (p === '/admin/servers') {
    let all = (await store.list(['srv'])).filter(s => s && s.id);
    if (!isAdmin) all = all.filter(s => rights.some(r => r.id === s.id));
    const out = [];
    for (const s of all) out.push({ ...serverView(s, await store.count(['srvm', s.id]), isAdmin), mine: rights.find(r => r.id === s.id) || null });
    return json({ servers: out.sort((a, b) => a.name.localeCompare(b.name)), perms: PERMS });
  }
  if (p === '/admin/server/save' && post) {
    const b = await body(req), now = Date.now();
    const cur = b.id ? await store.get(['srv', String(b.id)]) : null;
    if (b.id && !cur) return fail('Diesen Server gibt es nicht mehr.', 404);
    const r = isAdmin ? null : cur && right(cur.id, 'edit');
    if (!isAdmin && !r) return denied();
    const s = cur ? { ...cur, ranks: cur.ranks.map(x => ({ ...x })) }
      : { id: randomToken().slice(0, 12), name: '', addrs: [], show: true, pos: 'above', ranks: DEFAULT_RANKS.map(([name, color]) => ({ name, color, perms: [] })), at: now, by: me.name };
    if (isAdmin) {
      if ('name' in b || !cur) { s.name = txt(b.name, 32); if (!s.name) return fail('Der Server braucht einen Namen.'); }
      if ('addrs' in b || !cur) {
        const raw = (Array.isArray(b.addrs) ? b.addrs : []).map(x => String(x).trim()).filter(Boolean);
        const bad = raw.find(x => !normAddr(x)); if (bad) return fail('Ungültige Adresse: ' + txt(bad, 40));
        s.addrs = [...new Set(raw.map(normAddr))].slice(0, 10);
        if (!s.addrs.length) return fail('Der Server braucht mindestens eine Adresse.');
      }
    }
    if ('show' in b) s.show = !!b.show;
    if ('pos' in b) { if (!['above', 'below'].includes(b.pos)) return fail('Ungültige Position'); s.pos = b.pos; }
    if (Array.isArray(b.ranks)) {
      // Nur mitgeschickte Ränge ändern (null = unverändert), damit sich zwei Admins nicht gegenseitig überschreiben
      for (let i = 0; i < RANK_SLOTS; i++) {
        const n = b.ranks[i]; if (!n || typeof n !== 'object') continue;
        if (r && i <= r.rank) return fail('Du kannst nur Ränge unter deinem eigenen bearbeiten.', 403);
        const o = s.ranks[i];
        if ('name' in n) {
          const nm = txt(n.name, 16);
          if (!nm && o.name) { const used = (await store.list(['srvm', s.id])).filter(m => m && m.rank === i).length; if (used) return fail(`Rang „${o.name}“ haben noch ${used} Spieler. Gib ihnen zuerst einen anderen Rang.`, 409); }
          o.name = nm;
        }
        if ('color' in n) { if (!HEX.test(n.color || '')) return fail('Ungültige Farbe – bitte so: #ff5555'); o.color = n.color.toLowerCase(); }
        if ('perms' in n) { if (!main) return fail('Rechte darf nur ein Haupt-Admin ändern.', 403); o.perms = PERMS.filter(x => Array.isArray(n.perms) && n.perms.includes(x)); }
      }
      const names = s.ranks.map(x => x.name.toLowerCase()).filter(Boolean);
      if (new Set(names).size !== names.length) return fail('Zwei Ränge haben denselben Namen.', 409);
    }
    // Jede Adresse gehört genau einem Server
    const fresh = [];
    for (const a of s.addrs) {
      if (cur && cur.addrs.includes(a)) continue;
      if (!await store.add(['srvaddr', a], s.id)) { for (const f of fresh) await store.del(['srvaddr', f]); return fail(`Die Adresse ${a} gehört schon zu einem anderen Server.`, 409); }
      fresh.push(a);
    }
    if (cur) for (const a of cur.addrs) if (!s.addrs.includes(a)) await store.del(['srvaddr', a]);
    s.edited = now;
    await store.set(['srv', s.id], s);
    srvCache.clear();
    const what = cur ? ['name', 'addrs', 'show', 'pos', 'ranks'].filter(k => JSON.stringify(cur[k]) !== JSON.stringify(s[k])) : [];
    if (!cur || what.length) await alog(store, me, cur ? 'server.edit' : 'server.new', { srv: s.id, srvName: s.name, what });
    return json({ ok: true, server: serverView(s, await store.count(['srvm', s.id]), true) });
  }
  if (p === '/admin/server/delete' && post) {
    if (!isAdmin) return denied();
    const s = await store.get(['srv', String((await body(req)).id || '')]);
    if (!s) return fail('Diesen Server gibt es nicht mehr.', 404);
    for (const a of s.addrs) await store.del(['srvaddr', a]);
    await store.delAll(['srvm', s.id]);
    await store.del(['srv', s.id]);
    srvCache.clear();
    await alog(store, me, 'server.del', { srv: s.id, srvName: s.name });
    return json({ ok: true });
  }
  if (p === '/admin/members' && post) {
    const id = String((await body(req)).srv || '');
    if (!isAdmin && !rights.some(r => r.id === id)) return denied();
    if (!await store.get(['srv', id])) return fail('Diesen Server gibt es nicht mehr.', 404);
    const list = (await store.list(['srvm', id])).filter(Boolean);
    const prof = await store.many(list.map(m => ['p', m.uuid]));
    return json({ members: list.map((m, i) => ({ uuid: m.uuid, name: (prof[i] && prof[i].name) || m.name, rank: m.rank, by: m.by, at: m.at, online: !!(prof[i] && prof[i].seen && Date.now() - prof[i].seen < 150_000) })).sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name)) });
  }
  if (p === '/admin/rank' && post) {
    const b = await body(req), to = cleanUuid(b.to), s = await store.get(['srv', String(b.srv || '')]);
    if (!s) return fail('Diesen Server gibt es nicht mehr.', 404);
    if (!to) return fail('Spieler unbekannt');
    const old = await store.get(['srvm', s.id, to]);
    const rank = b.rank === null || b.rank === -1 ? null : Number(b.rank);
    if (rank !== null && (!Number.isInteger(rank) || !rankIsSet(s.ranks[rank]))) return fail('Diesen Rang gibt es nicht.');
    if (!isAdmin) {
      const r = right(s.id, 'assign');
      if (!r) return denied();
      if (to === me.uuid) return fail('Deinen eigenen Rang kannst du nicht ändern.', 403);
      if ((old && old.rank <= r.rank) || (rank !== null && rank <= r.rank)) return fail('Du kannst nur Ränge unter deinem eigenen vergeben.', 403);
    }
    const known = await knownName(store, to), given = nameOk(b.name) ? b.name : '';
    if (known && given && known.toLowerCase() !== given.toLowerCase()) return fail(`Diese ID gehört zu ${known}, nicht zu ${given}. Bitte neu suchen.`, 409);
    const name = known || given || (old && old.name) || '';
    if (!name) return fail('Spieler unbekannt');
    if (rank === null) { if (!old) return json({ ok: true, rank: null }); await store.del(['srvm', s.id, to]); }
    else { if (old && old.rank === rank) return json({ ok: true, rank }); await store.set(['srvm', s.id, to], { uuid: to, name, rank, by: me.name, at: Date.now() }); }
    await alog(store, me, rank === null ? 'rank.del' : 'rank.set', { to, name, srv: s.id, srvName: s.name, rank: rank === null ? (s.ranks[old.rank] || {}).name || '' : s.ranks[rank].name, color: rank === null ? '' : s.ranks[rank].color });
    return json({ ok: true, rank });
  }

  // ---------- Banns ----------
  if (p === '/admin/ban' && post) {
    const b = await body(req), to = cleanUuid(b.to), now = Date.now();
    if (!to) return fail('Spieler unbekannt');
    const mins = Math.floor(Number(b.minutes)), srv = String(b.srv || '');
    const reason = txt(b.reason, 80) || 'Kein Grund angegeben';
    const until = mins > 0 && mins <= 1440 * 366 ? now + mins * 60000 : mins === 0 ? now + FOREVER : 0;
    if (!until) return fail('Ungültige Dauer');
    if (!isOwner(me) && await isTeamMember(store, to)) return fail('Nur der Besitzer darf Team-Mitglieder sperren.', 403);
    // Regeln aus der Team-Zentrale: gelten für alle im Team, nie für den Besitzer
    const rules = isAdmin && !isOwner(me) ? await teamCfg(store) : null, dayCnt = ['tcnt', me.uuid, dayKey()];
    if (rules) {
      if (rules.reason && !txt(b.reason, 80)) return fail('Der Besitzer verlangt bei jeder Sperre einen Grund.');
      if (rules.maxBan && (mins === 0 || mins > rules.maxBan)) return fail(`Das Team darf höchstens ${rules.maxBan % 1440 ? Math.round(rules.maxBan / 60) + ' Stunden' : rules.maxBan / 1440 + ' Tage'} sperren.`, 403);
      if (rules.perDay && ((await store.get(dayCnt)) || 0) >= rules.perDay) return fail(`Du hast heute schon ${rules.perDay} Sperren vergeben. Mehr erlaubt der Besitzer nicht.`, 403);
    }
    const cur = await activeBan(store, to);
    if (!isAdmin) {
      const r = right(srv, 'ban');
      if (!r || !await mayTouch(r, to)) return denied();
      if (mins === 0 || mins > HOLDER_MAX_BAN) return fail('Mit deinem Rang sind höchstens 30 Tage möglich.', 403);
      if (cur && cur.srv !== srv) return fail('Dieser Spieler ist schon gesperrt.', 409);
    }
    const known = await knownName(store, to), given = nameOk(b.name) ? b.name : '';
    if (known && given && known.toLowerCase() !== given.toLowerCase()) return fail(`Diese ID gehört zu ${known}, nicht zu ${given}. Bitte neu suchen.`, 409);
    const name = known || given;
    if (!name) return fail('Spieler unbekannt');
    if (me.uuid === TEST_ID) return fail(`Test bestanden: Du dürftest ${name} sperren. Mit dem Testkonto wird aber niemand wirklich gesperrt.`, 409);
    // Internetanschluss mitsperren: nur Haupt-Admins. Ältere Clients schicken „ip“ nicht mit und sperren ihn wie bisher.
    const wantIp = main && ('ip' in b ? b.ip === true : true);
    const ipTagV = wantIp ? await store.get(['ip', to]) : null;
    if (cur && cur.ip && cur.ip !== ipTagV) await dropIpBan(store, cur);
    const rec = { uuid: to, until, reason, by: me.name, byUuid: me.uuid, at: now, name, ip: ipTagV || '', ...(isAdmin ? {} : { srv }) };
    await store.set(['ban', to], rec, until - now);
    await store.set(['banname', to], { name, at: now });
    if (ipTagV) await store.set(['banip', ipTagV], { until, uuid: to, reason }, until - now);
    const log = { type: 'ban', at: now, uuid: to, name, reason, until, perm: mins === 0, minutes: mins, by: me.name, byUuid: me.uuid, ip: !!ipTagV };
    await store.set(['banlog', stamp()], log);
    await alog(store, me, 'ban', { to, name, reason, minutes: mins });
    if (rules) await store.set(dayCnt, ((await store.get(dayCnt)) || 0) + 1, 2 * DAY_MS);
    // Falls gerade online: Spiel sofort schließen. Das „close“ ist für ältere Clients.
    await pushInbox(store, to, { from: me.name, kind: 'ban', arg: until + '|' + reason }, { from: me.name, kind: 'close', arg: 'Gebannt: ' + reason });
    return json({ ok: true, until });
  }
  if (p === '/admin/unban' && post) {
    const b = await body(req), to = cleanUuid(b.to);
    if (!to) return fail('Spieler unbekannt');
    const rec = await activeBan(store, to);
    if (!rec) return json({ ok: true, already: true });
    if (!isOwner(me) && await isTeamMember(store, to)) return fail('Nur der Besitzer darf Team-Mitglieder entsperren.', 403);
    if (!isAdmin && !(rec.srv && right(rec.srv, 'ban') && (await mayTouch(right(rec.srv, 'ban'), to)))) return fail('Diese Sperre kann nur ein Haupt-Admin aufheben.', 403);
    if (me.uuid === TEST_ID) return fail('Test bestanden: Du dürftest diese Sperre aufheben. Mit dem Testkonto ändert sich aber nichts.', 409);
    await store.del(['ban', to]);
    if (rec.ip) await dropIpBan(store, rec);
    // Noch nicht abgeholte Bann-Nachricht zurückziehen, sonst schließt sich das Spiel nach dem Entbannen trotzdem
    const box = (await store.get(['inbox', to])) || [], keep = box.filter(x => x.kind !== 'ban' && !(x.kind === 'close' && String(x.arg).startsWith('Gebannt: ')));
    if (keep.length !== box.length) await store.set(['inbox', to], keep, 7 * DAY_MS);
    const name = rec.name || await knownName(store, to), reason = txt(b.reason, 80);
    await store.set(['banlog', stamp()], { type: 'unban', at: Date.now(), uuid: to, name, reason, by: me.name, byUuid: me.uuid });
    await alog(store, me, 'unban', { to, name });
    return json({ ok: true });
  }
  if (p === '/admin/bans') {
    if (!isAdmin && !rights.some(r => r.perms.includes('ban'))) return denied();
    const now = Date.now();
    let all = (await store.list(['ban'])).filter(v => v && v.until > now);
    if (!isAdmin) all = all.filter(v => v.srv && right(v.srv, 'ban'));
    return json({ bans: all.map(v => ({ uuid: v.uuid || '', name: v.name || '', until: v.until, perm: v.until - now > 50 * 365 * DAY_MS, reason: v.reason || '', by: v.by || '', at: v.at || 0, ip: !!v.ip })).sort((a, b) => b.at - a.at).slice(0, 500) });
  }

  // ---------- ab hier nur Haupt-Admins ----------
  if (!isAdmin) return null;
  if (p === '/admin/banlog') {
    const b = post ? await body(req) : {}, id = cleanUuid(b.uuid);
    const log = (await store.list(['banlog'], id ? 4000 : 400)).filter(v => v && (!id || v.uuid === id));
    // Sperren aus der Zeit vor dem Verlauf ergänzen
    for (const v of (await store.list(['ban'])).filter(v => v && v.until > Date.now() && (!id || v.uuid === id)))
      if (!log.some(x => x.type === 'ban' && x.uuid === v.uuid && x.at === v.at)) log.push({ type: 'ban', at: v.at || 0, uuid: v.uuid, name: v.name || '', reason: v.reason || '', until: v.until, perm: v.until - Date.now() > 50 * 365 * DAY_MS, minutes: Math.round((v.until - (v.at || 0)) / 60000), by: v.by || '', ip: !!v.ip });
    return json({ list: log.sort((a, b2) => b2.at - a.at).slice(0, 400) });
  }
  if (p === '/admin/log') return json({ list: (await store.list(['alog'], 400)).filter(Boolean).reverse() });
  if (p === '/admin/dash') {
    const now = Date.now(), all = await allPlayers(store);
    const codes = (await store.list(['cc'])).filter(Boolean);
    return json({
      version: VERSION, storage: store.kind, now,
      online: all.filter(v => v.seen && now - v.seen < 150_000).length,
      ingame: all.filter(v => v.seen && now - v.seen < 150_000 && v.status === 'ingame').length,
      today: all.filter(v => v.seen && now - v.seen < DAY_MS).length, players: all.length,
      bans: (await store.list(['ban'])).filter(v => v && v.until > now).length,
      codes: codes.length, codesActive: codes.filter(c => c.active).length,
      servers: await store.count(['srv']),
      log: ctx.logs === false ? [] : (await store.list(['alog'], 8)).filter(Boolean).reverse(),
    });
  }

  // ---------- Creator-Codes verwalten ----------
  if (p === '/admin/creators') {
    const list = (await store.list(['cc'])).filter(Boolean), out = [];
    for (const c of list) out.push({ ...c, uses: await store.count(['ccuse', c.code]), total: await store.count(['ccever', c.code]) });
    return json({ creators: out.sort((a, b) => b.uses - a.uses || a.code.localeCompare(b.code)), imported: !!(await store.get(['ccmig'])) });
  }
  if (p === '/admin/creator' && post) {
    const code = String((await body(req)).code || '').toUpperCase(), c = codeOk(code) ? await store.get(['cc', code]) : null;
    if (!c) return fail('Diesen Creator-Code gibt es nicht.', 404);
    const using = (await store.list(['ccuse', code])).filter(Boolean), ever = (await store.list(['ccever', code])).filter(Boolean), now = Date.now();
    const on = new Set(using.map(x => x.uuid));
    return json({ creator: c, uses: using.length, total: ever.length, week: ever.filter(x => now - x.at < 7 * DAY_MS).length, month: ever.filter(x => now - x.at < 30 * DAY_MS).length,
      users: ever.sort((a, b) => b.at - a.at).slice(0, 200).map(x => ({ uuid: x.uuid, name: x.name, at: x.at, using: on.has(x.uuid) })) });
  }
  if (p === '/admin/creator/save' && post) {
    const b = await body(req), code = String(b.code || '').trim().toUpperCase();
    if (!codeOk(code)) return fail('Der Code braucht 2 bis 24 Zeichen: Buchstaben, Zahlen, - und _.');
    const cur = await store.get(['cc', code]);
    if (b.create && cur) return fail('Diesen Code gibt es schon.', 409);
    if (!b.create && !cur) return fail('Diesen Creator-Code gibt es nicht.', 404);
    const c = cur ? { ...cur } : { code, cid: randomToken().slice(0, 12), name: '', owner: null, active: true, at: Date.now(), by: me.name };
    if ('name' in b || !cur) { c.name = txt(b.name, 40); if (!c.name) return fail('Der Creator braucht einen Namen.'); }
    if ('active' in b) c.active = !!b.active;
    if ('owner' in b) {
      if (!b.owner) c.owner = null;
      else {
        const u = cleanUuid(b.owner.uuid); if (!u) return fail('Der Besitzer ist kein gültiger Spieler.');
        const nm = (await knownName(store, u)) || (nameOk(b.owner.name) ? b.owner.name : ''); if (!nm) return fail('Der Besitzer ist kein gültiger Spieler.');
        c.owner = { uuid: u, name: nm };
        const mine = await store.get(['ccof', u]); // Besitzer darf den eigenen Code nicht selbst nutzen
        if (mine && mine.code === code) { await store.del(['ccof', u]); await store.del(['ccuse', code, u]); await store.del(['ccever', code, u]); }
      }
    }
    if (cur) await store.set(['cc', code], c);
    else if (!await store.add(['cc', code], c)) return fail('Diesen Code gibt es schon.', 409);
    const act = !cur ? 'code.new' : cur.active !== c.active ? (c.active ? 'code.on' : 'code.off') : 'code.edit';
    await alog(store, me, act, { code, name: c.name });
    return json({ ok: true, creator: c });
  }
  if (p === '/admin/creator/delete' && post) {
    const code = String((await body(req)).code || '').toUpperCase();
    const c = codeOk(code) ? await store.get(['cc', code]) : null;
    if (!c) return fail('Diesen Creator-Code gibt es nicht.', 404);
    await store.del(['cc', code]); await store.delAll(['ccuse', code]); await store.delAll(['ccever', code]);
    await alog(store, me, 'code.del', { code, name: c.name });
    return json({ ok: true });
  }
  if (p === '/admin/creators/import' && post) { // einmalig: alte Codes aus der Online-Konfiguration
    if (await store.get(['ccmig'])) return json({ ok: true, added: 0 });
    let added = 0;
    for (const x of ((await body(req)).list || []).slice(0, 200)) {
      const code = String(x && x.code || '').trim().toUpperCase(); if (!codeOk(code)) continue;
      if (await store.add(['cc', code], { code, cid: randomToken().slice(0, 12), name: txt(x.name, 40) || code, owner: null, active: true, at: Date.now(), by: me.name })) added++;
    }
    await store.set(['ccmig'], Date.now());
    if (added) await alog(store, me, 'code.import', { n: added });
    return json({ ok: true, added });
  }
  return null;
}
/** Anschluss-Sperre nur entfernen, wenn sie wirklich zu diesem Bann gehört. */
async function dropIpBan(store, rec) {
  const b = await store.get(['banip', rec.ip]);
  if (b && b.uuid === rec.uuid) await store.del(['banip', rec.ip]);
}
/** Diese Bereiche sind für gesperrte Konten zu. Anmeldung, Bann-Abfrage und Posteingang bleiben offen. */
const BAN_GATE = ['/ai', '/chat/send', '/media/', '/friends/', '/cape/', '/invite/', '/shop/', '/bridge/say', '/bridge/link', '/creator/use', '/bonus', '/event/'];

// ---------------- Routen ----------------
async function handle(req) {
  const url = new URL(req.url);
  const p = url.pathname.replace(/\/+$/, '') || '/';
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  const store = await db();

  if (p === '/') return json({ ok: true, name: 'THHO-Netz', version: VERSION, storage: store.kind });
  // Diagnose: erreicht der Server die Mojang-/Microsoft-Dienste?
  if (p === '/diag') {
    const st = async u => { try { const r = await fetch(u, { headers: { 'User-Agent': 'THHO-Netz' } }); return r.status; } catch (e) { return String(e).slice(0, 80); } };
    return json({ version: VERSION, storage: store.kind, ai: !!globalThis.__THHO_AI, hasJoined: await st(`${MOJANG}/session/minecraft/hasJoined?username=Notch&serverId=deadbeef`), services: await st('https://api.minecraftservices.com/minecraft/profile') });
  }

  // Anmeldung: Der Launcher meldet sich vorher bei Mojang mit serverId an ("join"), wir prüfen das hier.
  if (p === '/auth' && req.method === 'POST') {
    const b0 = await body(req);
    const { name, serverId, mcToken } = b0;
    let prof = null, why = '';
    if (b0.cert) { const v = await verifyCertAuth(b0); prof = v.prof || null; if (!prof) why = 'zertifikat ' + v.why; }
    if (!prof && (!/^[A-Za-z0-9_]{1,16}$/.test(name || '') || !/^[0-9a-f]{8,40}$/.test(serverId || ''))) return json({ error: 'Minecraft-Konto konnte nicht bestätigt werden', why }, 401);
    // 1) Konto über den Minecraft-Dienst von Microsoft bestätigen (Token wird nur geprüft, nicht gespeichert)
    if (!prof && typeof mcToken === 'string' && mcToken.length > 20 && mcToken.length < 4000) {
      try {
        const r = await fetch('https://api.minecraftservices.com/minecraft/profile', { headers: { Authorization: 'Bearer ' + mcToken, 'User-Agent': 'THHO-Netz' } });
        if (r.status === 200) prof = await r.json(); else why = 'services ' + r.status;
      } catch (e) { why = 'services ' + String(e).slice(0, 60); }
    }
    // 2) sonst klassisch über Mojang (Launcher hat sich vorher mit serverId angemeldet)
    if (!prof) {
      try {
        const r = await fetch(`${MOJANG}/session/minecraft/hasJoined?username=${encodeURIComponent(name)}&serverId=${serverId}`, { headers: { 'User-Agent': 'THHO-Netz' } });
        if (r.status === 200) prof = await r.json(); else why += ' / mojang ' + r.status;
      } catch (e) { why += ' / mojang ' + String(e).slice(0, 60); }
    }
    if (prof && !b0.cert && prof.name && prof.name.toLowerCase() !== String(name).toLowerCase()) { prof = null; why += ' / name'; }
    if (!prof) return json({ error: 'Minecraft-Konto konnte nicht bestätigt werden', why }, 401);
    if (!uuidOk(prof.id)) return fail('Minecraft-Konto konnte nicht bestätigt werden', 401);
    const token = randomToken();
    await store.set(['tok', token], { uuid: prof.id, name: prof.name }, 1000 * 60 * 60 * 24 * 30);
    await store.set(['name', prof.name.toLowerCase()], { uuid: prof.id, name: prof.name, at: Date.now() });
    { const tag = await ipTag(req); if (tag) await store.set(['ip', prof.id], tag, 1000 * 60 * 60 * 24 * 60); }
    return json({ token, uuid: prof.id, name: prof.name });
  }

  if (TEST_GATE.some(g => p === g || p.startsWith(g)) || p.startsWith('/admin/')) {
    const me = await who(req);
    if (me && me.uuid === TEST_ID && !TEST_ADMIN.includes(p)) return fail('Das geht mit dem Testkonto nicht, weil es echte Spieler treffen würde.', 403);
  }
  if (req.method === 'POST' && BAN_GATE.some(g => p === g || (g.endsWith('/') && p.startsWith(g)))) {
    const me = await who(req), ban = me && await activeBan(store, me.uuid);
    if (ban) return fail('Du bist im THHO Client gesperrt: ' + (ban.reason || 'Kein Grund angegeben'), 403);
  }
  if (p === '/creator' || p.startsWith('/creator/')) { try { return await creatorApi(store, req, p); } catch (e) { return dbError(e); } }

  // Eigenen Stand setzen: { cape?: id|null, emote?: id|null }
  if (p === '/me' && req.method === 'POST') {
    const me = await who(req);
    if (!me) return fail('Bitte neu anmelden', 401);
    const b = await body(req);
    const cur = (await store.get(['p', me.uuid])) || { cape: null, emote: null, emoteAt: 0 };
    const cameOnline = !me.app && Date.now() - (cur.seen || 0) > 10 * 60_000; // länger als 10 Min. weg → Freunde benachrichtigen
    if ('cape' in b) { if (!idOk(b.cape)) return fail('Ungültiges Cape'); cur.cape = b.cape; }
    if ('emote' in b) { if (!idOk(b.emote)) return fail('Ungültiges Emote'); cur.emote = b.emote; cur.emoteAt = b.emote ? Date.now() : 0; }
    if ('status' in b) cur.status = ['online', 'ingame', 'away', 'dnd', 'invisible'].includes(b.status) ? b.status : 'online';
    if ('server' in b) cur.server = typeof b.server === 'string' && /^[\w.:-]{1,80}$/.test(b.server) ? b.server : null;
    if (b.stats && typeof b.stats === 'object') cur.stats = { total: Math.max(0, Math.min(1e12, Number(b.stats.total) || 0)), week: Math.max(0, Math.min(1e10, Number(b.stats.week) || 0)), today: Math.max(0, Math.min(1e9, Number(b.stats.today) || 0)) };
    if (b.privacy && typeof b.privacy === 'object') cur.privacy = { showServer: b.privacy.showServer !== false, showPlaytime: b.privacy.showPlaytime !== false, allowJoin: b.privacy.allowJoin !== false, public: b.privacy.public !== false, live: b.privacy.live !== false, everyone: b.privacy.everyone === true };
    if (b.profile && typeof b.profile === 'object') cur.profile = cleanProfile(b.profile);
    if ('pro' in b) cur.pro = !!b.pro;
    if ('hideRank' in b) cur.hideRank = !!b.hideRank; // eigener Rang für andere ausgeblendet
    if (b.year && typeof b.year === 'object') { // Jahresrückblick – nur zur Anzeige in der Handy-App
      const y = b.year, n = (v, max) => Math.max(0, Math.min(max, Math.floor(Number(v)) || 0)), idx = (v, max) => Number.isInteger(v) && v >= 0 && v < max ? v : -1;
      cur.year = { y: n(y.y, 3000), total: n(y.total, 1e12), sessions: n(y.sessions, 1e6), activeDays: n(y.activeDays, 366), streak: n(y.streak, 366), topMonth: idx(y.topMonth, 12), topHour: idx(y.topHour, 24), longest: n(y.longest, 1e10),
        months: Array.isArray(y.months) && y.months.length === 12 ? y.months.map(m => n(m, 1e11)) : null };
    }
    if ('crystals' in b) { const n = Math.floor(Number(b.crystals)); if (n >= 0 && n <= 1e9) cur.crystals = n; } // nur Anzeige in der Handy-App
    if (Array.isArray(b.owned)) cur.owned = b.owned.filter(x => typeof x === 'string' && /^[a-z]{1,3}_[a-z0-9_]{1,40}$/.test(x)).slice(0, 600); // Shop in der Handy-App
    if ('version' in b) cur.mc = typeof b.version === 'string' ? b.version.slice(0, 24) : null;
    if (b.look && typeof b.look === 'object') {
      const cols = (Array.isArray(b.look.colors) ? b.look.colors : []).filter(c => HEX.test(c)).slice(0, 8);
      const cid = x => /^k_[a-z0-9_]{1,24}$/.test(x || '') ? x : null;
      cur.look = { colors: cols, anim: ['static', 'flow', 'wave', 'pulse', 'sparkle', 'breathe', 'scan', 'glitch', 'flicker', 'chroma', 'pingpong'].includes(b.look.anim) ? b.look.anim : 'static', logo: b.look.logo !== false, logoColor: HEX.test(b.look.logoColor || '') ? b.look.logoColor : null, hat: cid(b.look.hat), face: cid(b.look.face), wings: cid(b.look.wings), aura: cid(b.look.aura), shield: cid(b.look.shield), glint: cid(b.look.glint) };
    }
    cur.uuid = me.uuid; cur.name = me.name; cur.seen = Date.now();
    await store.set(['p', me.uuid], cur, 1000 * 60 * 60 * 24 * 60);
    if (cameOnline && cur.status !== 'invisible') {
      for (const f of ((await store.get(['fr', me.uuid])) || []).slice(0, 40)) {
        if (await store.get(['pushon', f, me.uuid])) continue; // höchstens alle 2 Std. pro Freund
        await store.set(['pushon', f, me.uuid], 1, 2 * 60 * 60_000);
        await notify(f, { kind: 'friend', title: me.name + ' ist online', body: 'Dein Freund ist gerade in den THHO Client gekommen.' });
      }
    }
    await store.set(['name', me.name.toLowerCase()], { uuid: me.uuid, name: me.name, at: Date.now() });
    return json({ ok: true });
  }

  if (p === '/mydata' || p === '/mydata/delete') { try { return await myData(store, req, p); } catch (e) { return dbError(e); } }

  // Bann-Abfrage: Darf dieses Konto (oder diese IP) über den THHO-Launcher spielen?
  if (p === '/maint') { const m = await maintNow(store); return json({ maint: m ? { kind: m.kind || 'wartung', text: m.text, until: m.until, at: m.at } : null }); } // für Launcher ohne Anmeldung
  if (p === '/teamstatus') { // Hat der Besitzer den ganzen Launcher gesperrt?
    const me = await who(req); if (!me) return fail('Bitte neu anmelden', 401);
    // Launcher bis 1.5 kennen nur die Team-Sperre und würden den falschen Text zeigen. Dort hält /banstatus das Spiel zu.
    const l = isOwner(me) || !url.searchParams.has('v') ? null : await activeLock(store, me.uuid);
    if (l) return json({ lock: { reason: l.reason, by: l.by, at: l.at, until: l.until } });
    const tb = isOwner(me) ? null : await store.get(['tban', me.uuid]);
    const mt = await maintFor(store, me), neu = url.searchParams.has('v');
    if (neu && !await store.get(['cv', me.uuid])) await store.set(['cv', me.uuid], 2, 90 * DAY_MS); // merkt: Dieser Launcher kennt den Wartungsbildschirm
    return json({ lock: tb && tb.full ? { reason: tb.reason || '', by: tb.by || '', at: tb.at || 0 } : !neu && mt ? oldMaint(mt) : null, maint: mt });
  }
  if (p === '/banstatus') {
    const me = await who(req);
    if (!me) return fail('Bitte neu anmelden', 401);
    const tag = await ipTag(req, me);
    if (tag && !url.searchParams.has('still')) await store.set(['ip', me.uuid], tag, 1000 * 60 * 60 * 24 * 60);
    const now = Date.now();
    // Start-Knopf: Name, Uhrzeit und Kürzel des Internet-Anschlusses merken (60 Tage). Die IP-Adresse selbst wird nicht gespeichert.
    await stripIps(store);
    if (tag && !url.searchParams.has('still')) { const old = (await store.get(['iplog', me.uuid])) || {}; await store.set(['iplog', me.uuid], { uuid: me.uuid, name: me.name, net: tag, at: now, first: old.first || now, starts: (old.starts || 0) + 1 }, 60 * DAY_MS); }
    let until = 0, reason = '', by = '';
    const ban = await store.get(['ban', me.uuid]);
    if (ban && ban.until > now) { until = ban.until; reason = ban.reason || ''; by = ban.by || ''; }
    if (!until && tag) { const bip = await store.get(['banip', tag]); if (bip && bip.until > now) { until = bip.until; reason = bip.reason || ''; by = 'Bann-Umgehung'; } }
    const lock = isOwner(me) ? null : await activeLock(store, me.uuid); // Launcher zu heißt auch: Minecraft zu
    if (lock && lock.until > until) { until = lock.until; reason = lock.reason; by = lock.by; }
    // Spiel im Hauptmenü (still) nur schließen, wenn der Besitzer auch laufende Spiele beenden will; beim Start zählt die Wartung immer
    const mt = await maintFor(store, me), maint = mt && (!url.searchParams.has('still') || (await maintNow(store) || {}).kick) ? mt : null;
    if (maint && !(until > now) && me.uuid !== TEST_ID && !await store.get(['cv', me.uuid])) ({ until, reason, by } = oldMaint(maint)); // alter Launcher
    return json({ banned: until > now, until, reason, by, ...(maint ? { maint } : {}), ...(me.uuid === TEST_ID ? { test: true } : {}) });
  }

  // Abfrage für Spieler in der Nähe: { ids: [uuid ohne Striche, …] }
  if (p === '/q' && req.method === 'POST') {
    const { ids, names, srv } = await body(req);
    const list = (Array.isArray(ids) ? ids : []).map(s => String(s).replace(/-/g, '').toLowerCase()).filter(uuidOk).slice(0, MAX_IDS);
    // Ränge dieses Servers (nur wenn der Client seine Server-Adresse mitschickt)
    const addr = srv ? normAddr(srv) : '', S = addr ? await serverByAddr(store, addr) : null, ranks = S && S.show ? { pos: S.pos, ranks: S.ranks.map(x => ({ name: x.name, color: x.color })), m: {}, n: {} } : null;
    const mem = ranks ? await store.many(list.map(u => ['srvm', S.id, u])) : [];
    const vals = await store.many(list.map(u => ['p', u]));
    const now = Date.now(), out = {}, byName = {};
    const view = async (v, u) => {
      const sp = await spView(store, u, v.name), emoteOn = v.emote && now - v.emoteAt < 5 * 60_000;
      return { cape: v.cape || null, emote: emoteOn ? v.emote : null, ago: emoteOn ? now - v.emoteAt : 0, look: v.look || { colors: [], anim: 'static', logo: true, logoColor: null }, pro: !!v.pro, ...(sp ? { sp } : {}) };
    };
    for (let i = 0; i < list.length; i++) if (vals[i]) out[list[i]] = await view(vals[i], list[i]);
    list.forEach((u, i) => { const v = vals[i]; if (mem[i] && !(v && v.hideRank)) ranks.m[u] = mem[i].rank; });
    // Offline-/Proxy-Server (andere UUIDs): THHO-Spieler über den Namen finden
    const nl = (Array.isArray(names) ? names : []).map(n => String(n)).filter(n => /^[A-Za-z0-9_]{1,16}$/.test(n)).slice(0, 60);
    if (nl.length) {
      const idx = await store.many(nl.map(n => ['name', n.toLowerCase()]));
      const us = idx.map(x => x && x.uuid).filter(Boolean);
      const pv = await store.many(us.map(u => ['p', u]));
      const nmem = ranks ? await store.many(us.map(u => ['srvm', S.id, u])) : [];
      let k = 0, j = 0;
      if (ranks) nl.forEach((n, i) => { if (!idx[i]?.uuid) return; const v = pv[j], m = nmem[j++]; if (m && v && v.seen && now - v.seen < 10 * 60_000 && !v.hideRank) ranks.n[n.toLowerCase()] = m.rank; });
      for (let i = 0; i < nl.length; i++) { if (!idx[i]?.uuid) continue; const v = pv[k++]; if (v && v.seen && now - v.seen < 10 * 60_000) byName[nl[i].toLowerCase()] = { ...(await view(v, idx[i].uuid)), uuid: idx[i].uuid }; }
    }
    return json({ now, players: out, names: byName, ...(srv ? { srv: ranks } : {}) });
  }

  // ---------------- Eigene Capes (jedes Cape-Bild, auch eigene Designs) ----------------
  const cx = /^\/cape\/x\/([0-9a-f]{32})$/.exec(p);
  if (cx && req.method === 'GET') {
    const img = await store.get(['spcape', cx[1]]);
    return img ? new Response(img, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=300', ...CORS } }) : fail('Kein Cape', 404);
  }
  const cg = /^\/cape\/([0-9a-f]{32})$/.exec(p);
  if (cg && req.method === 'GET') {
    const meta = await store.get(['capeMeta', cg[1]]);
    if (!meta) return fail('Kein Cape', 404);
    const parts = [];
    for (let i = 0; i < meta.chunks; i++) { const c = await store.get(['capeData', cg[1], i]); if (!c) return fail('Kein Cape', 404); parts.push(c); }
    const out = new Uint8Array(parts.reduce((n, c) => n + c.length, 0)); let o = 0; for (const c of parts) { out.set(c, o); o += c.length; }
    return new Response(out, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=300', ...CORS } });
  }
  if (p.startsWith('/cape/') && req.method === 'POST') {
    const me = await who(req);
    if (!me) return fail('Bitte neu anmelden', 401);
    if (p === '/cape/new') {
      const { size } = await body(req);
      if (!(size > 0 && size <= 16_000_000)) return fail('Cape-Bild zu groß');
      await store.set(['capeUp', me.uuid], { chunks: Math.ceil(size / 60000), size }, 3600_000);
      return json({ chunk: 60000 });
    }
    if (p === '/cape/up') {
      const up = await store.get(['capeUp', me.uuid]); const i = Number(url.searchParams.get('i'));
      if (!up || !(i >= 0 && i < up.chunks)) return fail('Ungültiger Upload');
      const buf = new Uint8Array(await req.arrayBuffer());
      if (buf.length > 60000) return fail('Teil zu groß');
      await store.set(['capeNew', me.uuid, i], buf, 3600_000);
      return json({ ok: true });
    }
    if (p === '/cape/done') {
      const { hash } = await body(req);
      const up = await store.get(['capeUp', me.uuid]);
      if (!up || !/^[0-9a-f]{8,40}$/.test(hash || '')) return fail('Ungültiger Upload');
      for (let i = 0; i < up.chunks; i++) { const c = await store.get(['capeNew', me.uuid, i]); if (!c) return fail('Upload unvollständig'); await store.set(['capeData', me.uuid, i], c); }
      await store.set(['capeMeta', me.uuid], { chunks: up.chunks, hash });
      const cur = (await store.get(['p', me.uuid])) || { uuid: me.uuid, name: me.name };
      cur.cape = 'c' + hash.slice(0, 12);
      await store.set(['p', me.uuid], cur, 1000 * 60 * 60 * 24 * 60);
      return json({ ok: true, cape: cur.cape });
    }
  }

  // ---------------- KI-Hilfe (Cloudflare Workers AI, Binding „AI“) ----------------
  if (p === '/ai' && req.method === 'POST') {
    const me = await who(req);
    if (!me) return fail('Bitte neu anmelden', 401);
    const AI = globalThis.__THHO_AI;
    if (!AI) return fail('Die KI-Hilfe ist auf dem Server noch nicht eingeschaltet (Workers-AI-Binding „AI“ fehlt).', 503);
    const day = new Date().toISOString().slice(0, 10);
    const used = (await store.get(['aiUse', me.uuid, day])) || 0;
    if (used >= 40) return fail('Tageslimit der KI-Hilfe erreicht (40 Fragen) – morgen geht es weiter.', 429);
    await store.set(["aiUse", me.uuid, day], used + 1, 2 * 86400_000);
    const b = await body(req);
    const msgs = (Array.isArray(b.messages) ? b.messages : []).slice(-12)
      .map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '').slice(0, 4000) }))
      .filter(m => m.content.trim());
    if (!msgs.length || msgs[msgs.length - 1].role !== 'user') return fail('Leere Frage');
    const c = b.ctx && typeof b.ctx === 'object' ? b.ctx : {};
    let sys = `Du bist „THHO KI“, der Assistent im THHO Client – einem Minecraft-Java-Launcher (Electron) mit eigener Fabric-Mod, Hauptversion Minecraft ${String(c.mc || '1.21.11').slice(0, 12)}.
Du beantwortest ALLE Fragen rund um Minecraft und den THHO Client ausführlich und kompetent, zum Beispiel:
- Spielmechaniken, Crafting-Rezepte, Verzauberungen, Tränke, Mobs, Biome, Strukturen, Farmen, Redstone-Schaltungen, Befehle (/commands), Datapacks, Seeds, Speedrun- und PvP-Tipps, Bauideen, Survival-Strategien.
- Java Edition-Technik: Versionen, Mods (Fabric/Forge/NeoForge/Quilt), Shader, Ressourcenpakete, Performance/FPS, Server (beitreten, eigenen Server aufsetzen, Plugins, Aternos), Fehler und Abstürze.
- Den THHO Client: Anmeldung mit Microsoft-Konto; Tab „Versionen“ (Instanzen, eigener RAM pro Instanz); Tab „Mods“ (Mods/Shader/Texturen von Modrinth installieren, an/aus schalten, aktualisieren); Tab „Skins“ (Skins & Capes); Tab „Server“ (Favoriten, direkt beitreten); Tab „Community“ (Freunde, Chat mit Bildern/Clips/Skin-Emotes, Bestenliste, Live-Status, öffentliches Profil); Tab „Clips“ (F8 ingame oder Alt+F9 speichert die letzten Sekunden); Tab „Bilder“ (Screenshots); Tab „Spielzeit“; Tab „Konsole“ (Spiel-Log); Tab „Hilfe“ (Absturz-Analyse und du); Einstellungen (RAM-Regler, Java automatisch oder eigener Pfad, Theme, Akzentfarbe, Discord-Status, Kindersicherung). Shop mit Kristallen (Namensfarben, Emotes, Capes) und THHO Pro (animierte Namen, Pro-Capes, Profil-Banner). Andere THHO-Spieler sehen Cape, Namensfarbe, Logo und Emotes. Updates installieren sich automatisch.
Regeln:
- Antworte immer auf Deutsch (außer der Nutzer schreibt in einer anderen Sprache), freundlich und gut strukturiert. Nutze Schritt-für-Schritt-Listen, wenn es hilft. Bei einfachen Fragen kurz, bei komplexen Themen (Redstone, Farmen, Server-Setup, Mods) ruhig ausführlich.
- Sei genau: Rezepte, Befehle und Werte müssen für Java Edition stimmen. Wenn sich etwas zwischen Versionen unterscheidet, sag das. Wenn du dir nicht sicher bist, sag es ehrlich statt zu raten. Erfinde keine Menüs oder Funktionen des THHO Clients.
- Keine Hilfe bei Cheats/Hacks/X-Ray auf Servern, Account-Diebstahl oder Umgehen von Bans. Nie nach Passwörtern, Tokens oder Zahlungsdaten fragen.
- Themen ohne Bezug zu Minecraft/Gaming/dem Client lehnst du freundlich ab und lenkst zurück.
System des Nutzers: Launcher ${String(c.launcher || '?').slice(0, 12)}, ${String(c.os || '?').slice(0, 20)}, RAM für Minecraft ${Number(c.ram) || '?'} MB.`;
    if (c.crash && typeof c.crash === 'object') {
      const k = c.crash;
      sys += `\n\nLetzter Absturz:\nFehler: ${String(k.error || '').slice(0, 300)}\nBeschreibung: ${String(k.description || '').slice(0, 200)}\nErkannte Ursachen: ${(Array.isArray(k.causes) ? k.causes : []).slice(0, 5).map(String).join(', ').slice(0, 300)}\nVerdächtige Mods: ${(Array.isArray(k.mods) ? k.mods : []).slice(0, 6).map(String).join(', ').slice(0, 200)}\nAuszug:\n${String(k.excerpt || '').slice(0, 2200)}`;
    }
    const run = model => AI.run(model, { messages: [{ role: 'system', content: sys }, ...msgs], max_tokens: 1800, temperature: 0.5 });
    let out;
    try { out = await run('@cf/meta/llama-3.3-70b-instruct-fp8-fast'); }
    catch { try { out = await run('@cf/meta/llama-3.1-8b-instruct'); } catch (e) { return fail('KI gerade nicht erreichbar: ' + String(e?.message || e).slice(0, 120), 502); } }
    const answer = String(out?.response || '').trim();
    if (!answer) return fail('Die KI hat keine Antwort gegeben – bitte nochmal versuchen.', 502);
    return json({ answer: answer.slice(0, 9000), left: 39 - used });
  }

  // ---------------- Bestenliste, Live, Profile ----------------
  if (p === '/leaderboard') {
    const range = url.searchParams.get('range') === 'total' ? 'total' : 'week';
    const all = (await allPlayers(store)).filter(v => v.uuid !== TEST_ID && priv(v).showPlaytime && priv(v).public && priv(v).everyone && v.stats);
    const top = all.sort((a, b) => (b.stats[range] || 0) - (a.stats[range] || 0)).slice(0, 50)
      .map((v, i) => ({ rank: i + 1, uuid: v.uuid, name: v.name, pro: !!v.pro, ms: v.stats[range] || 0, online: !!isOnline(v) }));
    return json({ range, players: top });
  }
  if (p === '/live') {
    // Nur Freunde: wer gerade online ist
    const me = await who(req);
    if (!me) return fail('Bitte neu anmelden', 401);
    const ids = (await store.get(['fr', me.uuid])) || [];
    const vals = (await store.many(ids.map(u => ['p', u]))).filter(v => v && isOnline(v) && priv(v).live);
    return json({ players: vals.map(v => publicView(v, true)).sort((a, b) => (b.status === 'ingame') - (a.status === 'ingame') || a.name.localeCompare(b.name)) });
  }
  const pm = /^\/(api\/)?p\/([A-Za-z0-9_]{1,16})$/.exec(p);
  if (pm) {
    const n = await store.get(['name', pm[2].toLowerCase()]);
    const v = n && await store.get(['p', n.uuid]);
    if (!v || !priv(v).public) return pm[1] ? fail('Profil nicht gefunden', 404) : new Response('Profil nicht gefunden', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    const view = publicView(v);
    return pm[1] ? json(view) : new Response(profilePage(view), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }

  // ---------------- Chats (nur zwischen Freunden) ----------------
  if (p.startsWith('/chat') || p.startsWith('/media')) {
    const me = await who(req);
    if (!me) return fail('Bitte neu anmelden', 401);
    const friendsOf = async u => (await store.get(['fr', u])) || [];
    const conv = (a, b) => [a, b].sort().join('_');
    const DAY = 86400_000;
    if (p === '/chat/unread') {
      const u = (await store.get(['unread', me.uuid])) || {};
      return json(u);
    }
    // Medien hochladen: /media/new → id, /media/up?id=&i= (roh, ≤ 60 KB), /media/done
    if (p === '/media/new' && req.method === 'POST') {
      const b = await body(req);
      const kind = b.kind === 'clip' ? 'clip' : 'image';
      const size = Number(b.size) || 0, max = kind === 'clip' ? 6_500_000 : 2_000_000;
      if (size <= 0 || size > max) return fail(kind === 'clip' ? 'Clip zu groß (max. 6 MB)' : 'Bild zu groß');
      const to = String(b.to || '');
      if (!(await friendsOf(me.uuid)).includes(to)) return fail('Nur an Freunde');
      const id = randomToken().slice(0, 24);
      await store.set(['mediaMeta', id], { owner: me.uuid, to, kind, mime: String(b.mime || '').slice(0, 60), size, chunks: Math.ceil(size / 60000), done: false }, 14 * DAY);
      return json({ id, chunk: 60000 });
    }
    if (p === '/media/up' && req.method === 'POST') {
      const id = url.searchParams.get('id') || '', i = Number(url.searchParams.get('i'));
      const meta = await store.get(['mediaMeta', id]);
      if (!meta || meta.owner !== me.uuid || meta.done || !(i >= 0 && i < meta.chunks)) return fail('Ungültiger Upload');
      const buf = new Uint8Array(await req.arrayBuffer());
      if (buf.length > 60000) return fail('Teil zu groß');
      await store.set(['media', id, i], buf, 14 * DAY);
      return json({ ok: true });
    }
    if (p === '/media/done' && req.method === 'POST') {
      const { id } = await body(req);
      const meta = await store.get(['mediaMeta', id]);
      if (!meta || meta.owner !== me.uuid) return fail('Ungültiger Upload');
      meta.done = true;
      await store.set(['mediaMeta', id], meta, 14 * DAY);
      return json({ ok: true });
    }
    const mm = /^\/media\/([a-f0-9]{24})$/.exec(p);
    if (mm) {
      const meta = await store.get(['mediaMeta', mm[1]]);
      if (!meta || !meta.done || (meta.owner !== me.uuid && meta.to !== me.uuid)) return fail('Nicht gefunden', 404);
      const parts = [];
      for (let i = 0; i < meta.chunks; i++) { const c = await store.get(['media', mm[1], i]); if (!c) return fail('Datei abgelaufen', 410); parts.push(c); }
      const out = new Uint8Array(parts.reduce((n, c) => n + c.length, 0)); let o = 0; for (const c of parts) { out.set(c, o); o += c.length; }
      return new Response(out, { headers: { 'Content-Type': meta.mime || 'application/octet-stream', ...CORS } });
    }
    // Nachricht senden: { to, type: text|image|clip|skin, text?, media?, emote? }
    if (p === '/chat/send' && req.method === 'POST') {
      const b = await body(req);
      const to = String(b.to || '');
      if (!(await friendsOf(me.uuid)).includes(to)) return fail('Du kannst nur Freunden schreiben');
      const type = ['text', 'image', 'clip', 'skin'].includes(b.type) ? b.type : 'text';
      const msg = { id: randomToken().slice(0, 16), from: me.uuid, name: me.name, type, t: Date.now() };
      if (type === 'text') { msg.text = String(b.text || '').slice(0, 1000).trim(); if (!msg.text) return fail('Leere Nachricht'); }
      if (type === 'image' || type === 'clip') {
        const meta = await store.get(['mediaMeta', String(b.media || '')]);
        if (!meta || meta.owner !== me.uuid || !meta.done || meta.to !== to) return fail('Datei fehlt');
        msg.media = b.media; msg.text = String(b.text || '').slice(0, 200);
      }
      if (type === 'skin') { if (!idOk(b.emote)) return fail('Ungültiges Emote'); msg.emote = b.emote; msg.emoteName = String(b.emoteName || '').slice(0, 40); }
      await store.set(['msg', conv(me.uuid, to), String(msg.t).padStart(14, '0') + msg.id], msg, 30 * DAY);
      const un = (await store.get(['unread', to])) || {};
      un[me.uuid] = (un[me.uuid] || 0) + 1;
      await store.set(['unread', to], un);
      return json({ ok: true, msg });
    }
    const cm = /^\/chat\/([0-9a-f]{32})$/.exec(p);
    if (cm) {
      if (!(await friendsOf(me.uuid)).includes(cm[1])) return fail('Nur mit Freunden', 403);
      const msgs = await store.list(['msg', conv(me.uuid, cm[1])], 100);
      const un = (await store.get(['unread', me.uuid])) || {};
      if (un[cm[1]]) { delete un[cm[1]]; await store.set(['unread', me.uuid], un); }
      return json({ messages: msgs });
    }
  }

  // ---------------- Freunde ----------------
  if (p.startsWith('/friends')) {
    const me = await who(req);
    if (!me) return fail('Bitte neu anmelden', 401);
    const list = async k => (await store.get(k)) || [];
    const save = (k, v) => store.set(k, v);
    if (p === '/friends' && req.method === 'GET') {
      const ids = await list(['fr', me.uuid]);
      const vals = await store.many(ids.map(u => ['p', u]));
      const now = Date.now();
      const friends = ids.map((u, i) => {
        const v = vals[i] || {};
        const online = isOnline(v);
        const pv = priv(v);
        return { uuid: u, name: v.name || '?', pro: !!v.pro, online: !!online, status: online ? v.status || 'online' : 'offline', server: online && pv.showServer ? v.server || null : null, joinable: !!(online && pv.showServer && pv.allowJoin && v.server), seen: v.seen || 0, stats: pv.showPlaytime ? v.stats || null : null };
      });
      return json({ me: me.name, friends, incoming: await list(['in', me.uuid]), outgoing: await list(['out', me.uuid]) });
    }
    const b = await body(req);
    const addTo = async (k, item) => { const l = (await list(k)).filter(x => (x.uuid || x) !== (item.uuid || item)); l.push(item); await save(k, l.slice(-200)); };
    const dropFrom = async (k, uuid) => save(k, (await list(k)).filter(x => (x.uuid || x) !== uuid));
    const makeFriends = async (a, b) => {
      await addTo(['fr', a], b); await addTo(['fr', b], a);
      for (const [x, y] of [[a, b], [b, a]]) { await dropFrom(['in', x], y); await dropFrom(['out', x], y); }
    };
    if (p === '/friends/add' && req.method === 'POST') {
      const name = String(b.name || '').trim().toLowerCase();
      if (!/^[a-z0-9_]{1,16}$/.test(name)) return fail('Ungültiger Spielername');
      let t = await store.get(['name', name]);
      // Fallback: der Client hat die UUID schon bei Mojang nachgeschlagen (z. B. nach Namensänderung)
      const bu = String(b.uuid || '').replace(/-/g, '').toLowerCase();
      if (!t && uuidOk(bu)) { const pv = await store.get(['p', bu]); if (pv) { t = { uuid: bu, name: pv.name || b.name }; await store.set(['name', name], t); } }
      if (!t) return fail('Diesen Spieler gibt es im THHO-Netz noch nicht – er muss den THHO Client einmal gestartet haben.', 404);
      if (t.uuid === me.uuid) return fail('Das bist du selbst 🙂');
      if ((await list(['fr', me.uuid])).includes(t.uuid)) return fail(t.name + ' ist schon dein Freund.');
      // Hat er mich schon angefragt? → sofort Freunde
      if ((await list(['in', me.uuid])).some(x => x.uuid === t.uuid)) { await makeFriends(me.uuid, t.uuid); return json({ ok: true, friends: true, name: t.name }); }
      await addTo(['in', t.uuid], { uuid: me.uuid, name: me.name, at: Date.now() });
      await addTo(['out', me.uuid], { uuid: t.uuid, name: t.name, at: Date.now() });
      return json({ ok: true, sent: true, name: t.name });
    }
    const other = String(b.uuid || '').replace(/-/g, '').toLowerCase();
    if (!uuidOk(other)) return fail('Ungültiger Spieler');
    if (p === '/friends/accept' && req.method === 'POST') {
      if (!(await list(['in', me.uuid])).some(x => x.uuid === other)) return fail('Keine Anfrage von diesem Spieler');
      await makeFriends(me.uuid, other);
      return json({ ok: true });
    }
    if (p === '/friends/decline' && req.method === 'POST') {
      await dropFrom(['in', me.uuid], other); await dropFrom(['out', other], me.uuid);
      await dropFrom(['out', me.uuid], other); await dropFrom(['in', other], me.uuid);
      return json({ ok: true });
    }
    if (p === '/friends/remove' && req.method === 'POST') {
      await dropFrom(['fr', me.uuid], other); await dropFrom(['fr', other], me.uuid);
      return json({ ok: true });
    }
  }

  // ---------------- Discord-Brücke (Spieler mit Token, Bot mit Geheimnis THHO_BOT_SECRET) ----------------
  if (p.startsWith('/bridge/')) {
    const DAY = 86400_000;
    const del = k => store.set(k, null, 1000);
    const clean = t => String(t ?? '').replace(/§./g, '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 300);
    const log = async (src, who, text) => {
      const t = Date.now(), m = { id: randomToken().slice(0, 12), t, src, uuid: who.uuid, name: who.name, dc: src === 'dc' ? who.discordName || null : null, text };
      await store.set(['bc', String(t).padStart(14, '0') + m.id], m, DAY);
      return m;
    };
    const recent = async (since, src) => (await store.list(['bc'], 30)).filter(m => m && m.t > since && (!src || m.src === src));
    // Höchstens eine Nachricht alle 2 Sekunden, gesperrte Spieler gar nicht
    const maySay = async uuid => {
      if (await store.get(['dcBan', uuid])) return 'Du bist für die Discord-Brücke gesperrt.';
      if (await store.get(['dcRate', uuid])) return 'Nicht so schnell – warte kurz.';
      await store.set(['dcRate', uuid], 1, 2000);
      return null;
    };
    const unlink = async link => { await del(['dcUser', link.uuid]); await del(['dcId', link.discordId]); };
    const push = async (uuid, item) => {
      const box = (await store.get(['dcInbox', uuid])) || [];
      box.push({ ...item, t: Date.now() });
      await store.set(['dcInbox', uuid], box.slice(-20), DAY);
    };

    if (p.startsWith('/bridge/bot/')) {
      const secret = String(globalThis.__THHO_BOT_SECRET || env('THHO_BOT_SECRET')).trim(); // beim Einfügen rutschen gern Leerzeichen oder Zeilenumbrüche mit
      const given = (req.headers.get('authorization') || '').trim().replace(/^Bot /, '');
      const sha = async t => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))].map(b => b.toString(16).padStart(2, '0')).join('');
      if (!secret && !BOT_KEY_SHA256) return fail('Discord-Brücke ist auf dem Server nicht eingerichtet', 503);
      if (!given || !((secret && given === secret) || (BOT_KEY_SHA256 && await sha(given) === BOT_KEY_SHA256))) return fail('Falsches Bot-Geheimnis', 403);
      const route = p.slice('/bridge/bot/'.length);
      if (req.method === 'GET') {
        if (route === 'poll') return json({ now: Date.now(), messages: await recent(Number(url.searchParams.get('since')) || 0, 'mc') });
        if (route === 'whois') return json({ link: await store.get(['dcId', String(url.searchParams.get('discordId'))]) });
        if (route === 'online') {
          // Nur verknüpfte Spieler – und nur, wenn ihre Privatsphäre-Einstellungen das erlauben
          const links = (await store.list(['dcUser'])).filter(Boolean);
          const vals = await store.many(links.map(l => ['p', l.uuid]));
          const players = vals.filter(v => v && isOnline(v) && priv(v).live && priv(v).public && priv(v).everyone).map(v => publicView(v)).map(v => ({ uuid: v.uuid, name: v.name, status: v.status, server: v.server, mc: v.mc, pro: v.pro }));
          return json({ linked: links.length, players });
        }
        return fail('Nicht gefunden', 404);
      }
      if (req.method !== 'POST') return fail('Nicht gefunden', 404);
      const b = await body(req);
      const discordId = /^\d{5,25}$/.test(b.discordId || '') ? b.discordId : null;
      if (route === 'ban') {
        const n = await store.get(['name', String(b.name || '').toLowerCase()]);
        if (!n) return fail('Diesen Spieler gibt es im THHO-Netz nicht.', 404);
        if (b.banned === false) await del(['dcBan', n.uuid]); else await store.set(['dcBan', n.uuid], { by: discordId, at: Date.now() });
        return json({ ok: true, name: n.name, banned: b.banned !== false });
      }
      if (!discordId) return fail('Ungültige Discord-ID');
      if (route === 'link') {
        const code = String(b.code || '').trim().toUpperCase();
        const c = /^[A-Z2-9]{6}$/.test(code) ? await store.get(['dcCode', code]) : null;
        if (!c) return fail('Der Code ist falsch oder abgelaufen. Hol dir ingame mit /thho link einen neuen.', 404);
        await del(['dcCode', code]);
        const oldMc = await store.get(['dcUser', c.uuid]), oldDc = await store.get(['dcId', discordId]);
        if (oldMc) await unlink(oldMc);
        if (oldDc && oldDc.uuid !== c.uuid) await unlink(oldDc);
        const link = { uuid: c.uuid, name: c.name, discordId, discordName: clean(b.discordName).slice(0, 40), at: Date.now() };
        await store.set(['dcUser', c.uuid], link);
        await store.set(['dcId', discordId], link);
        await push(c.uuid, { type: 'linked', from: link.discordName });
        return json({ ok: true, link });
      }
      const link = await store.get(['dcId', discordId]);
      if (!link) return fail('Dein Discord ist noch nicht verknüpft. Ingame: /thho link, dann hier /link.', 404);
      if (route === 'unlink') { await unlink(link); return json({ ok: true, name: link.name }); }
      if (route === 'say') {
        const text = clean(b.text);
        if (!text) return fail('Leere Nachricht');
        const no = await maySay(link.uuid);
        if (no) return fail(no, 429);
        await log('dc', { ...link, discordName: clean(b.discordName).slice(0, 40) || link.discordName }, text);
        return json({ ok: true });
      }
      if (route === 'emote') {
        if (!idOk(b.emote) || !b.emote) return fail('Ungültiges Emote');
        const v = await store.get(['p', link.uuid]);
        await push(link.uuid, { type: 'emote', emote: b.emote });
        return json({ ok: true, name: link.name, online: !!(v && isOnline(v)) });
      }
      if (route === 'ping') {
        // Wie die Chats im Launcher: nur zwischen Freunden
        const t = await store.get(['name', String(b.target || '').toLowerCase()]);
        const text = clean(b.text);
        if (!t || !(await store.get(['fr', link.uuid]) || []).includes(t.uuid)) return fail('Du kannst nur THHO-Freunde anpingen.', 403);
        if (!text) return fail('Leere Nachricht');
        if (!(await store.get(['dcUser', t.uuid]))) return fail(t.name + ' hat die Discord-Brücke nicht verknüpft.', 404);
        const no = await maySay(link.uuid);
        if (no) return fail(no, 429);
        await push(t.uuid, { type: 'ping', from: link.name, text });
        return json({ ok: true, name: t.name });
      }
      return fail('Nicht gefunden', 404);
    }

    const me = await who(req);
    if (!me) return fail('Bitte neu anmelden', 401);
    const link = await store.get(['dcUser', me.uuid]);
    if (p === '/bridge/link' && req.method === 'POST') {
      const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      const code = [...crypto.getRandomValues(new Uint8Array(6))].map(x => abc[x % abc.length]).join('');
      await store.set(['dcCode', code], { uuid: me.uuid, name: me.name }, 10 * 60_000);
      return json({ code, minutes: 10, linked: link ? link.discordName : null });
    }
    if (p === '/bridge/unlink' && req.method === 'POST') {
      if (link) await unlink(link);
      return json({ ok: true, was: link ? link.discordName : null });
    }
    if (p === '/bridge/poll') {
      const now = Date.now();
      if (!link) return json({ now, linked: false });
      const box = (await store.get(['dcInbox', me.uuid])) || [];
      if (box.length) await del(['dcInbox', me.uuid]);
      const since = Number(url.searchParams.get('since')) || 0;
      // Ohne „since“ nichts Altes nachliefern; eigene Spiel-Nachrichten kennt der Client schon
      const chat = since ? (await recent(since)).filter(m => m.src === 'dc' || m.uuid !== me.uuid) : [];
      return json({ now, linked: true, discord: link.discordName, chat, inbox: box });
    }
    if (p === '/bridge/say' && req.method === 'POST') {
      if (!link) return fail('Verknüpfe zuerst dein Discord: /thho link', 403);
      const b = await body(req);
      const text = clean(b.text);
      if (!text) return fail('Leere Nachricht');
      const no = await maySay(me.uuid);
      if (no) return fail(no, 429);
      await log('mc', link, text);
      return json({ ok: true });
    }
    if (p === '/bridge/online') {
      const links = (await store.list(['dcUser'])).filter(Boolean);
      const vals = await store.many(links.map(l => ['p', l.uuid]));
      return json({ players: vals.filter(v => v && isOnline(v) && priv(v).live && priv(v).public && priv(v).everyone).map(v => publicView(v)).map(v => ({ name: v.name, status: v.status, server: v.server })) });
    }
    return fail('Nicht gefunden', 404);
  }

  // ---------------- Ingame-Admins (Namen legt der Betreiber im Launcher fest: THHO_ADMINS) ----------------
  if (p.startsWith('/admin/')) {
    const me = await who(req);
    if (!me) return fail('Bitte neu anmelden', 401);
    const admins = String(globalThis.__THHO_ADMINS || env('THHO_ADMINS')).toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
    const main = admins.includes(String(me.name).toLowerCase());
    // Team-Rang: bringt seine Rechte direkt mit. Wer einen hat, darf genau das Angekreuzte, auch als Haupt-Admin. Den Besitzer betrifft das nie.
    const tRank = isOwner(me) ? null : await teamRankOf(store, me.uuid);
    const viaRank = !!tRank && p !== '/admin/me' && rankAllows(tRank.sections || [], p, req.method === 'POST' ? await body(req.clone()) : {});
    const isAdmin = tRank && p !== '/admin/me' ? viaRank : main;
    const rights = isAdmin ? [] : await rankRights(store, me.uuid);
    // Team-Bann: Wer vom Besitzer aus dem Team gesperrt wurde, kommt in nichts mehr rein (Ban-Screen).
    // Nur „/admin/me“ bleibt offen, damit das Panel den Ban-Screen zeigen kann. Der Besitzer ist nie gesperrt.
    if (!isOwner(me) && p !== '/admin/me') {
      const tb = await store.get(['tban', me.uuid]);
      if (tb) {
        // Zählt als Einbruchsversuch und stellt beim Besitzer den Antrag, den ganzen Launcher zu sperren (nur er entscheidet).
        const now = Date.now(); if (now - (tb.last || 0) > 60_000 || !tb.ask) await store.set(['tban', me.uuid], { ...tb, tries: (tb.tries || 0) + 1, last: now, what: p, ask: !tb.full });
        await logIntrusion(store, req, me, 'Aus dem Team gesperrt, versucht: ' + p); return json({ error: 'Du bist aus dem Team gesperrt.', teamBanned: true, reason: tb.reason || '', by: tb.by || '', at: tb.at || 0 }, 403); }
    }
    if (!isOwner(me) && p !== '/admin/me' && await activeLock(store, me.uuid)) return fail('Dein Launcher ist gesperrt.', 403);
    // Notbremse oder Pause: Die Team-Rechte ruhen. Kein Einbruchsversuch, nur ein Hinweis.
    if (!isOwner(me) && p !== '/admin/me' && (tRank || main || (await teamPerms(store, me.uuid)).length)) {
      const h = await teamHold(store, me.uuid);
      if (h) return json({ error: h.kind === 'freeze' ? 'Der Besitzer hat gerade alle Team-Rechte angehalten.' : 'Deine Team-Rechte sind gerade pausiert.', teamHold: h }, 403);
    }
    if (p.startsWith('/admin/x/')) {
      const owner = isOwner(me), team = owner ? TEAM_PERMS : await teamPerms(store, me.uuid);
      if (owner || team.length || main) { try { return await extrasApi(store, req, p, { me, owner, team }); } catch (e) { return dbError(e); } }
      await logIntrusion(store, req, me, 'Admin-Befehl ' + p); return fail('Kein Admin', 403);
    }
    if (isAdmin || rights.length || p === '/admin/me') { try { const r = await manageApi(store, req, p, { me, isAdmin, rights, main: main && !tRank, logs: tRank ? (tRank.sections || []).includes('logs') : undefined }); if (r) return r; } catch (e) { return dbError(e); } }
    // Rang-Inhaber mit „kick“ dürfen Nachrichten schicken und kicken, sonst nichts
    let holder = null;
    if (!isAdmin && rights.length && p === '/admin/act' && req.method === 'POST') {
      const b = await body(req.clone()), to = cleanUuid(b.to), r = rights.find(x => x.id === b.srv && x.perms.includes('kick'));
      if (!r || !['msg', 'kick'].includes(b.kind)) return fail('Dafür fehlt dir das Recht.', 403);
      const m = to && await store.get(['srvm', r.id, to]);
      if (!to || adminNames().includes((await knownName(store, to)).toLowerCase()) || (m && m.rank <= r.rank)) return fail('Dieser Spieler steht nicht unter dir.', 403);
      holder = r;
    }
    if (!isAdmin && rights.length && !holder) return fail('Dafür fehlt dir das Recht.', 403);
    if (tRank && !isAdmin && !holder) return fail('Dafür fehlt deinem Team-Rang das Recht.', 403);
    if (!isAdmin && !holder) { await logIntrusion(store, req, me, 'Admin-Befehl ' + p); return fail('Kein Admin', 403); }
    if (p === '/admin/intrusions') return json({ list: (await store.list(['intrude'], 200)).reverse().map(v => (tRank ? { ...v, ip: '', ipFull: '' } : v)) }); // IP-Adressen sehen nur Haupt-Admins
    if (p === '/admin/online') {
      // Admins sehen auch Spieler, die sich auf „Unsichtbar“ gestellt haben
      const all = (await allPlayers(store)).filter(v => v.seen && Date.now() - v.seen < 150_000);
      return json({ players: all.map(v => ({ uuid: v.uuid, name: v.name, server: v.server || null, pro: !!v.pro })).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 200) });
    }
    if (p === '/admin/act' && req.method === 'POST') {
      const b = await body(req);
      const to = String(b.to || '').replace(/-/g, '').toLowerCase();
      if (!uuidOk(to)) return fail('Spieler unbekannt');
      const arg = Object.prototype.hasOwnProperty.call(ACT_KINDS, b.kind) ? ACT_KINDS[b.kind](b.arg) : null;
      if (arg === null) return fail('Ungültige Aktion');
      if (['kick', 'close', 'take'].includes(b.kind) && !isOwner(me) && await isTeamMember(store, to)) return fail('Gegen Team-Mitglieder darf nur der Besitzer vorgehen.', 403);
      // Pro wird zusätzlich am Server gemerkt, damit der Launcher es beim nächsten Start auch weiß
      if (b.kind === 'pro') await store.set(['grant', to], { pro: arg === 'on', by: me.name, at: Date.now() });
      const box = (await store.get(['inbox', to])) || [];
      box.push({ id: randomToken().slice(0, 12), from: me.name, kind: b.kind, arg, at: Date.now() });
      await store.set(['inbox', to], box.slice(-30), 1000 * 60 * 60 * 24 * 7);
      await alog(store, me, 'act.' + b.kind, { to, name: await knownName(store, to), arg });
      return json({ ok: true });
    }
    if (p === '/admin/webtraps') {
      const all = (await store.list(['webtrap'], 300)).filter(Boolean);
      return json({ list: all.sort((a, b) => b.at - a.at).slice(0, 300).map(v => ({ at: v.at, ip: v.ip || '', email: v.email || '', pw: !!v.pw, path: v.path || '', ua: v.ua || '' })) });
    }
    if (p === '/admin/ips') {
      await stripIps(store);
      const all = (await store.list(['iplog'], 1000)).filter(v => v && v.net);
      const per = {}; for (const v of all) per[v.net] = (per[v.net] || 0) + 1;
      return json({ list: all.sort((a, b) => b.at - a.at).slice(0, 300).map(v => ({ uuid: v.uuid, name: v.name, net: v.net.slice(3, 9), at: v.at, first: v.first || v.at, starts: v.starts || 1, shared: per[v.net] - 1 })) });
    }
    if (p === '/admin/announce' && req.method === 'POST') {
      const b = await body(req);
      const text = String(b.text || '').replace(/[<>\u00a7]/g, '').trim().slice(0, 200);
      if (!text) return fail('Leere Ansage');
      const title = String(b.title || '').replace(/[<>\u00a7]/g, '').trim().slice(0, 40);
      const secs = Math.max(5, Math.min(600, Math.floor(Number(b.seconds)) || 120));
      const rec = { id: randomToken().slice(0, 12), text, title, by: me.name, at: Date.now(), until: Date.now() + secs * 1000 };
      await store.set(['announce'], rec, secs * 1000);
      await alog(store, me, 'announce', { text });
      return json({ ok: true, id: rec.id });
    }
    if (p === '/admin/event' && req.method === 'POST') {
      const b = await body(req);
      const clean = (v, n) => String(v || '').replace(/[<>\u00a7]/g, '').trim().slice(0, n);
      const name = clean(b.name, 40); if (!name) return fail('Das Event braucht einen Namen');
      const type = ['motto', 'doppel', 'wettbewerb'].includes(b.type) ? b.type : 'motto';
      const days = Math.max(1, Math.min(60, Math.floor(Number(b.days)) || 7));
      const accent = /^#[0-9a-fA-F]{6}$/.test(b.accent || '') ? b.accent : '#f59e0b';
      const items = (Array.isArray(b.items) ? b.items : []).filter(x => x && /^[a-z]{1,3}_[a-z0-9_]{1,40}$/.test(x.id || '') && Number(x.price) >= 0).slice(0, 60)
        .map(x => ({ id: x.id, name: clean(x.name, 40), kind: clean(x.kind, 16), price: Math.max(0, Math.min(1e7, Math.floor(Number(x.price)))) }));
      const rec = { id: randomToken().slice(0, 12), name, type, accent, banner: clean(b.banner, 160), items, by: me.name, at: Date.now(), until: Date.now() + days * 86400000 };
      await store.set(['event'], rec, days * 86400000);
      await alog(store, me, 'event', { text: name });
      let pushed = 0;
      for (const u of ((await store.get(['pushers'])) || []).slice(-60).reverse()) { if (pushed >= 40) break; pushed += await notify(u, { kind: 'event', title: 'Neues Event: ' + name, body: rec.banner || 'Schau in den Shop – es gibt Event-Items.' }); }
      return json({ ok: true, event: rec, pushed });
    }
    if (p === '/admin/event/stop' && req.method === 'POST') { await store.set(['event'], { until: 0 }, 1000); await alog(store, me, 'event.stop'); return json({ ok: true }); }
    return fail('Unbekannte Admin-Aktion', 404);
  }
  // Köder-Login: jede dieser Adressen zeigt einen echt aussehenden Admin-Login, der nichts freischaltet.
  // Wer hier etwas eingibt, versucht einzubrechen: Zeit, IP und E-Mail werden notiert, Admins werden gewarnt.
  // Das eingegebene Passwort wird bewusst NICHT gespeichert.
  if (['/admin', '/login', '/administrator', '/wp-login.php', '/wp-admin'].includes(p)) {
    if (req.method === 'POST') {
      let email = '', hadPw = false;
      try { const fo = new URLSearchParams((await req.text()).slice(0, 4000)); email = (fo.get('email') || fo.get('user') || fo.get('username') || '').slice(0, 120); hadPw = !!(fo.get('password') || fo.get('pass') || fo.get('pwd')); } catch {}
      const raw = clientIp(req), ipFull = /^[0-9a-fA-F:.]{3,45}$/.test(raw) ? raw : '';
      const rec = { at: Date.now(), ip: ipFull, email: shortMail(email), pw: hadPw, path: p, ua: String(req.headers.get('user-agent') || '').slice(0, 160) };
      await store.set(['webtrap', String(rec.at).padStart(14, '0') + '_' + randomToken().slice(0, 6)], rec, 1000 * 60 * 60 * 24 * 90);
      const alertKey = 'wt_' + (ipFull || 'x');
      if (!(await store.get(['webtrapAlert', alertKey]))) {
        await store.set(['webtrapAlert', alertKey], 1, 10 * 60_000);
        for (const n of adminNames()) { const a = await store.get(['name', n]); if (!a) continue; const box = (await store.get(['inbox', a.uuid])) || []; box.push({ id: randomToken().slice(0, 12), from: 'THHO-Wache', kind: 'msg', arg: `Fallen-Login versucht: ${ipFull || '?'}`.slice(0, 80), at: Date.now() }); await store.set(['inbox', a.uuid], box.slice(-30), 1000 * 60 * 60 * 24 * 7); }
      }
      return new Response(trapPage('Falsche Zugangsdaten.'), { status: 401, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }
    return new Response(trapPage(''), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
  // Honeypot-Meldung vom Client (Admin-Menü ohne Rechte geöffnet, falsches Admin-Passwort …). Antwortet immer gleich.
  if (p === '/honeypot' && req.method === 'POST') {
    const me = await who(req);
    if (me) await logIntrusion(store, req, me, String((await body(req)).reason || 'Falle ausgelöst'));
    return json({ ok: true });
  }
  // ---------------- Handy-App ----------------
  // Kopplung: Der Launcher (angemeldet) holt einen 6-stelligen Code, die App tauscht ihn gegen ein eigenes Token.
  if (p === '/pair/new' && req.method === 'POST') {
    const me = await who(req);
    if (!me) return fail('Bitte neu anmelden', 401);
    let code = '';
    for (let i = 0; i < 5 && !code; i++) { const c = String(100000 + (parseInt(randomToken().slice(0, 8), 16) % 900000)); if (!(await store.get(['pair', c]))) code = c; }
    if (!code) return fail('Bitte nochmal versuchen');
    await store.set(['pair', code], { uuid: me.uuid, name: me.name, at: Date.now() }, 10 * 60_000);
    return json({ code, minutes: 10 });
  }
  if (p === '/pair/claim' && req.method === 'POST') {
    // Gegen Durchprobieren: höchstens 15 Versuche pro IP in 10 Minuten
    const tag = (await ipTag(req)) || 'x';
    const tries = ((await store.get(['pairtry', tag])) || 0) + 1;
    await store.set(['pairtry', tag], tries, 10 * 60_000);
    if (tries > 15) return fail('Zu viele Versuche – warte 10 Minuten.', 429);
    const b = await body(req);
    const code = String(b.code || '').replace(/\D/g, '');
    const pr = /^\d{6}$/.test(code) ? await store.get(['pair', code]) : null;
    if (!pr) return fail('Code falsch oder abgelaufen. Hol dir im Launcher einen neuen.', 404);
    await store.set(['pair', code], null, 1000);
    const token = randomToken();
    await store.set(['tok', token], { uuid: pr.uuid, name: pr.name, app: true }, 1000 * 60 * 60 * 24 * 90);
    return json({ token, uuid: pr.uuid, name: pr.name });
  }
  // Eigene Daten für die App (Kristalle, Spielzeit, Pro)
  if (p === '/self' && req.method === 'POST') {
    const me = await who(req);
    if (!me) return fail('Bitte neu anmelden', 401);
    const v = (await store.get(['p', me.uuid])) || {};
    const bo = await store.get(['appbonus', me.uuid]);
    const today = new Date().toISOString().slice(0, 10);
    const box = (await store.get(['inbox', me.uuid])) || [];
    const pending = box.filter(x => x.kind === 'buy').map(x => x.arg);
    return json({ uuid: me.uuid, name: me.name, pro: !!v.pro, crystals: Number.isFinite(v.crystals) ? v.crystals : null, owned: Array.isArray(v.owned) ? v.owned : null, pending, stats: v.stats || null, year: v.year && v.year.y === new Date().getFullYear() ? v.year : null, seen: v.seen || 0, pc: { online: !!(v.seen && Date.now() - v.seen < 150_000), status: v.status || 'offline', server: v.server || null }, bonus: { today: bo?.day === today, streak: bo?.streak || 0 } });
  }
  // App-Bonus: einmal am Tag Kristalle fürs Öffnen der App (kommt über den Posteingang in Launcher/Spiel an)
  if (p === '/bonus' && req.method === 'POST') {
    const me = await who(req);
    if (!me) return fail('Bitte neu anmelden', 401);
    const day = d => new Date(d).toISOString().slice(0, 10);
    const today = day(Date.now()), yesterday = day(Date.now() - 86400_000);
    const bo = (await store.get(['appbonus', me.uuid])) || { day: '', streak: 0 };
    if (bo.day === today) return json({ ok: false, already: true, streak: bo.streak });
    const streak = bo.day === yesterday ? Math.min(7, (bo.streak || 0) + 1) : 1;
    const amount = 20 + (streak - 1) * 5; // Tag 1: 20 … Tag 7: 50
    await store.set(['appbonus', me.uuid], { day: today, streak }, 1000 * 60 * 60 * 24 * 30);
    const box = (await store.get(['inbox', me.uuid])) || [];
    box.push({ id: randomToken().slice(0, 12), from: 'THHO-App', kind: 'crystals', arg: amount, at: Date.now() });
    await store.set(['inbox', me.uuid], box.slice(-30), 1000 * 60 * 60 * 24 * 7);
    return json({ ok: true, amount, streak });
  }
  // Shop in der Handy-App: Kauf wird vorgemerkt und beim nächsten Spielstart im Spiel bezahlt (dort liegen die Kristalle)
  if (p === '/shop/buy' && req.method === 'POST') {
    const me = await who(req);
    if (!me) return fail('Bitte neu anmelden', 401);
    const b = await body(req);
    const id = String(b.id || '');
    if (!/^[a-z]{1,3}_[a-z0-9_]{1,40}$/.test(id)) return fail('Unbekannter Artikel');
    const v = (await store.get(['p', me.uuid])) || {};
    if (Array.isArray(v.owned) && v.owned.includes(id)) return fail('Hast du schon');
    const box = (await store.get(['inbox', me.uuid])) || [];
    const buys = box.filter(x => x.kind === 'buy');
    if (buys.some(x => x.arg === id)) return json({ ok: true, pending: true });
    if (buys.length >= 10) return fail('Zu viele offene Käufe – starte erst das Spiel');
    box.push({ id: randomToken().slice(0, 12), from: 'THHO-App', kind: 'buy', arg: id, at: Date.now() });
    await store.set(['inbox', me.uuid], box.slice(-30), 1000 * 60 * 60 * 24 * 7);
    return json({ ok: true, pending: true });
  }
  // Offenen Kauf aus der App wieder zurücknehmen
  if (p === '/shop/cancel' && req.method === 'POST') {
    const me = await who(req);
    if (!me) return fail('Bitte neu anmelden', 401);
    const b = await body(req);
    const box = (await store.get(['inbox', me.uuid])) || [];
    await store.set(['inbox', me.uuid], box.filter(x => !(x.kind === 'buy' && x.arg === b.id)), 1000 * 60 * 60 * 24 * 7);
    return json({ ok: true });
  }
  // ---------- Benachrichtigungen für die Handy-App ----------
  if (p === '/push/key') return json({ key: (await vapidKeys()).pub });
  if (p === '/push/sub' && req.method === 'POST') {
    const me = await who(req); if (!me || !me.app) return fail('Nur aus der Handy-App', 403);
    const b = await body(req);
    const ep = String(b.endpoint || '');
    let subs = ((await store.get(['push', me.uuid])) || []).filter(x => x.endpoint !== ep);
    if (b.off) { await store.set(['push', me.uuid], subs, 1000 * 60 * 60 * 24 * 90); return json({ ok: true }); }
    if (!PUSH_HOST.test(ep) || ep.length > 600) return fail('Dieses Handy unterstützt keine Benachrichtigungen');
    const prefs = { friend: !(b.prefs && b.prefs.friend === false), event: !(b.prefs && b.prefs.event === false) };
    subs.push({ endpoint: ep, prefs, at: Date.now() });
    await store.set(['push', me.uuid], subs.slice(-3), 1000 * 60 * 60 * 24 * 90);
    const all = ((await store.get(['pushers'])) || []).filter(u => u !== me.uuid); all.push(me.uuid);
    await store.set(['pushers'], all.slice(-500));
    return json({ ok: true, prefs });
  }
  if (p === '/push/pull' && req.method === 'POST') {
    const me = await who(req); if (!me) return fail('Bitte neu anmelden', 401);
    const q = (await store.get(['pushq', me.uuid])) || [];
    if (q.length) await store.set(['pushq', me.uuid], [], 1000);
    return json({ items: q });
  }
  // ---------- Spiel vom Handy aus starten ----------
  // Nur die eigene, gekoppelte App darf das; der Befehl gilt 2 Minuten. Der Launcher fragt ihn ab (/remote/poll)
  // und startet nur, wenn er offen ist, jemand angemeldet ist und das Spiel nicht schon läuft.
  if (p === '/remote/play' && req.method === 'POST') {
    const me = await who(req); if (!me || !me.app) return fail('Nur aus der Handy-App', 403);
    const v = (await store.get(['p', me.uuid])) || {};
    if (!v.seen || Date.now() - v.seen > 150_000) return fail('Dein PC ist offline. Öffne zuerst den THHO Client am PC.', 409);
    if (v.status === 'ingame') return fail('Du spielst schon.', 409);
    const id = randomToken().slice(0, 12);
    await store.set(['remote', me.uuid], { id, cmd: 'play', at: Date.now() }, 2 * 60_000);
    return json({ ok: true, id });
  }
  if (p === '/remote/poll' && req.method === 'POST') {
    const me = await who(req); if (!me) return fail('Bitte neu anmelden', 401);
    if (me.app) return json({ cmd: null });
    const r = await store.get(['remote', me.uuid]);
    if (!r || Date.now() - r.at > 2 * 60_000) return json({ cmd: null });
    await store.set(['remote', me.uuid], null, 1000);
    return json({ cmd: r.cmd, id: r.id });
  }
  if (p === '/remote/ack' && req.method === 'POST') {
    const me = await who(req); if (!me || me.app) return fail('Nicht erlaubt', 403);
    const b = await body(req);
    await store.set(['remoteack', me.uuid], { id: String(b.id || '').slice(0, 12), ok: !!b.ok, msg: String(b.msg || '').slice(0, 120), at: Date.now() }, 5 * 60_000);
    return json({ ok: true });
  }
  if (p === '/remote/status' && req.method === 'POST') {
    const me = await who(req); if (!me) return fail('Bitte neu anmelden', 401);
    const b = await body(req), a = await store.get(['remoteack', me.uuid]);
    const waiting = await store.get(['remote', me.uuid]);
    return json({ ack: a && a.id === b.id ? a : null, waiting: !!(waiting && waiting.id === b.id) });
  }
  // ---------- Freunde einladen: beide bekommen Kristalle ----------
  // Kristalle liegen beim Client; der Server ist nur die vertrauenswürdige Buchführung.
  // Schutz vor Betrug:
  //  1. Jeder Spieler braucht ein echtes, gekauftes Minecraft-Konto (Microsoft-Anmeldung) – Zweitkonten kosten Geld.
  //  2. Jedes Konto kann nur EINMAL einen Code einlösen, nie den eigenen.
  //  3. Gleiches Internet (gleiche IP) wie der Werber → kein Einlösen (typischer Trick mit Zweitkonto).
  //  4. Der Werber bekommt seine Kristalle erst, wenn der Freund mindestens 1 Stunde gespielt hat.
  //  5. Höchstens 10 belohnte Einladungen pro Monat.
  if (p === '/invite/me' && req.method === 'POST') {
    const me = await who(req); if (!me) return fail('Bitte neu anmelden', 401);
    const code = 'THHO-' + me.uuid.replace(/-/g, '').slice(0, 6).toUpperCase();
    await store.set(['invowner', code], me.uuid);
    await inviteSettle(me.uuid);
    const wait = (await store.get(['invwait', me.uuid])) || [];
    return json({ code, invited: (await store.get(['invcount', me.uuid])) || 0, collectable: (await store.get(['invpending', me.uuid])) || 0, waiting: wait.length,
      used: !!(await store.get(['invitedBy', me.uuid])), inviteeReward: INVITE_REWARD, inviterReward: INVITE_REWARD, needMinutes: INVITE_PLAY_MS / 60000, monthMax: INVITE_MONTH_MAX });
  }
  if (p === '/invite/redeem' && req.method === 'POST') {
    const me = await who(req); if (!me) return fail('Bitte neu anmelden', 401);
    if (await store.get(['invitedBy', me.uuid])) return fail('Du hast schon einen Einladungs-Code benutzt.');
    const code = String((await body(req)).code || '').trim().toUpperCase();
    if (!/^THHO-[A-Z0-9]{6}$/.test(code)) return fail('Das ist kein gültiger Code.');
    const owner = await store.get(['invowner', code]);
    if (!owner) return fail('Diesen Code gibt es nicht.', 404);
    if (owner === me.uuid) return fail('Deinen eigenen Code kannst du nicht benutzen.');
    const tag = await ipTag(req), ownerTag = await store.get(['ip', owner]);
    if (tag && ownerTag && tag === ownerTag) return fail('Ihr seid im selben Internet – Einladungen gelten nur für Freunde aus einem anderen Haushalt.');
    await store.set(['invitedBy', me.uuid], owner);
    await store.set(['invcount', owner], ((await store.get(['invcount', owner])) || 0) + 1);
    const wait = (await store.get(['invwait', owner])) || [];
    wait.push({ uuid: me.uuid, at: Date.now() });
    await store.set(['invwait', owner], wait.slice(-50), 1000 * 60 * 60 * 24 * 60);
    if (me.app) { // aus der Handy-App: Kristalle kommen über den Posteingang im Launcher/Spiel an
      const box = (await store.get(['inbox', me.uuid])) || [];
      box.push({ id: randomToken().slice(0, 12), from: 'THHO-App', kind: 'crystals', arg: INVITE_REWARD, at: Date.now() });
      await store.set(['inbox', me.uuid], box.slice(-30), 1000 * 60 * 60 * 24 * 7);
    }
    return json({ ok: true, reward: INVITE_REWARD });
  }
  if (p === '/invite/collect' && req.method === 'POST') {
    const me = await who(req); if (!me) return fail('Bitte neu anmelden', 401);
    await inviteSettle(me.uuid);
    const n = (await store.get(['invpending', me.uuid])) || 0;
    if (n > 0) await store.set(['invpending', me.uuid], 0);
    return json({ crystals: n });
  }
  if (p === '/livecfg' || p === '/entry' || p.startsWith('/rain/')) { try { return await extrasPublic(store, req, p); } catch (e) { return dbError(e); } }
  // Aktuelles Event (zeitlich begrenzte Aktion) – für alle sichtbar
  if (p === '/event') {
    const e = await store.get(['event']);
    const on = e && e.until > Date.now();
    return json({ event: on ? { id: e.id, name: e.name, type: e.type, accent: e.accent, banner: e.banner || '', items: e.items || [], until: e.until } : null });
  }
  // Aktuelle Ansage nur lesen (ohne den Posteingang zu leeren)
  if (p === '/announce/current') {
    const an = await store.get(['announce']);
    return json({ announce: an && an.until > Date.now() ? { id: an.id, text: an.text, title: an.title || '', from: an.by || '' } : null });
  }
  // Pro, das ein Admin vergeben oder entzogen hat (null = nichts festgelegt)
  if (p === '/grant' && req.method === 'POST') {
    const me = await who(req);
    if (!me) return fail('Bitte neu anmelden', 401);
    const g = await store.get(['grant', me.uuid]);
    return json({ pro: g ? !!g.pro : null });
  }
  // Eigener Posteingang (Geschenke und Aktionen von Admins): abholen und leeren
  if (p === '/inbox' && req.method === 'POST') {
    const me = await who(req);
    if (!me) return fail('Bitte neu anmelden', 401);
    const box = (await store.get(['inbox', me.uuid])) || [];
    if (box.length) await store.set(['inbox', me.uuid], [], 1000);
    const an = await store.get(['announce']);
    const announce = an && an.until > Date.now() ? { id: an.id, text: an.text, title: an.title || '', from: an.by || '' } : null;
    const [sp, r, lv] = [await spView(store, me.uuid, me.name), await rainNow(store), await liveNow(store)];
    const mk = (await maintNow(store) || {}).kick ? await maintFor(store, me) : null;
    return json({ items: box, announce, sp, ...(mk ? { maint: mk } : {}), rain: r ? { id: r.id, by: r.by, each: r.each, left: r.until - Date.now() } : null, lv: lv.rev });
  }

  return fail('Nicht gefunden', 404);
}

return handle;
