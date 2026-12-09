/**
 * Whether a projection is still describing the job a man actually has.
 *
 * A weekly projection is published days before kickoff and revised slowly. It
 * is a forecast of a role as much as of a player, and when the role changes
 * the number is the last thing to notice. Three starters in one week were
 * recommended on figures that had stopped being about them:
 *
 *   - A quarterback projected 18.9 who had left the previous game after nine
 *     snaps, against the one projected 17.0 who had just scored 26.
 *   - A back projected 15.8 who had taken four carries while his backup took
 *     nineteen, against a receiver projected 13.3 coming off 18.
 *
 * Both were promoted into lineups on the strength of the projection alone. The
 * app already had the shape of this answer — `usage.ts` reads snap and target
 * share — but from nflverse, which lands a week or more behind, so the week
 * that mattered was never in it. Sleeper publishes the same counts within
 * hours of a game, and the app is already talking to it for the projections.
 *
 * This reads a role rather than a performance on purpose. Points are noisy
 * enough over one game that "he scored badly" says little; being on the field
 * for a third of the snaps he used to play says what his club has decided.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { statePath } from './paths.js'

const POSITIONS = ['QB', 'RB', 'WR', 'TE']

/** His week, as a share of what his own club did that week. */
export interface UseWeek {
  week: number
  /** Share of his club's offensive snaps, or null where none were recorded. */
  snaps: number | null
  /** Share of his club's carries and targets. Null for a quarterback. */
  touches: number | null
}

export interface Shift {
  /** Latest completed week first. */
  weeks: UseWeek[]
  /**
   * How far his latest week fell below the mean of the weeks before it, as a
   * share of his club's own snaps. Positive is a fall. Null where there is
   * not enough to compare.
   */
  snapFall: number | null
  /** The same for the ball. */
  touchFall: number | null
  /**
   * His role has gone — far enough that the projection should not be read as a
   * forecast of this week.
   */
  gone: boolean
  /**
   * His role is shrinking, which is worth saying beside a recommendation
   * without being grounds to overturn one. Always true where `gone` is.
   */
  slipping: boolean
  /** The fall, as a sentence, where there is one. */
  note: string | null
}

/**
 * How much of a role has to disappear before the projection stops describing
 * him.
 *
 * Half of it, and at least fifteen points of his club's own snaps or
 * opportunities. Both halves are needed: proportion alone promotes every
 * change in a small role — a man going from a tenth of the snaps to a
 * twentieth has halved and told us nothing — while an absolute fall alone
 * fires on the ordinary week-to-week movement of a big one.
 *
 * Provisional, and deliberately round rather than falsely precise. Unlike
 * COIN_FLIP and SPLIT_BAND, which were measured on five figures' worth of
 * historical pairs, this is a line drawn where the case that prompted it sits
 * well clear of it: a quarterback at a fifth of his usual snaps. Over the 328
 * men holding at least a third of their club's snaps in some week of the
 * window, it speaks for 20 of them. When the season review has weeks of these
 * to score, it should be set from them.
 */
export const GONE_SHARE = 0.5
export const GONE_POINTS = 0.15

/**
 * The same question asked loosely, for a role that slid rather than fell.
 *
 * `gone` reverses the optimiser's order, so it has to be strict. But the
 * measure it uses — the latest week against the mean of the weeks before it —
 * is weakest exactly where a decline is gradual, because by the third week of
 * a slide the mean has slid too. The back this was written for lost his job
 * over a fortnight rather than in an afternoon: a quarter of his club's
 * carries and targets, then an eighth, while his backup went from a third to
 * near half. Strictly read he had not collapsed, and the board recommended
 * him on a projection written for the job he used to have.
 *
 * So there is a second, wider line that changes no decision and only travels
 * with one as evidence. At this width it speaks for 42 of those 328 — one in
 * eight, which is far too many to let it overrule an optimiser and about
 * right for a sentence on a card.
 */
export const SLIPPING_SHARE = 0.6
export const SLIPPING_POINTS = 0.10

const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : Number.parseFloat(String(v ?? ''))
  return Number.isFinite(n) ? n : null
}

interface Raw {
  /** Sleeper's own id. */
  id: string
  name: string
  pos: string
  team: string
  snaps: number | null
  carries: number | null
  targets: number | null
}

const cacheFor = (season: string, week: number) => statePath(`use-${season}-${week}.json`)
const memo = new Map<string, { at: number; rows: Raw[] }>()

/** Drop what is held in memory. For tests, which write the cache files themselves. */
export function forgetUse(): void { memo.clear() }

/*
 * A finished week's counts do not change, so a week behind the current one is
 * read once and kept. The current week is still being played and is re-read,
 * though nothing here asks for it — `roleShift` only ever looks at weeks that
 * are over.
 */
const MAX_AGE = 3600000

async function weekUse(season: string, week: number): Promise<Raw[]> {
  const key = `${season}-${week}`
  const held = memo.get(key)
  if (held && Date.now() - held.at < MAX_AGE) return held.rows
  const file = cacheFor(season, week)
  if (existsSync(file)) {
    try {
      const cached = JSON.parse(readFileSync(file, 'utf8')) as { at: number; rows: Raw[] }
      if (cached.rows && Date.now() - cached.at < MAX_AGE * 24 * 7) {
        memo.set(key, { at: Date.now(), rows: cached.rows })
        return cached.rows
      }
    } catch { /* a torn cache is not worth failing over */ }
  }

  const qs = POSITIONS.map((p) => `position[]=${p}`).join('&')
  const res = await fetch(
    `https://api.sleeper.app/stats/nfl/${season}/${week}?season_type=regular&${qs}`,
    { headers: { 'user-agent': 'Mozilla/5.0 (fantasy companion, personal use)' } },
  )
  if (!res.ok) throw new Error(`sleeper stats ${res.status}`)
  const rows: Raw[] = []
  for (const row of (await res.json()) as any[]) {
    const pl = row.player ?? {}
    const id = String(row.player_id ?? pl.player_id ?? '')
    const name = [pl.first_name, pl.last_name].filter(Boolean).join(' ').trim()
    const team = String(row.team ?? pl.team ?? '').toUpperCase()
    const pos = String(pl.position ?? '').toUpperCase()
    if (!id || !name || !team || !pos) continue
    const st = row.stats ?? {}
    rows.push({
      id, name, pos, team,
      snaps: num(st.off_snp), carries: num(st.rush_att), targets: num(st.rec_tgt),
    })
  }
  /*
   * An empty answer is not kept. Sleeper returning nothing for a week is the
   * same shape as a week in which nobody played, and holding that for an hour
   * would have every man in the app reading as having lost his job — which is
   * the one mistake this module exists to avoid making.
   */
  if (!rows.length) return rows
  memo.set(key, { at: Date.now(), rows })
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify({ at: Date.now(), week, season, rows }))
  } catch { /* the cache is a convenience */ }
  return rows
}

/** Latest against the mean of what came before, as a fall. */
function fall(series: (number | null)[]): number | null {
  const [latest, ...before] = series
  if (latest == null) return null
  const had = before.filter((v): v is number => v != null)
  if (!had.length) return null
  const mean = had.reduce((a, b) => a + b, 0) / had.length
  return mean - latest
}

const fell = (
  latest: number | null, f: number | null, points: number, share: number,
): boolean =>
  latest != null && f != null && f >= points && latest <= (latest + f) * share

const pct = (v: number) => `${Math.round(v * 100)}%`

/**
 * Every man whose role moved, over the weeks up to and including `through`.
 *
 * `resolve` turns Sleeper's own name, position and club into the id the rest
 * of the app uses, exactly as `roleFor` does — the caller owns the player
 * index, and this module should not know which one it is.
 *
 * A week that cannot be read is skipped rather than counted as nought: a
 * failed request is not a man who stopped playing, and treating it as one
 * would be the very mistake this exists to catch.
 */
export async function roleShift(
  season: number,
  through: number,
  resolve: (name: string, pos: string, team: string) => string | null,
  lookback = 4,
): Promise<{ rows: Map<string, Shift>; note: string; through: number }> {
  const weeks = Array.from({ length: lookback }, (_, i) => through - i).filter((w) => w >= 1)
  const read = await Promise.all(
    weeks.map((w) => weekUse(String(season), w).then((rows) => ({ w, rows })).catch(() => null)),
  )
  const got = read.filter((r): r is { w: number; rows: Raw[] } => !!r)
  const rows = new Map<string, Shift>()
  if (!got.length) return { rows, note: 'no weeks read', through: 0 }

  /** Per week: each club's own snap and opportunity totals. */
  const perWeek = got.map(({ w, rows: raw }) => {
    const snapsOf = new Map<string, number>()
    const touchesOf = new Map<string, number>()
    for (const r of raw) {
      // A club's offensive snap count is the most any one of its players
      // played: everybody else's share is read against the man who never came
      // off, which is what a share of the offence means.
      if (r.snaps != null) snapsOf.set(r.team, Math.max(snapsOf.get(r.team) ?? 0, r.snaps))
      const t = (r.carries ?? 0) + (r.targets ?? 0)
      if (t) touchesOf.set(r.team, (touchesOf.get(r.team) ?? 0) + t)
    }
    return { week: w, raw, snapsOf, touchesOf }
  }).sort((a, b) => b.week - a.week)

  const series = new Map<string, { pos: string; name: string; weeks: UseWeek[] }>()
  for (const { week, raw, snapsOf, touchesOf } of perWeek) {
    for (const r of raw) {
      const id = resolve(r.name, r.pos, r.team)
      if (!id) continue
      const teamSnaps = snapsOf.get(r.team) ?? 0
      const teamTouches = touchesOf.get(r.team) ?? 0
      const hit = series.get(id) ?? { pos: r.pos, name: r.name, weeks: [] }
      hit.weeks.push({
        week,
        snaps: teamSnaps && r.snaps != null ? r.snaps / teamSnaps : null,
        // A quarterback's opportunities are not the ball in the sense meant
        // here — he touches it on every play his club runs, so the share is a
        // restatement of his snaps and says nothing new.
        touches: r.pos === 'QB' || !teamTouches
          ? null
          : ((r.carries ?? 0) + (r.targets ?? 0)) / teamTouches,
      })
      series.set(id, hit)
    }
  }

  for (const [id, { name, weeks }] of series) {
    const snapFall = fall(weeks.map((w) => w.snaps))
    const touchFall = fall(weeks.map((w) => w.touches))
    const snaps = weeks[0]?.snaps ?? null
    const touches = weeks[0]?.touches ?? null
    const snapGone = fell(snaps, snapFall, GONE_POINTS, GONE_SHARE)
    const touchGone = fell(touches, touchFall, GONE_POINTS, GONE_SHARE)
    const snapSlip = fell(snaps, snapFall, SLIPPING_POINTS, SLIPPING_SHARE)
    const touchSlip = fell(touches, touchFall, SLIPPING_POINTS, SLIPPING_SHARE)
    /*
     * The snaps lead where both moved. Being on the field is the plainer fact
     * and the one a reader can check, and a man who lost his snaps has lost
     * the ball with them; the reverse is the interesting case and gets its own
     * sentence.
     */
    const note = snapSlip && snaps != null
      ? `${name} played ${pct(snaps)} of the snaps in week ${weeks[0].week}, against ${pct(snaps + snapFall!)} in the weeks before it.`
      : touchSlip && touches != null
        ? `${name} took ${pct(touches)} of his club's carries and targets in week ${weeks[0].week}, against ${pct(touches + touchFall!)} in the weeks before it.`
        : null
    rows.set(id, {
      weeks, snapFall, touchFall,
      gone: snapGone || touchGone,
      slipping: snapSlip || touchSlip,
      note,
    })
  }
  return { rows, note: `weeks ${got.map((g) => g.w).join(', ')}`, through: perWeek[0].week }
}
