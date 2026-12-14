// Менеджер столов: держит комнаты в памяти и гоняет для каждой тот же движок, что раньше работал в браузере создателя
// (shared/rooms.js для блэкджека, shared/rooms-turns.js для «Ятзи»). Создатель стола теперь обычный игрок: если он уходит,
// роль «создателя» переходит следующему, а стол живёт, пока за ним есть люди.
// Сокеты сюда не заходят: подключение — любой объект { uid, send(obj) }, поэтому менеджер проверяется тестами без сети.
const crypto = require('node:crypto');
const { MemStore, decodeFields } = require('./memstore');

const ACTIONS = ['attack', 'defend', 'transfer', 'take', 'pass', 'chat', 'leave', 'here', 'again', 'start', 'rematch', 'close', 'bet', 'hit', 'stand', 'double', 'split', 'sitout', 'roll', 'hold', 'score', 'fold', 'check', 'call', 'raise', 'allin', 'ready', 'place', 'unplace', 'shoot', 'radar', 'sub', 'bomber', 'concede', 'move'];
const GAMES = ['blackjack', 'yahtzee', 'poker', 'poker-simple', 'battleship', 'checkers', 'durak'];
const POKER = ['poker', 'poker-simple'];
const STAKE_GAMES = ['yahtzee', 'battleship', 'checkers', 'durak'];     // в каких играх за столом бывает ставка

// Браузер и система коротко (без лишних подробностей): «Chrome 120 · Android», «Safari · iOS», «Samsung Internet · Android»
function browserOf(ua) {
  ua = String(ua || '');
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  const m = ua.match(/SamsungBrowser\/(\d+)/) ? ['Samsung Internet', ua.match(/SamsungBrowser\/(\d+)/)[1]] : ua.match(/YaBrowser\/(\d+)/) ? ['Яндекс', ua.match(/YaBrowser\/(\d+)/)[1]] : ua.match(/Edg\/(\d+)/) ? ['Edge', ua.match(/Edg\/(\d+)/)[1]] : ua.match(/OPR\/(\d+)/) ? ['Opera', ua.match(/OPR\/(\d+)/)[1]] : ua.match(/Firefox\/(\d+)/) ? ['Firefox', ua.match(/Firefox\/(\d+)/)[1]] : ua.match(/Chrome\/(\d+)/) ? ['Chrome', ua.match(/Chrome\/(\d+)/)[1]] : ua.match(/Version\/(\d+).*Safari/) ? ['Safari', ua.match(/Version\/(\d+).*Safari/)[1]] : null;
  const tg = /Telegram/i.test(ua) ? ' (Telegram)' : '';
  return m ? m[0] + ' ' + m[1] + tg + (os ? ' · ' + os : '') : (os || 'другой');
}

const STAKE_MIN_MS = { yahtzee: 90000, battleship: 45000, checkers: 40000, durak: 60000 };     // партия короче этого — не в счёт (победа в топ; ставка при сдаче возвращается)
// Ник игрока: без управляющих и невидимых символов (переворот текста, нулевая ширина, пустые хангыль-буквы), без оборванных эмодзи,
// не длиннее 20 знаков; пустой — «Игрок» (как profile.defaultName в locales/ru.js). То же делает браузер (shared/profile.js)
const NAME_BAD = /[\u0000-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u2028-\u202E\u2060-\u206F\u3164\uFE00-\uFE0E\uFEFF\uFFA0\uFFF0-\uFFFF]/g;
function cleanName(v) {
  const chars = Array.from(String(v === undefined || v === null ? '' : v).replace(NAME_BAD, '').replace(/[\uD800-\uDFFF]/g, (c, i, str) => (/[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(str.slice(i, i + 2)) || /[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(str.slice(i - 1, i + 1)) ? c : '')).replace(/\s+/g, ' ').trim());
  let out = '';
  for (const ch of chars) { if ((out + ch).length > 20) break; out += ch; }
  out = out.trim();
  return out || 'Игрок';
}
function fail(code) { const e = new Error(code); e.code = code; return e; }

class RoomManager {
  constructor(opts) {
    this.engine = opts.engine;
    this.now = opts.now || Date.now;
    this.wallet = opts.wallet || null;     // серверный кошелёк (server/wallet-service.js); без него ставки за столами выключены
    this.cfg = Object.assign({ tickMs: 250, maxRooms: 300, graceMs: 45000, emptyMs: 600000, closedKeepMs: 5000, minStake: 25, maxStake: 100000, strayMs: 10000, maxLobbiesPerUid: 2, lobbyMs: 900000, engineOptions: {} }, opts.config || {});
    this.rooms = new Map();           // код → { game, host, subs: Set, fields, ticking, again, emptySince, closedAt }
    this.conns = new Set();
    this.graces = new Map();          // uid + код → таймер выхода после обрыва связи
    this.misses = new Map();          // uid → { at, n }: неудачные входы по коду за последнюю минуту
    this.store = new MemStore({ onDoc: (code, f) => this.onDoc(code, f) });
    this.apis = {};
    // Тасовка колоды онлайн-покера и коды столов — криптостойкий генератор (Math.random предсказуем по наблюдаемым картам)
    const rng = opts.rng || (() => crypto.randomInt(0, 4294967296) / 4294967296);
    const base = { fetch: this.store.fetch, getToken: async () => 'server', uid: 'server', projectId: 'p', db: 'd', now: this.now, rng, options: this.cfg.engineOptions };
    this.apis.blackjack = this.engine.PlatformRooms.create(Object.assign({}, base, { game: this.engine.Blackjack, gameOptions: { simple: true } }));
    this.apis.yahtzee = this.engine.PlatformTurnRooms.create(Object.assign({}, base, { game: this.engine.YahtzeeTable, gameId: 'yahtzee' }));
    this.apis.battleship = this.engine.PlatformTurnRooms.create(Object.assign({}, base, { game: this.engine.Battleship, gameId: 'battleship' }));
    this.apis.checkers = this.engine.PlatformTurnRooms.create(Object.assign({}, base, { game: this.engine.Checkers, gameId: 'checkers' }));
    this.apis.durak = this.engine.PlatformTurnRooms.create(Object.assign({}, base, { game: this.engine.Durak, gameId: 'durak' }));
    // Серверный баланс: стек за покерным столом берётся залогом перед каждой раздачей, а после неё возвращается с итогом
    const pk = this.wallet ? { gate: (code, asks) => this.pokerGate(code, asks), onSettle: (code, list, voided) => this.pokerSettle(code, list, voided) } : {};
    this.apis.poker = this.engine.PlatformPokerRooms.create(Object.assign({}, base, pk, { game: this.engine.Poker, gameId: 'poker', gameOptions: { variant: 'classic' } }));
    this.apis['poker-simple'] = this.engine.PlatformPokerRooms.create(Object.assign({}, base, pk, { game: this.engine.Poker, gameId: 'poker-simple', gameOptions: { variant: 'simple' } }));
    this.timer = null;
    // Журнал событий и счётчики для личного кабинета владельца (в памяти, после перезапуска сервера начинаются заново)
    this.startedAt = this.now();
    this.events = [];
    this.clientErrors = new Map();
    this.visitDays = new Map();       // день (UTC) → { devs: Map(номер устройства → визиты), loaded, dirty }     // ошибки из браузеров игроков: «текст|место» → { msg, where, stack, first, last, count, pages, browsers }
    this.counters = { created: { blackjack: 0, yahtzee: 0, poker: 0, 'poker-simple': 0, battleship: 0, checkers: 0, durak: 0 }, joins: 0, leaves: 0, starts: 0, errors: 0, denied: 0, connects: 0, peakConns: 0, peakRooms: 0 };
  }

  event(type, o) {
    o = o || {};
    this.events.push({ t: this.now(), type: type, game: o.game || '', code: o.code || '', uid: o.uid ? String(o.uid).slice(0, 8) : '', name: o.name || '', info: o.info || '' });
    if (this.events.length > (this.cfg.eventLimit || 300)) this.events.shift();
  }
  nameOf(room, uid) { const m = this.members(room).filter((x) => x.uid === uid)[0]; return m ? m.name : ''; }
  // Данные для кабинета: сводка, живые столы и последние события (новые сверху)
  // ---------- Ошибки из браузеров игроков (для кабинета) ----------
  // Одинаковые ошибки (текст + место) складываются в одну строку со счётчиком; хранится не больше 200 разных, самые старые уходят
  reportError(r, ua) {
    const str = (v, n) => String(v === undefined || v === null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').slice(0, n);
    const msg = str(r.msg, 300), where = str(r.where, 200), page = str(r.page, 120).replace(/[?#].*$/, '');
    if (!msg) return;
    const key = msg + '|' + where, t = this.now();
    let e = this.clientErrors.get(key);
    if (!e) {
      if (this.clientErrors.size >= 200) { let old = null; this.clientErrors.forEach((x, k) => { if (!old || x.last < this.clientErrors.get(old).last) old = k; }); this.clientErrors.delete(old); }
      e = { msg, where, stack: str(r.stack, 800), first: t, last: t, count: 0, pages: [], browsers: [] };
      this.clientErrors.set(key, e);
    }
    e.count++; e.last = t;
    if (page && e.pages.indexOf(page) < 0 && e.pages.length < 6) e.pages.push(page);
    const br = browserOf(ua);
    if (br && e.browsers.indexOf(br) < 0 && e.browsers.length < 6) e.browsers.push(br);
  }

  // ---------- Посетители (гости и вошедшие) для кабинета ----------
  // Браузер раз за загрузку страницы присылает случайный номер устройства (без имени и адреса), страницу, uid, если игрок вошёл, и откуда пришёл.
  // Визиты копятся по дням (UTC) в памяти; раз в 30 минут день целиком пишется в базу одним документом visits/<день> — одна запись на день, а не на визит.
  // После перезапуска сервера накопленное в памяти сливается с тем, что уже лежит в базе
  visit(b, ua) {
    const d = typeof b.d === 'string' && /^[a-z0-9]{8,20}$/.test(b.d) ? b.d : null;
    if (!d) return;
    const page = typeof b.p === 'string' && /^[a-z0-9-]{0,24}$/.test(b.p) ? (b.p || 'catalog') : 'catalog';
    const game = typeof b.g === 'string' && /^[a-z0-9-]{1,24}$/.test(b.g) ? b.g : '';        // отметка «начал партию» (не просмотр страницы)
    const uid = typeof b.u === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(b.u) ? b.u : '';
    const src = ['google', 'yandex', 'telegram', 'vk', 'whatsapp', 'bing', 'other'].indexOf(b.s) >= 0 ? b.s : '';
    const pt = RoomManager.cleanCounts(b.pt, 100000000);             // время в играх, секунды по играм (накоплено в браузере)
    const t = this.now(), day = new Date(t).toISOString().slice(0, 10);
    let map = this.visitDays.get(day);
    if (!map) { map = { devs: new Map(), loaded: !this.visitLedger() }; this.visitDays.set(day, map); }
    let r = map.devs.get(d);
    if (!r) { if (map.devs.size >= 5000) return; r = { f: t, l: t, v: 0, p: {}, g: {}, b: '', u: '', s: '' }; map.devs.set(d, r); }
    if (Object.keys(pt).length) r.pt = pt;
    if (b.k === 'pt') { if (uid) r.u = uid; map.dirty = true; return; }      // только время в играх: не просмотр страницы
    r.l = Math.max(r.l, t);
    if (game) { r.g = r.g || {}; r.g[game] = (r.g[game] || 0) + 1; }
    else { r.v++; r.p[page] = (r.p[page] || 0) + 1; }
    if (uid) r.u = uid;
    if (src && !r.s) r.s = src;
    if (!uid && b.st && map.devs.size <= 2000) { const gs = RoomManager.cleanGuestStats(b.st); if (gs) r.st = gs; }     // статистика гостя: последняя присланная
    r.b = browserOf(ua) || r.b;
    map.dirty = true;
    // старые дни из памяти убираем (в базе они остаются)
    if (this.visitDays.size > 3) Array.from(this.visitDays.keys()).sort().slice(0, -3).forEach((k) => { const m = this.visitDays.get(k); if (!m.dirty) this.visitDays.delete(k); });
  }
  visitLedger() { return this.wallet && this.wallet.ledger ? this.wallet.ledger : null; }
  static mergeVisit(a, b) {
    if (!a) return b; if (!b) return a;
    const sum = (x, y) => { const o = Object.assign({}, x || {}); Object.keys(y || {}).forEach((k) => { o[k] = (o[k] || 0) + y[k]; }); return o; };
    const out = { f: Math.min(a.f, b.f), l: Math.max(a.l, b.l), v: a.v + b.v, p: sum(a.p, b.p), g: sum(a.g, b.g), b: b.b || a.b, u: b.u || a.u, s: a.s || b.s };
    const st = (b.l >= a.l ? b.st || a.st : a.st || b.st);         // статистика гостя — самая свежая
    if (st) out.st = st;
    const pt = (b.l >= a.l ? b.pt || a.pt : a.pt || b.pt);         // время в играх — копится в браузере, берём самое свежее
    if (pt) out.pt = pt;
    return out;
  }
  static cleanCounts(o, max) {
    const out = {};
    if (o && typeof o === 'object' && !Array.isArray(o)) Object.keys(o).slice(0, 30).forEach((k) => { const v = o[k]; if (/^[a-z0-9-]{1,40}$/.test(k) && Number.isInteger(v) && v > 0) out[k] = Math.min(v, max); });
    return out;
  }
  // Статистика гостя из браузера: только числа, ограниченные по размеру (документ дня в базе не должен разрастаться)
  static cleanGuestStats(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const int = (v, max) => (Number.isInteger(v) && v >= 0 ? Math.min(v, max) : 0);
    const counts = (o) => { const out = {}; if (o && typeof o === 'object' && !Array.isArray(o)) Object.keys(o).slice(0, 30).forEach((k) => { if (/^[a-z0-9-]{1,40}$/.test(k)) { const v = int(o[k], 10000000); if (v) out[k] = v; } }); return out; };
    const p = counts(raw.p);
    if (!Object.keys(p).length) return null;
    const ms = {}; ['novice', 'amateur', 'expert'].forEach((k) => { const v = raw.ms && raw.ms[k]; if (Number.isInteger(v) && v > 0 && v < 6000) ms[k] = v; });
    const sc = {}; ['2048', 'blocks'].forEach((k) => { const v = int(raw.sc && raw.sc[k], 50000000); if (v) sc[k] = v; });
    return { p, w: counts(raw.w), ms, sc };
  }
  async loadVisitDay(day) {
    const ledger = this.visitLedger();
    let map = this.visitDays.get(day);
    if (map && map.loaded) return map;
    let stored = {};
    if (ledger) { const doc = await ledger.get('visits', day); stored = doc && typeof doc === 'object' ? doc : {}; }      // хранилище само держит документ одной JSON-строкой
    map = this.visitDays.get(day) || { devs: new Map(), loaded: false };
    Object.keys(stored).forEach((d) => { map.devs.set(d, RoomManager.mergeVisit(stored[d], map.devs.get(d))); });
    map.loaded = true;
    this.visitDays.set(day, map);
    return map;
  }
  async flushVisits() {
    const ledger = this.visitLedger();
    if (!ledger || this.flushingVisits) return 0;
    this.flushingVisits = true;
    let n = 0;
    try {
      for (const [day, m] of Array.from(this.visitDays.entries())) {
        if (!m.dirty) continue;
        const map = await this.loadVisitDay(day);
        map.dirty = false;
        const obj = {}; map.devs.forEach((r, d) => { obj[d] = r; });
        try { await ledger.commit([{ op: 'set', coll: 'visits', id: day, data: obj }]); n++; } catch (e) { map.dirty = true; }
      }
    } finally { this.flushingVisits = false; }
    return n;
  }
  // Для кабинета: последние days дней — по дням и по устройствам
  async visitsReport(days) {
    days = Math.min(Math.max(1, Math.floor(days) || 14), 31);
    const t = this.now(), list = [];
    for (let i = days - 1; i >= 0; i--) list.push(new Date(t - i * 86400000).toISOString().slice(0, 10));
    const devs = new Map(), byDay = [];
    for (const day of list) {
      let map;
      try { map = await this.loadVisitDay(day); } catch (e) { map = this.visitDays.get(day) || { devs: new Map() }; }
      const row = { day, devices: 0, guests: 0, signed: 0, views: 0, players: 0, games: 0 };
      map.devs.forEach((r, d) => {
        const plays = Object.keys(r.g || {}).reduce((a, k) => a + r.g[k], 0);
        row.devices++; row.views += r.v; if (r.u) row.signed++; else row.guests++;
        if (plays) { row.players++; row.games += plays; }
        const x = devs.get(d);
        devs.set(d, x ? Object.assign(RoomManager.mergeVisit(x, r), { days: x.days + 1 }) : Object.assign({}, r, { p: Object.assign({}, r.p), g: Object.assign({}, r.g), days: 1 }));
      });
      byDay.push(row);
    }
    // Список устройств: все вошедшие и только те гости, кто сыграл хотя бы одну партию (остальные гости — только в цифрах totals и по дням)
    const all = Array.from(devs.entries()).map(([d, r]) => ({ d, first: r.f, last: r.l, days: r.days, views: r.v, pages: r.p, games: r.g || {}, plays: Object.keys(r.g || {}).reduce((a, k) => a + r.g[k], 0), browser: r.b, uid: r.u, src: r.s, st: r.u ? undefined : r.st, pt: r.pt || {} }));
    const totals = { day: { devices: 0, guests: 0, signed: 0, players: 0, fresh: 0, back: 0 }, week: { devices: 0, players: 0 }, sources: {}, pages: {}, games: {}, time: {} };
    all.forEach((x) => {
      if (t - x.last < 86400000) { const k = totals.day; k.devices++; if (x.uid) k.signed++; else k.guests++; if (x.plays) k.players++; }
      if (t - x.first < 86400000) totals.day.fresh++;
      if (t - x.last < 7 * 86400000) {
        totals.week.devices++; if (x.plays) totals.week.players++; if (x.days > 1) totals.day.back++;
        const s = x.src || 'direct'; totals.sources[s] = (totals.sources[s] || 0) + 1;
        Object.keys(x.pages).forEach((k) => { totals.pages[k] = (totals.pages[k] || 0) + x.pages[k]; });
        Object.keys(x.games).forEach((k) => { totals.games[k] = (totals.games[k] || 0) + x.games[k]; });
        Object.keys(x.pt).forEach((k) => { totals.time[k] = (totals.time[k] || 0) + x.pt[k]; });
      }
    });
    const devices = all.filter((x) => x.uid || x.plays > 0 || x.st || Object.keys(x.pt).length).sort((a, b) => b.last - a.last).slice(0, 500);
    return { now: t, days: byDay, totals, devices };
  }

  adminReport() {
    const tables = [];
    this.rooms.forEach((room, code) => {
      const d = room.fields || {};
      tables.push({ code, game: room.game, status: d.status || '', size: d.size || 0, players: this.members(room).map((m) => m.name || '—'), private: d.private === true, mode: d.mode || '', online: room.subs.size });
    });
    const t = this.now();
    return {
      now: t, startedAt: this.startedAt, uptimeMs: t - this.startedAt, rooms: this.rooms.size, conns: this.conns.size,
      people: new Set(Array.from(this.conns).map((c) => c.uid).filter(Boolean)).size,      // разных людей онлайн (у одного может быть несколько вкладок)
      counters: JSON.parse(JSON.stringify(this.counters)), tables, events: this.events.slice().reverse(),
      clientErrors: Array.from(this.clientErrors.values()).sort((a, b) => b.last - a.last).slice(0, 100)
    };
  }

  start() { if (!this.timer) this.timer = setInterval(() => this.tick(), this.cfg.tickMs); return this; }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; this.graces.forEach((t) => clearTimeout(t)); this.graces.clear(); }

  // ---------- Документы комнат ----------
  onDoc(code, fields) {
    const room = this.rooms.get(code);
    const doc = decodeFields(fields);
    if (room) { room.fields = doc; room.subs.forEach((c) => c.send({ t: 'doc', code, doc: this.docFor(doc, c.uid) })); if (room.stake) this.watchStake(code, room); if (this.wallet) this.watchWins(room, doc); }
    else this.pendingDoc = { code, doc };            // документ пришёл раньше, чем комната записана (при создании)
  }
  // Скрытые карты покера: поле `hole` (карты всех игроков) никому не уходит, каждому клиенту кладутся только его карты (`mine`)
  docFor(doc, uid) {
    if (doc && typeof doc.secret === 'string') {          // скрытое у каждого игрока (корабли «Морского боя»): общее поле убирается, свою часть получает владелец
      const out = Object.assign({}, doc);
      delete out.secret;
      try { const own = JSON.parse(doc.secret)[uid]; if (own) out.mine = JSON.stringify(own); } catch (e) { /* без своей части */ }
      return out;
    }
    if (!doc || typeof doc.hole !== 'string') return doc;
    const out = Object.assign({}, doc);
    delete out.hole;
    try { const mine = JSON.parse(doc.hole)[uid]; if (mine) out.mine = JSON.stringify(mine); } catch (e) { /* без своих карт */ }
    return out;
  }
  members(room) { try { return JSON.parse(room.fields.meta).members || []; } catch (e) { return []; } }
  isMember(room, uid) { return this.members(room).some((m) => m.uid === uid); }

  // ---------- Запросы клиентов ----------
  list(game) {
    const out = [];
    this.rooms.forEach((room, code) => {
      const d = room.fields;
      if (!d || room.game !== game || d.status !== 'lobby' || d.private === true || d.players >= d.size) return;
      out.push({ code, size: d.size, players: d.players, hostName: d.hostName || '', bots: d.fillBots === true, mode: d.mode || '', game, private: false, stake: d.stake || 0 });
    });
    return out.slice(0, 30);
  }

  connsOf(uid) { let n = 0; this.conns.forEach((c) => { if (c.uid === uid) n++; }); return n; }
  // Столы, которые создал этот игрок и которые ещё ждут соперников (идущие партии не в счёт)
  lobbiesOf(uid) { const out = []; this.rooms.forEach((room, code) => { if (room.owner === uid && (room.fields || {}).status === 'lobby') out.push(code); }); return out; }

  async create(conn, game, o) {
    if (GAMES.indexOf(game) < 0) throw fail('bad-game');
    // Один игрок держит не больше двух ждущих столов: новый закрывает самый старый (иначе один человек мог бы занять все места на сервере)
    const mine = this.lobbiesOf(conn.uid);
    while (mine.length >= this.cfg.maxLobbiesPerUid) { const old = mine.shift(); const r = this.rooms.get(old); if (r) this.remove(old); else break; }
    if (this.lobbiesOf(conn.uid).length >= this.cfg.maxLobbiesPerUid) throw fail('busy');
    if (this.rooms.size >= this.cfg.maxRooms) throw fail('busy');
    o = Object.assign({}, o || {}, { name: cleanName(o && o.name) });
    let stake = 0;
    if (o.stake !== undefined && o.stake !== null && Number(o.stake) !== 0) {
      stake = Math.floor(Number(o.stake));
      if (STAKE_GAMES.indexOf(game) < 0) throw fail('no-stakes');
      if (!this.wallet) throw fail('stakes-off');
      if (!(stake >= this.cfg.minStake && stake <= this.cfg.maxStake)) throw fail('bad-stake');
    }
    this.pendingDoc = null;
    let chips = o.chips;
    if (this.wallet && POKER.indexOf(game) >= 0) chips = await this.pokerChips(conn.uid, o.ante);
    const res = await this.apis[game].createRoom({
      stake: stake,
      size: o.size, fillBots: o.fillBots, botLevel: o.botLevel, mode: o.mode, private: !!o.private, ante: o.ante, minBet: o.minBet, smallBlind: o.smallBlind, bigBlind: o.bigBlind,
      owner: { uid: conn.uid, name: o.name, avatar: o.avatar, chips: chips }
    });
    const room = { owner: conn.uid, createdAt: this.now(), game, host: res.host, subs: new Set(), fields: this.pendingDoc && this.pendingDoc.code === res.code ? this.pendingDoc.doc : null, ticking: false, again: false, emptySince: 0, closedAt: 0, stake: stake, holds: new Map(), settled: false, wasPlaying: false };
    if (stake) {
      const h = await this.takeStake(room, res.code, conn.uid);
      if (!h.ok) { this.store.drop(res.code); throw fail(h.error || 'no-funds'); }
    }
    this.rooms.set(res.code, room);
    this.counters.created[game]++;
    this.counters.peakRooms = Math.max(this.counters.peakRooms, this.rooms.size);
    this.event('create', { game, code: res.code, uid: conn.uid, name: o.name, info: o.private ? 'closed' : '' });
    this.subscribe(room, res.code, conn);
    return res.code;
  }

  // Неудачные попытки войти по коду: не больше 10 в минуту на игрока (код закрытого стола не подобрать перебором)
  joinMiss(uid) {
    const t = this.now(), m = this.misses.get(uid);
    if (!m || t - m.at >= 60000) { this.misses.set(uid, { at: t, n: 1 }); return; }
    m.n++;
  }
  async join(conn, game, code, hello) {
    code = String(code || '').toUpperCase().trim();
    const miss = this.misses.get(conn.uid);
    if (miss && miss.n >= 10 && this.now() - miss.at < 60000) throw fail('slow-down');
    const room = this.rooms.get(code);
    if (!room || room.game !== game) { this.joinMiss(conn.uid); throw fail('not-found'); }     // стол другой игры — тоже «не найден»: так не узнать, что код занят
    const d = room.fields || {};
    if (d.status === 'closed') throw fail('closed');
    const member = this.isMember(room, conn.uid);
    if (!member) {
      if ((game === 'yahtzee' || game === 'battleship' || game === 'checkers' || game === 'durak') && d.status !== 'lobby') throw fail('started');
      if (POKER.indexOf(game) >= 0 && d.status !== 'lobby' && d.phase !== 'settled' && d.phase !== 'waiting') throw fail('started');
      if (POKER.indexOf(game) >= 0 && d.players >= d.size) throw fail('full');
      if (d.status === 'lobby' && d.players >= d.size) throw fail('full');
      hello = Object.assign({}, hello || {}, { name: cleanName(hello && hello.name) });
      if (this.wallet && POKER.indexOf(game) >= 0) hello = Object.assign({}, hello, { chips: await this.pokerChips(conn.uid, d.ante) });
      if (room.stake) { const h = await this.takeStake(room, code, conn.uid); if (!h.ok) throw fail(h.error || 'no-funds'); }
      this.store.addAction(code, conn.uid, JSON.stringify({ type: 'hello', name: hello.name, avatar: hello.avatar, chips: hello.chips }), this.now());
      this.counters.joins++;
      this.event('join', { game, code, uid: conn.uid, name: hello.name });
      this.kick(code);
    }
    this.cancelGrace(conn.uid, code);
    this.subscribe(room, code, conn);
    return code;
  }

  act(conn, code, action) {
    const room = this.rooms.get(String(code || '').toUpperCase());
    if (!room) throw fail('not-found');
    if (!this.isMember(room, conn.uid)) throw fail('not-member');
    if (!action || ACTIONS.indexOf(action.type) < 0) throw fail('bad-action');
    const text = JSON.stringify(action);
    if (text.length > 2000) throw fail('too-big');
    if (room.stake) this.guardStake(room, action);
    this.store.addAction(code, conn.uid, text, this.now());
    if (action.type === 'start') { this.counters.starts++; this.event('start', { game: room.game, code: String(code).toUpperCase(), uid: conn.uid, name: this.nameOf(room, conn.uid) }); }
    this.kick(code);
  }

  // Стол со ставкой: действия, которыми можно было бы увести партию мимо расчёта, принимаются только в нужный момент
  guardStake(room, action) {
    const status = (room.fields || {}).status;
    if ((action.type === 'again' || action.type === 'rematch') && status !== 'lobby' && !room.settled) throw fail('not-over');      // новую партию можно предложить, только когда прошлая подведена
    if (action.type === 'close' && status === 'playing' && !room.settled) throw fail('in-game');                                    // закрыть идущую партию нельзя (проигрыш не отменить): можно сдаться или выйти
    if (action.type === 'start' && (room.restaking || this.members(room).some((m) => !room.holds.has(m.uid) || room.holds.get(m.uid).owed !== undefined))) throw fail('stakes-pending');   // начать можно, когда у всех за столом принята ставка
  }

  leave(conn, code) {
    code = String(code || '').toUpperCase();
    const room = this.rooms.get(code);
    if (!room) return;
    const other = Array.from(room.subs).some((c) => c !== conn && c.uid === conn.uid);       // тот же аккаунт ещё сидит за столом с другого устройства или вкладки: это не выход
    if (!other && this.isMember(room, conn.uid)) { this.counters.leaves++; this.event('leave', { game: room.game, code, uid: conn.uid, name: this.nameOf(room, conn.uid) }); this.store.addAction(code, conn.uid, JSON.stringify({ type: 'leave' }), this.now()); this.kick(code); }
    room.subs.delete(conn); conn.rooms && conn.rooms.delete(code);
    this.cancelGrace(conn.uid, code);
  }

  // Связь оборвалась: даём время вернуться (мобильный интернет, засыпающая вкладка), потом игрок выходит из-за стола
  disconnect(conn) {
    this.conns.delete(conn);
    (conn.rooms ? Array.from(conn.rooms) : []).forEach((code) => {
      const room = this.rooms.get(code);
      if (!room) return;
      room.subs.delete(conn);
      const key = conn.uid + ':' + code;
      this.cancelGrace(conn.uid, code);
      this.graces.set(key, setTimeout(() => {
        this.graces.delete(key);
        const back = Array.from(room.subs).some((c) => c.uid === conn.uid);
        if (!back) { const r = this.rooms.get(code); if (r && this.isMember(r, conn.uid)) { this.counters.leaves++; this.event('leave', { game: r.game, code, uid: conn.uid, name: this.nameOf(r, conn.uid), info: 'timeout' }); this.store.addAction(code, conn.uid, JSON.stringify({ type: 'leave' }), this.now()); this.kick(code); } }
      }, this.cfg.graceMs));
    });
  }
  cancelGrace(uid, code) { const key = uid + ':' + code; if (this.graces.has(key)) { clearTimeout(this.graces.get(key)); this.graces.delete(key); } }

  subscribe(room, code, conn) {
    room.subs.add(conn); conn.rooms = conn.rooms || new Set(); conn.rooms.add(code); this.conns.add(conn);
    this.counters.peakConns = Math.max(this.counters.peakConns, this.conns.size);
    if (room.fields) conn.send({ t: 'doc', code, doc: this.docFor(room.fields, conn.uid) });
  }

  // ---------- Победы онлайн (топ) ----------
  // Победу фиксирует сервер по итогу стола: игра закончилась (или раздача подведена), за столом не меньше двух человек. Повторно за ту же партию не засчитывается
  winnersOf(room, d, st, members) {
    const uidAt = (seat) => { const m = members.filter((x) => x.seat === seat)[0]; return m ? m.uid : null; };
    if (room.game === 'yahtzee') {
      if (!st.gameOver || st.reason !== 'finished') return null;
      return this.engine.YahtzeeTable.standings(JSON.parse(JSON.stringify(st))).filter((r) => r.active && r.winner).map((r) => uidAt(r.seat));
    }
    if (room.game === 'battleship') {
      if (!st.gameOver || st.reason !== 'fleet' || !(st.winner >= 0)) return null;
      return [uidAt(st.winner)];
    }
    if (room.game === 'checkers') {                  // победа по правилам: у соперника нет шашек или ходов (сдача и выход не в счёт)
      if (!st.gameOver || (st.reason !== 'pieces' && st.reason !== 'blocked') || !(st.winner >= 0)) return null;
      return [uidAt(st.winner)];
    }
    if (room.game === 'durak') {                     // победили все, кто не остался дураком (партия доиграна до конца; ничья — без побед)
      if (!st.gameOver || st.reason !== 'finished' || !(st.loser >= 0)) return null;
      return members.filter((m) => m.seat !== st.loser).map((m) => m.uid);
    }
    if (room.game === 'blackjack') {
      if (st.phase !== 'settled') return null;
      return (Array.isArray(st.seats) ? st.seats : []).map((s, i) => ((s && Array.isArray(s.hands) && s.hands.some((h) => h && (h.outcome === 'win' || h.outcome === 'blackjack')) ? uidAt(i) : null)));
    }
    return undefined;                                // покер ведёт свой учёт в pokerSettle
  }
  // Защита от накрутки: побеждать нужно живых соперников, сидящих за столом (зрители и боты не в счёт), а партия «Ятзи» и «Морского боя» не может быть мгновенной
  watchWins(room, d) {
    if (['yahtzee', 'battleship', 'blackjack', 'checkers', 'durak'].indexOf(room.game) < 0) return;
    try {
      let st = null; try { st = d.state ? JSON.parse(d.state) : null; } catch (e) { st = null; }
      if (!st || typeof st !== 'object') return;
      const key = room.game === 'blackjack' ? 'r' + st.round : 'over';
      const over = room.game === 'blackjack' ? st.phase === 'settled' : !!st.gameOver;
      if (!over) { room.winKey = null; if (!room.playSince) room.playSince = this.now(); return; }
      if (room.winKey === key) return;
      room.winKey = key;
      const since = room.playSince; room.playSince = 0;
      const minMs = STAKE_MIN_MS[room.game] || 0;
      if (minMs && (!since || this.now() - since < minMs)) return;
      const seated = this.members(room).filter((m) => m.seat !== null && m.seat !== undefined && m.seat >= 0);
      let players = seated;
      if (room.game === 'blackjack') players = seated.filter((m) => { const s = (st.seats || [])[m.seat]; return s && Array.isArray(s.hands) && s.hands.length > 0; });   // сыграл эту раздачу
      if (players.length < 2) return;
      const winners = this.winnersOf(room, d, st, players);
      (winners || []).forEach((uid) => { if (uid) this.wallet.recordWin(uid, room.game); });
    } catch (e) { /* кривой документ не должен мешать столу */ }
  }

  // ---------- Стеки за покерным столом ----------
  // Стек игрока = его баланс на сервере (то, что приславил браузер, не принимается). Не хватает на начальную ставку: за стол не сесть
  async pokerChips(uid, ante) {
    let bal;
    try { bal = (await this.wallet.load(uid)).balance; } catch (e) { throw fail('ledger'); }
    if (!(bal >= Math.max(1, Math.floor(Number(ante)) || 1))) throw fail('no-funds');
    return bal;
  }
  // Перед раздачей у каждого берётся залог на стек (весь баланс, а не больше): пока идёт раздача, эти аконы нельзя потратить в другой игре
  async pokerGate(code, asks) {
    const room = this.rooms.get(code), out = { chips: {}, retry: [], rejected: [] };
    if (!room) { out.rejected = asks.map((a) => a.uid); return out; }
    for (const a of asks) {
      const old = room.holds.get(a.uid);
      if (old) { if (old.owed !== undefined) out.retry.push(a.uid); else out.chips[a.uid] = old.amount; continue; }      // прошлая выплата ещё не оформлена: ждём
      try {
        const bal = (await this.wallet.load(a.uid)).balance, amount = Math.min(Math.floor(a.chips), bal);
        if (!(amount >= 1)) { out.rejected.push(a.uid); continue; }
        const h = await this.takeStake(room, code, a.uid, amount);
        if (h.ok) out.chips[a.uid] = amount; else if (h.error === 'busy' || h.error === 'ledger') out.retry.push(a.uid); else out.rejected.push(a.uid);
      } catch (e) { out.retry.push(a.uid); }
    }
    return out;
  }
  // Раздача закончена (или отменена): стек со всеми выигрышами и проигрышами возвращается на баланс
  pokerSettle(code, list, voided) {
    const room = this.rooms.get(code);
    if (!room) return;
    if (!voided && room.game === 'poker-simple' && list.length >= 2) list.forEach((x) => { if (x.net > 0 && x.showdown) this.wallet.recordWin(x.uid, 'poker-simple'); });      // победа онлайн: выигран банк на вскрытии
    list.forEach((x) => { if (room.holds.has(x.uid)) this.queueStake(room, () => this.payStake(room, code, x.uid, Math.max(0, Math.floor(x.chips) || 0), voided ? 'void' : 'hand')); });
  }

  // ---------- Ставки за столом ----------
  // Ставка берётся залогом при входе за стол (и создателем при создании) и до конца партии лежит на сервере; по итогу победитель забирает банк.
  pushWallet(uid, state) { this.conns.forEach((c) => { if (c.uid === uid) c.send({ t: 'wallet', state }); }); }
  queueStake(room, fn) {
    room.job = (room.job || Promise.resolve()).then(fn).catch((e) => { this.counters.errors++; this.event('error', { game: room.game, info: 'stake:' + String((e && e.code) || (e && e.message) || 'error').slice(0, 40) }); });
    return room.job;
  }
  async takeStake(room, code, uid, amount) {
    const sum = amount === undefined ? room.stake : amount, poker = amount !== undefined;
    try {
      const r = await this.wallet.hold(uid, code, sum);
      if (!r.ok) return { ok: false, error: r.error || 'no-funds' };
      room.holds.set(uid, { amount: sum, at: this.now(), seen: poker });
      this.event('stake', { game: room.game, code, uid, info: '-' + sum });
      this.pushWallet(uid, await this.wallet.load(uid));
      return { ok: true };
    } catch (e) {
      // Запись залога могла пройти, а ответ потеряться: если залог лежит в хранилище, он принимается (иначе аконы игрока остались бы запертыми)
      if (e && e.code === 'ledger') {
        try {
          const rec = await this.wallet.holdRecord(uid + '_' + code);
          if (rec && rec.amount === sum) { room.holds.set(uid, { amount: sum, at: this.now(), seen: poker }); try { this.pushWallet(uid, await this.wallet.load(uid)); } catch (e2) { /* баланс придёт со следующим ответом */ } return { ok: true }; }
        } catch (e3) { /* хранилище недоступно: считаем, что залога нет */ }
      }
      return { ok: false, error: (e && e.code) || 'ledger' };
    }
  }
  // Выплата или возврат залога; если запись в хранилище не прошла, ставка остаётся за игроком в долгах (h.owed) и повторяется из sweepStake
  async payStake(room, code, uid, payout, why) {
    const h = room.holds.get(uid);
    if (!h) return;
    h.owed = payout;
    try {
      const r = await this.wallet.release(uid, code, payout);
      if (room.holds.get(uid) === h) room.holds.delete(uid);
      this.event('stake', { game: room.game, code, uid, info: why + (payout ? ' +' + payout : '') });
      if (r.ok) this.pushWallet(uid, await this.wallet.load(uid));
    } catch (e) {
      h.retryAt = this.now() + 5000;
      this.counters.errors++; this.event('error', { game: room.game, code, uid, info: 'pay:' + String((e && e.code) || (e && e.message) || 'error').slice(0, 30) });
    }
  }
  refundAll(code, room) {
    if (!room.holds.size) return;
    const list = Array.from(room.holds.entries());
    this.queueStake(room, async () => { for (const [uid, h] of list) await this.payStake(room, code, uid, h.owed !== undefined ? h.owed : h.amount, 'refund'); });
  }
  // Следим за документом стола: конец партии, новая партия за тем же столом, уход из комнаты ожидания, закрытие стола
  watchStake(code, room) {
    const d = room.fields || {}, members = this.members(room), uids = members.map((m) => m.uid);
    room.holds.forEach((h, uid) => { if (uids.indexOf(uid) >= 0) h.seen = true; });
    let st = null; try { st = d.state ? JSON.parse(d.state) : null; } catch (e) { st = null; }
    if (d.status === 'closed') { if (!room.settled) this.refundAll(code, room); return; }
    if (d.status === 'playing' && st && st.gameOver && !room.settled) { const since = room.playSince; room.settled = true; this.queueStake(room, () => this.settleStake(code, room, st, members, since)); return; }
    if (d.status === 'lobby') {
      if (room.settled) { room.settled = false; room.restaking = true; this.queueStake(room, () => this.restake(code, room, uids)); return; }
      const gone = Array.from(room.holds.entries()).filter(([uid, h]) => h.seen && uids.indexOf(uid) < 0 && h.owed === undefined);
      if (gone.length) this.queueStake(room, async () => { for (const [uid, h] of gone) await this.payStake(room, code, uid, h.amount, 'left'); });
    }
  }
  // Итоги: «Морской бой» — победитель забирает банк; «Ятзи» — банк делят победители среди тех, кто остался за столом (вышедший ставку теряет).
  // Банк только из ставок тех, кто сидел за столом; залог того, кто так и не получил место, возвращается ему
  // Партия, брошенная сразу (сдача или выход в первые секунды), — не игра: ставки возвращаются всем.
  // Иначе аконы можно было бы переливать со своего второго аккаунта: поставил и сразу сдался
  async settleStake(code, room, st, members, since) {
    const entries = Array.from(room.holds.entries());
    for (const [uid, h] of entries) if (!h.seen) await this.payStake(room, code, uid, h.amount, 'refund');
    const natural = { yahtzee: ['finished'], battleship: ['fleet'], checkers: ['pieces', 'blocked'], durak: ['finished'] }[room.game] || [];
    const minMs = (this.cfg.stakeMinMs || STAKE_MIN_MS)[room.game] || 0;
    if (natural.indexOf(st.reason) < 0 && (!since || this.now() - since < minMs)) {
      for (const [uid, h] of entries) if (h.seen && room.holds.get(uid) === h) await this.payStake(room, code, uid, h.amount, 'refund');
      return;
    }
    const seen = entries.filter(([, h]) => h.seen).map(([uid]) => uid), pot = entries.filter(([, h]) => h.seen).reduce((a, [, h]) => a + h.amount, 0);
    const seatOf = (u) => { const m = members.filter((x) => x.uid === u)[0]; return m ? m.seat : 99; };
    let winners = [];
    if (room.game === 'battleship' || room.game === 'checkers') winners = members.filter((m) => m.seat === st.winner).map((m) => m.uid);
    else if (room.game === 'durak') winners = st.loser >= 0 ? members.filter((m) => m.seat !== st.loser).map((m) => m.uid) : [];     // дурак отдаёт ставку остальным; ничья — ставки возвращаются     // в шашках ничья (winner −1): победителей нет, ставки возвращаются
    else if (room.game === 'yahtzee') {
      const rows = this.engine.YahtzeeTable.standings(JSON.parse(JSON.stringify(st))).filter((r) => r.active);
      const max = Math.max.apply(null, rows.map((r) => r.total));
      winners = rows.filter((r) => r.total === max).map((r) => (members.filter((m) => m.seat === r.seat)[0] || {}).uid);
    }
    winners = winners.filter((u) => u && seen.indexOf(u) >= 0).sort((a, b) => seatOf(a) - seatOf(b));
    if (!winners.length) { for (const uid of seen) { const h = room.holds.get(uid); if (h) await this.payStake(room, code, uid, h.amount, 'refund'); } return; }
    const share = Math.floor(pot / winners.length), rest = pot - share * winners.length;
    for (const uid of seen) if (winners.indexOf(uid) < 0) await this.payStake(room, code, uid, 0, 'lost');     // проигравшие первыми: при сбое посреди расчёта аконы не появятся из воздуха
    for (let i = 0; i < winners.length; i++) await this.payStake(room, code, winners[i], share + (i < rest ? 1 : 0), 'won');       // остаток по одному первым победителям (по местам)
  }
  // Новая партия за тем же столом: у всех, кто остался, снова берётся ставка; кому не хватает — тот выходит из-за стола
  async restake(code, room, uids) {
    try {
      for (const uid of uids) {
        if (room.holds.has(uid)) continue;
        const h = await this.takeStake(room, code, uid);
        if (!h.ok) this.store.addAction(code, uid, JSON.stringify({ type: 'leave' }), this.now());
      }
    } finally { room.restaking = false; }
    this.kick(code);
  }
  // Залог без места за столом (вход не удался) возвращается; невыплаченные из-за сбоя хранилища выплаты повторяются
  sweepStake(code, room) {
    const uids = this.members(room).map((m) => m.uid), t = this.now();
    const stray = Array.from(room.holds.entries()).filter(([uid, h]) => h.owed === undefined && !h.seen && uids.indexOf(uid) < 0 && t - h.at >= this.cfg.strayMs);
    const owed = Array.from(room.holds.entries()).filter(([, h]) => h.owed !== undefined && (!h.retryAt || t >= h.retryAt));
    if (stray.length || owed.length) this.queueStake(room, async () => {
      for (const [uid, h] of stray) await this.payStake(room, code, uid, h.amount, 'refund');
      for (const [uid, h] of owed) await this.payStake(room, code, uid, h.owed, 'retry');
    });
  }

  // ---------- Ход времени ----------
  kick(code) { const room = this.rooms.get(code); if (room) room.again = true, setImmediate(() => this.tickRoom(code)); }
  async tickRoom(code) {
    const room = this.rooms.get(code);
    if (!room || room.ticking) return;
    room.ticking = true;
    try { do { room.again = false; await room.host.tick(); } while (room.again); }
    catch (e) { /* следующий такт повторит */ }
    room.ticking = false;
  }
  tick() {
    const t = this.now();
    if (this.wallet && t - (this.lastWalletSweep || 0) >= 60000) {
      this.lastWalletSweep = t;
      this.wallet.refundOrphans(new Set(this.rooms.keys()), 120000).catch(() => {});     // залоги столов, которых нет (прошлый запуск сервера), через 2 минуты возвращаются
      this.wallet.gc();
    }
    if (t - (this.lastMissSweep || 0) >= 60000) { this.lastMissSweep = t; this.misses.forEach((m, uid) => { if (t - m.at >= 60000) this.misses.delete(uid); }); }
    Array.from(this.rooms.keys()).forEach((code) => {
      const room = this.rooms.get(code), d = room.fields || {};
      if (d.status === 'closed') {
        if (!room.closedAt) room.closedAt = t;
        if (t - room.closedAt >= this.cfg.closedKeepMs) this.remove(code);
        return;
      }
      if (room.host.isEmpty()) { this.remove(code); return; }
      if (d.status === 'lobby' && (d.players || 0) <= 1 && t - (room.lobbySince || (room.lobbySince = t)) >= this.cfg.lobbyMs) { this.remove(code); return; }     // 15 минут никто не пришёл — стол закрывается
      if (d.status !== 'lobby' || (d.players || 0) > 1) room.lobbySince = 0;
      if (!room.subs.size) { if (!room.emptySince) room.emptySince = t; if (t - room.emptySince >= this.cfg.emptyMs) this.remove(code); }
      else room.emptySince = 0;
      if (room.stake || room.holds.size) this.sweepStake(code, room);
      this.tickRoom(code);
    });
  }
  remove(code) {
    const room = this.rooms.get(code);
    if (!room) return;
    if (room.stake || room.holds.size) this.refundAll(code, room);
    this.event('closed', { game: room.game, code });
    room.subs.forEach((c) => { c.send({ t: 'gone', code }); c.rooms && c.rooms.delete(code); });
    this.rooms.delete(code); this.store.drop(code);
  }

  stats() { return { rooms: this.rooms.size, conns: this.conns.size }; }
}

module.exports = { RoomManager, ACTIONS, cleanName };
