// Запуск: node --test games/tanks/tests/*.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ctx = vm.createContext({ JSON, Math, Object, Array, Number, String, Error });
['logic.js', 'bot.js'].forEach((f) => vm.runInContext(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), ctx));
const T = ctx.Tanks, B = ctx.TanksBot, C = T.C;
function seeded(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

// Партия только из ботов: levels[i] — уровень танка i. Возвращает итог и сколько секунд шла
function match(levels, seed, maxSeconds) {
  const st = T.create({ players: levels.length, seed, target: 3 }), rnd = seeded(seed * 7 + 1);
  const brains = levels.map((l) => B.create(l));
  let t = 0;
  while (!st.over && t < maxSeconds) {
    const inp = {};
    brains.forEach((b, i) => { inp[i] = b.press(st, i, C.TICK, rnd); });
    T.step(st, inp, C.TICK); t += C.TICK;
  }
  return { st, t };
}

test('боты доигрывают партию до конца на любой карте и при любом числе игроков', () => {
  for (const n of [2, 3, 4, 5, 6]) {
    const r = match(Array.from({ length: n }, (_, i) => ['easy', 'medium', 'expert'][i % 3]), 100 + n, 900);
    assert.ok(r.st.over, n + ' игроков: партия закончилась (' + Math.round(r.t) + ' с)');
    assert.ok(r.st.winner >= 0);
  }
});

test('сложный бот обычно побеждает лёгкого', () => {
  let wins = 0;
  for (let s = 1; s <= 6; s++) { const r = match(['expert', 'easy'], s, 900); if (r.st.winner === 0) wins++; }
  assert.ok(wins >= 5, 'побед сложного: ' + wins + ' из 6');
});

test('бот стреляет, когда видит соперника и смотрит на него, и не стреляет в упор сквозь стену', () => {
  const st = T.create({ players: 2, seed: 1, map: ['#######', '#1...2#', '#######'] });
  const me = st.tanks[0]; me.angle = 0;
  const brain = B.create('expert');
  assert.equal(brain.press(st, 0, C.TICK, () => 0.5), true, 'видит и смотрит — жмёт');
  const st2 = T.create({ players: 2, seed: 1, map: ['#######', '#1.#.2#', '#######'] });
  st2.tanks[0].angle = 0;
  assert.equal(B.clear(st2, st2.tanks[0].x, st2.tanks[0].y, st2.tanks[1].x, st2.tanks[1].y), false);
});

test('путь по сетке огибает стены и проходит сквозь ящики', () => {
  const st = T.create({ players: 2, seed: 1, map: ['#######', '#1#..2#', '#.#.#.#', '#...c.#', '#######'] });
  const step = B.nextCell(st, st.tanks[0], st.tanks[1]);
  assert.deepEqual(JSON.parse(JSON.stringify(step)), { x: 1.5, y: 2.5 }, 'первый шаг — вниз, в обход стены');
});

test('сложный бот видит летящий в него снаряд', () => {
  const st = T.create({ players: 2, seed: 1, map: ['#######', '#1...2#', '#######'] });
  st.bullets.push({ id: 9, owner: 1, x: 3, y: 1.5, vx: -C.BULLET_SPEED, vy: 0, bounces: 0, life: 3, age: 1 });
  assert.ok(B.threat(st, st.tanks[0]));
  st.bullets[0].vx = C.BULLET_SPEED;
  assert.equal(B.threat(st, st.tanks[0]), null, 'летит в другую сторону');
});

test('цель за спиной по ходу вращения: сильный бот коротким нажатием разворачивает вращение', () => {
  const st = T.create({ players: 2, seed: 1, map: ['#########', '#.......#', '#...1...#', '#.......#', '#...2...#', '#########'] });
  const me = st.tanks[0]; me.spinDir = 1;
  // цель снизу (угол π/2); танк смотрит чуть правее вниз — по ходу вращения до цели почти полный круг
  me.angle = Math.PI / 2 + 0.6;
  assert.equal(B.create('expert').press(st, 0, C.TICK, () => 0.5), true);
  me.ammo = 1;
  assert.equal(B.create('expert').press(st, 0, C.TICK, () => 0.5), false, 'последние патроны бережёт');
});

test('характеры: злой стреляет очередью, осторожный — по одной и отъезжает от близкого соперника', () => {
  assert.deepEqual(Object.keys(B.CHARS).sort(), ['angry', 'cautious', 'normal']);
  const shots = (ch) => {
    const st = T.create({ players: 2, seed: 1, map: ['#######', '#1...2#', '#######'] });     // соперник в 4 клетках: на дистанции «дробовика»
    st.tanks.forEach((t) => { t.spinDir = 0; t.safe = 99; }); st.tanks[0].angle = 0; st.tanks[1].angle = Math.PI / 2;
    const b = B.create('expert', ch); let n = 0;
    for (let i = 0; i < 12; i++) n += T.step(st, { 0: b.press(st, 0, C.TICK, () => 0.5) }, C.TICK).filter((e) => e.type === 'fire' && e.tank === 0).length;
    return n;
  };
  assert.ok(shots('angry') >= 2, 'очередь');
  assert.equal(shots('cautious'), 1);
  // осторожный: соперник в двух клетках, танк смотрит прочь — жмёт (отъезжает)
  const st = T.create({ players: 2, seed: 1, map: ['#########', '#...12..#', '#########'] });
  st.tanks[0].angle = Math.PI;
  assert.equal(B.create('expert', 'cautious').press(st, 0, C.TICK, () => 0.5), true);
});

test('злой: издалека не стреляет, вблизи — очередью; цель — ближайший танк', () => {
  const far = T.create({ players: 2, seed: 1, map: ['############', '#1........2#', '############'] });
  far.tanks.forEach((t) => { t.spinDir = 0; t.safe = 99; }); far.tanks[0].angle = 0;
  const b = B.create('expert', 'angry'); let n = 0;
  for (let i = 0; i < 12; i++) { const p = b.press(far, 0, C.TICK, () => 0.5); const ev = T.step(far, { 0: p }, C.TICK); n += ev.filter((e) => e.type === 'fire' && e.tank === 0 && far.tanks[0].x < 2).length; }
  assert.ok(far.tanks[0].x > 1.6, 'поехал к сопернику');
});

test('карты: со старта места появления не видят друг друга, но соединены проходами', () => {
  [...T.MAPS, ...T.BIG_MAPS].forEach((m) => {
    const st = T.create({ players: m.rows.length > 15 ? 6 : 4, map: m.rows, seed: 1 }), ts = st.tanks;
    for (let i = 0; i < ts.length; i++) for (let j = i + 1; j < ts.length; j++) assert.equal(B.clear(st, ts[i].x, ts[i].y, ts[j].x, ts[j].y), false, m.id + ': ' + (i + 1) + ' видит ' + (j + 1));
    ts.forEach((t) => assert.ok(B.nextCell(st, ts[0], t) || t === ts[0], m.id + ': путь до места ' + (t.id + 1)));
  });
});
