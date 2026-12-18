/**
 * A tile during a game.
 *
 * "Lineup set, nobody flagged" is a sentence about a decision that has closed,
 * and "watch one starter" after his kickoff asks for something no longer
 * possible. Both were shown all Sunday.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  weekState, liveWhy, scoreRead, paceOf, moversOf, leadOf, phaseAsRead, doubt, tileOrder,
  startersOf, foldMarks,
  theirRemaining, OPPONENT_FRESH, winChance,
} from './cockpit.js'
import type { Player, PlayerId } from '../kernel/types.js'

const HOUR = 3600000
const NOW = Date.parse('2026-09-13T18:00:00Z')

const players = new Map<PlayerId, Player>(
  [['a', 'SEA'], ['b', 'NE'], ['c', 'GB'], ['d', 'KC']].map(([id, team]) =>
    [id, { id, name: id, pos: 'RB', team, byeWeek: null, ids: {} } as Player]),
)
const kicks = new Map<string, number>([
  ['SEA', NOW - 4 * HOUR],   // finished
  ['NE', NOW - 4 * HOUR],    // finished
  ['GB', NOW - HOUR],        // in progress
  ['KC', NOW + 3 * HOUR],    // still to come
])

test('a week knows what has finished, what is running and what is still to come', () => {
  const st = weekState(['a', 'b', 'c', 'd'], players, kicks, NOW)
  assert.deepEqual(st, { started: true, toPlay: 1, playing: 1, done: 2 })
})

test('before any kickoff the week has not started', () => {
  const st = weekState(['d'], players, kicks, NOW)
  assert.equal(st.started, false)
  assert.equal(st.toPlay, 1)
})

test('a close week still running is the one worth catching the eye', () => {
  const out = liveWhy(84.2, 79.9, { toPlay: 2, playing: 1, done: 4 })
  assert.equal(out.urgency, 'watch')
  assert.equal(out.action, 'Live')
  assert.match(out.why, /^Up 4\.3 · 1 playing, 2 still to come\./)
})

test('a blowout still running does not', () => {
  assert.equal(liveWhy(120, 60, { toPlay: 1, playing: 0, done: 5 }).urgency, 'quiet')
})

test('once every starter is done the week is reported as decided', () => {
  const won = liveWhy(104.2, 98.1, { toPlay: 0, playing: 0, done: 9 })
  assert.equal(won.action, 'Won')
  assert.equal(won.urgency, 'quiet')
  assert.match(won.why, /104\.2 to 98\.1/)
  assert.equal(liveWhy(90, 99, { toPlay: 0, playing: 0, done: 9 }).action, 'Lost')
})

test('with no opponent captured it reports a total, not a scoreline', () => {
  const running = liveWhy(84.2, null, { toPlay: 2, playing: 1, done: 4 })
  assert.equal(running.action, 'Live')
  assert.match(running.why, /^84\.2 so far · 1 playing, 2 still to come\.$/)
  const done = liveWhy(84.2, null, { toPlay: 0, playing: 0, done: 9 })
  assert.equal(done.action, 'Week done', 'never "Won" against an unknown')
  assert.match(done.why, /every starter is done\.$/)
})

test('a starter whose club has no fixture counts as still to play, not as done', () => {
  const orphan = new Map<PlayerId, Player>([
    ['x', { id: 'x', name: 'x', pos: 'RB', team: 'BYE', byeWeek: null, ids: {} } as Player],
  ])
  const st = weekState(['x'], orphan, kicks, NOW)
  assert.equal(st.done, 0, 'an unknown fixture must never read as finished')
  assert.equal(st.toPlay, 1)
})

/* ------------------------------------------------- a hurt starter on a tile */

import { shakyStarters, shakyWhy } from './cockpit.js'

const squad = new Map<PlayerId, Player>([
  ['fit', { id: 'fit', name: 'Fit Man', pos: 'WR', team: 'SF', byeWeek: null, ids: {}, status: 'Active' } as Player],
  ['q', { id: 'q', name: 'Quest Ionable', pos: 'RB', team: 'GB', byeWeek: null, ids: {}, injuryStatus: 'Questionable' } as Player],
  ['d', { id: 'd', name: 'Brock Bowers', pos: 'TE', team: 'LV', byeWeek: null, ids: {}, injuryStatus: 'Doubtful', injuryBody: 'Knee - Meniscus' } as Player],
])

test('the worst designation leads, not the first one found', () => {
  const out = shakyStarters(['fit', 'q', 'd'], squad)
  assert.deepEqual(out.map((p) => p.name), ['Brock Bowers', 'Quest Ionable'])
})

test('a fit lineup has nothing to flag', () => {
  assert.equal(shakyStarters(['fit'], squad).length, 0)
})

test('one hurt starter is named, with what is wrong with him', () => {
  const w = shakyWhy(shakyStarters(['d'], squad))
  assert.equal(w.urgency, 'watch')
  assert.equal(w.action, 'Watch one starter')
  assert.equal(w.why, 'Brock Bowers is doubtful (knee - meniscus) and is in your lineup.')
})

test('more than one names the worst and counts the rest', () => {
  const w = shakyWhy(shakyStarters(['q', 'd'], squad))
  assert.equal(w.action, 'Watch 2 starters')
  assert.match(w.why, /^Brock Bowers is doubtful .*, and 1 more are carrying designations\.$/)
})

test('a score nobody has read is not a score of nought', () => {
  // Deliberately not liveWhy: the tile must distinguish "0.0" from "unread".
  const st = { toPlay: 3, playing: 2, done: 4 }
  const read = liveWhy(0, 0, st)
  assert.match(read.why, /^Up 0\.0/, 'a real nought-all still reads as a margin')
  // …and the unread case is worded by the caller, which is asserted through
  // buildTiles rather than here; what matters is that they cannot be confused.
  assert.notEqual(read.why, 'Games under way · 5 of 9 starters still to finish · no score read yet.')
})

test('a page read before kickoff is not a score of nought', () => {
  /*
   * Yahoo prints nought rather than a dash for a team whose players have not
   * played, so a capture taken on the Friday carries a perfectly formed 0–0.
   * The only thing separating it from a genuine goalless start is when it was
   * taken.
   */
  const before = kicks.get('SEA')! - HOUR
  assert.equal(scoreRead(before, ['a', 'b'], players, kicks), false)
  assert.equal(scoreRead(kicks.get('SEA')! + 60000, ['a', 'b'], players, kicks), true)
})

test('the first kickoff counts, not the last', () => {
  // A starter playing Monday must not hold the whole week back: the score has
  // been read the moment anyone in the lineup is under way.
  const justAfterSea = kicks.get('SEA')! + 60000
  assert.equal(scoreRead(justAfterSea, ['a', 'd'], players, kicks), true)
})

test('with no fixture known for anyone, nothing has been read', () => {
  const orphan = new Map<PlayerId, Player>([
    ['z', { id: 'z', name: 'z', pos: 'RB', team: 'XXX', byeWeek: null, ids: {} } as Player],
  ])
  assert.equal(scoreRead(NOW, ['z'], orphan, kicks), false)
})

test('last week’s score is not this week’s, however recently it was read', () => {
  /*
   * A capture keeps its live points when a push carries none — right within a
   * week, wrong across the turn of one. On the Tuesday those points are still
   * sitting there and nothing has contradicted them, so the only thing that
   * separates them from a real score is that they were read before any of this
   * week's starters kicked off.
   */
  const lastWeek = kicks.get('SEA')! - 7 * 24 * HOUR
  assert.equal(scoreRead(lastWeek, ['a', 'b'], players, kicks), false)
})

test('pace counts the finished, ignores the unfinished, and needs a baseline', () => {
  // a and b are done, c is mid-game, d has not kicked off.
  const pts: Record<string, number> = { a: 12, b: 4, c: 30, d: 99 }
  const due: Record<string, number> = { a: 10, b: 9, c: 11, d: 12 }
  const out = paceOf(['a', 'b', 'c', 'd'], players, kicks, NOW,
    (id) => pts[id] ?? null, (id) => due[id] ?? null)
  assert.deepEqual(out, { done: 2, of: 4, got: 16, due: 19 },
    'a man at half time is not behind pace for being at half time')

  assert.equal(
    paceOf(['d'], players, kicks, NOW, (id) => pts[id], (id) => due[id]),
    null, 'nobody finished is no reading',
  )
  assert.equal(
    paceOf(['a'], players, kicks, NOW, () => 4, () => 0),
    null, 'and neither is a projection of nought',
  )
})

test('movers: a finished man counts both ways, a playing one only once he is past it', () => {
  // a, b done; c playing; d not started.
  const pts: Record<string, number> = { a: 20, b: 3, c: 8, d: 0 }
  const due: Record<string, number> = { a: 12, b: 13, c: 16, d: 14 }
  const out = moversOf(['a', 'b', 'c', 'd'], players, kicks, NOW,
    (id) => pts[id] ?? null, (id) => due[id] ?? null)
  assert.deepEqual(out.map((m) => [m.id, m.swing]), [['b', -10], ['a', 8]],
    'the half-time man is on schedule, not eight short, and the unstarted man is nowhere')
})

test('movers: an equal swing goes to the man you were relying on more', () => {
  const due: Record<string, number> = { a: 10, b: 20 }
  const out = moversOf(['a', 'b'], players, kicks, NOW,
    (id) => ({ a: 16, b: 14 } as Record<string, number>)[id] ?? null, (id) => due[id] ?? null)
  assert.deepEqual(out.map((m) => m.id), ['b', 'a'], 'six each, and b was due twice as much')
})

test('movers: a playing man already past his projection is known good news', () => {
  const out = moversOf(['c'], players, kicks, NOW, () => 21, () => 16)
  assert.equal(out.length, 1)
  assert.equal(out[0].swing, 5)
  assert.equal(out[0].live, true, 'and it is marked as a floor, because he is still out there')
})

test('movers: no baseline, no swing', () => {
  assert.deepEqual(moversOf(['a'], players, kicks, NOW, () => 9, () => 0), [])
  assert.deepEqual(moversOf(['a'], players, kicks, NOW, () => 9, () => null), [])
})

test('lead: the most-expected starter under way, stated as progress', () => {
  const due: Record<string, number> = { a: 12, c: 22, d: 30 }
  const lead = leadOf(['a', 'c', 'd'], players, kicks, NOW,
    (id) => ({ a: 14, c: 6 } as Record<string, number>)[id] ?? null, (id) => due[id] ?? null)
  assert.deepEqual(lead, { id: 'c', got: 6, due: 22 },
    'd carries more expectation but has not kicked off, so he is not the one to report')
})

test('a half-time capture is not a final score just because the clock has moved on', () => {
  /*
   * The laptop sleeps at two and the sensor stops; the one o'clock games end at
   * a quarter past four. By five the clock calls those men finished, and their
   * half-time totals would be reported as their day.
   */
  const sea = kicks.get('SEA')!                  // kicked off four hours before NOW
  const halfTime = sea + 90 * 60 * 1000          // read an hour and a half in
  assert.equal(phaseAsRead(sea, NOW, NOW), 'done', 'read after the whistle: final')
  assert.equal(phaseAsRead(sea, NOW, halfTime), 'playing', 'read at half time: still playing, whatever the clock says')

  // 6 of a projected 16 at half time. Treated as final this is a ten-point
  // shortfall; treated honestly it is not a verdict at all.
  const stale = moversOf(['a'], players, kicks, NOW, () => 6, () => 16, halfTime)
  assert.deepEqual(stale, [], 'no bad news from a score that was never final')
  const fresh = moversOf(['a'], players, kicks, NOW, () => 6, () => 16, NOW)
  assert.equal(fresh[0]?.swing, -10, 'the same numbers read after the whistle are a real shortfall')
})

test('doubt grows as a square root of who is left, not in a straight line', () => {
  // Eight each: 8 × √16 = 32, not 8 × 16. Independent swings partly cancel.
  assert.equal(doubt(8, 8), 32)
  assert.equal(doubt(1, 1), 8 * Math.SQRT2)
  assert.equal(doubt(0, 0), 0)
})

test('sixteen down with eight to play is open; with one each it is nearly settled', () => {
  /*
   * The flat fifteen filed Fantasy Steward — sixteen point eight down with
   * eight starters yet to kick off — as quiet, and sank it beneath four leagues
   * that were going fine.
   */
  const saturday = liveWhy(80, 96.8, { toPlay: 8, playing: 0, done: 1 }, 8)
  assert.equal(saturday.urgency, 'watch', 'eight still to kick off: very much in play')

  const monday = liveWhy(80, 110, { toPlay: 1, playing: 0, done: 8 }, 1)
  assert.equal(monday.urgency, 'quiet', 'thirty down with one man each: decided')
})

test('the home screen puts a decision first, then the closest live week, then the rest', () => {
  const tile = (urgency: any, contest: number | null, inMs?: number) => ({
    urgency, score: contest == null ? null : ({ contest } as any),
    draft: inMs == null ? null : ({ inMs } as any),
  })
  const tiles = [
    { name: 'comfortable', ...tile('watch', 0.9) },
    { name: 'finished', ...tile('quiet', Infinity) },
    { name: 'level', ...tile('watch', 0) },
    { name: 'fix lineup', ...tile('act', 1.4) },
    { name: 'close', ...tile('watch', 0.1) },
  ]
  assert.deepEqual([...tiles].sort(tileOrder).map((t) => t.name),
    ['fix lineup', 'level', 'close', 'comfortable', 'finished'])
})

test('a marked card never reads "nothing to do"', () => {
  /*
   * The red dot came from the rules pass and the sentence came from the tile,
   * and nothing reconciled them: the league with three and a half points on
   * its bench was marked urgent above a card that said there was nothing to
   * do, so the only honest reading of the dot was to open the league and find
   * out. A mark now brings its own sentence.
   */
  const tiles: any[] = [
    { id: 'a', urgency: 'quiet', action: 'Nothing to do', why: '16 rostered, 9 starting.' },
  ]
  foldMarks(tiles, { a: { count: 1, first: '3.5 points on your bench \u2014 Yahoo H2H-Pts' } }, {})
  assert.equal(tiles[0].action, 'Check one thing')
  assert.equal(tiles[0].why, '3.5 points on your bench', 'the league name is already on the card')
  assert.equal(tiles[0].urgency, 'watch', 'and it sorts up beside the other marked leagues')
})

test('a close call speaks without shouting', () => {
  // Worth a look before kickoff, not worth a notification: the card says what
  // the call is and the urgency — so the colour of the pill — stays calm.
  const tiles: any[] = [
    { id: 'a', urgency: 'quiet', action: 'Nothing to do', why: '13 rostered, 9 starting.' },
  ]
  foldMarks(tiles, {}, { a: { n: 1, first: 'Jaylen Waddle or Ladd McConkey' } })
  assert.equal(tiles[0].action, 'One close call')
  assert.match(tiles[0].why, /Jaylen Waddle or Ladd McConkey/)
  assert.equal(tiles[0].urgency, 'quiet', 'a coin flip is not an emergency')
})

test('a tile already speaking for itself is left alone', () => {
  /*
   * The tile reads the roster; the headline was written for a notification.
   * Where both have something to say the tile wins, or "watch one starter"
   * would be overwritten by a sentence about the same man.
   */
  const tiles: any[] = [
    { id: 'a', urgency: 'watch', action: 'Watch one starter', why: 'Jalen Coker is questionable.' },
  ]
  foldMarks(tiles, { a: { count: 2, first: 'something else \u2014 A League' } },
            { a: { n: 3, first: 'x or y' } })
  assert.equal(tiles[0].action, 'Watch one starter')
  assert.equal(tiles[0].why, 'Jalen Coker is questionable.')
})

test('when a league has both, the loud one speaks', () => {
  /*
   * A mutation that let the close call run after the mark survived every other
   * test here: a league with a ruled-out starter AND a coin flip would have
   * shown the coin flip, which is the smaller of the two problems, over a red
   * dot placed there by the larger one.
   */
  const tiles: any[] = [
    { id: 'a', urgency: 'quiet', action: 'Nothing to do', why: '16 rostered, 9 starting.' },
  ]
  foldMarks(tiles, { a: { count: 1, first: '9.4 points on your bench \u2014 A League' } },
            { a: { n: 1, first: 'Jaylen Waddle or Ladd McConkey' } })
  assert.equal(tiles[0].action, 'Check one thing', 'the bench points, not the coin flip')
  assert.equal(tiles[0].why, '9.4 points on your bench')
})

test('an unmarked league keeps its quiet', () => {
  // The mark belongs to one league, not to the screen.
  const tiles: any[] = [
    { id: 'a', urgency: 'quiet', action: 'Nothing to do', why: '16 rostered, 9 starting.' },
  ]
  foldMarks(tiles, { b: { count: 1, first: 'not this one \u2014 B' } }, { b: { n: 2, first: 'p or q' } })
  assert.equal(tiles[0].action, 'Nothing to do')
  assert.equal(tiles[0].urgency, 'quiet')
})

test('a tie with no scores and no drafts is a tie, not NaN', () => {
  // Infinity − Infinity is NaN, which is how the old tiebreak never broke one.
  const a = { urgency: 'quiet' as const, score: null, draft: null }
  const b = { urgency: 'quiet' as const, score: null, draft: null }
  assert.equal(tileOrder(a, b), 0)
  assert.ok(!Number.isNaN(tileOrder(a, b)))
})

test('a week is not won while the opponent still has someone to play', () => {
  /*
   * My lineup finished on Sunday; his quarterback plays Monday night. This used
   * to read Won a day early, about a game that could still be lost.
   */
  const sunday = liveWhy(104.2, 98.1, { toPlay: 0, playing: 0, done: 9 }, 1)
  assert.equal(sunday.action, 'Live', 'not Won while his man is still to play')
  assert.match(sunday.why, /yours are done, 1 of theirs still to play/)
  assert.equal(sunday.urgency, 'watch', 'six points against one quarterback is very much open')

  const monday = liveWhy(104.2, 98.1, { toPlay: 0, playing: 0, done: 9 }, 0)
  assert.equal(monday.action, 'Won', 'once his side is done too, it is decided')
})

test('without his count the old reading stands, for Yahoo until the API lands', () => {
  // No opponent count supplied: assumed to match mine, so a finished lineup
  // still reads as decided — deliberately unchanged for now.
  assert.equal(liveWhy(104.2, 98.1, { toPlay: 0, playing: 0, done: 9 }).action, 'Won')
})

test('a lineup Sleeper has not put on the matchup yet still comes from the roster', () => {
  /*
   * Week one's matchup entry carried nine starters; week two's carried none on
   * the Tuesday, while the roster held the same lineup the whole time. Taking
   * the matchup's word for it emptied both sides of the panel, so it summed
   * nothing and called week two nought projected against nought — under a
   * roster listing every one of those players with a projection beside him.
   */
  const roster = { starters: ['a', 'b', '0', 'c'] }
  assert.deepEqual(startersOf({ starters: [] }, roster), ['a', 'b', 'c'],
    'an empty matchup falls back to the roster')
  assert.deepEqual(startersOf({ starters: ['x', 'y'] }, roster), ['x', 'y'],
    'and yields to the matchup once it has one')
  assert.deepEqual(startersOf(undefined, roster), ['a', 'b', 'c'], 'no entry at all')
  assert.deepEqual(startersOf(undefined, undefined), [], 'nothing anywhere is not a crash')
})

/* ------------------------------------------- how many of his are still left */

const counted = (n: number) => () => ({ toPlay: n, playing: 0, done: 9 - n })
const mine = { toPlay: 3, playing: 1, done: 5 }

test('his own count is used where his lineup has been read lately', () => {
  const now = Date.now()
  const cap = { opponentAt: now - HOUR, opponent: { starters: ['a', 'b'] } }
  assert.equal(theirRemaining(cap as any, mine, counted(1), now), 1)
})

test('a lineup nobody has read for half a day is not a reading', () => {
  /*
   * The claim it feeds is that a week is over, and a stale lineup would settle
   * it from men who may have been swapped out since.
   */
  const now = Date.now()
  const old = { opponentAt: now - OPPONENT_FRESH - 1, opponent: { starters: ['a', 'b'] } }
  assert.equal(theirRemaining(old as any, mine, counted(1), now), 4, 'falls back to my own count')
  const none = { opponentAt: now, opponent: { starters: [] } }
  assert.equal(theirRemaining(none as any, mine, counted(1), now), 4)
  assert.equal(theirRemaining({} as any, mine, counted(1), now), 4)
})

test('a week is not won while his men are still to play', () => {
  const now = Date.now()
  const cap = { opponentAt: now, opponent: { starters: ['a'] } }
  const left = theirRemaining(cap as any, { toPlay: 0, playing: 0 }, counted(1), now)
  assert.equal(liveWhy(104.2, 98.1, { toPlay: 0, playing: 0, done: 9 }, left).action, 'Live')
  const done = theirRemaining({ opponentAt: now, opponent: { starters: ['a'] } } as any,
    { toPlay: 0, playing: 0 }, counted(0), now)
  assert.equal(liveWhy(104.2, 98.1, { toPlay: 0, playing: 0, done: 9 }, done).action, 'Won')
})

/* --------------------------------------------------- the chance of winning */

test('a level game is a coin flip, and a finished one is not a chance at all', () => {
  assert.equal(Math.round(winChance(0, 4, 4) * 100), 50)
  assert.equal(winChance(6.1, 0, 0), 1, 'nobody left to play: the margin is the result')
  assert.equal(winChance(-6.1, 0, 0), 0)
})

test('the same margin is worth more the less there is left to play', () => {
  /* Sixteen points up on Saturday night is not sixteen up on Monday. */
  const saturday = winChance(16, 8, 8)
  const monday = winChance(16, 1, 1)
  assert.ok(monday > saturday + 0.2, `${monday} should be far surer than ${saturday}`)
  assert.ok(saturday > 0.6 && saturday < 0.85, `eight each way is uncertain: ${saturday}`)
  // Not a certainty: one player can still find sixteen points, and about one
  // week in twelve he does.
  assert.ok(monday > 0.9 && monday < 0.97, `${monday}`)
})

test('trailing is the mirror of leading', () => {
  assert.ok(Math.abs((1 - winChance(9, 3, 3)) - winChance(-9, 3, 3)) < 0.001)
})

/*
 * A league with nothing left to play. See `outcomeFor`: a cut, a knockout, a
 * bye and a title all look to the board like a week with no game in it.
 */
test('a season that is over sorts below every season still going', () => {
  const tile = (urgency: any, extra: any = {}) => ({
    urgency, score: null, draft: null, chopped: null, outcome: null, ...extra,
  })
  const tiles = [
    { name: 'won', ...tile('quiet', { outcome: { kind: 'won' } }) },
    { name: 'fix lineup', ...tile('act') },
    { name: 'knocked out', ...tile('quiet', { outcome: { kind: 'eliminated' } }) },
    { name: 'quiet week', ...tile('quiet') },
    { name: 'chopped', ...tile('quiet', { chopped: { week: 11 } }) },
    { name: 'on a bye', ...tile('quiet', { outcome: { kind: 'bye' } }) },
  ]
  const order = [...tiles].sort(tileOrder).map((t) => t.name)
  assert.deepEqual(order.slice(0, 2), ['fix lineup', 'quiet week'])
  assert.deepEqual(order.slice(2).sort(),
    ['chopped', 'knocked out', 'on a bye', 'won'],
    'all four are below both, and nothing among them outranks another')
})

test('no mark reopens a league with nothing left to play', () => {
  /*
   * The rules pass reads the roster as it stands and finds something to say
   * about every one of these — a starter ruled out in the squad Yahoo
   * released after a cut, or a perfectly good lineup for a week nobody is
   * playing. Marked, they counted jobs to do into the badge over every other
   * league too.
   */
  for (const state of [
    { chopped: { week: 11 } },
    { outcome: { kind: 'eliminated' } },
    { outcome: { kind: 'bye' } },
    { outcome: { kind: 'won' } },
  ] as any[]) {
    const tiles: any[] = [
      { id: 'a', urgency: 'quiet', action: 'Season over', why: 'Finished 7th of 12.', ...state },
    ]
    foldMarks(tiles, { a: { count: 1, first: '12.4 points on your bench — A League' } },
      { a: { n: 1, first: 'p or q' } })
    assert.equal(tiles[0].action, 'Season over', JSON.stringify(state))
    assert.equal(tiles[0].urgency, 'quiet', JSON.stringify(state))
  }
})

test('a league still being played is still marked', () => {
  // The guard must not swallow every quiet tile along with the finished ones.
  const tiles: any[] = [
    { id: 'a', urgency: 'quiet', action: 'Nothing to do', why: '13 rostered.', chopped: null, outcome: null },
  ]
  foldMarks(tiles, { a: { count: 1, first: '12.4 points on your bench — A League' } }, {})
  assert.equal(tiles[0].action, 'Check one thing')
})
