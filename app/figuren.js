'use strict';
/* global THREE, Preview3D, THHO_BILDER, THHO_EMOTES */
// 3D-Figuren der App. Ein Zeichner malt alle Figuren in normale Zeichenflächen (gleiche Technik wie auf der Website).
// Die großen 3D-Dateien werden erst geladen, wenn die App schon zu sehen ist. Ohne 3D erscheint ein normales Skin-Bild.
window.THHO_FIGUR = (function () {
  var RUHIG = matchMedia('(prefers-reduced-motion: reduce)').matches, zeichner = null, alle = [], bereit = null, kaputt = false, skins = {}, capeBogen = null;
  function skript(src) { return new Promise(function (ok, no) { var s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = no; document.head.append(s); }); }
  function bild(src) { return new Promise(function (ok, no) { var i = new Image(); if (/^http/.test(src)) i.crossOrigin = 'anonymous'; i.onload = function () { ok(i); }; i.onerror = no; i.src = src; }); }
  function laden() {
    return bereit = bereit || Promise.all([skript('../three.min.js'), skript('teile.js')]).then(function () { return Promise.all([skript('../preview3d.js'), skript('../emotes.js')]); }).then(function () { return Preview3D.ready; }).then(function () {
      var gl = document.createElement('canvas'), r = new THREE.WebGLRenderer({ canvas: gl, alpha: true, antialias: true });
      r.setPixelRatio(1); r.outputColorSpace = THREE.SRGBColorSpace; r.setSize(64, 64, false);
      zeichner = { renderer: r, male: function (p) {
        var w = p.canvas.width, h = p.canvas.height; if (!w || !h) return;
        if (gl.width < w || gl.height < h) r.setSize(Math.max(gl.width, w), Math.max(gl.height, h), false);
        r.setViewport(0, 0, w, h); r.setScissor(0, 0, w, h); r.setScissorTest(true); r.clear(); r.render(p.scene, p.camera);
        p.stift.clearRect(0, 0, w, h); p.stift.drawImage(gl, 0, gl.height - h, w, h, 0, 0, w, h);
      } };
      requestAnimationFrame(takt);
    }).catch(function (e) { kaputt = true; throw e; });
  }
  // Skin des Spielers; dünne Arme erkennt man an durchsichtigen Pixeln neben dem Arm
  function skin(uuid) {
    return skins[uuid] = skins[uuid] || bild('https://mc-heads.net/skin/' + encodeURIComponent(uuid)).catch(function () { return bild(THHO_BILDER.skins.steve); }).then(function (i) {
      var c = document.createElement('canvas'); c.width = i.width; c.height = i.height; var x = c.getContext('2d'); x.drawImage(i, 0, 0);
      var s = false; try { s = i.height === i.width && x.getImageData(54 * i.width / 64, 20 * i.width / 64, 1, 1).data[3] === 0; } catch (e) { }
      return { i: i, duenn: s };
    });
  }
  // Capes der Freunde und im Shop: Bild aus dem Bogen auf die Stelle legen, die das Spiel benutzt
  function cape(id) {
    capeBogen = capeBogen || Promise.all([bild('bilder-capes.webp'), fetch('bilder.json').then(function (r) { return r.json(); })]);
    return capeBogen.then(function (r) {
      var n = r[1].capes.ids.indexOf('c_' + id); if (n < 0) return null;
      var c = document.createElement('canvas'); c.width = 1024; c.height = 512; var x = c.getContext('2d'), sp = r[1].capes.sp;
      [16, 192].forEach(function (z) { x.drawImage(r[0], n % sp * 160, Math.floor(n / sp) * 256, 160, 256, z, 16, 160, 256); });
      return c;
    }).catch(function () { return null; });
  }
  var HALTUNG = {
    stolz: function (m, t) { m.rightArm.zRot = .42 + Math.sin(t * 1.3) * .03; m.rightArm.xRot = .3; m.rightLeg.xRot = -.14; m.leftLeg.xRot = .18; m.head.yRot = .12 + Math.sin(t * .7) * .1; },
    winken: function (m, t) { m.rightArm.xRot = -2.8; m.rightArm.zRot = -.35 + Math.sin(t * 5) * .22; m.leftArm.zRot = -.12; m.head.zRot = .06; },
    ruhig: function (m, t) { m.rightArm.zRot = .1 + Math.sin(t) * .02; m.leftArm.zRot = -.1 - Math.sin(t) * .02; m.head.yRot = Math.sin(t * .6) * .12; }
  };
  /** Figur zeigen oder ändern. o: { uuid, teile:[k_…], cape, emote, haltung, yaw, z (Abstand), y (Höhe), wiegen, ziehen } */
  function zeig(canvas, o) {
    canvas._soll = o;
    if (kaputt) return ersatz(canvas, o);
    laden().then(function () {
      if (canvas._soll !== o) return; // inzwischen wurde etwas anderes gewünscht
      var p = canvas._figur;
      if (!p) {
        p = canvas._figur = new Preview3D.Klasse(canvas, { thumb: true, zeichner: zeichner }); p.stift = canvas.getContext('2d'); p.auto = false; p.zug = 0; p.phase = Math.random() * 6; alle.push(p);
        if (o.ziehen) ziehen(canvas, p);
      }
      p.yaw0 = o.yaw == null ? -.4 : o.yaw; p.zoom = o.z || .9; p.focusY = o.y || 0; p.pitch = .06; p.wiegen = o.wiegen == null ? .12 : o.wiegen; if (o.dreh) { p.dreh = 1; p.zug = 0; }
      var E = o.emote && THHO_EMOTES[o.emote]; p.setCosmetics(o.teile || []); p.setEmote(E || { dur: 0, pose: HALTUNG[o.haltung || 'ruhig'] }, !!(E && E.walk));
      p.dirty = true;
      return Promise.all([skin(o.uuid || 'MHF_Steve'), o.cape ? cape(o.cape) : null]).then(function (r) { if (canvas._soll !== o) return; p.setSkin(r[0].i, r[0].duenn); p.setCape(r[1]); p.da = p.dirty = true; canvas.classList.add('da'); });
    }).catch(function () { ersatz(canvas, o); });
  }
  function ersatz(canvas, o) { canvas.classList.add('da'); canvas.style.background = 'center bottom / contain no-repeat url("https://mc-heads.net/body/' + encodeURIComponent(o.uuid || 'MHF_Steve') + '/300")'; }
  function ziehen(c, p) {
    var d = null; c.style.touchAction = 'pan-y';
    c.addEventListener('pointerdown', function (e) { d = { x: e.clientX, z: p.zug }; try { c.setPointerCapture(e.pointerId); } catch (x) { } });
    c.addEventListener('pointermove', function (e) { if (d) { p.zug = d.z + (e.clientX - d.x) * .012; p.dirty = true; } });
    ['pointerup', 'pointercancel'].forEach(function (n) { c.addEventListener(n, function () { d = null; }); });
  }
  var zuletzt = 0;
  function takt(n) {
    requestAnimationFrame(takt);
    if (document.hidden || n - zuletzt < 30) return; // höchstens 30 Bilder pro Sekunde, schont den Akku
    zuletzt = n;
    alle = alle.filter(function (p) { return p.canvas.isConnected; });
    alle.forEach(function (p) {
      var c = p.canvas; if (!p.da || !c.offsetParent) return;
      var b = c.getBoundingClientRect(); if (b.bottom < 0 || b.top > innerHeight) return;
      var d = Math.min(2, devicePixelRatio || 1), w = Math.round(c.clientWidth * d), h = Math.round(c.clientHeight * d);
      if (c.width !== w || c.height !== h) { c.width = w; c.height = h; p.resize(); p.dirty = true; }
      if (RUHIG && !p.dirty) return;
      if (p.dreh > 0) p.dreh = Math.max(0, p.dreh - .045); 
      var k = p.dreh || 0; p.yaw = p.yaw0 + p.zug + (RUHIG ? 0 : Math.sin(n / 1000 * .8 + p.phase) * p.wiegen - k * k * 6.283); p.dirty = false; p.frame();
    });
  }
  return { zeig: zeig, laden: laden };
})();
