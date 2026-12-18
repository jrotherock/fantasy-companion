/**
 * Everything about a Yahoo league that is not my own team.
 *
 * The browser sensor could read exactly one page — my team — because that is
 * the only Yahoo URL that needs no ids guessed at. Four features were written
 * against data it could never supply and have been dark all season: the trade
 * finder, the opponent's lineup, the transaction feed and the luck split. This
 * is where the API puts what they need.
 *
 * Deliberately a store rather than a client. Nothing above this line knows how
 * Yahoo shapes a response, so the one adapter that does can be written against
 * the real thing once access is granted, rather than guessed at now and found
 * to be wrong in October. Everything reads a snapshot with an honest
 * timestamp, exactly as the roster capture does.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { statePath } from './paths.js'
import type { Move } from './transactions.js'
import type { WeekScores } from './allplay.js'
import type { YSettings, YStanding } from './yahooParse.js'

const STORE = statePath('yahoo-leagues.json')

export interface Squad {
  teamId: string
  manager: string
  /** The team's own name, which is what the league page shows beside the manager's. */
  name?: string
  players: {
    id: string; name: string; pos: string | null; projected: number | null
    /** Yahoo's status code and injury note, as the API gave them: 'D', 'Knee - Meniscus'. */
    status?: string | null; injury?: string | null
  }[]
  /** Who is in a starting slot this week. */
  starters?: string[]
  /** Names Yahoo gave that the player map could not match, kept so a gap can be seen. */
  unmatched?: string[]
}

/** The week in progress: every team's points so far and Yahoo's projection for it. */
export interface Current {
  week: number
  /** When it was read. */
  at: number
  status: string | null
  sides: { teamId: string; name: string; points: number | null; projected: number | null }[]
  pairs: [string, string][]
}

export interface LeagueWide {
  yahooLeagueId: string
  /** When this was read, because a stale league is worse than an absent one. */
  at: number
  myTeamId: string | null
  squads: Squad[]
  transactions: Move[]
  weeks: WeekScores[]
  /** Who played whom, per week, for separating the record from the draw. */
  draw: { week: number; pairs: [string, string][] }[]
  name?: string
  /** A guillotine league has no opponents, so no draw and no luck split. */
  guillotine?: boolean
  /** Yahoo saying the season is done. See `YLeague.finished`. */
  finished?: boolean
  teams?: { teamId: string; name: string; manager: string }[]
  standings?: YStanding[]
  current?: Current | null
  settings?: YSettings | null
  /**
   * My own finished weeks, as they were played: who started, who was on the
   * roster, and what each scored. A week that is over never changes, so each
   * is read once — and it is the only way to grade a lineup afterwards.
   */
  mineWeeks?: { week: number; starters: string[]; players: string[]; points: Record<string, number> }[]
  /** When each part was last written, since each arrives on its own schedule. */
  partsAt?: Record<string, number>
}

type Store = Record<string, LeagueWide>

export function load(): Store {
  if (!existsSync(STORE)) return {}
  try { return JSON.parse(readFileSync(STORE, 'utf8')) as Store } catch { return {} }
}

function save(s: Store): void {
  mkdirSync(dirname(STORE), { recursive: true })
  writeFileSync(STORE, JSON.stringify(s, null, 1))
}

/**
 * Merged rather than replaced, part by part.
 *
 * The four parts arrive on different schedules — rosters change slowly,
 * transactions constantly, scores weekly — so a poll that fetched one of them
 * must not blank the other three. This is the same rule that stopped an empty
 * roster push reporting a team with nobody on it, applied one level up.
 */
export function record(msg: Partial<LeagueWide> & { yahooLeagueId: string }): LeagueWide {
  const store = load()
  const prev = store[msg.yahooLeagueId]
  const keep = <T,>(next: T[] | undefined, old: T[] | undefined): T[] =>
    next && next.length ? next : (old ?? [])
  const now = Date.now()
  const partsAt = { ...(prev?.partsAt ?? {}) }
  for (const k of ['squads', 'transactions', 'weeks', 'draw', 'standings', 'current', 'settings'] as const) {
    if (msg[k] != null) partsAt[k] = now
  }
  const rec: LeagueWide = {
    yahooLeagueId: msg.yahooLeagueId,
    at: now,
    myTeamId: msg.myTeamId ?? prev?.myTeamId ?? null,
    squads: keep(msg.squads, prev?.squads),
    transactions: keep(msg.transactions, prev?.transactions),
    weeks: keep(msg.weeks, prev?.weeks),
    draw: keep(msg.draw, prev?.draw),
    name: msg.name ?? prev?.name,
    guillotine: msg.guillotine ?? prev?.guillotine,
    finished: msg.finished ?? prev?.finished,
    teams: keep(msg.teams, prev?.teams),
    standings: keep(msg.standings, prev?.standings),
    current: msg.current ?? prev?.current ?? null,
    settings: msg.settings ?? prev?.settings ?? null,
    mineWeeks: keep(msg.mineWeeks, prev?.mineWeeks),
    partsAt,
  }
  store[msg.yahooLeagueId] = rec
  save(store)
  return rec
}

/**
 * What is known about a league, or nothing.
 *
 * A record with no squads in it is not a league, in the same way an empty
 * roster capture is not a roster: reading one back as "a league where nobody
 * has any players" is a different and much more alarming thing to be told.
 */
export function forLeague(yahooLeagueId: string): LeagueWide | null {
  const rec = load()[yahooLeagueId]
  return rec && (rec.squads.length || rec.transactions.length || rec.weeks.length ||
    rec.standings?.length || rec.current)
    ? rec
    : null
}

/** My squad and everyone else's, the shape the trade finder wants. */
export function squadsFor(
  yahooLeagueId: string,
  myTeamId: string | null,
): { mine: Squad; others: Squad[] } | null {
  const wide = forLeague(yahooLeagueId)
  if (!wide || !wide.squads.length) return null
  const me = myTeamId ?? wide.myTeamId
  const mine = wide.squads.find((s) => s.teamId === me)
  if (!mine) return null
  return { mine, others: wide.squads.filter((s) => s.teamId !== me) }
}

/**
 * Whether I have been cut from a guillotine league.
 *
 * Yahoo releases a chopped team's players to waivers, so the signal is my
 * squad being empty while the others still hold theirs. It has to be read in
 * that order: an empty squad on its own is equally what an unread league
 * looks like, and calling that a chop would announce the end of a season on
 * the strength of a failed request.
 *
 * `chopFor` cannot answer this. It filters the chopped out of the standings
 * and then finds no row for me, so it returns the same null as a league the
 * API has never touched — which left every screen unable to tell "you are
 * out" from "we do not know yet", and advising a lineup for a roster that
 * does not exist any more.
 */
export function choppedOut(
  yahooLeagueId: string,
): { week: number | null; at: number } | null {
  const wide = forLeague(yahooLeagueId)
  if (!wide?.guillotine || !wide.standings?.length || !wide.squads.length) return null
  const me = wide.myTeamId
  if (!me) return null
  const mine = wide.squads.find((s) => s.teamId === me)
  // A squad nobody read says nothing about whether I still hold a roster.
  if (!mine || mine.players.length) return null
  // And somebody else still holding one is what makes this a cut rather than
  // a league-wide read that came back empty.
  if (!wide.squads.some((sq) => sq.teamId !== me && sq.players.length)) return null
  return { week: lastPlayed(wide, me), at: wide.partsAt?.squads ?? wide.at }
}

/**
 * The last week I scored in, which for a chopped team is the week it ended.
 *
 * It used to report `current.week` — the week being read, not the week it
 * happened in — so a banner raised in week 11 went on announcing a fresh
 * disaster every Tuesday: "you were cut in week 15" about something five
 * weeks old. Nothing in the store records when the cut landed, and the
 * nearest honest substitute is the last week Yahoo has me scoring in.
 *
 * Null rather than a guess where there is nothing to read: the screens all
 * take a null week and simply leave the clause out, which is the right
 * outcome. A nought is not a score for this purpose — a chopped team that
 * Yahoo keeps listing at nothing would otherwise date the cut to whichever
 * week was read last, which is the bug over again.
 */
function lastPlayed(wide: LeagueWide, teamId: string): number | null {
  const weeks = (wide.weeks ?? [])
    .filter((w) => w.teams.some((t) => t.teamId === teamId && t.points > 0))
    .map((w) => w.week)
  return weeks.length ? Math.max(...weeks) : null
}

/**
 * A season that is over, and how.
 *
 * Every one of these looked to the app exactly like a league whose scoreline
 * had not been read yet, because that is the same absence: no matchup. So it
 * went on building lineups, raising waiver holes and pushing alerts for teams
 * with no game to play — a 7-7 side eliminated the Sunday before was still
 * being told its only quarterback was questionable with no cover.
 *
 * The four states a null matchup used to cover:
 *
 *   - won: a guillotine league with nobody left to cut.
 *   - bye: through to the next round, which is why there is no game.
 *   - eliminated: no game because the season is over.
 *   - and nothing read at all, which is the only one that should say so.
 *
 * Silent unless it is sure. Where the seed or the number of berths cannot be
 * read, a bye and an elimination cannot be told apart, and saying the wrong
 * one of those is worse than saying neither.
 */
export type Outcome =
  | { kind: 'won'; week: number | null; at: number }
  | { kind: 'bye'; week: number; place: number | null; of: number | null; at: number }
  | {
      kind: 'eliminated'
      week: number
      place: number | null
      of: number | null
      at: number
      /**
       * Which playoff round it ended in, or null where the bracket was never
       * reached at all. A side knocked out in the first round and a side that
       * finished 7th are both out, and they are not the same season.
       */
      round: number | null
    }

export function outcomeFor(yahooLeagueId: string): Outcome | null {
  const wide = forLeague(yahooLeagueId)
  const me = wide?.myTeamId
  if (!wide || !me) return null

  /*
   * A guillotine league ends when there is nobody left to cut: my roster is
   * the only one with players in it. The mirror of `choppedOut`, and it has
   * to be read in the same careful order — a league-wide read that came back
   * empty would otherwise crown whoever was read first.
   */
  if (wide.guillotine) {
    const mine = wide.squads.find((sq) => sq.teamId === me)
    const others = wide.squads.filter((sq) => sq.teamId !== me)
    if (!mine?.players.length) return null
    const released = others.length > 0 && others.every((sq) => !sq.players.length)
    /*
     * Or Yahoo says the season is done, which is the case the roster check
     * cannot see. It does not release the final loser's roster the way it
     * releases every earlier one — the two finalists both still held full
     * squads a week after the final — so waiting for an empty board waits
     * forever.
     *
     * Which means holding a roster at the end does not make me the winner:
     * the man I beat is holding one too. The final week's scoreline decides
     * it, from the same standings rows the chopping block was read off.
     */
    const alive = others.filter((sq) => sq.players.length)
    const pointsOf = (teamId: string) =>
      wide.standings?.find((r) => r.teamId === teamId)?.pointsWeek ?? null
    const outscored = ((): boolean => {
      if (!wide.finished || !alive.length) return false
      // Settled against my own final score, so it has to be a number before
      // anything is compared to it — a check the types then enforce below.
      const mine = pointsOf(me)
      if (mine == null) return false
      return alive.every((sq) => {
        const theirs = pointsOf(sq.teamId)
        // An unread rival is not a beaten one, and neither is a tied one: a
        // dead heat in the final is not a man who won it.
        return theirs != null && theirs < mine
      })
    })()
    return released || outscored
      ? { kind: 'won', week: wide.current?.week ?? null, at: wide.partsAt?.squads ?? wide.at }
      : null
  }

  /*
   * Head-to-head. Not being drawn only means something once the bracket has
   * started — before that it is a league nobody has read, which is most of
   * them most of the time.
   */
  const start = wide.settings?.playoffStartWeek ?? null
  const week = wide.current?.week ?? null
  if (start == null || week == null || week < start) return null

  /*
   * Read against the pairs rather than the teams listed, because Yahoo draws
   * a first-round bye as a matchup with one side in it — so a man on a bye is
   * in the week's teams and in nobody's pair, and the pairs are the question.
   */
  const pairs = wide.current?.pairs ?? []
  // No pairs at all is a scoreboard nobody read, not a week nobody is playing.
  if (!pairs.length) return null
  if (pairs.some(([a, b]) => a === me || b === me)) return null

  const place = wide.standings?.find((r) => r.mine)?.rank ?? null
  const berths = wide.settings?.playoffTeams ?? null
  if (place == null || berths == null) return null

  /*
   * A seed inside the bracket is only through on a bye in the first round.
   * After that, everybody still alive is drawn — so no game in a later round
   * means a game was lost in the one before it, whatever the seed says. Read
   * as a bye, a side knocked out of round one was being told it had advanced.
   */
  const round = week - start + 1
  const common = { week, place, of: wide.standings?.length ?? null, at: wide.partsAt?.standings ?? wide.at }
  if (place <= berths && round === 1) return { kind: 'bye', ...common }
  return {
    kind: 'eliminated',
    ...common,
    // Out of the bracket from the start is not a round it ended in.
    round: place <= berths ? round - 1 : null,
  }
}

/** Where I stand against the chopping block this week. */
export interface Chop {
  week: number | null
  /** My place among the survivors by live projection, and how many survive. */
  place: number
  of: number
  projected: number | null
  points: number | null
  fromChop: number | null
  cushion: number | null
  onTheBlock: boolean
  bottom: { teamId: string; name: string; manager: string; mine: boolean
            projected: number | null; points: number | null; faab: number | null }[]
  faab: number | null
  at: number
}

/**
 * Where I stand against the chopping block, from Yahoo's own standings.
 *
 * A guillotine week is not a game against anybody: the lowest score is cut,
 * so the only margin that means anything is the one over whoever is projected
 * lowest among the others. Yahoo ranks the survivors by live projection and
 * says how far each is from the chop in points so far; this adds the cushion
 * in projection, which is the number that moves as the week plays out.
 *
 * Null for a league the API has not read, where the tile falls back to what
 * the extension captured.
 */
export function chopFor(yahooLeagueId: string): Chop | null {
  const wide = forLeague(yahooLeagueId)
  if (!wide?.guillotine || !wide.standings?.length) return null
  // The chopped have no players left: Yahoo releases them to waivers.
  const alive = new Set(wide.squads.filter((sq) => sq.players.length).map((sq) => sq.teamId))
  const rows = wide.standings
    .filter((r) => !alive.size || alive.has(r.teamId))
    .filter((r) => r.projectedWeek != null)
    .sort((a, b) => (b.projectedWeek ?? 0) - (a.projectedWeek ?? 0))
  const me = rows.find((r) => r.mine)
  if (!me) return null
  const others = rows.filter((r) => !r.mine)
  const lowest = others[others.length - 1] ?? null
  const place = rows.indexOf(me) + 1
  const row = (r: YStanding) => ({
    teamId: r.teamId, name: r.name, manager: r.manager, mine: r.mine,
    projected: r.projectedWeek, points: r.pointsWeek,
    // What he has left to bid with, which is what a chopped team's roster costs.
    faab: r.faab,
  })
  return {
    week: wide.current?.week ?? null,
    place,
    of: rows.length,
    projected: me.projectedWeek,
    points: me.pointsWeek,
    /** Yahoo's figure: points so far, less those of whoever is on the block. */
    fromChop: me.fromChop,
    /** Projected cushion over the lowest of the others; negative means I am the one. */
    cushion: lowest && me.projectedWeek != null && lowest.projectedWeek != null
      ? Number((me.projectedWeek - lowest.projectedWeek).toFixed(2))
      : null,
    onTheBlock: place === rows.length,
    bottom: rows.slice(-3).map(row),
    faab: me.faab,
    at: wide.partsAt?.standings ?? wide.at,
  }
}
