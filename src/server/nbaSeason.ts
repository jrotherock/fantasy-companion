/**
 * Basketball's season on the server: reads Yahoo, Sleeper and CBS for each
 * league and serves the league screen, the home tiles and the alerts.
 *
 * Yahoo's request budget is shared with football (yahooApi.ts keeps the daily
 * cap), so reads are paced by what can change: today's lineup and the
 * scoreboard every ten minutes while games are on, hourly otherwise; rosters
 * every half hour; settings and the calendar once a day; the matchup schedule
 * once a week. Before a league has drafted, one roster read every six hours is
 * enough to notice it has.
 *
 * Sleeper carries the stats: a dated game log per week and per-game
 * projections for every date of the current week, free and keyed by the same
 * player ids as the rest of the basketball data.
 *
 * Test leagues (ids ending -test) never call Yahoo: their snapshot is posted by
 * hand, the same rule as the draft's replays.
 *
 * Routes, under /api/nba/season:
 *   GET  :id                 the league screen
 *   GET  tiles               one tile per league, for the home screen
 *   GET  exposure            players rostered in more than one league
 *   GET  all                 every league's screen and the drafts under way
 *   GET  :id/startsit        two of my players on a day: which to start, how sure (?a=&b=&date=)
 *   POST :id/refresh         read this league again now
 *   POST :id/snapshot        a test league's snapshot, by hand
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { STATE_DIR } from './paths.js'
import * as yahooApi from './yahooApi.js'
import { parseStandings, parseTransactions } from './yahooParse.js'
import type { Alert } from './alerts.js'
import { handReturns, minuteWindows, setMinuteWindow, setReturn, injuryNotesNow, liveDrafts, neverIds, onPreferencesChange, seasonLeagues, seasonPlayers, seasonKeep, seasonPunts, setSeasonKeep, setSeasonPunts } from './nbaDraft.js'
import { parseGameWeeks, parseLeagueRosters, parseNbaScoreboard, parsePlayers, parseRosterDay, parseSeasonSettings } from '../nba/yahooSeason.js'
import { gameDay, parseEspnSchedule, scheduleUpdate } from '../nba/sources.js'
import { parseSleeperDayProjections, parseSleeperLogs, sleeperWeek, sleeperWeekDays, sleeperWeeksToRead, designation, type Designation, type GameLog } from '../nba/outlook.js'
import { diffStatus, type StatusEvent } from '../nba/news.js'
import { buildSeasonView, startSitView, losesStart, pickupAlerts, seasonAlerts, seasonTile, type SeasonTile, type SeasonView } from '../nba/seasonView.js'
import { parseEspnScoreboard, type LiveGame } from '../nba/scores.js'
import type { Allowed } from '../nba/opponent.js'
import { claimsFailedNow, claimsFailedOf, rollWeek, weekOf, yahooSeatsOf, type Fixture, type SeasonLeague, type Snapshot, type WeekDays, type World } from '../nba/inseason.js'
import { daysFrom } from '../nba/week.js'
import { addDays } from '../nba/adds.js'
import type { Box } from '../nba/yahooSeason.js'
import type { Game, NbaPlayer } from '../nba/types.js'
import { CATS } from '../nba/value.js'
import { record, review, type OddsHistory } from '../nba/history.js'
import { headlinesDue, parseHeadlines, searchUrl, SEARCHED, type Headline } from '../nba/headlines.js'

const DATA = 'data/nba'
const DIR = join(STATE_DIR, 'nba-season')
const SEASON = 2026
const MIN = 60_000, HOUR = 60 * MIN

/**
 * The time, which a local test run may set (NBA_NOW, an ISO instant) to show a
 * mid-season screen before the season. Ignored on Railway.
 */
const clock = () => (process.env.NBA_NOW && !process.env.RAILWAY_ENVIRONMENT ? Date.parse(process.env.NBA_NOW) : Date.now())

const file = (name: string) => { mkdirSync(DIR, { recursive: true }); return join(DIR, name) }
const readJson = <T>(path: string, fallback: T): T => {
  try { return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as T : fallback } catch { return fallback }
}

// ── Leagues ──

interface LeagueRow {
  id: string; label: string; leagueKey: string; scoring: 'points' | 'categories'; teams: number
  points?: Record<string, number>; roster: Record<string, number>
  adds?: { perWeek: number | null; season: number | null }; playoffWeeks?: number[]; myTeamId?: string
}

function leagues(): (SeasonLeague & { myTeamId: string | null })[] {
  return (seasonLeagues() as unknown as LeagueRow[]).map((l) => ({
    id: l.id, label: l.label, leagueKey: l.leagueKey, scoring: l.scoring, teams: l.teams,
    points: l.points, roster: l.roster,
    adds: l.adds ?? { perWeek: null, season: null },
    playoffWeeks: l.playoffWeeks ?? [],
    myTeamId: l.myTeamId ?? null,
    sameDayAdds: !!(l as { sameDayAdds?: boolean }).sameDayAdds,
  }))
}

const isTest = (id: string) => id.endsWith('-test')

// ── Snapshots ──

interface Stored extends Snapshot {
  /** When each part was last read, and the last error. */
  parts: Record<string, { at: number; error?: string | null; tried?: number }>
  /** Yahoo's available players by its season rank, with the positions Yahoo seats them at: where a free agent can start. */
  available?: { yahooId: string; name: string; team: string | null; eligible: string[] }[]
}

const emptySnap = (): Stored => ({
  at: 0, settings: null, weeks: [], rosters: [], mineToday: null, scoreboard: [], past: {}, standings: [], waivers: [], transactions: [], parts: {},
})

const snaps = new Map<string, Stored>()
function snapOf(id: string): Stored {
  let s = snaps.get(id)
  if (!s) { s = { ...emptySnap(), ...readJson<Partial<Stored>>(file(`${id}.json`), {}) }; snaps.set(id, s) }
  return s
}
function saveSnap(id: string, s: Stored) {
  s.at = Date.now()
  snaps.set(id, s)
  writeFileSync(file(`${id}.json`), JSON.stringify(s))
  staleView(id)
}

// ── Sleeper: logs, projections, live player file ──

interface SleeperCache { logs: Record<number, { at: number; rows: GameLog[] }>; proj: Record<number, { at: number; rows: [string, { box: Box; min: number }][] }>; players: { at: number; v?: number; byId: Record<string, { team: string | null; injury: string | null }> } | null }
let sleeper: SleeperCache = readJson(file('sleeper.json'), { logs: {}, proj: {}, players: null })
const saveSleeper = () => writeFileSync(file('sleeper.json'), JSON.stringify(sleeper))

async function getJson(url: string): Promise<any> {
  const res = await fetch(url, { headers: { 'user-agent': 'fantasy-companion' } })
  if (!res.ok) throw new Error(`${url} → ${res.status}`)
  return res.json()
}

/**
 * Sleeper's logs and daily projections, by Sleeper's own weeks (seven days, from the opener's Monday), not Yahoo's:
 * Yahoo joins two weeks into one matchup for the NBA Cup, and its numbers run one behind Sleeper's after it
 * (2026-12-04). Projections cover every Sleeper week the matchup in play still has.
 */
async function refreshSleeper(weeks: Snapshot['weeks'], today: string) {
  const opener = [...weeks].map((w) => w[1]).sort()[0]
  if (!opener || today < opener) return
  const current = sleeperWeek(opener, today)
  // The matchup's last day: a joined week runs into Sleeper's next.
  const read = sleeperWeeksToRead(opener, today, weekOf(weeks, today)?.[2] ?? today)
  let changed = false
  for (const w of read.logs) {
    const have = sleeper.logs[w]
    // A finished week never changes once it has been read after it ended.
    const done = w < current && have && have.at > Date.parse(sleeperWeekDays(opener, w).end + 'T23:59:00-05:00') + 12 * HOUR
    if (done) continue
    if (have && Date.now() - have.at < 30 * MIN) continue
    try {
      sleeper.logs[w] = { at: Date.now(), rows: parseSleeperLogs(await getJson(`https://api.sleeper.app/stats/nba/${SEASON}/${w}?season_type=regular`)) }
      changed = true
    } catch (e) { console.warn('nba season: sleeper logs', w, String(e)) }
  }
  const want = read.proj
  const stale = want.some((w) => !sleeper.proj[w] || Date.now() - sleeper.proj[w].at > 2 * HOUR)
  if (stale) {
    try {
      const proj: SleeperCache['proj'] = {}
      for (const w of want) proj[w] = { at: Date.now(), rows: [...parseSleeperDayProjections(await getJson(`https://api.sleeper.app/projections/nba/${SEASON}/${w}?season_type=regular`))] }
      sleeper.proj = proj
      changed = true
    } catch (e) { console.warn('nba season: sleeper projections', String(e)) }
  }
  // v2 keeps released players (an older file left them out): read again at once rather than in three hours.
  if (!sleeper.players || sleeper.players.v !== 2 || Date.now() - sleeper.players.at > 3 * HOUR) {
    try {
      const all = await getJson('https://api.sleeper.app/v1/players/nba')
      const byId: Record<string, { team: string | null; injury: string | null }> = {}
      // An active player with no team has been waived or released (Sleeper's status FA): he is kept, team-less, so his
      // preseason team does not give him its games (2026-10-22: Kevin Porter, cut by Milwaukee, was a Harker stream).
      for (const [id, x] of Object.entries<any>(all)) if (x?.team || x?.injury_status || x?.active) byId[id] = { team: x.team ?? null, injury: x.injury_status ?? null }
      sleeper.players = { at: Date.now(), v: 2, byId }
      changed = true
    } catch (e) { console.warn('nba season: sleeper players', String(e)) }
  }
  if (changed) { saveSleeper(); staleViews() }
}

// ── The world every league shares ──

let schedule: Game[] | null = null
/** The season's games: the server's own copy, kept up from ESPN, else the file built before the season. */
const loadSchedule = (): Game[] => readJson<{ games: Game[] } | null>(file('schedule.json'), null)?.games ?? JSON.parse(readFileSync(`${DATA}/schedule.json`, 'utf8')).games as Game[]
let scheduleAt = 0

/** ESPN's schedule, twice a day: games it adds in season (the NBA Cup's) count once it lists them. */
async function refreshSchedule() {
  if (process.env.NBA_NOW && !process.env.RAILWAY_ENVIRONMENT) return
  if (Date.now() - scheduleAt < 12 * HOUR) return
  scheduleAt = Date.now()
  try {
    const res = await fetch(`https://lm-api-reads.fantasy.espn.com/apis/v3/games/fba/seasons/${SEASON + 1}?view=proTeamSchedules_wl`, { headers: { 'User-Agent': 'fantasy-companion' } })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    schedule ??= loadSchedule()
    const next = scheduleUpdate(schedule, parseEspnSchedule(await res.json()), gameDay(clock()))
    if (!next) throw new Error('short schedule, kept the one we had')
    if (JSON.stringify(next) === JSON.stringify(schedule)) return
    schedule = next
    writeFileSync(file('schedule.json'), JSON.stringify({ built: new Date().toISOString(), games: next }))
    staleViews()
  } catch (e) {
    console.warn('nba schedule:', String((e as Error)?.message ?? e))
  }
}
/** Last season's opponent totals, read once (src/nba/opponent.ts). */
let opponentPrior: Allowed | null | undefined
let noise: World['noise'] | null = null

/** Yahoo's positions for each player, from my real leagues' rosters and Yahoo's lists of available players. */
const yahooSeats = (players: NbaPlayer[]) =>
  // A -test league's rosters are made up from the player file, so say nothing about Yahoo's positions.
  yahooSeatsOf(players, leagues().filter((l) => !isTest(l.id)).flatMap((l) => { const s = snapOf(l.id); return [...s.rosters.flatMap((r) => r.players), ...(s.available ?? [])] }))

function world(leagueId: string): World {
  opponentPrior ??= existsSync(`${DATA}/opponent-2025.json`) ? JSON.parse(readFileSync(`${DATA}/opponent-2025.json`, 'utf8')) as Allowed : null
  schedule ??= loadSchedule()
  noise ??= { sdWeekly: Object.fromEntries(Object.entries<any>(JSON.parse(readFileSync(`${DATA}/category-noise.json`, 'utf8')).raw).map(([k, v]) => [k, v.sdWeekly])) as any }
  const live = sleeper.players?.byId ?? {}
  // The player file was built before the season; Sleeper's live file has today's team and designation.
  const players: NbaPlayer[] = seasonPlayers(leagueId).map((p) => {
    const l = live[p.id]
    if (!l) return p
    return { ...p, team: l.team, injury: l.injury ? { status: l.injury, body: p.injury?.body ?? null, notes: p.injury?.notes ?? null } : null }
  })
  const now = clock()
  return {
    seats: yahooSeats(players),
    players,
    logs: Object.values(sleeper.logs).flatMap((x) => x.rows),
    dayProj: new Map(Object.values(sleeper.proj).flatMap((x) => x.rows)),
    injuries: injuryNotesNow(),
    returns: handReturns(),
    windows: minuteWindows(),
    schedule,
    noise: noise!,
    never: neverIds(leagueId),
    now,
    today: gameDay(now),
    scores: scores?.date === gameDay(now) ? scores.games : [],
    opponentPrior,
  }
}

// ── Tonight's scores and clocks (ESPN's public scoreboard; scores only) ──

let scores: { date: string; at: number; games: LiveGame[] } | null = null

/** Today's games as they stand: every minute while games are on, every ten otherwise. A local test run reads none. */
async function refreshScores() {
  if (process.env.NBA_NOW && !process.env.RAILWAY_ENVIRONMENT) return
  const today = gameDay(clock())
  if (scores && scores.date === today && Date.now() - scores.at < (gamesOn() ? MIN : 10 * MIN) - 5000) return
  try {
    const res = await fetch(`https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${today.replaceAll('-', '')}`, { headers: { 'User-Agent': 'fantasy-companion' } })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const games = parseEspnScoreboard(await res.json())
    const changed = JSON.stringify(games) !== JSON.stringify(scores?.date === today ? scores.games : null)
    scores = { date: today, at: Date.now(), games }
    if (changed) staleViews()
  } catch (e) {
    console.warn('nba scores:', String((e as Error)?.message ?? e))
    if (scores) scores.at = Date.now()
  }
}

// ── Status changes, for the news ──

interface StatusStore { last: Record<string, Designation>; events: StatusEvent[] }
let status: StatusStore = readJson(file('status.json'), { last: {}, events: [] })

/** Designations from every roster plus Sleeper's file; a change since the last read is news. */
function noteStatuses() {
  const cur: Record<string, Designation> = {}
  const live = sleeper.players?.byId ?? {}
  for (const [id, x] of Object.entries(live)) cur[id] = designation(x.injury)
  const ev = diffStatus(status.last, cur, Date.now())
  if (!Object.keys(status.last).length) { status = { last: cur, events: [] }; writeFileSync(file('status.json'), JSON.stringify(status)); return }
  if (ev.length || Object.keys(cur).length !== Object.keys(status.last).length) {
    status = { last: cur, events: [...status.events, ...ev].filter((e) => Date.now() - e.at < 4 * 24 * HOUR) }
    writeFileSync(file('status.json'), JSON.stringify(status))
    if (ev.length) staleViews()
  }
}

// ── Yahoo reads ──

/** Whether games are on or about to be: the first tip an hour away until three hours after the last. */
function gamesOn(now = clock()): boolean {
  schedule ??= loadSchedule()
  const today = gameDay(now)
  const tips = schedule.filter((g) => g.date === today && g.tip).map((g) => Date.parse(g.tip!))
  if (!tips.length) return false
  return now >= Math.min(...tips) - HOUR && now <= Math.max(...tips) + 3 * HOUR
}

type Part = 'settings' | 'weeks' | 'rosters' | 'today' | 'tomorrow' | 'scoreboard' | 'standings' | 'waivers' | 'transactions' | 'pending' | 'past' | 'fixtures' | 'weekDays' | 'available'

function every(part: Part, drafted: boolean, live: boolean): number {
  if (!drafted) return part === 'rosters' || part === 'settings' || part === 'weeks' ? 6 * HOUR : Infinity
  switch (part) {
    case 'settings': case 'weeks': return 24 * HOUR
    case 'rosters': return live ? 15 * MIN : 30 * MIN
    case 'today': case 'scoreboard': return live ? 10 * MIN : HOUR
    case 'standings': return 3 * HOUR
    case 'waivers': return 2 * HOUR
    case 'available': return 12 * HOUR
    case 'transactions': return HOUR
    case 'pending': return live ? 15 * MIN : 30 * MIN
    case 'past': return 12 * HOUR
    case 'fixtures': return 7 * 24 * HOUR
    case 'weekDays': return live ? 10 * MIN : HOUR
    case 'tomorrow': return HOUR
  }
}

async function readLeague(l: SeasonLeague & { myTeamId: string | null }, force = false): Promise<void> {
  if (isTest(l.id) || !yahooApi.connected() || yahooApi.replaying()) return
  const s = snapOf(l.id)
  const drafted = s.rosters.some((r) => r.players.length > 0)
  const live = gamesOn()
  const key = l.leagueKey, gameKey = key.split('.')[0]
  const today = gameDay(Date.now())
  let changed = false
  const due = (p: Part) => {
    const st = s.parts[p]
    if (force) return true
    if (st?.error && st.tried && Date.now() - st.tried < 15 * MIN) return false
    return !st?.at || Date.now() - st.at >= every(p, drafted, live)
  }
  const run = async (p: Part, f: () => Promise<void>) => {
    if (!due(p)) return
    try { await f(); s.parts[p] = { at: Date.now() }; changed = true }
    catch (e) {
      s.parts[p] = { ...(s.parts[p] ?? { at: 0 }), error: String((e as Error)?.message ?? e), tried: Date.now() }
      changed = true
      // A refusal or the budget stops this round; the next one will try again.
      if (e instanceof yahooApi.YahooError && ['rate-limited', 'budget', 'auth'].includes(e.kind)) throw e
    }
  }
  try {
    await run('settings', async () => { s.settings = parseSeasonSettings(await yahooApi.call(`league/${key}/settings`, { by: 'nba-season' })) })
    await run('weeks', async () => { s.weeks = parseGameWeeks(await yahooApi.call(`game/${gameKey}/game_weeks`, { by: 'nba-season' })) })
    await run('rosters', async () => { s.rosters = parseLeagueRosters(await yahooApi.call(`league/${key}/teams/roster`, { by: 'nba-season' })) })
    const mine = s.rosters.find((r) => r.team.mine)?.team ?? s.rosters.find((r) => r.team.id === l.myTeamId)?.team
    if (s.rosters.some((r) => r.players.length) && mine) {
      await run('today', async () => { s.mineToday = parseRosterDay(await yahooApi.call(`team/${mine.key}/roster;date=${today}/players/stats;type=date;date=${today}`, { by: 'nba-season' })) })
      // Tomorrow's lineup as set, hourly: what to warn about a day ahead.
      await run('tomorrow', async () => {
        const d = addDays(today, 1)
        const day = parseRosterDay(await yahooApi.call(`team/${mine.key}/roster;date=${d}/players/stats;type=date;date=${d}`, { by: 'nba-season' }))
        s.mineTomorrow = day ? { ...day, date: d } : null
      })
      await run('scoreboard', async () => { s.scoreboard = parseNbaScoreboard(await yahooApi.call(`league/${key}/scoreboard`, { by: 'nba-season' })) })
      // The week day by day, mine and my opponent's: who sat where and what each line was, so the week screen can show
      // what has counted so far. A finished day is read once after it ends; today's is re-read while games are on (mine
      // comes from today's read). Two calls a day at most per league.
      await run('weekDays', async () => {
        const m = s.scoreboard.find((x) => x.sides.some((sd) => sd.id === mine.id))
        if (!m?.start || !m.end) return
        const wd: WeekDays = s.weekDays?.week === m.week ? s.weekDays : { week: m.week, teams: {} }
        for (const team of m.sides) {
          const got = (wd.teams[team.id] ??= {})
          for (const d of daysFrom(m.start, m.end, m.start)) {
            if (d > today) break
            const settled = Date.parse(`${addDays(d, 1)}T09:00:00Z`)
            if (d < today && (got[d]?.at ?? 0) >= settled) continue
            if (d === today && team.id === mine.id) continue
            const day = parseRosterDay(await yahooApi.call(`team/${team.key}/roster;date=${d}/players/stats;type=date;date=${d}`, { by: 'nba-season' }))
            if (day) got[d] = { ...day, date: d, at: Date.now() }
          }
        }
        s.weekDays = wd
      })
      await run('standings', async () => { s.standings = parseStandings(leagueBody(await yahooApi.call(`league/${key}/standings`, { by: 'nba-season' }))) })
      await run('waivers', async () => { s.waivers = parsePlayers(await yahooApi.call(`league/${key}/players;status=W;count=25`, { by: 'nba-season' })).map((p) => p.yahooId) })
      // The top hundred available, twice a day: the positions Yahoo seats each at (four calls).
      await run('available', async () => {
        const got: NonNullable<Stored['available']> = []
        for (let start = 0; start < 100; start += 25) {
          const ps = parsePlayers(await yahooApi.call(`league/${key}/players;status=A;sort=AR;start=${start};count=25`, { by: 'nba-season' }))
          got.push(...ps.map((p) => ({ yahooId: p.yahooId, name: p.name, team: p.team, eligible: p.eligible })))
          if (ps.length < 25) break
        }
        s.available = got
      })
      await run('transactions', async () => { s.transactions = parseTransactions(leagueBody(await yahooApi.call(`league/${key}/transactions;types=add,drop,trade;count=25`, { by: 'nba-season' }))) })
      // My pending waiver claims (Yahoo shows a team's own), planned as if they clear (2026-10-27: "why can't the app
      // read and understand claims I've put in?"). One gone: cleared if the player came to me, else it failed.
      await run('pending', async () => {
        if (!l.myTeamId) return
        const before = s.pending ?? []
        const now = parseTransactions(leagueBody(await yahooApi.call(`league/${key}/transactions;types=waiver;team_key=${key}.t.${l.myTeamId}`, { by: 'nba-season' })))
          .filter((t) => t.status === 'pending')
        const gone = before.filter((b) => !now.some((n) => n.key === b.key))
        if (gone.length) {
          s.transactions = parseTransactions(leagueBody(await yahooApi.call(`league/${key}/transactions;types=add,drop,trade;count=25`, { by: 'nba-season' })))
          s.claimsFailed = [...(s.claimsFailed ?? []), ...claimsFailedOf(gone, s.transactions, l.myTeamId, Date.now())]
        }
        s.claimsFailed = claimsFailedNow(s, today)
        s.pending = now
      })
      await run('past', async () => {
        const current = weekOf(s.weeks, today)?.[0] ?? 0
        // Finished weeks are read once each.
        for (let w = 1; w < current; w++) {
          if (s.past[w]?.length && s.past[w].every((m) => m.status === 'postevent')) continue
          s.past[w] = parseNbaScoreboard(await yahooApi.call(`league/${key}/scoreboard;week=${w}`, { by: 'nba-season' }))
        }
      })
      // Who plays whom every week left in the regular season, for judging a season pickup week by week. The
      // schedule is set before the season, so once a week is enough; it stops at the playoffs. Kept week by week:
      // a read the budget stops keeps what it has, and the next goes on from there (2026-10-19: the public league's
      // nineteen weeks never finished in one round, and each try threw away what it had read).
      await run('fixtures', async () => {
        const current = weekOf(s.weeks, today)?.[0] ?? 1
        const last = s.settings?.playoffStartWeek ? s.settings.playoffStartWeek - 1 : s.weeks.length
        const have = new Map((s.fixtures ?? []).map((f) => [f.week, f]))
        for (let w = current; w <= last; w++) {
          const known = have.get(w)
          if (known?.at && Date.now() - known.at < 6 * 24 * HOUR) continue
          const ms = parseNbaScoreboard(await yahooApi.call(`league/${key}/scoreboard;week=${w}`, { by: 'nba-season' })).filter((m) => !m.playoffs && !m.consolation && m.sides.length === 2)
          if (!ms.length || !ms[0].start || !ms[0].end) break
          have.set(w, { week: w, start: ms[0].start, end: ms[0].end, pairs: ms.map((m) => [m.sides[0].id, m.sides[1].id] as [string, string]), at: Date.now() })
          s.fixtures = [...have.values()].sort((a, b) => a.week - b.week)
        }
      })
    }
  } catch (e) {
    console.warn(`nba season: ${l.id} stopped: ${String((e as Error)?.message ?? e)}`)
  }
  if (changed) saveSnap(l.id, s)
}

/** The body of a single-league answer, for football's parsers that take one. */
function leagueBody(json: any): Record<string, any> {
  const l = json?.fantasy_content?.league
  if (!Array.isArray(l)) return {}
  const out: Record<string, any> = {}
  for (const part of l.slice(1)) if (part && typeof part === 'object' && !Array.isArray(part)) Object.assign(out, part)
  return out
}

// ── Views ──

/**
 * Each league's screen as last worked out. Working one out takes a second or more and holds up every other request,
 * so a screen is served as it stands and worked out again behind it: when what it rests on changes (Yahoo, Sleeper,
 * scores, statuses), when it is two minutes old, and every minute for every league, so opening the app finds it ready
 * (2026-10-22: the home screen and a league page took 4-5 seconds whenever nobody had looked in two minutes).
 */
const views = new Map<string, { at: number; view: SeasonView; stale?: boolean }>()
// Your lists or your view of a player changed: every league's screen is worked out again on its next read, not
// served as it was, since you are looking for the change.
onPreferencesChange(() => views.clear())
/** A view goes stale on its own: games tip, and a lineup move stops being possible. */
const VIEW_TTL = 2 * MIN
const staleView = (id: string) => { const v = views.get(id); if (v) v.stale = true }
const staleViews = () => { for (const v of views.values()) v.stale = true }
const fresh = (v: { at: number; stale?: boolean }) => !v.stale && Date.now() - v.at < VIEW_TTL

function buildView(l: SeasonLeague & { myTeamId: string | null }): SeasonView {
  // After a matchup week's last game, the screens plan the next week.
  const snap = snapOf(l.id), w = world(l.id)
  const rolled = rollWeek(snap, w)
  const view = buildSeasonView({ ...l, punts: seasonPunts(l.id), keep: seasonKeep(l.id) }, rolled?.snap ?? snap, rolled?.world ?? w, status.events)
  attachHeadlines(view)
  views.set(l.id, { at: Date.now(), view })
  saveOdds(l.id, view)
  return view
}

// ── The latest news on my players whose status is in doubt (src/nba/headlines.ts) ──

let news: Record<string, { at: number; items: Headline[] }> | null = null
const newsFile = () => file('headlines.json')
const newsNow = () => (news ??= readJson<Record<string, { at: number; items: Headline[] }>>(newsFile(), {}))
function attachHeadlines(view: SeasonView) {
  const n = newsNow()
  for (const rows of [view.lineup?.rows ?? [], view.tomorrow?.rows ?? []]) for (const r of rows) {
    const h = SEARCHED.has(r.status) ? n[r.id]?.items : undefined
    if (h?.length) r.headlines = h
  }
}
/**
 * One pass: every player of mine, in any league, listed anything but healthy, searched where due (more often as his
 * tip nears), one at a time, a couple of seconds apart. Screens are worked out again when anything new came in.
 */
let newsBusy = false
async function refreshHeadlines() {
  if (newsBusy || (process.env.NBA_NOW && !process.env.RAILWAY_ENVIRONMENT)) return
  newsBusy = true
  try {
    const n = newsNow(), now = Date.now()
    const who = new Map<string, { name: string; team: string | null; tip: number | null }>()
    for (const l of leagues().filter((x) => !isTest(x.id))) {
      for (const r of views.get(l.id)?.view.lineup?.rows ?? []) {
        if (!SEARCHED.has(r.status)) continue
        const tip = r.game?.tip ? Date.parse(r.game.tip) : null
        const had = who.get(r.id)
        who.set(r.id, { name: r.name, team: views.get(l.id)?.view.players[r.id]?.team ?? null, tip: had?.tip ?? tip })
      }
    }
    let changed = false, fetched = false
    for (const [id, p] of who) {
      if (!headlinesDue(now, n[id]?.at ?? null, p.tip)) continue
      try {
        const res = await fetch(searchUrl(p.name), { headers: { 'user-agent': 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/128 Safari/537.36' } })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const items = parseHeadlines(await res.text(), p.name, Date.now(), p.team)
        if (JSON.stringify(items) !== JSON.stringify(n[id]?.items ?? [])) changed = true
        n[id] = { at: Date.now(), items }
        fetched = true
      } catch (e) { console.warn('nba headlines:', p.name, String((e as Error)?.message ?? e)) }
      await new Promise((r) => setTimeout(r, 2_000))
    }
    // Nobody kept past a week since his last search.
    for (const id of Object.keys(n)) if (now - n[id].at > 7 * 24 * HOUR) { delete n[id]; changed = true }
    if (changed || fetched) writeFileSync(newsFile(), JSON.stringify(n))
    if (changed) staleViews()
  } finally { newsBusy = false }
}

// ── What each screen said, day by day (src/nba/history.ts) ──

let odds: OddsHistory | null = null
let oddsWritten = 0
const oddsFile = () => file('odds-history.json')
function saveOdds(id: string, view: SeasonView) {
  if (isTest(id) && !showTest()) return
  odds ??= readJson<OddsHistory>(oddsFile(), {})
  try {
    const had = Object.keys(odds[id] ?? {}).length
    // Written at most every few minutes (a view is worked out again every minute while games are on), and at once
    // for a new day, so the morning's first read is never lost to a restart.
    if (record(odds, id, view, clock()) && (Object.keys(odds[id] ?? {}).length !== had || Date.now() - oddsWritten > 3 * MIN)) {
      writeFileSync(oddsFile(), JSON.stringify(odds)); oddsWritten = Date.now()
    }
  } catch (e) { console.warn('nba odds history:', id, String((e as Error)?.message ?? e)) }
}
/** A league's days read back: each week from its first read, and the saved lines against the games played. */
export function oddsReview(id: string) {
  odds ??= readJson<OddsHistory>(oddsFile(), {})
  const l = leagues().find((x) => x.id === id)
  return review(odds[id], Object.values(sleeper.logs).flatMap((x) => x.rows), l?.scoring === 'points' ? l.points ?? null : null)
}

const queued = new Set<string>()
/** Works a league's screen out again on a later turn of the event loop, one league a turn, so requests get in between. */
function rebuildSoon(id: string) {
  if (queued.has(id)) return
  queued.add(id)
  setImmediate(() => {
    queued.delete(id)
    const l = leagues().find((x) => x.id === id)
    const v = views.get(id)
    if (!l || (v && fresh(v))) return
    try { buildView(l) } catch (e) { console.warn('nba season view:', id, String((e as Error)?.message ?? e)) }
  })
}

export function seasonView(id: string): SeasonView | null {
  const l = leagues().find((x) => x.id === id)
  if (!l) return null
  const cached = views.get(id)
  if (cached) {
    if (!fresh(cached)) rebuildSoon(id)
    return cached.view
  }
  return buildView(l)
}

/** Every real league's screen kept ready: those out of date are worked out again, one at a time. */
function warmViews() {
  for (const l of leagues()) if (!isTest(l.id) || showTest()) { const v = views.get(l.id); if (!v || !fresh(v)) rebuildSoon(l.id) }
}

/** Test leagues show on the home screen only in a local test run (NBA_NOW set), never in production. */
const showTest = () => !!process.env.NBA_NOW && !process.env.RAILWAY_ENVIRONMENT

export function seasonTiles(): SeasonTile[] {
  const live = new Map(liveDrafts(showTest()).filter((d) => !d.mock).map((d) => [d.id, d]))
  return leagues().filter((l) => !isTest(l.id) || showTest()).map((l) => {
    const t = seasonTile(seasonView(l.id)!, clock())
    // A draft under way outranks everything else the league could say.
    return live.has(l.id) ? { ...t, urgency: 'act' as const, action: 'Resume draft', why: 'Your draft is under way', link: `/nba/draft/${l.id}` } : t
  })
}

/** Every league's whole screen, for the cross-league News and Moves tabs, and the drafts under way. */
export function seasonAll(): { views: SeasonView[]; drafts: ReturnType<typeof liveDrafts> } {
  const views = leagues().filter((l) => !isTest(l.id) || showTest()).map((l) => seasonView(l.id)!).filter(Boolean)
  return { views, drafts: liveDrafts(showTest()) }
}

// ── Across leagues ──

export interface Exposure {
  playerId: string
  name: string
  leagues: { id: string; label: string; starting: boolean }[]
  status: Designation
  gameToday: boolean
}

export function exposure(): Exposure[] {
  const by = new Map<string, Exposure>()
  for (const l of leagues().filter((x) => !isTest(x.id))) {
    const v = seasonView(l.id)
    if (!v?.lineup) continue
    for (const r of v.lineup.rows) {
      const e = by.get(r.id) ?? { playerId: r.id, name: r.name, leagues: [], status: r.status, gameToday: !!r.game }
      e.leagues.push({ id: l.id, label: l.label, starting: !!r.slot && !['BN', 'IL', 'IL+'].includes(r.slot) })
      by.set(r.id, e)
    }
  }
  return [...by.values()].filter((e) => e.leagues.length > 1).sort((a, b) => b.leagues.length - a.leagues.length || a.name.localeCompare(b.name))
}

// ── Alerts ──

/**
 * What is worth a notification, from every basketball league. Football's
 * budget decides which get through (alerts.ts); these only say what each
 * costs to miss. A start lost tonight in a close week is the expensive one.
 */
export function nbaAlerts(now = clock()): Alert[] {
  const out: Alert[] = []
  for (const l of leagues().filter((x) => !isTest(x.id))) {
    const v = seasonView(l.id)
    if (!v || v.phase !== 'season') continue
    const name = (id: string | null) => (id ? v.players[id]?.name ?? id : '')
    const win = v.week?.odds?.win ?? v.week?.points?.win ?? 0.5
    const close = win > 0.2 && win < 0.8
    for (const m of v.lineup?.moves ?? []) {
      const by = m.by ? Date.parse(m.by) : null
      if (by == null || by - now > 2 * HOUR || by < now) continue
      if (!losesStart(m)) continue
      out.push({
        id: `nba-lineup:${l.id}:${v.today}:${m.start}`,
        leagueId: l.id, rule: 'nba-lineup',
        headline: `${l.label}: start ${name(m.start)}${m.bench ? ` for ${name(m.bench)}` : ''}`,
        detail: `${m.why}. Locks at tip.`,
        consequence: close ? 70 : 50,
        deadline: by,
        link: `/nba/league/${l.id}`,
        playerId: m.start,
      })
    }
    // Tomorrow's lineup as set loses starts: said once tonight has nothing left to set (every game of mine has tipped,
    // or none tonight). The id is the one tomorrow's own lineup alert would have, so it is not said twice.
    const tonightLeft = (v.lineup?.rows ?? []).some((r) => r.game && !r.game.started)
    if (v.tomorrow && !tonightLeft) {
      for (const m of v.tomorrow.moves.filter(losesStart)) {
        out.push({
          id: `nba-lineup:${l.id}:${v.tomorrow.date}:${m.start}`,
          leagueId: l.id, rule: 'nba-lineup',
          headline: `${l.label}: tomorrow, start ${name(m.start)}${m.bench ? ` for ${name(m.bench)}` : ''}`,
          detail: `${m.why}. Set it any time before his tip.`,
          consequence: close ? 60 : 45,
          deadline: m.by ? Date.parse(m.by) : null,
          link: `/nba/league/${l.id}`,
          playerId: m.start,
        })
      }
    }
    // My players' news that got worse: an injury, a downgrade, a lost role. Worth knowing the day it happens.
    for (const n of v.news) {
      if (n.whose !== 'mine' || n.kind !== 'worse') continue
      out.push({
        id: `nba-news:${l.id}:${n.key}`,
        leagueId: l.id, rule: 'nba-news',
        headline: `${l.label}: ${n.headline}`,
        detail: n.detail,
        consequence: close ? 60 : 45,
        deadline: null,
        link: `/nba/league/${l.id}`,
        playerId: n.playerId,
      })
    }
    // New pickups worth knowing about without opening the screen: the best season move, pair and stream.
    out.push(...pickupAlerts(v, `/nba/league/${l.id}`))
    // Questionable starters, IL changes with the move made for you, claims, the week ahead and its best adds, roles.
    out.push(...seasonAlerts(v, now))
  }
  // A player who starts in both leagues ruled out tonight.
  for (const e of exposure()) {
    if (!e.gameToday || !['out', 'injured', 'suspended'].includes(e.status)) continue
    if (e.leagues.filter((x) => x.starting).length < 2) continue
    out.push({
      id: `nba-exposure:${e.playerId}:${gameDay(now)}`,
      leagueId: e.leagues[0].id, rule: 'nba-exposure',
      headline: `${e.name} is ${e.status} — he starts in both basketball leagues`,
      detail: e.leagues.map((x) => x.label).join(' and '),
      consequence: 75,
      deadline: null,
      link: `/nba/league/${e.leagues[0].id}`,
      playerId: e.playerId,
    })
  }
  return out
}

// ── The loop ──

let timer: ReturnType<typeof setTimeout> | null = null
let running = false

async function round() {
  if (running) return
  running = true
  try {
    for (const l of leagues()) await readLeague(l)
    const weeks = leagues().map((l) => snapOf(l.id).weeks).find((w) => w.length) ?? []
    // Sleeper only matters once there is a season to read.
    if (weeks.length) await refreshSleeper(weeks, gameDay(Date.now()))
    noteStatuses()
  } catch (e) {
    console.warn('nba season round failed:', String((e as Error)?.message ?? e))
  } finally {
    running = false
  }
}

export function startNbaSeason() {
  if (timer) return
  const scoreTick = async () => {
    await refreshScores()
    setTimeout(scoreTick, gamesOn() ? MIN : 10 * MIN)
  }
  setTimeout(scoreTick, 5_000)
  const tick = async () => {
    await round()
    timer = setTimeout(tick, gamesOn() ? 5 * MIN : 15 * MIN)
  }
  timer = setTimeout(tick, 20_000)
  setTimeout(warmViews, 30_000)
  setInterval(warmViews, MIN).unref?.()
  setTimeout(() => void refreshSchedule(), 10_000)
  setInterval(() => void refreshSchedule(), HOUR).unref?.()
  setTimeout(() => void refreshHeadlines(), 90_000)
  setInterval(() => void refreshHeadlines(), 10 * MIN).unref?.()
}

// ── Routes ──

type Json = (res: any, code: number, body: unknown) => void

export async function handleNbaSeason(parts: string[], req: any, res: any, json: Json, body: (req: any) => Promise<any>): Promise<boolean> {
  if (parts[0] !== 'api' || parts[1] !== 'nba' || parts[2] !== 'season') return false
  const [, , , id, action] = parts
  if (req.method === 'GET' && id === 'tiles') { json(res, 200, seasonTiles()); return true }
  if (req.method === 'GET' && id === 'exposure') { json(res, 200, exposure()); return true }
  if (req.method === 'GET' && id === 'all') { json(res, 200, seasonAll()); return true }
  const l = leagues().find((x) => x.id === id)
  if (!l) { json(res, 404, { error: 'no such league' }); return true }
  if (req.method === 'GET' && !action) { json(res, 200, seasonView(id)); return true }
  if (req.method === 'GET' && action === 'review') { json(res, 200, oddsReview(id)); return true }
  if (req.method === 'GET' && action === 'startsit') {
    // Two of my players on a day (?a=&b=&date=, app ids; date defaults to today): which to start, how sure.
    const q = new URL(req.url ?? '', 'http://x').searchParams
    const a = q.get('a'), b = q.get('b'), date = q.get('date')
    if (!a || !b || (date && !/^\d{4}-\d{2}-\d{2}$/.test(date))) { json(res, 400, { error: 'a and b (player ids), date YYYY-MM-DD' }); return true }
    const snap = snapOf(l.id), w = world(l.id)
    const rolled = rollWeek(snap, w)
    const out = startSitView({ ...l, punts: seasonPunts(l.id), keep: seasonKeep(l.id) }, rolled?.snap ?? snap, rolled?.world ?? w, a, b, date ?? (rolled?.world ?? w).today)
    json(res, 'error' in out ? 400 : 200, out)
    return true
  }
  if (req.method === 'POST' && action === 'minutes') {
    // A player's minutes for a stretch ({playerId, min, until}; min null clears it), in every league.
    const b = await body(req)
    const clear = b?.min == null
    const min = Number(b?.min), until = String(b?.until ?? '')
    if (!b?.playerId || (!clear && (!Number.isFinite(min) || min < 0 || min > 48 || !/^\d{4}-\d{2}-\d{2}$/.test(until)))) { json(res, 400, { error: 'playerId, min (0-48) and until (YYYY-MM-DD)' }); return true }
    if (!setMinuteWindow(String(b.playerId), clear ? null : { min, until })) { json(res, 400, { error: 'unknown player' }); return true }
    views.clear()
    json(res, 200, { ok: true })
    return true
  }
  if (req.method === 'POST' && action === 'return') {
    // When a player is expected back ({playerId, date}; date null goes back to CBS's), in every league.
    const b = await body(req)
    const date = b?.date == null || b.date === '' ? null : String(b.date)
    if (!b?.playerId || (date && !/^\d{4}-\d{2}-\d{2}$/.test(date))) { json(res, 400, { error: 'playerId and date (YYYY-MM-DD or null)' }); return true }
    if (!setReturn(String(b.playerId), date)) { json(res, 400, { error: 'unknown player' }); return true }
    views.clear()
    json(res, 200, { ok: true })
    return true
  }
  if (req.method === 'POST' && action === 'keep') {
    // A player you will not drop in this league ({playerId, keep}); every screen is worked out again.
    const b = await body(req)
    if (!b?.playerId) { json(res, 400, { error: 'playerId' }); return true }
    if (!setSeasonKeep(id, String(b.playerId), b.keep !== false)) { json(res, 400, { error: 'unknown player' }); return true }
    views.delete(id)
    json(res, 200, seasonView(id))
    return true
  }
  if (req.method === 'POST' && action === 'punts') {
    // The categories you are punting in this league; [] clears them. Every screen is worked out again.
    const b = await body(req)
    const punts = Array.isArray(b?.punts) ? b.punts.map(String) : null
    if (!punts || punts.some((c: string) => !(CATS as string[]).includes(c))) { json(res, 400, { error: `punts is a list of ${CATS.join(', ')}` }); return true }
    if (l.scoring !== 'categories') { json(res, 400, { error: 'a points league has no categories to punt' }); return true }
    setSeasonPunts(id, CATS.filter((c) => punts.includes(c)))
    views.delete(id)
    json(res, 200, seasonView(id))
    return true
  }
  if (req.method === 'POST' && action === 'refresh') {
    await readLeague(l, true)
    views.delete(id)
    json(res, 200, seasonView(id))
    return true
  }
  if (req.method === 'POST' && action === 'snapshot') {
    // Only a test league takes a hand-made snapshot: a real league is read from Yahoo.
    if (!isTest(id)) { json(res, 400, { error: 'only -test leagues take a snapshot by hand' }); return true }
    const b = await body(req)
    saveSnap(id, { ...emptySnap(), ...b, parts: {} })
    if (b.sleeperLogs) { sleeper.logs = { 1: { at: Date.now(), rows: b.sleeperLogs } }; views.clear() }
    if (b.statusEvents) status.events = b.statusEvents
    views.delete(id)
    json(res, 200, seasonView(id))
    return true
  }
  json(res, 405, { error: 'method' })
  return true
}
