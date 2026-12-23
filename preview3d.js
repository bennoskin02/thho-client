'use strict';
/* global THREE */
// Echte 3D-Vorschau wie ingame: Minecraft-Spielermodell mit Skin, Cape, Emotes und THHO-Kosmetik.
// Alles wird in Minecraft-Modellkoordinaten gebaut (Y nach unten, vorne = -Z) und nur die Wurzel gedreht.
(function () {
  if (typeof THREE === 'undefined') return;
  const MATS = new Map();
  function colorMat(hex, glow) {
    const key = hex + (glow ? 'g' : '');
    if (MATS.has(key)) return MATS.get(key);
    const n = parseInt(hex.slice(1), 16), a = (n & 255) / 255;
    const col = new THREE.Color(((n >>> 24) & 255) / 255, ((n >>> 16) & 255) / 255, ((n >>> 8) & 255) / 255);
    const opts = { color: col, transparent: a < 0.999, opacity: a, depthWrite: a >= 0.999 };
    const m = glow ? new THREE.MeshBasicMaterial(opts) : new THREE.MeshLambertMaterial(opts);
    MATS.set(key, m);
    return m;
  }
  const BOX = new THREE.BoxGeometry(1, 1, 1);
  // Alle Quader eines Teils zu wenigen Meshes zusammenfassen (schnell, auch bei hunderten Quadern)
  const FACE6 = [[[1, 0, 0], [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]]], [[-1, 0, 0], [[0, 0, 1], [0, 1, 1], [0, 1, 0], [0, 0, 0]]],
    [[0, 1, 0], [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]]], [[0, -1, 0], [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]]],
    [[0, 0, 1], [[1, 0, 1], [1, 1, 1], [0, 1, 1], [0, 0, 1]]], [[0, 0, -1], [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]]]];
  const partCache = new WeakMap();
  // Blockbench-Modelle: Texturen einmal vorladen (cosmetics/<datei>.png), danach sofort zeichnen
  const TEX = new Map();
  /** Hochaufgelöste Bilder (Capes, Schilde) glatt verkleinern statt einzelne Pixel zu überspringen. */
  const weich = t => { t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = 4; };
  const texReady = Promise.all([...new Set(Object.values(window.THHO_COSMETICS?.items || {}).flatMap(it => (it.parts || []).map(p => p.tex).filter(Boolean)))].map(name => new Promise(res => {
    const img = new Image();
    img.onload = () => { const t = new THREE.Texture(img); t.magFilter = THREE.NearestFilter; t.minFilter = THREE.NearestFilter; t.colorSpace = THREE.SRGBColorSpace; if (img.width >= 512) weich(t); t.flipY = false; t.needsUpdate = true; TEX.set(name, t); res(); };
    img.onerror = () => res();
    img.src = window.THHO_BILDER.tex[name];
  })));
  function quadMeshes(part) {
    const pos = [], nor = [], uv = [], idx = [], q = part.quads;
    for (const f of q) {
      const base = pos.length / 3;
      for (let c = 0; c < 4; c++) { pos.push(f[c * 5], f[c * 5 + 1], f[c * 5 + 2]); uv.push(f[c * 5 + 3], f[c * 5 + 4]); nor.push(f[20], f[21], f[22]); }
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    const opts = { map: TEX.get(part.tex) || null, side: THREE.DoubleSide, transparent: true, alphaTest: 0.1, depthWrite: true };
    return [new THREE.Mesh(geo, part.glow ? new THREE.MeshBasicMaterial(opts) : new THREE.MeshLambertMaterial(opts))];
  }
  function partMeshes(part) {
    if (partCache.has(part)) return partCache.get(part).map(m => m.clone());
    if (part.tex && part.quads) {
      const ms = quadMeshes(part);
      if (TEX.has(part.tex)) partCache.set(part, ms);
      return ms.map(m => m.clone());
    }
    const buckets = { solid: [], clear: [] };
    for (const b of part.boxes) {
      const n = parseInt(b[6].slice(1), 16);
      (((n & 255) < 250) ? buckets.clear : buckets.solid).push(b);
    }
    const out = [];
    for (const [kind, boxes] of Object.entries(buckets)) {
      if (!boxes.length) continue;
      const pos = [], nor = [], col = [], idx = [];
      for (const [x0, y0, z0, x1, y1, z1, c] of boxes) {
        const n = parseInt(c.slice(1), 16);
        const r = ((n >>> 24) & 255) / 255, g = ((n >>> 16) & 255) / 255, bl = ((n >>> 8) & 255) / 255, a = (n & 255) / 255;
        const lin = v => Math.pow(v, 2.2); // sRGB → linear, damit die Farben wie ingame aussehen
        for (const [nv, corners] of FACE6) {
          const base = pos.length / 3;
          for (const [cx, cy, cz] of corners) {
            pos.push(cx ? x1 : x0, cy ? y1 : y0, cz ? z1 : z0); nor.push(...nv); col.push(lin(r), lin(g), lin(bl), a);
          }
          idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
      geo.setIndex(idx);
      const opts = { vertexColors: true, side: THREE.DoubleSide, transparent: kind === 'clear', depthWrite: kind !== 'clear' };
      const mat = part.glow ? new THREE.MeshBasicMaterial(opts) : new THREE.MeshLambertMaterial(opts);
      const mesh = new THREE.Mesh(geo, mat); if (kind === 'clear') mesh.renderOrder = 2;
      out.push(mesh);
    }
    partCache.set(part, out);
    return out.map(m => m.clone());
  }


  /** Quader mit Minecraft-Skin-UVs (u,v = Texturursprung des Würfels, w/h/d in Pixeln). */
  function skinBox(w, h, d, u, v, tw, th, inflate, mirror) {
    const g = new THREE.BoxGeometry(w + inflate * 2, h + inflate * 2, d + inflate * 2);
    const uv = g.attributes.uv, pos = g.attributes.position;
    const x0 = -(w + inflate * 2) / 2, y0 = -(h + inflate * 2) / 2, z0 = -(d + inflate * 2) / 2;
    const W = w + inflate * 2, H = h + inflate * 2, D = d + inflate * 2;
    // Reihenfolge der Flächen in BoxGeometry: +x, -x, +y, -y, +z, -z (je 4 Ecken)
    for (let f = 0; f < 6; f++) for (let k = 0; k < 4; k++) {
      const i = f * 4 + k;
      const lx = (pos.getX(i) - x0) / W, ly = (pos.getY(i) - y0) / H, lz = (pos.getZ(i) - z0) / D; // 0..1
      let px, py;
      switch (f) {
        case 0: px = u + d + w + lz * d; py = v + d + ly * h; break;           // +x = linke Seite
        case 1: px = u + (1 - lz) * d; py = v + d + ly * h; break;             // -x = rechte Seite
        case 2: px = u + d + w + lx * w; py = v + lz * d; break;               // +y = unten
        case 3: px = u + d + lx * w; py = v + (1 - lz) * d; break;             // -y = oben
        case 4: px = u + d + d + w + (1 - lx) * w; py = v + d + ly * h; break; // +z = hinten
        default: px = u + d + lx * w; py = v + d + ly * h;                     // -z = vorne
      }
      if (mirror) px = 2 * u + 2 * (d + w) - px; // alte 64×32-Skins: linke Seite gespiegelt
      uv.setXY(i, px / tw, 1 - py / th);
    }
    return g;
  }

  const PARTS = {
    head: { piv: [0, 0, 0], off: [-4, -8, -4], size: [8, 8, 8], uv: [0, 0], ov: [32, 0], inf: 0.5 },
    body: { piv: [0, 0, 0], off: [-4, 0, -2], size: [8, 12, 4], uv: [16, 16], ov: [16, 32], inf: 0.25 },
    rightArm: { piv: [-5, 2, 0], off: [-3, -2, -2], size: [4, 12, 4], uv: [40, 16], ov: [40, 32], inf: 0.25 },
    leftArm: { piv: [5, 2, 0], off: [-1, -2, -2], size: [4, 12, 4], uv: [32, 48], ov: [48, 48], inf: 0.25, legacy: [40, 16] },
    rightLeg: { piv: [-1.9, 12, 0], off: [-2, 0, -2], size: [4, 12, 4], uv: [0, 16], ov: [0, 32], inf: 0.25 },
    leftLeg: { piv: [1.9, 12, 0], off: [-2, 0, -2], size: [4, 12, 4], uv: [16, 48], ov: [0, 48], inf: 0.25, legacy: [0, 16] },
  };

  const hexC = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  const mixC = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  /** Glanz-Verlauf malen – gleiche Rechnung wie GlintTextures in der Mod. */
  function paintGlintCanvas(canvas, g, t) {
    const S = canvas.width, x = canvas.getContext('2d'), img = x.createImageData(S, S), d = img.data, cols = g.colors.map(hexC);
    const sample = p => { p -= Math.floor(p); const f = p * cols.length, i = Math.floor(f); let k = f - i; k = k * k * (3 - 2 * k); return mixC(cols[i % cols.length], cols[(i + 1) % cols.length], k); };
    const shinePos = (t * 0.35) % 1.6 - 0.3;
    for (let yy = 0; yy < S; yy++) for (let xx = 0; xx < S; xx++) {
      const u = xx / S - 0.5, v = yy / S;
      let c = sample(u * 0.35 + v * 0.9 + Math.sin(u * 6 + t * 0.7) * 0.04 - t * g.speed), a = g.alpha * 0.42;
      if (g.shine) { const dd = ((u * 0.3 + v) - shinePos) / 0.08, k = Math.exp(-dd * dd); c = mixC(c, [255, 255, 255], k * 0.5); a = Math.min(0.7, a + k * 0.2); }
      if (g.sparkle) { const h = Math.imul(xx, 73856093) ^ Math.imul(yy, 19349663); const ph = ((h >>> 8) & 1023) / 1023, tw = Math.sin(t * 1.7 + ph * 6.283); if (((h >>> 3) & 63) === 0 && tw > 0.7) { const q = Math.min(1, (tw - 0.7) * 3); c = mixC(c, [255, 255, 255], q); a = Math.min(0.8, a + q * 0.25); } }
      const o = (yy * S + xx) * 4; d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2]; d[o + 3] = Math.round(Math.max(0, Math.min(1, a)) * 255);
    }
    x.putImageData(img, 0, 0);
  }
  class Preview3D {
    constructor(canvas, { thumb = false, zeichner = null } = {}) {
      this.zeichner = zeichner;
      this.canvas = canvas;
      this.renderer = zeichner ? zeichner.renderer : new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, preserveDrawingBuffer: thumb });
      if (!zeichner) this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.scene = new THREE.Scene();
      this.camera = new THREE.PerspectiveCamera(30, 1, 1, 400);
      this.scene.add(new THREE.AmbientLight(0xffffff, 1.55));
      const sun = new THREE.DirectionalLight(0xffffff, 1.6); sun.position.set(-20, 40, 50); this.scene.add(sun);
      const back = new THREE.DirectionalLight(0xbfd4ff, 0.5); back.position.set(30, 10, -40); this.scene.add(back);
      // Wurzel: Minecraft-Koordinaten → three.js (180° um X)
      this.turn = new THREE.Group(); this.scene.add(this.turn);
      this.root = new THREE.Group(); this.root.scale.set(1, -1, -1); this.turn.add(this.root);
      this.model = new THREE.Group(); this.root.add(this.model);
      this.bones = {};
      for (const k of Object.keys(PARTS)) {
        const g = new THREE.Group(); g.position.set(...PARTS[k].piv); g.rotation.order = 'ZYX';
        this.model.add(g); this.bones[k] = g;
      }
      this.yaw = -0.45; this.pitch = 0.08; this.auto = !thumb; this.zoom = 1;
      this.cosm = []; this.cosmKey = ''; this.emote = null; this.walk = false; this.start = performance.now() / 1000;
      this.capeFrames = 1;
      if (!thumb) this.bindDrag();
      this.resize();
    }
    resize() {
      const w = this.canvas.clientWidth || this.canvas.width, h = this.canvas.clientHeight || this.canvas.height;
      if (!w || !h) return;
      if (!this.zeichner) this.renderer.setSize(w, h, false);
      this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    }
    bindDrag() {
      let down = null;
      this.canvas.addEventListener('pointerdown', e => { down = { x: e.clientX, y: e.clientY, yaw: this.yaw, pitch: this.pitch }; this.auto = false; this.canvas.setPointerCapture(e.pointerId); });
      this.canvas.addEventListener('pointermove', e => { if (!down) return; this.yaw = down.yaw + (e.clientX - down.x) * 0.012; this.pitch = Math.max(-0.5, Math.min(0.6, down.pitch + (e.clientY - down.y) * 0.006)); });
      const up = () => { down = null; clearTimeout(this.autoT); this.autoT = setTimeout(() => { this.auto = true; }, 3500); };
      this.canvas.addEventListener('pointerup', up); this.canvas.addEventListener('pointercancel', up);
      this.canvas.addEventListener('wheel', e => { e.preventDefault(); this.zoom = Math.max(0.6, Math.min(1.6, this.zoom * (e.deltaY > 0 ? 1.08 : 0.92))); }, { passive: false });
      this.canvas.style.cursor = 'grab';
    }
    /** Skin setzen (Image). */
    setSkin(img, slim) {
      const key = (img?.src || '') + slim;
      if (key === this.skinKey) return;
      this.skinKey = key;
      const tex = new THREE.Texture(img); tex.magFilter = THREE.NearestFilter; tex.minFilter = THREE.NearestFilter; tex.colorSpace = THREE.SRGBColorSpace; tex.needsUpdate = true;
      const modern = img.height >= 64, TH = modern ? 64 : 32;
      const base = new THREE.MeshLambertMaterial({ map: tex, alphaTest: 0.5 });
      const over = new THREE.MeshLambertMaterial({ map: tex, transparent: true, alphaTest: 0.05, side: THREE.DoubleSide, depthWrite: true });
      const skinMeshes = this.skinMeshes = [];
      for (const [k, p] of Object.entries(PARTS)) {
        const bone = this.bones[k];
        for (const c of [...bone.children]) if (c.userData.skin || c.userData.glint) { bone.remove(c); if (c.userData.skin) c.geometry.dispose(); }
        const arm = k.endsWith('Arm'), w = arm && slim ? 3 : p.size[0];
        const offX = arm && slim ? (k === 'rightArm' ? -2 : -1) : p.off[0];
        const legacyLeft = !modern && p.legacy;
        const uv = legacyLeft ? p.legacy : p.uv;
        const g1 = skinBox(w, p.size[1], p.size[2], uv[0], uv[1], 64, TH, 0, legacyLeft);
        const m1 = new THREE.Mesh(g1, base); m1.userData.skin = true; skinMeshes.push(m1);
        m1.position.set(offX + w / 2, p.off[1] + p.size[1] / 2, p.off[2] + p.size[2] / 2);
        bone.add(m1);
        if (modern || k === 'head') {
          const g2 = skinBox(w, p.size[1], p.size[2], p.ov[0], p.ov[1], 64, TH, p.inf, false);
          const m2 = new THREE.Mesh(g2, over); m2.userData.skin = true; m2.position.copy(m1.position); m2.renderOrder = 1; skinMeshes.push(m2);
          bone.add(m2);
        }
      }
      this.rebuildGlint();
    }
    /** Glanz: dieselben Skin-Formen noch einmal mit einem fließenden Farbverlauf darüber. */
    rebuildGlint() {
      for (const m of this.glintMeshes || []) m.parent && m.parent.remove(m);
      this.glintMeshes = [];
      if (!this.glint || !this.skinMeshes) return;
      if (!this.glintCanvas) {
        this.glintCanvas = document.createElement('canvas'); this.glintCanvas.width = this.glintCanvas.height = 128;
        this.glintTex = new THREE.CanvasTexture(this.glintCanvas); this.glintTex.colorSpace = THREE.SRGBColorSpace; this.glintTex.magFilter = THREE.LinearFilter;
        this.glintMat = new THREE.MeshBasicMaterial({ map: this.glintTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
      }
      for (const m of this.skinMeshes) {
        const g = new THREE.Mesh(m.geometry, this.glintMat); g.position.copy(m.position); g.renderOrder = 3; g.userData.glint = true;
        m.parent.add(g); this.glintMeshes.push(g);
      }
      this.paintGlint(performance.now() / 1000, true);
    }
    paintGlint(t, force) {
      if (!this.glint || (!force && t - (this.glintAt || 0) < 0.033)) return;
      this.glintAt = t;
      paintGlintCanvas(this.glintCanvas, this.glint, t);
      this.glintTex.needsUpdate = true;
    }
    /** Cape (Bild mit Animationsbildern untereinander) oder null. */
    setCape(img) {
      if (this.capeMesh) { this.bones.body.remove(this.capeMesh); this.capeMesh = null; }
      if (!img) return;
      const frames = Math.max(1, Math.round(img.height / (img.width / 2)));
      const tex = new THREE.Texture(img); tex.magFilter = THREE.NearestFilter; tex.minFilter = THREE.NearestFilter; tex.colorSpace = THREE.SRGBColorSpace; tex.needsUpdate = true;
      if (img.width > 128) weich(tex);
      tex.repeat.set(1, 1 / frames); tex.offset.set(0, 1 - 1 / frames);
      const g = skinBox(10, 16, 1, 0, 0, 64, 32, 0, false);
      const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ map: tex }));
      const grp = new THREE.Group(); grp.position.set(0, 0, 2); grp.rotation.x = 0.12; // hängt leicht nach hinten
      m.position.set(0, 8, 0.5); grp.add(m);
      this.bones.body.add(grp); this.capeMesh = grp; this.capeTex = tex; this.capeFrames = frames;
    }
    /** Kosmetik-IDs (aus THHO_COSMETICS). */
    setCosmetics(ids) {
      const key = (ids || []).join(',');
      if (key === this.cosmKey) return;
      this.cosmKey = key;
      for (const g of this.cosm) g.parent.remove(g);
      this.cosm = [];
      const DB = window.THHO_COSMETICS?.items || {};
      this.glint = null;
      for (const id of ids || []) { const def = DB[id]; if (def?.glint) this.glint = def.glint; }
      this.rebuildGlint();
      for (const id of ids || []) {
        const def = DB[id]; if (!def) continue;
        for (const part of def.parts) for (const side of part.mirror ? [-1, 1] : [1]) {
          const outer = new THREE.Group();
          const inner = new THREE.Group(); inner.rotation.order = 'YZX'; outer.add(inner);
          for (const m of partMeshes(part)) inner.add(m);
          outer.userData = { part, side, inner };
          (this.bones[part.bone] || this.bones.body).add(outer);
          this.cosm.push(outer);
        }
      }
    }
    setEmote(emote, walk) { if (emote !== this.emote) this.start = performance.now() / 1000; this.emote = emote || null; this.walk = !!walk; }
    pose(t) {
      const p = (k) => ({ xRot: 0, yRot: 0, zRot: 0, x: PARTS[k].piv[0], y: PARTS[k].piv[1], z: PARTS[k].piv[2] });
      const m = { head: p('head'), body: p('body'), rightArm: p('rightArm'), leftArm: p('leftArm'), rightLeg: p('rightLeg'), leftLeg: p('leftLeg'), lift: 0 };
      // leichte Idle-Bewegung wie ingame
      m.rightArm.zRot = 0.06 + Math.sin(t * 1.1) * 0.03; m.leftArm.zRot = -0.06 - Math.sin(t * 1.1) * 0.03;
      m.rightArm.xRot = Math.sin(t * 0.9) * 0.04; m.leftArm.xRot = -Math.sin(t * 0.9) * 0.04;
      const e = this.emote;
      let et = t;
      if (e && e.dur > 0) et = Math.min(t % (e.dur + 0.8), e.dur);
      if (this.walk || e?.walk) {
        const w = Math.sin(t * 6);
        m.rightLeg.xRot = w * 0.7; m.leftLeg.xRot = -w * 0.7; m.rightArm.xRot = -w * 0.55; m.leftArm.xRot = w * 0.55;
      }
      if (e) { try { e.pose(m, et); } catch {} }
      return m;
    }
    frame() {
      const now = performance.now() / 1000, t = now - this.start;
      const m = this.pose(t);
      for (const k of Object.keys(PARTS)) { const b = this.bones[k], r = m[k]; b.rotation.set(r.xRot, r.yRot, r.zRot); b.position.set(r.x, r.y, r.z); }
      this.model.position.y = -(m.lift || 0);
      for (const g of this.cosm) {
        const { part, side, inner } = g.userData;
        let [rx, ry, rz] = part.rot, dy = 0, sy = 1, sc = 1;
        for (const a of part.anim || []) {
          const w = Math.sin(now * a.speed + (a.phase || 0)) * a.amp;
          if (a.type === 'flap') ry += w; else if (a.type === 'sway') rz += w; else if (a.type === 'tilt') rx += w; else if (a.type === 'bob') dy += w;
          else if (a.type === 'spin') ry += now * a.speed + (a.phase || 0); else if (a.type === 'flicker') sy *= 1 + Math.abs(w); else if (a.type === 'pulse') sc *= 1 + w;
        }
        g.position.set(part.pivot[0] * side, part.pivot[1] + dy, part.pivot[2]);
        inner.rotation.set(rx, side * ry, side * rz);
        inner.scale.set(side * sc, sy * sc, sc);
      }
      if (this.capeMesh && this.capeFrames > 1) {
        const f = Math.floor((Date.now() % 3200) / 3200 * this.capeFrames);
        this.capeTex.offset.y = 1 - (f + 1) / this.capeFrames;
      }
      const dt = Math.min(0.1, now - (this._last || now)); this._last = now;
      if (this.auto) this.yaw += 0.36 * dt; // gleichmäßig, egal wie viele Bilder pro Sekunde
      this.paintGlint(now);
      this.turn.rotation.y = this.yaw;
      const dist = 96 * this.zoom;
      this.camera.position.set(0, 4 + Math.sin(this.pitch) * dist, Math.cos(this.pitch) * dist);
      this.camera.position.y += -4.5 + (this.focusY || 0);
      this.camera.lookAt(0, -4.5 + (this.focusY || 0), 0);
      if (this.zeichner) this.zeichner.male(this); else this.renderer.render(this.scene, this.camera);
    }
    /** Für Vorschaubilder: eine Ansicht als PNG. */
    snapshot(yaw = -0.5) {
      this.yaw = yaw; this.auto = false; this.resize(); this.frame();
      return this.canvas.toDataURL('image/png');
    }
  }

  // Ein Takt für alle sichtbaren 3D-Vorschauen
  const live = new Set();
  function loop() {
    for (const p of live) {
      if (!p.canvas.isConnected) { live.delete(p); continue; }
      if (!p.canvas.offsetParent) continue;
      const cw = p.canvas.clientWidth, ch = p.canvas.clientHeight;
      if (Math.abs(cw - (p._w || 0)) > 4 || Math.abs(ch - (p._h || 0)) > 4) { p._stable = (p._stable || 0) + 1; if (p._stable > 8 || !p._w) { p._w = cw; p._h = ch; p._stable = 0; p.resize(); } } else p._stable = 0;
      p.frame();
    }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
  window.Preview3D = {
    Klasse: Preview3D,
    ready: texReady,
    create(canvas) { const p = new Preview3D(canvas); live.add(p); return p; },
    thumbs: null,
    /** Gemeinsamer Renderer für statische Vorschaubilder (Kacheln). */
    thumb(img, slim, cosm, { yaw = -0.5, focus = 0, zoom = 1 } = {}) {
      if (!this.thumbs) { const c = document.createElement('canvas'); c.width = 240; c.height = 300; c.style.width = '240px'; c.style.height = '300px'; this.thumbs = new Preview3D(c, { thumb: true }); this.thumbs.renderer.setSize(240, 300, false); this.thumbs.camera.aspect = 240 / 300; this.thumbs.camera.updateProjectionMatrix(); }
      const p = this.thumbs;
      p.setSkin(img, slim); p.setCape(null); p.setCosmetics(cosm); p.setEmote(null); p.start = performance.now() / 1000 - 0.3;
      p.focusY = focus; p.zoom = zoom; p.yaw = yaw; p.auto = false; p.frame();
      return p.canvas.toDataURL('image/png');
    },
  };
})();
