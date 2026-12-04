/**
 * What a player is expected to do from here: in one game, over a week, over
 * the rest of the season.
 *
 * Three sources, in the order they are trusted for a given day:
 *   1. Sleeper's projection for that date. Sleeper publishes one per player per
 *      game in-season (`/projections/nba/{season}/{week}`), and it moves with
 *      minutes, role and rest — the things a preseason line cannot know.
 *   2. His form: the preseason consensus blended with what he has done this
 *      season (`/stats/nba/{season}/{week}`, Sleeper's dated game log), more of
 *      the season the more games he has played.
 *   3. The preseason consensus alone, before he has played.
 * Whether he plays at all is a separate number, from his injury designation and
 * any return date.
 */
import type { NbaPlayer, PerGame, Shooting } from './types.js'
import { emptyBox, type Box } from './yahooSeason.js'

export interface GameLog {
  id: string
  date: string
  team: string | null
  /** Minutes played. */
  min: number
  box: Box
}

const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : 0)

function boxFromSleeper(s: Record<string, unknown>): Box {
  return {
    fgm: n(s.fgm), fga: n(s.fga), ftm: n(s.ftm), fta: n(s.fta), tpm: n(s.tpm),
    pts: n(s.pts), reb: n(s.reb), ast: n(s.ast), stl: n(s.stl), blk: n(s.blk), to: n(s.to),
  }
}

/** Sleeper's dated game log for a week. Rows with no stats are players who did not play. */
export function parseSleeperLogs(rows: any[]): GameLog[] {
  return (Array.isArray(rows) ? rows : [])
    .filter((r) => r && r.player_id && r.date && r.stats && (n(r.stats.sp) > 0 || n(r.stats.pts) > 0 || n(r.stats.fga) > 0))
    .map((r) => ({ id: String(r.player_id), date: String(r.date), team: r.team ?? null, min: n(r.stats.sp) / 60, box: boxFromSleeper(r.stats) }))
}

const DAY = 86_400_000
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10)
const mondayOf = (d: string) => { const t = Date.parse(d + 'T12:00:00Z'); return isoDay(t - ((new Date(t).getUTCDay() + 6) % 7) * DAY) }

/**
 * Sleeper's basketball weeks: Monday to Sunday, the first the opener's week, seven days each even where Yahoo joins
 * two into one matchup (2026-12-04: the NBA Cup week, Yahoo's 7 ran Nov 30 – Dec 13; Sleeper's 7 and 8 split it, and
 * Yahoo's 8 is Sleeper's 9). `opener` is the season's first day.
 */
export function sleeperWeek(opener: string, date: string): number {
  return Math.floor((Date.parse(date + 'T12:00:00Z') - Date.parse(mondayOf(opener) + 'T12:00:00Z')) / (7 * DAY)) + 1
}

/**
 * Which Sleeper weeks to read today: logs for every week from the first to this one, projections for this one and
 * any later one the matchup still runs into (a joined matchup's second week).
 */
export function sleeperWeeksToRead(opener: string, today: string, matchupEnd: string): { logs: number[]; proj: number[] } {
  const now = sleeperWeek(opener, today), last = Math.max(now, sleeperWeek(opener, matchupEnd))
  return { logs: Array.from({ length: now }, (_, i) => i + 1), proj: Array.from({ length: last - now + 1 }, (_, i) => now + i) }
}

/** A Sleeper week's first and last day. */
export function sleeperWeekDays(opener: string, week: number): { start: string; end: string } {
  const t = Date.parse(mondayOf(opener) + 'T12:00:00Z') + (week - 1) * 7 * DAY
  return { start: isoDay(t), end: isoDay(t + 6 * DAY) }
}

/** Sleeper's projections for each game of a week, keyed `id|date`. */
export function parseSleeperDayProjections(rows: any[]): Map<string, { box: Box; min: number }> {
  const out = new Map<string, { box: Box; min: number }>()
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r?.player_id || !r.date || !r.stats || !(n(r.stats.gp) > 0)) continue
    out.set(`${r.player_id}|${r.date}`, { box: boxFromSleeper(r.stats), min: n(r.stats.sp) / 60 })
  }
  return out
}

/** A projection's per-game line as a box. */
export function perGameBox(p: NbaPlayer): Box {
  const g = p.projection?.perGame, s = p.projection?.shooting
  if (!g || !s) return emptyBox()
  const fga = s.fga ?? 0, fta = s.fta ?? 0
  return {
    fgm: fga * (s.fgPct ?? 0), fga, ftm: fta * (s.ftPct ?? 0), fta,
    tpm: g.tpm, pts: g.pts, reb: g.reb, ast: g.ast, stl: g.stl, blk: g.blk, to: g.to,
  }
}

/**
 * Games of this season it takes to trust them as much as the preseason line.
 * Twelve is where a season's per-game numbers settle for most stats in
 * basketball; minutes settle sooner, shooting much later — but one number keeps
 * the blend explainable.
 */
export const FORM_GAMES = 12
/**
 * Minutes settle much sooner: three games of a new role are as good as the preseason guess (2026-10-25: Kris Dunn,
 * projected for 22 minutes, played 27, 34 and 33 with ten steals, and the app still had him at 22). A game he left
 * early (under half his projected minutes: an injury, fouls) is left out of his minutes.
 */
export const MIN_FORM_GAMES = 3
/**
 * Recent games count more in his minutes: each game half as much as the one eight games later. Backtested over 2025
 * (2026-11-04): minutes error fell from 7.3 to 6.9 a game against the plain average, and the last three alone did
 * no better. His per-minute numbers stay season-long: short windows chase streaks (the last five, 4% worse).
 */
export const MIN_HALF_LIFE = 8

/**
 * The player with his projection moved toward what he has done. Returns him
 * unchanged with no games logged. `gp` is left alone: games left is a separate
 * question (see gamesLeft).
 */
export function withForm(p: NbaPlayer, logs: GameLog[]): NbaPlayer & { formGames: number; recentMin: number | null; seasonMin: number | null } {
  const mine = logs.filter((l) => l.id === p.id).sort((a, b) => a.date.localeCompare(b.date))
  const games = mine.length
  const seasonMin = games ? mine.reduce((s, l) => s + l.min, 0) / games : null
  const last = mine.slice(-5)
  const recentMin = last.length ? last.reduce((s, l) => s + l.min, 0) / last.length : null
  if (!games || !p.projection) return { ...p, formGames: games, recentMin, seasonMin }
  const w = games / (games + FORM_GAMES)
  const tot = mine.reduce((acc, l) => { for (const k of Object.keys(acc) as (keyof Box)[]) acc[k] += l.box[k]; return acc }, emptyBox())
  const g = p.projection.perGame, s = p.projection.shooting
  // Minutes: his real ones, games cut short left out, trusted after a few games. Short games that are most of his
  // games are his role, not games cut short: they count (2026-10-29: Filipowski's 9, 8 and 8 minutes were all left
  // out, and he stayed at a projected 21).
  const short = (l: GameLog) => g.min > 0 && l.min < g.min / 2
  const shorts = mine.filter(short).length
  const full = shorts >= 2 && shorts * 2 > games ? mine : mine.filter((l) => !short(l))
  const decay = (i: number) => 0.5 ** ((full.length - 1 - i) / MIN_HALF_LIFE)
  const realMin = full.length ? full.reduce((t, l, i) => t + decay(i) * l.min, 0) / full.reduce((t, _, i) => t + decay(i), 0) : null
  const wm = full.length / (full.length + MIN_FORM_GAMES)
  const min = realMin == null ? g.min : g.min * (1 - wm) + realMin * wm
  // Per minute: what he does with them, trusted slowly; then times his minutes.
  const played = mine.reduce((t, l) => t + l.min, 0)
  const rate = (prior: number, k: keyof Box) => {
    const pr = g.min > 0 ? prior / g.min : 0
    const real = played > 0 ? tot[k] / played : pr
    return (pr * (1 - w) + real * w) * min
  }
  const perGame: PerGame = {
    min, pts: rate(g.pts, 'pts'), reb: rate(g.reb, 'reb'), ast: rate(g.ast, 'ast'),
    stl: rate(g.stl, 'stl'), blk: rate(g.blk, 'blk'), tpm: rate(g.tpm, 'tpm'), to: rate(g.to, 'to'),
  }
  const fga = rate(s.fga ?? 0, 'fga'), fta = rate(s.fta ?? 0, 'fta')
  // Percentages are blended in makes, weighted by attempts, so a cold week on few shots barely moves them.
  const pct = (prior: number | null, priorAtt: number | null, made: number, att: number) => {
    const pa = (priorAtt ?? 0) * FORM_GAMES, pm = (prior ?? 0) * pa
    return pa + att > 0 ? (pm + made) / (pa + att) : prior
  }
  const shooting: Shooting = {
    fga, fta,
    fgPct: pct(s.fgPct, s.fga, tot.fgm, tot.fga),
    ftPct: pct(s.ftPct, s.fta, tot.ftm, tot.fta),
  }
  return { ...p, projection: { ...p.projection, perGame, shooting }, formGames: games, recentMin, seasonMin }
}

/** Designations from Yahoo and Sleeper, folded into one scale. */
export type Designation = 'healthy' | 'probable' | 'questionable' | 'doubtful' | 'out' | 'injured' | 'suspended' | 'inactive'

export function designation(...codes: (string | null | undefined)[]): Designation {
  let worst: Designation = 'healthy'
  const rank: Designation[] = ['healthy', 'probable', 'questionable', 'doubtful', 'out', 'suspended', 'injured', 'inactive']
  for (const raw of codes) {
    const c = (raw ?? '').trim().toUpperCase()
    let d: Designation = 'healthy'
    if (!c) continue
    if (c === 'P' || c.startsWith('PROB')) d = 'probable'
    else if (c === 'GTD' || c === 'DTD' || c === 'Q' || c.startsWith('QUES') || c.startsWith('DAY')) d = 'questionable'
    else if (c === 'D' || c.startsWith('DOUBT')) d = 'doubtful'
    else if (c === 'O' || c === 'OUT') d = 'out'
    else if (c === 'INJ' || c === 'IL' || c.startsWith('IR')) d = 'injured'
    else if (c.startsWith('SUSP')) d = 'suspended'
    else if (c === 'NA' || c === 'NR' || c.startsWith('INACT')) d = 'inactive'
    if (rank.indexOf(d) > rank.indexOf(worst)) worst = d
  }
  return worst
}

/** Days between two ISO dates. */
export function daysBetween(a: string, b: string): number {
  return dayNumber(b) - dayNumber(a)
}
const dayNumbers = new Map<string, number>()
/** A date's day count since 1970, parsed once: daysBetween runs millions of times in a view. */
function dayNumber(d: string): number {
  let n = dayNumbers.get(d)
  if (n == null) { n = Math.round(Date.parse(d + 'T12:00:00Z') / 86400000); dayNumbers.set(d, n) }
  return n
}

/** Healthy players still sit: rest nights, a tweak nobody reported. */
export const HEALTHY_PLAY = 0.95

/**
 * The chance he plays on `date`, seen from `today`. A designation speaks
 * mostly to the next game; further out it fades toward his usual rate unless
 * there is a return date, which is a floor on the absence.
 */
export function playChance(d: Designation, date: string, today: string, returnDate: string | null = null, outForSeason = false): number {
  if (outForSeason) return 0
  const ahead = daysBetween(today, date)
  if (returnDate && date < returnDate) return 0
  // In the first days after a return date he may still be eased back or sat.
  if (returnDate && daysBetween(returnDate, date) < 4) return 0.5
  switch (d) {
    case 'healthy': return HEALTHY_PLAY
    case 'probable': return ahead <= 0 ? 0.9 : HEALTHY_PLAY
    case 'questionable': return ahead <= 0 ? 0.6 : ahead <= 2 ? 0.8 : 0.9
    case 'doubtful': return ahead <= 0 ? 0.2 : ahead <= 2 ? 0.5 : 0.8
    case 'out': return ahead <= 0 ? 0 : ahead <= 2 ? 0.3 : 0.6
    case 'injured': return returnDate ? 0.7 : ahead <= 6 ? 0.1 : 0.35
    case 'suspended': return ahead <= 0 ? 0 : 0.5
    case 'inactive': return 0
  }
}
