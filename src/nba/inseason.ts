/**
 * One basketball league's season, as a screen: today's lineup, the week's
 * matchup, adds, news. Pure: the server reads Yahoo, Sleeper and CBS and hands
 * the answers in; this works out what they mean.
 *
 * Football's cockpit answers "which league needs me"; basketball asks it every
 * day, because lineups are daily. So the first thing this says is whether
 * tonight's lineup is right, and the second is where the week can still be won.
 */
import type { YPlayer, YStanding, YTransaction } from '../server/yahooParse.js'
import type { NbaPlayer, Game, YahooWeek } from './types.js'
import { easternDate, type InjuryNote } from './sources.js'
import { NameIndex } from './join.js'
import { CATS, categoryZ, type Cat } from './value.js'
import { rankPlayers, type PlayerRanks } from './ranks.js'
import { addBox, emptyBox, type Box, type NbaMatchup, type RosterDay, type SeasonSettings, type Side, type TeamMeta } from './yahooSeason.js'
import { daysFrom, fits, projectWeek, seat, startingSeats, type GameOutlook, type Man, type WeekOutlook } from './week.js'
import { categoryWeek, pointsOf, pointsWeek, type PointsOdds, type SideOutlook, type WeekOdds, type Weights } from './matchup.js'
import { againstTeam, allowedFrom, groupOf, OPP_STRENGTH, type Allowed } from './opponent.js'
import { daysBetween, designation, HEALTHY_PLAY, perGameBox, playChance, withForm, type Designation, type GameLog } from './outlook.js'
import { typicalWeek, type Member, type Noise } from './strength.js'
import { teamGame, type LiveGame } from './scores.js'

export interface SeasonLeague {
  id: string
  label: string
  leagueKey: string
  scoring: 'points' | 'categories'
  points?: Weights
  teams: number
  roster: Record<string, number>
  adds: { perWeek: number | null; season: number | null }
  playoffWeeks: number[]
  /** Categories you are punting (preferences, set on the Adds screen): moves are judged as if they cannot move them. */
  punts?: Cat[]
  /** Player ids you will not drop (preferences, set on the Adds screen): never offered as a drop. */
  keep?: string[]
  /** A free agent added today plays today, if his game has not started (Yahoo's same-day adds). */
  sameDayAdds?: boolean
}

/** What the server has read from Yahoo for one league. */
export interface Snapshot {
  at: number
  settings: SeasonSettings | null
  weeks: YahooWeek[]
  /** Every team's roster as Yahoo last reported it. */
  rosters: { team: TeamMeta; players: YPlayer[] }[]
  /** My roster today, with today's seats. */
  mineToday: RosterDay | null
  /** My roster tomorrow as it is set now (Yahoo keeps a lineup per day), for warning of starts it would lose. */
  mineTomorrow?: RosterDay | null
  /** The current week's scoreboard, every matchup. */
  scoreboard: NbaMatchup[]
  /** Finished weeks' scoreboards, for all-play. */
  past: Record<number, NbaMatchup[]>
  standings: YStanding[]
  /** Yahoo ids of players on waivers, who cannot be added straight away. */
  waivers: string[]
  transactions: YTransaction[]
  /** Every regular-season week's pairings, by team id: who plays whom for the rest of the season. */
  fixtures?: Fixture[]
  /** This matchup week's lineups and lines day by day, mine and my opponent's: what has counted so far. */
  weekDays?: WeekDays
  /** My waiver claims still pending (Yahoo shows a team's own): the adds are planned as if they clear. */
  pending?: YTransaction[]
  /** My claims that went away without the player arriving: lost to another team, or the drop no longer possible. */
  claimsFailed?: { id: string; at: number; add: YPlayer; drop: YPlayer | null }[]
}

/** By team id, then by date: the day's roster with each player's slot and line, and when it was read. */
export interface WeekDays { week: number; teams: Record<string, Record<string, RosterDay & { at?: number }>> }

export interface Fixture { week: number; start: string; end: string; pairs: [string, string][]; /** When this week was read. */ at?: number }

/** What the server knows about players and the calendar, shared by every league. */
export interface World {
  players: NbaPlayer[]
  /** Season-to-date game logs. */
  logs: GameLog[]
  /** Sleeper's per-game projections for dates this week, keyed `id|date`. */
  dayProj: Map<string, { box: Box; min: number }>
  /** How much of a game's line is Sleeper's where it has one, the rest the companion's own (SLEEPER_WEIGHT). */
  sleeperWeight?: number
  injuries: InjuryNote[]
  /** Return dates set by hand, by player id. */
  returns: Map<string, string>
  /** Minutes set by hand for a stretch, by player id: `min` a game on dates before `until`. */
  windows?: Map<string, { min: number; until: string }>
  schedule: Game[]
  noise: Noise
  /** Never-list ids: never offered as a pickup or a trade target. */
  never: Set<string>
  /**
   * Yahoo's positions for each player, by player id, as Yahoo lists them now (any roster in my leagues, or its list of
   * available players). A free agent is seated by these, not by the player file's (Sleeper's), which can give a seat
   * Yahoo does not (2026-11-16: Cam Spencer PG/SF/SG in the file, PG/SG on Yahoo; Public's Adds had him starting at F).
   */
  seats?: Map<string, string[]>
  /** Today's games as they stand (score, period, clock), where read. */
  scores?: LiveGame[]
  now: number
  /** Today's date in US Eastern, the league's calendar. */
  today: string
  /** Last season's opponent totals, where each team's factor starts (data/nba/opponent-2025.json). */
  opponentPrior?: Allowed | null
  /** How far a line moves toward its opponent's factors (OPP_STRENGTH); 0 leaves it alone. */
  opponentStrength?: number
}

const YAHOO_TEAM: Record<string, string> = { GS: 'GSW', NO: 'NOP', NY: 'NYK', SA: 'SAS', PHO: 'PHX', UTAH: 'UTA', WSH: 'WAS', BKLYN: 'BKN', BRK: 'BKN', CHO: 'CHA' }
export const teamCode = (t: string | null) => (t ? YAHOO_TEAM[t.toUpperCase()] ?? t.toUpperCase() : null)

const POS = new Set(['PG', 'SG', 'SF', 'PF', 'C'])
/** Positions that matter for seating, from Yahoo's eligible list (G and F expanded). */
export function seatPositions(eligible: string[]): string[] {
  const out = new Set<string>()
  for (const e of eligible) {
    if (POS.has(e)) out.add(e)
    if (e === 'G') { out.add('PG'); out.add('SG') }
    if (e === 'F') { out.add('SF'); out.add('PF') }
  }
  return [...out]
}

/**
 * Yahoo's positions for each player id, from what Yahoo listed (rosters, available players): Yahoo's positions are the
 * same in every league, and a later listing of a player replaces an earlier one.
 */
export function yahooSeatsOf(players: NbaPlayer[], listed: { yahooId: string; name: string; team: string | null; eligible: string[] }[]): Map<string, string[]> {
  const byYahoo = new Map(players.filter((p) => p.yahoo?.yahooId).map((p) => [p.yahoo!.yahooId, p.id]))
  const index = new NameIndex(players.map((p) => ({ id: p.id, name: p.name, team: p.team })))
  const out = new Map<string, string[]>()
  for (const y of listed) {
    const seats = seatPositions(y.eligible ?? [])
    if (!seats.length) continue
    const id = byYahoo.get(y.yahooId) ?? index.resolve(y.name, teamCode(y.team))
    if (id) out.set(id, seats)
  }
  return out
}

const RESERVE = new Set(['BN', 'IL', 'IL+', 'IR', 'NA'])
export const isStarting = (slot: string | null) => !!slot && !RESERVE.has(slot)

/**
 * Everything about players that every part of the screen needs: who a Yahoo
 * player is, his form, whether he plays, what a game of his is worth.
 */
/**
 * How a player might turn out against his projection: his minutes (every line scales with them), his share of games
 * played, and his form in each category (a shooter's percentage moves his makes, not his attempts).
 */
export interface Whatif { minutes: number; games: number; form: Record<Cat, number> }

export function applyWhatif(o: GameOutlook, w: Whatif): GameOutlook {
  const b = { ...o.box }
  for (const k of Object.keys(b) as (keyof Box)[]) b[k] *= w.minutes
  b.fgm *= w.form.fg; b.ftm *= w.form.ft
  b.fgm = Math.min(b.fgm, b.fga); b.ftm = Math.min(b.ftm, b.fta)
  for (const c of ['tpm', 'pts', 'reb', 'ast', 'stl', 'blk', 'to'] as const) b[c] *= w.form[c]
  return { box: b, play: Math.min(HEALTHY_PLAY, o.play * w.games) }
}

/** A rotation player, for sharing an absent teammate's minutes; and the most anyone is given. */
const ROTATION_MIN = 12
const MAX_MIN = 36
const groupsOf = (p: NbaPlayer) => [...new Set(p.positions.map((x) => (x === 'PG' || x === 'SG' ? 'G' : x === 'SF' || x === 'PF' ? 'F' : 'C')))]

/** How far ahead a designation and the 95% for a healthy player hold; past it, his season rate. */
export const NEAR_DAYS = 7

export class Context {
  readonly byId = new Map<string, NbaPlayer & { formGames: number; recentMin: number | null; seasonMin: number | null }>()
  private readonly index: NameIndex
  private readonly byYahoo = new Map<string, string>()
  private readonly cbs = new Map<string, InjuryNote>()
  private readonly status = new Map<string, Designation>()
  private readonly z = new Map<string, Record<Cat, number>>()
  readonly teamDates = new Map<string, string[]>()
  /** This season's opponent totals so far, from the logs. */
  readonly allowed: Allowed

  constructor(readonly league: SeasonLeague, readonly world: World, yahooStatus: Map<string, string | null> = new Map()) {
    const logs = new Map<string, GameLog[]>()
    for (const l of world.logs) (logs.get(l.id) ?? logs.set(l.id, []).get(l.id)!).push(l)
    for (const p of world.players) this.byId.set(p.id, withForm(p, logs.get(p.id) ?? []))
    this.allowed = allowedFrom(world.logs, world.schedule, (id) => { const p = this.byId.get(id); return p ? groupOf(p.positions) : null })
    this.index = new NameIndex(world.players.map((p) => ({ id: p.id, name: p.name, team: p.team })))
    for (const p of world.players) if (p.yahoo?.yahooId) this.byYahoo.set(p.yahoo.yahooId, p.id)
    for (const i of world.injuries) {
      const id = this.index.resolve(i.name, null)
      if (id) this.cbs.set(id, i)
    }
    for (const p of world.players) {
      this.status.set(p.id, designation(yahooStatus.get(p.id), p.injury?.status))
    }
    for (const g of world.schedule) {
      for (const t of [g.home, g.away]) (this.teamDates.get(t) ?? this.teamDates.set(t, []).get(t)!).push(g.date)
    }
    if (league.scoring === 'categories') {
      for (const r of categoryZ([...this.byId.values()], { teams: league.teams, roster: league.roster })) this.z.set(r.id, r.z)
    }
  }

  resolve(y: YPlayer): string | null {
    return this.byYahoo.get(y.yahooId) ?? this.index.resolve(y.name, teamCode(y.team))
  }

  /** A Yahoo status for a player overrides what the player file was built with. */
  setStatus(id: string, yahooStatus: string | null) {
    const p = this.byId.get(id)
    const d = designation(yahooStatus, p?.injury?.status)
    if (this.status.get(id) === d) return
    this.status.set(id, d)
    // A designation moves his outlook and his teammates' minutes, and nobody else's: only his team's are worked out
    // again (2026-10-24: clearing every outlook on each change made a what-if test 100 times slower, 2.7s to 281s).
    const team = p?.team
    if (!team) { this.outlooks.delete(id); return }
    for (const k of [...this.bumps.keys()]) if (k.startsWith(`${team}|`)) this.bumps.delete(k)
    for (const k of [...this.outlooks.keys()]) if (this.byId.get(k.slice(0, k.indexOf('|')))?.team === team) this.outlooks.delete(k)
  }

  designation(id: string): Designation { return this.status.get(id) ?? 'healthy' }

  returnOf(id: string): { date: string | null; outForSeason: boolean; text: string | null } {
    const mine = this.world.returns.get(id)
    const c = this.cbs.get(id)
    return { date: mine ?? c?.returnDate ?? null, outForSeason: !mine && !!c?.outForSeason, text: c?.text ?? null }
  }

  /**
   * His chance of playing on a date. Past the next week a healthy player plays at his own season rate, not the
   * near-term 95%: a man projected for 58 games misses nights nobody has reported yet (2026-10-19: Caruso, 58
   * games, read as a season upgrade over Tobias Harris when every future night was 95%).
   */
  play(id: string, date: string): number {
    const r = this.returnOf(id)
    const near = playChance(this.designation(id), date, this.world.today, r.date, r.outForSeason)
    return daysBetween(this.world.today, date) <= NEAR_DAYS ? near : Math.min(near, this.seasonRate(id))
  }

  private readonly rates = new Map<string, number>()
  /** His projected games over his team's games (from his return, if he has a date), held between 0.3 and 95%. */
  seasonRate(id: string): number {
    const hit = this.rates.get(id)
    if (hit != null) return hit
    const p = this.byId.get(id)
    const gp = p?.projection?.gp
    const back = this.returnOf(id).date
    const games = (this.teamDates.get(p?.team ?? '') ?? []).filter((d) => !back || d >= back).length
    const rate = gp && games ? Math.min(HEALTHY_PLAY, Math.max(0.3, gp / games)) : HEALTHY_PLAY
    this.rates.set(id, rate)
    return rate
  }

  private readonly slates = new Map<string, Set<string>>()
  /** Teams with a game still to tip on a date (playingOn), read from the schedule once a date. */
  playing(date: string): Set<string> {
    let s = this.slates.get(date)
    if (!s) { s = playingOn(this.world.schedule, date, this.world.today, this.world.now); this.slates.set(date, s) }
    return s
  }

  outlook(id: string, date: string): GameOutlook | null {
    const o = this.baseOutlook(id, date)
    const w = this.whatif?.get(id)
    return o && w ? applyWhatif(o, w) : o
  }

  /**
   * A what-if for a few players, while a move is checked against it: their minutes, games and form as they might
   * turn out rather than as projected. Null the rest of the time.
   */
  whatif: Map<string, Whatif> | null = null

  private readonly outlooks = new Map<string, GameOutlook | null>()
  /**
   * A player's outlook on a date, worked out once: a view projects the same week hundreds of times over, one move at
   * a time, and recomputing every night's line was most of the 5 seconds the home screen took (2026-10-22).
   */
  private baseOutlook(id: string, date: string): GameOutlook | null {
    const key = `${id}|${date}`
    if (this.outlooks.has(key)) return this.outlooks.get(key)!
    const o = this.freshOutlook(id, date)
    this.outlooks.set(key, o)
    return o
  }

  private freshOutlook(id: string, date: string): GameOutlook | null {
    const p = this.byId.get(id)
    if (!p) return null
    // His own line, with minutes from teammates who will miss the date; or, inside a stretch you set, those minutes
    // and no share on top.
    let box = perGameBox(p)
    const min = p.projection?.perGame.min ?? 0
    const win = this.world.windows?.get(id)
    const more = win && date < win.until ? win.min - min : this.minutesFrom(id, date)
    if (more !== 0 && min > 0) { const f = Math.max(0, (min + more) / min); for (const k of Object.keys(box) as (keyof Box)[]) box[k] *= f }
    let mins = min > 0 ? Math.max(0, min + more) : min
    // Against tonight's opponent: what it gives up to his kind of player, a minute.
    const g = gameToday(this.world.schedule, p.team, date)
    if (g) box = againstTeam(box, this.allowed, this.world.opponentPrior ?? null, g.vs, groupOf(p.positions), this.world.opponentStrength ?? OPP_STRENGTH)
    const sleeper = this.world.dayProj.get(`${id}|${date}`)
    if (sleeper) {
      const w = this.world.sleeperWeight ?? SLEEPER_WEIGHT
      // Minutes you set override Sleeper's: only what it expects him to do a minute is blended, at your minutes
      // (2026-11-11: Ace Bailey set to 33 with Markkanen out read 29.5, half of it Sleeper's 26).
      const hand = !!win && date < win.until && sleeper.min > 0 && mins > 0
      for (const k of Object.keys(box) as (keyof Box)[]) box[k] = w * (hand ? (sleeper.box[k] / sleeper.min) * mins : sleeper.box[k]) + (1 - w) * box[k]
      if (sleeper.min > 0 && !hand) mins = w * sleeper.min + (1 - w) * mins
    }
    return { box, play: this.play(id, date), min: mins }
  }

  /** His chance of missing a date by designation or return date alone: no season rate, no rest nights. */
  private away(id: string, date: string): number {
    const r = this.returnOf(id)
    const near = playChance(this.designation(id), date, this.world.today, r.date, r.outForSeason)
    return near < 0.5 ? 1 - near : 0
  }

  private readonly bumps = new Map<string, Map<string, number>>()
  /**
   * Minutes he picks up on a date from teammates who will miss it: each absent player's minutes, as far as his
   * projection expected him to play (a man projected for 40 games left half his minutes to his teammates already),
   * shared over the healthy rotation (12+ minutes) by minutes, his own position group counting fully and the others
   * a third, no one past 36 (2026-10-19: Dybantsa's sprain and Claxton's hamstring moved nobody's numbers).
   */
  minutesFrom(id: string, date: string): number {
    const team = this.byId.get(id)?.team
    if (!team) return 0
    const key = `${team}|${date}`
    let got = this.bumps.get(key)
    if (!got) {
      got = new Map()
      const mates = this.teamPlayers(team)
      const out = mates.map((p) => ({ p, away: this.away(p.id, date) })).filter((x) => x.away > 0)
      if (out.length) {
        const games = (this.teamDates.get(team) ?? []).length || 82
        const rotation = mates.filter((p) => !out.some((o) => o.p.id === p.id) && (p.projection?.perGame.min ?? 0) >= ROTATION_MIN)
        for (const o of out) {
          const freed = (o.p.projection?.perGame.min ?? 0) * o.away * Math.min(1, (o.p.projection?.gp ?? 0) / games)
          if (freed <= 0) continue
          const weight = (p: NbaPlayer) => (p.projection?.perGame.min ?? 0) * (groupsOf(p).some((g) => groupsOf(o.p).includes(g)) ? 1 : 1 / 3)
          const total = rotation.reduce((s, p) => s + weight(p), 0)
          if (total <= 0) continue
          for (const p of rotation) {
            const have = (p.projection?.perGame.min ?? 0) + (got.get(p.id) ?? 0)
            got.set(p.id, (got.get(p.id) ?? 0) + Math.max(0, Math.min(freed * weight(p) / total, MAX_MIN - have)))
          }
        }
      }
      this.bumps.set(key, got)
    }
    return got.get(id) ?? 0
  }

  private readonly rosters = new Map<string, NbaPlayer[]>()
  private teamPlayers(team: string): NbaPlayer[] {
    let r = this.rosters.get(team)
    if (!r) { r = [...this.byId.values()].filter((p) => p.team === team && p.projection); this.rosters.set(team, r) }
    return r
  }

  perGame(id: string): Box {
    const p = this.byId.get(id)
    return p ? perGameBox(p) : emptyBox()
  }

  /** His per-game value in each category (categories leagues), for saying why a move helps. */
  zOf(id: string): Record<Cat, number> | null { return this.z.get(id) ?? null }

  /** One number per game: summed z over the categories in play, or fantasy points. */
  worth(id: string, punts: Cat[] = []): number {
    if (this.league.scoring === 'points') return fpOf(this.perGame(id), this.league.points ?? {})
    const z = this.z.get(id)
    if (!z) return -5
    return CATS.filter((c) => !punts.includes(c)).reduce((s, c) => s + z[c], 0)
  }

  /** Team games left in the season from today (inclusive). */
  teamGamesLeft(team: string | null, from = this.world.today): number {
    return (this.teamDates.get(team ?? '') ?? []).filter((d) => d >= from).length
  }

  /** Games he is expected to play for the rest of the season. */
  gamesLeft(id: string): number {
    const p = this.byId.get(id)
    if (!p) return 0
    const r = this.returnOf(id)
    if (r.outForSeason) return 0
    const from = r.date && r.date > this.world.today ? r.date : this.world.today
    const rate = Math.min(0.95, Math.max(0.6, p.durability.gpShare ?? 0.85))
    return this.teamGamesLeft(p.team, from) * rate
  }

  man(id: string, eligible: string[] | null = null): Man {
    const p = this.byId.get(id)
    return { id, name: p?.name ?? id, positions: seatPositions(eligible ?? this.seatsOf(id)), team: p?.team ?? null }
  }

  private rankCache: Map<string, PlayerRanks> | null = null
  /** Every player's rank in this league, last 7 and 30 days, season to date and rest of season (ranks.ts). */
  ranks(): Map<string, PlayerRanks> {
    this.rankCache ??= rankPlayers([...this.byId.values()], this.world.logs, this.world.today, {
      scoring: this.league.scoring, teams: this.league.teams, roster: this.league.roster, points: this.league.points, punts: this.league.punts,
    })
    return this.rankCache
  }

  /** The seats Yahoo lets him fill: as Yahoo lists him now, else its preseason list, else the player file's. */
  seatsOf(id: string): string[] {
    const live = this.world.seats?.get(id)
    if (live?.length) return live
    const p = this.byId.get(id)
    return p?.yahoo?.positions?.length ? p.yahoo.positions : p?.positions ?? []
  }
}

const fpOf = (b: Box, w: Weights) =>
  (w.pts ?? 0) * b.pts + (w.reb ?? 0) * b.reb + (w.ast ?? 0) * b.ast + (w.stl ?? 0) * b.stl + (w.blk ?? 0) * b.blk + (w.to ?? 0) * b.to + (w.tpm ?? 0) * b.tpm

/** The fantasy week containing a date. */
/**
 * Sleeper's projection of a game this week counts half, the companion's own line the other half. On week 1's 302
 * player-games neither was closer (8.1 and 8.0 fantasy points off a game) and the average beat both (7.8); Sleeper
 * alone let one guess decide a stream (2026-10-22: Kyshawn George at 20 minutes on a back-to-back).
 */
export const SLEEPER_WEIGHT = 0.5

export function weekOf(weeks: YahooWeek[], date: string): YahooWeek | null {
  return weeks.find(([, s, e]) => s <= date && date <= e) ?? null
}

/** Teams with a game still to tip on a date: today, only games not yet started. */
export function playingOn(schedule: Game[], date: string, today: string, now: number): Set<string> {
  const out = new Set<string>()
  for (const g of schedule) {
    if (g.date !== date) continue
    if (date === today && g.tip && Date.parse(g.tip) <= now) continue
    out.add(g.home); out.add(g.away)
  }
  return out
}

/** Today's game for a team: opponent and tip, where there is one. */
/** His team's next game after a date: what the day screen shows when there is none today. */
export function nextGame(schedule: Game[], team: string | null, after: string): { date: string; vs: string; home: boolean } | null {
  let best: Game | null = null
  for (const x of schedule) if (x.date > after && (x.home === team || x.away === team) && (!best || x.date < best.date)) best = x
  return best ? { date: best.date, vs: best.home === team ? best.away : best.home, home: best.home === team } : null
}

export function gameToday(schedule: Game[], team: string | null, date: string): { vs: string; home: boolean; tip: string | null } | null {
  const g = schedule.find((x) => x.date === date && (x.home === team || x.away === team))
  return g ? { vs: g.home === team ? g.away : g.home, home: g.home === team, tip: g.tip ?? null } : null
}

// ── Today's lineup ──────────────────────────────────────────────────────────

export interface LineupRow {
  id: string
  name: string
  slot: string | null
  positions: string[]
  game: {
    vs: string; home: boolean; tip: string | null; started: boolean
    /** Over: by the live scoreboard where read, else tipped long enough ago (2¾ hours). */
    final: boolean
    /** His team's score first, then theirs; where the game stands ("Q2 4:12", "Half", "Final/OT"); won, once over. */
    score: { us: number; them: number } | null
    status: string | null
    won: boolean | null
    /** The share of the game played, from the period and clock; null without the scoreboard. */
    played: number | null
  } | null
  status: Designation
  /** Yahoo's own short code (Q, O, DTD, INJ…), as the football screens show it. */
  code: string | null
  /** Why, where known: Yahoo's injury note and CBS's return text. */
  note: string | null
  /** No game today: his next one. */
  next: { date: string; vs: string; home: boolean } | null
  /** His team's games left in this matchup week (week 1 before the season), today included. */
  weekGames: number | null
  /** The projected line for tonight's game, or with no game today his next one (Sleeper's day projection, else his per-game). */
  tonight: Box | null
  /** Tonight's projected minutes, with a game today. */
  tonightMin?: number | null
  /** When he is expected back, and whether that date is the one you set (else CBS's). */
  back?: { date: string | null; yours: boolean }
  /** The latest news on him where his status is in doubt (src/nba/headlines.ts): shown, never counted. */
  headlines?: { title: string; source: string; at: number; link: string }[]
  /** What he has actually done today, from Yahoo, once his game is under way; null before. */
  live: Box | null
  play: number
}

export interface LineupMove {
  start: string
  /** The seat he takes: one he is eligible for. */
  slot?: string
  /** Starters who move along to make that seat free, in order: each from his seat to the next. */
  shifts?: { id: string; from: string; to: string }[]
  /** The player who ends on the bench for it, where one has to. */
  bench: string | null
  why: string
  /** When the move stops being possible: the tip of the game it is about. */
  by: string | null
  /** What the move is worth, where the week can be projected. */
  effect?: MoveEffect
}

/**
 * Why a start: tonight's line, his less the benched player's (each at his chance of playing), their minutes, and what
 * it does to the week — the category races it moves and the chance of winning, as set and with the move (2026-10-28:
 * "right now it just says start Caleb instead of Myles but not why").
 */
export interface MoveEffect {
  diff: Box
  /** The counting stats it moves most tonight (the shooting ones show as the races they move). */
  stats: { cat: Exclude<Cat, 'fg' | 'ft'>; diff: number }[]
  min: { start: number | null; bench: number | null }
  /** Points leagues: fantasy points more tonight. */
  points: number | null
  win: { before: number; after: number } | null
  /** Category leagues: categories expected won this week, as set and with the move (a move can be worth races while the week's chance barely moves). */
  cats: { before: number; after: number } | null
  /** Category leagues: the races the move shifts by a point or more, the biggest first. */
  races: { cat: Cat; before: number; after: number }[]
  /** All of it in a line, for notifications. */
  summary: string
}

/** The short code for a designation Yahoo did not send one for, as the football screens show them. */
const CODE: Partial<Record<Designation, string>> = { probable: 'P', questionable: 'Q', doubtful: 'D', out: 'O', injured: 'INJ', suspended: 'SUSP', inactive: 'NA' }

export interface LineupCheck {
  date: string
  rows: LineupRow[]
  moves: LineupMove[]
  /** Tonight: my players with a game, the starting spots none of them can fill, and the first lock still to come. */
  playing: number
  emptyTonight: number
  firstLock: string | null
  /** IL moves: an out player who could free a roster spot, or a healthy one still sitting on IL. */
  ilMoves: { id: string; name: string; action: 'to-il' | 'off-il'; why: string }[]
  /** Starts that would be lost tonight as the lineup stands. */
  lostStarts: number
  ok: boolean
}

/**
 * Whether today's lineup as set seats the best players who can still play.
 * Players whose games have tipped are locked where they are. Of the rest, the
 * best possible lineup is found and compared with the one set.
 */
export function checkLineup(ctx: Context, day: RosterDay, seats: string[], date = ctx.world.today, value?: ((r: LineupRow) => number) | null): LineupCheck {
  const { now, schedule } = ctx.world
  const today = date
  const live = date === ctx.world.today ? ctx.world.scores ?? [] : []
  const rows: LineupRow[] = []
  for (const y of day.players) {
    const id = ctx.resolve(y)
    if (!id) continue
    ctx.setStatus(id, y.status)
    const p = ctx.byId.get(id)!
    const g = gameToday(schedule, p.team, today)
    const tg = g ? teamGame(live, p.team) : null
    const started = tg ? tg.state !== 'pre' : !!g?.tip && Date.parse(g.tip) <= now
    const final = tg ? tg.state === 'post' : !!g?.tip && Date.parse(g.tip) + 2.75 * 3_600_000 <= now
    const next = g ? null : nextGame(schedule, p.team, today)
    rows.push({
      id, name: p.name, slot: y.slot, positions: seatPositions(y.eligible), status: ctx.designation(id),
      code: y.status || CODE[ctx.designation(id)] || null,
      next,
      weekGames: null,
      tonight: g ? (ctx.outlook(id, today)?.box ?? null) : next ? (ctx.outlook(id, next.date)?.box ?? null) : null,
      tonightMin: g ? (ctx.outlook(id, today)?.min ?? null) : null,
      back: { date: ctx.returnOf(id).date, yours: ctx.world.returns.has(id) },
      live: (y as { box?: Box | null }).box ?? null,
      note: [y.injury, ctx.returnOf(id).text].filter(Boolean).join(' — ') || null,
      game: g ? { ...g, started, final, score: tg && tg.state !== 'pre' ? { us: tg.us, them: tg.them } : null, status: tg?.status || null, won: tg?.won ?? null, played: tg ? tg.played : null } : null,
      play: g ? ctx.play(id, today) : 0,
    })
  }
  // Seats already spoken for by players whose game has started.
  const lockedIn = rows.filter((r) => r.game?.started && isStarting(r.slot))
  const free = [...seats]
  for (const r of lockedIn) {
    const i = free.findIndex((s) => s === r.slot) >= 0 ? free.findIndex((s) => s === r.slot) : free.indexOf('Util')
    if (i >= 0) free.splice(i, 1)
  }
  const movable = rows.filter((r) => r.slot !== 'IL' && r.slot !== 'IL+' && !r.game?.started)
  const able = movable.filter((r) => r.game && r.play > 0)
  // Who is worth a seat tonight: with the week to play for, what his line tonight does for it; else his season worth.
  const worthOf = (r: LineupRow) => (value ? value(r) : ctx.worth(r.id) * r.play)
  const worth = able.map((r) => worthOf(r) + 100 * r.play)
  // Who sits in which seat tonight: each of the free seats to one player who fits it (week.ts seat).
  const seatOf = seat(able.map((r) => r.positions), worth, free)
  const best = new Set([...seatOf.values()].map((i) => able[i].id))
  const startingNow = new Set(movable.filter((r) => isStarting(r.slot)).map((r) => r.id))

  // The seats as they stand: each free seat to the movable starter in it (a seat of that name, first come).
  const holder: (LineupRow | null)[] = free.map(() => null)
  for (const r of movable.filter((x) => isStarting(x.slot))) {
    const i = free.findIndex((sn, k) => sn === r.slot && !holder[k])
    if (i >= 0) holder[i] = r
  }
  // Where each starter tonight sits; one who stays keeps his own seat where a swap allows it, so the moves are only
  // the ones that have to be made.
  const target: (LineupRow | null)[] = free.map((_, k) => (seatOf.has(k) ? able[seatOf.get(k)!] : null))
  const fitsSeat = (r: LineupRow, k: number) => fits(r.positions, free[k])
  for (let changed = true; changed;) {
    changed = false
    for (let k = 0; k < free.length; k++) {
      const h = holder[k]
      if (!h || target[k]?.id === h.id || !best.has(h.id)) continue
      const j = target.findIndex((t) => t?.id === h.id)
      const other = target[k]
      if (j < 0 || (other && !fitsSeat(other, j))) continue
      target[k] = h; target[j] = other; changed = true
    }
  }

  // Each player new to the lineup: the seat he takes, the starters who shift along to make room, and who ends on the
  // bench (2026-11-29: "it suggests me to start a player that doesn't qualify for an open roster position"; a centre
  // was paired with a guard's seat).
  const moves: LineupMove[] = []
  const willPlay = (r: LineupRow) => !!r.game && r.play > 0
  let lostStarts = 0
  for (let k = 0; k < free.length; k++) {
    const r = target[k]
    if (!r || startingNow.has(r.id)) continue
    const shifts: NonNullable<LineupMove['shifts']> = []
    let at = k, out: LineupRow | null = null
    for (let guard = 0; guard < free.length; guard++) {
      const h = holder[at]
      if (!h) break
      if (!best.has(h.id)) { out = h; break }
      const to = target.findIndex((t) => t?.id === h.id)
      shifts.push({ id: h.id, from: free[at], to: free[to] })
      at = to
    }
    if (!out || !willPlay(out)) lostStarts++
    const why = !out ? 'a seat is open'
      : !out.game ? `${out.name} has no game ${date === ctx.world.today ? 'today' : 'tomorrow'}`
      : out.play === 0 ? `${out.name} is ${out.status}`
      : `${r.name} is the better start today`
    moves.push({ start: r.id, slot: free[k], shifts, bench: out?.id ?? null, why, by: r.game?.tip ?? null })
  }
  // The move that locks first comes first.
  moves.sort((a, b) => (a.by ?? '9').localeCompare(b.by ?? '9'))
  const playing = rows.filter((r) => r.slot !== 'IL' && r.slot !== 'IL+' && r.game && r.play > 0).length
  const seatedTonight = lockedIn.length + best.size
  const emptyTonight = Math.max(0, seats.length - seatedTonight)
  const firstLock = rows.filter((r) => r.game && !r.game.started && r.game.tip).map((r) => r.game!.tip!).sort()[0] ?? null
  // IL: Yahoo's slots for injured players. An out player off IL is a roster spot spent; a healthy one on it cannot play.
  const ilCap = (ctx.league.roster as Record<string, number>).IL ?? 0
  const onIl = rows.filter((r) => r.slot === 'IL' || r.slot === 'IL+')
  const ilMoves: LineupCheck['ilMoves'] = []
  let ilFree = Math.max(0, ilCap - onIl.length)
  for (const r of rows) {
    const out = r.status === 'out' || r.status === 'injured'
    if ((r.slot === 'IL' || r.slot === 'IL+') && !out) ilMoves.push({ id: r.id, name: r.name, action: 'off-il', why: `${r.status === 'healthy' ? 'Healthy' : `Listed ${r.status}`} but on IL: he cannot play from there, and Yahoo blocks adds while he sits on it` })
    else if (r.slot !== 'IL' && r.slot !== 'IL+' && out && ilFree > 0) { ilFree--; ilMoves.push({ id: r.id, name: r.name, action: 'to-il', why: `${r.code ?? 'Out'}${r.note ? ` — ${r.note}` : ''}: an IL spot frees his roster spot for an add` }) }
  }
  return { date: today, rows, moves, lostStarts, ok: moves.length === 0, playing, emptyTonight, firstLock, ilMoves }
}

// ── The week ────────────────────────────────────────────────────────────────

export interface WeekView {
  week: number
  start: string
  end: string
  opponent: { id: string; name: string; manager: string } | null
  /** Categories won so far (Yahoo's count) or fantasy points so far. */
  score: { mine: number | null; theirs: number | null }
  odds: WeekOdds | null
  points: PointsOdds | null
  /** Expected starts left, each side, and my player-games with no seat. */
  startsLeft: { mine: number; theirs: number }
  idleGames: number
  /** Each of my players this week: games, expected starts, and what those starts should produce. */
  players: { id: string; name: string; games: number; starts: number; mpg: number | null; box: Box }[]
  /** The opponent's players, the same way (empty without a matchup). */
  oppPlayers: { id: string; name: string; games: number; starts: number; mpg: number | null; box: Box }[]
  /** Per day: my starters, theirs, my players with a game but no seat, and my seats nobody fills (a stream's room). */
  days: { date: string; mine: number; theirs: number; idle: number; open: number }[]
  playoffs: boolean
  /** What has counted so far this week, mine and theirs, and the days it covers. Null before anyone has played. */
  soFar: { days: string[]; mine: SoFarRow[]; theirs: SoFarRow[] } | null
}

/** `punts`: categories the lineup is not seated for (a punter does not start a man for his assists). */
export function sideOutlook(ctx: Context, side: Side | null, ids: { id: string; eligible: string[] }[], seats: string[], days: string[], punts: Cat[] = []): { side: SideOutlook; week: WeekOutlook } {
  const { schedule, today, now } = ctx.world
  const week = projectWeek({
    men: ids.map((x) => ctx.man(x.id, x.eligible)),
    seats, days,
    playing: (d) => ctx.playing(d),
    outlook: (id, d) => ctx.outlook(id, d),
    worth: (id) => ctx.worth(id, punts) + 100,
  })
  return { side: { now: side?.box ?? emptyBox(), rest: week.box, restVar: week.variance }, week }
}

export function rosterIds(ctx: Context, players: YPlayer[]): { id: string; eligible: string[] }[] {
  const out: { id: string; eligible: string[] }[] = []
  for (const y of players) {
    if (y.slot === 'IL' || y.slot === 'IL+') continue
    const id = ctx.resolve(y)
    if (!id) continue
    ctx.setStatus(id, y.status)
    out.push({ id, eligible: y.eligible })
  }
  return out
}

/**
 * A side's players for the rest of the week: games, expected starts, and what those starts should produce, most
 * starts first. Each line is his starts as the week's projection seats them, night by night, so the lines add up to
 * the projected week (2026-10-20: Harker's table said 1065 to the header's 1058, from his season line times starts).
 */
function playersOf(ctx: Context, ids: { id: string }[], week: WeekOutlook): WeekView['players'] {
  return ids.map(({ id }) => {
    const pm = week.perMan.get(id) ?? { games: 0, starts: 0, box: emptyBox() }
    const p = ctx.byId.get(id)
    return { id, name: p?.name ?? id, games: pm.games, starts: pm.starts, mpg: p?.projection?.perGame.min ?? null, box: pm.box }
  }).sort((x, y) => y.starts - x.starts)
}

/** A player's week so far: games played and started, what counted (in an active spot), what did not (on the bench). */
export interface SoFarRow {
  id: string
  name: string
  played: number
  started: number
  box: Box
  bench: Box
  /** What his projection said for the games that counted: the measure of up or down. */
  proj: Box
  /** By date: his line that day, his projection for it, and whether it counted. */
  days: { date: string; active: boolean; box: Box; proj: Box }[]
}

const ACTIVE = (slot: string | null) => !!slot && !['BN', 'IL', 'IL+'].includes(slot)

/**
 * What has counted this week, player by player, from Yahoo's lineups and lines day by day: a line in an active spot
 * counts, one on the bench does not. Today comes from the freshest read of my lineup.
 */
export function soFarOf(ctx: Context, days: Record<string, RosterDay> | undefined, today: RosterDay | null, through: string): SoFarRow[] {
  const byId = new Map<string, SoFarRow>()
  const all = { ...(days ?? {}) }
  if (today?.date) all[today.date] = today
  for (const [date, day] of Object.entries(all).sort(([a], [b]) => a.localeCompare(b))) {
    if (date > through) continue
    for (const y of day.players) {
      const box = (y as { box?: Box | null }).box ?? null
      if (!box) continue
      const id = ctx.resolve(y)
      if (!id) continue
      const row = byId.get(id) ?? { id, name: ctx.byId.get(id)?.name ?? y.name, played: 0, started: 0, box: emptyBox(), bench: emptyBox(), proj: emptyBox(), days: [] }
      const active = ACTIVE(y.slot)
      const proj = ctx.outlook(id, date)?.box ?? ctx.perGame(id)
      row.played++
      if (active) { row.started++; row.box = addBox(row.box, box); row.proj = addBox(row.proj, proj) } else row.bench = addBox(row.bench, box)
      row.days.push({ date, active, box, proj })
      byId.set(id, row)
    }
  }
  return [...byId.values()].sort((a, b) => b.started - a.started || b.box.pts - a.box.pts)
}

/**
 * Claims that went away: each one whose player did not come to me in the moves read since (lost to another team, or
 * the drop no longer possible). A claim that cleared is told by its move.
 */
export function claimsFailedOf(gone: YTransaction[], moves: YTransaction[], me: string, at: number): NonNullable<Snapshot['claimsFailed']> {
  const out: NonNullable<Snapshot['claimsFailed']> = []
  for (const g of gone) {
    const add = g.players.find((p) => p.kind === 'add')
    if (!add) continue
    const came = moves.some((t) => t.players.some((p) => p.kind === 'add' && p.toTeamId === me && p.player.yahooId === add.player.yahooId))
    if (!came) out.push({ id: g.key, at, add: add.player, drop: g.players.find((p) => p.kind === 'drop')?.player ?? null })
  }
  return out
}

/**
 * Failed claims still worth telling: until the player comes to me another way, another team rosters him, or the
 * matchup week the claim failed in ends (2026-10-29: Achiuwa, added as a free agent, still "didn't come").
 */
export function claimsFailedNow(snap: Snapshot, today: string): NonNullable<Snapshot['claimsFailed']> {
  const rostered = new Set(snap.rosters.flatMap((r) => r.players.map((y) => y.yahooId)))
  const start = weekOf(snap.weeks, today)?.[1] ?? today
  return (snap.claimsFailed ?? []).filter((f) => !rostered.has(f.add.yahooId) && easternDate(f.at) >= start)
}

/**
 * Once the last game of a matchup week is over, the screens plan the next one: its day, its matchup from the league's
 * schedule (nothing banked yet), my lineup for its first day as set in Yahoo, the adds of a new week. Rolls only at a
 * matchup week's end, so a two-week matchup (the NBA Cup's, All-Star's) rolls when it ends, not each Sunday (2026-10-25:
 * "after all games finish on Sunday, roll into the next one so I can plan the week"). Null when there is nothing to
 * roll: the week is not over, or the next week's pairings are not read.
 */
export function rollWeek(snap: Snapshot, world: World): { snap: Snapshot; world: World } | null {
  const end = snap.scoreboard[0]?.end ?? weekOf(snap.weeks, world.today)?.[2]
  if (!end || world.today !== end) return null
  const games = world.schedule.filter((g) => g.date === end)
  const over = (g: Game) => {
    const live = world.scores?.find((x) => x.home === g.home && x.away === g.away)
    if (live) return live.state === 'post'
    // Without the scoreboard: three hours after the tip.
    return !!g.tip && world.now >= Date.parse(g.tip) + 3 * 3_600_000
  }
  if (!games.every(over)) return null
  return rollAfter(snap, world, end)
}

/**
 * Next matchup week as it will stand on its first day, whatever today is: its pairing, no adds used, my roster as it
 * is. For planning that week's adds ahead (2026-11-19: Public at 4 of 4 adds by Thursday, "how can I still get
 * recommendations for the week if I can't execute on them?").
 */
export function nextWeekOf(snap: Snapshot, world: World): { snap: Snapshot; world: World } | null {
  const end = snap.scoreboard[0]?.end ?? weekOf(snap.weeks, world.today)?.[2]
  return end ? rollAfter(snap, world, end) : null
}

function rollAfter(snap: Snapshot, world: World, end: string): { snap: Snapshot; world: World } | null {
  const dayAfter = new Date(Date.parse(`${end}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
  const next = snap.weeks.find(([, s]) => s === dayAfter)
  const fx = next && snap.fixtures?.find((f) => f.week === next[0])
  if (!next || !fx) return null
  const meta = (id: string) => snap.rosters.find((r) => r.team.id === id)?.team
  const scoreboard = fx.pairs.filter(([a, b]) => meta(a) && meta(b)).map(([a, b]) => ({
    week: next[0], start: next[1], end: next[2], status: 'preevent', winnerTeamId: null, leaders: {},
    playoffs: snap.settings?.playoffStartWeek != null && next[0] >= snap.settings.playoffStartWeek, consolation: false,
    sides: [a, b].map((id) => ({ ...meta(id)!, box: null, points: 0, projected: null, games: null })),
  }))
  const today = next[1]
  return {
    snap: {
      ...snap, scoreboard, weekDays: undefined,
      // A new week's adds: none used yet.
      rosters: snap.rosters.map((r) => ({ ...r, team: { ...r.team, addsThisWeek: 0 } })),
      mineToday: snap.mineTomorrow?.date === today ? snap.mineTomorrow : null, mineTomorrow: null,
    },
    world: { ...world, today, scores: [] },
  }
}

/** The matchup week from today, both sides projected with their best lineups each night. */
function weekSides(ctx: Context, snap: Snapshot, myTeamId: string) {
  const { today } = ctx.world
  const wk = weekOf(snap.weeks, today)
  const m = snap.scoreboard.find((x) => x.sides.some((s) => s.id === myTeamId))
  if (!wk && !m) return null
  const start = m?.start ?? wk![1], end = m?.end ?? wk![2]
  const mine = m?.sides.find((s) => s.id === myTeamId) ?? null
  const theirs = m?.sides.find((s) => s.id !== myTeamId) ?? null
  const seats = startingSeats(ctx.league.roster)
  const days = daysFrom(start, end, today)
  const rosterOf = (teamId: string | undefined) => snap.rosters.find((r) => r.team.id === teamId)?.players ?? []
  const a = sideOutlook(ctx, mine, rosterIds(ctx, rosterOf(myTeamId)), seats, days)
  const b = sideOutlook(ctx, theirs, rosterIds(ctx, rosterOf(theirs?.id)), seats, days)
  const score = (side: SideOutlook) => ({
    odds: ctx.league.scoring === 'categories' ? categoryWeek(side, b.side) : null,
    points: ctx.league.scoring === 'points'
      ? pointsWeek(side, b.side, ctx.league.points ?? {}, { mine: mine?.points ?? null, theirs: theirs?.points ?? null })
      : null,
  })
  return { m, wk, start, end, mine, theirs, seats, days, rosterOf, a, b, score }
}

/**
 * What a player's line on a day is worth to this week's matchup, for seating him: in a category league the chance of
 * winning the week it adds, plus the categories it adds (so a week all but won or lost still ranks by races), on the
 * season worth's scale; in points his fantasy points. Each at his chance of playing. Null with no week to play for that
 * day. Season worth alone started Wiggins over Zion in a week Zion's points and FG% swung (2026-10-28).
 */
export function weekValue(ctx: Context, snap: Snapshot, myTeamId: string, date: string): ((r: LineupRow) => number) | null {
  const w = weekSides(ctx, snap, myTeamId)
  if (!w || !w.theirs || !w.days.includes(date)) return null
  const line = (r: LineupRow) => (r.game && r.tonight ? addBox(emptyBox(), r.tonight, r.play) : emptyBox())
  if (ctx.league.scoring === 'points') return (r) => pointsOf(line(r), ctx.league.points ?? {})
  const base = w.score(w.a.side).odds!
  const memo = new Map<string, number>()
  return (r) => {
    let v = memo.get(r.id)
    if (v == null) {
      const o = w.score({ ...w.a.side, rest: addBox(w.a.side.rest, line(r)) }).odds!
      v = 100 * ((o.win - base.win) + (o.expected - base.expected) / CATS.length)
      memo.set(r.id, v)
    }
    return v
  }
}

const STAT_LABEL: Record<Cat, string> = { fg: 'FG%', ft: 'FT%', tpm: '3s', pts: 'pts', reb: 'reb', ast: 'ast', stl: 'stl', blk: 'blk', to: 'TO' }

/**
 * Each move's worth, put on it: the week as the lineup stands (the move's line taken back out of the best lineup's
 * week) against the week with it. Only a move on a day the matchup week still has, against an opponent.
 */
export function moveEffects(ctx: Context, snap: Snapshot, myTeamId: string, check: LineupCheck): void {
  if (!check.moves.length) return
  const w = weekSides(ctx, snap, myTeamId)
  const rows = new Map(check.rows.map((r) => [r.id, r]))
  const after = w && w.theirs && w.days.includes(check.date) ? w.score(w.a.side) : null
  const pct = (x: number) => `${Math.round(x * 100)}%`
  for (const m of check.moves) {
    const s = rows.get(m.start), bn = m.bench ? rows.get(m.bench) : undefined
    if (!s) continue
    const line = (r: LineupRow | undefined) => (r?.game && r.tonight ? addBox(emptyBox(), r.tonight, r.play) : emptyBox())
    const diff = addBox(line(s), line(bn), -1)
    const minOf = (r: LineupRow | undefined) => (r?.game && r.play > 0 ? ctx.outlook(r.id, check.date)?.min ?? null : null)
    const min = { start: minOf(s), bench: minOf(bn) }
    const points = ctx.league.scoring === 'points' ? pointsOf(diff, ctx.league.points ?? {}) : null
    let win: MoveEffect['win'] = null
    let cats: MoveEffect['cats'] = null
    let races: MoveEffect['races'] = []
    if (after && w) {
      const before = w.score({ ...w.a.side, rest: addBox(w.a.side.rest, diff, -1) })
      if (after.odds && before.odds) {
        win = { before: before.odds.win, after: after.odds.win }
        cats = { before: before.odds.expected, after: after.odds.expected }
        const share = (r: { win: number; tie: number }) => r.win + r.tie / 2
        races = after.odds.races.map((r) => ({ cat: r.cat, before: share(before.odds!.races.find((x) => x.cat === r.cat)!), after: share(r) }))
          .filter((r) => Math.abs(r.after - r.before) >= 0.01)
          .sort((x, y) => Math.abs(y.after - y.before) - Math.abs(x.after - x.before))
      } else if (after.points && before.points) win = { before: before.points.win, after: after.points.win }
    }
    // Points weigh a fifth as much as the rest: 1 point and 0.3 of a steal are each about as much as matters.
    const scale = (c: string) => (c === 'pts' ? 5 : 1)
    const stats = (['tpm', 'pts', 'reb', 'ast', 'stl', 'blk', 'to'] as const)
      .map((cat) => ({ cat, diff: diff[cat] })).filter((x) => Math.abs(x.diff) >= 0.3 * scale(x.cat))
      .sort((x, y) => Math.abs(y.diff) / scale(y.cat) - Math.abs(x.diff) / scale(x.cat)).slice(0, 4)
    const parts = [
      points != null ? `${points >= 0 ? '+' : ''}${points.toFixed(1)} fantasy pts tonight` : stats.map((x) => `${x.diff >= 0 ? '+' : '−'}${Math.abs(x.diff).toFixed(1)} ${STAT_LABEL[x.cat]}`).join(', '),
      min.start != null && min.bench != null && Math.abs(min.start - min.bench) >= 2 ? `${Math.round(min.start)} min vs ${Math.round(min.bench)}` : '',
      races.slice(0, 2).map((r) => `${STAT_LABEL[r.cat]} ${pct(r.before)}→${pct(r.after)}`).join(', '),
      win ? `week ${pct(win.before)}→${pct(win.after)}` : '',
      cats && Math.abs(win!.after - win!.before) < 0.005 ? `${cats.after - cats.before >= 0 ? '+' : '−'}${Math.abs(cats.after - cats.before).toFixed(2)} cats expected` : '',
    ].filter(Boolean)
    m.effect = { diff, stats, min, points, win, cats, races, summary: parts.join('; ') }
  }
}

export function buildWeek(ctx: Context, snap: Snapshot, myTeamId: string): WeekView | null {
  const w = weekSides(ctx, snap, myTeamId)
  if (!w) return null
  const { today } = ctx.world
  const { m, wk, start, end, mine, theirs, days, rosterOf, a, b } = w
  const { odds, points } = w.score(a.side)
  return {
    week: m?.week ?? wk![0], start, end,
    opponent: theirs ? { id: theirs.id, name: theirs.name, manager: theirs.manager } : null,
    score: { mine: mine?.points ?? null, theirs: theirs?.points ?? null },
    odds, points,
    startsLeft: { mine: a.week.starts, theirs: b.week.starts },
    players: playersOf(ctx, rosterIds(ctx, rosterOf(myTeamId)), a.week),
    oppPlayers: theirs ? playersOf(ctx, rosterIds(ctx, rosterOf(theirs.id)), b.week) : [],
    idleGames: a.week.wasted,
    days: days.map((d, i) => ({
      date: d,
      mine: a.week.days[i]?.starting.length ?? 0,
      theirs: b.week.days[i]?.starting.length ?? 0,
      idle: a.week.days[i]?.idle.length ?? 0,
      open: Math.max(0, startingSeats(ctx.league.roster).length - (a.week.days[i]?.starting.length ?? 0)),
    })),
    playoffs: !!m?.playoffs,
    soFar: (() => {
      const wd = snap.weekDays?.week === (m?.week ?? wk?.[0]) ? snap.weekDays : undefined
      const mineRows = soFarOf(ctx, wd?.teams[myTeamId], snap.mineToday?.date === today ? snap.mineToday : null, today)
      const theirRows = theirs ? soFarOf(ctx, wd?.teams[theirs.id], null, today) : []
      if (!mineRows.length && !theirRows.length) return null
      const played = new Set([...mineRows, ...theirRows].flatMap((r) => r.days.map((d) => d.date)))
      return { days: [...played].sort(), mine: mineRows, theirs: theirRows }
    })(),
  }
}

/** Every team's typical week from its roster, for season-long questions. */
export function teamWeeks(ctx: Context, snap: Snapshot): Map<string, { box: ReturnType<typeof typicalWeek>; members: Member[] }> {
  const seats = startingSeats(ctx.league.roster).length
  const out = new Map<string, { box: ReturnType<typeof typicalWeek>; members: Member[] }>()
  for (const r of snap.rosters) {
    const members = rosterIds(ctx, r.players).map(({ id }) => member(ctx, id))
    out.set(r.team.id, { box: typicalWeek(members, seats), members })
  }
  return out
}

export function member(ctx: Context, id: string): Member {
  const left = ctx.teamGamesLeft(ctx.byId.get(id)?.team ?? null)
  return { id, box: ctx.perGame(id), avail: left ? ctx.gamesLeft(id) / left : 0, worth: ctx.worth(id) }
}
