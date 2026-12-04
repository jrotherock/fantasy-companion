import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sleeperWeek, sleeperWeekDays, sleeperWeeksToRead } from './outlook.js'
import { budgetOf } from './adds.js'
import type { Snapshot } from './inseason.js'
import type { YahooWeek } from './types.js'

// 2026-27 as Yahoo has it after the NBA Cup join: week 7 is two weeks, Nov 30 – Dec 13, and week 8 starts Dec 14.
const weeks: YahooWeek[] = [
  [1, '2026-10-20', '2026-10-25'],
  ...Array.from({ length: 5 }, (_, i): YahooWeek => [i + 2, new Date(Date.UTC(2026, 9, 26 + 7 * i)).toISOString().slice(0, 10), new Date(Date.UTC(2026, 10, 1 + 7 * i)).toISOString().slice(0, 10)]),
  [7, '2026-11-30', '2026-12-13'],
  ...Array.from({ length: 13 }, (_, i): YahooWeek => [i + 8, new Date(Date.UTC(2026, 11, 14 + 7 * i)).toISOString().slice(0, 10), new Date(Date.UTC(2026, 11, 20 + 7 * i)).toISOString().slice(0, 10)]),
]

test("Sleeper's weeks stay seven days from the opener's Monday, where Yahoo joins two (the NBA Cup, 2026-12-04)", () => {
  const opener = '2026-10-20'
  assert.equal(sleeperWeek(opener, '2026-10-20'), 1)
  assert.equal(sleeperWeek(opener, '2026-10-25'), 1)
  assert.equal(sleeperWeek(opener, '2026-10-26'), 2)
  assert.equal(sleeperWeek(opener, '2026-11-29'), 6)
  // Yahoo's week 7 is Sleeper's 7 and 8; Yahoo's 8 is Sleeper's 9 (read from Sleeper on 2026-12-04).
  assert.equal(sleeperWeek(opener, '2026-11-30'), 7)
  assert.equal(sleeperWeek(opener, '2026-12-06'), 7)
  assert.equal(sleeperWeek(opener, '2026-12-07'), 8)
  assert.equal(sleeperWeek(opener, '2026-12-13'), 8)
  assert.equal(sleeperWeek(opener, '2026-12-14'), 9)
  assert.deepEqual(sleeperWeekDays(opener, 8), { start: '2026-12-07', end: '2026-12-13' })
  assert.deepEqual(sleeperWeekDays(opener, 1), { start: '2026-10-19', end: '2026-10-25' })
  // What to read: in the joined week's first half, its second half's projections too; after it, Sleeper's 9 for
  // Yahoo's 8; on a plain week, just that week.
  assert.deepEqual(sleeperWeeksToRead(opener, '2026-12-04', '2026-12-13'), { logs: [1, 2, 3, 4, 5, 6, 7], proj: [7, 8] })
  assert.deepEqual(sleeperWeeksToRead(opener, '2026-12-08', '2026-12-13').proj, [8])
  assert.deepEqual(sleeperWeeksToRead(opener, '2026-12-15', '2026-12-20'), { logs: [1, 2, 3, 4, 5, 6, 7, 8, 9], proj: [9] })
  assert.deepEqual(sleeperWeeksToRead(opener, '2026-11-24', '2026-11-29').proj, [6])
})

test("a season's adds are paced by days: the joined matchup gets two weeks' share to stream with", () => {
  const snap = (used: number) => ({ weeks, rosters: [{ team: { id: '4', addsThisWeek: 0, moves: used }, players: [] }], scoreboard: [], settings: null } as unknown as Snapshot)
  const league = { adds: { perWeek: 20, season: 100 } }
  // From Dec 1: the 14-day joined week and 13 more of 7 days = 105 days, 14 weeks.
  const joined = budgetOf(snap(20), '4', league, '2026-12-01')
  const plain = budgetOf(snap(20), '4', league, '2026-12-15')
  assert.equal(joined.weeksLeft, 14)
  // 80 left, 8 kept back: 72 over 105 days is 4.8 a seven-day week, 9.6 for the joined one, streams to 14 (1.5x).
  assert.equal(joined.pace!.toFixed(2), '4.80')
  assert.equal(joined.forStreams, 14)
  // A plain week after it: 72 over 91 days, 5.5 a week, 8 to stream.
  assert.equal(plain.forStreams, 8)
})

test("ESPN's schedule replaces ours from today on: added games count, a moved one leaves, a played one stays, a short read is refused", async () => {
  const { scheduleUpdate } = await import('./sources.js')
  const g = (id: string, date: string) => ({ id, date, tip: null, home: 'PHI', away: 'ATL' } as const)
  const had = [g('1', '2026-12-01'), g('2', '2026-12-03'), g('3', '2026-12-12'), g('4', '2026-12-13'), g('9', '2026-12-14')]
  // ESPN no longer lists played game 2, nor future game 9 (moved to the 15th as 10); adds the Cup window's 5 and 6.
  const fresh = [g('1', '2026-12-01'), g('5', '2026-12-04'), g('6', '2026-12-06'), g('3', '2026-12-12'), g('4', '2026-12-13'), g('10', '2026-12-15')]
  assert.deepEqual(scheduleUpdate(had, fresh, '2026-12-04')!.map((x) => x.id), ['1', '2', '5', '6', '3', '4', '10'])
  assert.equal(scheduleUpdate(had, fresh.slice(0, 4), '2026-12-04'), null, 'a short read keeps what we had')
  assert.equal(scheduleUpdate(had, [], '2026-12-04'), null)
})
