const test = require('node:test');
const assert = require('node:assert');
const WebSocket = require('ws');
const { startServer } = require('../index');

function client(port, uid) {
  return new Promise((resolve) => {
    const ws = new WebSocket('ws://localhost:' + port), docs = [], pend = {}; let n = 0;
    const c = { docs, ws,
      call: (msg) => new Promise((res) => { const id = ++n; pend[id] = res; ws.send(JSON.stringify(Object.assign({ id }, msg))); }),
      last: () => docs[docs.length - 1] };
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw));
      if (m.t === 'ready') resolve(c);
      else if (m.t === 'doc') docs.push(m.doc);
      else if (m.id && pend[m.id]) pend[m.id](m);
    });
    ws.on('open', () => ws.send(JSON.stringify({ t: 'auth', token: 'test:' + uid })));
  });
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('сеть: два игрока за одним столом, создатель уходит — стол живёт', async () => {
  const s = await startServer({ insecure: true, config: { tickMs: 50, engineOptions: { startDelayMs: 0 } } });
  try {
    const a = await client(s.port, 'A'), b = await client(s.port, 'B');
    const created = await a.call({ t: 'create', game: 'yahtzee', opts: { size: 2, mode: 'turns', name: 'Аня' } });
    assert.ok(created.ok && created.code);
    const list = await b.call({ t: 'list', game: 'yahtzee' });
    assert.strictEqual(list.rooms.length, 1);
    assert.ok((await b.call({ t: 'join', game: 'yahtzee', code: created.code, hello: { name: 'Боря' } })).ok);
    assert.ok((await a.call({ t: 'act', code: created.code, action: { type: 'start' } })).ok);
    await wait(300);
    assert.strictEqual(b.last().status, 'playing');
    assert.ok((await a.call({ t: 'leave', code: created.code })).ok);
    await wait(300);
    assert.strictEqual(JSON.parse(b.last().meta).owner, 'B');
    const bad = await b.call({ t: 'act', code: created.code, action: { type: 'hack' } });
    assert.strictEqual(bad.error, 'bad-action');
  } finally { await s.close(); }
});

test('сеть: без токена не пускает', async () => {
  const s = await startServer({ insecure: true });
  try {
    const ws = new WebSocket('ws://localhost:' + s.port);
    const closed = new Promise((r) => ws.on('close', r));
    ws.on('open', () => ws.send(JSON.stringify({ t: 'auth', token: 'bad' })));
    await closed;
  } finally { await s.close(); }
});

test('кабинет: /admin/stats только для владельца, показывает столы и события', async () => {
  const verify = async (t) => { const m = /^(.+):(.+)$/.exec(String(t)); if (!m) throw new Error('bad'); return { uid: m[1], email: m[2], emailVerified: m[1] !== 'unverified' }; };
  const s = await startServer({ verify, adminEmails: ['Boss@x.com'], allowedOrigins: ['https://site.example'], config: { tickMs: 50, engineOptions: { startDelayMs: 0 } } });
  const get = (token, origin) => fetch('http://localhost:' + s.port + '/admin/stats', { headers: Object.assign({}, token ? { Authorization: 'Bearer ' + token } : {}, origin ? { Origin: origin } : {}) });
  try {
    const ws = new WebSocket('ws://localhost:' + s.port, { headers: { Origin: 'https://site.example' } });
    const opened = new Promise((r) => ws.on('message', (raw) => { if (JSON.parse(String(raw)).t === 'ready') r(); }));
    ws.on('open', () => ws.send(JSON.stringify({ t: 'auth', token: 'p1:p1@x.com' })));
    await opened;
    const created = new Promise((r) => ws.on('message', (raw) => { const m = JSON.parse(String(raw)); if (m.id === 1) r(m); }));
    ws.send(JSON.stringify({ id: 1, t: 'create', game: 'yahtzee', opts: { size: 2, mode: 'turns', name: 'Аня' } }));
    const c = await created;
    assert.strictEqual((await get('')).status, 401);
    assert.strictEqual((await get('p2:other@x.com', 'https://site.example')).status, 403);
    assert.strictEqual((await get('unverified:boss@x.com', 'https://site.example')).status, 403);
    assert.strictEqual((await get('boss:boss@x.com', 'https://evil.example')).status, 403);
    const ok = await get('boss:boss@x.com', 'https://site.example');
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(ok.headers.get('access-control-allow-origin'), 'https://site.example');
    const rep = await ok.json();
    assert.strictEqual(rep.rooms, 1);
    assert.strictEqual(rep.tables[0].code, c.code);
    assert.deepStrictEqual(rep.tables[0].players, ['Аня']);
    assert.strictEqual(rep.counters.created.yahtzee, 1);
    assert.ok(rep.events.some((e) => e.type === 'create' && e.name === 'Аня'));
    assert.ok(rep.counters.denied >= 3);
    ws.close();
  } finally { await s.close(); }
});

test('кабинет: /admin/wallets — баланс и партии всех игроков с сервера, только владельцу', async () => {
  const { MemLedger } = require('../ledger');
  const verify = async (t) => { const m = /^(.+):(.+)$/.exec(String(t)); if (!m) throw new Error('bad'); return { uid: m[1], email: m[2], emailVerified: true }; };
  const s = await startServer({ verify, ledger: new MemLedger(), adminEmails: ['boss@x.com'], config: { tickMs: 50 } });
  const get = (token) => fetch('http://localhost:' + s.port + '/admin/wallets', { headers: { Authorization: 'Bearer ' + token } });
  try {
    await s.wallet.act('A', { op: 'sync' });
    await s.wallet.act('A', { op: 'countPlay', source: 'yahtzee' });
    assert.strictEqual((await get('p2:other@x.com')).status, 403);
    const r = await get('boss:boss@x.com');
    assert.strictEqual(r.status, 200);
    const w = (await r.json()).wallets;
    assert.strictEqual(w.A.plays.yahtzee, 1);
    assert.strictEqual(w.A.balance, 5000);
  } finally { await s.close(); }
});

test('кабинет: менять баланс нельзя — адреса записи нет', async () => {
  const verify = async (t) => { const m = /^(.+):(.+)$/.exec(String(t)); if (!m) throw new Error('bad'); return { uid: m[1], email: m[2], emailVerified: true }; };
  const s = await startServer({ verify, adminEmails: ['boss@x.com'], config: { tickMs: 50 } });
  try {
    const r = await fetch('http://localhost:' + s.port + '/admin/balance', { method: 'POST', headers: { Authorization: 'Bearer boss:boss@x.com', 'Content-Type': 'application/json' }, body: JSON.stringify({ uid: 'A', balance: 99999 }) });
    assert.strictEqual(r.status, 404);
    const w = await fetch('http://localhost:' + s.port + '/admin/wallets', { method: 'POST', headers: { Authorization: 'Bearer boss:boss@x.com' } });
    assert.strictEqual(w.status, 405, 'кабинет только читает');
  } finally { await s.close(); }
});

test('ошибки из браузеров: принимаются только с сайта, одинаковые складываются, видны владельцу; спам ограничен', async () => {
  const verify = async (t) => { const m = /^(.+):(.+)$/.exec(String(t)); if (!m) throw new Error('bad'); return { uid: m[1], email: m[2], emailVerified: true }; };
  const s = await startServer({ verify, adminEmails: ['boss@x.com'], allowedOrigins: ['https://site.example'], config: { tickMs: 50 } });
  const send = (body, origin) => fetch('http://localhost:' + s.port + '/report', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36' }, origin ? { Origin: origin } : {}), body: JSON.stringify(body) });
  try {
    assert.strictEqual((await send({ msg: 'x' }, 'https://evil.example')).status, 403, 'чужой сайт не пишет');
    for (let i = 0; i < 3; i++) assert.strictEqual((await send({ msg: 'TypeError: a is undefined', where: '/games/blocks/ui.js:42:7', page: '/games/blocks/', stack: 'at f (ui.js:42)' }, 'https://site.example')).status, 204);
    await send({ msg: '<img src=x onerror=alert(1)>', where: '/x.js:1', page: '/' }, 'https://site.example');
    const r = await fetch('http://localhost:' + s.port + '/admin/stats', { headers: { Authorization: 'Bearer boss:boss@x.com', Origin: 'https://site.example' } });
    const errs = (await r.json()).clientErrors;
    const e = errs.find((x) => x.where === '/games/blocks/ui.js:42:7');
    assert.strictEqual(e.count, 3, 'одинаковые сложились');
    assert.deepStrictEqual(e.pages, ['/games/blocks/']);
    assert.deepStrictEqual(e.browsers, ['Chrome 130 · Android']);
    assert.strictEqual(errs.length, 2);
    let blocked = 0;
    for (let i = 0; i < 70; i++) if ((await send({ msg: 'spam ' + i }, 'https://site.example')).status === 429) blocked++;
    assert.ok(blocked >= 10, 'больше 60 в минуту с одного адреса не принимается: отклонено ' + blocked);
    assert.ok(s.manager.clientErrors.size <= 200);
  } finally { await s.close(); }
});

test('кабинет: без ADMIN_EMAILS доступа нет ни у кого', async () => {
  const s = await startServer({ insecure: true });
  try {
    const r = await fetch('http://localhost:' + s.port + '/admin/stats', { headers: { Authorization: 'Bearer test:boss' } });
    assert.strictEqual(r.status, 403);
  } finally { await s.close(); }
});

test('сеть: серверный кошелёк — баланс, награда по своим суммам, ставка за столом', async () => {
  const { MemLedger } = require('../ledger');
  const s = await startServer({ insecure: true, ledger: new MemLedger(), config: { tickMs: 50, engineOptions: { startDelayMs: 0 } } });
  try {
    const a = await client(s.port, 'A'), b = await client(s.port, 'B');
    const sync = await a.call({ t: 'wallet', op: 'sync' });
    assert.ok(sync.ok); assert.strictEqual(sync.state.balance, 5000);
    const rw = await a.call({ t: 'wallet', op: 'reward', source: 'blackjack', kind: 'win' });
    assert.strictEqual(rw.state.balance, 5250);
    assert.strictEqual((await a.call({ t: 'wallet', op: 'add', n: 99999 })).error, 'bad-request');
    const created = await a.call({ t: 'create', game: 'yahtzee', opts: { size: 2, mode: 'turns', name: 'Аня', stake: 250 } });
    assert.ok(created.ok);
    assert.strictEqual((await a.call({ t: 'wallet', op: 'sync' })).state.balance, 5000);
    assert.strictEqual((await b.call({ t: 'create', game: 'yahtzee', opts: { size: 2, mode: 'turns', stake: 1 } })).error, 'bad-stake');
  } finally { await s.close(); }
});

test('сеть: без серверного кошелька запросы кошелька и ставки отклоняются, столы работают как раньше', async () => {
  const s = await startServer({ insecure: true, ledger: null, config: { tickMs: 50, engineOptions: { startDelayMs: 0 } } });
  try {
    const a = await client(s.port, 'A');
    assert.strictEqual((await a.call({ t: 'wallet', op: 'sync' })).error, 'wallet-off');
    assert.strictEqual((await a.call({ t: 'create', game: 'yahtzee', opts: { size: 2, mode: 'turns', stake: 100 } })).error, 'stakes-off');
    assert.ok((await a.call({ t: 'create', game: 'yahtzee', opts: { size: 2, mode: 'turns' } })).ok);
  } finally { await s.close(); }
});

test('посетители: гости и вошедшие по дням, номер устройства без личных данных; в базу — одним документом на день', async () => {
  const { MemLedger } = require('../ledger');
  const verify = async (t) => { const m = /^(.+):(.+)$/.exec(String(t)); if (!m) throw new Error('bad'); return { uid: m[1], email: m[2], emailVerified: true }; };
  const ledger = new MemLedger();
  let s = await startServer({ verify, ledger, ratings: false, adminEmails: ['boss@x.com'], allowedOrigins: ['https://site.example'], config: { tickMs: 50 } });
  const visit = (srv, body, origin) => fetch('http://localhost:' + srv.port + '/visit', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 SamsungBrowser/27.0 Chrome/130.0 Mobile Safari/537.36' }, origin === null ? {} : { Origin: origin || 'https://site.example' }), body: JSON.stringify(body) });
  const report = async (srv) => (await fetch('http://localhost:' + srv.port + '/admin/visits', { headers: { Authorization: 'Bearer boss:boss@x.com', Origin: 'https://site.example' } })).json();
  try {
    assert.strictEqual((await visit(s, { d: 'guest00001', p: '' }, 'https://evil.example')).status, 403, 'чужой сайт не пишет');
    await visit(s, { d: 'guest00001', p: '', s: 'google' });
    await visit(s, { d: 'guest00001', p: '2048' });
    await visit(s, { d: 'guest00001', p: '2048' });
    await visit(s, { d: 'player0001', p: 'checkers', u: 'UID123' });
    await visit(s, { d: 'BAD!', p: '' });
    await visit(s, { d: 'lookonly01', p: 'checkers' });                 // гость только посмотрел
    await visit(s, { d: 'guest00001', g: '2048' });                     // гость начал партию
    const no = await fetch('http://localhost:' + s.port + '/admin/visits', { headers: { Authorization: 'Bearer joe:joe@x.com', Origin: 'https://site.example' } });
    assert.strictEqual(no.status, 403, 'чужой аккаунт не видит');
    let r = await report(s);
    const today = r.days[r.days.length - 1];
    assert.deepStrictEqual([today.devices, today.guests, today.signed, today.views, today.players, today.games], [3, 2, 1, 5, 1, 1]);
    assert.ok(!r.devices.find((x) => x.d === 'lookonly01'), 'гость, который не играл, в список не попадает');
    assert.strictEqual(r.totals.day.devices, 3, 'но в цифрах он есть');
    assert.deepStrictEqual(r.devices.find((x) => x.d === 'guest00001').games, { '2048': 1 });
    const g = r.devices.find((x) => x.d === 'guest00001');
    assert.deepStrictEqual(g.pages, { catalog: 1, '2048': 2 });
    assert.strictEqual(g.src, 'google'); assert.strictEqual(g.uid, ''); assert.strictEqual(g.browser, 'Samsung Internet 27 · Android');
    assert.strictEqual(r.devices.find((x) => x.d === 'player0001').uid, 'UID123');
    // запись в базу и перезапуск сервера: прежнее не теряется, новое добавляется
    assert.strictEqual(await s.manager.flushVisits(), 1, 'один документ на день');
    assert.strictEqual(await s.manager.flushVisits(), 0, 'без новых визитов не пишет');
    await s.close();
    s = await startServer({ verify, ledger, ratings: false, adminEmails: ['boss@x.com'], allowedOrigins: ['https://site.example'], config: { tickMs: 50 } });
    await visit(s, { d: 'guest00001', p: 'blocks' });
    await s.manager.flushVisits();
    r = await report(s);
    const g2 = r.devices.find((x) => x.d === 'guest00001');
    assert.strictEqual(g2.views, 4); assert.deepStrictEqual(g2.pages, { catalog: 1, '2048': 2, blocks: 1 });
    assert.deepStrictEqual(g2.games, { '2048': 1 }, 'партии пережили перезапуск');
    assert.strictEqual(r.devices.length, 2);
  } finally { await s.close(); }
});

test('гости: статистика (партии, победы, рекорды) и время в играх приходят с отметкой посещения; чистятся и переживают запись в базу', async () => {
  const { MemLedger } = require('../ledger');
  const verify = async (t) => { const m = /^(.+):(.+)$/.exec(String(t)); if (!m) throw new Error('bad'); return { uid: m[1], email: m[2], emailVerified: true }; };
  const ledger = new MemLedger();
  let s = await startServer({ verify, ledger, ratings: false, adminEmails: ['boss@x.com'], allowedOrigins: ['https://site.example'], config: { tickMs: 50 } });
  const visit = (body) => fetch('http://localhost:' + s.port + '/visit', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://site.example' }, body: JSON.stringify(body) });
  const report = async () => (await fetch('http://localhost:' + s.port + '/admin/visits', { headers: { Authorization: 'Bearer boss:boss@x.com', Origin: 'https://site.example' } })).json();
  try {
    await visit({ d: 'guest00002', p: 'checkers', st: { p: { checkers: 5, 'bad key!': 3, tanks: -1 }, w: { 'checkers-easy': 2 }, ms: { novice: 41, expert: 'x' }, sc: { '2048': 3072, blocks: 1.5 } }, pt: { checkers: 600, durak: 'много' } });
    await visit({ d: 'guest00002', k: 'pt', pt: { checkers: 900 } });                       // только время: не просмотр
    await visit({ d: 'signed0001', p: '', u: 'UID9', st: { p: { checkers: 1 } }, pt: { durak: 120 } });
    const r = await report();
    const g = r.devices.find((x) => x.d === 'guest00002');
    assert.deepStrictEqual(g.st, { p: { checkers: 5 }, w: { 'checkers-easy': 2 }, ms: { novice: 41 }, sc: { '2048': 3072 } });
    assert.deepStrictEqual(g.pt, { checkers: 900 });
    assert.strictEqual(g.views, 1, 'отправка времени — не просмотр');
    const p = r.devices.find((x) => x.d === 'signed0001');
    assert.strictEqual(p.st, undefined, 'у вошедших статистики гостя нет'); assert.deepStrictEqual(p.pt, { durak: 120 });
    assert.deepStrictEqual(r.totals.time, { checkers: 900, durak: 120 });
    await s.manager.flushVisits(); await s.close();
    s = await startServer({ verify, ledger, ratings: false, adminEmails: ['boss@x.com'], allowedOrigins: ['https://site.example'], config: { tickMs: 50 } });
    const r2 = await report();
    assert.deepStrictEqual(r2.devices.find((x) => x.d === 'guest00002').pt, { checkers: 900 }, 'пережило перезапуск');
  } finally { await s.close(); }
});
