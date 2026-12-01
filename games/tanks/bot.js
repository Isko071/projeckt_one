// Боты «Танчиков». У бота та же одна кнопка, что и у игрока: он решает только, зажать её или отпустить.
// Без обращений к window и document; общий код для браузера и сервера.
//
//   TanksBot.create(level) → мозг одного бота; level: 'easy' | 'medium' | 'expert'
//   brain.press(st, tankId, dt, rnd) → true/false — зажата ли кнопка на этом шаге (rnd — функция случайности 0..1)
//
// Как думает бот:
//   — цель: ближайший видимый соперник; средний и сложный по пути подбирают бонусы;
//   — видит соперника (прямая без стен и ящиков) и танк смотрит на него — короткое нажатие: выстрел;
//   — не видит — едет к нему по сетке: ждёт, пока танк повернётся к следующей клетке пути, и зажимает кнопку;
//   — сложный стреляет на упреждение, уворачивается от летящих в него снарядов и бережёт последний патрон.
(function (root) {
  var T = root.Tanks;
  var LEVELS = {
    easy:   { aim: 0.32, react: 0.45, miss: 0.25, lead: 0, pickups: false, dodge: false, keepAmmo: 0, wander: 0.25 },
    medium: { aim: 0.2,  react: 0.22, miss: 0.08, lead: 0.5, pickups: true, dodge: false, keepAmmo: 0, wander: 0.08 },
    expert: { aim: 0.12, react: 0.08, miss: 0, lead: 1, pickups: true, dodge: true, keepAmmo: 1, wander: 0 }
  };

  function angDiff(a, b) { var d = a - b; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d; }

  // Прямая видимость: на отрезке нет стен и ящиков
  function clear(st, ax, ay, bx, by) {
    var dx = bx - ax, dy = by - ay, len = Math.sqrt(dx * dx + dy * dy), n = Math.ceil(len / 0.15);
    for (var i = 1; i < n; i++) { var k = i / n; if (T.solid(st, Math.floor(ax + dx * k), Math.floor(ay + dy * k))) return false; }
    return true;
  }
  // Соперника в кустах видно только вблизи
  function visible(st, me, t) {
    var d = Math.hypot(t.x - me.x, t.y - me.y);
    if (T.inBush(st, t) && d > 2.2) return false;
    return clear(st, me.x, me.y, t.x, t.y);
  }

  // Путь по сетке (поиск в ширину) от клетки танка к клетке цели: стены непроходимы, ящики проходимы
  // (дорогу через ящик бот себе прострелит). Возвращает следующую клетку пути или null.
  function nextCell(st, from, to) {
    var w = st.w, start = Math.floor(from.y) * w + Math.floor(from.x), goal = Math.floor(to.y) * w + Math.floor(to.x);
    if (start === goal) return null;
    var prev = {}, q = [start], head = 0;
    prev[start] = -1;
    while (head < q.length) {
      var c = q[head++];
      if (c === goal) break;
      var cx = c % w, cy = (c - cx) / w;
      var nb = [[1, 0], [-1, 0], [0, 1], [0, -1]];
      for (var i = 0; i < 4; i++) {
        var nx = cx + nb[i][0], ny = cy + nb[i][1];
        if (T.cell(st, nx, ny) === '#') continue;
        var k = ny * w + nx;
        if (prev[k] === undefined) { prev[k] = c; q.push(k); }
      }
    }
    if (prev[goal] === undefined) return null;
    var cur = goal;
    while (prev[cur] !== start && prev[cur] !== -1) cur = prev[cur];
    return { x: cur % w + 0.5, y: Math.floor(cur / w) + 0.5 };
  }

  // Летит ли в танк снаряд в ближайшие полсекунды
  function threat(st, me) {
    for (var i = 0; i < st.bullets.length; i++) {
      var b = st.bullets[i];
      if (b.owner === me.id && b.age < 0.3) continue;
      var rx = me.x - b.x, ry = me.y - b.y, v2 = b.vx * b.vx + b.vy * b.vy, tt = (rx * b.vx + ry * b.vy) / v2;
      if (tt < 0 || tt > 0.55) continue;
      var px = b.x + b.vx * tt - me.x, py = b.y + b.vy * tt - me.y;
      if (px * px + py * py < Math.pow(T.C.TANK_R + 0.25, 2)) return b;
    }
    return null;
  }

  function create(level) {
    var L = LEVELS[level] || LEVELS.easy;
    var brain = { level: level, holdLeft: 0, wait: 0, lastX: 0, lastY: 0, stuck: 0, aimJitter: 0, wanderT: 0 };
    brain.press = function (st, id, dt, rnd) {
      var me = st.tanks[id];
      if (!me || !me.alive || st.phase !== 'play') { brain.holdLeft = 0; return false; }
      rnd = rnd || Math.random;
      // Уже едем: держим кнопку, пока не кончилось задуманное время или пока не упёрлись
      if (brain.holdLeft > 0) {
        brain.holdLeft -= dt;
        var moved = Math.hypot(me.x - brain.lastX, me.y - brain.lastY);
        brain.lastX = me.x; brain.lastY = me.y;
        brain.stuck = moved < 0.004 ? brain.stuck + dt : 0;
        if (brain.stuck > 0.25) { brain.holdLeft = 0; brain.stuck = 0; return false; }
        return brain.holdLeft > 0;
      }
      if (brain.wait > 0) { brain.wait -= dt; return false; }

      // Сложный: в танк летит снаряд — уезжаем, если смотрим поперёк его полёта
      if (L.dodge) {
        var b = threat(st, me);
        if (b) {
          var across = Math.abs(Math.sin(angDiff(me.angle, Math.atan2(b.vy, b.vx))));
          if (across > 0.6) { brain.holdLeft = 0.3; brain.lastX = me.x; brain.lastY = me.y; return true; }
        }
      }

      // Цель: ближайший видимый соперник, иначе ближайший вообще
      var foes = st.tanks.filter(function (t) { return t.alive && t.id !== id; });
      if (!foes.length) return false;
      var seen = foes.filter(function (t) { return visible(st, me, t); });
      var dist = function (t) { return Math.hypot(t.x - me.x, t.y - me.y); };
      var target = (seen.length ? seen : foes).slice().sort(function (a, c) { return dist(a) - dist(c); })[0];

      // Стрельба: видим и смотрим на него (сложный — с упреждением)
      if (seen.indexOf(target) >= 0 && me.ammo > L.keepAmmo && me.fireGap <= 0) {
        var tx = target.x, ty = target.y;
        if (L.lead && target.held) {
          var v = T.C.SPEED * (target.buffs.speed > 0 ? T.C.SPEED_MUL : 1), fly = dist(target) / T.C.BULLET_SPEED;
          tx += Math.cos(target.angle) * v * fly * L.lead; ty += Math.sin(target.angle) * v * fly * L.lead;
        }
        var want = Math.atan2(ty - me.y, tx - me.x) + brain.aimJitter;
        if (Math.abs(angDiff(me.angle, want)) < L.aim) {
          brain.aimJitter = (rnd() - 0.5) * 2 * L.miss;
          brain.wait = L.react * (0.6 + rnd() * 0.8);
          brain.holdLeft = 0.04;                                 // короткое нажатие: выстрел почти без движения
          return true;
        }
        if (seen.length && dist(target) < 4) return false;          // соперник рядом и виден — ждём, пока повернёмся к нему
      }

      // Лёгкий иногда просто катается
      if (L.wander && rnd() < L.wander * dt) { brain.holdLeft = 0.2 + rnd() * 0.4; brain.lastX = me.x; brain.lastY = me.y; return true; }

      // Едем: к бонусу, если он ближе соперника (средний и сложный), иначе к сопернику
      var goal = target;
      if (L.pickups && st.pickups.length) {
        var p = st.pickups.slice().sort(function (a, c) { return Math.hypot(a.x - me.x, a.y - me.y) - Math.hypot(c.x - me.x, c.y - me.y); })[0];
        if (Math.hypot(p.x - me.x, p.y - me.y) < dist(target)) goal = p;
      }
      if (goal === target && seen.indexOf(target) >= 0 && dist(target) < 6) return false;   // видим — не лезем вплотную, ждём выстрела
      var step = nextCell(st, me, goal) || goal;
      var dir = Math.atan2(step.y - me.y, step.x - me.x);
      if (Math.abs(angDiff(me.angle, dir)) < 0.18 && (me.ammo === 0 || me.ammo > L.keepAmmo)) {     // нажатие тратит патрон; без патронов можно ехать спокойно
        brain.holdLeft = Math.min(0.9, Math.hypot(step.x - me.x, step.y - me.y) / T.C.SPEED + 0.05);
        brain.lastX = me.x; brain.lastY = me.y; brain.stuck = 0;
        return true;
      }
      return false;
    };
    return brain;
  }

  root.TanksBot = { LEVELS: LEVELS, create: create, clear: clear, nextCell: nextCell, threat: threat };
})(typeof window !== 'undefined' ? window : globalThis);
