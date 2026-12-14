import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseTransactions, type YPlayer } from '../server/yahooParse.js'
import type { NbaPlayer, Game, YahooWeek } from './types.js'
import type { Cat } from './value.js'
import { buildSeasonView, claimsOf, DO, moveWords, lineupWatchOf, LOOK, NOTIFY_PAIR_WINS, NOTIFY_WINS, pickupAlerts, seasonAlerts, seasonTile, verdictOf, type SeasonView } from './seasonView.js'
import { emptyBox, type NbaMatchup, type RosterDay, type TeamMeta } from './yahooSeason.js'
import { checkLineup, claimsFailedOf, Context, rollWeek, yahooSeatsOf, rosterIds, sideOutlook, soFarOf, type Fixture, type SeasonLeague, type Snapshot, type Whatif, type World } from './inseason.js'
import { addDays, IL_WEEK_SLACK, RISE_GAP, PAIR_MARGIN, shortlistForWeek, STREAM_KEEP_MIN, STREAM_SEASON_COST, UPGRADE_WINS, SPECIALISTS, specialists, starLine, WEEK_SEASON_COST, WHATIFS, whatifFor, scoreWeek, type PairMove } from './adds.js'
import { daysFrom, startingSeats } from './week.js'
import { categoryWeek, pointsWeek } from './matchup.js'
import { diffStatus } from './news.js'
import { MARKET_GAP } from './ranks.js'
import { allPlay, FAIR_PLACES, FAIR_RATIO, looksTo, wouldTake } from './extras.js'

const players: NbaPlayer[] = JSON.parse(readFileSync('data/nba/players.json', 'utf8')).players
const schedule: Game[] = JSON.parse(readFileSync('scripts/nba-season-analysis/schedule-2026-10-18.json', 'utf8')).games
const noise = JSON.parse(readFileSync('data/nba/category-noise.json', 'utf8'))
const sdWeekly = Object.fromEntries(Object.entries(noise.raw).map(([k, v]: [string, any]) => [k, v.sdWeekly])) as any

const hoops: SeasonLeague & { myTeamId: string } = {
  id: 'nba-hoops-test', label: 'Hoops (test)', leagueKey: '478.l.1', scoring: 'categories', teams: 10,
  roster: { PG: 1, SG: 1, SF: 1, PF: 1, C: 1, Util: 3, BN: 5, IL: 3 }, adds: { perWeek: 10, season: 100 }, playoffWeeks: [19, 20, 21], myTeamId: '4',
}
const harker: SeasonLeague & { myTeamId: string } = {
  ...hoops, id: 'nba-harker-test', scoring: 'points', teams: 16, points: { pts: 1, reb: 1.2, ast: 1.5, stl: 3, blk: 3, to: -1 },
  roster: { PG: 1, SG: 1, SF: 1, PF: 1, C: 1, Util: 2, BN: 2, IL: 2 }, adds: { perWeek: 5, season: null }, playoffWeeks: [20, 21, 22], myTeamId: '3',
}

// Yahoo's weeks for 2026-27: Mondays from the opener's week.
const weeks: YahooWeek[] = Array.from({ length: 24 }, (_, i) => {
  const s = new Date(Date.UTC(2026, 9, 19 + 7 * i)), e = new Date(Date.UTC(2026, 9, 25 + 7 * i))
  return [i + 1, (i === 0 ? '2026-10-20' : s.toISOString().slice(0, 10)), e.toISOString().slice(0, 10)] as YahooWeek
})

const ypl = (p: NbaPlayer, slot: string | null, status: string | null = null): YPlayer => ({
  key: `478.p.${p.yahoo?.yahooId ?? p.id}`, yahooId: p.yahoo?.yahooId ?? `x${p.id}`, name: p.name, display: p.positions.join(','),
  primary: p.positions[0] ?? null, eligible: [...p.positions, 'Util'], team: p.team, status, injury: null, slot, points: null, byeWeek: null,
})

function drafted(league: SeasonLeague, rounds: number) {
  const pool = players.filter((p) => p.yahoo && p.projection && p.team).sort((a, b) => (a.yahoo!.adp ?? 999) - (b.yahoo!.adp ?? 999))
  const teams: NbaPlayer[][] = Array.from({ length: league.teams }, () => [])
  let i = 0
  for (let r = 0; r < rounds; r++) {
    const order = r % 2 ? [...teams.keys()].reverse() : [...teams.keys()]
    for (const t of order) teams[t].push(pool[i++])
  }
  return teams
}

const meta = (id: string, mine: boolean, extra: Partial<TeamMeta> = {}): TeamMeta => ({
  key: `478.l.1.t.${id}`, id, name: mine ? 'Mine' : `Team ${id}`, manager: mine ? 'Me' : `M${id}`, mine,
  addsThisWeek: 2, moves: 20, waiverPriority: 3, faab: null, ...extra,
})

function snapshotFor(league: SeasonLeague & { myTeamId: string }, today: string): { snap: Snapshot; teams: NbaPlayer[][] } {
  const teams = drafted(league, league === hoops ? 13 : 9)
  const seatsOrder = ['PG', 'SG', 'SF', 'PF', 'C', 'Util', 'Util', 'Util', 'BN', 'BN', 'BN', 'BN', 'BN']
  const rosters = teams.map((ps, t) => ({
    team: meta(String(t + 1), String(t + 1) === league.myTeamId),
    players: ps.map((p, k) => ypl(p, seatsOrder[k] ?? 'BN')),
  }))
  const mineIdx = Number(league.myTeamId) - 1
  const wk = weeks.find(([, s, e]) => s <= today && today <= e)!
  const side = (t: number) => ({ ...meta(String(t + 1), t === mineIdx), box: { ...emptyBox(), fgm: 80, fga: 170, ftm: 40, fta: 50, tpm: 25, pts: 230, reb: 80, ast: 50, stl: 14, blk: 9, to: 26 }, points: 4, projected: null, games: null })
  const pairs: [number, number][] = []
  for (let t = 0; t < league.teams; t += 2) pairs.push([t, t + 1])
  const scoreboard: NbaMatchup[] = pairs.map(([a, b]) => ({ week: wk[0], start: wk[1], end: wk[2], status: 'midevent', playoffs: false, consolation: false, winnerTeamId: null, sides: [side(a), side(b)], leaders: {} }))
  // Today's lineup as set: my best players seated as drafted, whatever the schedule says.
  const mineToday: RosterDay = { team: rosters[mineIdx].team, date: today, players: rosters[mineIdx].players.map((y) => ({ ...y, box: null })) }
  return {
    teams,
    snap: {
      at: Date.parse(today + 'T16:00:00Z'), settings: { maxAdds: league.adds.season, maxWeeklyAdds: league.adds.perWeek, tradeEnd: '2027-02-04', playoffStartWeek: league.playoffWeeks[0], playoffTeams: 6, waiverType: 'R', waiverDays: 2, faab: false, scoringType: 'head' },
      weeks, rosters, mineToday, scoreboard, past: {}, standings: [], waivers: [], transactions: [],
    },
  }
}

const world = (today: string, never: string[] = []): World => ({
  players, logs: [], dayProj: new Map(), injuries: [], returns: new Map(), schedule, noise: { sdWeekly }, never: new Set(never),
  now: Date.parse(today + 'T16:00:00Z'), today,
})

test('a drafted 9-cat league reads as a full screen: lineup, week, adds, power, trades, playoffs', () => {
  const today = '2026-11-18'
  const { snap } = snapshotFor(hoops, today)
  const t0 = Date.now()
  const v = buildSeasonView(hoops, snap, world(today))
  const ms = Date.now() - t0
  assert.equal(v.phase, 'season')
  assert.equal(v.myTeam?.id, '4')
  assert.ok(v.lineup && v.lineup.rows.length === 13)
  assert.ok(v.week && v.week.odds && v.week.odds.races.length === 9)
  assert.ok(v.week!.odds!.expected > 0 && v.week!.odds!.expected < 9)
  assert.ok(v.budget!.season && v.budget!.season.max === 100)
  assert.equal(v.power.length, 10)
  assert.ok(v.playoffs && v.playoffs.mine.length > 0)
  assert.ok(ms < 8000, `built in ${ms}ms`)
  const tile = seasonTile(v, world(today).now)
  assert.ok(['act', 'soon', 'watch', 'quiet'].includes(tile.urgency))
  assert.equal(tile.link, '/nba/league/nba-hoops-test')
})

test('a starter with no game today is moved for a bench player who has one', () => {
  const today = '2026-11-18'
  const { snap } = snapshotFor(hoops, today)
  const w = world(today)
  const playing = new Set(schedule.filter((g) => g.date === today).flatMap((g) => [g.home, g.away]))
  const mine = snap.mineToday!.players
  const idleStarter = mine.find((y) => y.slot !== 'BN' && !playing.has(y.team!))
  const benchPlaying = mine.find((y) => y.slot === 'BN' && playing.has(y.team!))
  const v = buildSeasonView(hoops, snap, w)
  if (idleStarter && benchPlaying) {
    assert.ok(!v.lineup!.ok, 'the lineup as set wastes a start')
    assert.ok(v.lineup!.moves.length > 0)
    const m = v.lineup!.moves[0]
    assert.ok(m.by, 'a move says when it must be made by')
  } else {
    assert.ok(true, 'schedule gave no idle starter on this date')
  }
})

test('the never list stays out of pickups, trades, news and playoff targets', () => {
  const today = '2026-11-18'
  const { snap } = snapshotFor(hoops, today)
  const rostered = new Set(snap.rosters.flatMap((r) => r.players.map((y) => y.name)))
  // Never-list the best free agents, so they would otherwise be offered.
  const free = players.filter((p) => p.projection && p.team && !rostered.has(p.name)).sort((a, b) => (a.yahoo?.adp ?? 999) - (b.yahoo?.adp ?? 999)).slice(0, 15)
  const never = free.map((p) => p.id)
  const v = buildSeasonView(hoops, snap, world(today, never))
  const said = new Set([...v.pickups.map((p) => p.add), ...v.trades.flatMap((t) => t.get.map((g) => g.id)), ...v.news.map((n) => n.playerId), ...(v.playoffs?.targets.map((t) => t.id) ?? [])])
  for (const id of never) assert.ok(!said.has(id), `never-list player ${id} was offered`)
})

test('a points league builds the same screen with points odds and no punts', () => {
  const today = '2026-11-18'
  const { snap } = snapshotFor(harker, today)
  const v = buildSeasonView(harker, snap, world(today))
  assert.ok(v.week?.points, 'points odds')
  assert.equal(v.week?.odds, null)
  assert.deepEqual(v.punts, [])
  assert.equal(v.power.length, 16)
  assert.ok(v.power.every((r) => r.score >= 0 && r.score <= 1))
  assert.equal(v.budget!.season, null)
  assert.equal(v.budget!.week!.max, 5)
})

test('before the draft the screen says so and builds nothing else', () => {
  const today = '2026-10-21'
  const { snap } = snapshotFor(hoops, today)
  const empty = { ...snap, rosters: snap.rosters.map((r) => ({ ...r, players: [] })), mineToday: null, scoreboard: [] }
  const v = buildSeasonView(hoops, empty, world(today))
  assert.equal(v.phase, 'before-draft')
  assert.equal(seasonTile(v, Date.now()).urgency, 'quiet')
})

test('status changes are read by diffing polls; a new player is not news', () => {
  const ev = diffStatus({ a: 'healthy', b: 'out' }, { a: 'out', b: 'healthy', c: 'out' }, 5)
  assert.deepEqual(ev.map((e) => [e.id, e.from, e.to]), [['a', 'healthy', 'out'], ['b', 'out', 'healthy']])
})

test('all-play counts every team every finished week and reads luck against the real record', () => {
  const s = (id: string, pts: number, mine = false) => ({ ...meta(id, mine), box: { ...emptyBox(), fgm: 10, fga: 20, ftm: 5, fta: 6, tpm: 3, pts, reb: pts / 3, ast: pts / 4, stl: 4, blk: 2, to: 5 }, points: pts, projected: null, games: null })
  const m = (a: any, b: any): NbaMatchup => ({ week: 1, start: null, end: null, status: 'postevent', playoffs: false, consolation: false, winnerTeamId: null, sides: [a, b], leaders: {} })
  // I am second best but drew the best team: a real loss, a strong all-play week.
  const past = { 1: [m(s('4', 90, true), s('1', 100)), m(s('2', 50), s('3', 40))] }
  const ap = allPlay(past, '4', 'points')!
  assert.deepEqual(ap.record, { w: 0, l: 1, t: 0 })
  assert.ok(Math.abs(ap.allPlay - 2 / 3) < 1e-9)
  assert.ok(ap.luck < 0, 'unlucky')
})

test('the tile acts only on a start lost before a tip within three hours; a better start is soon', () => {
  const today = '2026-11-18'
  const { snap } = snapshotFor(hoops, today)
  const v = buildSeasonView(hoops, snap, world(today))
  const tip = (h: number) => new Date(Date.parse(today + 'T16:00:00Z') + h * 3600000).toISOString()
  const at = Date.parse(today + 'T16:00:00Z')
  const lost = { ...v, lineup: { ...v.lineup!, ok: false, moves: [{ start: 'a', bench: 'b', why: 'B has no game today', by: tip(2) }] } }
  assert.equal(seasonTile(lost, at).urgency, 'act')
  const later = { ...v, lineup: { ...v.lineup!, ok: false, moves: [{ start: 'a', bench: 'b', why: 'B has no game today', by: tip(5) }] } }
  assert.equal(seasonTile(later, at).urgency, 'soon')
  const swap = { ...v, lineup: { ...v.lineup!, ok: false, moves: [{ start: 'a', bench: 'b', why: 'A is the better start today', by: tip(1) }] } }
  assert.equal(seasonTile(swap, at).urgency, 'soon')
})

// ── Season pickups: every week left, against that week's opponent ──

/** A round robin (circle method) over the regular-season weeks before the playoffs: a different opponent most weeks. */
function fixturesFor(league: SeasonLeague): Fixture[] {
  const ids = Array.from({ length: league.teams }, (_, i) => String(i + 1))
  const out: Fixture[] = []
  for (const [n, s, e] of weeks.filter(([n]) => n < league.playoffWeeks[0])) {
    const r = (n - 1) % (ids.length - 1)
    const ring = [ids[0], ...ids.slice(1).map((_, i) => ids[1 + ((i + r) % (ids.length - 1))])]
    const pairs: [string, string][] = []
    for (let i = 0; i < ids.length / 2; i++) pairs.push([ring[i], ring[ids.length - 1 - i]])
    out.push({ week: n, start: s, end: e, pairs })
  }
  return out
}

/** The same measure worked out by hand: each week left from tomorrow, against the opponent the schedule names. */
function winsByHand(league: SeasonLeague & { myTeamId: string }, snap: Snapshot, w: World, ids: { id: string; eligible: string[] }[], whatif: Map<string, Whatif> | null = null): number {
  const ctx = new Context(league, w)
  ctx.whatif = whatif
  for (const r of snap.rosters) for (const y of r.players) { const id = ctx.resolve(y); if (id) ctx.setStatus(id, y.status) }
  const seats = startingSeats(league.roster)
  const tomorrow = addDays(w.today, 1)
  let total = 0
  for (const f of snap.fixtures!.filter((x) => x.end >= tomorrow)) {
    const pair = f.pairs.find((p) => p.includes(league.myTeamId))!
    const opp = pair[0] === league.myTeamId ? pair[1] : pair[0]
    const days = daysFrom(f.start, f.end, f.start > tomorrow ? f.start : tomorrow)
    const theirs = sideOutlook(ctx, null, rosterIds(ctx, snap.rosters.find((r) => r.team.id === opp)!.players), seats, days).side
    const mine = sideOutlook(ctx, null, ids, seats, days).side
    if (league.scoring === 'categories') { const o = categoryWeek(mine, theirs); total += o.win + o.tie / 2 }
    else total += pointsWeek(mine, theirs, league.points ?? {}, { mine: null, theirs: null }).win
  }
  return total
}

for (const league of [hoops, harker]) {
  test(`${league.scoring}: a pickup's season gain is the matchups won over every week left, each against that week's opponent`, () => {
    const today = '2026-11-18'
    const { snap } = snapshotFor(league, today)
    snap.fixtures = fixturesFor(league)
    const w = world(today)
    const t0 = Date.now()
    const v = buildSeasonView(league, snap, w)
    const ms = Date.now() - t0
    assert.ok(ms < 8000, `built in ${ms}ms`)
    const left = snap.fixtures.filter((f) => f.end >= addDays(today, 1)).length
    assert.ok(left > 10, 'most of the regular season is left')
    const swaps = v.pickups.filter((p) => p.drop)
    assert.ok(swaps.length > 0, 'something to check')
    const ctx = new Context(league, w)
    const myIds = rosterIds(ctx, snap.rosters.find((r) => r.team.id === league.myTeamId)!.players)
    const base = winsByHand(league, snap, w, myIds)
    for (const p of swaps.slice(0, 3)) {
      assert.equal(p.seasonWeeks, left)
      assert.equal(p.scheduled, true)
      const after = winsByHand(league, snap, w, [...myIds.filter((x) => x.id !== p.drop), { id: p.add, eligible: p.positions }])
      assert.ok(Math.abs(p.seasonWins! - (after - base)) < 1e-6, `${p.name} for ${p.dropName}: ${p.seasonWins} vs ${after - base} by hand`)
    }
    // The drops weighed are the five the season would miss least, in matchups won without them.
    const missedBy = myIds.map((x) => ({ id: x.id, missed: base - winsByHand(league, snap, w, myIds.filter((y) => y.id !== x.id)) })).sort((a, b) => a.missed - b.missed)
    const fewest = new Set(missedBy.slice(0, 5).map((x) => x.id))
    for (const p of v.pickups) for (const d of [p.drop, ...p.alternatives.map((a) => a.drop)]) if (d) assert.ok(fewest.has(d), `${d} is not among the five least missed`)
    // It decides what a season move is: whatever clears the bar for an add, and nothing else, ranked by it.
    for (const p of swaps) assert.equal(p.kind !== 'stream', p.seasonWins! >= UPGRADE_WINS, `${p.name} for ${p.dropName}: ${p.kind}, ${p.seasonWins} wins`)
    // A stream drops someone for good: never one the season will miss by more than the cap.
    for (const p of swaps.filter((x) => x.kind === 'stream')) assert.ok(p.seasonWins! > -STREAM_SEASON_COST, `${p.name} for ${p.dropName}: ${p.seasonWins}`)
    const ups = v.pickups.filter((p) => p.kind === 'upgrade' && p.drop)
    assert.deepEqual(ups.map((p) => p.seasonWins), [...ups.map((p) => p.seasonWins)].sort((a, b) => b! - a!))
  })
}

test('a schedule read only part way: the weeks read against their opponents, the rest with this week’s standing in, not scheduled', () => {
  const today = '2026-11-18'
  const { snap } = snapshotFor(hoops, today)
  const all = fixturesFor(hoops)
  snap.fixtures = all.filter((f) => f.end < '2026-12-20')
  const v = buildSeasonView(hoops, snap, world(today))
  const p = v.pickups.find((x) => x.drop)!
  assert.equal(p.seasonWeeks, all.filter((f) => f.end >= '2026-11-19').length, 'every regular-season week is still counted')
  assert.equal(p.scheduled, false)
})

test('without the league schedule, this week’s opponent stands in for each regular-season week, and the pickup says so', () => {
  const today = '2026-11-18'
  const { snap } = snapshotFor(hoops, today)
  const v = buildSeasonView(hoops, snap, world(today))
  const p = v.pickups.find((x) => x.drop)!
  assert.equal(p.scheduled, false)
  assert.equal(p.seasonWeeks, weeks.filter(([n, , e]) => n < hoops.playoffWeeks[0] && e >= '2026-11-19').length)
})

test('past the next week a healthy player plays at his own season rate, not 95%', () => {
  const today = '2026-11-18'
  const w = world(today)
  const ctx = new Context(hoops, w)
  const fragile = players.find((p) => p.projection && p.team && !p.injury && p.projection.gp >= 50 && p.projection.gp <= 62)!
  const sturdy = players.find((p) => p.projection && p.team && !p.injury && p.projection.gp >= 80)!
  const games = (t: string) => schedule.filter((g) => g.home === t || g.away === t).length
  assert.equal(ctx.play(fragile.id, addDays(today, 3)), 0.95, 'this week: the near-term chance')
  assert.ok(Math.abs(ctx.play(fragile.id, addDays(today, 30)) - fragile.projection!.gp / games(fragile.team!)) < 1e-9, `${fragile.name}: ${fragile.projection!.gp} of ${games(fragile.team!)}`)
  assert.equal(ctx.play(sturdy.id, addDays(today, 30)), 0.95, 'never above the healthy chance')
  // Back from an injury on a date: his rate is over the games from then.
  const back = addDays(today, 20)
  const hurt = new Context(hoops, { ...w, returns: new Map([[fragile.id, back]]) })
  assert.equal(hurt.play(fragile.id, addDays(today, 10)), 0)
  const fromBack = schedule.filter((g) => (g.home === fragile.team || g.away === fragile.team) && g.date >= back).length
  assert.ok(Math.abs(hurt.play(fragile.id, addDays(today, 40)) - Math.min(0.95, fragile.projection!.gp / fromBack)) < 1e-9)
})

/** Each pair is both moves made together, worked out by hand, and worth a second move over either alone. */
function checkPairs(pairs: PairMove[], league: SeasonLeague & { myTeamId: string }, snap: Snapshot, w: World, myIds: { id: string; eligible: string[] }[], base: number, ctx: Context) {
  for (const pr of pairs) {
    assert.equal(pr.moves.length, 2)
    const [a, b] = pr.moves
    assert.ok(a.add !== b.add && a.drop !== b.drop)
    const roster = [...myIds.filter((x) => x.id !== a.drop && x.id !== b.drop), ...[a.add, b.add].map((id) => ({ id, eligible: [...ctx.byId.get(id)!.positions, 'Util'] }))]
    const together = winsByHand(league, snap, w, roster) - base
    assert.ok(Math.abs(pr.seasonWins - together) < 1e-6, `${a.name} + ${b.name}: ${pr.seasonWins} vs ${together} by hand`)
    assert.ok(pr.seasonWins >= Math.max(a.seasonWins, b.seasonWins) + PAIR_MARGIN - 1e-9, 'a second move’s worth over either alone')
  }
}

/** A league as Yahoo had it on 2026-10-19, from an analysis snapshot: rosters, the schedule, the season about to start. */
// A snapshot keeps who sits on IL, not his tag: he is taken as out, as Yahoo requires to put him there.
function realLeague(dir: string, base: SeasonLeague & { myTeamId: string }, me: string, playoffStart: number, today = '2026-10-19') {
  const d = JSON.parse(readFileSync(`scripts/nba-season-analysis/${dir}/sched.json`, 'utf8'))
  const byY = new Map(players.filter((p) => p.yahoo).map((p) => [p.yahoo!.yahooId, p]))
  const fixtures: Fixture[] = d.weeks.split('|').map((s: string) => { const [w, a, b, pairs] = s.split(':'); return { week: +w, start: a, end: b, pairs: pairs.split(',').map((x: string) => x.split('-')) } })
  const rosters = d.rosters.split('\n').map((line: string) => {
    const [tid, , list] = line.split('~')
    return { team: meta(tid, tid === me), players: list.split(',').map((y: string) => ({ y: y.replace('i', ''), il: y.endsWith('i') })).filter((x: any) => byY.has(x.y)).map((x: any) => ypl(byY.get(x.y)!, x.il ? 'IL' : 'BN', x.il ? 'O' : null)) }
  })
  const side = (t: TeamMeta) => ({ ...t, box: emptyBox(), points: 0, projected: null, games: null })
  const f1 = fixtures[0]
  const scoreboard: NbaMatchup[] = f1.pairs.map(([a, b]) => ({ week: 1, start: f1.start, end: f1.end, status: 'preevent', playoffs: false, consolation: false, winnerTeamId: null, sides: [side(rosters.find((r: any) => r.team.id === a)!.team), side(rosters.find((r: any) => r.team.id === b)!.team)], leaders: {} }))
  const snap: Snapshot = {
    at: Date.parse(today + 'T16:00:00Z'), settings: { maxAdds: null, maxWeeklyAdds: base.adds.perWeek, tradeEnd: null, playoffStartWeek: playoffStart, playoffTeams: 6, waiverType: 'R', waiverDays: 2, faab: false, scoringType: 'head' },
    weeks: fixtures.map((f) => [f.week, f.start, f.end] as YahooWeek), rosters, mineToday: null, scoreboard, past: {}, standings: [], waivers: [], transactions: [], fixtures,
  }
  const league = { ...base, myTeamId: me, playoffWeeks: [playoffStart, playoffStart + 1, playoffStart + 2] }
  const w = world(today)
  const ctx = new Context(league, w)
  const myIds = rosterIds(ctx, rosters.find((r: any) => r.team.id === me)!.players)
  return { league, snap, w, ctx, myIds }
}

const harkerLeague: SeasonLeague & { myTeamId: string } = {
  ...harker, id: 'nba-harker', teams: 12, roster: { PG: 1, SG: 1, G: 1, SF: 1, PF: 1, F: 1, C: 1, Util: 2, BN: 2, IL: 2 }, myTeamId: '3',
}

test('Harker on 2026-10-19: no stream drops a starter’s load (the plan streamed Kuminga for Jalen Green)', () => {
  const { league, snap, w: w0, ctx } = realLeague('2026-10-19-harker', harkerLeague, '3', 20)
  // Live, with Sleeper's lines, Kuminga was a twentieth of a win behind Green over the season; here he is made that
  // close (his line up a tenth), so only the starter's-load rule can keep Green.
  const up = 1.1
  const w = { ...w0, players: w0.players.map((p) => p.name !== 'Jonathan Kuminga' ? p : { ...p, projection: { ...p.projection!, perGame: Object.fromEntries(Object.entries(p.projection!.perGame).map(([k, x]) => [k, k === 'min' ? x : (x as number) * up])) as any } }) }
  const v = buildSeasonView(league, snap, w)
  for (const p of v.pickups.filter((x) => x.kind === 'stream')) {
    assert.ok((ctx.byId.get(p.drop!)?.projection?.perGame.min ?? 0) < STREAM_KEEP_MIN, `${p.name} streamed for ${p.dropName}`)
  }
  assert.ok(!v.pickups.some((p) => p.kind === 'stream' && p.dropName === 'Jalen Green'))
})

const publicLeague: SeasonLeague & { myTeamId: string } = {
  ...hoops, id: 'nba-public', roster: { PG: 1, SG: 1, G: 1, SF: 1, PF: 1, F: 1, C: 2, Util: 2, BN: 3, IL: 3 }, adds: { perWeek: 4, season: null }, myTeamId: '2',
}

for (const [label, dir, base, me, playoffStart] of [['Hoops', '2026-10-19-hoops', { ...hoops, id: 'nba-hoops' }, '4', 18], ['Public', '2026-10-19-public', publicLeague, '2', 20]] as const) {
  test(`${label} on 2026-10-19: drops are the five the season misses least, and no stream costs the season more than the cap`, () => {
    const { league, snap, w, ctx, myIds } = realLeague(dir, base, me, playoffStart)
    const v = buildSeasonView(league, snap, w)
    const all = winsByHand(league, snap, w, myIds)
    const fewest = new Set(myIds.map((x) => ({ id: x.id, missed: all - winsByHand(league, snap, w, myIds.filter((y) => y.id !== x.id)) })).sort((a, b) => a.missed - b.missed).slice(0, 5).map((x) => x.id))
    for (const p of v.pickups) for (const d of [p.drop, ...p.alternatives.map((a) => a.drop)]) if (d) assert.ok(fewest.has(d), `${ctx.byId.get(d)?.name ?? d} is not among the five least missed`)
    for (const p of v.pickups.filter((x) => x.kind === 'stream')) assert.ok(p.seasonWins! > -STREAM_SEASON_COST, `${p.name} for ${p.dropName}: ${p.seasonWins}`)
    if (label === 'Hoops') assert.ok(!v.pickups.some((p) => p.kind === 'stream' && p.dropName === 'Aaron Nesmith'), 'the season pickup is not streamed away')
    checkPairs(v.pairs, league, snap, w, myIds, all, ctx)
    if (label === 'Public') assert.ok(v.pairs.length > 0, 'the public league’s best is two moves')
    // Public punts FG% and REB: by per-game value Siakam and Mikal Bridges were among the five weakest and VanVleet and
    // Herro were not; in matchups won it is the other way round, and the moves for VanVleet and Herro are the ones offered.
    if (label === 'Public') assert.ok(v.pickups.some((p) => [p.dropName, ...p.alternatives.map((a) => a.dropName)].some((n) => n === 'Fred VanVleet' || n === 'Tyler Herro')), 'VanVleet or Herro weighed as a drop')
  })
}

test("an absent player's minutes go to his healthy teammates, his position first, until he is back", () => {
  const today = '2026-10-19'
  const aj = players.find((p) => p.name === 'AJ Dybantsa')!
  const ky = players.find((p) => p.name === 'Kyshawn George')!
  const w = { ...world(today), returns: new Map([[aj.id, '2026-11-01']]) }
  const ctx = new Context(hoops, w)
  const out = '2026-10-25', back = '2026-11-12'
  const games = schedule.filter((g) => g.home === 'WAS' || g.away === 'WAS').length
  const freed = aj.projection!.perGame.min * Math.min(1, aj.projection!.gp / games)
  const mates = players.filter((p) => p.team === 'WAS' && p.id !== aj.id && p.projection)
  const given = mates.reduce((s, p) => s + ctx.minutesFrom(p.id, out), 0)
  // All of them, but for what would take someone past 36.
  assert.ok(given <= freed + 1e-9 && given > 0.95 * freed, `${given.toFixed(2)} of ${freed.toFixed(2)} minutes given out`)
  for (const p of mates) assert.ok(p.projection!.perGame.min + ctx.minutesFrom(p.id, out) <= 36 + 1e-9 || ctx.minutesFrom(p.id, out) === 0, `${p.name} past 36`)
  assert.equal(ctx.minutesFrom(aj.id, out), 0, 'not to himself')
  // Per minute he already plays, a teammate at AJ's position gains three times what one at none of them does.
  const group = (p: NbaPlayer) => p.positions.map((x) => (x === 'PG' || x === 'SG' ? 'G' : x === 'SF' || x === 'PF' ? 'F' : 'C'))
  const shares = (p: NbaPlayer) => group(p).some((g) => group(aj).includes(g))
  const rate = (p: NbaPlayer) => ctx.minutesFrom(p.id, out) / p.projection!.perGame.min
  const uncapped = mates.filter((p) => p.projection!.perGame.min >= 12 && p.projection!.perGame.min + ctx.minutesFrom(p.id, out) < 36 - 1e-6)
  const same = uncapped.find(shares), other = uncapped.find((p) => !shares(p))
  assert.ok(same && other, 'one of each to compare')
  assert.ok(Math.abs(rate(same!) / rate(other!) - 3) < 1e-6, `${same!.name} ${rate(same!).toFixed(3)} vs ${other!.name} ${rate(other!).toFixed(3)}`)
  assert.ok(ctx.minutesFrom(ky.id, out) > 1, `Kyshawn George picks up ${ctx.minutesFrom(ky.id, out).toFixed(1)}`)
  for (const p of mates.filter((x) => x.projection!.perGame.min < 12)) assert.equal(ctx.minutesFrom(p.id, out), 0, `${p.name} is outside the rotation`)
  const f = (ky.projection!.perGame.min + ctx.minutesFrom(ky.id, out)) / ky.projection!.perGame.min
  assert.ok(Math.abs(ctx.outlook(ky.id, out)!.box.pts - ky.projection!.perGame.pts * f) < 1e-9, 'his line follows the minutes')
  assert.equal(ctx.minutesFrom(ky.id, back), 0, 'nothing once AJ is back')
  // A healthy Washington moves nobody.
  assert.equal(new Context(hoops, world(today)).minutesFrom(ky.id, out), 0)
  // Where Sleeper has a line for the date, it counts half, his own line (with the minutes) the other half.
  const line = { box: { ...emptyBox(), pts: 9 }, min: 25 }
  const own = ctx.outlook(ky.id, out)!.box.pts
  const withLine = new Context(hoops, { ...w, dayProj: new Map([[`${ky.id}|${out}`, line]]) })
  assert.ok(Math.abs(withLine.outlook(ky.id, out)!.box.pts - (0.5 * 9 + 0.5 * own)) < 1e-9)
  assert.equal(withLine.outlook(ky.id, back)!.box.pts, ky.projection!.perGame.pts, 'a date Sleeper has no line for is his own')
  // Sleeper alone, the way it was.
  assert.equal(new Context(hoops, { ...w, sleeperWeight: 1, dayProj: new Map([[`${ky.id}|${out}`, line]]) }).outlook(ky.id, out)!.box.pts, 9)
})

test('pickup alerts: the best season move, the best pair and the best stream, each once, named by its players', () => {
  const { league, snap, w } = realLeague('2026-10-19-public', publicLeague, '2', 20)
  const v = buildSeasonView(league, snap, w)
  const a = pickupAlerts(v, '/nba/league/nba-public')
  const season = a.find((x) => x.rule === 'nba-pickup')!
  const top = v.pickups.filter((p) => p.kind !== 'stream' && p.drop).sort((x, y) => y.seasonWins! - x.seasonWins!)[0]
  assert.ok(top.seasonWins! >= NOTIFY_WINS)
  assert.equal(season.id, `nba-pickup:nba-public:${top.add}:${top.drop}`, 'the best one, named by who is added and dropped')
  assert.ok(season.consequence < 70, 'under a lineup move')
  const pair = a.find((x) => x.rule === 'nba-pair')!
  assert.ok(pair && v.pairs[0].seasonWins >= NOTIFY_PAIR_WINS)
  assert.ok(pair.headline.includes(v.pairs[0].seasonWins.toFixed(2)))
  // The same screen again says the same thing, so it is sent once.
  assert.deepEqual(pickupAlerts(buildSeasonView(league, snap, w), '/nba/league/nba-public').map((x) => x.id), a.map((x) => x.id))
  // Nothing worth a quarter of a win: nothing sent.
  const quiet = { ...v, pickups: v.pickups.map((p) => ({ ...p, seasonWins: 0.2 })), pairs: [] }
  assert.deepEqual(pickupAlerts(quiet, '/x').filter((x) => x.rule !== 'nba-stream'), [])
  // A stream that moves the week by ten points, with adds to spend; none with no adds left.
  const s = { ...v, week: { ...v.week!, week: 1, end: '2026-10-25' }, budget: { ...v.budget!, forStreams: 2 }, pickups: [{ ...v.pickups[0], kind: 'stream' as const, winBefore: 0.45, winAfter: 0.58, startsThisWeek: 3, seasonWins: -0.05 }], pairs: [] }
  const st = pickupAlerts(s, '/x').find((x) => x.rule === 'nba-stream')!
  assert.equal(st.id, `nba-stream:nba-public:1:${v.pickups[0].add}`)
  assert.ok(st.deadline! > Date.parse('2026-10-25T12:00:00Z'), 'it lasts the week')
  assert.equal(pickupAlerts({ ...s, budget: { ...s.budget, forStreams: 0 } }, '/x').filter((x) => x.rule === 'nba-stream').length, 0)
})

test('the week so far: lines in an active spot count, bench lines do not, each with his projection; today is the freshest read', () => {
  const today = '2026-11-18'
  const ctx = new Context(hoops, world(today))
  const [a, b] = players.filter((p) => p.yahoo && p.projection && p.team).slice(0, 2)
  const line = (pts: number) => ({ ...emptyBox(), fgm: 4, fga: 9, ftm: 2, fta: 2, tpm: 1, pts, reb: 5, ast: 3, stl: 1, blk: 0, to: 2 })
  const day = (date: string, rows: [NbaPlayer, string, number | null][]): RosterDay => ({ team: meta('4', true), date, players: rows.map(([p, slot, pts]) => ({ ...ypl(p, slot), box: pts == null ? null : line(pts) })) })
  const days = {
    '2026-11-16': day('2026-11-16', [[a, 'PG', 20], [b, 'BN', 15]]),
    '2026-11-17': day('2026-11-17', [[a, 'PG', null], [b, 'Util', 12]]),
    '2026-11-18': day('2026-11-18', [[a, 'PG', 3], [b, 'Util', null]]),
    '2026-11-19': day('2026-11-19', [[a, 'PG', 99], [b, 'Util', 99]]),
  }
  const fresher = day('2026-11-18', [[a, 'PG', 25], [b, 'Util', null]])
  const rows = soFarOf(ctx, days, fresher, today)
  const ra = rows.find((r) => r.id === a.id)!, rb = rows.find((r) => r.id === b.id)!
  assert.deepEqual([ra.played, ra.started, ra.box.pts], [2, 2, 45], 'two games counted; today is the fresher read; tomorrow is not yet')
  assert.deepEqual([rb.played, rb.started, rb.box.pts, rb.bench.pts], [2, 1, 12, 15], 'his bench game did not count')
  const proj = (p: NbaPlayer, d: string) => ctx.outlook(p.id, d)!.box.pts
  assert.ok(Math.abs(ra.proj.pts - (proj(a, '2026-11-16') + proj(a, '2026-11-18'))) < 1e-9, 'his projection for the games that counted')
  assert.ok(Math.abs(rb.proj.pts - proj(b, '2026-11-17')) < 1e-9, 'not for the one on the bench')
})

test('points: the players this week add up to the projected week (their starts as the projection seats them)', () => {
  const today = '2026-11-18'
  const { snap } = snapshotFor(harker, today)
  const v = buildSeasonView(harker, snap, world(today))
  const w = harker.points!
  const fp = (b: any) => Object.entries(w).reduce((s, [k, x]) => s + (x ?? 0) * (b[k] ?? 0), 0)
  const rest = v.week!.players.reduce((s, p) => s + fp(p.box), 0)
  assert.ok(Math.abs(v.week!.points!.mineNow + rest - v.week!.points!.mine) < 0.5, `${v.week!.points!.mineNow} + ${rest.toFixed(1)} vs ${v.week!.points!.mine.toFixed(1)}`)
})

test("the live scoreboard says when a game is on and over, not the tip time; each row gets its score and clock", () => {
  const today = '2026-11-18'
  const { snap } = snapshotFor(hoops, today)
  const rows = snap.mineToday!.players
  const mine = rows.map((y) => players.find((p) => p.yahoo?.yahooId === y.yahooId)!).filter(Boolean)
  const games = schedule.filter((g) => g.date === today)
  const withGame = mine.filter((p) => games.some((g) => g.home === p.team || g.away === p.team))
  assert.ok(withGame.length >= 2, 'two of mine play')
  const [a, b] = withGame
  const ga = games.find((g) => g.home === a.team || g.away === a.team)!, gb = games.find((g) => g.home === b.team || g.away === b.team)!
  // Before any tip by the clock (16:00Z), but the scoreboard has one game over and one in the 3rd.
  const w = { ...world(today), scores: [
    { home: ga.home, away: ga.away, homeScore: 101, awayScore: 99, state: 'post' as const, period: 4, clock: '0.0', detail: 'Final' },
    ...(gb === ga ? [] : [{ home: gb.home, away: gb.away, homeScore: 70, awayScore: 72, state: 'in' as const, period: 3, clock: '6:00', detail: '6:00 - 3rd' }]),
  ] }
  const v = buildSeasonView(hoops, snap, w)
  const ra = v.lineup!.rows.find((r) => r.id === a.id)!
  assert.deepEqual([ra.game!.started, ra.game!.final, ra.game!.status], [true, true, 'Final'])
  assert.deepEqual(ra.game!.score, a.team === ga.home ? { us: 101, them: 99 } : { us: 99, them: 101 })
  if (gb !== ga) {
    const rb = v.lineup!.rows.find((r) => r.id === b.id)!
    assert.deepEqual([rb.game!.started, rb.game!.final, rb.game!.status, rb.game!.played], [true, false, 'Q3 6:00', 0.625])
  }
  // Without the scoreboard, the tip time decides: nothing has tipped at 16:00Z.
  const plain = buildSeasonView(hoops, snap, world(today)).lineup!.rows.find((r) => r.id === a.id)!
  assert.deepEqual([plain.game!.started, plain.game!.score], [false, null])
})

test("tomorrow's lineup as set: a starter whose team is off while a bench player plays is a start lost, said a day ahead", () => {
  const today = '2026-11-18', tomorrow = '2026-11-19'
  const { snap } = snapshotFor(hoops, today)
  const plays = new Set(schedule.filter((g) => g.date === tomorrow).flatMap((g) => [g.home, g.away]))
  const day = snap.mineToday!.players
  const idleStarter = day.find((y) => y.slot !== 'BN' && !plays.has(y.team!))
  const benchPlaying = day.find((y) => y.slot === 'BN' && plays.has(y.team!))
  assert.ok(idleStarter && benchPlaying, 'the fixture has both tomorrow')
  snap.mineTomorrow = { ...snap.mineToday!, date: tomorrow }
  const v = buildSeasonView(hoops, snap, world(today))
  assert.equal(v.tomorrow!.date, tomorrow)
  const byId = (y: { yahooId: string }) => players.find((p) => p.yahoo?.yahooId === y.yahooId)!.id
  for (const m of v.tomorrow!.moves) assert.ok(plays.has(players.find((p) => p.id === m.start)!.team!), 'only a player who plays tomorrow is started')
  assert.ok(v.tomorrow!.lostStarts > 0)
  const idle = new Set(day.filter((y) => y.slot !== 'BN' && y.slot !== 'IL' && !plays.has(y.team!)).map(byId))
  assert.ok(v.tomorrow!.moves.some((m) => m.bench && idle.has(m.bench) && /no game tomorrow/.test(m.why)), 'a starter who is off tomorrow comes out, and says why')
  // Nothing to do tonight: the home tile says to set tomorrow's.
  const quiet = { ...v, lineup: { ...v.lineup!, moves: [] } }
  assert.equal(seasonTile(quiet, world(today).now).action, "Set tomorrow's lineup")
  // Read for another day (yesterday's read of "tomorrow"): not used.
  snap.mineTomorrow = { ...snap.mineToday!, date: today }
  assert.equal(buildSeasonView(hoops, snap, world(today)).tomorrow, null)
})

test("a move's confidence: the players in it re-scored under ten what-ifs, the rest as projected, worked out by hand", () => {
  const { league, snap, w, myIds } = realLeague('2026-10-19-public', publicLeague, '2', 20)
  const v = buildSeasonView(league, snap, w)
  const p = v.pickups.find((x) => x.kind !== 'stream' && x.drop && x.confidence)!
  assert.ok(p, 'a checked season move')
  const after = [...myIds.filter((x) => x.id !== p.drop), { id: p.add, eligible: [...players.find((x) => x.id === p.add)!.positions, 'Util'] }]
  const gains = Array.from({ length: WHATIFS }, (_, i) => {
    const wi = new Map([[p.add, whatifFor(p.add, i)], [p.drop!, whatifFor(p.drop!, i)]])
    return winsByHand(league, snap, w, after, wi) - winsByHand(league, snap, w, myIds, wi)
  })
  const sorted = [...gains].sort((a, b) => a - b)
  assert.equal(p.confidence!.holds, gains.filter((g) => g > 0).length)
  assert.ok(Math.abs(p.confidence!.low - sorted[1]) < 1e-6 && Math.abs(p.confidence!.high - sorted[WHATIFS - 2]) < 1e-6, `${p.confidence!.low} ${p.confidence!.high} vs ${sorted[1]} ${sorted[WHATIFS - 2]}`)
  assert.ok(p.confidence!.high > p.confidence!.low, 'the what-ifs move it')
  // The same move gets the same what-ifs every time.
  assert.deepEqual(buildSeasonView(league, snap, w).pickups.find((x) => x.add === p.add && x.drop === p.drop)!.confidence, p.confidence)
})

test('the Adds verdict: do this, worth a look, or nothing, by worth and by how sure; the home tile says the same', () => {
  const { league, snap, w } = realLeague('2026-10-19-public', publicLeague, '2', 20)
  const v = buildSeasonView(league, snap, w)
  assert.ok(v.verdict && v.verdict.level !== 'none', 'the public league has a move')
  const t = seasonTile({ ...v, lineup: v.lineup ? { ...v.lineup, moves: [] } : null, tomorrow: null }, w.now)
  assert.ok(t.why.startsWith(v.verdict!.headline), `${t.why} / ${v.verdict!.headline}`)
  // Made by hand: one season move, then its worth and its confidence moved across the bars.
  const one = v.pickups.find((x) => x.kind !== 'stream' && x.drop)!
  const at = (season: number, holds: number) => verdictOf({ ...v, pairs: [], addPlan: null, pickups: [{ ...one, seasonWins: season, confidence: { holds, of: 10, low: 0, high: season } }] })!
  assert.equal(at(DO.season, DO.holds).level, 'do')
  assert.equal(at(DO.season, DO.holds - 1).level, 'look', 'worth it but not sure enough: a look')
  assert.equal(at(LOOK.season, LOOK.holds).level, 'look')
  assert.equal(at(LOOK.season - 0.01, 10).level, 'none', 'sure but too small: nothing')
  assert.equal(at(DO.season, LOOK.holds - 1).level, 'none', 'big but unsure: nothing')
  assert.match(at(0.05, 4).reasons[0], new RegExp(`${one.name} for ${one.dropName}`), 'the nothing names the best on offer')
})

test("streams are shortlisted by games in my empty spots above a floor: a third game counts for more, never less", () => {
  const worth: Record<string, number> = { three: -4, two: -4, better: -1, none: 2 }
  const games: Record<string, number> = { three: 3, two: 2, better: 2, none: 0 }
  const order = shortlistForWeek(Object.keys(worth), (id) => worth[id], (id) => games[id], -6, 10)
  assert.ok(order.indexOf('three') < order.indexOf('two'), 'the same man with a third game ranks higher (value times games ranked him lower)')
  assert.equal(order.indexOf('better'), 0, '(−1 − −6) × 2 = 10 beats (−4 − −6) × 3 = 6')
  assert.ok(!order.includes('none'), 'no games in an empty spot: not a stream')
})

test("Hoops on 2026-10-21: Philadelphia's Thursday and Sunday, Hoops' emptiest nights, put Simons on the stream list", () => {
  const { league, snap, w } = realLeague('2026-10-21-hoops', { ...hoops, id: 'nba-hoops' }, '4', 18, '2026-10-21')
  const v = buildSeasonView(league, snap, w)
  const simons = players.find((p) => p.name === 'Anfernee Simons')!
  const s = v.pickups.find((p) => p.add === simons.id)
  assert.ok(s, `Simons offered; offered: ${v.pickups.map((p) => p.name).join(', ')}`)
  assert.deepEqual(s!.playDays.filter((d) => d.open).map((d) => d.date), ['2026-10-22', '2026-10-25'], 'his Thursday and Sunday go into empty spots')
})

test('when the verdict is a pair, the week plan leads with both moves at the verdict\'s time and repeats neither', () => {
  const { league, snap, w } = realLeague('2026-10-19-public', publicLeague, '2', 20)
  const v = buildSeasonView(league, snap, w)
  assert.equal(v.verdict!.kind, 'pair', 'the public league of 2026-10-19 calls for two moves')
  const pair = v.pairs[0]
  const steps = v.addPlan!.steps
  assert.deepEqual(steps.slice(0, 2).map((st) => [st.add, st.drop, st.when]), pair.moves.map((m) => [m.name, m.dropName, v.verdict!.when]))
  const names = new Set(pair.moves.flatMap((m) => [m.name, m.dropName]))
  assert.ok(steps.slice(2).every((st) => !names.has(st.add) && !(st.drop && names.has(st.drop))), 'nothing else adds or drops the same players')
})

test('a punted category moves no pickup over the season, and this week is still counted on all nine', () => {
  const { league, snap, w } = realLeague('2026-10-19-hoops', { ...hoops, id: 'nba-hoops' }, '4', 18)
  const punted = { ...league, punts: ['ast'] as Cat[] }
  const v = buildSeasonView(punted, snap, w)
  const p = v.pickups.find((x) => x.kind === 'upgrade')
  assert.ok(p, 'an upgrade to work with')
  // The same add with three times the assists: worth no more over the season to a team punting them.
  const more = { ...w, players: w.players.map((x) => x.id !== p.add ? x : { ...x, projection: { ...x.projection!, perGame: { ...x.projection!.perGame, ast: x.projection!.perGame.ast * 3 } } }) }
  const again = buildSeasonView(punted, snap, more).pickups.find((x) => x.add === p.add && x.drop === p.drop)
  assert.ok(again && Math.abs(again.seasonWins! - p.seasonWins!) < 1e-9, `${p.name}: ${p.seasonWins} then ${again?.seasonWins}`)
  // Not punting them, the assists count.
  const open = buildSeasonView(league, snap, more).pickups.find((x) => x.add === p.add && x.drop === p.drop)
  const before = buildSeasonView(league, snap, w).pickups.find((x) => x.add === p.add && x.drop === p.drop)
  assert.ok(open && before && open.seasonWins! > before.seasonWins! + 0.01, 'assists count when not punted')
  // This week's odds are the same either way.
  assert.equal(v.week?.odds?.win, buildSeasonView(league, snap, w).week?.odds?.win)
  assert.deepEqual(v.punts, ['ast'])
})

test('a player off IL goes back for the drop this week misses least among those nearly as good for the season, and Adds reads the week as it stands', () => {
  const { league: l0, snap, w: w0, myIds } = realLeague('2026-10-19-hoops', { ...hoops, id: 'nba-hoops' }, '4', 18, '2026-10-25')
  // Hoops' same-day adds: the last day of the week still takes one.
  const league = { ...l0, sameDayAdds: true }
  // A star from another roster, put on my IL listed questionable.
  const mine = new Set(snap.rosters.find((r) => r.team.id === '4')!.players.map((y) => y.yahooId))
  const idOfY = new Map(players.filter((p) => p.yahoo).map((p) => [p.yahoo!.yahooId, p.id]))
  const P = new Map(players.map((p) => [p.id, p]))
  const theirs = snap.rosters.filter((r) => r.team.id !== '4').flatMap((r) => r.players).map((y) => P.get(idOfY.get(y.yahooId) ?? ''))
  const playsLeft = (id: string) => w0.schedule.filter((g) => g.date >= w0.today && g.date <= '2026-10-25' && (g.home === P.get(id)!.team || g.away === P.get(id)!.team)).length
  // He plays today, so having him back moves the week.
  const free = theirs.filter((p): p is NbaPlayer => !!p?.projection && !!p.team && !p.injury && !mine.has(p.yahoo!.yahooId) && playsLeft(p.id) > 0).sort((a, b) => b.projection!.perGame.pts - a.projection!.perGame.pts)[0]
  const gtd = { ...snap, rosters: snap.rosters.map((r) => r.team.id === '4' ? { ...r, players: [...r.players, ypl(free, 'IL', 'GTD')] } : { ...r, players: r.players.filter((y) => y.yahooId !== free.yahoo!.yahooId) }) }
  const d0 = buildSeasonView(league, gtd, w0).ilBack.find((x) => x.id === free.id)!.drop!
  // The season's least-missed player is done for the week; another, still to play, is given his line a shade weaker,
  // so the season would sooner drop him: alike for the season, apart for the week. Of those still to play, the one
  // whose season then comes nearest the first's.
  const line = (f: number) => { const pr = P.get(d0)!.projection!; return { ...pr, perGame: Object.fromEntries(Object.entries(pr.perGame).map(([k, x]) => [k, k === 'min' ? x : (x as number) * f])) as typeof pr.perGame } }
  assert.equal(playsLeft(d0), 0, 'the season\'s drop is done for the week')
  const done = d0
  const him0 = { id: free.id, eligible: [...free.positions, 'Util'] }
  const as = (id: string, f: number) => ({ ...w0, players: w0.players.map((p) => p.id === id ? { ...p, projection: line(f) } : p) })
  const gainOf = (wx: World, d: string) => winsByHand(league, gtd, wx, [...myIds.filter((x) => x.id !== d), him0]) - winsByHand(league, gtd, wx, myIds)
  const plays = myIds.map((x) => x.id).filter((id) => playsLeft(id) > 0)
    .map((id) => { const wx = as(id, 0.97); const g = gainOf(wx, id) - gainOf(wx, d0); return { id, g } }).filter((x) => x.g > 0 && x.g < IL_WEEK_SLACK).sort((a, b) => a.g - b.g)[0]?.id
  assert.ok(plays, 'a player still to play, a little more missable for the season')
  const w = as(plays, 0.97)
  const v = buildSeasonView(league, gtd, w)
  const back = v.ilBack.find((x) => x.id === free.id)!
  assert.ok(back?.ready && back.drop && back.drop !== free.id, `${free.name} comes back for someone`)
  const him = { id: free.id, eligible: [...free.positions, 'Util'] }
  const now = winsByHand(league, gtd, w, myIds)
  const seasonOf = new Map(myIds.map((d) => [d.id, winsByHand(league, gtd, w, [...myIds.filter((x) => x.id !== d.id), him]) - now]))
  const top = Math.max(...seasonOf.values())
  assert.ok(Math.abs(back.seasonWins! - seasonOf.get(back.drop)!) < 1e-9)
  assert.ok(back.seasonWins! >= top - IL_WEEK_SLACK - 1e-9, 'within the slack of the best')
  // The week as Today reads it, with him on the bench in the dropped player's place.
  const weekWith = (d: string) => buildSeasonView(league, { ...gtd, rosters: gtd.rosters.map((r) => r.team.id !== '4' ? r : { ...r, players: r.players.filter((y) => y.yahooId !== free.yahoo!.yahooId && idOfY.get(y.yahooId) !== d).concat([ypl(free, 'BN', 'GTD')]) }) }, w).week!.odds!.win
  const near = myIds.filter((d) => seasonOf.get(d.id)! >= top - IL_WEEK_SLACK)
  const weeks = new Map(near.map((d) => [d.id, weekWith(d.id)]))
  assert.ok(new Set([...weeks.values()].map((x) => x.toFixed(4))).size > 1, `the fixture offers a choice: ${[...weeks].join(' ')}`)
  for (const [d, wk] of weeks) assert.ok(wk <= weeks.get(back.drop)! + 1e-9, `dropping ${d} costs this week less`)
  assert.equal(back.drop, done, 'the one done for the week goes, not the season\'s least-missed who still plays')
  assert.ok(Math.abs(back.weekBefore! - v.week!.odds!.win) < 1e-9, 'the week before is the week as it stands')
  assert.ok(Math.abs(back.weekAfter! - weeks.get(back.drop)!) < 1e-9, 'the week after, with him in')
  // Every week number on Adds starts from the week as it stands, as on Today.
  assert.ok(v.pickups.length > 0, 'moves to read')
  for (const p of v.pickups) assert.ok(Math.abs(p.winBefore - v.week!.odds!.win) < 1e-9, `${p.name}: ${p.winBefore}`)
  assert.ok(v.weekPlan && Math.abs(v.weekPlan.winBefore - v.week!.odds!.win) < 1e-9, `plan ${v.weekPlan?.winBefore} ${v.weekPlan?.winAfter} ${v.weekPlan?.moves.length} week ${v.week!.odds!.win}`)
  if (v.weekPlan.moves.length) assert.deepEqual(v.weekPlan.activations.map((x) => [x.id, x.drop]), [[free.id, back.drop]])
})

test('a player on IL who is no longer out comes off it first, for the one the season misses least, and the adds assume it', () => {
  const { league, snap, w, myIds } = realLeague('2026-10-19-hoops', { ...hoops, id: 'nba-hoops' }, '4', 18)
  const rostered = new Set(snap.rosters.flatMap((r) => r.players.map((y) => y.yahooId)))
  // A good free agent, put on my IL listed questionable: he cannot play from there.
  const free = players.filter((p) => p.yahoo && p.projection && p.team && !p.injury && !rostered.has(p.yahoo.yahooId)).sort((a, b) => b.projection!.perGame.pts * (b.projection!.gp ?? 0) - a.projection!.perGame.pts * (a.projection!.gp ?? 0))[0]
  const withIl = (status: string) => ({ ...snap, rosters: snap.rosters.map((r) => r.team.id !== '4' ? r : { ...r, players: [...r.players, ypl(free, 'IL', status)] }) })
  const v = buildSeasonView(league, withIl('GTD'), w)
  const back = v.ilBack.find((x) => x.id === free.id)
  assert.ok(back?.ready, `${free.name} comes off IL first`)
  assert.ok(back.drop && back.drop !== free.id, `${free.name} is worth a roster spot`)
  // Worth what the season says, by hand, over the roster as it is; and no other drop is worth more.
  const him = { id: free.id, eligible: [...free.positions, 'Util'] }
  const gtd = withIl('GTD')
  const now = winsByHand(league, gtd, w, myIds)
  const swap = (d: string) => winsByHand(league, gtd, w, [...myIds.filter((x) => x.id !== d), him]) - now
  assert.ok(Math.abs(back.seasonWins! - swap(back.drop)) < 1e-9)
  // The adds come after: none drops the player already gone for him.
  for (const p of v.pickups) assert.notEqual(p.drop, back.drop, `${p.name} drops ${p.dropName}, already gone`)
  // Still out, due back this week: named, and the adds are what they were without him.
  const due = { ...w, returns: new Map([[free.id, '2026-10-25']]) }
  const out = buildSeasonView(league, withIl('O'), due)
  assert.deepEqual(out.ilBack.map((x) => [x.name, x.ready, x.returns]), [[free.name, false, '2026-10-25']])
  assert.deepEqual(out.pickups.map((p) => [p.add, p.drop]), buildSeasonView(league, snap, due).pickups.map((p) => [p.add, p.drop]))
})

for (const [label, dir, base, me, playoffStart] of [['Public', '2026-10-19-public', publicLeague, '2', 20], ['Harker', '2026-10-19-harker', harkerLeague, '3', 20]] as const) {
  test(`${label} on 2026-10-19: this week's verdict is the best chance by Sunday, each move inside the season cap`, () => {
    const { league, snap, w } = realLeague(dir, base, me, playoffStart)
    const v = buildSeasonView(league, snap, w)
    const p = v.weekPlan!
    assert.ok(p, 'a week plan')
    assert.ok(p.moves.length > 0, 'week 1 has a move worth making')
    // It starts from the roster as it stands: the Week tab's chance, to the digit.
    assert.ok(Math.abs(p.winBefore - (v.week!.odds?.win ?? v.week!.points!.win)) < 1e-9, `plan ${p.winBefore}, week ${v.week!.odds?.win ?? v.week!.points!.win}`)
    // No single move the screen lists gives the week a better chance than the plan's first.
    for (const x of v.pickups) assert.ok(p.moves[0].winAfter >= x.winAfter - 1e-9, `${x.name} for ${x.dropName}: ${x.winAfter} beats the plan's first, ${p.moves[0].winAfter}`)
    // Nor does any free agent at all, for any of the five drops the season misses least, inside the season cap.
    const ctx = new Context(league, w)
    for (const r of snap.rosters) for (const y of r.players) { const id = ctx.resolve(y); if (id) ctx.setStatus(id, y.status) }
    const seats = startingSeats(league.roster)
    const m = snap.scoreboard.find((x) => x.sides.some((sd) => sd.id === me))!
    const mine = m.sides.find((sd) => sd.id === me)!, theirs = m.sides.find((sd) => sd.id !== me)!
    const allDays = daysFrom(m.start!, m.end!, w.today), tomorrow = addDays(w.today, 1)
    const opp = sideOutlook(ctx, theirs, rosterIds(ctx, snap.rosters.find((r) => r.team.id === theirs.id)!.players), seats, allDays).side
    const myIds = rosterIds(ctx, snap.rosters.find((r) => r.team.id === me)!.players)
    const all = winsByHand(league, snap, w, myIds)
    const five = myIds.map((x) => ({ x, missed: all - winsByHand(league, snap, w, myIds.filter((y) => y.id !== x.id)) })).sort((a, b) => a.missed - b.missed).slice(0, 5).map((d) => d.x)
    const rostered = new Set(snap.rosters.flatMap((r) => r.players.map((y) => ctx.resolve(y))))
    const men = (drop: string, add: NbaPlayer) => [...myIds.map((x) => ({ ...x, from: allDays[0], until: x.id === drop ? tomorrow : null })), { id: add.id, eligible: add.positions, from: tomorrow, until: null }]
    for (const fa of w.players.filter((x) => x.projection && x.team && !rostered.has(x.id))) {
      for (const d of five) {
        const win = scoreWeek(ctx, mine, opp, theirs, seats, allDays, men(d.id, fa)).win
        if (win <= p.moves[0].winAfter + 1e-9) continue
        const cost = winsByHand(league, snap, w, [...myIds.filter((y) => y.id !== d.id), { id: fa.id, eligible: fa.positions }]) - all
        assert.ok(cost < -WEEK_SEASON_COST, `${fa.name} for ${ctx.byId.get(d.id)?.name}: week ${win} beats the plan's ${p.moves[0].winAfter}, season ${cost}`)
      }
    }
    // Each move raises the week, and none costs the season more than the cap.
    let prevWin = p.winBefore, prevSeason = 0
    for (const m of p.moves) {
      assert.ok(m.winAfter > prevWin, `${m.name} raises the week`)
      assert.ok(m.seasonWins! - prevSeason >= -WEEK_SEASON_COST - 1e-9, `${m.name}: ${m.seasonWins! - prevSeason}`)
      prevWin = m.winAfter; prevSeason = m.seasonWins!
    }
    // A player added in the plan and then dropped goes only after his last game of the week.
    for (const m of p.moves) {
      const earlier = p.moves.find((x) => x.add === m.drop)
      if (!earlier) continue
      const team = w.players.find((x) => x.id === earlier.add)!.team
      const last = [...daysFrom(snap.weeks[0][1], snap.weeks[0][2], w.today)].reverse().find((d) => schedule.some((g) => g.date === d && (g.home === team || g.away === team)))!
      assert.ok(m.from > last, `${earlier.name} dropped on ${m.from}, his last game ${last}`)
    }
    assert.equal(v.weekVerdict!.winAfter, p.winAfter)
    assert.equal(v.weekVerdict!.aligned, v.weekVerdict!.moves.some((m) => v.verdict!.moves.some((s) => s.add === m.add)))
  })
}

test('Harker on 2026-10-22: a stream is rolled into one who plays later, dropped only after his last game', () => {
  const { league, snap, w } = realLeague('2026-10-23-harker', { ...harkerLeague, teams: 12 }, '3', 20, '2026-10-22')
  const p = buildSeasonView(league, snap, w).weekPlan!
  const rolled = p.moves.find((m) => p.moves.some((x) => x.add === m.drop))
  assert.ok(rolled, `a rolled stream; the plan: ${p.moves.map((m) => `${m.name} for ${m.dropName} from ${m.from}`).join(', ')}`)
  const first = p.moves.find((x) => x.add === rolled.drop)!
  const team = w.players.find((x) => x.id === first.add)!.team
  const last = schedule.filter((g) => g.date >= first.from && g.date <= '2026-10-25' && (g.home === team || g.away === team)).map((g) => g.date).sort().at(-1)!
  assert.equal(rolled.from, addDays(last, 1), `${first.name} plays through ${last}`)
  assert.ok(rolled.winAfter > first.winAfter, 'the roll adds to the week')
})

test('an out player with an IL seat open makes room by going to IL, and the week starts from the roster as it stands', () => {
  const { league, snap: s0, w } = realLeague('2026-10-19-hoops', { ...hoops, id: 'nba-hoops' }, '4', 18)
  // My best scorer listed out: Yahoo lets him go to IL, kept, instead of being dropped.
  const mine = s0.rosters.find((r) => r.team.id === '4')!
  const star = mine.players.filter((y) => y.slot !== 'IL').map((y) => ({ y, p: players.find((x) => x.yahoo?.yahooId === y.yahooId)! })).sort((a, b) => b.p.projection!.perGame.pts - a.p.projection!.perGame.pts)[0]
  const snap = { ...s0, rosters: s0.rosters.map((r) => r.team.id !== '4' ? r : { ...r, players: r.players.map((y) => y.yahooId === star.y.yahooId ? { ...y, status: 'O' } : y) }) }
  // Out past this week: he cannot help it, so his spot is worth more to a pickup, and IL keeps him for after.
  const v = buildSeasonView(league, snap, { ...w, returns: new Map([[star.p.id, '2026-11-02']]) })
  const p = v.weekPlan!
  assert.ok(Math.abs(p.winBefore - v.week!.odds!.win) < 1e-9, `plan starts at ${p.winBefore}, the week at ${v.week!.odds!.win}`)
  for (const m of p.moves) if (m.drop === star.p.id) assert.ok(m.toIl, `${star.p.name} is moved to IL, not dropped`)
  assert.ok(p.moves.some((m) => m.toIl && m.drop === star.p.id), `${star.p.name}'s spot is used: ${p.moves.map((m) => `${m.name} for ${m.dropName}${m.toIl ? ' (IL)' : ''}`).join(', ')}`)
})

for (const [label, dir, base, me, playoffStart] of [['Public', '2026-10-19-public', publicLeague, '2', 20], ['Harker', '2026-10-19-harker', harkerLeague, '3', 20]] as const) {
  test(`${label}: a player you keep is never the drop, this week's or the season's`, () => {
    const { league, snap, w } = realLeague(dir, base, me, playoffStart)
    const v0 = buildSeasonView(league, snap, w)
    // The players the screen would drop, all kept.
    const dropped = new Set([...v0.pickups.flatMap((p) => [p.drop, ...p.alternatives.map((a) => a.drop)]), ...v0.pairs.flatMap((p) => p.moves.map((m) => m.drop)), ...(v0.weekPlan?.moves ?? []).map((m) => m.drop)].filter((x): x is string => !!x))
    // Only players on my roster now: a stream added and rolled within the plan is no one's to keep.
    const mine = new Set(rosterIds(new Context(league, w), snap.rosters.find((r) => r.team.id === me)!.players).map((x) => x.id))
    for (const d of [...dropped]) if (!mine.has(d)) dropped.delete(d)
    assert.ok(dropped.size > 0, 'some drops to keep')
    const v = buildSeasonView({ ...league, keep: [...dropped] }, snap, w)
    const now = [...v.pickups.flatMap((p) => [p.drop, ...p.alternatives.map((a) => a.drop)]), ...v.pairs.flatMap((p) => p.moves.map((m) => m.drop)), ...(v.weekPlan?.moves ?? []).filter((m) => !m.toIl).map((m) => m.drop)]
    for (const d of now) if (d) assert.ok(!dropped.has(d), `${d} is kept but offered as a drop`)
    assert.deepEqual(v.keep, [...dropped])
  })

  test(`${label}: a star (drafted in the first 65% of the league's draft) is never offered as a drop`, () => {
    const { league, snap, w } = realLeague(dir, base, me, playoffStart)
    const v = buildSeasonView(league, snap, w)
    const star = (id: string | null) => { const adp = w.players.find((x) => x.id === id)?.yahoo?.adp; return adp != null && adp <= starLine(league) }
    const mine = rosterIds(new Context(league, w), snap.rosters.find((r) => r.team.id === me)!.players)
    assert.ok(mine.some((x) => star(x.id)), 'the roster has stars to protect')
    const drops = [...v.pickups.flatMap((p) => [p.drop, ...p.alternatives.map((a) => a.drop)]), ...v.pairs.flatMap((p) => p.moves.map((m) => m.drop)), ...(v.weekPlan?.moves ?? []).filter((m) => !m.toIl).map((m) => m.drop)]
    for (const d of drops) assert.ok(!star(d), `${w.players.find((x) => x.id === d)?.name} is a star, offered as a drop`)
  })
}

test('Harker with a spot open: the season verdict takes the best add into it', () => {
  const { league, snap: s0, w } = realLeague('2026-10-19-harker', harkerLeague, '3', 20)
  // An empty roster spot: my weakest player gone, nobody in his place.
  const mine = s0.rosters.find((r) => r.team.id === '3')!
  const weakest = mine.players.filter((y) => y.slot !== 'IL').map((y) => ({ y, p: players.find((x) => x.yahoo?.yahooId === y.yahooId)! })).sort((a, b) => a.p.projection!.perGame.pts - b.p.projection!.perGame.pts)[0]
  const snap = { ...s0, rosters: s0.rosters.map((r) => r.team.id !== '3' ? r : { ...r, players: r.players.filter((y) => y.yahooId !== weakest.y.yahooId) }) }
  const v = buildSeasonView(league, snap, w)
  const open = v.pickups.filter((p) => p.kind === 'upgrade' && !p.drop)
  assert.ok(open.length > 0, 'adds into the open spot are offered')
  assert.notEqual(v.verdict!.level, 'none', `the verdict: ${v.verdict!.headline}`)
  const best = [...v.pickups.filter((p) => p.kind !== 'stream')].sort((a, b) => (b.seasonWins ?? 0) - (a.seasonWins ?? 0))[0]
  if (!best.drop) assert.match(v.verdict!.headline, /into your open spot/)
})

test('Harker with IL full and a star out: drop the IL player due back last, move the star there, add the best', () => {
  const { league, snap: s0, w: w0 } = realLeague('2026-10-19-harker', harkerLeague, '3', 20)
  const mine = s0.rosters.find((r) => r.team.id === '3')!
  const il = mine.players.filter((y) => y.slot === 'IL').map((y) => players.find((x) => x.yahoo?.yahooId === y.yahooId)!)
  assert.equal(il.length, 2, 'IL full')
  const star = mine.players.filter((y) => y.slot !== 'IL').map((y) => players.find((x) => x.yahoo?.yahooId === y.yahooId)!).sort((a, b) => b.projection!.perGame.pts - a.projection!.perGame.pts)[0]
  // One on IL back in two weeks, one in three months; the star out for five weeks.
  const w = { ...w0, returns: new Map([[il[0].id, '2026-11-02'], [il[1].id, '2027-01-20'], [star.id, '2026-11-23']]) }
  const snap = { ...s0, rosters: s0.rosters.map((r) => r.team.id !== '3' ? r : { ...r, players: r.players.map((y) => y.yahooId === star.yahoo!.yahooId ? { ...y, status: 'O' } : y) }) }
  const v = buildSeasonView(league, snap, w)
  const sw = v.ilSwap!
  assert.ok(sw, 'an IL swap')
  assert.equal(sw.toIl, star.id)
  // Each option, by hand: the roster with the star on IL, the IL player gone, the add in; every IL player back on his date.
  const ctx = new Context(league, w)
  const myIds = rosterIds(ctx, snap.rosters.find((r) => r.team.id === '3')!.players)
  const ilIds = il.map((p) => ({ id: p.id, eligible: [...p.positions, 'Util'] }))
  const now = winsByHand(league, snap, w, [...myIds, ...ilIds])
  for (const o of sw.options) {
    const add = w.players.find((x) => x.id === o.add)!
    const after = winsByHand(league, snap, w, [...myIds.filter((x) => x.id !== star.id), { id: add.id, eligible: add.positions }, ...ilIds.filter((x) => x.id !== o.drop), { id: star.id, eligible: star.positions }])
    assert.ok(Math.abs(o.seasonWins - (after - now)) < 1e-6, `${o.dropName}: ${o.seasonWins} vs ${after - now} by hand`)
  }
  assert.ok(sw.options.every((o) => o.seasonWins <= sw.seasonWins + 1e-12), 'the best option leads')
  if (sw.seasonWins >= 0.25) assert.match(v.verdict!.headline, new RegExp(`^Drop ${sw.dropName} from IL, move ${star.name} to IL`))
})

test('a status change reaches his teammates\' outlooks, and only theirs', () => {
  const { league, w } = realLeague('2026-10-19-hoops', { ...hoops, id: 'nba-hoops' }, '4', 18)
  const ctx = new Context(league, w)
  // Tomorrow: an out player is expected to miss it (ten days on, the app has him likely back).
  const day = addDays(w.today, 1)
  // A rotation player and a teammate of his, and someone on another team.
  const star = w.players.filter((p) => p.team && p.projection && p.projection.perGame.min >= 30).sort((a, b) => b.projection!.perGame.min - a.projection!.perGame.min)[0]
  const mate = w.players.find((p) => p.team === star.team && p.id !== star.id && (p.projection?.perGame.min ?? 0) >= 15)!
  const other = w.players.find((p) => p.team && p.team !== star.team && (p.projection?.perGame.min ?? 0) >= 15)!
  ctx.setStatus(star.id, null)
  const before = { mate: ctx.outlook(mate.id, day)!.box.pts, other: ctx.outlook(other.id, day)!.box.pts, star: ctx.outlook(star.id, day)!.play }
  ctx.setStatus(star.id, 'O')
  assert.ok(ctx.outlook(mate.id, day)!.box.pts > before.mate, `${mate.name} picks up ${star.name}'s minutes`)
  assert.ok(ctx.outlook(star.id, day)!.play < before.star, `${star.name} is less likely to play`)
  assert.equal(ctx.outlook(other.id, day)!.box.pts, before.other, `${other.name}, on another team, is untouched`)
  ctx.setStatus(star.id, null)
  assert.equal(ctx.outlook(mate.id, day)!.box.pts, before.mate, 'back to healthy, back to as he was')
})

test("specialists: each in-play race's best free agents by what they add this week, whatever their overall value", () => {
  const { league, w } = realLeague('2026-10-19-hoops', { ...hoops, id: 'nba-hoops' }, '4', 18)
  const ctx = new Context(league, w)
  const mk = (id: string, pg: Partial<Record<string, number>>, sh: Partial<Record<string, number>> = {}) => ({ id, name: id, team: 'LAC', positions: ['PG'], projection: { gp: 70, perGame: { min: 24, pts: 4, reb: 2, ast: 2, stl: 0.5, blk: 0.2, tpm: 0.5, to: 1, ...pg }, shooting: { fgPct: 0.45, fga: 5, ftPct: 0.75, fta: 1, ...sh } } }) as unknown as NbaPlayer
  const thief = mk('thief', { stl: 2.4 }), shooter = mk('shooter', {}, { ftPct: 0.85, fta: 6 }), sniper = mk('sniper', {}, { ftPct: 0.95, fta: 1 })
  const plain = Array.from({ length: 10 }, (_, i) => mk(`p${i}`, { stl: 0.6 + i * 0.05, pts: 12 }))
  for (const p of [thief, shooter, sniper, ...plain]) ctx.byId.set(p.id, p as any)
  const two = () => 2, none = (id: string) => (id === 'thief' ? 0 : 2)
  assert.equal(specialists(ctx, [...plain, thief], ['stl'], two)[0].id, 'thief', 'the steals specialist leads steals')
  assert.ok(!specialists(ctx, [...plain, thief], ['stl'], none).some((p) => p.id === 'thief'), 'no games this week, no use this week')
  const ft = specialists(ctx, [...plain, shooter, sniper], ['ft'], two).map((p) => p.id)
  assert.ok(ft.indexOf('shooter') < ft.indexOf('sniper'), '.850 on six free throws does more than .950 on one')
  assert.equal(specialists(ctx, plain, ['stl'], two).length, SPECIALISTS)
})

test('after the last game of a matchup week the screens plan the next one; a two-week matchup rolls only at its end', () => {
  const { league, snap: s0, w: w0 } = realLeague('2026-10-19-hoops', { ...hoops, id: 'nba-hoops' }, '4', 18, '2026-10-25')
  const lastNight = w0.schedule.filter((g) => g.date === '2026-10-25')
  const done = { ...w0, scores: lastNight.map((g) => ({ home: g.home, away: g.away, homeScore: 100, awayScore: 90, state: 'post' as const, period: 4, clock: '0.0', detail: 'Final' })) }
  const snap = { ...s0, rosters: s0.rosters.map((r) => ({ ...r, team: { ...r.team, addsThisWeek: 3 } })) }
  const r = rollWeek(snap, done)!
  assert.ok(r, 'week 1 over: rolled')
  assert.equal(r.world.today, '2026-10-26')
  const wk2 = snap.fixtures!.find((f) => f.week === 2)!
  assert.deepEqual(r.snap.scoreboard.map((m) => m.sides.map((sd) => sd.id)), wk2.pairs)
  assert.ok(r.snap.scoreboard.every((m) => m.week === 2 && m.start === '2026-10-26' && m.sides.every((sd) => sd.points === 0)))
  assert.ok(r.snap.rosters.every((x) => x.team.addsThisWeek === 0), "a new week's adds")
  // The screen plans week 2: its days, its opponent.
  const v = buildSeasonView(league, r.snap, r.world)
  assert.equal(v.week!.week, 2)
  assert.equal(v.week!.start, '2026-10-26')
  const opp = wk2.pairs.find((p) => p.includes('4'))!.find((id) => id !== '4')
  assert.equal(v.week!.opponent!.id, opp)
  // Sunday night, before midnight: Yahoo's adds are still last week's, so the moves wait for midnight.
  const night = buildSeasonView(league, r.snap, { ...r.world, now: Date.parse('2026-10-26T05:30:00Z') })
  assert.equal(night.addsOpen, '2026-10-26')
  const whens = [night.verdict?.when, ...(night.addPlan?.steps ?? []).map((st) => st.when)].filter((x): x is string => !!x)
  assert.ok(whens.length > 0 && whens.every((x) => !/\bnow\b/.test(x)), `waits for midnight: ${whens.join('; ')}`)
  assert.ok(whens.some((x) => x.includes('at midnight')))
  // Past midnight: open, as planned.
  const after = buildSeasonView(league, r.snap, { ...r.world, now: Date.parse('2026-10-26T07:30:00Z') })
  assert.equal(after.addsOpen, null)
  assert.ok(!(after.addPlan?.steps ?? []).some((st) => st.when.includes('midnight')))
  // A game still going: not yet.
  assert.equal(rollWeek(snap, { ...done, scores: done.scores.map((g, i) => (i ? g : { ...g, state: 'in' as const })) }), null)
  // Not the week's last day: not yet.
  assert.equal(rollWeek(snap, { ...done, today: '2026-10-24' }), null)
  // A two-week matchup (week 7, the NBA Cup's): its first Sunday does not roll; its last does.
  const cup = snap.weeks.find(([n]) => n === 7)!
  assert.equal(Date.parse(cup[2]) - Date.parse(cup[1]), 13 * 86_400_000, 'week 7 is two weeks')
  const inCup = { ...snap, scoreboard: snap.scoreboard.map((m) => ({ ...m, week: 7, start: cup[1], end: cup[2] })) }
  const sunday = new Date(Date.parse(`${cup[1]}T12:00:00Z`) + 6 * 86_400_000).toISOString().slice(0, 10)
  const allOver = (d: string) => ({ ...done, today: d, scores: w0.schedule.filter((g) => g.date === d).map((g) => ({ ...done.scores[0], home: g.home, away: g.away })) })
  assert.equal(rollWeek(inCup, allOver(sunday)), null, "the cup week's first Sunday")
  assert.equal(rollWeek(inCup, allOver(cup[2]))?.world.today, new Date(Date.parse(`${cup[2]}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10))
})

test('notifications: each says what to do, inside its window, once per fact', () => {
  const { league, snap, w } = realLeague('2026-10-19-public', publicLeague, '2', 20)
  const v0 = buildSeasonView(league, snap, w)
  const now = w.now
  const iso = (ms: number) => new Date(ms).toISOString()
  const ids = (v: SeasonView) => seasonAlerts(v, now)
  const pid = Object.keys(v0.players)
  const [a, b, c] = pid
  const row = (id: string, slot: string, status: string, tipIn: number | null) => ({ id, name: v0.players[id].name, slot, status, positions: ['PG'], game: tipIn == null ? null : { vs: 'BOS', home: true, tip: iso(now + tipIn), started: tipIn <= 0 }, play: 1 }) as any
  const close = (x: number) => ({ ...v0.week!, odds: { ...v0.week!.odds!, win: x } })

  // 1. A questionable starter 60 minutes from tip: the backup named; three hours out, not yet.
  const watch = (tipIn: number) => ({ ...v0, lineupWatch: [{ id: a, name: v0.players[a].name, status: 'questionable', tip: iso(now + tipIn), backups: [{ id: b, name: v0.players[b].name, tip: iso(now + tipIn + 1800_000) }] }] })
  const q = ids(watch(60 * 60_000)).find((x) => x.rule === 'nba-watch')!
  assert.ok(q && q.detail.includes(`start ${v0.players[b].name}`) && q.deadline === now + 60 * 60_000, q?.detail)
  assert.ok(!ids(watch(3 * 3_600_000)).some((x) => x.rule === 'nba-watch'), 'three hours out: not yet')

  // 3. A better start on the bench in a close week, within two hours; not in a lopsided one.
  const better = (win: number) => ({ ...v0, week: close(win), lineup: { ...(v0.lineup ?? {} as any), rows: [], ilMoves: [], moves: [{ start: b, bench: a, why: `${v0.players[b].name} is the better start today`, by: iso(now + 3_600_000) }] } as any })
  assert.ok(ids(better(0.5)).some((x) => x.rule === 'nba-better' && x.headline.includes(`start ${v0.players[b].name} over ${v0.players[a].name}`)))
  assert.ok(!ids(better(0.9)).some((x) => x.rule === 'nba-better'), 'a lopsided week: not worth it')

  // 5. Off IL, with the drop decided.
  const il = ids({ ...v0, ilBack: [{ id: a, name: v0.players[a].name, status: 'questionable', ready: true, returns: null, drop: b, dropName: v0.players[b].name, seasonWins: 0.4, weekBefore: null, weekAfter: null }] }).find((x) => x.rule === 'nba-il')!
  assert.ok(il.detail.startsWith(`Activate ${v0.players[a].name} and drop ${v0.players[b].name}`), il.detail)
  // 6. To IL, with the add it makes room for.
  const toIl = ids({ ...v0, lineup: { ...(v0.lineup ?? {} as any), rows: [], moves: [], ilMoves: [{ id: a, name: v0.players[a].name, action: 'to-il', why: '' }] } as any, weekPlan: { ...v0.weekPlan!, moves: [{ add: c, name: v0.players[c].name, team: null, drop: a, dropName: v0.players[a].name, from: v0.today, toIl: true, ilDrop: null, ilDropName: null, waiver: false, winAfter: 0.6, seasonWins: 0.1 }] } }).find((x) => x.rule === 'nba-toil')!
  assert.ok(toIl.detail.includes(`add ${v0.players[c].name}`), toIl.detail)
  // 7. IL full: the swap.
  const sw = { drop: b, dropName: 'B', dropBack: '2027-01-20', toIl: a, toIlName: 'A', toIlBack: '2026-11-30', add: c, name: 'C', seasonWins: 1.2, waiver: false }
  assert.ok(ids({ ...v0, ilSwap: { ...sw, options: [sw] } }).some((x) => x.rule === 'nba-ilswap' && x.headline.endsWith('drop B from IL, move A there, add C')))
  // 8. Due back this week.
  assert.ok(ids({ ...v0, ilBack: [{ id: a, name: 'A', status: 'out', ready: false, returns: '2026-10-24', drop: null, dropName: null, seasonWins: null, weekBefore: null, weekAfter: null }] }).some((x) => x.rule === 'nba-ilreturn' && x.headline.includes('due back Sat')))
  // 9. A claim cleared.
  assert.ok(ids({ ...v0, claims: [{ id: 'tx1', at: now, add: a, addName: 'A', drop: b, dropName: 'B' }] }).some((x) => x.id.endsWith(':tx1') && x.headline.includes('A is yours')))

  // 10. The week ahead, when it starts; 11. mid-week, the best adds; 12. late, pressed.
  const wv = { level: 'do' as const, headline: 'Add C for B', winBefore: 0.45, winAfter: 0.55, moves: [{ add: c } as any], activations: [], season: 0, races: [], aligned: false, chance: 'in play' as const }
  const at = (today: string) => ({ ...v0, today, weekVerdict: wv, week: { ...close(0.45), start: '2026-10-20', end: '2026-10-25', days: ['2026-10-20', '2026-10-21', '2026-10-22', '2026-10-23', '2026-10-24', '2026-10-25'].map((d) => ({ date: d, mine: 6, theirs: 6, idle: 0, open: 2 })) } })
  assert.ok(ids(at('2026-10-20')).some((x) => x.rule === 'nba-weekplan' && x.detail.includes('Open spots: Tue 2')))
  assert.ok(ids(at('2026-10-21')).some((x) => x.rule === 'nba-weekmove'))
  assert.ok(ids(at('2026-10-23')).some((x) => x.rule === 'nba-lastadds'), 'two days left: pressed')
  assert.ok(!ids(at('2026-10-21')).some((x) => x.rule === 'nba-weekplan'), 'the week plan only at its start')

  // 15. A free agent's new role.
  assert.ok(ids({ ...v0, news: [{ key: 'role-up:x', at: null, playerId: a, name: 'A', team: null, whose: 'free', kind: 'minutes-up', headline: 'A: 31 minutes a game so far', detail: 'projected for 22; 3 games', weight: 1 }] }).some((x) => x.rule === 'nba-role' && x.detail.includes('free agent')))
})

test('a new role shows after three games, against his projected minutes', () => {
  const { league, snap, w: w0 } = realLeague('2026-10-19-public', publicLeague, '2', 20)
  const rostered = new Set(snap.rosters.flatMap((r) => r.players.map((y) => y.yahooId)))
  const fa = players.find((p) => p.yahoo && p.projection && p.team && !rostered.has(p.yahoo.yahooId) && p.projection.perGame.min >= 18 && p.projection.perGame.min <= 22)!
  const game = (date: string, min: number) => ({ id: fa.id, date, team: fa.team, min, box: { ...emptyBox(), pts: 10 } })
  const w = { ...w0, logs: [game('2026-10-14', 31), game('2026-10-16', 33), game('2026-10-18', 30)] }
  const v = buildSeasonView(league, snap, w)
  assert.ok(v.news.some((n) => n.key === `role-up:${fa.id}` && n.whose === 'free'), `${fa.name}: ${v.news.filter((n) => n.playerId === fa.id).map((n) => n.key)}`)
  assert.ok(!buildSeasonView(league, snap, { ...w, logs: w.logs.slice(0, 2) }).news.some((n) => n.key === `role-up:${fa.id}`), 'two games: not yet')
})

test('lineup watch and cleared claims, from the roster day and the transactions', () => {
  const { league, snap, w } = realLeague('2026-10-19-public', publicLeague, '2', 20)
  const ctx = new Context(league, w)
  const tip = (h: number) => new Date(w.now + h * 3_600_000).toISOString()
  const r = (id: string, slot: string, status: string, h: number | null) => ({ id, name: id, slot, status, positions: [], game: h == null ? null : { vs: 'X', home: true, tip: tip(h), started: h <= 0 }, play: 1 }) as any
  const ids = players.filter((p) => p.projection).slice(0, 4).map((p) => p.id)
  for (const id of ids) ctx.byId.set(id, ctx.byId.get(id) ?? (players.find((p) => p.id === id) as any))
  const lc = { rows: [r(ids[0], 'PG', 'questionable', 1), r(ids[1], 'BN', 'healthy', 2), r(ids[2], 'BN', 'healthy', -1), r(ids[3], 'SG', 'healthy', 1)], moves: [], ilMoves: [] } as any
  const watch = lineupWatchOf(ctx, lc, [])
  assert.deepEqual(watch.map((x) => x.id), [ids[0]], 'only the starter in doubt')
  assert.deepEqual(watch[0].backups.map((b) => b.id), [ids[1]], 'only a bench player whose game is still to come')
  const y = (id: string) => ({ ...ypl(players.find((p) => p.id === id)!, null) })
  const tx = (h: number, fromType: string) => ({ key: 'k', id: `t${h}${fromType}`, type: 'add/drop', status: 'successful', at: w.now - h * 3_600_000, faabBid: null,
    players: [{ player: y(ids[1]), kind: 'add', fromTeamId: null, toTeamId: '2', toType: null, fromType }, { player: y(ids[2]), kind: 'drop', fromTeamId: '2', toTeamId: null, toType: 'waivers', fromType: null }] })
  const claims = claimsOf(ctx, { ...snap, transactions: [tx(3, 'waivers'), tx(3, 'freeagents'), tx(60, 'waivers')] } as any, '2')
  assert.deepEqual(claims.map((c) => c.id), ['t3waivers'], 'a waiver claim from the last two days; a free-agent add is your own doing')
})

test('minutes you set for a stretch: his line at those minutes, no teammate share on top, and normal after', () => {
  const { league, w: w0 } = realLeague('2026-10-19-hoops', { ...hoops, id: 'nba-hoops' }, '4', 18)
  const star = w0.players.filter((p) => p.team && p.projection && p.projection.perGame.min >= 30).sort((a, b) => b.projection!.perGame.min - a.projection!.perGame.min)[0]
  const mate = w0.players.find((p) => p.team === star.team && p.id !== star.id && (p.projection?.perGame.min ?? 0) >= 18)!
  const day = addDays(w0.today, 1), later = addDays(w0.today, 20)
  const w = { ...w0, returns: new Map([[star.id, addDays(w0.today, 30)]]), windows: new Map([[mate.id, { min: 31, until: addDays(w0.today, 10) }]]) }
  const ctx = new Context(league, w)
  const min = ctx.byId.get(mate.id)!.projection!.perGame.min
  const base = ctx.byId.get(mate.id)!.projection!.perGame.pts
  // Inside the stretch: 31 minutes, whatever the share would have been.
  assert.ok(Math.abs(ctx.outlook(mate.id, day)!.box.pts - base * 31 / min) < 1e-9, `${ctx.outlook(mate.id, day)!.box.pts} vs ${base * 31 / min}`)
  // After it: his own minutes plus the absent star's share, as ever.
  const share = ctx.minutesFrom(mate.id, later)
  assert.ok(share > 0, 'the star is still out: a share')
  assert.ok(Math.abs(ctx.outlook(mate.id, later)!.box.pts - base * (min + share) / min) < 1e-9)
  // Sleeper's line for a night inside the stretch: your minutes stand, and only its rate a minute is blended in.
  const line = { box: { ...emptyBox(), pts: 10 }, min: 20 }
  const sl = new Context(league, { ...w, dayProj: new Map([[`${mate.id}|${day}`, line], [`${mate.id}|${later}`, line]]) })
  const o = sl.outlook(mate.id, day)!
  assert.equal(o.min, 31)
  assert.ok(Math.abs(o.box.pts - (0.5 * (10 / 20) * 31 + 0.5 * base * 31 / min)) < 1e-9, `${o.box.pts}`)
  // After the stretch, Sleeper's line counts half as ever, minutes too.
  const after = sl.outlook(mate.id, later)!
  assert.ok(Math.abs(after.box.pts - (0.5 * 10 + 0.5 * base * (min + share) / min)) < 1e-9)
  assert.ok(Math.abs(after.min! - (0.5 * 20 + 0.5 * (min + share))) < 1e-9)
})

test('pending claims: read from Yahoo, planned as if they clear, and a failed one told', () => {
  const { league, snap: s0, w } = realLeague('2026-10-19-public', publicLeague, '2', 20)
  // Claim the app's own best add, dropping the player it would drop: both must then be out of every suggestion.
  const plain0 = buildSeasonView(league, s0, w)
  const top = plain0.pickups.find((p) => p.drop)!
  const claimed = players.find((p) => p.id === top.add)!, goes = players.find((p) => p.id === top.drop)!
  // Yahoo's answer for a pending claim, cut to the fields read (2026-10-27, Harker: Pritchard for Jalen Green).
  const tx = (add: NbaPlayer, drop: NbaPlayer) => ({ transaction: [
    { transaction_key: '478.l.96459.w.c.3_x', type: 'waiver', status: 'pending', waiver_date: '2026-10-21', waiver_roster_reflect_key: '2026-10-21' },
    { players: { count: 2,
      0: { player: [[{ player_key: `478.p.${add.yahoo!.yahooId}` }, { player_id: add.yahoo!.yahooId }, { name: { full: add.name } }], { transaction_data: [{ type: 'add', source_type: 'waivers', destination_type: 'team', destination_team_key: '478.l.96459.t.2' }] }] },
      1: { player: [[{ player_key: `478.p.${drop.yahoo!.yahooId}` }, { player_id: drop.yahoo!.yahooId }, { name: { full: drop.name } }], { transaction_data: { type: 'drop', source_type: 'team', source_team_key: '478.l.96459.t.2', destination_type: 'waivers' } }] } } },
  ] })
  const pending = parseTransactions({ transactions: { count: 1, 0: tx(claimed, goes) } })
  assert.equal(pending[0].waiverDate, '2026-10-21')
  assert.deepEqual(pending[0].players.map((p) => [p.kind, p.player.yahooId]), [['add', claimed.yahoo!.yahooId], ['drop', goes.yahoo!.yahooId]])
  const v = buildSeasonView(league, { ...s0, pending }, w)
  assert.deepEqual(v.pendingClaims.map((c) => [c.add, c.drop, c.from]), [[claimed.id, goes.id, '2026-10-21']])
  // Planned as if it clears: the claimed player is nobody's pickup, the one going is nobody's drop.
  const moves = [...v.pickups.flatMap((p) => [[p.add, p.drop], ...p.alternatives.map((a) => [p.add, a.drop])]), ...(v.weekPlan?.moves ?? []).map((m) => [m.add, m.drop]), ...v.pairs.flatMap((p) => p.moves.map((m) => [m.add, m.drop]))]
  for (const [a, d] of moves) { assert.notEqual(a, claimed.id, 'the claimed player is not offered'); assert.notEqual(d, goes.id, 'the player going is not a drop'); assert.notEqual(d, claimed.id, 'the player arriving is not a drop') }
  // A weak player claimed (one the season would drop first): arriving, he is still nobody's drop.
  const rostered = new Set(s0.rosters.flatMap((r) => r.players.map((y) => y.yahooId)))
  const weak = players.filter((p) => p.yahoo && p.projection && p.team && !rostered.has(p.yahoo.yahooId) && p.projection.perGame.min >= 12).sort((a, b) => a.projection!.perGame.pts - b.projection!.perGame.pts)[0]
  const vw = buildSeasonView(league, { ...s0, pending: parseTransactions({ transactions: { count: 1, 0: tx(weak, goes) } }) }, w)
  const drops = [...vw.pickups.flatMap((p) => [p.drop, ...p.alternatives.map((a) => a.drop)]), ...(vw.weekPlan?.moves ?? []).map((m) => m.drop), ...vw.pairs.flatMap((p) => p.moves.map((m) => m.drop))]
  assert.ok(!drops.includes(weak.id), `${weak.name}, arriving on a claim, is offered as a drop`)
  // The adds the claim will use are spent.
  const plain = buildSeasonView(league, s0, w)
  assert.ok((v.weekPlan?.moves.length ?? 0) <= Math.max(0, (plain.budget!.week!.max - plain.budget!.week!.used) - 1))
  // Gone without the player arriving: failed. Gone with him come to me: cleared, not failed.
  const came = [{ key: 'm', id: '9', type: 'add/drop', status: 'successful', at: w.now, faabBid: null, players: [{ ...pending[0].players[0], toTeamId: '2' }] }]
  assert.equal(claimsFailedOf(pending, came, '2', w.now).length, 0)
  const failed = claimsFailedOf(pending, [], '2', w.now)
  assert.deepEqual(failed.map((f) => f.add.yahooId), [claimed.yahoo!.yahooId])
  const vf = buildSeasonView(league, { ...s0, claimsFailed: failed }, w)
  assert.ok(seasonAlerts(vf, w.now).some((a) => a.rule === 'nba-claimfail' && a.headline.includes(`claim for ${claimed.name} didn't go through`) && a.detail.startsWith(`${goes.name} stays`)))
  // Added another way since (a free agent after the claim failed): the failure is no longer told.
  const got = { ...s0, claimsFailed: failed, rosters: s0.rosters.map((r) => r.team.id === '2' ? { ...r, players: [...r.players, { ...failed[0].add, slot: 'BN' }] } : r) }
  const vg = buildSeasonView(league, got, w)
  assert.deepEqual(vg.claimsFailed, [])
  assert.ok(!seasonAlerts(vg, w.now).some((a) => a.rule === 'nba-claimfail'))
  // Another team has him: nothing left to act on.
  const theirs = { ...s0, claimsFailed: failed, rosters: s0.rosters.map((r) => r.team.id === '5' ? { ...r, players: [...r.players, { ...failed[0].add, slot: 'BN' }] } : r) }
  assert.deepEqual(buildSeasonView(league, theirs, w).claimsFailed, [])
  // Failed in a week now over: no longer told.
  const start = s0.weeks.find(([, a, b]) => a <= w.today && w.today <= b)?.[1] ?? w.today
  const old = failed.map((f) => ({ ...f, at: Date.parse(`${start}T04:00:00Z`) - 3_600_000 }))
  assert.deepEqual(buildSeasonView(league, { ...s0, claimsFailed: old }, w).claimsFailed, [])
  assert.equal(buildSeasonView(league, { ...s0, claimsFailed: failed }, w).claimsFailed.length, 1, 'still told the week it failed')
})

test("same-day adds: a free agent playing later today counts today; without them, from tomorrow", () => {
  const { league, snap, w } = realLeague('2026-10-19-public', publicLeague, '2', 20, '2026-10-22')
  // Midday Eastern: tonight's games are still to tip.
  const noon = { ...w, now: Date.parse('2026-10-22T16:00:00Z') }
  const tonight = new Set(w.schedule.filter((g) => g.date === '2026-10-22').flatMap((g) => [g.home, g.away]))
  assert.ok(tonight.size > 0, 'games tonight')
  const same = buildSeasonView({ ...league, sameDayAdds: true }, snap, noon)
  const next = buildSeasonView({ ...league, sameDayAdds: false }, snap, noon)
  const days = (v: SeasonView) => [...v.pickups.flatMap((p) => p.playDays.map((d) => d.date)), ...(v.weekPlan?.moves ?? []).map((m) => m.from)]
  assert.ok(days(same).includes('2026-10-22'), 'an add plays tonight')
  assert.ok(!days(next).includes('2026-10-22'), 'without same-day adds, nothing before tomorrow')
})

test("a free agent is seated where Yahoo seats him, not where the player file does (Public, 2026-11-16: Cam Spencer offered at F)", () => {
  // Yahoo's list wins over the file: by Yahoo id, else by name and team; G and F stand for both their seats.
  const spencer = players.find((p) => p.name === 'Cam Spencer')!
  const flagg = players.find((p) => p.name === 'Cooper Flagg')!
  const noId = players.find((p) => !p.yahoo && p.team && p.positions.length)!
  const seats = yahooSeatsOf(players, [
    { yahooId: spencer.yahoo!.yahooId, name: 'Someone Else', team: 'MEM', eligible: ['PG', 'SG', 'G', 'Util'] },
    { yahooId: 'nobody', name: noId.name, team: noId.team, eligible: ['F', 'Util'] },
    { yahooId: flagg.yahoo!.yahooId, name: flagg.name, team: flagg.team, eligible: ['Util'] },
  ])
  assert.deepEqual(seats.get(spencer.id), ['PG', 'SG'])
  assert.deepEqual(seats.get(noId.id), ['SF', 'PF'])
  assert.ok(!seats.has(flagg.id), 'Util alone says nothing')
  const ctx = new Context(publicLeague, { ...world('2026-11-16'), seats })
  assert.deepEqual(ctx.seatsOf(spencer.id), ['PG', 'SG'])
  // Not listed now: Yahoo's preseason list, then the file's.
  assert.deepEqual(ctx.seatsOf(flagg.id), flagg.yahoo!.positions)
  const bare = players.find((p) => !p.yahoo && p.positions.length && p.id !== noId.id)!
  assert.deepEqual(ctx.seatsOf(bare.id), bare.positions)

  // Adds seat every free agent by Yahoo's list: listed as centres only, every pickup is offered as one, and the plan moves.
  const { league, snap, w } = realLeague('2026-10-19-public', publicLeague, '2', 20, '2026-10-22')
  const asFile = buildSeasonView(league, snap, w)
  // Rostered players are seated by their roster rows, so listing everyone touches only the free agents.
  const centres = new Map(w.players.map((p) => [p.id, ['C']]))
  const asYahoo = buildSeasonView(league, snap, { ...w, seats: centres })
  assert.ok(asYahoo.pickups.length > 0)
  for (const p of asYahoo.pickups) assert.deepEqual(p.positions, ['C'], p.name)
  assert.deepEqual(asYahoo.players[asYahoo.pickups[0].add].positions, ['C'])
  const plan = (v: SeasonView) => JSON.stringify([v.pickups.map((p) => [p.add, p.drop, p.playDays]), v.weekPlan?.moves.map((m) => [m.add, m.drop, m.from])])
  assert.notEqual(plan(asYahoo), plan(asFile), 'where he can sit changes what he is worth')
})

test('ranks on the screen: every player named carries his four windows; the rankings list who has whom; a free agent playing above his line is a riser', () => {
  const { league, snap, w: w0, ctx: c0 } = realLeague('2026-10-26-public', publicLeague, '2', 20, '2026-10-29')
  const owned = new Set(snap.rosters.flatMap((r) => r.players.map((y) => c0.resolve(y))))
  const line = league.teams * 13
  // A free agent far down the line who has just had a big week in his usual minutes: three games, the last three days.
  // (Given a jump in minutes, his own line catches up within three games, and he is no riser: he is on the list.)
  const ros = c0.ranks()
  const hot = w0.players.filter((p) => p.team && !owned.has(p.id) && (ros.get(p.id)?.ros.build ?? 0) > line * 1.4).sort((a, b) => ros.get(a.id)!.ros.build! - ros.get(b.id)!.ros.build!)[0]
  const big = { ...emptyBox(), fgm: 8, fga: 15, ftm: 3, fta: 4, tpm: 2.5, pts: 21.5, reb: 7, ast: 4, stl: 1.5, blk: 1, to: 1.5 }
  const regular = w0.players.filter((p) => p.projection && p.team && p.id !== hot.id).slice(0, 300)
  const logs = [
    // Everyone else's ordinary games, so the window has a pool to be measured against.
    ...regular.flatMap((p) => ['2026-10-26', '2026-10-27', '2026-10-28'].map((date) => ({ id: p.id, date, team: p.team, min: p.projection!.perGame.min, box: { ...emptyBox(), fgm: (p.projection!.shooting.fga ?? 0) * (p.projection!.shooting.fgPct ?? 0), fga: p.projection!.shooting.fga ?? 0, ftm: (p.projection!.shooting.fta ?? 0) * (p.projection!.shooting.ftPct ?? 0), fta: p.projection!.shooting.fta ?? 0, tpm: p.projection!.perGame.tpm, pts: p.projection!.perGame.pts, reb: p.projection!.perGame.reb, ast: p.projection!.perGame.ast, stl: p.projection!.perGame.stl, blk: p.projection!.perGame.blk, to: p.projection!.perGame.to } }))),
    ...['2026-10-26', '2026-10-27', '2026-10-28'].map((date) => ({ id: hot.id, date, team: hot.team, min: hot.projection!.perGame.min, box: big })),
  ]
  const v = buildSeasonView(league, snap, { ...w0, logs: logs as any })
  assert.ok(v.risers.includes(hot.id), `${hot.name} played like a roster player and his line has him well below that`)
  const hr = v.players[hot.id].ranks!
  assert.ok(hr.d7.build! <= line && hr.ros.build! - hr.d7.build! >= RISE_GAP)
  for (const id of v.risers) { const r = v.players[id].ranks!, best = Math.min(r.d7.build ?? 999, r.d30.build ?? 999); assert.ok(!owned.has(id) && best <= line && r.ros.build! - best >= RISE_GAP, id) }
  assert.equal(v.rankings!.rostered, line)
  // Every name on the screen has its ranks, mine and my opponent's included; the rankings say whose each one is.
  const mine = snap.rosters.find((r) => r.team.id === '2')!.players.map((y) => c0.resolve(y)!).filter(Boolean)
  for (const id of mine) assert.ok(v.players[id]?.ranks?.ros, id)
  const opp = snap.rosters.find((r) => r.team.id === v.week!.opponent!.id)!.players.map((y) => c0.resolve(y)!).filter(Boolean)
  const deep = [...mine, ...opp].filter((id) => !v.rankings!.rows.some((r) => r.id === id))
  assert.ok(deep.length > 0, 'a rostered player outside the rankings')
  for (const id of deep) assert.ok(v.players[id]?.ranks, `${id}: named for his roster, not the rankings`)
  const row = v.rankings!.rows.find((r) => r.id === mine.find((id) => v.rankings!.rows.some((x) => x.id === id)))!
  assert.ok(row.mine && row.owner)
  assert.equal(v.rankings!.rows.find((r) => r.id === hot.id)!.owner, null)
  // Nobody below the depth in every window is listed.
  for (const r of v.rankings!.rows) assert.ok(Object.values(v.players[r.id].ranks!).some((x) => x.build != null && x.build <= Math.round(line * 1.5)))
})

test("sell high, buy low: the league's view against my worth, on the screen and in trade ideas they would take", () => {
  const { league, snap, w: w0, ctx: c0 } = realLeague('2026-10-26-public', publicLeague, '2', 20, '2026-11-20')
  const mineIds = snap.rosters.find((r) => r.team.id === '2')!.players.filter((y) => y.slot !== 'IL').map((y) => c0.resolve(y)!).filter(Boolean)
  const ros0 = c0.ranks()
  // My most ordinary player has had a month like a star, in his usual minutes: the league rates him far above his line.
  const hot = [...mineIds].sort((a, b) => ros0.get(b)!.ros.build! - ros0.get(a)!.ros.build!)[0]
  // And another team's best has had a month well below his line: the league rates him below his worth to me.
  const theirIds = snap.rosters.find((r) => r.team.id === '5')!.players.filter((y) => y.slot !== 'IL').map((y) => c0.resolve(y)!).filter(Boolean)
  const cold = [...theirIds].sort((a, b) => ros0.get(a)!.ros.build! - ros0.get(b)!.ros.build!)[0]
  const line = (p: NbaPlayer, k = 1) => { const g = p.projection!.perGame, sh = p.projection!.shooting; return { ...emptyBox(), fgm: (sh.fga ?? 0) * (sh.fgPct ?? 0) * k, fga: (sh.fga ?? 0) * k, ftm: (sh.fta ?? 0) * (sh.ftPct ?? 0) * k, fta: (sh.fta ?? 0) * k, tpm: g.tpm * k, pts: g.pts * k, reb: g.reb * k, ast: g.ast * k, stl: g.stl * k, blk: g.blk * k, to: g.to } }
  const dates = Array.from({ length: 12 }, (_, i) => addDays('2026-10-25', i * 2))
  const logs = w0.players.filter((p) => p.projection && p.team && p.projection.perGame.min > 10).flatMap((p) => dates.map((date) => ({ id: p.id, date, team: p.team, min: p.projection!.perGame.min, box: line(p, p.id === hot ? 1.9 : p.id === cold ? 0.55 : 1) })))
  const v = buildSeasonView(league, snap, { ...w0, logs: logs as any })
  const m = v.market.sell.find((x) => x.id === hot)
  assert.ok(m, 'mine, rated far above his worth: sell high')
  assert.ok(m!.worth - m!.seen >= MARKET_GAP && m!.why === 'form')
  assert.equal(v.players[hot].market?.kind, 'sell')
  for (const x of v.market.sell) assert.equal(x.teamId, '2')
  for (const x of v.market.buy) assert.notEqual(x.teamId, '2')
  assert.ok(v.market.buy.some((x) => x.id === cold && x.teamId === '5'), 'theirs, rated below his worth to me: buy low')
  // How each trade looks to them: the best they get against the best they give, on the league's view.
  const seenOf = (id: string) => { const r = v.players[id].ranks!; return r.d30.rank ?? r.season.rank ?? r.ros.rank ?? 999 }
  for (const t of v.trades) assert.equal(t.looks, Math.min(...t.give.map((g) => seenOf(g.id))) <= Math.min(...t.get.map((g) => seenOf(g.id))) * FAIR_RATIO + FAIR_PLACES ? 'fair' : 'short', t.why)
  // Trade ideas sell him: one they lose on my numbers is offered only when it looks fair to them and plays an angle.
  const sells = v.trades.filter((t) => t.angles.some((a) => a.id === hot && a.kind === 'sell'))
  assert.ok(sells.length > 0, 'a trade sells him high')
  assert.ok(v.trades.some((t) => t.them < -0.04 && t.looks === 'fair' && t.angles.length), 'one they would take on recent ranks, though my numbers say it costs them')
  for (const t of v.trades) if (t.them < -0.04) assert.ok(t.looks === 'fair' && t.angles.length > 0, t.why)
  // They take what is no loss to them by my numbers; a loss only when it looks fair to them and plays an angle.
  assert.ok(wouldTake(-0.01, 0.08, 'short', 0))
  assert.ok(!wouldTake(-0.2, 0.08, 'short', 1), 'looks short to them')
  assert.ok(!wouldTake(-0.2, 0.08, 'fair', 0), 'no angle: just a bad trade for them')
  assert.ok(wouldTake(-0.2, 0.08, 'fair', 1))
  // I give the first list (they get it), they give the second: a little worse in what they get still looks fair.
  assert.equal(looksTo([3], [1]), 'fair')
  assert.equal(looksTo([10], [1]), 'short', 'a hot #10 is no #1')
  assert.equal(looksTo([26], [20]), 'fair')
  assert.equal(looksTo([27], [20]), 'short', 'they give the clearly better player')
  assert.equal(looksTo([90, 26], [20]), 'fair', 'two for one: the best they get counts')
})

test("out of adds: the week says so, the season's move waits for the reset, nothing alerts, and next week's adds are planned (Public, 2026-11-19)", () => {
  const today = '2026-11-19'
  const { snap: s0 } = snapshotFor(hoops, today)
  const snap = { ...s0, fixtures: fixturesFor(hoops) }
  const used = (n: number) => ({ ...snap, rosters: snap.rosters.map((r) => (r.team.id === hoops.myTeamId ? { ...r, team: { ...r.team, addsThisWeek: n } } : r)) })
  const open = buildSeasonView(hoops, used(2), world(today))
  const v = buildSeasonView(hoops, used(hoops.adds.perWeek!), world(today))
  assert.deepEqual(v.budget!.week, { used: 10, max: 10 })
  // This week: nothing to add, and why.
  assert.equal(v.weekVerdict!.level, 'none')
  assert.deepEqual(v.weekVerdict!.moves, [])
  assert.match(v.weekVerdict!.headline, /^No adds left this week \(10 of 10\): they reset Mon, Nov 23$/)
  assert.ok(open.weekVerdict!.moves.length > 0, 'with adds left, the same week has moves')
  // The season's move, if any, is for Monday, and is no stream.
  assert.equal(open.verdict!.when, 'now', 'with adds left it is now')
  assert.notEqual(v.verdict!.level, 'none')
  assert.equal(v.verdict!.when, 'Mon, Nov 23, when your adds reset')
  assert.equal(v.verdict!.week, null)
  assert.notEqual(v.verdict!.kind, 'stream')
  // No notification to make an add that cannot be made.
  assert.ok(pickupAlerts(open, '').length > 0)
  assert.deepEqual(pickupAlerts(v, ''), [])
  // Next week: its first day, its opponent, adds free again, every move from then.
  assert.equal(open.nextWeek, null)
  const n = v.nextWeek!
  assert.equal(n.start, '2026-11-23')
  assert.equal(n.week, 6)
  const opp = fixturesFor(hoops).find((f) => f.week === 6)!.pairs.find((pr) => pr.includes(hoops.myTeamId))!.find((id) => id !== hoops.myTeamId)
  assert.equal(n.opponent, `Team ${opp}`)
  assert.ok(n.plan && n.plan.moves.length > 0)
  for (const m of n.plan!.moves) { assert.ok(m.from >= '2026-11-23', m.name); assert.ok(v.players[m.add]?.name) }
  assert.ok(n.pickups.every((p) => p.kind !== 'stream'))
  // Home: the tile tells of no add while none can be made (2026-12-13: Public's said "Pick up" with 4 of 4 used).
  const now = Date.parse(`${today}T20:00:00Z`)
  const bare = (x: SeasonView) => ({ ...x, lineup: null, tomorrow: null, news: [] })
  assert.equal(seasonTile(bare(open), now).action, open.verdict!.level === 'do' ? 'Pick up' : 'Worth a look', 'with adds left it does')
  const t = seasonTile(bare(v), now)
  assert.ok(!['Pick up', 'Worth a look', 'Stream'].includes(t.action), t.action)
  assert.doesNotMatch(t.why, /^Add /)
  assert.match(t.why, /No adds left this week \(10 of 10\): they reset Mon, Nov 23/)
  // An IL swap waits for the reset too (Public, 2026-12-13: "Drop Mark Williams from IL… add Saddiq Bey — now").
  const sw = { drop: 'd', dropName: 'D', dropBack: null, toIl: 't', toIlName: 'T', toIlBack: null, add: 'a', name: 'A', seasonWins: 5, waiver: false }
  assert.equal(verdictOf({ ...open, ilSwap: { ...sw, options: [] } })!.when, 'now')
  assert.equal(verdictOf({ ...v, ilSwap: { ...sw, options: [] } })!.when, 'Mon, Nov 23, when your adds reset')
  // The season's adds spent (Hoops caps them): nothing to add, no reset to wait for, no next week planned.
  const spent = { ...open, budget: { ...open.budget!, season: { used: 120, max: 120 } } }
  assert.equal(verdictOf(spent)!.level, 'none')
  assert.equal(verdictOf(spent)!.headline, 'No adds left this season (120 of 120)')
  assert.match(seasonTile(bare(spent), now).why, /No adds left this season \(120 of 120\)$/)
  // A week not close: the tile says only that.
  const calm = (x: SeasonView) => ({ ...bare(x), week: { ...x.week!, odds: { ...x.week!.odds!, win: 0.9 } } })
  assert.deepEqual([seasonTile(calm(spent), now).action, seasonTile(calm(spent), now).why], ['Out of adds', 'No adds left this season (120 of 120)'])
  assert.deepEqual(pickupAlerts(spent, ''), [])
  // Spent for the season in a real view: this week's are gone too, and there is no next week to plan adds for.
  const allSpent = buildSeasonView(hoops, { ...used(hoops.adds.perWeek!), rosters: used(hoops.adds.perWeek!).rosters.map((r) => (r.team.id === hoops.myTeamId ? { ...r, team: { ...r.team, moves: 100 } } : r)) }, world(today))
  assert.deepEqual(allSpent.budget!.season, { used: 100, max: 100 })
  assert.equal(allSpent.nextWeek, null)
  assert.equal(allSpent.weekVerdict!.headline, 'No adds left this season (100 of 100)')
})

test('a lineup move only puts a player in a seat he is eligible for, moving a starter along first where it must (2026-11-29)', () => {
  const date = '2026-11-18'
  const playing = new Set(schedule.filter((g) => g.date === date).flatMap((g) => [g.home, g.away]))
  const pick = (ok: (p: NbaPlayer) => boolean) => players.find((p) => p.projection && p.team && p.yahoo && ok(p))!
  // O: a forward with no game tonight, at PF. Z: a big who plays tonight, at C, eligible at PF too. X: a centre who
  // plays tonight, on the bench. X cannot sit at PF; Z can, so Z moves to PF and X takes C.
  const O = pick((p) => !playing.has(p.team!))
  const Z = pick((p) => playing.has(p.team!) && p.id !== O.id)
  const X = pick((p) => playing.has(p.team!) && p.id !== Z.id && p.id !== O.id)
  const row = (p: NbaPlayer, slot: string, eligible: string[]) => ({ ...ypl(p, slot), eligible, box: null })
  const day = { team: meta('4', true), date, players: [row(O, 'PF', ['PF', 'SF']), row(Z, 'C', ['PF', 'C']), row(X, 'BN', ['C'])] }
  const ctx = new Context(hoops, world(date))
  const check = checkLineup(ctx, day as any, ['PF', 'C'], date)
  assert.equal(check.moves.length, 1)
  const m = check.moves[0]
  assert.equal(m.start, X.id)
  assert.equal(m.slot, 'C', 'the seat he can sit in')
  assert.deepEqual(m.shifts, [{ id: Z.id, from: 'C', to: 'PF' }])
  assert.equal(m.bench, O.id)
  const name = (id: string | null) => (id === X.id ? 'X' : id === Z.id ? 'Z' : id === O.id ? 'O' : '')
  assert.equal(moveWords(m, name), 'Start X at C (move Z C → PF) over O')
  // Where the new starter fits the freed seat himself, nobody moves along.
  const easy = { ...day, players: [row(O, 'PF', ['PF', 'SF']), row(Z, 'C', ['PF', 'C']), row(X, 'BN', ['PF', 'C'])] }
  const m2 = checkLineup(ctx, easy as any, ['PF', 'C'], date).moves
  assert.deepEqual(m2.map((x) => [x.start, x.slot, x.shifts, x.bench]), [[X.id, 'PF', [], O.id]])
  // An open seat is filled by someone who fits it, and a starter staying put keeps his seat.
  const open = { ...day, players: [row(Z, 'C', ['PF', 'C']), row(X, 'BN', ['C']), row(O, 'BN', ['PF'])] }
  const m3 = checkLineup(ctx, open as any, ['PF', 'C'], date).moves
  assert.deepEqual(m3.map((x) => [x.start, x.slot, x.shifts, x.bench, x.why]), [[X.id, 'C', [{ id: Z.id, from: 'C', to: 'PF' }], null, 'a seat is open']])
  // A starter who stays keeps his own seat: with two seats of one name (Public's two C), the best-lineup search seats
  // the newcomer in the first and would move the staying centre to the second for nothing.
  const twin = { ...day, players: [row(Z, 'C', ['C']), row(O, 'C', ['C']), row(X, 'BN', ['C'])] }
  const m4 = checkLineup(ctx, twin as any, ['C', 'C'], date).moves
  assert.deepEqual(m4.map((x) => [x.start, x.slot, x.shifts, x.bench]), [[X.id, 'C', [], O.id]])
})

/** Today's lineup with the best of mine who plays today benched for the weakest bench player who also plays. */
function benchTheBest(league: SeasonLeague & { myTeamId: string }, today: string) {
  const { snap } = snapshotFor(league, today)
  const plays = new Set(schedule.filter((g) => g.date === today).flatMap((g) => [g.home, g.away]))
  const day = snap.mineToday!.players
  const adp = (y: YPlayer) => players.find((p) => p.yahoo?.yahooId === y.yahooId)!.yahoo!.adp ?? 999
  const best = day.filter((y) => y.slot !== 'BN' && y.slot !== 'IL' && plays.has(y.team!)).sort((a, b) => adp(a) - adp(b))[0]
  const weak = day.filter((y) => y.slot === 'BN' && plays.has(y.team!)).sort((a, b) => adp(b) - adp(a))[0]
  assert.ok(best && weak, 'the fixture has a starter and a bench player who both play today')
  ;[best.slot, weak.slot] = ['BN', best.slot]
  const id = (y: YPlayer) => players.find((p) => p.yahoo?.yahooId === y.yahooId)!.id
  return { snap, best: id(best), weak: id(weak) }
}

test('a better start says why: his line over the benched player, the minutes, the races and the week it moves', () => {
  const today = '2026-11-18'
  const { snap, best, weak } = benchTheBest(hoops, today)
  const v = buildSeasonView(hoops, snap, world(today))
  const m = v.lineup!.moves.find((x) => x.start === best)!
  assert.ok(m && m.bench === weak && /better start/.test(m.why), 'the best player goes back in for the weak one')
  const e = m.effect!
  assert.ok(e, 'the move carries its effect')
  const row = (id: string) => v.lineup!.rows.find((r) => r.id === id)!
  for (const k of ['pts', 'reb', 'tpm', 'blk', 'to'] as const) {
    const byHand = row(best).tonight![k] * row(best).play - row(weak).tonight![k] * row(weak).play
    assert.ok(Math.abs(e.diff[k] - byHand) < 1e-9, `${k}: ${e.diff[k]} vs ${byHand}`)
  }
  assert.ok(e.stats.length > 0 && e.stats.every((s) => Math.abs(s.diff) >= 0.3), 'the stats it moves tonight')
  // With the move is the week as projected; as set is worse, and the races it moves are the ones his line moves.
  assert.ok(Math.abs(e.win!.after - v.week!.odds!.win) < 1e-9, 'with the move: the Week tab chance')
  assert.ok(e.win!.after > e.win!.before, `${e.win!.before} → ${e.win!.after}`)
  assert.ok(e.races.length > 0)
  for (const r of e.races.filter((x) => x.cat !== 'fg' && x.cat !== 'ft')) {
    const d = r.cat === 'to' ? -e.diff.to : e.diff[r.cat as 'pts']
    assert.equal(Math.sign(r.after - r.before), Math.sign(d), `${r.cat} moves the way his line does`)
  }
  assert.ok(e.cats!.after > e.cats!.before && Math.abs(e.cats!.after - v.week!.odds!.expected) < 1e-9, 'categories expected, with the move: the Week tab')
  assert.ok(e.min.start != null && e.min.bench != null)
  assert.ok(/week \d+%→\d+%/.test(e.summary), e.summary)
  // The notification says it too.
  assert.ok(seasonTile(v, world(today).now).why.includes(e.summary))
})

test('points: a better start says the fantasy points it adds tonight and the week it moves', () => {
  const today = '2026-11-18'
  const { snap, best } = benchTheBest(harker, today)
  const v = buildSeasonView(harker, snap, world(today))
  const m = v.lineup!.moves.find((x) => x.start === best)!
  assert.ok(m && m.bench, 'the best player goes back in')
  const row = (id: string) => v.lineup!.rows.find((r) => r.id === id)!
  const fp = (b: any) => Object.entries(harker.points!).reduce((s, [k, x]) => s + (x ?? 0) * (b[k] ?? 0), 0)
  const out = row(m.bench!)
  const byHand = fp(row(best).tonight) * row(best).play - (out.game ? fp(out.tonight) * out.play : 0)
  assert.ok(Math.abs(m.effect!.points! - byHand) < 1e-6, `${m.effect!.points} vs ${byHand}`)
  assert.ok(m.effect!.points! > 0)
  assert.ok(Math.abs(m.effect!.win!.after - v.week!.points!.win) < 1e-9)
  assert.ok(m.effect!.win!.after > m.effect!.win!.before)
  assert.deepEqual([m.effect!.races, m.effect!.cats], [[], null], 'no races in points')
  assert.ok(/fantasy pts tonight/.test(m.effect!.summary))
})

test('a better start never costs the week: seating goes by what each line tonight does for this week, not season worth', () => {
  // As drafted on 2026-11-18, season worth started Andrew Wiggins over Zion Williamson in a week Zion's points and FG%
  // swung: the week went 63% → 62% for a "better start".
  let swaps = 0
  for (const [league, today] of [[hoops, '2026-11-18'], [hoops, '2026-11-20'], [hoops, '2026-11-24'], [harker, '2026-11-18'], [harker, '2026-11-21']] as const) {
    const { snap } = snapshotFor(league, today)
    const v = buildSeasonView(league, snap, world(today))
    for (const m of v.lineup!.moves.filter((x) => /better start/.test(x.why))) {
      swaps++
      assert.ok(m.effect!.win!.after >= m.effect!.win!.before - 1e-9, `${league.id} ${today}: ${m.why} — ${m.effect!.summary}`)
    }
    const zion = players.find((p) => p.name === 'Zion Williamson')!.id
    if (league === hoops && today === '2026-11-18') assert.ok(!v.lineup!.moves.some((m) => m.bench === zion), 'Zion stays in')
  }
  assert.ok(swaps > 0, 'some better starts were checked')
})

test("a line is moved by tonight's opponent: a team that gives his kind of player more a minute lifts it, and only that night", () => {
  const today = '2026-11-18'
  const p = players.find((x) => x.positions[0] === 'PG' && x.projection && x.projection.perGame.min >= 30 && schedule.filter((g) => g.date >= today && (g.home === x.team || g.away === x.team)).length >= 2)!
  const [g1, g2] = schedule.filter((g) => g.date >= today && (g.home === p.team || g.away === p.team))
  const vs = g1.home === p.team ? g1.away : g1.home
  const other = g2.home === p.team ? g2.away : g2.home
  assert.notEqual(vs, other)
  // Last season, tonight's opponent gave guards half again the league's points and threes a minute.
  const L = { min: 1000, s: { fgm: 200, fga: 400, ftm: 80, fta: 100, tpm: 60, pts: 540, reb: 150, ast: 150, stl: 30, blk: 10, to: 50 } }
  const prior = { league: { G: L, F: L, C: L }, teams: { [`${vs}|G`]: { min: 1000, s: { ...L.s, pts: 810, tpm: 90 } } }, games: { [vs]: 82 } }
  const lg = { ...hoops, myTeamId: '4' }
  const plain = new Context(lg, { ...world(today), opponentPrior: prior })
  const off = new Context(lg, { ...world(today), opponentPrior: prior, opponentStrength: 0 })
  const on = plain.outlook(p.id, g1.date)!.box, base = off.outlook(p.id, g1.date)!.box
  assert.ok(Math.abs(on.pts / base.pts - 1.25) < 1e-9, `half strength: points ×1.25, got ${on.pts / base.pts}`)
  assert.ok(Math.abs(on.tpm / base.tpm - 1.25) < 1e-9)
  assert.ok(Math.abs(on.reb / base.reb - 1) < 1e-9, 'what that team gives up as the league does is left alone')
  // His next game is against someone else: no change.
  assert.ok(Math.abs(plain.outlook(p.id, g2.date)!.box.pts - off.outlook(p.id, g2.date)!.box.pts) < 1e-9)
})
