/**
 * Whether a man still has the job his projection was written for.
 */
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const DIR = mkdtempSync(join(tmpdir(), 'ff-use-'))
process.env.STATE_DIR = DIR
const { roleShift, forgetUse } = await import('./recentUse.js')

const cacheFor = (week: number, season = '2026') => join(DIR, `use-${season}-${week}.json`)
const realFetch = globalThis.fetch

/** Each man as Sleeper reports him for one week. */
interface Line { name: string; pos: string; team: string; snaps?: number; car?: number; tgt?: number }

/**
 * A fixture that answers per week, so a window can be given a shape — which
 * is the whole subject here. The week is read off the request path.
 */
function sleeper(weeks: Record<number, Line[] | 'fail'>) {
  let calls = 0
  globalThis.fetch = (async (url: any) => {
    calls++
    const week = Number(/\/(\d+)\?/.exec(String(url))?.[1] ?? 0)
    const body = weeks[week]
    if (!body || body === 'fail') return new Response('nope', { status: 500 })
    return new Response(JSON.stringify(body.map((l) => {
      const [first, ...rest] = l.name.split(' ')
      return {
        player_id: l.name, team: l.team,
        player: { first_name: first, last_name: rest.join(' '), position: l.pos, team: l.team },
        stats: {
          ...(l.snaps == null ? {} : { off_snp: l.snaps }),
          ...(l.car == null ? {} : { rush_att: l.car }),
          ...(l.tgt == null ? {} : { rec_tgt: l.tgt }),
        },
      }
    })), { status: 200 })
  }) as typeof fetch
  return { get calls() { return calls } }
}

/** The caller owns the player index; here a man is his own id. */
const byName = (name: string) => name

beforeEach(() => {
  for (const w of [9, 10, 11, 12, 13] ) rmSync(cacheFor(w), { force: true })
  forgetUse()
  globalThis.fetch = realFetch
})

/** A club's snap total is the man who never came off, so this fills that seat. */
const anchor = (team: string, snaps = 60): Line =>
  ({ name: `${team} Anchor`, pos: 'QB', team, snaps })

test('a man who lost his snaps has lost the job the projection was written for', async () => {
  /*
   * The quarterback this was written for: projected 18.9 for week 14 after
   * leaving the week 13 game on nine of his club's sixty-five snaps, having
   * played every one of them for a month. The board recommended starting him
   * over a man projected 17.0 who had just scored 26.
   */
  sleeper({
    13: [{ name: 'Hurt Passer', pos: 'QB', team: 'WAS', snaps: 9 }, anchor('WAS', 65)],
    12: [{ name: 'Hurt Passer', pos: 'QB', team: 'WAS', snaps: 64 }, anchor('WAS', 64)],
    11: [{ name: 'Hurt Passer', pos: 'QB', team: 'WAS', snaps: 62 }, anchor('WAS', 62)],
  })
  const { rows } = await roleShift(2026, 13, byName, 3)
  const him = rows.get('Hurt Passer')!
  assert.equal(him.gone, true)
  assert.equal(him.slipping, true)
  assert.match(him.note!, /14% of the snaps in week 13, against 100%/)
})

test('a role that slid rather than fell is said out loud but overturns nothing', async () => {
  /*
   * The back: a quarter of his club's carries and targets, then an eighth,
   * while his backup went from a third to near half. Strictly read he had not
   * collapsed — by the third week of a slide the mean has slid too — and the
   * board recommended him on a projection written for the job he used to have.
   */
  // His own share of the ball: a quarter, a quarter, then an eighth — twelve
  // points off a mean that has already come down. Taken from the week it
  // happened in rather than invented, which is why it sits where it does.
  sleeper({
    13: [{ name: 'Fading Back', pos: 'RB', team: 'LAR', snaps: 30, car: 4, tgt: 2 },
         { name: 'Rising Back', pos: 'RB', team: 'LAR', snaps: 44, car: 19, tgt: 2 },
         { name: 'First Receiver', pos: 'WR', team: 'LAR', snaps: 58, tgt: 19 },
         anchor('LAR')],
    12: [{ name: 'Fading Back', pos: 'RB', team: 'LAR', snaps: 38, car: 12, tgt: 5 },
         { name: 'Rising Back', pos: 'RB', team: 'LAR', snaps: 40, car: 13, tgt: 2 },
         { name: 'First Receiver', pos: 'WR', team: 'LAR', snaps: 58, tgt: 20 },
         { name: 'Second Receiver', pos: 'WR', team: 'LAR', snaps: 50, tgt: 16 },
         anchor('LAR')],
    11: [{ name: 'Fading Back', pos: 'RB', team: 'LAR', snaps: 39, car: 14, tgt: 5 },
         { name: 'Rising Back', pos: 'RB', team: 'LAR', snaps: 36, car: 9, tgt: 2 },
         { name: 'First Receiver', pos: 'WR', team: 'LAR', snaps: 58, tgt: 24 },
         { name: 'Second Receiver', pos: 'WR', team: 'LAR', snaps: 50, tgt: 22 },
         anchor('LAR')],
  })
  const { rows } = await roleShift(2026, 13, byName, 3)
  const him = rows.get('Fading Back')!
  assert.equal(him.slipping, true)
  assert.equal(him.gone, false, 'a gradual slide must not be allowed to overturn an optimiser')
  assert.match(him.note!, /carries and targets/)
  // And the man who took it off him is not flagged for taking it.
  assert.equal(rows.get('Rising Back')!.slipping, false)
})

test('a small role that halves has not told us anything', async () => {
  // Proportion alone promotes every change in a bit part: a man on a tenth of
  // the snaps dropping to a twentieth has halved and means nothing.
  sleeper({
    13: [{ name: 'Bit Part', pos: 'WR', team: 'NYJ', snaps: 3, tgt: 1 }, anchor('NYJ')],
    12: [{ name: 'Bit Part', pos: 'WR', team: 'NYJ', snaps: 7, tgt: 2 }, anchor('NYJ')],
    11: [{ name: 'Bit Part', pos: 'WR', team: 'NYJ', snaps: 7, tgt: 2 }, anchor('NYJ')],
  })
  const { rows } = await roleShift(2026, 13, byName, 3)
  assert.equal(rows.get('Bit Part')!.gone, false)
  assert.equal(rows.get('Bit Part')!.slipping, false)
  assert.equal(rows.get('Bit Part')!.note, null)
})

test('a big role moving about is not a man losing it', async () => {
  // And an absolute fall alone fires on the ordinary movement of a real role.
  sleeper({
    13: [{ name: 'Busy Back', pos: 'RB', team: 'DET', snaps: 36, car: 17, tgt: 5 },
         { name: 'Other Back', pos: 'RB', team: 'DET', snaps: 20, car: 8, tgt: 2 }, anchor('DET')],
    12: [{ name: 'Busy Back', pos: 'RB', team: 'DET', snaps: 45, car: 21, tgt: 5 },
         { name: 'Other Back', pos: 'RB', team: 'DET', snaps: 14, car: 5, tgt: 1 }, anchor('DET')],
    11: [{ name: 'Busy Back', pos: 'RB', team: 'DET', snaps: 44, car: 23, tgt: 5 },
         { name: 'Other Back', pos: 'RB', team: 'DET', snaps: 15, car: 6, tgt: 1 }, anchor('DET')],
  })
  const { rows } = await roleShift(2026, 13, byName, 3)
  assert.equal(rows.get('Busy Back')!.gone, false)
})

test("a quarterback has no share of the ball, because it would restate his snaps", async () => {
  sleeper({
    13: [{ name: 'A Passer', pos: 'QB', team: 'BUF', snaps: 60, car: 8 },
         { name: 'A Back', pos: 'RB', team: 'BUF', snaps: 40, car: 18, tgt: 3 }],
    12: [{ name: 'A Passer', pos: 'QB', team: 'BUF', snaps: 60, car: 7 },
         { name: 'A Back', pos: 'RB', team: 'BUF', snaps: 40, car: 17, tgt: 3 }],
  })
  const { rows } = await roleShift(2026, 13, byName, 2)
  assert.deepEqual(rows.get('A Passer')!.weeks.map((w) => w.touches), [null, null])
  assert.equal(rows.get('A Passer')!.touchFall, null)
  // His team-mate's share is of the whole club, the quarterback's carries included.
  assert.ok(rows.get('A Back')!.weeks[0].touches! < 1)
})

test('a week nobody could read is skipped, not counted as a man not playing', async () => {
  /*
   * The mistake this module exists to avoid, made by the module itself. A
   * failed request has the same shape as a week off, and reading it as one
   * would mark every man in the league as having lost his job.
   */
  sleeper({
    13: [{ name: 'A Starter', pos: 'WR', team: 'SEA', snaps: 58, tgt: 9 }, anchor('SEA')],
    12: 'fail',
    11: [{ name: 'A Starter', pos: 'WR', team: 'SEA', snaps: 57, tgt: 8 }, anchor('SEA')],
  })
  const { rows, note } = await roleShift(2026, 13, byName, 3)
  assert.equal(rows.get('A Starter')!.gone, false)
  assert.deepEqual(rows.get('A Starter')!.weeks.map((w) => w.week), [13, 11])
  assert.match(note, /13, 11/)
})

test('with no week readable at all it says so rather than reporting nobody moved', async () => {
  sleeper({ 13: 'fail', 12: 'fail' })
  const out = await roleShift(2026, 13, byName, 2)
  assert.equal(out.rows.size, 0)
  assert.equal(out.note, 'no weeks read')
  assert.equal(out.through, 0)
})

test("a man his club's index cannot place is left out rather than guessed at", async () => {
  sleeper({ 13: [{ name: 'A Starter', pos: 'WR', team: 'SEA', snaps: 58, tgt: 9 }, anchor('SEA')] })
  const { rows } = await roleShift(2026, 13, (name) => (name === 'A Starter' ? null : name), 1)
  assert.equal(rows.has('A Starter'), false)
})

test('an empty week is not cached, so the next request asks again', async () => {
  const s = sleeper({ 13: [] })
  await roleShift(2026, 13, byName, 1)
  await roleShift(2026, 13, byName, 1)
  assert.equal(s.calls, 2)
})

test('a week that was read is served from the cache', async () => {
  const s = sleeper({
    13: [{ name: 'A Starter', pos: 'WR', team: 'SEA', snaps: 58, tgt: 9 }, anchor('SEA')],
  })
  await roleShift(2026, 13, byName, 1)
  await roleShift(2026, 13, byName, 1)
  assert.equal(s.calls, 1)
})
