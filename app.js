import { LEAGUE_ID, USER_ID } from './config.js';
import { buildModel, buildAdvice, standings, isOut } from './engine.js';

const $ = s => document.querySelector(s), main = $('#main');
const esc = x => String(x ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const f1 = x => (Math.round(x * 10) / 10).toFixed(1);
const plus = x => (x >= 0 ? '+' : '−') + f1(Math.abs(x));
const list = a => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a.at(-1);
const V1 = 'https://api.sleeper.app/v1';

let D, M, A, me, week, live = false, trades = null, tradeRun = 0;
const pickState = { team: null, give: new Set(), get: new Set() };
let histWeek = null;
const finder = { mode: 'shop', a: '', b: '', want: '', target: '', results: null, busy: false, run: 0 };

/* ---------- data ---------- */
async function getJson(url, ms = 8000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms), cache: 'no-cache' });
  if (!r.ok) throw new Error(r.status);
  return r.json();
}
function setup() {
  week = D.week;
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  M = buildModel(D, today);
  A = buildAdvice(D, M);
  me = D.rosters.find(r => r.owner_id === USER_ID || (r.co_owners || []).includes(USER_ID));
  trades = null;
}
// Rosters, scores and moves straight from Sleeper, if the browser is allowed to.
async function goLive() {
  try {
    const L = `${V1}/league/${LEAGUE_ID}`;
    const [rosters, users, m, t] = await Promise.all([
      getJson(`${L}/rosters`), getJson(`${L}/users`),
      getJson(`${L}/matchups/${D.week}`), getJson(`${L}/transactions/${D.week}`)]);
    if (!Array.isArray(rosters) || !rosters.length) return;
    D.rosters = rosters; D.users = users;
    D.matchups[D.week] = m.map(x => ({ ...x, points: x.custom_points ?? x.points }));
    D.transactions[D.week] = t.filter(x => x.status === 'complete').map(x => ({ ...x, picks: x.draft_picks?.length || 0 }));
    live = true;
    setup(); render(); runTrades(); runFinder();
  } catch { /* the saved copy still works */ }
  freshness();
}
function freshness() {
  const mins = Math.max(0, Math.round((Date.now() - D.updated) / 60000));
  const age = mins < 2 ? 'just now' : mins < 90 ? `${mins} min ago` : mins < 2880 ? `${Math.round(mins / 60)} h ago` : `${Math.round(mins / 1440)} days ago`;
  $('#fresh').textContent = live ? `Rosters live, stats ${age}` : `Updated ${age}`;
}
async function runTrades() {
  const run = ++tradeRun;
  if (!me || week > (D.league.settings?.trade_deadline || 99)) { trades = []; return; }
  let last = performance.now();
  const found = await A.findTrades(me, async () => {
    if (performance.now() - last > 24) { await new Promise(r => setTimeout(r)); last = performance.now(); }
  });
  if (run !== tradeRun) return;
  trades = found;
  const box = $('#ideas'); if (box) box.innerHTML = ideasHtml();
  const top = $('#top'); if (top) top.innerHTML = movesHtml();
}

/* ---------- small pieces ---------- */
const P = id => D.players[id] || { name: 'Player ' + id, pos: [], team: null };
const nm = id => esc(P(id).name);
const last = id => esc(P(id).name.split(' ').slice(1).join(' ') || P(id).name);
const teamName = rid => {
  const r = D.rosters.find(x => x.roster_id === rid), u = D.users.find(x => x.user_id === r?.owner_id);
  return esc(u?.metadata?.team_name || u?.display_name || 'Team ' + rid);
};
function tag(id) {
  const p = P(id); if (!p.inj) return '';
  return ` <span class="tag ${isOut(p) ? 'hurt' : 'maybe'}">${esc(p.inj)}</span>`;
}
const face = id => `<div class="face" aria-hidden="true">${esc(P(id).name.split(' ').map(x => x[0]).join('').slice(0, 2))}<img loading="lazy" alt="" src="https://sleepercdn.com/content/nba/players/thumb/${encodeURIComponent(id)}.jpg"></div>`;
const row = (id, right = '', sub = '') => `<div class="p">${face(id)}<div><h3>${nm(id)}${tag(id)}</h3><small>${esc(P(id).pos.join('/'))}${P(id).team ? ', ' + esc(P(id).team) : ', no team'}${sub ? '. ' + sub : ''}</small></div>${right}</div>`;
const day = d => new Date(d + 'T12:00').toLocaleDateString('en-CA', { weekday: 'short' });
document.addEventListener('error', e => { if (e.target.matches?.('.face img')) e.target.remove(); }, true);

function why(id) {
  const b = M.base[id], x = M.boost[id], out = [];
  if (!b) return out;
  if (b.n) out.push(`Averages ${f1(b.season)} a game, with a season best of ${f1(b.best)}.`);
  if (b.n >= 12 && b.last - b.season > 2.5) out.push(`Hot lately: ${f1(b.last)} over his last 8.`);
  if (b.n >= 12 && b.season - b.last > 2.5) out.push(`Cooling off: ${f1(b.last)} over his last 8.`);
  if (x) out.push(`${nm(x.mate)} is out, and he averages ${f1(x.avg)} in the ${x.n} games without him.`);
  return out;
}
function schedule(id) {
  const g = M.remaining(id, week);
  if (!g.length) return 'No games left this week.';
  const soft = M.useDef ? g.filter(x => x.factor > 1.03).map(x => esc(x.opp)) : [];
  return `${g.length} ${g.length === 1 ? 'game' : 'games'} left (${g.map(x => `${day(x.date)} ${esc(x.opp)}`).join(', ')}).` +
    (soft.length ? ` ${list(soft)} ${soft.length > 1 ? 'are' : 'is'} soft against his position.` : '');
}

/* ---------- pages ---------- */
const court = `<svg class="court" viewBox="0 0 600 300" preserveAspectRatio="xMidYMid slice" fill="none" stroke="#ff9a52" stroke-width="3" aria-hidden="true"><path d="M300-20V320M-10 60H110V240H-10M610 60H490V240H610"/><circle cx="300" cy="150" r="62"/><circle cx="110" cy="150" r="42"/><circle cx="490" cy="150" r="42"/><path d="M-10 10H70A160 160 0 0 1 70 290H-10M610 10H530A160 160 0 0 0 530 290H610"/></svg>`;
const matchOf = (rid, w) => (D.matchups[w] || []).find(m => m.roster_id === rid);
const oppOf = (m, w) => m?.matchup_id ? (D.matchups[w] || []).find(x => x.matchup_id === m.matchup_id && x.roster_id !== m.roster_id) : null;
const ord = n => n + (n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');

function lineupMoves(L) {
  const out = [];
  if (L.bringIn.length && L.best - L.now > 0.8) {
    out.push({ gain: L.best - L.now, unit: 'this week', href: '#lineup',
      title: `Start ${list(L.bringIn.map(last))}${L.sit.length ? ` over ${list(L.sit.map(last))}` : ''}`,
      text: L.sit.filter(id => isOut(P(id))).length ? `${list(L.sit.filter(id => isOut(P(id))).map(nm))} ${L.sit.filter(id => isOut(P(id))).length > 1 ? 'are' : 'is'} out.` : 'Better matchups or more games left.' });
  }
  return out;
}
function movesHtml() {
  const L = A.lineup(me, week, matchOf(me.roster_id, week));
  const all = lineupMoves(L);
  const w = A.findWaivers(me, week)[0];
  if (w) all.push({ gain: Math.max(w.gain, w.week), unit: w.gain >= w.week ? 'a week' : 'this week', href: '#waivers', title: `Add ${nm(w.id)}${w.drop ? `, drop ${nm(w.drop)}` : ''}`, text: why(w.id).at(-1) || '' });
  if (trades?.[0]) { const t = trades[0]; all.push({ gain: t.mine.gain, unit: 'a week', href: '#trades', title: `Offer ${list(t.give.map(last))} for ${list(t.get.map(last))}`, text: `${teamName(t.them.roster_id)} would improve too.` }); }
  const html = all.map(m => `<li class="move"><div><h3><a href="${m.href}" style="color:inherit">${m.title}</a></h3><p class="why soft">${m.text}</p></div><div class="num up">${plus(m.gain)}<small>${m.unit}</small></div></li>`).join('');
  return (html ? `<ul class="list">${html}</ul>` : '<p>Nothing beats what you have right now.</p>') + (trades ? '' : '<p class="soft">Checking trades with every team…</p>');
}
function home() {
  const st = standings(D.rosters), i = st.findIndex(x => x.r === me), s = st[i];
  const m = matchOf(me.roster_id, week), o = oppOf(m, week), oR = D.rosters.find(r => r.roster_id === o?.roster_id);
  const mine = A.lineup(me, week, m), theirs = oR ? A.lineup(oR, week, o) : null;
  const hurt = (me.players || []).filter(id => P(id).inj);
  const cut = D.league.settings?.playoff_teams || 6;
  const slotOpen = (me.reserve || []).length < (D.league.settings?.reserve_slots || 0);
  return `<section class="board">${court}<div class="wrap">
    <h1>${s.w}-${s.l}${s.t ? '-' + s.t : ''}, ${ord(i + 1)} of ${st.length}</h1>
    <p class="soft">${i < cut ? `In a playoff spot. The top ${cut} make it.` : `${i + 1 - cut} ${i + 1 - cut > 1 ? 'spots' : 'spot'} out of the playoffs. The top ${cut} make it.`}</p>
    ${o ? `<div class="vs"><div><b>You</b><div class="num">${f1(m.points || 0)}</div><small>on pace for ${f1(mine.now)}</small></div>
      <div><b>${teamName(o.roster_id)}</b><div class="num">${f1(o.points || 0)}</div><small>on pace for ${f1(theirs.now)}</small></div></div>` : '<p>No matchup this week.</p>'}
  </div></section>
  <h2>Your best moves</h2><div id="top">${movesHtml()}</div>
  <h2>Injuries on your team</h2>
  ${hurt.length ? `<ul class="list">${hurt.map(id => {
    const res = (me.reserve || []).includes(id), st = (me.starters || []).includes(id);
    const msg = res ? 'In your IR slot.' : isOut(P(id)) && st ? '<b class="down">He’s in your starting lineup.</b>' : isOut(P(id)) && slotOpen ? 'Your IR slot is open for him.' : st ? 'Starting. Check before tip-off.' : 'On your bench.';
    return `<li>${row(id)}<p class="why">${P(id).body ? esc(P(id).body) + '. ' : ''}${msg}</p></li>`;
  }).join('')}</ul>` : '<p>Everyone’s healthy.</p>'}
  ${about()}`;
}
function about() {
  const c = D.checks, d = c.defence;
  const known = c.one + c.all;
  return `<h2>How this works</h2><details><summary>Where the numbers come from</summary>
    <p>Each player’s value mixes his season average, his last 8 games and Sleeper’s projections, all in your league’s scoring.</p>
    <p>${M.mode === 'lock' ? 'Your league counts one game per player each week, so players with big ceilings are worth more.' : 'Your league’s scores add up every game in the week, so more games means more points.'}${known ? ` Checked against ${known} past player weeks.` : ' This could not be checked against past weeks yet.'}</p>
    <p>${d.plain == null ? 'There isn’t enough data yet to test opponent ratings, so they’re off.' : d.useful ? `Opponent ratings are on. In ${d.n} past games they cut the average miss from ${d.plain.toFixed(2)} to ${d.adj.toFixed(2)} points, so treat them as a small nudge.` : `Opponent ratings are off. Tested on ${d.n} past games, they didn’t make predictions better.`}</p>
    <p>These are estimates. You make the actual moves in Sleeper.</p></details>`;
}

function lineupPage() {
  const m = matchOf(me.roster_id, week), L = A.lineup(me, week, m);
  const advice = id => {
    const x = L.info[id]; if (!x) return ['', ''];
    const pts = m?.players_points?.[id] ?? 0;
    return {
      lock: [`Lock in ${f1(pts)}`, `Waiting is worth about ${f1(x.wait)}.`],
      wait: ['Wait', `He has ${f1(pts)} now. Playing on is worth about ${f1(x.wait)}.`],
      locked: ['Locked', `${f1(pts)} is set.`], final: ['Final', `${f1(pts)}, no games left.`],
      over: ['No games left', ''], waiting: ['Start', ''], bench: ['Start', ''], total: ['Start', ''],
    }[x.state];
  };
  const li = (id, slot, bench) => {
    if (!id) return `<li><div class="p"><span class="slot">${slot}</span><div>Empty. No one eligible has a game left.</div></div></li>`;
    const x = L.info[id], [head, tail] = advice(id), isNew = !bench && !L.starters.includes(id);
    return `<li><div class="p">${slot ? `<span class="slot">${slot}</span>` : ''}<div>${row(id, `<div class="num">${f1(x?.value || 0)}</div>`)}</div></div>
      <p class="why">${bench ? '' : `<b class="${isNew || head.startsWith('Lock in') ? 'ball' : ''}">${isNew ? 'Move into your lineup' : head}.</b> `}${tail} ${schedule(id)} ${M.boost[id] ? why(id).at(-1) : ''}</p></li>`;
  };
  const gain = L.best - L.now, bench = Object.keys(L.info).filter(id => !L.picks.includes(id)).sort((a, b) => L.info[b].value - L.info[a].value);
  return `<h1>${gain > 0.8 && L.bringIn.length ? `This lineup adds about ${f1(gain)} points` : 'Your lineup is already the best one'}</h1>
    <p class="soft">Week ${week}. The number is what each player should give you this week.</p>
    ${L.sit.length && gain > 0.8 ? `<div class="note"><p><b>Bring in</b> ${list(L.bringIn.map(nm))}. <b>Sit</b> ${list(L.sit.map(nm))}.</p></div>` : ''}
    <ul class="list">${L.slots.map((s, i) => li(L.picks[i], s === 'UTIL' ? 'UTL' : s)).join('')}</ul>
    <h2>Bench</h2><ul class="list">${bench.map(id => li(id, '', true)).join('')}</ul>
    ${M.mode === 'lock' ? '<p class="soft" style="margin-top:14px">Sleeper doesn’t share whether you’ve locked a player’s latest game, so ignore a lock tip you’ve already followed.</p>' : ''}`;
}

function waivers() {
  const w = A.findWaivers(me, week), pos = me.settings?.waiver_position;
  return `<h1>Waiver pickups</h1>
    <p class="soft">Best available for your team, not just the biggest names.${pos ? ` You’re ${ord(pos)} in waiver order.` : ''}</p>
    ${w.length ? `<ul class="list">${w.map(x => `<li>${row(x.id, `<div class="num up">${x.gain > 0.05 ? plus(x.gain) : x.week > 0.05 ? plus(x.week) : 'Depth'}${x.gain > 0.05 ? '<small>a week</small>' : x.week > 0.05 ? '<small>this week</small>' : ''}</div>`)}
      <p class="why">${x.drop ? `<b>Drop ${nm(x.drop)}</b>${M.base[x.drop]?.n ? ` (averages ${f1(M.base[x.drop].season)})` : ''}. ` : '<b>You have an open spot.</b> '}${why(x.id).join(' ')} ${schedule(x.id)}${D.trending[x.id] ? ` Added in ${(+D.trending[x.id]).toLocaleString('en-CA')} leagues today.` : ''}</p></li>`).join('')}</ul>`
      : '<div class="note"><p>No free agent beats the players you have. Check back after the next injury.</p></div>'}
    <h2>Search free agents</h2><input type="search" id="q" placeholder="Name, team or position" aria-label="Search free agents"><div id="found">${freeList('')}</div>`;
}
function freeList(q) {
  q = q.trim().toLowerCase();
  const ids = A.free.filter(id => { const p = P(id); return !q || p.name.toLowerCase().includes(q) || p.team.toLowerCase() === q || p.pos.some(x => x.toLowerCase() === q); }).slice(0, 15);
  return ids.length ? `<ul class="list">${ids.map(id => `<li>${row(id, `<div class="num">${f1(M.ros[id])}<small>usual week</small></div>`)}</li>`).join('')}</ul>` : '<p class="soft" style="padding-top:12px">No healthy free agent matches that.</p>';
}

const extra = s => [s.dropped.length ? `drop ${list(s.dropped.map(nm))}` : '', s.added.length ? `add ${list(s.added.map(nm))} from waivers` : ''].filter(Boolean).join(' and ');
function ideasHtml() {
  if (week > (D.league.settings?.trade_deadline || 99)) return '<div class="note"><p>The trade deadline has passed.</p></div>';
  if (!trades) return '<p class="soft">Checking trades with every team…</p>';
  if (!trades.length) return '<div class="note"><p>No trade right now improves both starting lineups. Try your own below.</p></div>';
  return tradeList(trades, 'ideas');
}
function tradeList(all, src) {
  return `<ul class="list">${all.map((t, i) => `<li><div class="move"><h3>With ${teamName(t.them.roster_id)}</h3><div class="num ${t.mine.gain >= 0 ? 'up' : 'down'}">${plus(t.mine.gain)}<small>you, a week</small></div></div>
    <div class="two"><div><p class="lbl">You give</p>${t.give.map(id => row(id, `<div class="num">${f1(M.ros[id])}</div>`)).join('')}</div>
    <div><p class="lbl">You get</p>${t.get.map(id => row(id, `<div class="num">${f1(M.ros[id])}</div>`)).join('')}</div></div>
    <p class="why">${t.theirs.gain >= 0.3 ? `<b>Good for ${t.mine.gain >= 0.3 ? 'both teams' : 'them'}.</b> Their lineup gains ${f1(t.theirs.gain)} a week.` : `<b>Might take convincing.</b> Their lineup ${t.theirs.gain > -0.05 ? 'stays about even' : `loses ${f1(-t.theirs.gain)} a week`}.`}${extra(t.mine) ? ` You’d also ${extra(t.mine)}.` : ''}</p>
    <button class="quiet" data-load="${i}" data-src="${src}">Open in the builder</button></li>`).join('')}</ul>`;
}
const rostered = () => D.rosters.filter(r => r !== me).flatMap(r => (r.players || []).map(id => ({ id, r })));
function finderHtml() {
  const F = finder, shop = F.mode === 'shop';
  const mine = [...(me.players || [])].sort((x, y) => (M.ros[y] || 0) - (M.ros[x] || 0));
  const opts = (sel, skip, first) => `<option value="">${first}</option>` + mine.filter(id => id !== skip).map(id => `<option value="${esc(id)}"${id === sel ? ' selected' : ''}>${nm(id)}${P(id).inj ? ` (${esc(P(id).inj)})` : ''}</option>`).join('');
  const own = rostered().find(x => x.id === F.target);
  return `<div class="seg" role="group" aria-label="Trade finder type"><button data-mode="shop" aria-pressed="${shop}">Trade away my player</button><button data-mode="hunt" aria-pressed="${!shop}">Go get a player</button></div>
    ${shop ? `<div class="two"><div><label class="lbl" for="fa">Player to trade</label><select id="fa">${opts(F.a, F.b, 'Choose a player')}</select></div>
      <div><label class="lbl" for="fb">Add a second (optional)</label><select id="fb">${opts(F.b, F.a, 'No one')}</select></div>
      <div><label class="lbl" for="fw">What you want back</label><select id="fw"><option value="">Best player I can get</option>${[['PG', 'Point guard'], ['SG', 'Shooting guard'], ['SF', 'Small forward'], ['PF', 'Power forward'], ['C', 'Centre']].map(([v, n]) => `<option value="${v}"${F.want === v ? ' selected' : ''}>${n}</option>`).join('')}</select></div></div>`
    : own ? `<div style="margin-top:12px">${row(F.target, `<div class="num">${f1(M.ros[F.target] || 0)}</div>`, `On ${teamName(own.r.roster_id)}`)}<button class="quiet" data-clear>Choose someone else</button></div>`
    : `<label class="lbl" for="ft" style="margin-top:14px">Who do you want?</label><input type="search" id="ft" placeholder="Player, team or position" autocomplete="off"><div id="hits">${hitsHtml('')}</div>`}
    <div id="offers" role="status">${offersHtml()}</div>`;
}
function hitsHtml(q) {
  q = q.trim().toLowerCase();
  const hits = rostered().filter(({ id, r }) => { const p = P(id); return !q || p.name.toLowerCase().includes(q) || (p.team || '').toLowerCase() === q || p.pos.some(x => x.toLowerCase() === q) || teamName(r.roster_id).toLowerCase().includes(q); })
    .sort((x, y) => (M.ros[y.id] || 0) - (M.ros[x.id] || 0)).slice(0, 8);
  return hits.length ? `<div class="hits">${hits.map(({ id, r }) => `<button data-target="${esc(id)}"><span>${nm(id)}${tag(id)}<small>${esc(P(id).pos.join('/'))}, on ${teamName(r.roster_id)}</small></span><b class="num">${f1(M.ros[id] || 0)}</b></button>`).join('')}</div>` : '<p class="soft" style="padding-top:12px">No one on another team matches that.</p>';
}
function offersHtml() {
  const F = finder, ids = F.mode === 'shop' ? [F.a, F.b].filter(Boolean) : [F.target].filter(Boolean);
  if (!ids.length) return '';
  if (F.busy || !F.results) return '<p class="soft" style="padding-top:14px">Checking every deal…</p>';
  const hurt = ids.filter(id => isOut(P(id)));
  const warn = hurt.length ? `<div class="note"><p>${list(hurt.map(nm))} ${hurt.length > 1 ? 'are' : 'is'} out. These deals count ${hurt.length > 1 ? 'them' : 'him'} at full health, which is a guess, so check when ${hurt.length > 1 ? 'they’re' : 'he’s'} due back.</p></div>` : '';
  if (!F.results.length) return warn + `<div class="note"><p>${F.mode === 'shop' ? 'No fair offer turned up. Try a different position, or add a second player.' : 'Nothing you have gets him without hurting one team too much. You can still try a deal in the builder below.'}</p></div>`;
  return warn + `<h3 style="margin:18px 0 10px">${F.results.length} ${F.results.length > 1 ? 'deals' : 'deal'}, best for you first</h3>` + tradeList(F.results, 'finder');
}
async function runFinder() {
  const F = finder, run = ++F.run;
  const q = F.mode === 'shop' ? { give: [F.a, F.b].filter(Boolean), want: F.want } : { get: [F.target].filter(Boolean) };
  const show = () => { const o = $('#offers'); if (o) o.innerHTML = offersHtml(); };
  F.results = null;
  if (!q.give?.length && !q.get?.length) { F.busy = false; return show(); }
  F.busy = true; show();
  let last = performance.now();
  await new Promise(r => setTimeout(r, 30));
  const res = await A.findOffers(me, q, async () => {
    if (performance.now() - last > 24) { await new Promise(r => setTimeout(r)); last = performance.now(); }
  });
  if (run !== F.run) return;
  F.results = res; F.busy = false; show();
}
const drawFinder = () => { $('#finder').innerHTML = finderHtml(); };
function tradesPage() {
  const others = D.rosters.filter(r => r !== me);
  pickState.team ??= others[0].roster_id;
  return `<h1>Trade finder</h1><p class="soft">Points are what each player gives you in a usual week.</p>
    ${week > (D.league.settings?.trade_deadline || 99) ? '' : `<div id="finder">${finderHtml()}</div>`}
    <h2>Suggested trades</h2><p class="soft">These help both starting lineups. Players listed Out are left out.</p>
    <div id="ideas">${ideasHtml()}</div>
    <h2 id="build">Build your own</h2><label class="lbl" for="team">Trade with</label>
    <select id="team">${others.map(r => `<option value="${r.roster_id}"${r.roster_id === pickState.team ? ' selected' : ''}>${teamName(r.roster_id)}</option>`).join('')}</select>
    <div id="verdict" role="status"></div><div class="two pick" id="pick"></div>`;
}
function drawBuilder() {
  const them = D.rosters.find(r => r.roster_id === pickState.team);
  const col = (r, key, title) => `<div><p class="lbl">${title}</p>${[...(r.players || [])].sort((a, b) => (M.ros[b] || 0) - (M.ros[a] || 0)).map(id =>
    `<label><input type="checkbox" data-side="${key}" value="${esc(id)}"${pickState[key].has(id) ? ' checked' : ''}><span>${nm(id)}${tag(id)} <small class="soft">${esc(P(id).pos.join('/'))}</small></span><span class="num" style="flex:none">${f1(M.ros[id] || 0)}</span></label>`).join('')}</div>`;
  $('#pick').innerHTML = col(me, 'give', 'You give') + col(them, 'get', `${teamName(them.roster_id)} gives`);
  verdict();
}
function verdict() {
  const them = D.rosters.find(r => r.roster_id === pickState.team), give = [...pickState.give], get = [...pickState.get];
  if (!give.length || !get.length) { $('#verdict').innerHTML = '<div class="note"><p>Tick at least one player on each side to see how it comes out.</p></div>'; return; }
  const t = A.evalTrade(me, them, give, get), a = t.mine.gain, b = t.theirs.gain, c = x => x >= 0 ? 'up' : 'down';
  const head = a >= 0.5 && b >= 0.3 ? 'Good for both teams. Send it.' : a >= 0.5 && b > -1.5 ? 'Good for you, about even for them.' : a >= 0.5 ? 'Good for you, but they’d likely say no.' : a > -0.5 ? 'About even for you.' : 'This makes your team worse.';
  const hurt = [...give, ...get].filter(id => isOut(P(id)));
  $('#verdict').innerHTML = `<div class="note"><h3>${head}</h3><div class="two"><div><span class="num ${c(a)}" style="font-size:32px">${plus(a)}</span><br>You: ${f1(t.mine.before)} to ${f1(t.mine.after)} a week${extra(t.mine) ? `, if you ${extra(t.mine)}` : ''}</div>
    <div><span class="num ${c(b)}" style="font-size:32px">${plus(b)}</span><br>${teamName(them.roster_id)}: ${f1(t.theirs.before)} to ${f1(t.theirs.after)} a week</div></div>
    ${hurt.length ? `<p>${list(hurt.map(nm))} ${hurt.length > 1 ? 'are' : 'is'} out and counted as zero, so judge the return date yourself.</p>` : ''}</div>`;
}

function league() {
  const st = standings(D.rosters), cut = D.league.settings?.playoff_teams || 6;
  return `<h1>Standings</h1><table><thead><tr><th>#</th><th>Team</th><th>W-L</th><th>For</th><th>Against</th></tr></thead><tbody>
    ${st.map((s, i) => `<tr class="${s.r === me ? 'me ' : ''}${i + 1 === cut ? 'cut' : ''}"><td>${i + 1}</td><td>${teamName(s.r.roster_id)}</td><td>${s.w}-${s.l}${s.t ? '-' + s.t : ''}</td><td>${s.pf.toFixed(1)}</td><td>${s.pa.toFixed(1)}</td></tr>`).join('')}</tbody></table>
    <p class="soft" style="margin-top:10px">Teams above the orange line make the playoffs.</p>
    <h2>Rosters</h2>${st.map(s => `<details><summary>${teamName(s.r.roster_id)}</summary><ul class="list">${[...(s.r.players || [])].sort((a, b) => (M.ros[b] || 0) - (M.ros[a] || 0)).map(id =>
      `<li>${row(id, `<div class="num">${f1(M.ros[id] || 0)}</div>`, (s.r.reserve || []).includes(id) ? 'On IR' : (s.r.starters || []).includes(id) ? 'Starting' : '')}</li>`).join('')}</ul></details>`).join('')}`;
}

function history() {
  histWeek ??= Math.max(1, week - 1);
  const mine = [];
  for (let w = 1; w <= week; w++) { const m = matchOf(me.roster_id, w), o = oppOf(m, w); if (o) mine.push({ w, m, o }); }
  const tx = Object.values(D.transactions).flat().filter(t => t.type !== 'commissioner' || t.adds || t.drops).sort((a, b) => b.created - a.created);
  const names = (obj, rid) => Object.entries(obj || {}).filter(([, r]) => r === rid).map(([id]) => nm(id));
  return `<h1>Your season</h1><ul class="list">${mine.reverse().map(({ w, m, o }) => {
      const res = w === week ? 'Now' : m.points > o.points ? 'Won' : m.points < o.points ? 'Lost' : 'Tied';
      return `<li class="p"><div class="slot" style="width:56px">Wk ${w}</div><div><b class="${res === 'Won' ? 'up' : res === 'Lost' ? 'down' : ''}">${res}</b> vs ${teamName(o.roster_id)}</div><div class="num">${f1(m.points || 0)}–${f1(o.points || 0)}</div></li>`;
    }).join('')}</ul>
    <h2>Every game</h2><label class="lbl" for="wk">Week</label><select id="wk">${Array.from({ length: week }, (_, i) => week - i).map(w => `<option value="${w}"${w === histWeek ? ' selected' : ''}>Week ${w}${w === week ? ' (now)' : ''}</option>`).join('')}</select><div id="games" style="margin-top:12px">${gamesHtml()}</div>
    <h2>Trades and pickups</h2>${tx.length ? `<ul class="list">${tx.slice(0, 80).map(t => {
      const when = new Date(t.created).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' });
      return `<li><small class="soft">${when}, ${t.type === 'trade' ? 'trade' : t.type === 'waiver' ? 'waiver claim' : t.type === 'commissioner' ? 'commissioner move' : 'free agent'}</small>${(t.roster_ids || []).map(r => {
        const add = names(t.adds, r), drop = names(t.drops, r);
        return `<div><b>${teamName(r)}</b> ${t.type === 'trade' ? `got ${list(add) || 'no players'}` : [add.length ? `added ${list(add)}` : '', drop.length ? `dropped ${list(drop)}` : ''].filter(Boolean).join(', ')}</div>`;
      }).join('')}${t.picks ? `<small class="soft">Includes ${t.picks} draft ${t.picks > 1 ? 'picks' : 'pick'}</small>` : ''}</li>`;
    }).join('')}</ul>${tx.length > 80 ? `<p class="soft">Showing the latest 80 of ${tx.length}.</p>` : ''}` : '<p>No moves yet.</p>'}`;
}
function gamesHtml() {
  const by = {};
  for (const m of D.matchups[histWeek] || []) if (m.matchup_id) (by[m.matchup_id] ??= []).push(m);
  return Object.values(by).filter(g => g.length === 2).map(([a, b]) => {
    const w = (x, y) => histWeek < week && x.points > y.points ? 'win' : '';
    return `<div class="game${[a, b].some(x => x.roster_id === me.roster_id) ? ' me' : ''}"><span class="${w(a, b)}">${teamName(a.roster_id)}</span><span class="num">${f1(a.points || 0)}</span><span class="num">${f1(b.points || 0)}</span><span class="${w(b, a)}">${teamName(b.roster_id)}</span></div>`;
  }).join('') || '<p>No games found for that week.</p>';
}

/* ---------- running it ---------- */
const pages = { home, lineup: lineupPage, waivers, trades: tradesPage, league, history };
function render(moved = false) {
  const key = pages[location.hash.slice(1)] ? location.hash.slice(1) : 'home';
  document.querySelectorAll('nav a').forEach(a => a.hash === '#' + key ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
  if (!me) { main.innerHTML = '<h1>Team not found</h1><p>Check the league and user numbers in config.js.</p>'; return; }
  main.innerHTML = pages[key]();
  if (key === 'trades') drawBuilder();
  if (moved) { scrollTo(0, 0); main.focus({ preventScroll: true }); }
}
addEventListener('hashchange', () => D && render(true));
main.addEventListener('input', e => { if (e.target.id === 'q') $('#found').innerHTML = freeList(e.target.value); if (e.target.id === 'ft') $('#hits').innerHTML = hitsHtml(e.target.value); });
main.addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'team') { pickState.team = +t.value; pickState.get.clear(); drawBuilder(); }
  const field = { fa: 'a', fb: 'b', fw: 'want' }[t.id];
  if (field) { finder[field] = t.value; if (field !== 'want') { drawFinder(); $('#' + t.id).focus(); } runFinder(); }
  if (t.id === 'wk') { histWeek = +t.value; $('#games').innerHTML = gamesHtml(); }
  if (t.dataset.side) { pickState[t.dataset.side][t.checked ? 'add' : 'delete'](t.value); verdict(); }
});
main.addEventListener('click', e => {
  const c = e.target.closest('[data-mode],[data-target],[data-clear]');
  if (c) {
    if (c.dataset.mode) finder.mode = c.dataset.mode;
    else finder.target = c.dataset.target || '';
    drawFinder(); runFinder(); return;
  }
  const b = e.target.closest('[data-load]'); if (!b) return;
  const t = (b.dataset.src === 'finder' ? finder.results : trades)[b.dataset.load];
  pickState.team = t.them.roster_id; pickState.give = new Set(t.give); pickState.get = new Set(t.get);
  $('#team').value = pickState.team; drawBuilder(); $('#build').scrollIntoView();
});

try {
  D = await getJson('data.json', 30000);
  setup(); render(); freshness();
  setTimeout(runTrades, 50);
  goLive();
} catch (e) {
  console.error(e);
  main.innerHTML = '<h1>Couldn’t load your league</h1><p>Check your connection and refresh. If it keeps happening, the last data refresh may have failed.</p>';
}
