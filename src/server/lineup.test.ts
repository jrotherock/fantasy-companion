import { test } from 'node:test'
import assert from 'node:assert/strict'
import { advise, bestLineup, slotsFor, worthThisWeek, type Candidate } from './lineup.js'

const STEWARD = slotsFor(
  { QB: 1, RB: 2, WR: 2, TE: 1, K: 1, DST: 1 },
  [{ name: 'W/R/T', eligible: ['RB', 'WR', 'TE'], count: 1 }],
)
const p = (
  name: string, pos: string, projected: number, starter: boolean,
  injuryStatus: string | null = null,
) => ({ id: name, name, pos, projected, starter, injuryStatus })

// The real lineup, as captured from Yahoo on 4 September 2026.
const squad = [
  p('Bo Nix', 'QB', 16.65, true), p('James Cook III', 'RB', 13.38, true),
  p('Derrick Henry', 'RB', 13.42, true), p('Jaylen Waddle', 'WR', 11.29, true),
  p('Ladd McConkey', 'WR', 10.72, true), p('Dallas Goedert', 'TE', 7.98, true),
  p('Christian Watson', 'WR', 10.21, true), p('Will Reichard', 'K', 9.2, true),
  p('Vikings', 'DST', 6.23, true), p('Rhamondre Stevenson', 'RB', 9.32, false),
  p('MarShawn Lloyd', 'RB', 10.17, false), p('Michael Wilson', 'WR', 7.6, false),
  p('Mike Washington Jr.', 'RB', 4.94, false),
]

test('leaves an already optimal lineup alone', () => {
  const out = advise(STEWARD, squad)
  assert.equal(out.swaps.length, 0)
  assert.equal(out.gain, 0)
  assert.equal(out.current.toFixed(2), '99.08')
})

test('benches a starter who cannot play, however he projects', () => {
  // Henry is the highest-projected back on the roster and is ruled out.
  const hurt = squad.map((x) => (x.name === 'Derrick Henry' ? { ...x, injuryStatus: 'OUT' } : x))
  const out = advise(STEWARD, hurt)
  const move = out.swaps.find((s) => s.out?.name === 'Derrick Henry')
  assert.ok(move, 'expected Henry to be replaced')
  assert.equal(move!.in.name, 'MarShawn Lloyd')
  assert.equal(move!.reason, 'out')
})

test('promotes a bench player who simply projects higher', () => {
  const weak = squad.map((x) => (x.name === 'Christian Watson' ? { ...x, projected: 3.0 } : x))
  const out = advise(STEWARD, weak)
  assert.equal(out.swaps[0].in.name, 'MarShawn Lloyd')
  assert.equal(out.swaps[0].slot, 'W/R/T')
  assert.equal(out.swaps[0].gain.toFixed(2), '7.17')
})

test('respects position eligibility — no kicker in the flex', () => {
  const odd = [...squad, p('Spare Kicker', 'K', 99, false)]
  const out = advise(STEWARD, odd)
  assert.ok(out.swaps.every((s) => s.slot !== 'W/R/T' || s.in.pos !== 'K'))
})

test('handles the IDP league shape', () => {
  const idp = slotsFor(
    { QB: 1, RB: 2, WR: 2, TE: 1, K: 1, DB: 2, DL: 2, LB: 2 },
    [{ name: 'W/R/T', eligible: ['RB', 'WR', 'TE'], count: 1 },
     { name: 'D', eligible: ['DB', 'DL', 'LB'], count: 1 }],
  )
  assert.equal(idp.length, 15)
  const out = advise(idp, [p('A Safety', 'DB', 12, false), p('A Weak DB', 'DB', 2, true)])
  assert.equal(out.swaps.length, 1)
  assert.equal(out.swaps[0].in.name, 'A Safety')
})

test('the IDP league fields a full fifteen, D flex included', () => {
  const slots = slotsFor(
    { QB: 1, RB: 2, WR: 2, TE: 1, K: 1, DB: 2, DL: 2, LB: 2 },
    [{ name: 'W/R/T', eligible: ['RB', 'WR', 'TE'], count: 1 },
     { name: 'D', eligible: ['DB', 'DL', 'LB'], count: 1 }],
  )
  const squad = [
    p('QB1', 'QB', 18, true), p('RB1', 'RB', 14, true), p('RB2', 'RB', 12, true),
    p('WR1', 'WR', 13, true), p('WR2', 'WR', 11, true), p('TE1', 'TE', 8, true),
    p('FLEX', 'WR', 10, true), p('K1', 'K', 9, true),
    p('DB1', 'DB', 9, true), p('DB2', 'DB', 8, true),
    p('DL1', 'DL', 7, true), p('DL2', 'DL', 6, true),
    p('LB1', 'LB', 12, true), p('LB2', 'LB', 11, true),
    p('LB3', 'LB', 10, true),   // the D flex
  ]
  const out = advise(slots, squad)
  assert.equal(out.swaps.length, 0, 'a full, correct fifteen needs no changes')
  assert.equal(out.current, 158)
})

test('the D flex takes the best defender left, not a receiver', () => {
  const slots = slotsFor({ DB: 1 }, [{ name: 'D', eligible: ['DB', 'DL', 'LB'], count: 1 }])
  const out = advise(slots, [
    p('starterDB', 'DB', 5, true),
    p('benchLB', 'LB', 11, false),
    p('benchWR', 'WR', 30, false),
  ])
  assert.equal(out.swaps.length, 1)
  assert.equal(out.swaps[0].in.name, 'benchLB')
  assert.equal(out.swaps[0].slot, 'D')
})

/* ------------------------------------------------- close calls and tiebreaks */

const cand = (o: Partial<Candidate> & { id: string }): Candidate => ({
  name: o.id, pos: 'RB', projected: 10, injuryStatus: null, starter: false, ...o,
})

test('a difference the projections cannot see is called a coin flip', () => {
  const slots = slotsFor({ RB: 1 }, [])
  const out = advise(slots, [
    cand({ id: 'starting', projected: 9.5, starter: true }),
    cand({ id: 'bench', projected: 10.1 }),
  ])
  assert.equal(out.swaps.length, 1)
  assert.equal(out.swaps[0].close, true, '0.6 apart is inside the noise')
  assert.equal(out.decisive, 0, 'nothing decisive is on the table')
})

test('a real gap is not a coin flip', () => {
  const slots = slotsFor({ RB: 1 }, [])
  const out = advise(slots, [
    cand({ id: 'starting', projected: 6, starter: true }),
    cand({ id: 'bench', projected: 12 }),
  ])
  assert.equal(out.swaps[0].close, false)
  assert.equal(out.decisive, 6)
})

test('a player ruled out is never a coin flip, however small the gain', () => {
  const slots = slotsFor({ RB: 1 }, [])
  const out = advise(slots, [
    cand({ id: 'hurt', projected: 9.9, starter: true, injuryStatus: 'Out' }),
    cand({ id: 'fit', projected: 0.5 }),
  ])
  assert.equal(out.swaps[0].reason, 'out')
  assert.equal(out.swaps[0].close, false)
})

test('consensus breaks a tie the projections cannot, and only then', () => {
  const slots = slotsFor({ RB: 1 }, [])
  // Half a point apart: the lower projection with the better expert rank wins.
  const inside = bestLineup(slots, [
    cand({ id: 'higher-proj', projected: 10.1, weekRank: 30 }),
    cand({ id: 'better-rank', projected: 9.6, weekRank: 4 }),
  ])
  assert.equal([...inside.values()][0].id, 'better-rank')

  // Six points apart: the projection is not in doubt, so rank is ignored.
  const outside = bestLineup(slots, [
    cand({ id: 'higher-proj', projected: 16, weekRank: 30 }),
    cand({ id: 'better-rank', projected: 9.6, weekRank: 4 }),
  ])
  assert.equal([...outside.values()][0].id, 'higher-proj')
})

test('the defence faced breaks a tie the consensus cannot', () => {
  const slots = slotsFor({ RB: 1 }, [])
  // Same projection band, no consensus either way: the softer defence wins.
  const out = bestLineup(slots, [
    cand({ id: 'hard-matchup', projected: 10.1, dvpRank: 31 }),
    cand({ id: 'soft-matchup', projected: 9.7, dvpRank: 3 }),
  ])
  assert.equal([...out.values()][0].id, 'soft-matchup')
})

test('the consensus outranks the matchup when they disagree', () => {
  const slots = slotsFor({ RB: 1 }, [])
  const out = bestLineup(slots, [
    cand({ id: 'experts-like-him', projected: 10.0, weekRank: 5, dvpRank: 31 }),
    cand({ id: 'soft-matchup', projected: 9.8, weekRank: 26, dvpRank: 2 }),
  ])
  assert.equal([...out.values()][0].id, 'experts-like-him')
})

test('the tiebreak never makes the headline negative', () => {
  const slots = slotsFor({ RB: 1 }, [])
  // The consensus prefers the lower projection; the gain must not go below zero.
  const out = advise(slots, [
    cand({ id: 'starting', projected: 10.2, weekRank: 30, starter: true }),
    cand({ id: 'bench', projected: 9.3, weekRank: 6 }),
  ])
  assert.ok(out.gain >= 0, `gain was ${out.gain}`)
  assert.equal(out.decisive, 0, 'nothing decisive when the only move is inside the noise')
  assert.equal(out.swaps[0]?.close, true)
})

test('when one bench player rivals several slots, the call needing a decision survives', () => {
  const slots = slotsFor({ WR: 1 }, [{ name: 'W/R/T', eligible: ['RB', 'WR'], count: 1 }])
  const out = advise(slots, [
    // A tight call already resolved the way the lineup is set…
    cand({ id: 'in-wr', pos: 'WR', projected: 10.7, weekRank: 16, starter: true }),
    // …and a looser one that wants somebody moved off the bench.
    cand({ id: 'in-flex', pos: 'WR', projected: 10.2, weekRank: 24, starter: true }),
    cand({ id: 'benched', pos: 'RB', projected: 9.3, weekRank: 21 }),
  ])
  assert.equal(out.closeCalls.length >= 1, true)
  assert.ok(
    out.closeCalls.some((c) => !c.keep.starter),
    'the call that needs a substitution must survive the dedupe',
  )
})

test('a doubtful starter scores nothing, and is swapped out for anyone fit', () => {
  const slots = slotsFor({ TE: 1 }, [])
  const out = advise(slots, [
    cand({ id: 'bowers', pos: 'TE', projected: 11.5, injuryStatus: 'Doubtful', starter: true }),
    cand({ id: 'anyone', pos: 'TE', projected: 4.2 }),
  ])
  assert.equal(out.swaps.length, 1)
  assert.equal(out.swaps[0].reason, 'out', 'doubtful is a hole, not a close call')
  assert.equal(out.swaps[0].close, false)
  assert.equal(out.gain, 4.2, 'the doubtful man contributes nothing to the total')
})

test('questionable is still taken at face value', () => {
  const slots = slotsFor({ TE: 1 }, [])
  const out = advise(slots, [
    cand({ id: 'q', pos: 'TE', projected: 11.5, injuryStatus: 'Questionable', starter: true }),
    cand({ id: 'fit', pos: 'TE', projected: 4.2 }),
  ])
  assert.equal(out.swaps.length, 0, 'fifty-nine ranked players carry one in August')
})

/*
 * A week that has begun.
 *
 * The board told me to start Michael Wilson over A.J. Brown on the Saturday,
 * for a receiver who had played on the Thursday and scored — advice about a
 * decision that closed at kickoff. It was worst on a stale designation: ruled
 * out on paper, worth nought to the optimiser, so the whole of the bench man's
 * projection read as points going begging.
 *
 * Each of these carries its control, because the useful half of the assertion
 * is that the move exists until the lock removes it. Without that, locking a
 * man the optimiser was never going to touch proves nothing at all.
 */
const locked = (c: Candidate): Candidate => ({ ...c, locked: true })
const swap = (squad: Candidate[]) => advise(STEWARD, squad).swaps

test('a man who has played is not offered up for benching', () => {
  const out = squad.map((c) =>
    c.name === 'Jaylen Waddle' ? { ...c, injuryStatus: 'Out' } : c)
  assert.equal(
    swap(out).some((s) => s.out?.name === 'Jaylen Waddle'), true,
    'control: ruled out and still to play, he is the obvious man to replace',
  )
  const played = out.map((c) => (c.name === 'Jaylen Waddle' ? locked(c) : c))
  assert.equal(
    swap(played).some((s) => s.out?.name === 'Jaylen Waddle'), false,
    'his slot is settled, whatever the projection says about it',
  )
})

test('a locked starter holds his slot rather than leaving a hole', () => {
  const played = squad.map((c) =>
    c.name === 'Jaylen Waddle' ? locked({ ...c, injuryStatus: 'Out' }) : c)
  assert.equal(
    swap(played).some((s) => s.reason === 'empty'), false,
    'an occupied slot is not an empty one',
  )
})

test('a bench player whose game has gone cannot be brought in', () => {
  // Comfortably better than the man in the flex, so the optimiser wants him.
  const strong = squad.map((c) =>
    c.name === 'Michael Wilson' ? { ...c, projected: 15.4 } : c)
  assert.equal(
    swap(strong).some((s) => s.in.name === 'Michael Wilson'), true,
    'control: on projection alone he walks into the lineup',
  )
  const gone = strong.map((c) => (c.name === 'Michael Wilson' ? locked(c) : c))
  assert.equal(
    swap(gone).some((s) => s.in.name === 'Michael Wilson'), false,
    'four points of upgrade are not available if his game is over',
  )
})

test('a close call whose slot has kicked off is no longer a call', () => {
  /*
   * Its own two-man squad rather than a tweak to the one above, because in
   * that lineup a locked receiver is frozen into a dedicated slot where his
   * nearest rival is nowhere near him — so the assertion passed for reasons
   * that had nothing to do with the lock, and went on passing with the guard
   * taken out. One slot, two men, half a point between them: nothing else can
   * account for the answer.
   */
  const ONE_WR = slotsFor({ WR: 1 }, [])
  const pair = (lock: boolean): Candidate[] => [
    { id: 'a', name: 'Starter', pos: 'WR', projected: 10, starter: true,
      injuryStatus: null, locked: lock },
    { id: 'b', name: 'Bench', pos: 'WR', projected: 9.5, starter: false,
      injuryStatus: null },
  ]
  assert.equal(
    advise(ONE_WR, pair(false)).closeCalls.length, 1,
    'control: half a point apart is exactly what a close call is',
  )
  assert.equal(
    advise(ONE_WR, pair(true)).closeCalls.length, 0,
    'the projections may be level and the matter is still settled',
  )
})

test('with nobody locked the advice is exactly what it always was', () => {
  const before = advise(STEWARD, squad)
  assert.equal(before.swaps.length, 0)
  assert.equal(before.current.toFixed(2), '99.08')
})

test('a bigger role breaks a tie the projection cannot', () => {
  /*
   * Measured on 2025 under this league's scoring: among pairs a projection
   * called level, the man with the larger share of his team's opportunities
   * outscored the other about two times in three.
   *
   * The bench man is projected higher on purpose. Without the role the
   * projection decides and he is promoted, so the test fails the moment the
   * tiebreak stops working — the first version had him winning either way and
   * quietly proved nothing.
   */
  const ONE_WR = slotsFor({ WR: 1 }, [])
  const pair = (keepRole: number, benchRole: number): Candidate[] => [
    { id: 'in', name: 'In lineup', pos: 'WR', projected: 10, starter: true,
      injuryStatus: null, role: keepRole },
    { id: 'out', name: 'On bench', pos: 'WR', projected: 10.4, starter: false,
      injuryStatus: null, role: benchRole },
  ]
  const held = advise(ONE_WR, pair(0.20, 0.06))
  assert.equal(held.swaps.length, 0, 'seven points of his own offence outweigh four tenths of a projection')
  assert.equal(held.closeCalls[0]?.by, 'role')

  // Two points apart is noise: the projection gets the last word again.
  const noise = advise(ONE_WR, pair(0.13, 0.15))
  assert.equal(noise.swaps[0]?.in.name, 'On bench')
  assert.notEqual(noise.closeCalls[0]?.by, 'role')
})

test('role never overrules a projection that has actually separated them', () => {
  const ONE_WR = slotsFor({ WR: 1 }, [])
  const squad: Candidate[] = [
    { id: 'in', name: 'Clear starter', pos: 'WR', projected: 14, starter: true,
      injuryStatus: null, role: 0.05 },
    { id: 'out', name: 'Bigger role', pos: 'WR', projected: 9, starter: false,
      injuryStatus: null, role: 0.30 },
  ]
  assert.equal(advise(ONE_WR, squad).swaps.length, 0,
    'five points is not a coin flip, whatever the usage says')
})

test('consensus still outranks role', () => {
  /*
   * This is the ordinary case, not the exception. Every close call across five
   * real leagues came down to consensus, with rank gaps of seven to
   * twenty-nine places — WR21 against WR39 is an opinion, not a tie. Role
   * speaks where the consensus has nothing to say.
   */
  const ONE_WR = slotsFor({ WR: 1 }, [])
  const squad: Candidate[] = [
    { id: 'in', name: 'Ranked higher', pos: 'WR', projected: 10, starter: true,
      injuryStatus: null, weekRank: 12, role: 0.06 },
    { id: 'out', name: 'Bigger role', pos: 'WR', projected: 10.1, starter: false,
      injuryStatus: null, weekRank: 30, role: 0.20 },
  ]
  const out = advise(ONE_WR, squad)
  assert.equal(out.swaps.length, 0, 'the whole second opinion leads')
  assert.equal(out.closeCalls[0]?.by, 'consensus')
})

test('a gap the projection has an opinion about is still returned, marked as such', () => {
  /*
   * Measured over 2024 and 2025, a three-point edge is right about three times
   * in five — so the pair is worth looking at, but the projection did decide
   * it, and the card must not claim otherwise.
   */
  const slots = slotsFor({ QB: 1 }, [])
  const calls = advise(slots, [
    { id: 'love', name: 'Jordan Love', pos: 'QB', projected: 19.6, injuryStatus: null, starter: true },
    { id: 'law', name: 'Trevor Lawrence', pos: 'QB', projected: 17.2, injuryStatus: null, starter: false },
  ]).closeCalls
  assert.equal(calls.length, 1)
  assert.equal(calls[0].tight, false, 'outside the coin flip')
  assert.equal(calls[0].by, 'projection', 'the projection decided it, whatever else is known')
  assert.equal(calls[0].gap, 2.4)
})

test('past three points there is nothing to reopen', () => {
  const slots = slotsFor({ QB: 1 }, [])
  assert.deepEqual(advise(slots, [
    { id: 'a', name: 'A', pos: 'QB', projected: 20, injuryStatus: null, starter: true },
    { id: 'b', name: 'B', pos: 'QB', projected: 16.9, injuryStatus: null, starter: false },
  ]).closeCalls, [])
})

test('a defensive call gets the wider band its projections earn', () => {
  /*
   * Measured on 64,674 IDP pairs under this league's settings: four to five
   * points apart, the lower-projected defender still wins 39% of them. The
   * same gap between two receivers is settled enough to leave alone.
   */
  const idp = advise(slotsFor({ LB: 1 }, []), [
    { id: 'a', name: 'Landman', pos: 'LB', projected: 14.0, injuryStatus: null, starter: true },
    { id: 'b', name: 'Wilson', pos: 'LB', projected: 10.5, injuryStatus: null, starter: false },
  ]).closeCalls
  assert.equal(idp.length, 1, 'three and a half points apart is still a question for a linebacker')
  assert.equal(idp[0].tight, false)

  const wr = advise(slotsFor({ WR: 1 }, []), [
    { id: 'c', name: 'Smith', pos: 'WR', projected: 14.0, injuryStatus: null, starter: true },
    { id: 'd', name: 'Jones', pos: 'WR', projected: 10.5, injuryStatus: null, starter: false },
  ]).closeCalls
  assert.deepEqual(wr, [], 'the same gap between receivers is decided')
})

test('a projection nobody read is not a projection of nought', () => {
  /*
   * Yahoo prints a projection for a man until his game is over, and the sensor
   * reads sixteen of seventeen on a good day. The seventeenth was valued at
   * nought like everyone else, so the linebacker replacing him looked worth
   * his whole projection: "+14.2 on the table" for a swap whose other half
   * was simply unknown.
   */
  const unread = { id: 'Devin Bush', name: 'Devin Bush', pos: 'RB', projected: null, starter: true, injuryStatus: null }
  const out = advise(STEWARD, [
    ...squad.filter((c) => c.name !== 'Mike Washington Jr.' && c.name !== 'Rhamondre Stevenson'),
    unread as unknown as Candidate,
    p('Nate Landman', 'RB', 14.21, false),
  ])
  const swap = out.swaps.find((s) => s.in.name === 'Nate Landman')!
  assert.equal(swap.out?.name, 'Devin Bush')
  assert.equal(swap.unknownOut, true, 'the swap is a question, not a gain')
  assert.equal(swap.close, false, 'nor is a blank a coin flip')
  assert.equal(out.decisive, 0, 'and nothing measurable is on the table')
})

test('a real nought still counts as one', () => {
  const zero = p('Benched Kicker', 'RB', 0, true)
  const out = advise(STEWARD, [
    ...squad.filter((c) => c.name !== 'Mike Washington Jr.' && c.name !== 'Rhamondre Stevenson'),
    zero, p('Nate Landman', 'RB', 14.21, false),
  ])
  const swap = out.swaps.find((s) => s.in.name === 'Nate Landman')!
  assert.equal(swap.unknownOut ?? false, false)
  assert.equal(Number(swap.gain.toFixed(2)), 14.21, 'measured against a man projected to score nothing')
  assert.ok(out.decisive > 14, 'which is genuinely on the table')
})

test('a cascade charges the man who actually leaves, not nothing', () => {
  /*
   * A receiver promoted into WR pushes the incumbent receiver to the flex,
   * which drops the back standing there — and a back cannot fill a receiver's
   * slot. Pairing only on eligibility left him unpaired, charged the promotion
   * nothing, and reported a reshuffle as an empty slot being filled: one real
   * lineup came out at "15.0 points on your bench" with five and a half on the
   * table.
   */
  const slots = slotsFor({ WR: 2 }, [{ name: 'W/R/T', eligible: ['RB', 'WR', 'TE'], count: 1 }])
  const p = (id: string, pos: string, projected: number, starter: boolean) =>
    ({ id, name: id, pos, projected, starter, injuryStatus: null })
  const squad = [
    p('WR_A', 'WR', 13.53, true), p('WR_B', 'WR', 10.71, true),
    p('RB_FLEX', 'RB', 9.11, true),
    p('WR_BENCH', 'WR', 12.53, false),
  ]
  const a = advise(slots, squad)
  assert.ok(a.swaps.every((s) => s.out != null), 'somebody always leaves a full lineup')
  assert.equal(a.swaps[0].out!.id, 'RB_FLEX', 'the man who actually drops out')
  assert.ok(Math.abs(a.gain - (a.optimal - a.current)) < 1e-9)
  assert.ok(a.decisive <= a.gain + 1e-9,
    `what is decisive cannot exceed what is on the table (${a.decisive} vs ${a.gain})`)
  assert.ok(Math.abs(a.gain - 3.42) < 0.01, `13.53+12.53+10.71 against 13.53+10.71+9.11 (got ${a.gain})`)
})

test('a man whose club is away is never the advice, whatever his projection says', () => {
  /*
   * The one the board got wrong. Aaron Jones was on Minnesota's week-six bye;
   * Yahoo stops printing a figure for a man on his bye, and the capture merge
   * keeps the last real one rather than let a nought erase it — correct while
   * a game runs, wrong across a week turn. So last week's 26.6 survived into
   * the bye, outprojected the back actually playing, and the card said
   * "26.6 points on your bench / Start Aaron Jones over David Montgomery at
   * RB". The projection was the only thing standing between the optimiser and
   * that advice, and a projection is exactly what a bye corrupts.
   */
  const slots = slotsFor({ RB: 1 }, [])
  const out = advise(slots, [
    { id: 'mont', name: 'David Montgomery', pos: 'RB', projected: 12.39,
      starter: true, injuryStatus: null },
    { id: 'jones', name: 'Aaron Jones', pos: 'RB', projected: 26.6,
      starter: false, injuryStatus: null, onBye: true },
  ])
  assert.deepEqual(out.swaps, [])
  assert.equal(out.gain, 0, 'nothing is on the table: he has no game')
  assert.deepEqual(out.closeCalls, [], 'nor is a fixture list a disagreement')
})

test('a bye in the lineup is a slot to fill, named as a bye and not an injury', () => {
  // The other direction: he is the one starting, and the bench man playing
  // this week is worth his whole projection rather than the difference.
  const slots = slotsFor({ RB: 1 }, [])
  const out = advise(slots, [
    { id: 'jones', name: 'Aaron Jones', pos: 'RB', projected: 26.6,
      starter: true, injuryStatus: null, onBye: true },
    { id: 'mont', name: 'David Montgomery', pos: 'RB', projected: 12.39,
      starter: false, injuryStatus: null },
  ])
  assert.equal(out.swaps.length, 1)
  assert.equal(out.swaps[0].in.name, 'David Montgomery')
  assert.equal(out.swaps[0].reason, 'bye', 'he was not ruled out; his club is away')
  assert.equal(out.swaps[0].gain.toFixed(2), '12.39')
  assert.equal(out.swaps[0].close, false)
  assert.equal(out.swaps[0].unknownOut, undefined,
    'a bye is not an unread projection — nought is the answer')
})

test('a bye does not win a tie on a stale consensus rank', () => {
  /*
   * Both worth nought, so the points cannot separate them and the tiebreaks
   * decide — on a rank published for a week the man is not playing in. The
   * one who can take the field wins before the arithmetic is reached.
   */
  const slots = slotsFor({ RB: 1 }, [])
  const best = bestLineup(slots, [
    { id: 'away', name: 'A Bye Back', pos: 'RB', projected: null,
      starter: false, injuryStatus: null, onBye: true, weekRank: 4 },
    { id: 'here', name: 'A Playing Back', pos: 'RB', projected: null,
      starter: true, injuryStatus: null, weekRank: 40 },
  ])
  assert.equal(best.get(0)?.name, 'A Playing Back')
})

test('a call between two benched players names the man who comes out', () => {
  /*
   * Both sides of a close call can be on the bench: the optimiser promotes
   * one of them and the other is the near miss. The card then read "A or B,
   * and he is on your bench" about two men you are not starting, with the one
   * you are never mentioned — which is a comparison the reader cannot place.
   */
  const slots = slotsFor({}, [{ name: 'W/R/T', eligible: ['RB', 'WR', 'TE'], count: 1 }])
  const out = advise(slots, [
    { id: 'c', name: 'Starter C', pos: 'RB', projected: 10.0, starter: true, injuryStatus: null },
    { id: 'a', name: 'Bench A', pos: 'RB', projected: 12.0, starter: false, injuryStatus: null },
    { id: 'b', name: 'Bench B', pos: 'RB', projected: 11.9, starter: false, injuryStatus: null },
  ])
  assert.equal(out.closeCalls.length, 1)
  const [cc] = out.closeCalls
  assert.equal(cc.keep.name, 'Bench A')
  assert.equal(cc.alternative.name, 'Bench B')
  assert.equal(cc.displaces?.name, 'Starter C', 'the slot had an occupant and the card must say so')
  assert.equal(cc.displaces?.id, out.swaps.find((s) => s.in.id === 'a')?.out?.id,
    'and the same one the swap above it names, not a second opinion')
})

test('the man who comes out is still named when the promotion is itself a coin flip', () => {
  // The worse case: a gain under COIN_FLIP is not printed as a swap at all,
  // so the close call is the only line left that can say who is involved.
  const slots = slotsFor({}, [{ name: 'W/R/T', eligible: ['RB', 'WR', 'TE'], count: 1 }])
  const out = advise(slots, [
    { id: 'c', name: 'Starter C', pos: 'RB', projected: 11.5, starter: true, injuryStatus: null },
    { id: 'a', name: 'Bench A', pos: 'RB', projected: 12.0, starter: false, injuryStatus: null },
    { id: 'b', name: 'Bench B', pos: 'RB', projected: 11.9, starter: false, injuryStatus: null },
  ])
  assert.equal(out.swaps.filter((s) => !s.close).length, 0, 'nothing is printed as a swap here')
  assert.equal(out.closeCalls[0].displaces?.name, 'Starter C')
})

test('nothing is displaced when the man preferred is already starting', () => {
  // There is no substitution to describe, and inventing one would read as an
  // instruction to make a change the optimiser did not ask for.
  const slots = slotsFor({}, [{ name: 'W/R/T', eligible: ['RB', 'WR', 'TE'], count: 1 }])
  const out = advise(slots, [
    { id: 'c', name: 'Starter C', pos: 'RB', projected: 12.0, starter: true, injuryStatus: null },
    { id: 'b', name: 'Bench B', pos: 'RB', projected: 11.9, starter: false, injuryStatus: null },
  ])
  assert.equal(out.closeCalls[0].keep.name, 'Starter C')
  assert.equal(out.closeCalls[0].displaces, null)
})

/*
 * What a side is projected to score, which is not the same sum the optimiser
 * takes. See `worthThisWeek`.
 */
test('a starter who cannot take the field is worth nought to the total', () => {
  /*
   * The lineup that prompted this: a ruled-out receiver and a ruled-out tight
   * end, counted at face value, read as 104.8 against an opponent's 116.3 —
   * eleven down and worth a waiver bid. The honest figure was 83.6, which is
   * thirty-three down and a different decision entirely.
   */
  assert.equal(worthThisWeek({ projected: 13.39, injuryStatus: 'Out', game: 'pre' }), 0)
  // The words the capture stores, not Yahoo's codes: `designationOf` turns
  // O into Out and IR-R into IR before any of this is read.
  assert.equal(worthThisWeek({ projected: 7.81, injuryStatus: 'IR', game: 'pre' }), 0)
  assert.equal(worthThisWeek({ projected: 8.66, injuryStatus: 'Doubtful', game: 'pre' }), 0)
  // His club is away, which the roster already zeroes — but not every caller
  // goes through it, so the rule holds here too.
  assert.equal(worthThisWeek({ projected: 12.4, onBye: true, game: 'pre' }), 0)
})

test('questionable is still worth his projection', () => {
  // Fifty-nine ranked players carry one in August; zeroing those would empty
  // every total in the app.
  assert.equal(worthThisWeek({ projected: 10.3, injuryStatus: 'Questionable', game: 'pre' }), 10.3)
  assert.equal(worthThisWeek({ projected: 10.3, injuryStatus: null, game: 'pre' }), 10.3)
  assert.equal(worthThisWeek({ projected: null, injuryStatus: null, game: 'pre' }), 0)
})

test('a designation outlives its game, and a finished man keeps his number', () => {
  /*
   * The error in the other direction. A receiver carrying a stale ruling
   * played on the Thursday and scored; zeroing him on the Friday would
   * understate the week just as badly as counting him had overstated it. The
   * optimiser never has to ask this — `locked` settles a finished player
   * either way — so only the total does.
   */
  assert.equal(worthThisWeek({ projected: 11.2, injuryStatus: 'Out', game: 'done' }), 11.2)
  assert.equal(worthThisWeek({ projected: 11.2, injuryStatus: 'Out', game: 'playing' }), 0)
})

/*
 * A projection is a forecast of a role as much as of a player, and it is
 * revised slowly. See `Candidate.roleGone` and `recentUse.ts`.
 */
const QB_ONLY = slotsFor({ QB: 1 }, [])

test('a man whose club has taken the job away loses inside the split band', () => {
  /*
   * The call this was written for. A quarterback projected 18.9 who had left
   * the previous game after nine snaps, against the one projected 17.0 who had
   * just scored 26 — a gap of 1.95, which is outside the coin flip, so no
   * tiebreak used to reach it and the board recommended the substitution.
   */
  const out = advise(QB_ONLY, [
    { ...p('Cam Ward', 'QB', 16.95, true) },
    { ...p('Jayden Daniels', 'QB', 18.90, false, 'Questionable'), roleGone: true },
  ])
  assert.deepEqual(out.swaps.map((s) => s.in.name), [])
  assert.equal(out.gain.toFixed(2), '1.95', 'what is on the table is still the truth about points')
})

test('and does not lose where the projection is far enough ahead to know something', () => {
  // Inside three points the projection is right about three times in five, so
  // a shrunken role may overturn it. Ten points clear it may not.
  const out = advise(QB_ONLY, [
    { ...p('Cam Ward', 'QB', 16.95, true) },
    { ...p('A Star', 'QB', 27.0, false), roleGone: true },
  ])
  assert.deepEqual(out.swaps.map((s) => s.in.name), ['A Star'])
})

test('two men with nothing between them and both roles gone fall through to the usual order', () => {
  // The guard separates one from the other; it must not swallow the pair.
  const out = advise(QB_ONLY, [
    { ...p('A Starter', 'QB', 16.0, true), roleGone: true },
    { ...p('A Reserve', 'QB', 17.0, false), roleGone: true },
  ])
  assert.deepEqual(out.swaps.map((s) => s.in.name), ['A Reserve'])
})

/* The lineup that waits on nobody. See `advise`'s `settled`. */
const FLEXED = slotsFor({ WR: 2, TE: 1 }, [{ name: 'W/R/T', eligible: ['RB', 'WR', 'TE'], count: 1 }])

test('the best lineup that needs nobody to clear is reported beside the best there is', () => {
  /*
   * The week this was written for. A receiver who had not played for a
   * fortnight was worth 7.2 over the man in the slot, and the board said so
   * and stopped — while shuffling a tight end into the flex was worth 3.2 of
   * those with nothing riding on a Friday practice report.
   */
  const out = advise(FLEXED, [
    p('DeVonta Smith', 'WR', 10.13, true),
    p('Jordyn Tyson', 'WR', 5.12, true),
    p('T.J. Hockenson', 'TE', 8.81, true),
    p('Ladd McConkey', 'WR', 10.44, true),
    p('Dalton Kincaid', 'TE', 8.31, false),
    p('Parker Washington', 'WR', 12.36, false, 'Questionable'),
  ])
  assert.deepEqual(out.swaps.map((s) => s.in.name), ['Parker Washington'])
  assert.equal(out.gain.toFixed(2), '7.24')

  const safe = out.settled!
  assert.deepEqual(safe.waitingOn.map((c) => c.name), ['Parker Washington'])
  assert.deepEqual(safe.swaps.map((s) => s.in.name), ['Dalton Kincaid'])
  assert.equal(safe.gain.toFixed(2), '3.19')
  assert.deepEqual(safe.empty, [])
})

test('nothing is reported where the safe lineup is the recommended one', () => {
  // Otherwise it is the advice above, restated in a more worried voice.
  const out = advise(FLEXED, [
    p('DeVonta Smith', 'WR', 10.13, true),
    p('Ladd McConkey', 'WR', 10.44, true),
    p('T.J. Hockenson', 'TE', 8.81, true),
    p('Dalton Kincaid', 'TE', 8.31, true),
    p('A Reserve', 'WR', 4.0, false, 'Questionable'),
  ])
  assert.equal(out.settled, null)
})

test('a slot nobody cleared can fill is named, because it is not a swap', () => {
  /*
   * The survival final: one tight end on the roster, questionable, and a
   * one-point cushion. If he sits the slot is empty and there is no
   * substitution to report — which is how the risk stayed off the screen.
   */
  const out = advise(slotsFor({ WR: 1, TE: 1 }, []), [
    p('Ja\'Marr Chase', 'WR', 17.01, true),
    p('Brock Bowers', 'TE', 15.32, true, 'Questionable'),
    p('Drake London', 'WR', 11.52, false),
  ])
  const safe = out.settled!
  assert.deepEqual(safe.empty, ['TE'])
  assert.deepEqual(safe.waitingOn.map((c) => c.name), ['Brock Bowers'])
  assert.equal(safe.gain, 0, 'there is nothing on the table, only something missing')
})

test('a questionable man whose game has begun stays where he is', () => {
  // His designation is settled by the fact that he took the field.
  const out = advise(slotsFor({ WR: 1 }, []), [
    { ...p('A Starter', 'WR', 9.0, true, 'Questionable'), locked: true },
    p('A Reserve', 'WR', 8.0, false),
  ])
  assert.equal(out.settled, null)
})

test('a man ruled out is not somebody the lineup is waiting on', () => {
  // `cannotPlay` has already answered for him; there is nothing to wait for.
  const out = advise(slotsFor({ WR: 1 }, []), [
    p('A Starter', 'WR', 9.0, true, 'Out'),
    p('A Reserve', 'WR', 8.0, false),
  ])
  assert.deepEqual(out.swaps.map((s) => s.in.name), ['A Reserve'])
  assert.equal(out.settled, null)
})

test('a slot left open for want of a body on the roster is not news about anybody', () => {
  // `empty` is about fitness. A league slot nobody on the roster can fill is
  // already empty in the recommendation, and saying it here would blame a
  // practice report for a hole in the squad.
  const out = advise(slotsFor({ WR: 1, K: 1 }, []), [
    p('A Starter', 'WR', 12.0, true, 'Questionable'),
    p('A Reserve', 'WR', 9.0, false),
  ])
  assert.deepEqual(out.settled!.empty, [], 'the kicker slot was never fillable')
})

test('a man already playing holds his slot in the safe lineup, designation and all', () => {
  /*
   * Two questionable men, one of whom kicked off an hour ago. Whether he was
   * ever going to play is settled by the fact that he did, so the lineup that
   * waits on nobody still has him in his slot — it is the other one it does
   * without. Dropping him instead handed his seat to a reserve in a lineup
   * nobody can field any more.
   */
  const out = advise(slotsFor({ WR: 1, TE: 1 }, []), [
    { ...p('Playing Already', 'WR', 9.0, true, 'Questionable'), locked: true },
    p('A Reserve', 'WR', 14.0, false),
    p('A Tight End', 'TE', 8.0, true, 'Questionable'),
    p('Another Tight End', 'TE', 7.0, false),
  ])
  const safe = out.settled!
  assert.deepEqual(safe.waitingOn.map((c) => c.name), ['A Tight End'],
    'the man whose game has begun is not somebody you are waiting on')
  assert.deepEqual(safe.swaps.map((s) => s.in.name), ['Another Tight End'])
  assert.deepEqual(safe.empty, [], 'his slot is held, not vacated')
})

test('a man ruled out is nothing to wait for, even where nobody can replace him', () => {
  /*
   * He is in the recommended lineup only because the roster has nobody else
   * for the slot, and `cannotPlay` has already valued him at nought. A second
   * panel about what happens if he does not clear would be describing the
   * advice above.
   */
  const out = advise(slotsFor({ WR: 1, TE: 1 }, []), [
    p('A Starter', 'WR', 12.0, true),
    p('Only Tight End', 'TE', 9.0, true, 'Out'),
  ])
  assert.equal(out.settled, null)
})

test('the slot a lost job decided says so, rather than naming the voice that lost', () => {
  /*
   * Without this the board kept the right quarterback and explained itself
   * with "the projection prefers him by 1.9" — which is the opposite of what
   * happened. The projection preferred the other man; his job going is what
   * overruled it.
   */
  const out = advise(QB_ONLY, [
    { ...p('Cam Ward', 'QB', 16.95, true) },
    { ...p('Jayden Daniels', 'QB', 18.90, false, 'Questionable'), roleGone: true },
  ])
  const call = out.closeCalls.find((c) => c.slot === 'QB')!
  assert.equal(call.keep.name, 'Cam Ward')
  assert.equal(call.alternative.name, 'Jayden Daniels')
  assert.equal(call.by, 'job')
})

test('the man kept in a close call is never the one whose job went', () => {
  /*
   * What lets the verdict read the gap one way round. Inside the band the
   * order is already decided against him, so a close call cannot be between a
   * kept man who lost his job and a rival who did not — whichever of them the
   * projection prefers.
   */
  for (const [star, reserve] of [[27.0, 25.5], [25.5, 27.0], [26.0, 26.0]] as const) {
    const out = advise(QB_ONLY, [
      { ...p('Job Gone', 'QB', star, true), roleGone: true },
      p('Job Intact', 'QB', reserve, false),
    ])
    for (const c of out.closeCalls) {
      assert.equal(c.keep.roleGone ?? false, false, `kept the wrong man at ${star} v ${reserve}`)
    }
  }
})
