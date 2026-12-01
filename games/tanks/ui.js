// ===== Интерфейс игры «Танчики» =====
// Все надписи берутся из словаря (games/tanks/ru.js). Стартовый экран и окна — разметкой, арена — на холсте (canvas).
// Партия с ботами идёт в браузере: движок games/tanks/logic.js (Tanks), боты games/tanks/bot.js (TanksBot).
// Игрок — танк 0. Управление — одна кнопка: «Огонь» под ареной, нажатие на саму арену или пробел.
var CATALOG_URL = '../../index.html';
var tr = function (key, params) { return window.I18n.t('games.tanks.' + key, params); };
var T = window.Tanks, B = window.TanksBot, W = window.PlatformWallet;
var appEl = document.getElementById('app');
var WIN_REWARD = { easy: 150, medium: 250, expert: 400 };       // за победу в партии против ботов; за день не больше PlatformWallet.CONFIG.rewardCaps['tanks-<уровень>']
var COLORS = ['oklch(0.62 0.21 27)', 'oklch(0.6 0.16 250)', 'oklch(0.66 0.17 145)', 'oklch(0.8 0.15 90)', 'oklch(0.58 0.18 305)', 'oklch(0.72 0.16 55)'];

var app = { screen: 'start', players: 4, level: 'medium', rules: false, confirm: false, game: null };

function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function fmt(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' '); }
function reduced() { try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } }

// ===== Значки =====
function themeButtonHtml() {
  var dark = window.PlatformTheme.isDark();
  var icon = dark
    ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>'
    : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 13.2A8.5 8.5 0 1 1 10.8 3a6.7 6.7 0 0 0 10.2 10.2z"/></svg>';
  return '<button class="theme-btn" data-act="theme" aria-label="' + esc(window.I18n.t(dark ? 'theme.toLight' : 'theme.toDark')) + '">' + icon + '</button>';
}
var GRID_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="4" y="4" width="6.5" height="6.5" rx="2"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="2"/>' +
  '<rect x="4" y="13.5" width="6.5" height="6.5" rx="2"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="2"/></svg>';
function catalogLinkHtml() { return '<a class="theme-btn" href="' + CATALOG_URL + '" data-leave aria-label="' + esc(tr('toCatalog')) + '" title="' + esc(tr('toCatalog')) + '">' + GRID_SVG + '</a>'; }

// Танк картинкой (для логотипа и «Помощи»): цвет, угол в градусах (0 — вправо)
function tankSvg(color, deg, size) {
  return '<svg class="tk" viewBox="-20 -20 40 40" width="' + size + '" height="' + size + '" aria-hidden="true"><g transform="rotate(' + deg + ')">' +
    '<rect x="-14" y="-12" width="28" height="7" rx="2.5" class="tread"/><rect x="-14" y="5" width="28" height="7" rx="2.5" class="tread"/>' +
    '<rect x="-12" y="-8" width="24" height="16" rx="4" fill="' + color + '"/><rect x="2" y="-2.2" width="16" height="4.4" rx="1.6" class="barrel"/>' +
    '<circle r="6.5" fill="' + color + '" class="turret"/></g></svg>';
}
var LOGO = '<div class="logo-tk" aria-hidden="true">' + tankSvg(COLORS[0], -20, 46) + tankSvg(COLORS[1], 200, 46) + '</div>';

// ===== Старт =====
function segHtml(act, items, sel, label) {
  return '<div class="modes seg">' + items.map(function (it) { return '<button class="mode-btn" data-act="' + act + '" data-v="' + it + '" aria-pressed="' + (String(sel) === String(it)) + '">' + esc(label(it)) + '</button>'; }).join('') + '</div>';
}
function startHtml() {
  return '<div class="start"><div class="brand-row"><div class="brand">' + LOGO + '<h1>' + esc(tr('title')) + '</h1></div>' +
    '<div class="top-actions">' + catalogLinkHtml() + themeButtonHtml() + '</div></div>' +
    '<div class="muted-text">' + esc(tr('sub')) + '</div>' +
    '<div class="field"><div class="field-title">' + esc(tr('start.players')) + '</div>' + segHtml('players', [2, 3, 4, 5, 6], app.players, function (n) { return String(n); }) + '</div>' +
    '<div class="field"><div class="field-title">' + esc(tr('start.level')) + '</div>' + segHtml('level', ['easy', 'medium', 'expert'], app.level, function (l) { return tr('start.level.' + l); }) + '</div>' +
    '<div class="start-actions"><button class="btn-play" data-act="play">' + esc(tr('start.play')) + '</button><button class="btn-secondary wide" data-act="rules">' + esc(tr('rules.button')) + '</button></div></div>';
}

// ===== Помощь =====
function rulesHtml() {
  var star = '<svg viewBox="-10 -10 20 20" width="34" height="34" aria-hidden="true"><rect x="-9" y="-9" width="18" height="18" rx="3" class="crate-b"/><path d="M0-5 1.5-1.5 5.2-1.5 2.2 1 3.3 4.8 0 2.6-3.3 4.8-2.2 1-5.2-1.5-1.5-1.5Z" class="star"/></svg>';
  return '<div class="scrim"><div class="modal rules-modal" role="dialog" aria-modal="true" aria-label="' + esc(tr('rules.title')) + '"><h2>' + esc(tr('rules.title')) + '</h2>' +
    '<div class="rv"><p class="rv-intro">' + esc(tr('rules.v.intro')) + '</p>' +
    '<div class="rv-card"><div class="rv-flow rv-arena"><span class="ex-tank">' + tankSvg(COLORS[0], 0, 48) + '<i class="ex-shot"></i><i class="ex-move">➜</i></span>' +
      '<span class="ex-tank">' + tankSvg(COLORS[1], 150, 48) + '<i class="ex-spin">↻</i></span></div><p>' + esc(tr('rules.v.ex')) + '</p></div>' +
    '<div class="rv-card"><div class="rv-head"><span class="rv-icons">' + star + pickupSvg('shield') + pickupSvg('bounce') + pickupSvg('speed') + '</span></div><p>' + esc(tr('rules.v.crates')) + '</p></div>' +
    '<ul class="rv-notes"><li>' + esc(tr('rules.v.buffs')) + '</li><li>' + esc(tr('rules.v.lives')) + '</li><li>' + esc(tr('rules.v.win')) + '</li></ul></div>' +
    '<button class="btn primary full" data-act="closeRules">' + esc(tr('rules.close')) + '</button></div></div>';
}
function pickupSvg(kind) {
  var icon = kind === 'shield' ? '<path d="M0-5.5 5-3.5V0c0 3-2.2 5-5 6-2.8-1-5-3-5-6v-3.5Z" fill="#fff"/>'
    : kind === 'bounce' ? '<path d="M-5 4-1.5-4 1.5 2 5-4" fill="none" stroke="#fff" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>'
      : '<path d="M1.5-6-4 1h3.5L-1.5 6 4-1H.5Z" fill="#fff"/>';
  return '<svg viewBox="-10 -10 20 20" width="34" height="34" aria-hidden="true"><circle r="9" class="pk-' + kind + '"/>' + icon + '</svg>';
}

// ===== Партия против ботов =====
function newGame() {
  var n = app.players, list = n > 4 ? T.BIG_MAPS : T.MAPS;
  var st = T.create({ players: n, seed: (Math.random() * 4294967295) >>> 0, map: Math.floor(Math.random() * list.length) });
  var g = { st: st, level: app.level, brains: [], hold: false, fx: [], reward: null, paid: false, shownOver: false, flash: { text: tr('round', { n: 1 }), t: 1.2 }, hud: '' };
  // Характер каждого бота выпадает случайно (могут и совпасть)
  var chars = ['angry', 'angry', 'normal', 'cautious'];          // злой выпадает чаще: 50 %, обычный и осторожный — по 25 %
  g.chars = [];
  for (var i = 1; i < n; i++) { g.chars[i] = chars[Math.floor(Math.random() * chars.length)]; g.brains[i] = B.create(app.level, g.chars[i]); }
  if (W) { W.markPlayed(); W.countPlay('tanks'); }
  return g;
}
function settle(g) {
  if (g.paid || !g.st.over) return;
  g.paid = true;
  if (g.st.winner === 0 && W) { var src = 'tanks-' + g.level, r = W.reward(src, WIN_REWARD[g.level], Date.now()); W.countWin(src); g.reward = { granted: r.granted, capped: r.capped }; }
}
function tankName(i) { return i === 0 ? tr('you') : tr('color.' + i); }

// ===== Экран партии =====
function gameHtml() {
  return '<div class="game"><div class="g-top"><button class="theme-btn" data-act="exit" aria-label="' + esc(tr('exit')) + '">✕</button>' +
    '<div class="g-round" id="g-round"></div>' +
    '<div class="top-actions"><button class="theme-btn" data-act="rules" aria-label="' + esc(tr('rules.button')) + '">?</button>' + themeButtonHtml() + '</div></div>' +
    '<div class="hud" id="hud"></div>' +
    '<div class="arena-wrap" id="arena-wrap"><canvas id="arena" role="img" aria-label="' + esc(tr('arena')) + '"></canvas><div class="flash" id="flash" aria-live="polite"></div></div>' +
    '<button class="fire" id="fire" aria-label="' + esc(tr('fireHint')) + '"><span>' + esc(tr('fire')) + '</span></button>' +
    '<button class="fire skip" id="skip" data-act="skip" hidden>' + esc(tr('skip')) + '</button></div>';
}
function hudHtml(g) {
  return g.st.tanks.map(function (t) {
    var ammo = '', lives = '';
    for (var a = 0; a < T.C.AMMO; a++) ammo += '<i class="' + (a < t.ammo ? 'on' : '') + '"></i>';
    for (var l = 0; l < T.C.LIVES; l++) lives += '<i class="' + (t.alive && l < t.lives ? 'on' : '') + '"></i>';
    return '<div class="hud-p' + (t.alive ? '' : ' out') + (t.id === 0 ? ' me' : '') + '" style="--c:' + COLORS[t.id] + '"><span class="dot"></span><b>' + esc(tankName(t.id)) + '</b><span class="wins">' + t.score + '</span>' +
      '<span class="lives" aria-label="' + esc(tr('lives', { n: t.alive ? t.lives : 0 })) + '">' + lives + '</span><span class="ammo" aria-label="' + esc(tr('ammo', { n: t.ammo })) + '">' + ammo + '</span></div>';
  }).join('');
}
function overHtml(g) {
  var st = g.st, win = st.winner === 0;
  var score = st.tanks.map(function (t) { return t.score; }).join(' : ');
  var reward = '';
  if (g.reward) {
    var p = { n: fmt(g.reward.granted), unit: window.I18n.plural(g.reward.granted, 'wallet.unit') };
    reward = '<p class="reward" role="status">' + esc(g.reward.granted <= 0 ? tr('over.cap.reached') : (g.reward.capped ? tr('over.cap.cut', p) : tr('over.reward', p))) + '</p>';
  }
  return '<div class="scrim"><div class="modal over ' + (win ? 'win' : 'lose') + '" role="alertdialog" aria-modal="true"><h2>' + esc(win ? tr('over.win') : tr('over.lose', { name: tankName(st.winner) })) + '</h2>' +
    '<p>' + esc(tr('over.text', { score: score })) + '</p>' + reward +
    '<button class="btn primary full" data-act="again">' + esc(tr('over.again')) + '</button><button class="btn full" data-act="menu">' + esc(tr('over.menu')) + '</button></div></div>';
}
function modalHtml() {
  var out = '';
  if (app.screen === 'game' && app.game && app.game.st.over && app.game.shownOver) out += overHtml(app.game);
  if (app.confirm) out += '<div class="scrim"><div class="modal" role="alertdialog" aria-modal="true"><h2>' + esc(tr('confirm.title')) + '</h2><p>' + esc(tr('confirm.text')) + '</p><div class="row"><button class="btn primary" data-act="stay">' + esc(tr('confirm.stay')) + '</button><button class="btn" data-act="menu">' + esc(tr('confirm.ok')) + '</button></div></div></div>';
  if (app.rules) out += rulesHtml();
  return out;
}
function paused() { return app.rules || app.confirm || document.hidden; }

function render() {
  appEl.innerHTML = '<div class="screen">' + (app.screen === 'game' && app.game ? gameHtml() : startHtml()) + '</div>' + modalHtml();
  if (app.screen === 'game' && app.game) { app.game.hud = ''; updateHud(); fitArena(); bindFire(); draw(); }      // счёт — до размера арены: от его высоты зависит, сколько места остаётся
}

// ===== Холст: размер и цвета =====
var cv = null, cx = null, cell = 20, palette = {};
function readPalette() {
  var cs = getComputedStyle(document.documentElement);
  ['floor', 'floor2', 'wall', 'wallTop', 'crate', 'crateLine', 'crateB', 'bush', 'bushDark', 'bullet', 'tread', 'barrel'].forEach(function (k) { palette[k] = cs.getPropertyValue('--tk-' + k).trim() || '#888'; });
}
function fitArena() {
  cv = document.getElementById('arena'); if (!cv) return;
  cx = cv.getContext('2d');
  var wrap = document.getElementById('arena-wrap'), st = app.game.st;
  var top = wrap.getBoundingClientRect().top, fireH = 96;
  var maxW = Math.min(wrap.clientWidth, 720), maxH = Math.max(200, window.innerHeight - top - fireH);
  cell = Math.max(8, Math.floor(Math.min(maxW / st.w, maxH / st.h)));
  var dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.style.width = cell * st.w + 'px'; cv.style.height = cell * st.h + 'px';
  cv.width = Math.round(cell * st.w * dpr); cv.height = Math.round(cell * st.h * dpr);
  cx.setTransform(dpr, 0, 0, dpr, 0, 0);
  readPalette();
}

// ===== Рисование =====
function rr(x, y, w, h, r) { cx.beginPath(); cx.moveTo(x + r, y); cx.arcTo(x + w, y, x + w, y + h, r); cx.arcTo(x + w, y + h, x, y + h, r); cx.arcTo(x, y + h, x, y, r); cx.arcTo(x, y, x + w, y, r); cx.closePath(); }
function drawTank(t, alpha) {
  var s = cell;
  cx.save(); cx.globalAlpha = alpha; cx.translate(t.x * s, t.y * s); cx.rotate(t.angle);
  if (t.buffs.speed > 0) { cx.strokeStyle = COLORS[t.id]; cx.globalAlpha = alpha * 0.5; cx.lineWidth = s * 0.06; for (var k = -1; k <= 1; k++) { cx.beginPath(); cx.moveTo(-s * 0.45, k * s * 0.18); cx.lineTo(-s * 0.75, k * s * 0.18); cx.stroke(); } cx.globalAlpha = alpha; }
  cx.fillStyle = palette.tread;
  rr(-s * 0.36, -s * 0.33, s * 0.72, s * 0.17, s * 0.06); cx.fill();
  rr(-s * 0.36, s * 0.16, s * 0.72, s * 0.17, s * 0.06); cx.fill();
  cx.fillStyle = COLORS[t.id]; rr(-s * 0.3, -s * 0.22, s * 0.6, s * 0.44, s * 0.1); cx.fill();
  cx.fillStyle = palette.barrel; rr(s * 0.02, -s * 0.06, s * 0.44, s * 0.12, s * 0.04); cx.fill();
  cx.fillStyle = COLORS[t.id]; cx.beginPath(); cx.arc(0, 0, s * 0.17, 0, Math.PI * 2); cx.fill();
  cx.strokeStyle = 'rgba(0,0,0,.25)'; cx.lineWidth = s * 0.03; cx.stroke();
  cx.restore();
  if (t.buffs.shield > 0) { cx.save(); cx.globalAlpha = alpha * (t.buffs.shield < 1.5 ? 0.4 + 0.4 * Math.abs(Math.sin(performance.now() / 90)) : 0.8); cx.strokeStyle = 'oklch(0.75 0.13 230)'; cx.lineWidth = s * 0.07; cx.beginPath(); cx.arc(t.x * s, t.y * s, s * 0.5, 0, Math.PI * 2); cx.stroke(); cx.restore(); }
  if (t.buffs.bounce > 0) { cx.save(); cx.globalAlpha = alpha * 0.8; cx.setLineDash([s * 0.1, s * 0.08]); cx.strokeStyle = 'oklch(0.72 0.17 50)'; cx.lineWidth = s * 0.05; cx.beginPath(); cx.arc(t.x * s, t.y * s, s * 0.58, 0, Math.PI * 2); cx.stroke(); cx.restore(); }
}
function drawPickup(p) {
  var s = cell, x = p.x * s, y = p.y * s, r = s * 0.32 + Math.sin(performance.now() / 200) * s * 0.03;
  var col = { shield: 'oklch(0.6 0.15 240)', bounce: 'oklch(0.66 0.18 45)', speed: 'oklch(0.72 0.17 95)' }[p.kind];
  cx.save(); cx.fillStyle = col; cx.beginPath(); cx.arc(x, y, r, 0, Math.PI * 2); cx.fill();
  cx.strokeStyle = '#fff'; cx.fillStyle = '#fff'; cx.lineWidth = s * 0.07; cx.lineJoin = 'round'; cx.lineCap = 'round'; cx.translate(x, y); var k = s / 30;
  if (p.kind === 'shield') { cx.beginPath(); cx.moveTo(0, -5.5 * k); cx.lineTo(5 * k, -3.5 * k); cx.lineTo(5 * k, 0); cx.quadraticCurveTo(4 * k, 4.5 * k, 0, 6 * k); cx.quadraticCurveTo(-4 * k, 4.5 * k, -5 * k, 0); cx.lineTo(-5 * k, -3.5 * k); cx.closePath(); cx.fill(); }
  else if (p.kind === 'bounce') { cx.beginPath(); cx.moveTo(-5 * k, 4 * k); cx.lineTo(-1.5 * k, -4 * k); cx.lineTo(1.5 * k, 2 * k); cx.lineTo(5 * k, -4 * k); cx.stroke(); }
  else { cx.beginPath(); cx.moveTo(1.5 * k, -6 * k); cx.lineTo(-4 * k, 1 * k); cx.lineTo(-0.5 * k, 1 * k); cx.lineTo(-1.5 * k, 6 * k); cx.lineTo(4 * k, -1 * k); cx.lineTo(0.5 * k, -1 * k); cx.closePath(); cx.fill(); }
  cx.restore();
}
function draw() {
  if (!cx || !app.game) return;
  var g = app.game, st = g.st, s = cell, now = performance.now();
  cx.clearRect(0, 0, st.w * s, st.h * s);
  for (var y = 0; y < st.h; y++) {
    for (var x = 0; x < st.w; x++) {
      var ch = st.cells[y * st.w + x];
      cx.fillStyle = (x + y) % 2 ? palette.floor : palette.floor2; cx.fillRect(x * s, y * s, s + 0.5, s + 0.5);
      if (ch === '#') { cx.fillStyle = palette.wall; cx.fillRect(x * s, y * s, s + 0.5, s + 0.5); cx.fillStyle = palette.wallTop; cx.fillRect(x * s, y * s, s + 0.5, s * 0.22); }
      else if (ch === 'c' || ch === 'b') {
        var hp = st.crates[y * st.w + x], m = s * 0.08;
        cx.fillStyle = ch === 'b' ? palette.crateB : palette.crate; rr(x * s + m, y * s + m, s - 2 * m, s - 2 * m, s * 0.1); cx.fill();
        cx.strokeStyle = palette.crateLine; cx.lineWidth = Math.max(1, s * 0.06);
        if (ch === 'c') { cx.beginPath(); cx.moveTo(x * s + m * 2, y * s + m * 2); cx.lineTo(x * s + s - m * 2, y * s + s - m * 2); cx.moveTo(x * s + s - m * 2, y * s + m * 2); cx.lineTo(x * s + m * 2, y * s + s - m * 2); cx.stroke(); }
        else { cx.save(); cx.translate(x * s + s / 2, y * s + s / 2); cx.fillStyle = '#fff'; cx.beginPath(); for (var i = 0; i < 10; i++) { var a = -Math.PI / 2 + i * Math.PI / 5, r = i % 2 ? s * 0.12 : s * 0.27; cx.lineTo(Math.cos(a) * r, Math.sin(a) * r); } cx.closePath(); cx.fill(); cx.restore(); }
        if (hp < T.C.CRATE_HP) { cx.strokeStyle = 'rgba(0,0,0,.45)'; cx.beginPath(); cx.moveTo(x * s + s * 0.3, y * s + s * 0.15); cx.lineTo(x * s + s * 0.45, y * s + s * 0.45); cx.lineTo(x * s + s * 0.35, y * s + s * 0.7); cx.stroke(); }
      }
    }
  }
  st.pickups.forEach(drawPickup);
  st.tanks.forEach(function (t) {
    if (!t.alive) { cx.fillStyle = 'rgba(0,0,0,.22)'; cx.beginPath(); cx.arc(t.x * s, t.y * s, s * 0.32, 0, Math.PI * 2); cx.fill(); return; }
    var blink = t.safe > 0 && st.phase === 'play' ? (Math.floor(now / 110) % 2 ? 0.45 : 1) : 1;
    drawTank(t, blink);
  });
  cx.fillStyle = palette.bullet;
  st.bullets.forEach(function (b) { cx.beginPath(); cx.arc(b.x * s, b.y * s, Math.max(2, s * T.C.BULLET_R * 1.2), 0, Math.PI * 2); cx.fill(); });
  // Кусты поверх танков; свой танк в кустах виден полупрозрачным
  for (var y2 = 0; y2 < st.h; y2++) for (var x2 = 0; x2 < st.w; x2++) {
    if (st.cells[y2 * st.w + x2] !== '*') continue;
    var bx = x2 * s + s / 2, by = y2 * s + s / 2;
    cx.fillStyle = palette.bushDark; cx.beginPath(); cx.arc(bx, by + s * 0.06, s * 0.52, 0, Math.PI * 2); cx.fill();
    cx.fillStyle = palette.bush;
    [[-0.2, -0.15, 0.3], [0.2, -0.12, 0.28], [0, 0.18, 0.3], [-0.22, 0.2, 0.22], [0.24, 0.2, 0.22]].forEach(function (c) { cx.beginPath(); cx.arc(bx + c[0] * s, by + c[1] * s, c[2] * s, 0, Math.PI * 2); cx.fill(); });
  }
  var me = st.tanks[0];
  if (me.alive && T.inBush(st, me)) drawTank(me, 0.45);
  // Вспышки: попадания, выстрелы, разбитые ящики
  g.fx = g.fx.filter(function (f) {
    var k = (now - f.t0) / f.dur; if (k >= 1) return false;
    cx.save(); cx.globalAlpha = 1 - k; cx.fillStyle = f.color; cx.beginPath(); cx.arc(f.x * s, f.y * s, s * (f.r0 + (f.r1 - f.r0) * k), 0, Math.PI * 2); cx.fill(); cx.restore();
    return true;
  });
}
function addFx(e) {
  var t0 = performance.now(), f = function (x, y, r0, r1, dur, color) { if (!reduced()) app.game.fx.push({ x: x, y: y, r0: r0, r1: r1, dur: dur, color: color, t0: t0 }); };
  if (e.type === 'fire') f(e.x, e.y, 0.05, 0.22, 140, 'oklch(0.9 0.12 85)');
  else if (e.type === 'hit') f(e.x, e.y, 0.2, 0.8, 380, 'oklch(0.75 0.18 45)');
  else if (e.type === 'kill') { f(e.x, e.y, 0.3, 1.3, 600, 'oklch(0.7 0.2 35)'); f(e.x, e.y, 0.1, 0.7, 420, 'oklch(0.92 0.12 90)'); }
  else if (e.type === 'crate') f(e.x + 0.5, e.y + 0.5, 0.2, 0.9, 360, 'oklch(0.7 0.08 65)');
  else if (e.type === 'block' || e.type === 'pop' || e.type === 'bounce') f(e.x, e.y, 0.03, 0.18, 160, 'oklch(0.85 0.03 260)');
  else if (e.type === 'pickup') { var t = app.game.st.tanks[e.tank]; f(t.x, t.y, 0.3, 1, 400, 'oklch(0.9 0.1 200)'); }
}

// ===== Счёт, раунды, вспышки текста =====
function updateHud() {
  var g = app.game, el = document.getElementById('hud'); if (!el) return;
  var st = g.st, sig = st.tanks.map(function (t) { return [t.alive, t.lives, t.ammo, t.score].join(','); }).join('|');
  if (sig !== g.hud) { g.hud = sig; el.innerHTML = hudHtml(g); }
  var rd = document.getElementById('g-round');
  if (rd) { var txt = tr('round', { n: st.round }) + ' · ' + tr('score', { n: st.target }); if (rd.textContent !== txt) rd.textContent = txt; }
  var fl = document.getElementById('flash');
  if (fl) { var show = g.flash && g.flash.t > 0 ? g.flash.text : ''; if (fl.textContent !== show) fl.textContent = show; fl.classList.toggle('on', !!show); }
  // Ваш танк выбыл, а боты ещё воюют: вместо «Огня» — «Пропустить раунд»
  var out = !st.tanks[0].alive && st.phase === 'play' && !st.over, fb = document.getElementById('fire'), sb = document.getElementById('skip');
  if (fb && sb && sb.hidden === out) { sb.hidden = !out; fb.hidden = out; }
}
function onEvents(ev) {
  var g = app.game;
  ev.forEach(function (e) {
    addFx(e);
    if (e.type === 'roundEnd') g.flash = { text: e.winner === 0 ? tr('roundWin') : e.winner < 0 ? tr('roundNone') : tr('roundOther', { name: tankName(e.winner) }), t: T.C.ROUND_END };
    else if (e.type === 'round') g.flash = { text: tr('round', { n: e.round }), t: 1.1 };
    else if (e.type === 'over') settle(g);
  });
}

// ===== Игровой цикл =====
var last = 0, raf = 0;
function loop(ts) {
  raf = requestAnimationFrame(loop);
  var g = app.game;
  if (!g || app.screen !== 'game') { last = ts; return; }
  var dt = last ? Math.min(0.1, (ts - last) / 1000) : 0; last = ts;
  if (!paused() && !(g.st.over && g.shownOver)) {
    var inputs = { 0: g.hold };
    for (var i = 1; i < g.st.tanks.length; i++) inputs[i] = g.brains[i].press(g.st, i, dt, Math.random);
    onEvents(T.step(g.st, inputs, dt));
    if (g.flash && g.flash.t > 0) g.flash.t -= dt;
    if (g.st.over && !g.shownOver && g.st.endTimer <= T.C.ROUND_END - 1.2) { g.shownOver = true; g.hold = false; render(); return; }
  }
  draw(); updateHud();
}

// ===== Управление: кнопка «Огонь», нажатие на арену, пробел =====
function setHold(v) { if (app.game) app.game.hold = !!v && !paused(); var b = document.getElementById('fire'); if (b) b.classList.toggle('down', !!v); }
function bindFire() {
  ['fire', 'arena'].forEach(function (id) {
    var el = document.getElementById(id); if (!el) return;
    el.addEventListener('pointerdown', function (e) { e.preventDefault(); try { el.setPointerCapture(e.pointerId); } catch (x) { /* без захвата */ } setHold(true); });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (n) { el.addEventListener(n, function () { setHold(false); }); });
    el.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  });
}
document.addEventListener('keydown', function (e) {
  if (e.key === 'Escape') { if (app.rules) app.rules = false; else if (app.confirm) app.confirm = false; else return; render(); return; }
  if (app.screen !== 'game' || app.rules || app.confirm) return;
  if (e.code === 'Space' || e.key === ' ' || e.key === 'Enter') { e.preventDefault(); if (!e.repeat) setHold(true); }
});
document.addEventListener('keyup', function (e) { if (e.code === 'Space' || e.key === ' ' || e.key === 'Enter') setHold(false); });
window.addEventListener('blur', function () { setHold(false); });
window.addEventListener('resize', function () { if (app.screen === 'game' && app.game) { fitArena(); draw(); } });

// Пропуск раунда: бой ботов доигрывается мгновенно, теми же ботами и тем же движком (итог честный)
function skipRound() {
  var g = app.game; if (!g || g.st.phase !== 'play' || g.st.tanks[0].alive) return;
  var dt = T.C.TICK, ev = [];
  for (var k = 0; k < 9000 && g.st.phase === 'play'; k++) {                     // не больше 5 минут игрового времени
    var inputs = { 0: false };
    for (var i = 1; i < g.st.tanks.length; i++) inputs[i] = g.brains[i].press(g.st, i, dt, Math.random);
    ev = ev.concat(T.step(g.st, inputs, dt).filter(function (e) { return e.type === 'roundEnd' || e.type === 'over'; }));
  }
  g.fx = [];
  onEvents(ev);
  updateHud(); draw();
}

// ===== Кнопки =====
function toMenu() { app.game = null; app.screen = 'start'; app.confirm = false; render(); }
appEl.addEventListener('click', function (e) {
  var el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  var act = el.getAttribute('data-act'), val = el.getAttribute('data-v');
  switch (act) {
    case 'theme': window.PlatformTheme.toggle(); break;
    case 'rules': app.rules = true; setHold(false); render(); break;
    case 'closeRules': app.rules = false; render(); break;
    case 'players': app.players = Math.max(2, Math.min(6, Number(val) || 4)); render(); break;
    case 'level': app.level = val === 'easy' || val === 'expert' ? val : 'medium'; render(); break;
    case 'play': app.game = newGame(); app.screen = 'game'; render(); break;
    case 'exit': if (app.game && !app.game.st.over) { app.confirm = true; setHold(false); render(); } else toMenu(); break;
    case 'stay': app.confirm = false; render(); break;
    case 'menu': toMenu(); break;
    case 'again': app.game = newGame(); render(); break;
    case 'skip': skipRound(); break;
  }
});
window.PlatformTheme.onChange(function () { render(); });
render();
raf = requestAnimationFrame(loop);
