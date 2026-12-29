// Collects league, stats and projections from Sleeper into data.json.
// GitHub runs this on a timer (see .github/workflows/site.yml).
import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { score, backtest } from './engine.js';
import { LEAGUE_ID } from './config.js';

const V1 = 'https://api.sleeper.app/v1';
const API = 'https://api.sleeper.com';

async function get(url, optional = false) {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(45000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } catch (e) {
      if (i < 2) { await new Promise(s => setTimeout(s, 1500 * (i + 1))); continue; }
      if (optional) { console.warn('Skipped', url, e.message); return null; }
      throw new Error(`${url}: ${e.message}`);
    }
  }
}

// Does each player's weekly score match one game (lock-in) or all of them added up?
export function detectMode(matchups, logs, lastWeek) {
  let one = 0, all = 0;
  for (let w = 1; w <= lastWeek; w++) for (const m of matchups[w] || [])
    for (const id in m.players_points || {}) {
      const pts = m.players_points[id];
      const g = (logs[id] || []).filter(r => r[1] === w && r[4] > 0).map(r => r[3]);
      if (g.length < 2 || !(pts > 0)) continue;
      if (Math.abs(g.reduce((a, b) => a + b, 0) - pts) < 0.06) all++;
      else if (g.some(x => Math.abs(x - pts) < 0.06)) one++;
    }
  return { mode: all > one ? 'total' : 'lock', one, all };
}

export async function collect() {
  const state = await get(`${V1}/state/nba`);
  const league = await get(`${V1}/league/${LEAGUE_ID}`);
  const week = Math.max(1, state.leg || state.week || 1), season = league.season;
  const weeks = Array.from({ length: week }, (_, i) => i + 1);
  const L = `${V1}/league/${LEAGUE_ID}`;
  const [users, rosters, trending, schedule] = await Promise.all([
    get(`${L}/users`), get(`${L}/rosters`),
    get(`${V1}/players/nba/trending/add?lookback_hours=24&limit=50`, true),
    get(`https://api.sleeper.app/schedule/nba/regular/${season}`),
  ]);
  const players = {}, logs = {}, proj = {}, matchups = {}, transactions = {};
  const learn = r => {
    const p = r.player;
    if (!p || String(r.player_id).startsWith('TEAM_')) return false;
    players[r.player_id] = {
      name: `${p.first_name || ''} ${p.last_name || ''}`.trim(),
      team: p.team || null, pos: p.fantasy_positions || (p.position ? [p.position] : []),
      inj: p.injury_status || null, body: p.injury_body_part || null, note: p.injury_notes || null,
    };
    return true;
  };
  for (const w of weeks) {
    const [m, t, st] = await Promise.all([
      get(`${L}/matchups/${w}`), get(`${L}/transactions/${w}`),
      get(`${API}/stats/nba/${season}/${w}?season_type=regular`),
    ]);
    matchups[w] = m.map(({ roster_id, matchup_id, points, custom_points, starters, players_points }) =>
      ({ roster_id, matchup_id, points: custom_points ?? points, starters, players_points }));
    transactions[w] = t.filter(x => x.status === 'complete').map(({ transaction_id, type, created, adds, drops, roster_ids, draft_picks }) =>
      ({ transaction_id, type, created, adds, drops, roster_ids, picks: draft_picks?.length || 0 }));
    for (const r of st) {
      if (!learn(r)) continue;
      const s = r.stats || {};
      const min = s.min ?? (s.sp ? s.sp / 60 : 0);
      if (min > 0) (logs[r.player_id] ??= []).push([r.date, w, r.opponent, score(s, league.scoring_settings), Math.round(min), r.team]);
    }
  }
  // Newest last, so current team and injury win.
  for (const w of [week, week + 1]) {
    const rows = await get(`${API}/projections/nba/${season}/${w}?season_type=regular`, true);
    for (const r of rows || []) {
      if (!learn(r)) continue;
      const v = score(r.stats, league.scoring_settings);
      if (v > 0) (proj[r.player_id] ??= []).push([r.date, w, r.opponent, v]);
    }
  }
  for (const id in logs) logs[id].sort((a, b) => a[0] < b[0] ? -1 : 1);
  for (const id of rosters.flatMap(r => r.players || [])) if (!players[id]) {
    const p = await get(`${API}/players/nba/${id}`, true);
    if (p) learn({ player_id: id, player: p });
  }
  const games = schedule.map(g => [g.date, g.week, g.home?.team, g.away?.team,
    g.status === 'pre_game' ? 'pre' : /^(complete|final|closed|post_game)/.test(g.status) ? 'done' : 'live']);
  const lastWeek = week - 1;
  return {
    updated: Date.now(), week, season, league, users, rosters, matchups, transactions,
    trending: Object.fromEntries((trending || []).map(t => [t.player_id, t.count])),
    players, logs, proj, games,
    checks: { ...detectMode(matchups, logs, lastWeek), defence: backtest(logs, players, lastWeek) },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const d = await collect();
  if (!d.rosters.length || Object.keys(d.players).length < 100) throw new Error('Sleeper sent too little data; keeping the last good copy.');
  await writeFile(process.argv[2] || 'data.json', JSON.stringify(d));
  console.log(`Week ${d.week}: ${Object.keys(d.players).length} players,`, JSON.stringify(d.checks));
}
