// The maths behind every suggestion. No network and no page code in here,
// so the website, the data refresh and the tests all share it.

export const SLOTS_OK = {
  PG: ['PG'], SG: ['SG'], G: ['PG', 'SG'],
  SF: ['SF'], PF: ['PF'], F: ['SF', 'PF'],
  C: ['C'], UTIL: ['PG', 'SG', 'SF', 'PF', 'C'],
};
const OUT = new Set(['out', 'ir', 'sus', 'suspended', 'dnr', 'na', 'ofs']);
export const isOut = p => OUT.has(String(p?.inj || '').toLowerCase());
const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
export const bucket = p => {
  const x = p?.pos?.[0];
  return x === 'C' ? 'C' : (x === 'PG' || x === 'SG') ? 'G' : 'F';
};

// Fantasy points for one stat line, using the league's own scoring.
export function score(stats, scoring) {
  if (!stats) return 0;
  const s = { ...stats }, n = k => +s[k] || 0;
  if (s.gp === undefined || Number.isInteger(s.pts ?? 0)) {
    // Real box scores: fill in the bonuses if the feed left them out.
    const big = ['pts', 'reb', 'ast', 'stl', 'blk'].filter(k => n(k) >= 10).length;
    s.dd ??= big >= 2 ? 1 : 0;
    s.td ??= big >= 3 ? 1 : 0;
    s.bonus_pt_40p ??= n('pts') >= 40 ? 1 : 0;
    s.bonus_pt_50p ??= n('pts') >= 50 ? 1 : 0;
  }
  let t = 0;
  for (const k in scoring) t += scoring[k] * (+s[k] || 0);
  return Math.round(t * 100) / 100;
}

function normCdf(z) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI);
  const p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z >= 0 ? 1 - p : p;
}
// Average of "this game, or keep v if this game is worse".
export function expectedMax(mu, sd, v) {
  if (sd <= 0) return Math.max(mu, v);
  const z = (mu - v) / sd;
  return v + (mu - v) * normCdf(z) + sd * Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI);
}
// Lock-in: only one game counts, and you choose to keep it or play on.
// Work back from the last game, which counts whatever happens.
export function lockValue(games) {
  if (!games.length) return 0;
  let v = games[games.length - 1].mu;
  for (let i = games.length - 2; i >= 0; i--) v = expectedMax(games[i].mu, games[i].sd, v);
  return v;
}
export const weekValue = (games, mode) =>
  mode === 'total' ? games.reduce((t, g) => t + g.mu, 0) : lockValue(games);

// log row:  [date, week, opponent, points, minutes, team]
// How each team does against guards, forwards and centres. 1.05 = gives up 5% more than usual.
export function defence(logs, players, beforeWeek = Infinity) {
  const sum = {};
  for (const id in logs) {
    const rows = logs[id].filter(r => r[1] < beforeWeek && r[4] > 0);
    if (rows.length < 4) continue;
    const m = avg(rows.map(r => r[3]));
    if (m < 12) continue;
    const b = bucket(players[id]);
    for (const r of rows) {
      const c = sum[r[2] + b] ??= { got: 0, exp: 0, n: 0 };
      c.got += r[3]; c.exp += m; c.n++;
    }
  }
  const out = {};
  for (const k in sum) {
    const { got, exp, n } = sum[k];
    out[k] = clamp(1 + (got / exp - 1) * n / (n + 60), 0.9, 1.1);
  }
  return out;
}
// Would the opponent rating have helped in past weeks? Only uses what was known at the time.
export function backtest(logs, players, lastWeek) {
  let plain = 0, adj = 0, n = 0;
  for (let w = 5; w <= lastWeek; w++) {
    const d = defence(logs, players, w);
    for (const id in logs) {
      const past = logs[id].filter(r => r[1] < w && r[4] > 0);
      if (past.length < 4) continue;
      const m = avg(past.map(r => r[3]));
      if (m < 12) continue;
      const b = bucket(players[id]);
      for (const r of logs[id]) if (r[1] === w && r[4] > 0) {
        plain += Math.abs(r[3] - m);
        adj += Math.abs(r[3] - m * (d[r[2] + b] || 1));
        n++;
      }
    }
  }
  if (n < 300) return { n, useful: false, plain: null, adj: null };
  return { n, plain: plain / n, adj: adj / n, useful: adj / n < plain / n * 0.999 };
}

export function buildModel(D, today) {
  const { players, logs, proj } = D;
  const mode = D.checks?.mode === 'total' ? 'total' : 'lock';
  const useDef = !!D.checks?.defence?.useful;
  const def = defence(logs, players);
  const projDates = new Set();
  for (const id in proj) for (const r of proj[id]) projDates.add(r[0]);

  const teamDates = {};
  for (const id in logs) for (const r of logs[id]) if (r[4] > 0) (teamDates[r[5]] ??= new Set()).add(r[0]);

  const base = {};
  for (const id in players) {
    const rows = (logs[id] || []).filter(r => r[4] > 0);
    const fps = rows.map(r => r[3]);
    const pr = (proj[id] || []).map(r => r[3]).filter(x => x > 0);
    let w = 0, t = 0;
    const add = (weight, v) => { w += weight; t += weight * v; };
    if (fps.length) {
      const trust = Math.min(1, fps.length / 8);
      add(0.5 * trust, avg(fps));
      add(0.2 * trust, avg(fps.slice(-8)));
    }
    if (pr.length) add(0.3, avg(pr));
    const mu = w ? t / w : 0;
    const m = avg(fps), prior = 0.38 * mu + 3;
    const ss = fps.reduce((a, x) => a + (x - m) ** 2, 0);
    const sd = Math.sqrt((ss + 6 * prior * prior) / (fps.length + 6));
    base[id] = {
      mu, sd, n: fps.length, season: m, last: avg(fps.slice(-8)),
      best: fps.length ? Math.max(...fps) : 0,
      min: avg(rows.map(r => r[4])), rows,
    };
  }

  // Extra points a player tends to score when a hurt teammate sits.
  const outByTeam = {};
  for (const id in players) if (isOut(players[id]) && base[id].min >= 22 && base[id].n >= 8)
    (outByTeam[players[id].team] ??= []).push(id);
  const boost = {};
  for (const id in players) {
    const p = players[id], b = base[id];
    if (isOut(p) || b.n < 6) continue;
    for (const mate of outByTeam[p.team] || []) {
      if (mate === id) continue;
      const on = new Set(base[mate].rows.filter(r => r[5] === p.team).map(r => r[0]));
      const here = b.rows.filter(r => r[5] === p.team);
      const without = here.filter(r => !on.has(r[0])).map(r => r[3]);
      const withM = here.filter(r => on.has(r[0]));
      if (without.length < 3 || withM.length < 3) continue;
      const extra = clamp((avg(without) - b.season) * without.length / (without.length + 6), 0, b.mu * 0.15);
      if (extra > 0.75 && extra > (boost[id]?.extra || 0))
        boost[id] = { extra, mate, avg: avg(without), n: without.length };
    }
  }

  const doneBefore = g => g[0] < today || (g[0] === today && g[4] === 'done');
  const byTeam = {};
  for (const g of D.games) for (const [t, o] of [[g[2], g[3]], [g[3], g[2]]])
    (byTeam[t] ??= []).push({ date: g[0], week: g[1], opp: o, state: g[4], done: doneBefore(g) });
  for (const t in byTeam) byTeam[t].sort((a, b) => a.date < b.date ? -1 : 1);

  function gameFor(id, g) {
    const p = players[id], b = base[id];
    const row = (proj[id] || []).find(r => r[0] === g.date);
    const pr = row && row[3] > 0 ? row[3] : null;
    if (isOut(p) && pr === null) return null;
    const f = useDef ? def[g.opp + bucket(p)] || 1 : 1;
    const model = b.mu * f + (boost[id]?.extra || 0);
    const mu = pr === null ? model : 0.6 * pr + 0.4 * model;
    return { ...g, mu, sd: b.sd, factor: def[g.opp + bucket(p)] || 1 };
  }
  const remaining = (id, week) => (byTeam[players[id]?.team] || [])
    .filter(g => g.week === week && !g.done && g.state !== 'live')
    .map(g => gameFor(id, g)).filter(Boolean);
  const played = (id, week) => (base[id]?.rows || []).filter(r => {
    if (r[1] !== week) return false;
    const g = (byTeam[r[5]] || []).find(x => x.date === r[0]);
    return !g || g.done;
  });

  // A normal week from here on: most weeks have 3 or 4 games.
  const ros = {};
  for (const id in players) {
    const b = base[id];
    const one = { mu: b.mu, sd: b.sd };
    ros[id] = b.mu <= 0 ? 0 : 0.6 * weekValue(Array(3).fill(one), mode) + 0.4 * weekValue(Array(4).fill(one), mode);
  }

  // This week. points = what Sleeper shows for him now.
  function thisWeek(id, week, points, starting) {
    const left = remaining(id, week), done = played(id, week);
    const wait = weekValue(left, mode);
    const lastFp = done.length ? done[done.length - 1][3] : 0;
    if (mode === 'total') return { left, done, value: (starting ? points || 0 : 0) + wait, wait, state: 'total' };
    if (!starting) return { left, done, value: wait, wait, state: left.length ? 'bench' : 'over' };
    // A score that matches an older game means it was already locked.
    const locked = points > 0 && done.length > 1 && Math.abs(points - lastFp) > 0.01 &&
      done.some(r => Math.abs(r[3] - points) < 0.01);
    if (locked) return { left, done, value: points, wait, state: 'locked' };
    if (!(points > 0)) return { left, done, value: wait, wait, state: left.length ? 'waiting' : 'over' };
    if (!left.length) return { left, done, value: points, wait, state: 'final' };
    return { left, done, value: Math.max(points, wait), wait, state: points >= wait ? 'lock' : 'wait' };
  }
  return { mode, base, boost, def, useDef, ros, remaining, played, thisWeek, byTeam };
}

// Best legal lineup. items: [{id, pos, v}]
export function bestLineup(items, slots, wantPicks = false) {
  const n = slots.length, full = 1 << n;
  let cur = new Float64Array(full).fill(-1);
  cur[0] = 0;
  const trail = [];
  for (const it of items) {
    const next = cur.slice(), from = wantPicks ? new Int8Array(full).fill(-1) : null;
    for (let s = 0; s < n; s++) {
      if (!SLOTS_OK[slots[s]]?.some(x => it.pos.includes(x))) continue;
      const bit = 1 << s;
      for (let m = 0; m < full; m++) {
        if (cur[m] < 0 || m & bit) continue;
        const v = cur[m] + it.v;
        if (v > next[m | bit]) { next[m | bit] = v; if (from) from[m | bit] = s; }
      }
    }
    cur = next;
    if (from) trail.push(from);
  }
  let best = 0;
  for (let m = 1; m < full; m++) if (cur[m] > cur[best]) best = m;
  if (!wantPicks) return cur[best];
  const picks = Array(n).fill(null);
  let m = best;
  for (let i = items.length - 1; i >= 0; i--) {
    const s = trail[i][m];
    if (s >= 0) { picks[s] = items[i].id; m ^= 1 << s; }
  }
  return { value: cur[best], picks };
}

// Everything the pages need about one league.
export function buildAdvice(D, M) {
  const { players, league } = D;
  const slots = league.roster_positions.filter(s => s !== 'BN');
  const size = league.roster_positions.length;
  const active = r => (r.players || []).filter(id => !(r.reserve || []).includes(id));
  const item = id => ({ id, pos: players[id]?.pos || [], v: M.ros[id] || 0 });
  // count: hurt players to value as if healthy, because you're shopping for or with them.
  const healthy = (ids, count) => ids.filter(id => players[id] && (!isOut(players[id]) || count?.has(id)) && M.ros[id] > 0);
  const strength = (ids, count) => bestLineup(healthy(ids, count).map(item), slots);
  const taken = new Set(D.rosters.flatMap(r => r.players || []));
  const free = Object.keys(players)
    .filter(id => !taken.has(id) && players[id].team && !isOut(players[id]) && M.ros[id] > 0)
    .sort((a, b) => M.ros[b] - M.ros[a]);
  const worst = ids => [...ids].sort((a, b) => (M.ros[a] || 0) - (M.ros[b] || 0))[0];
  // Keep a roster at full size: cut the weakest, or add the best free agent.
  function settle(ids, target) {
    const out = [...ids], dropped = [], added = [];
    while (out.length > size) { const d = worst(out); out.splice(out.indexOf(d), 1); dropped.push(d); }
    for (const f of free) { if (out.length >= Math.min(target, size)) break; out.push(f); added.push(f); }
    return { ids: out, dropped, added };
  }
  function side(roster, give, get, count) {
    // A player traded out of the IR slot is part of the deal too.
    const now = [...new Set([...active(roster), ...give])];
    const kept = now.filter(id => !give.includes(id));
    const s = settle([...kept, ...get], now.length);
    let before = strength(now, count);
    // Don't credit the trade with a pickup this team could make anyway.
    if (s.added.length) {
      const w = [...now].sort((a, b) => (M.ros[a] || 0) - (M.ros[b] || 0)).slice(0, s.added.length);
      before = Math.max(before, strength([...now.filter(id => !w.includes(id)), ...s.added], count));
    }
    const after = strength(s.ids, count);
    return { before, after, gain: after - before, dropped: s.dropped, added: s.added };
  }
  const evalTrade = (me, them, give, get) => ({ give, get, them, mine: side(me, give, get), theirs: side(them, get, give) });

  async function findTrades(me, pause = async () => {}) {
    const mine = healthy(active(me)), cands = [];
    const pairs = a => a.flatMap((x, i) => a.slice(i + 1).map(y => [x, y]));
    const V = id => M.ros[id], sum = a => a.reduce((t, id) => t + V(id), 0);
    for (const them of D.rosters) {
      if (them.roster_id === me.roster_id) continue;
      const theirs = healthy(active(them));
      for (const a of mine) for (const b of theirs)
        if (Math.abs(V(a) - V(b)) < 7) cands.push({ them, give: [a], get: [b], d: Math.abs(V(a) - V(b)) });
      for (const p of pairs(mine)) for (const b of theirs) {
        const top = Math.max(V(p[0]), V(p[1]));
        if (V(b) > top && V(b) - top < 12) cands.push({ them, give: p, get: [b], d: V(b) - top });
      }
      for (const a of mine) for (const p of pairs(theirs)) {
        const top = Math.max(V(p[0]), V(p[1]));
        if (V(a) > top && V(a) - top < 12) cands.push({ them, give: [a], get: p, d: V(a) - top });
      }
    }
    cands.sort((x, y) => x.d - y.d);
    const good = [];
    let i = 0;
    for (const c of cands.slice(0, 5000)) {
      if (++i % 60 === 0) await pause();
      const mineSide = side(me, c.give, c.get);
      if (mineSide.gain < 0.5) continue;
      const theirSide = side(c.them, c.get, c.give);
      if (theirSide.gain < 0.3) continue;
      // Skip deals that mostly make a rival stronger.
      if (theirSide.gain > mineSide.gain * 2.5 + 2) continue;
      good.push({ ...c, mine: mineSide, theirs: theirSide });
    }
    good.sort((a, b) => (b.mine.gain + 0.4 * Math.min(b.theirs.gain, b.mine.gain)) - (a.mine.gain + 0.4 * Math.min(a.theirs.gain, a.mine.gain)));
    const seen = {}, out = [];
    for (const t of good) {
      const keys = ['t' + t.them.roster_id, ...t.give.map(x => 'g' + x), ...t.get.map(x => 'r' + x)];
      if (keys.some(k => (seen[k] || 0) >= 2)) continue;
      keys.forEach(k => seen[k] = (seen[k] || 0) + 1);
      out.push(t);
      if (out.length === 8) break;
    }
    return out;
  }

  // Trade finder. Shop your own players (give), or go after someone else's (get).
  async function findOffers(me, { give = [], get = [], want = '' }, pause = async () => {}) {
    const count = new Set([...give, ...get]);
    const V = id => M.ros[id] || 0, sum = a => a.reduce((t, id) => t + V(id), 0);
    // The chosen players, plus every way of filling up to 2 spots from the rest.
    const combos = (fixed, pool) => {
      const rest = pool.filter(x => !fixed.includes(x)), out = fixed.length ? [fixed] : [];
      if (fixed.length < 2) rest.forEach((x, i) => {
        out.push([...fixed, x]);
        if (!fixed.length) rest.slice(i + 1).forEach(y => out.push([x, y]));
      });
      return out;
    };
    const mine = healthy(active(me), count), hunting = get.length > 0, found = [];
    let i = 0;
    for (const them of D.rosters) {
      if (them.roster_id === me.roster_id) continue;
      if (hunting && !get.every(id => (them.players || []).includes(id))) continue;
      const gives = combos(give, mine), gets = combos(get, healthy(active(them), count));
      const cands = [];
      for (const g of gives) for (const h of gets) {
        if (want && !h.some(id => players[id].pos.includes(want))) continue;
        // Compare best player to best player too, so nobody offers two spare parts for a star.
        const top = a => Math.max(...a.map(V));
        const d = Math.abs(top(g) - top(h)) + 0.25 * Math.abs(sum(g) - sum(h));
        cands.push({ them, give: g, get: h, d });
      }
      cands.sort((a, b) => a.d - b.d);
      const ok = [];
      for (const c of cands.slice(0, hunting ? 1200 : 260)) {
        if (++i % 40 === 0) await pause();
        const m = side(me, c.give, c.get, count);
        if (m.gain < (hunting ? -4 : -2)) continue;
        const t = side(them, c.get, c.give, count);
        if (t.gain < -1.5) continue;
        ok.push({ ...c, mine: m, theirs: t, fair: t.gain >= 0.3 });
      }
      const rate = o => o.mine.gain + 0.5 * Math.min(o.theirs.gain, 2) - 0.3 * (o.give.length + o.get.length);
      ok.sort((a, b) => rate(b) - rate(a));
      if (!hunting) { if (ok[0]) found.push({ ...ok[0], rate: rate(ok[0]) }); continue; }
      const seen = {};
      for (const o of ok) {
        const extra = [...o.give, ...o.get.filter(x => !get.includes(x))];
        if (extra.some(x => (seen[x] || 0) >= 2)) continue;
        extra.forEach(x => seen[x] = (seen[x] || 0) + 1);
        found.push({ ...o, rate: rate(o) });
        if (found.length === 8) break;
      }
    }
    return found.sort((a, b) => b.rate - a.rate);
  }

  function findWaivers(me, week) {
    const now = active(me), base = strength(now);
    const openSpot = now.length < size;
    const weekItem = id => ({ id, pos: players[id]?.pos || [], v: weekValue(M.remaining(id, week), M.mode) });
    const weekBase = bestLineup(now.map(weekItem), slots);
    const out = [];
    const pool = new Set(free.slice(0, 60));
    [...free].sort((a, b) => weekItem(b).v - weekItem(a).v).slice(0, 25).forEach(x => pool.add(x));
    for (const id of pool) {
      let best = null;
      for (const drop of openSpot ? [null] : now) {
        // Never suggest cutting someone clearly better than the pickup.
        if (drop && M.ros[drop] > M.ros[id] + 1) continue;
        const ids = [...now.filter(x => x !== drop), id];
        const gain = strength(ids) - base;
        const wk = bestLineup(ids.map(weekItem), slots) - weekBase;
        const depth = drop ? M.ros[id] - M.ros[drop] : 1;
        const total = gain + 0.35 * wk + 0.12 * depth;
        if (!best || total > best.total) best = { id, drop, gain, week: wk, depth, total };
      }
      if (best && best.total > 0.3) out.push(best);
    }
    return out.sort((a, b) => b.total - a.total).slice(0, 12);
  }

  function lineup(roster, week, matchup) {
    const starters = roster.starters || matchup?.starters || [];
    const info = {};
    for (const id of active(roster)) if (players[id])
      info[id] = M.thisWeek(id, week, matchup?.players_points?.[id] ?? 0, starters.includes(id));
    const items = Object.keys(info).map(id => ({
      id, pos: players[id].pos,
      // Tiny nudge so equal choices keep your current starters.
      v: info[id].value + (starters.includes(id) ? 0.4 : 0) + (info[id].state === 'locked' ? 500 : 0),
    }));
    const { picks } = bestLineup(items, slots, true);
    const now = starters.reduce((t, id) => t + (info[id]?.value || 0), 0);
    const best = picks.reduce((t, id) => t + (info[id]?.value || 0), 0);
    return {
      slots, starters, picks, info, now, best,
      bringIn: picks.filter(id => id && !starters.includes(id)),
      sit: starters.filter(id => info[id] && !picks.includes(id)),
    };
  }
  return { slots, size, free, active, strength, evalTrade, findTrades, findOffers, findWaivers, lineup };
}

export function standings(rosters) {
  const f = (s, k) => (s?.[k] || 0) + (s?.[k + '_decimal'] || 0) / 100;
  return rosters.map(r => ({
    r, w: r.settings?.wins || 0, l: r.settings?.losses || 0, t: r.settings?.ties || 0,
    pf: f(r.settings, 'fpts'), pa: f(r.settings, 'fpts_against'),
  })).sort((a, b) => (b.w + b.t / 2) - (a.w + a.t / 2) || b.pf - a.pf);
}
