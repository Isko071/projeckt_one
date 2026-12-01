// Чистая логика игры «Танчики»: арена сверху, танки на одной кнопке, рикошеты, ящики и бонусы.
// Без обращений к window и document; общий код для браузера (игра с ботами) и сервера (онлайн в реальном времени).
//
// Управление — одна кнопка на танк. Кнопка отпущена: танк сам крутится на месте. Нажали: выстрел (если есть патроны)
// и движение вперёд, пока кнопка зажата; поворот при этом останавливается. Отпустили — танк снова крутится, но уже в другую сторону.
//
// Карта — сетка клеток (координаты в клетках, x вправо, y вниз): '#' стена, 'c' простой ящик, 'b' ящик с бонусом,
// '*' кусты (прячут танк, не мешают), '1'..'6' места появления танков, '.' пол. Ящики разбиваются с CRATE_HP попаданий;
// из ящика с бонусом выпадает бонус, его нужно подобрать — подъехать к нему.
// Обычный снаряд не отскакивает: ударился в стену — исчез. Бонусы: shield — щит (попадания не страшны),
// bounce — снаряды отскакивают от стен BOUNCE_BUFF раз, speed — ездит быстрее.
//
//   Tanks.create({ players: 2..6, map, target, seed }) → состояние партии (map — номер карты или карта строками)
//   Tanks.step(state, inputs, dt) → события шага; inputs — { [номер танка]: true/false } (зажата ли кнопка)
//   2–4 игрока — арены 15×15 (MAPS), 5–6 — большие 21×21 (BIG_MAPS).
//   Партия: раунды до одного уцелевшего танка; победитель раунда получает очко; кто первым набрал target (по умолчанию 3) — выиграл.
(function (root) {
  var C = {
    TICK: 1 / 30,             // шаг движка, с (большой dt дробится на такие шаги)
    TANK_R: 0.34,             // радиус танка, клеток
    SPEED: 2.6,               // скорость, клеток/с
    SPIN: 2.8,                // скорость вращения на месте, рад/с
    LIVES: 2,                 // жизней у танка
    HIT_SAFE: 1,              // секунд неуязвимости после попадания
    START_SAFE: 1,            // секунд защиты в начале раунда
    AMMO: 5,                  // патронов в обойме
    RELOAD: 0.8,              // секунд на один патрон
    FIRE_GAP: 0.2,            // наименьший промежуток между выстрелами, с
    BULLET_R: 0.09,
    BULLET_SPEED: 6.5,
    BULLET_LIFE: 4,           // с
    BOUNCES: 0,               // обычный снаряд не отскакивает: ударился в стену — исчез
    BOUNCE_BUFF: 3,           // отскоков с бонусом «рикошет»
    SELF_SAFE: 0.12,          // своя пуля не задевает танк сразу после выстрела, с
    CRATE_HP: 2,
    PICKUP_R: 0.32,
    BUFF: { shield: 6, bounce: 10, speed: 8 },   // длительность бонусов, с
    SPEED_MUL: 1.5,
    ROUND_END: 2              // пауза после раунда, с
  };
  var BUFFS = ['shield', 'bounce', 'speed'];
  var SOLID = { '#': 1, c: 1, b: 1 };

  // Карты 15×15: квадратные, чтобы помещались и на телефоне, и на компьютере. Места 1–4 — по углам
  var MAPS = [
    { id: 'yard', rows: [
      '###############',
      '#1...........2#',
      '#.............#',
      '#..cc.....cc..#',
      '#..c...b...c..#',
      '#......#......#',
      '#...#.....#...#',
      '#..b..***..b..#',
      '#...#.....#...#',
      '#......#......#',
      '#..c...b...c..#',
      '#..cc.....cc..#',
      '#.............#',
      '#3...........4#',
      '###############'] },
    { id: 'cross', rows: [
      '###############',
      '#1.....#.....2#',
      '#......#......#',
      '#..cc..b..cc..#',
      '#..c.......c..#',
      '#......*......#',
      '#..b.##.##.b..#',
      '##..c.*.*.c..##',
      '#..b.##.##.b..#',
      '#......*......#',
      '#..c.......c..#',
      '#..cc..b..cc..#',
      '#......#......#',
      '#3.....#.....4#',
      '###############'] },
    { id: 'garden', rows: [
      '###############',
      '#1..**...**..2#',
      '#...**...**...#',
      '#.............#',
      '#**..c.b.c..**#',
      '#**..c...c..**#',
      '#.....###.....#',
      '#..b..#b#..b..#',
      '#.....###.....#',
      '#**..c...c..**#',
      '#**..c.b.c..**#',
      '#.............#',
      '#...**...**...#',
      '#3..**...**..4#',
      '###############'] },
    { id: 'rooms', rows: [
      '###############',
      '#1...#...#...2#',
      '#....c...c....#',
      '#....#.b.#....#',
      '###c##...##c###',
      '#.............#',
      '#..b...*...b..#',
      '#....c***c....#',
      '#..b...*...b..#',
      '#.............#',
      '###c##...##c###',
      '#....#.b.#....#',
      '#....c...c....#',
      '#3...#...#...4#',
      '###############'] },
    { id: 'pillars', rows: [
      '###############',
      '#1...........2#',
      '#.#..#...#..#.#',
      '#....c.b.c....#',
      '#..#.......#..#',
      '#.c..#...#..c.#',
      '#.b...*.*...b.#',
      '#.....#b#.....#',
      '#.b...*.*...b.#',
      '#.c..#...#..c.#',
      '#..#.......#..#',
      '#....c.b.c....#',
      '#.#..#...#..#.#',
      '#3...........4#',
      '###############'] }
  ];

  // Большие арены 21×21 для 5–6 игроков: места 1–4 по углам, 5 и 6 — посередине левой и правой стены
  var BIG_MAPS = [
    { id: 'field', rows: [
      '#####################',
      '#1.................2#',
      '#...................#',
      '#..cc....b.b....cc..#',
      '#..c.............c..#',
      '#.......#...#.......#',
      '#....b..#...#..b....#',
      '#.......c...c.......#',
      '#..***...........***#',
      '#..***.....#.....***#',
      '#5.......#b.#......6#',
      '#..***.....#.....***#',
      '#..***...........***#',
      '#.......c...c.......#',
      '#....b..#...#..b....#',
      '#.......#...#.......#',
      '#..c.............c..#',
      '#..cc....b.b....cc..#',
      '#...................#',
      '#3.................4#',
      '#####################'] },
    { id: 'fortress', rows: [
      '#####################',
      '#1........#........2#',
      '#.........#.........#',
      '#..cc...........cc..#',
      '#..c..b.......b..c..#',
      '#.......##c##.......#',
      '#.......#...#.......#',
      '#...b...c.b.c...b...#',
      '#.......#...#.......#',
      '#.......##c##.......#',
      '#5..*...........*..6#',
      '#.......##c##.......#',
      '#.......#...#.......#',
      '#...b...c.b.c...b...#',
      '#.......#...#.......#',
      '#.......##c##.......#',
      '#..c..b.......b..c..#',
      '#..cc...........cc..#',
      '#.........#.........#',
      '#3........#........4#',
      '#####################'] },
    { id: 'maze', rows: [
      '#####################',
      '#1....#.......#....2#',
      '#.....c...b...c.....#',
      '#..#.....###.....#..#',
      '#..#..b.......b..#..#',
      '#..####..***..####..#',
      '#........***........#',
      '#.c....#.....#....c.#',
      '#.b....#..b..#....b.#',
      '#......c.....c......#',
      '#5..*.....#.....*..6#',
      '#......c.....c......#',
      '#.b....#..b..#....b.#',
      '#.c....#.....#....c.#',
      '#........***........#',
      '#..####..***..####..#',
      '#..#..b.......b..#..#',
      '#..#.....###.....#..#',
      '#.....c...b...c.....#',
      '#3....#.......#....4#',
      '#####################'] }
  ];

  // Случайность с зерном (mulberry32): одинаковое зерно — одинаковая партия (нужно для проверки и для сервера)
  function rand(state) {
    var t = (state.seed = (state.seed + 0x6D2B79F5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  function parseMap(rows) {
    var h = rows.length, w = rows[0].length, cells = [], spawns = [];
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var ch = rows[y].charAt(x) || '#';
        if (ch >= '1' && ch <= '6') { spawns[+ch - 1] = { x: x + 0.5, y: y + 0.5 }; ch = '.'; }
        cells.push(ch);
      }
    }
    return { w: w, h: h, cells: cells, spawns: spawns };
  }
  function cell(st, x, y) {
    if (x < 0 || y < 0 || x >= st.w || y >= st.h) return '#';
    return st.cells[y * st.w + x];
  }
  function solid(st, x, y) { return !!SOLID[cell(st, x, y)]; }

  // Начальный угол танка: смотрит в центр карты
  function faceCenter(st, p) { return Math.atan2(st.h / 2 - p.y, st.w / 2 - p.x); }

  function startRound(st) {
    var list = st.big ? BIG_MAPS : MAPS, m = list[st.mapIndex % list.length], parsed = st.customMap ? parseMap(st.customMap) : parseMap(m.rows);
    st.mapId = st.customMap ? 'custom' : m.id;
    st.w = parsed.w; st.h = parsed.h; st.cells = parsed.cells;
    st.crates = {};
    for (var i = 0; i < st.cells.length; i++) if (st.cells[i] === 'c' || st.cells[i] === 'b') st.crates[i] = C.CRATE_HP;
    st.bullets = []; st.pickups = []; st.phase = 'play'; st.roundTime = 0; st.roundWinner = -1; st.endTimer = 0;
    st.tanks.forEach(function (t, i) {
      var sp = parsed.spawns[i] || parsed.spawns[0];
      t.x = sp.x; t.y = sp.y; t.angle = faceCenter(st, sp); t.alive = true; t.lives = C.LIVES;
      t.ammo = C.AMMO; t.reload = 0; t.fireGap = 0; t.held = false; t.safe = C.START_SAFE; t.spinDir = 1;
      t.buffs = { shield: 0, bounce: 0, speed: 0 };
    });
  }

  function create(opts) {
    opts = opts || {};
    var n = Math.max(2, Math.min(6, opts.players | 0 || 2));
    var st = {
      seed: (opts.seed >>> 0) || 1, target: opts.target || 3, round: 1, time: 0, nextId: 1,
      big: n > 4, mapIndex: typeof opts.map === 'number' ? opts.map : 0, customMap: Array.isArray(opts.map) ? opts.map : null,
      tanks: [], over: false, winner: -1
    };
    for (var i = 0; i < n; i++) st.tanks.push({ id: i, score: 0, spinDir: 1 });
    startRound(st);
    return st;
  }

  // ===== Столкновения =====
  // Круг (x, y, r) против стен и ящиков: выталкиваем из каждой задетой клетки по кратчайшему направлению
  function pushOut(st, o, r) {
    var minX = Math.floor(o.x - r), maxX = Math.floor(o.x + r), minY = Math.floor(o.y - r), maxY = Math.floor(o.y + r);
    for (var y = minY; y <= maxY; y++) {
      for (var x = minX; x <= maxX; x++) {
        if (!solid(st, x, y)) continue;
        var nx = Math.max(x, Math.min(o.x, x + 1)), ny = Math.max(y, Math.min(o.y, y + 1));
        var dx = o.x - nx, dy = o.y - ny, d2 = dx * dx + dy * dy;
        if (d2 >= r * r) continue;
        if (d2 > 1e-9) { var d = Math.sqrt(d2), k = (r - d) / d; o.x += dx * k; o.y += dy * k; }
        else {                                                   // центр внутри клетки: выталкиваем к ближайшей грани
          var l = o.x - x, rr = x + 1 - o.x, u = o.y - y, dd = y + 1 - o.y, m = Math.min(l, rr, u, dd);
          if (m === l) o.x = x - r; else if (m === rr) o.x = x + 1 + r; else if (m === u) o.y = y - r; else o.y = y + 1 + r;
        }
      }
    }
  }
  function tanksApart(st) {
    var ts = st.tanks;
    for (var i = 0; i < ts.length; i++) {
      for (var j = i + 1; j < ts.length; j++) {
        var a = ts[i], b = ts[j];
        if (!a.alive || !b.alive) continue;
        var dx = b.x - a.x, dy = b.y - a.y, d = Math.sqrt(dx * dx + dy * dy), min = C.TANK_R * 2;
        if (d >= min) continue;
        if (d < 1e-6) { dx = 1; dy = 0; d = 1; }
        var k = (min - d) / 2 / d;
        a.x -= dx * k; a.y -= dy * k; b.x += dx * k; b.y += dy * k;
      }
    }
  }

  // ===== Снаряды =====
  function fire(st, t, ev) {
    var bounces = t.buffs.bounce > 0 ? C.BOUNCE_BUFF : C.BOUNCES;
    var cx = Math.cos(t.angle), cy = Math.sin(t.angle), off = C.TANK_R + C.BULLET_R + 0.02;
    var b = { id: st.nextId++, owner: t.id, x: t.x + cx * off, y: t.y + cy * off, vx: cx * C.BULLET_SPEED, vy: cy * C.BULLET_SPEED, bounces: bounces, life: C.BULLET_LIFE, age: 0 };
    // Ствол упёрся в стену: снаряд появляется у самого танка, иначе он вылетел бы сквозь стену
    if (solid(st, Math.floor(b.x), Math.floor(b.y))) { b.x = t.x; b.y = t.y; }
    st.bullets.push(b);
    t.ammo--; t.fireGap = C.FIRE_GAP;
    if (t.ammo < C.AMMO && t.reload <= 0) t.reload = C.RELOAD;
    ev.push({ type: 'fire', tank: t.id, x: b.x, y: b.y });
  }

  // Удар снаряда в стену или ящик на оси (dx, dy). true — снаряд исчез
  function hitCell(st, b, cx, cy, ev) {
    var ch = cell(st, cx, cy), i = cy * st.w + cx;
    if (ch === 'c' || ch === 'b') {
      st.crates[i]--;
      if (st.crates[i] <= 0) {
        st.cells[i] = '.'; delete st.crates[i];
        ev.push({ type: 'crate', x: cx, y: cy, bonus: ch === 'b' });
        if (ch === 'b') {
          var kind = BUFFS[Math.floor(rand(st) * BUFFS.length)];
          st.pickups.push({ id: st.nextId++, kind: kind, x: cx + 0.5, y: cy + 0.5 });
          ev.push({ type: 'drop', kind: kind, x: cx + 0.5, y: cy + 0.5 });
        }
      } else ev.push({ type: 'crateHit', x: cx, y: cy });
      return true;                                              // в ящик снаряд не отскакивает: он его бьёт
    }
    if (b.bounces <= 0) { ev.push({ type: 'pop', x: b.x, y: b.y }); return true; }
    b.bounces--;
    ev.push({ type: 'bounce', x: b.x, y: b.y });
    return false;
  }

  // Движение снаряда по осям отдельно: так понятно, от какой грани он отскакивает
  function moveBullet(st, b, dt, ev) {
    var nx = b.x + b.vx * dt;
    if (solid(st, Math.floor(nx + Math.sign(b.vx) * C.BULLET_R), Math.floor(b.y))) {
      if (hitCell(st, b, Math.floor(nx + Math.sign(b.vx) * C.BULLET_R), Math.floor(b.y), ev)) return false;
      b.vx = -b.vx;
    } else b.x = nx;
    var ny = b.y + b.vy * dt;
    if (solid(st, Math.floor(b.x), Math.floor(ny + Math.sign(b.vy) * C.BULLET_R))) {
      if (hitCell(st, b, Math.floor(b.x), Math.floor(ny + Math.sign(b.vy) * C.BULLET_R), ev)) return false;
      b.vy = -b.vy;
    } else b.y = ny;
    return true;
  }

  function hurt(st, t, b, ev) {
    if (t.buffs.shield > 0 || t.safe > 0) { ev.push({ type: 'block', tank: t.id, x: b.x, y: b.y }); return; }
    t.lives--;
    if (t.lives > 0) { t.safe = C.HIT_SAFE; ev.push({ type: 'hit', tank: t.id, by: b.owner, x: t.x, y: t.y }); return; }
    t.alive = false; t.held = false;
    ev.push({ type: 'kill', tank: t.id, by: b.owner, x: t.x, y: t.y });
  }

  // ===== Шаг движка =====
  function tick(st, inputs, dt, ev) {
    st.time += dt;
    if (st.phase === 'roundEnd') {
      st.endTimer -= dt;
      if (st.endTimer <= 0) {
        if (st.over) return;
        st.round++; st.mapIndex++;
        startRound(st);
        ev.push({ type: 'round', round: st.round, map: st.mapId });
      }
      return;
    }
    if (st.phase !== 'play') return;
    st.roundTime += dt;

    st.tanks.forEach(function (t) {
      if (!t.alive) return;
      BUFFS.forEach(function (k) { if (t.buffs[k] > 0) t.buffs[k] = Math.max(0, t.buffs[k] - dt); });
      if (t.safe > 0) t.safe = Math.max(0, t.safe - dt);
      if (t.fireGap > 0) t.fireGap = Math.max(0, t.fireGap - dt);
      if (t.ammo < C.AMMO) {
        t.reload -= dt;
        if (t.reload <= 0) { t.ammo++; t.reload = t.ammo < C.AMMO ? C.RELOAD : 0; }
      }
      var down = !!(inputs && inputs[t.id]);
      if (down && !t.held && t.ammo > 0 && t.fireGap <= 0) fire(st, t, ev);   // выстрел — в момент нажатия
      if (!down && t.held) t.spinDir = -t.spinDir;                           // отпустили кнопку — крутится в другую сторону
      t.held = down;
      if (down) {
        var v = C.SPEED * (t.buffs.speed > 0 ? C.SPEED_MUL : 1);
        t.x += Math.cos(t.angle) * v * dt; t.y += Math.sin(t.angle) * v * dt;
      } else {
        t.angle += C.SPIN * t.spinDir * dt;
        if (t.angle > Math.PI) t.angle -= 2 * Math.PI; else if (t.angle < -Math.PI) t.angle += 2 * Math.PI;
      }
    });
    tanksApart(st);
    st.tanks.forEach(function (t) { if (t.alive) pushOut(st, t, C.TANK_R); });

    // Бонусы: подъехал — забрал
    st.pickups = st.pickups.filter(function (p) {
      for (var i = 0; i < st.tanks.length; i++) {
        var t = st.tanks[i];
        if (!t.alive) continue;
        var dx = t.x - p.x, dy = t.y - p.y, r = C.TANK_R + C.PICKUP_R;
        if (dx * dx + dy * dy < r * r) { t.buffs[p.kind] = C.BUFF[p.kind]; ev.push({ type: 'pickup', tank: t.id, kind: p.kind }); return false; }
      }
      return true;
    });

    // Снаряды
    st.bullets = st.bullets.filter(function (b) {
      b.age += dt; b.life -= dt;
      if (b.life <= 0) { ev.push({ type: 'pop', x: b.x, y: b.y }); return false; }
      if (!moveBullet(st, b, dt, ev)) return false;
      for (var i = 0; i < st.tanks.length; i++) {
        var t = st.tanks[i];
        if (!t.alive) continue;
        if (t.id === b.owner && b.age < C.SELF_SAFE) continue;
        var dx = t.x - b.x, dy = t.y - b.y, r = C.TANK_R + C.BULLET_R;
        if (dx * dx + dy * dy < r * r) { hurt(st, t, b, ev); return false; }
      }
      return true;
    });
    // Снаряды сталкиваются друг с другом и оба исчезают
    for (var i = 0; i < st.bullets.length; i++) {
      for (var j = i + 1; j < st.bullets.length; j++) {
        var a = st.bullets[i], c = st.bullets[j], dx = a.x - c.x, dy = a.y - c.y, r = C.BULLET_R * 2;
        if (!a.dead && !c.dead && dx * dx + dy * dy < r * r) { a.dead = c.dead = true; ev.push({ type: 'pop', x: (a.x + c.x) / 2, y: (a.y + c.y) / 2 }); }
      }
    }
    st.bullets = st.bullets.filter(function (b) { return !b.dead; });

    // Конец раунда: остался один танк (или никого)
    var alive = st.tanks.filter(function (t) { return t.alive; });
    if (alive.length <= 1) {
      st.phase = 'roundEnd'; st.endTimer = C.ROUND_END; st.bullets = [];
      st.roundWinner = alive.length ? alive[0].id : -1;
      if (alive.length) alive[0].score++;
      ev.push({ type: 'roundEnd', winner: st.roundWinner });
      if (alive.length && alive[0].score >= st.target) {
        st.over = true; st.winner = alive[0].id;
        ev.push({ type: 'over', winner: st.winner });
      }
    }
  }

  function step(st, inputs, dt) {
    var ev = [], left = Math.max(0, Math.min(dt || 0, 0.5));    // после долгой паузы вкладки не «проматываем» больше полсекунды
    while (left > 1e-9) { var d = Math.min(C.TICK, left); tick(st, inputs, d, ev); left -= d; }
    return ev;
  }

  // Видимость: в кустах танк виден только тем, кто рядом (для экрана; сам движок кусты не учитывает)
  function inBush(st, t) { return cell(st, Math.floor(t.x), Math.floor(t.y)) === '*'; }

  root.Tanks = { C: C, MAPS: MAPS, BIG_MAPS: BIG_MAPS, BUFFS: BUFFS, create: create, step: step, cell: cell, solid: solid, inBush: inBush, parseMap: parseMap };
})(typeof window !== 'undefined' ? window : globalThis);
