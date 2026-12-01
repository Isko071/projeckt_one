// Общий кошелёк платформы: виртуальные «аконы», только в этом браузере (platform:wallet), настоящих денег нет.
// Все игры работают с аконами только через этот модуль:
//   PlatformWallet.getBalance()            → число
//   PlatformWallet.serverOn() — включён ли серверный баланс (wallet-sync.js); в нём add/spend запрещены, награды уходят серверу, applyServer(state) принимает его ответ
//   PlatformWallet.holdShown(ms) — следующее пополнение на экране начнёт доезжать через ms (пока игра доигрывает анимацию)
//   PlatformWallet.shownBalance()          → число для показа на экране: после выигрыша плавно доезжает до настоящего баланса; onShown(fn) — подписка на каждый кадр
//   PlatformWallet.canAfford(n)            → хватает ли
//   PlatformWallet.spend(n, source)        → true/false (ставка, списание)
//   PlatformWallet.add(n, source)          → пополнение (выигрыш в игре на аконы)
//   PlatformWallet.capStatus(now)          → { limit, used, left }: сколько ещё можно выиграть сегодня в игре с ограничением (половина баланса на начало дня, не меньше capMin; считается чистый выигрыш)
//   PlatformWallet.onlineStatus(now) / onlineWin(source, profit, now) → дневной предел выигрыша за онлайн-столом (onlineCap): { granted, capped, left }
//   PlatformWallet.capStart(now)           → зафиксировать баланс на начало дня (вызывать перед первой ставкой дня)
//   PlatformWallet.capPayout(source, payout, bet, now) → выплата с ограничением выигрыша → { paid, net, granted, capped, left }
//   PlatformWallet.countPlay(source)       → записать начатую партию в счётчик по играм (для личного кабинета)
//   PlatformWallet.countWin(source)        → засчитать победу в рекордах (для игр на ставки)
//   PlatformWallet.earn(source, n, now)    → награда за одиночную игру с дневным лимитом → { granted, capped }
//   PlatformWallet.markPlayed(now)         → отметить, что сегодня сыграли (продлевает серию, открывает бонус дня)
//   PlatformWallet.dailyStatus(now), claimDaily(now)   — серия дней и ежедневный бонус
//   PlatformWallet.records()               → { peak, bestStreak, wins } для таблицы рекордов
// Когда появятся настоящие аккаунты, изменится только внутренность этого файла.
(function (root) {
  var KEY = 'platform:wallet';
  var CONFIG = {
    start: 5000,
    minBet: 25,
    bets: [25, 50, 100, 250, 500],
    dailyBase: 500,     // бонус в первый день серии
    dailyStep: 250,     // прибавка за каждый следующий день подряд
    dailyMax: 2000,     // потолок (достигается на 7-й день)
    rewards: { minesweeper: { novice: 100, amateur: 250, expert: 300 }, yahtzee: { easy: 100, hard: 250 }, '2048': { t512: 50, t1024: 150, t2048: 400 }, blocks: { s1000: 50, s2500: 150, s5000: 400 } }, // награды за победу в одиночных играх
    onlineCap: 5000,    // в онлайн-блэкджеке за день можно выиграть (чистыми) не больше этой суммы
    capShare: 0.5,      // в игре с ботом за день можно выиграть (чистыми) не больше этой доли баланса на начало дня…
    capMin: 2500,       // …но не меньше этой суммы (иначе при маленьком балансе лимит кончался за пару раздач)
    rewardCaps: { blackjack: 3000, 'battleship-easy': 2500, 'battleship-expert': 5000, 'checkers-easy': 1250, 'checkers-medium': 1750, 'checkers-expert': 2500, 'durak-easy': 1500, 'durak-medium': 2500, 'durak-expert': 4000, 'tanks-easy': 1500, 'tanks-medium': 2500, 'tanks-expert': 4000 }, // игры без ставок: сколько наград можно получить за день (по играм)
    earnDailyCap: 1500, // сколько можно заработать в одиночных играх за день
    milestones: { 7: 1000, 14: 2000 }, // разовые бонусы за длину серии: дальше только бонус дня
    logSize: 20
  };

  var listeners = [];
  var memory = null; // запасной вариант при недоступном хранилище: до перезагрузки страницы

  function num(v, fallback) {
    return typeof v === 'number' && isFinite(v) && v % 1 === 0 && v >= 0 ? v : fallback;
  }
  function day(v) { return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null; }

  function fresh() {
    return { balance: CONFIG.start, streak: 0, best: 0, playDay: null, pending: null, earnDay: null, earned: 0, peak: CONFIG.start, wins: {}, plays: {}, capDay: null, capBase: 0, capUsed: 0, onDay: null, onUsed: 0, log: [], days: [], rw: { day: null, used: {} } };
  }

  // Приводит произвольные данные к корректному состоянию
  function sanitize(raw) {
    var base = fresh();
    if (!raw || typeof raw !== 'object') return base;
    var log = Array.isArray(raw.log) ? raw.log.filter(function (e) {
      return e && typeof e.source === 'string' && typeof e.amount === 'number' && isFinite(e.amount) && e.amount % 1 === 0;
    }).slice(0, CONFIG.logSize).map(function (e) { return { source: e.source.slice(0, 40), amount: e.amount, time: num(e.time, 0) }; }) : [];
    var streak = Math.min(num(raw.streak, 0), 100000);
    var p = raw.pending;
    var pending = p && typeof p === 'object' && num(p.amount, -1) >= 1 ? { amount: num(p.amount, 0), bonus: num(p.bonus, 0), streak: Math.min(num(p.streak, 1), 100000) } : null;
    var balance = num(raw.balance, base.balance);
    var wins = {};
    if (raw.wins && typeof raw.wins === 'object' && !Array.isArray(raw.wins)) {
      Object.keys(raw.wins).slice(0, 20).forEach(function (k) {
        var v = num(raw.wins[k], 0);
        if (v > 0) wins[k.slice(0, 40)] = Math.min(v, 1000000);
      });
    }
    var plays = {};
    if (raw.plays && typeof raw.plays === 'object' && !Array.isArray(raw.plays)) {
      Object.keys(raw.plays).slice(0, 20).forEach(function (k) {
        var v = num(raw.plays[k], 0);
        if (v > 0) plays[k.slice(0, 40)] = Math.min(v, 10000000);
      });
    }
    return {
      balance: balance, streak: streak, best: Math.max(streak, Math.min(num(raw.best, 0), 100000)),
      playDay: day(raw.playDay), pending: pending, earnDay: day(raw.earnDay), earned: num(raw.earned, 0),
      peak: Math.max(balance, num(raw.peak, 0)), wins: wins, plays: plays, capDay: day(raw.capDay), capBase: num(raw.capBase, 0), capUsed: num(raw.capUsed, 0), onDay: day(raw.onDay), onUsed: num(raw.onUsed, 0), log: log, days: cleanDays(raw.days), rw: cleanRw(raw.rw)
    };
  }

  // Дни, когда играли (для календаря серии): последние 92 (около трёх месяцев), без повторов
  function cleanDays(v) {
    var out = [];
    (Array.isArray(v) ? v : []).forEach(function (d) { var x = day(d); if (x && out.indexOf(x) < 0) out.push(x); });
    out.sort();
    return out.slice(-92);
  }

  function cleanRw(v) {
    var out = { day: null, used: {} };
    if (v && typeof v === 'object') {
      out.day = day(v.day);
      if (v.used && typeof v.used === 'object' && !Array.isArray(v.used)) Object.keys(v.used).slice(0, 20).forEach(function (k) { out.used[String(k).slice(0, 40)] = num(v.used[k], 0); });
    }
    return out;
  }

  function load() {
    var stored = root.PlatformStorage ? root.PlatformStorage.get(KEY, null) : null;
    return sanitize(stored || memory);
  }
  // Показываемый баланс: пополнения (и штраф «Мин») доезжают до нового числа постепенно, остальные списания (ставки) сразу
  var lastBal = null, shown = 0, anim = null, rafId = 0, shownFns = [], smoothDown = false;
  var SHOWN_DELAY = 600, holdUntil = 0;
  function nowMs() { return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now(); }
  // Следующее пополнение (или списание) на экране начнёт доезжать не раньше чем через ms: игра сначала доигрывает анимацию (раздача, вскрытие карт), потом показывает итог.
  // Это крайний срок, а не «одноразовая отметка»: если пополнение случилось позже, оно показывается как обычно (через 0,6 с)
  function holdShown(ms) { holdUntil = nowMs() + Math.max(0, Math.floor(ms) || 0); }
  function emitShown() { shownFns.forEach(function (fn) { try { fn(shown); } catch (e) { /* подписчик не должен ломать остальных */ } }); }
  function stopShown() { if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId); rafId = 0; anim = null; }
  function tickShown(now) {
    if (!anim) return;
    var k = Math.min(1, Math.max(0, (now - anim.t0 - anim.delay) / anim.dur)), e = 1 - Math.pow(1 - k, 3);
    shown = Math.round(anim.from + (anim.to - anim.from) * e);
    if (k >= 1) { shown = anim.to; anim = null; rafId = 0; } else rafId = requestAnimationFrame(tickShown);
    emitShown();
  }
  function startShown(from, to) {
    if (typeof requestAnimationFrame !== 'function' || typeof performance === 'undefined') return;
    stopShown();
    shown = from;
    anim = { from: from, to: to, delay: holdUntil > performance.now() ? holdUntil - performance.now() : SHOWN_DELAY, t0: performance.now(), dur: Math.min(1800, Math.max(700, 500 + Math.abs(to - from) * 0.8)) };
    holdUntil = 0;
    rafId = requestAnimationFrame(tickShown);
  }
  function shownBalance() { return anim ? shown : getBalance(); }
  function onShown(fn) { shownFns.push(fn); }
  function trackShown(b) {
    if (lastBal !== null && b !== lastBal) {
      if (b > lastBal || smoothDown || (holdUntil > 0 && holdUntil > nowMs())) startShown(anim ? shown : lastBal, b);
      else if (anim) { stopShown(); shown = b; emitShown(); }
    }
    lastBal = b; smoothDown = false;
  }

  function save(state) {
    if (state.balance > state.peak) state.peak = state.balance;
    memory = state;
    if (root.PlatformStorage) root.PlatformStorage.set(KEY, state);
    trackShown(state.balance);
    listeners.forEach(function (fn) { try { fn(state.balance); } catch (e) { /* подписчик не должен ломать остальных */ } });
    return state;
  }

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  // Календарный день по местному времени
  // Сдвиг календарного дня: сервер считает день игрока по часам игрока (а не по своим), иначе серия дней рвётся у тех, чей день начинается не по Гринвичу
  var dayShift = 0;
  function setDayShift(ms) { dayShift = Math.floor(Number(ms)) || 0; }
  // Нижняя граница дня (только на сервере): день никогда не идёт назад относительно уже записанного в кошельке.
  // Иначе сменой часового пояса туда-обратно можно было бы получать бонус дня и дневные награды по нескольку раз в сутки
  var dayFloor = null;
  function setDayFloor(v) { dayFloor = day(v); }
  function dayOf(now) {
    var d = new Date((now === undefined ? Date.now() : now) + dayShift);
    var out = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    return dayFloor && out < dayFloor ? dayFloor : out;
  }
  // Самый поздний день, который уже есть в кошельке
  function latestDay(st) {
    var s = sanitize(st), list = [s.playDay, s.earnDay, s.capDay, s.onDay, s.rw.day, s.days[s.days.length - 1]].filter(Boolean).sort();
    return list.length ? list[list.length - 1] : null;
  }
  // Сколько дней между двумя днями (b − a); полдень убирает влияние перехода на летнее время
  function daysBetween(a, b) {
    var pa = a.split('-'), pb = b.split('-');
    var da = new Date(+pa[0], +pa[1] - 1, +pa[2], 12), db = new Date(+pb[0], +pb[1] - 1, +pb[2], 12);
    return Math.round((db - da) / 86400000);
  }

  function record(state, source, amount, now) {
    state.log.unshift({ source: String(source), amount: amount, time: now === undefined ? Date.now() : now });
    if (state.log.length > CONFIG.logSize) state.log.length = CONFIG.logSize;
  }

  function getBalance() { return load().balance; }
  function canAfford(n) { return num(n, -1) >= 0 && getBalance() >= n; }

  // Серверный режим (shared/wallet-sync.js): аконы лежат на сервере, браузер показывает копию. Награды и отметки здесь считаются сразу (чтобы экран ответил мгновенно)
  // и уходят серверу запросами, а его ответ заменяет копию. Прямые add/spend в этом режиме запрещены: подделать баланс через них нельзя, сервер их не принимает.
  var server = null;       // { active(): bool, queueing(): bool, claim(запрос) } от wallet-sync.js
  function serverOn() { return !!(server && server.active()); }
  function viaServer(msg) { if (server && server.queueing()) server.claim(msg); }   // queueing: и при серверном балансе, и пока ждём ответа сервера
  function setServer(driver) { server = driver || null; }
  // Состояние кошелька для сервера (первый вход игрока с серверным балансом): без журнала, он серверу не нужен
  function exportState() { var s = load(); delete s.log; return s; }
  // Ответ сервера: заменяет копию (после этого экран плавно доезжает до настоящего числа)
  function applyServer(raw) { var s = sanitize(raw); save(s); return s; }

  function spend(n, source, now) {
    if (serverOn()) return false;
    var s = load();
    if (num(n, -1) < 1 || s.balance < n) return false;
    s.balance -= n;
    record(s, source || 'spend', -n, now);
    smoothDown = source === 'mines';
    save(s);
    return true;
  }
  function add(n, source, now) {
    if (serverOn()) return false;
    if (num(n, -1) < 1) return false;
    var s = load();
    s.balance += n;
    record(s, source || 'add', n, now);
    save(s);
    return true;
  }

  // Ограничение выигрыша в игре с ботом: чистый выигрыш за день не больше capShare баланса, каким он был перед первой ставкой дня (и не меньше capMin)
  function capOf(s, today) {
    var base = s.capDay === today ? s.capBase : s.balance, used = s.capDay === today ? s.capUsed : 0;
    var limit = Math.max(CONFIG.capMin, Math.floor(base * CONFIG.capShare));
    return { limit: limit, used: used, left: Math.max(0, limit - used) };
  }
  function capStatus(now) { return capOf(load(), dayOf(now)); }
  function capStart(now) {
    if (serverOn()) return;
    var s = load(), today = dayOf(now);
    if (s.capDay === today) return;
    s.capDay = today; s.capBase = s.balance; s.capUsed = 0;
    save(s);
  }
  function capPayout(source, payout, bet, now) {
    if (serverOn()) return { paid: 0, net: -bet, granted: 0, capped: false, left: 0 };     // при серверном балансе выплаты в браузере запрещены
    var s = load(), today = dayOf(now), profit = payout - bet;
    if (s.capDay !== today) { s.capDay = today; s.capBase = s.balance + bet; s.capUsed = 0; } // день сменился посреди раздачи: база — баланс до ставки
    var left = capOf(s, today).left, granted = profit > 0 ? Math.min(profit, left) : 0;
    var paid = profit > 0 ? bet + granted : payout;
    if (profit > 0) s.capUsed += granted;
    else if (profit < 0) s.capUsed = Math.max(0, s.capUsed + profit);          // проигранная раздача возвращает лимит: считается чистый выигрыш за день
    if (paid > 0) { s.balance += paid; record(s, source || 'win', paid, now); }
    save(s);
    return { paid: paid, net: paid - bet, granted: granted, capped: profit > 0 && granted < profit, left: Math.max(0, left - granted) };
  }

  // Ограничение выигрыша за онлайн-столом: чистый выигрыш за день не больше CONFIG.onlineCap; проигрыши лимит не возвращают
  function onlineStatus(now) {
    var s = load(), used = s.onDay === dayOf(now) ? s.onUsed : 0;
    return { limit: CONFIG.onlineCap, used: used, left: Math.max(0, CONFIG.onlineCap - used) };
  }
  // profit — чистый выигрыш раздачи; начисляется не больше остатка предела → { granted, capped, left }
  function onlineWin(source, profit, now) {
    if (serverOn()) return { granted: 0, capped: false, left: 0 };
    var s = load(), today = dayOf(now);
    if (s.onDay !== today) { s.onDay = today; s.onUsed = 0; }
    var left = Math.max(0, CONFIG.onlineCap - s.onUsed), granted = profit > 0 ? Math.min(Math.floor(profit), left) : 0;
    if (granted > 0) { s.onUsed += granted; s.balance += granted; record(s, source || 'win', granted, now); }
    save(s);
    return { granted: granted, capped: profit > 0 && granted < profit, left: Math.max(0, left - granted) };
  }

  // Засчитать победу в игре, где выигрыш идёт через add (например, блэкджек): попадает в таблицу рекордов
  function countWin(source) {
    var s = load(), key = String(source || 'win').slice(0, 40);
    s.wins[key] = (s.wins[key] || 0) + 1;
    save(s);
    viaServer({ op: 'countWin', source: key });
  }

  // Партия начата: счётчик «сыграно» по играм (виден владельцу платформы в личном кабинете, на экранах игроков не показывается)
  function countPlay(source) {
    var s = load(), key = String(source || 'game').slice(0, 40);
    s.plays[key] = (s.plays[key] || 0) + 1;
    save(s);
    viaServer({ op: 'countPlay', source: key });
    if (typeof root.PlatformErrorReport === 'object' && root.PlatformErrorReport && root.PlatformErrorReport.played) root.PlatformErrorReport.played(key);     // отметка «сыграл» для вкладки «Посетители» кабинета
  }

  // Награда за одиночную игру: не больше earnDailyCap в день. uncapped = true — награда без дневного предела (не расходует и не ждёт предела других игр)
  function earn(source, n, now, uncapped, level, time) {
    var s = load(), today = dayOf(now);
    if (num(n, -1) < 1) return { granted: 0, capped: false };
    var key = String(source || 'earn').slice(0, 40);
    s.wins[key] = (s.wins[key] || 0) + 1; // победа засчитывается, даже если дневной лимит наград исчерпан
    if (s.earnDay !== today) { s.earnDay = today; s.earned = 0; }
    var room = uncapped ? n : Math.max(0, CONFIG.earnDailyCap - s.earned);
    var granted = Math.min(n, room);
    if (granted > 0) {
      if (!uncapped) s.earned += granted;
      s.balance += granted;
      record(s, source || 'earn', granted, now);
    }
    save(s);
    if (level) viaServer(time === undefined ? { op: 'earn', source: key, level: level } : { op: 'earn', source: key, level: level, time: Math.floor(Number(time)) || 0 });
    return { granted: granted, capped: granted < n };
  }

  function dailyAmount(dayNumber) {
    return Math.min(CONFIG.dailyMax, CONFIG.dailyBase + CONFIG.dailyStep * (dayNumber - 1));
  }

  // Серия, как она выглядит сегодня: если вчера не играли, она сгорела
  function liveStreak(s, today) {
    if (!s.playDay) return 0;
    var gap = daysBetween(s.playDay, today);
    return gap === 0 || gap === 1 ? s.streak : 0;
  }

  // Отметка «сегодня сыграли»: первая за день продлевает серию и готовит бонус дня
  function markPlayed(now) {
    var s = load(), today = dayOf(now);
    if (s.playDay === today) return { counted: false, streak: s.streak };
    if (s.pending) { // старый неполученный бонус не пропадает
      s.balance += s.pending.amount + s.pending.bonus;
      record(s, 'daily', s.pending.amount + s.pending.bonus, now);
      s.pending = null;
    }
    s.streak = liveStreak(s, today) + 1;
    s.best = Math.max(s.best, s.streak);
    s.playDay = today;
    if (s.days.indexOf(today) < 0) s.days = cleanDays(s.days.concat([today]));
    s.pending = { amount: dailyAmount(Math.min(7, s.streak)), bonus: CONFIG.milestones[s.streak] || 0, streak: s.streak };
    save(s);
    viaServer({ op: 'markPlayed' });
    return { counted: true, streak: s.streak, amount: s.pending.amount, bonus: s.pending.bonus };
  }

  // Состояние для интерфейса
  // День на n дней раньше (n ≥ 0), строкой ГГГГ-ММ-ДД
  function dayBefore(d, n) {
    var p = d.split('-'), t = new Date(+p[0], +p[1] - 1, +p[2] - n, 12);
    return t.getFullYear() + '-' + pad(t.getMonth() + 1) + '-' + pad(t.getDate());
  }
  // Дни, в которые играли: записанные и дни текущей серии (она идёт подряд до последнего игрового дня)
  function playedDays() {
    var s = load(), set = {};
    s.days.forEach(function (d) { set[d] = true; });
    if (s.playDay) for (var i = 0; i < s.streak; i++) set[dayBefore(s.playDay, i)] = true;
    return set;
  }

  // Награды в играх без ставок (блэкджек): за день не больше CONFIG.rewardCaps[источник]
  function rewardStatus(source, now) {
    var s = load(), today = dayOf(now), cap = CONFIG.rewardCaps[source] || 0, used = s.rw.day === today ? num(s.rw.used[source], 0) : 0;
    return { limit: cap, used: used, left: Math.max(0, cap - used) };
  }
  function reward(source, amount, now) {
    var s = load(), today = dayOf(now), cap = CONFIG.rewardCaps[source] || 0;
    if (s.rw.day !== today) s.rw = { day: today, used: {} };
    var used = num(s.rw.used[source], 0), amt = Math.max(0, Math.floor(amount)), granted = Math.min(amt, Math.max(0, cap - used));
    if (granted > 0) { s.rw.used[source] = used + granted; s.balance += granted; record(s, source, granted, now); }
    save(s);
    viaServer({ op: 'reward', source: source, kind: source === 'blackjack' && amt >= 400 ? 'blackjack' : 'win' });
    return { granted: granted, capped: granted < amt, left: Math.max(0, cap - used - granted) };
  }

  function dailyStatus(now) {
    var s = load(), today = dayOf(now);
    var streak = liveStreak(s, today), playedToday = s.playDay === today;
    var next = Math.min(7, streak + 1);
    var milestones = Object.keys(CONFIG.milestones).map(Number).sort(function (a, b) { return a - b; });
    var upcoming = milestones.filter(function (m) { return m > streak; })[0] || null;
    return {
      streak: streak, best: s.best, playedToday: playedToday,
      atRisk: streak > 0 && !playedToday,       // вчера играли, сегодня ещё нет
      pending: s.pending ? { amount: s.pending.amount, bonus: s.pending.bonus, streak: s.pending.streak } : null,
      nextAmount: dailyAmount(next),            // бонус за следующий день серии
      nextMilestone: upcoming, milestoneBonus: upcoming ? CONFIG.milestones[upcoming] : 0
    };
  }

  // Забрать бонус дня (доступен после первой игры за день)
  function claimDaily() {
    var s = load();
    if (!s.pending) return { claimed: false, amount: 0, bonus: 0, streak: s.streak };
    var p = s.pending, total = p.amount + p.bonus;
    s.balance += total;
    record(s, 'daily', p.amount, undefined);
    if (p.bonus) record(s, 'milestone', p.bonus, undefined);
    s.pending = null;
    save(s);
    viaServer({ op: 'claimDaily' });
    return { claimed: true, amount: p.amount, bonus: p.bonus, streak: p.streak };
  }

  function getLog() { return load().log; }
  // Рекорды для таблицы: больше всего аконов, лучшая серия, победы по играм
  function records() {
    var s = load();
    return { peak: s.peak, bestStreak: s.best, wins: JSON.parse(JSON.stringify(s.wins)), plays: JSON.parse(JSON.stringify(s.plays)) };
  }
  function onChange(fn) { listeners.push(fn); }
  // Забыть копию в памяти (после смены или очистки прогресса из другого модуля)
  function forget() { memory = null; stopShown(); lastBal = null; }

  root.PlatformWallet = {
    KEY: KEY, CONFIG: CONFIG, sanitize: sanitize,
    getBalance: getBalance, shownBalance: shownBalance, onShown: onShown, holdShown: holdShown, setServer: setServer, exportState: exportState, setDayShift: setDayShift, setDayFloor: setDayFloor, latestDay: latestDay, applyServer: applyServer, serverOn: serverOn, canAfford: canAfford, spend: spend, add: add, earn: earn, countWin: countWin, countPlay: countPlay,
    capStatus: capStatus, capStart: capStart, capPayout: capPayout, onlineStatus: onlineStatus, onlineWin: onlineWin,
    markPlayed: markPlayed, playedDays: playedDays, reward: reward, rewardStatus: rewardStatus, dailyStatus: dailyStatus, claimDaily: claimDaily,
    getLog: getLog, records: records, onChange: onChange, forget: forget
  };
})(typeof window !== 'undefined' ? window : globalThis);
