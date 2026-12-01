// Запуск: node --test games/tanks/tests/*.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ctx = vm.createContext({ JSON, Math, Object, Array, Number, String, Error });
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'logic.js'), 'utf8'), ctx);
const T = ctx.Tanks, C = T.C;
const plain = (x) => JSON.parse(JSON.stringify(x));
// Прогон: n шагов по C.TICK с одинаковым вводом; события всех шагов
function run(st, inputs, seconds) { const ev = []; const n = Math.round(seconds / C.TICK); for (let i = 0; i < n; i++) ev.push(...T.step(st, inputs, C.TICK)); return ev; }
// Маленькая пустая арена 9×9 с танками напротив друг друга
const ARENA = ['#########', '#1......#', '#.......#', '#.......#', '#.......#', '#.......#', '#.......#', '#......2#', '#########'];
function fresh(map, players) { const st = T.create({ players: players || 2, map: map || ARENA, seed: 7 }); st.tanks.forEach((t) => { t.safe = 0; }); return st; }

test('карты: 5 арен 15×15, у каждой 4 места появления, края — стены', () => {
  assert.equal(T.MAPS.length, 5);
  T.MAPS.forEach((m) => {
    assert.equal(m.rows.length, 15, m.id);
    m.rows.forEach((r) => assert.equal(r.length, 15, m.id));
    const p = T.parseMap(m.rows);
    assert.equal(p.spawns.filter(Boolean).length, 4, m.id);
    for (let i = 0; i < 15; i++) { assert.equal(p.cells[i], '#'); assert.equal(p.cells[14 * 15 + i], '#'); assert.equal(p.cells[i * 15], '#'); assert.equal(p.cells[i * 15 + 14], '#'); }
    assert.ok(m.rows.join('').includes('b'), m.id + ': есть ящики с бонусом');
  });
});

test('кнопка отпущена: танк крутится на месте; зажата: едет вперёд и не крутится', () => {
  const st = fresh(), t = st.tanks[0], a0 = t.angle, x0 = t.x, y0 = t.y;
  run(st, {}, 0.5);
  assert.ok(Math.abs(t.angle - a0) > 1, 'повернулся');
  assert.ok(Math.hypot(t.x - x0, t.y - y0) < 1e-9, 'остался на месте');
  t.angle = 0; const xs = t.x;
  run(st, { 0: true }, 0.5);
  assert.equal(t.angle, 0);
  assert.ok(Math.abs(t.x - (xs + C.SPEED * 0.5)) < 0.05, 'проехал вправо');
});

test('после отпускания кнопки танк крутится в другую сторону', () => {
  const st = fresh(), t = st.tanks[0];
  assert.equal(t.spinDir, 1);
  run(st, { 0: true }, 0.1); run(st, {}, 0.1);
  assert.equal(t.spinDir, -1);
  const a = t.angle; run(st, {}, 0.2);
  assert.ok(t.angle < a, 'угол уменьшается');
  run(st, { 0: true }, 0.1); run(st, {}, 0.1);
  assert.equal(t.spinDir, 1);
});

test('нажатие — выстрел: патрон тратится, при удержании второго выстрела нет; патроны восстанавливаются', () => {
  const st = fresh(), t = st.tanks[0];
  const ev = run(st, { 0: true }, 0.5);
  assert.equal(ev.filter((e) => e.type === 'fire').length, 1);
  assert.equal(t.ammo, C.AMMO - 1);
  // пять нажатий подряд опустошают обойму, шестое не стреляет (перезарядку на время проверки выключаем)
  const reload = C.RELOAD; C.RELOAD = 100;
  try {
    const st2 = fresh(), t2 = st2.tanks[0]; let shots = 0;
    for (let i = 0; i < 6; i++) { shots += run(st2, { 0: true }, C.FIRE_GAP + 0.02).filter((e) => e.type === 'fire').length; run(st2, {}, 0.05); }
    assert.equal(shots, 5); assert.equal(t2.ammo, 0);
  } finally { C.RELOAD = reload; }
  const st3 = fresh(), t3 = st3.tanks[0]; t3.ammo = 0; t3.reload = C.RELOAD;
  run(st3, {}, C.RELOAD * C.AMMO + 0.2);
  assert.equal(t3.ammo, C.AMMO);
});

test('обычный снаряд не отскакивает: ударился в стену — исчез; с бонусом «рикошет» отскакивает три раза', () => {
  const st = fresh(['#######', '#1....#', '#.....#', '#.....#', '#....2#', '#######']);
  st.tanks.forEach((t) => { t.spinDir = 0; t.safe = 99; });
  const t = st.tanks[0]; t.angle = 0; t.x = 2.5; t.y = 2.5;
  run(st, { 0: true }, 0.03); run(st, {}, 0.01);
  const b = st.bullets[0]; t.y = 1.5;                                        // танк уводим с пути снаряда
  assert.equal(b.bounces, 0);
  b.x = 3; b.y = 2.5; b.vx = -C.BULLET_SPEED; b.vy = 0;
  const e1 = run(st, {}, 0.5);
  assert.equal(e1.filter((e) => e.type === 'bounce').length, 0);
  assert.equal(e1.filter((e) => e.type === 'pop').length, 1);
  assert.equal(st.bullets.length, 0);
  // с бонусом: три отскока, четвёртый удар — исчезает
  t.buffs.bounce = 50; t.fireGap = 0; t.held = false; t.angle = 0; t.y = 2.5;
  run(st, { 0: true }, 0.03); run(st, {}, 0.01);
  const r = st.bullets[0]; t.y = 1.5;
  assert.equal(r.bounces, C.BOUNCE_BUFF);
  r.x = 3; r.y = 2.5; r.vx = -C.BULLET_SPEED; r.vy = 0;
  const e2 = run(st, {}, 3.5);
  assert.equal(e2.filter((e) => e.type === 'bounce').length, C.BOUNCE_BUFF);
  assert.equal(st.bullets.length, 0);
});

test('ящик разбивается со второго попадания; из ящика с бонусом выпадает бонус, его надо подобрать', () => {
  const st = fresh(['#########', '#1..b..2#', '#.......#', '#########']);
  const t = st.tanks[0]; st.tanks[1].safe = 99;
  t.angle = 0;
  run(st, { 0: true }, 0.05); run(st, {}, 0.01); t.angle = 0;
  let ev = run(st, {}, 0.6);
  assert.equal(ev.filter((e) => e.type === 'crateHit').length, 1);
  assert.equal(T.cell(st, 4, 1), 'b');
  t.angle = 0; t.fireGap = 0; t.held = false;
  run(st, { 0: true }, 0.05); run(st, {}, 0.01); t.angle = 0;
  ev = run(st, {}, 0.6);
  assert.equal(ev.filter((e) => e.type === 'crate' && e.bonus).length, 1);
  assert.equal(T.cell(st, 4, 1), '.');
  assert.equal(st.pickups.length, 1);
  const kind = st.pickups[0].kind;
  assert.ok(T.BUFFS.includes(kind));
  // подъехать и забрать
  t.x = 4.5; t.y = 1.5;
  ev = run(st, {}, C.TICK);
  assert.equal(ev.filter((e) => e.type === 'pickup').length, 1);
  assert.equal(st.pickups.length, 0);
  assert.ok(t.buffs[kind] > 0);
});

test('две жизни: первое попадание снимает жизнь и даёт секунду защиты, второе — танк выбывает; щит спасает', () => {
  const st = fresh(), a = st.tanks[0], b = st.tanks[1];
  const shoot = () => { st.bullets.push({ id: 999, owner: 0, x: b.x - 1, y: b.y, vx: C.BULLET_SPEED, vy: 0, bounces: 0, life: 2, age: 1 }); return run(st, {}, 0.3); };
  b.angle = 0; b.spinDir = 0; a.spinDir = 0;
  let ev = shoot();
  assert.equal(ev.filter((e) => e.type === 'hit').length, 1);
  assert.equal(b.lives, 1); assert.ok(b.alive); assert.ok(b.safe > 0);
  ev = shoot();
  assert.equal(ev.filter((e) => e.type === 'block').length, 1, 'пока защита — попадание не считается');
  run(st, {}, C.HIT_SAFE);
  b.buffs.shield = 3;
  ev = shoot();
  assert.equal(ev.filter((e) => e.type === 'block').length, 1, 'щит');
  b.buffs.shield = 0;
  ev = shoot();
  assert.equal(ev.filter((e) => e.type === 'kill').length, 1);
  assert.equal(b.alive, false);
});

test('своя пуля после отскока (с рикошетом) попадает в себя', () => {
  const st = fresh(['#####', '#1..#', '#...#', '#..2#', '#####']), t = st.tanks[0];
  t.spinDir = 0; st.tanks[1].spinDir = 0; t.x = 2.5; t.y = 1.5;
  st.bullets.push({ id: 5, owner: 0, x: 2.5, y: 2.6, vx: 0, vy: C.BULLET_SPEED, bounces: 1, life: 3, age: 1 });
  const ev = run(st, {}, 0.6);
  assert.ok(ev.some((e) => (e.type === 'hit' || e.type === 'kill') && e.tank === 0));
});

test('раунд кончается, когда остался один танк: очко победителю, пауза, новый раунд на следующей карте', () => {
  const st = T.create({ players: 3, seed: 3, target: 2 });
  assert.equal(st.mapId, 'yard');
  st.tanks[1].alive = false; st.tanks[2].alive = false;
  let ev = run(st, {}, C.TICK);
  assert.deepEqual(plain(ev.filter((e) => e.type === 'roundEnd')), [{ type: 'roundEnd', winner: 0 }]);
  assert.equal(st.tanks[0].score, 1); assert.equal(st.phase, 'roundEnd');
  ev = run(st, {}, C.ROUND_END + 0.1);
  assert.ok(ev.some((e) => e.type === 'round'));
  assert.equal(st.round, 2); assert.equal(st.mapId, 'cross');
  assert.ok(st.tanks.every((t) => t.alive && t.lives === C.LIVES && t.ammo === C.AMMO));
  st.tanks[1].alive = false; st.tanks[2].alive = false;
  ev = run(st, {}, C.TICK);
  assert.ok(ev.some((e) => e.type === 'over' && e.winner === 0));
  assert.equal(st.over, true);
  run(st, {}, 5);
  assert.equal(st.round, 2, 'после конца партии раунды не идут');
});

test('танк не проезжает сквозь стены и ящики, танки не наезжают друг на друга', () => {
  const st = fresh(['#######', '#1.c.2#', '#######']), a = st.tanks[0], b = st.tanks[1];
  a.angle = 0; a.spinDir = 0; b.spinDir = 0;
  run(st, { 0: true }, 3);
  assert.ok(a.x < 3 - C.TANK_R + 1e-6, 'упёрся в ящик');
  const st2 = fresh(['#######', '#1...2#', '#######']), p = st2.tanks[0], q = st2.tanks[1];
  p.angle = 0; q.angle = Math.PI;
  run(st2, { 0: true, 1: true }, 0.12); run(st2, {}, 0.01);
  p.angle = 0; q.angle = Math.PI; p.spinDir = q.spinDir = 0;
  st2.bullets = [];
  run(st2, { 0: true, 1: true }, 3);
  assert.ok(q.x - p.x >= C.TANK_R * 2 - 1e-6);
  assert.ok(p.x >= 1 + C.TANK_R - 1e-6 && q.x <= 6 - C.TANK_R + 1e-6);
});

test('одинаковое зерно и ввод — одинаковая партия; большой dt дробится на шаги', () => {
  const play = () => { const st = T.create({ players: 4, seed: 42 }); for (let i = 0; i < 300; i++) T.step(st, { 0: i % 20 < 8, 1: i % 13 < 4, 2: i % 31 < 15, 3: i % 7 < 2 }, C.TICK); return plain(st); };
  assert.deepEqual(play(), play());
  const a = T.create({ players: 2, seed: 1 }), b = T.create({ players: 2, seed: 1 });
  T.step(a, {}, 0.3); for (let i = 0; i < 9; i++) T.step(b, {}, C.TICK);
  assert.ok(Math.abs(a.tanks[0].angle - b.tanks[0].angle) < 1e-9);
});

test('5–6 игроков: большие арены 21×21 с шестью местами появления; 2–4 игрока — обычные 15×15', () => {
  assert.equal(T.BIG_MAPS.length, 3);
  T.BIG_MAPS.forEach((m) => {
    assert.equal(m.rows.length, 21, m.id);
    m.rows.forEach((r) => assert.equal(r.length, 21, m.id));
    assert.equal(T.parseMap(m.rows).spawns.filter(Boolean).length, 6, m.id);
  });
  const six = T.create({ players: 6, seed: 2 });
  assert.equal(six.w, 21); assert.equal(six.tanks.length, 6);
  const spots = new Set(six.tanks.map((t) => t.x + ',' + t.y));
  assert.equal(spots.size, 6, 'все танки на разных местах');
  assert.equal(T.create({ players: 4 }).w, 15);
  assert.equal(T.create({ players: 9 }).tanks.length, 6, 'больше шести нельзя');
});

test('партия по умолчанию — до 3 побед', () => {
  assert.equal(T.create({ players: 2 }).target, 3);
});
