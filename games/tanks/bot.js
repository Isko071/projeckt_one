// Боты «Танчиков». У бота та же одна кнопка, что и у игрока: он решает только, зажать её или отпустить.
// Без обращений к window и document; общий код для браузера и сервера.
//
//   TanksBot.create(level, character) → мозг одного бота; level: 'easy' | 'medium' | 'expert';
//   character: 'normal' | 'cautious' | 'angry' (обычный, осторожный, злой — см. CHARS)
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
    // aim — допуск прицела, рад; react — пауза после выстрела, с; miss — разброс; lead — упреждение (доля);
    // dodge — вероятность увернуться от летящего снаряда; flip — с какого запаса патронов бот «переворачивает» вращение
    // коротким нажатием, если цель сзади по ходу вращения; crates — стреляет по ящикам со звездой, когда соперников не видно
    easy:   { aim: 0.26, react: 0.3, miss: 0.18, lead: 0.3, pickups: false, dodge: 0, flip: 9, crates: false, keepAmmo: 0, wander: 0.2, near: 6 },
    medium: { aim: 0.16, react: 0.12, miss: 0.05, lead: 0.8, pickups: true, dodge: 0.5, flip: 4, crates: true, keepAmmo: 0, wander: 0.04, near: 6 },
    expert: { aim: 0.1, react: 0.04, miss: 0, lead: 1, pickups: true, dodge: 1, flip: 3, crates: true, keepAmmo: 1, wander: 0, near: 7 }
  };

  // Характеры: как бот воюет (уровень отвечает за меткость и скорость реакции)
  //   normal   — обычный: держит среднюю дистанцию, стреляет по одной;
  //   cautious — осторожный: держится далеко, бьёт по одной пуле прицельно, отъезжает, если соперник близко, бережёт патроны;
  //   angry    — злой («дробовик»): всё время едет к ближайшему танку, даже невидимому, и стреляет очередью только вблизи (range клеток).
  var CHARS = {
    normal:   { near: 0, burst: 1, keep: 0, retreat: 0, chase: false, react: 1, aim: 1, turn: 0.18, drive: 0.9 },
    cautious: { near: 9, burst: 1, keep: 2, retreat: 4.5, chase: false, react: 1.8, aim: 0.7, turn: 0.14, drive: 0.6, gap: 0.7 },
    angry:    { near: 0, burst: 3, keep: 0, retreat: 0, chase: true, react: 0.6, aim: 1.4, turn: 0.45, drive: 1.3, range: 5 }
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
      if (tt < 0 || tt > 0.7) continue;
      var px = b.x + b.vx * tt - me.x, py = b.y + b.vy * tt - me.y;
      if (px * px + py * py < Math.pow(T.C.TANK_R + 0.25, 2)) return b;
    }
    return null;
  }

  function create(level, character) {
    var base = LEVELS[level] || LEVELS.easy, K = CHARS[character] || CHARS.normal;
    // Уровень + характер: прицел, паузы, дистанция и запас патронов
    var L = {}; for (var k in base) L[k] = base[k];
    // У каждого бота своя небольшая поправка: два бота одного уровня и характера не действуют синхронно
    var own = Math.random();
    L.aim = base.aim * K.aim * (0.85 + own * 0.3); L.react = base.react * K.react * (0.8 + own * 0.5) + 0.02;
    L.miss = Math.max(base.miss, 0.02 + own * 0.03); L.keepAmmo = Math.max(base.keepAmmo, K.keep);
    if (K.gap) L.react = Math.max(L.react, K.gap);                     // осторожный: между выстрелами не меньше K.gap секунд — по одной пуле
    if (K.near) L.near = K.near;
    var brain = { level: level, character: CHARS[character] ? character : 'normal', holdLeft: 0, wait: 0, lastX: 0, lastY: 0, stuck: 0, aimJitter: 0, wanderT: 0, burstLeft: 0 };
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
      if (brain.burstLeft > 0 && me.ammo > 0) {                   // злой: очередь — ещё выстрелы сразу, как позволит перезарядка ствола
        if (me.fireGap > 0) return false;
        brain.burstLeft--; brain.holdLeft = 0.04; return true;
      }
      if (brain.wait > 0) { brain.wait -= dt; return false; }

      // Сложный: в танк летит снаряд — уезжаем, если смотрим поперёк его полёта
      if (L.dodge) {
        var b = threat(st, me);
        if (b && b.id !== brain.dodged) {
          brain.dodged = b.id;                                       // решаем один раз на снаряд
          var across = Math.abs(Math.sin(angDiff(me.angle, Math.atan2(b.vy, b.vx))));
          if (across > 0.45 && rnd() < L.dodge) { brain.holdLeft = 0.32; brain.lastX = me.x; brain.lastY = me.y; return true; }
        }
      }

      // Цель: ближайший видимый соперник, иначе ближайший вообще
      var foes = st.tanks.filter(function (t) { return t.alive && t.id !== id; });
      if (!foes.length) return false;
      var seen = foes.filter(function (t) { return visible(st, me, t); });
      var dist = function (t) { return Math.hypot(t.x - me.x, t.y - me.y); };
      var target = (K.chase ? foes : (seen.length ? seen : foes)).slice().sort(function (a, c) { return dist(a) - dist(c); })[0];     // злой — всегда ближайший


      // Стрельба: видим и смотрим на него (сложный — с упреждением)
      if (seen.indexOf(target) >= 0 && me.ammo > L.keepAmmo && me.fireGap <= 0 && !(K.range && dist(target) > K.range)) {
        var tx = target.x, ty = target.y;
        if (L.lead && target.held) {
          var v = T.C.SPEED * (target.buffs.speed > 0 ? T.C.SPEED_MUL : 1), fly = dist(target) / T.C.BULLET_SPEED;
          tx += Math.cos(target.angle) * v * fly * L.lead; ty += Math.sin(target.angle) * v * fly * L.lead;
        }
        var want = Math.atan2(ty - me.y, tx - me.x) + brain.aimJitter;
        // Сколько ещё крутиться до цели в нынешнюю сторону; если цель «за спиной» — короткое нажатие разворачивает вращение
        var ahead = angDiff(want, me.angle) * me.spinDir; if (ahead < 0) ahead += 2 * Math.PI;
        if (ahead > Math.PI + 0.5 && me.ammo >= L.flip) { brain.holdLeft = 0.04; brain.wait = 0.05; return true; }
        if (Math.abs(angDiff(me.angle, want)) < L.aim) {
          brain.aimJitter = (rnd() - 0.5) * 2 * L.miss;
          brain.wait = L.react * (0.6 + rnd() * 0.8);
          brain.burstLeft = Math.min(K.burst, me.ammo) - 1;
          brain.holdLeft = 0.04;                                 // короткое нажатие: выстрел почти без движения
          return true;
        }
        if (!K.chase && seen.length && dist(target) < 4 && !(K.retreat && dist(target) < K.retreat)) return false;          // соперник рядом и виден — ждём, пока повернёмся к нему
      }

      // Осторожный: соперник близко — отъезжаем, как только танк смотрит прочь от него
      if (K.retreat && seen.indexOf(target) >= 0 && dist(target) < K.retreat) {
        var away = Math.atan2(me.y - target.y, me.x - target.x);
        if (Math.abs(angDiff(me.angle, away)) < 0.6) { brain.holdLeft = 0.45; brain.lastX = me.x; brain.lastY = me.y; brain.stuck = 0; return true; }
        return false;
      }

      // Соперников не видно: стреляем по видимому ящику со звездой — из него выпадет бонус
      if (L.crates && !seen.length && me.ammo > 2 && me.fireGap <= 0) {
        for (var cy = Math.max(0, Math.floor(me.y) - 5); cy <= Math.min(st.h - 1, Math.floor(me.y) + 5); cy++) {
          for (var cx = Math.max(0, Math.floor(me.x) - 5); cx <= Math.min(st.w - 1, Math.floor(me.x) + 5); cx++) {
            if (T.cell(st, cx, cy) !== 'b') continue;
            var ca = Math.atan2(cy + 0.5 - me.y, cx + 0.5 - me.x), cd = Math.hypot(cx + 0.5 - me.x, cy + 0.5 - me.y);
            if (Math.abs(angDiff(me.angle, ca)) < 0.12 && clear(st, me.x, me.y, me.x + Math.cos(ca) * (cd - 0.75), me.y + Math.sin(ca) * (cd - 0.75))) {
              brain.wait = 0.2; brain.holdLeft = 0.04; return true;
            }
          }
        }
      }

      // Лёгкий иногда просто катается
      if (L.wander && rnd() < L.wander * dt) { brain.holdLeft = 0.2 + rnd() * 0.4; brain.lastX = me.x; brain.lastY = me.y; return true; }

      // Едем: к бонусу, если он ближе соперника (средний и сложный), иначе к сопернику
      var goal = target;
      if (L.pickups && st.pickups.length) {
        var p = st.pickups.slice().sort(function (a, c) { return Math.hypot(a.x - me.x, a.y - me.y) - Math.hypot(c.x - me.x, c.y - me.y); })[0];
        if (Math.hypot(p.x - me.x, p.y - me.y) < dist(target)) goal = p;
      }
      if (!K.chase && goal === target && seen.indexOf(target) >= 0 && dist(target) < L.near) return false;   // видим — не лезем вплотную, ждём выстрела
      var step = nextCell(st, me, goal) || goal;
      var dir = Math.atan2(step.y - me.y, step.x - me.x);
      // turn — насколько точно танк должен смотреть на следующую клетку пути, drive — сколько секунд ехать за раз (злой — смелее и дольше)
      if (Math.abs(angDiff(me.angle, dir)) < K.turn && (me.ammo === 0 || me.ammo > L.keepAmmo)) {     // нажатие тратит патрон; без патронов можно ехать спокойно
        brain.holdLeft = Math.min(K.drive, Math.hypot(step.x - me.x, step.y - me.y) / T.C.SPEED + 0.05 + (K.chase ? 0.3 : 0));
        brain.lastX = me.x; brain.lastY = me.y; brain.stuck = 0;
        return true;
      }
      return false;
    };
    return brain;
  }

  root.TanksBot = { LEVELS: LEVELS, CHARS: CHARS, create: create, clear: clear, nextCell: nextCell, threat: threat };
})(typeof window !== 'undefined' ? window : globalThis);
