import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

process.env.STATE_DIR = mkdtempSync(join(tmpdir(), 'ff-league-'))
const { record, forLeague, squadsFor, choppedOut, chopFor, outcomeFor } = await import('./yahooLeague.js')

const squad = (teamId: string, manager: string) => ({
  teamId, manager,
  players: [{ id: `${teamId}-p`, name: `${manager}'s man`, pos: 'RB', projected: 10 }],
})

test('a league nobody has read is absent, not a league with no players in it', () => {
  assert.equal(forLeague('L0'), null)
  assert.equal(squadsFor('L0', '1'), null)
})

test('each part survives a poll that fetched a different one', () => {
  /*
   * Rosters change slowly, transactions constantly, scores weekly, so the four
   * arrive on different schedules. A poll for one must not blank the rest.
   */
  record({ yahooLeagueId: 'L1', myTeamId: '1', squads: [squad('1', 'Me'), squad('2', 'Rival')] })
  record({ yahooLeagueId: 'L1', transactions: [
    { id: 't', at: 5, type: 'add', manager: 'Rival', added: [], dropped: [] }] })
  record({ yahooLeagueId: 'L1', weeks: [{ week: 1, teams: [{ teamId: '1', points: 100 }] }] })

  const wide = forLeague('L1')!
  assert.equal(wide.squads.length, 2, 'the rosters are still there')
  assert.equal(wide.transactions.length, 1)
  assert.equal(wide.weeks.length, 1)
  assert.equal(wide.myTeamId, '1', 'and so is who I am')
})

test('my squad is separated from everybody else\'s', () => {
  const s = squadsFor('L1', '1')!
  assert.equal(s.mine.manager, 'Me')
  assert.deepEqual(s.others.map((o) => o.manager), ['Rival'])
})

test('without knowing which team is mine there is nothing to compare', () => {
  record({ yahooLeagueId: 'L2', squads: [squad('7', 'Someone')] })
  assert.equal(squadsFor('L2', '99'), null, 'guessing which team is mine is worse than saying nothing')
})

/*
 * Chopped out of a guillotine league.
 *
 * Yahoo releases a cut team's players to waivers, so the only signal is an
 * empty squad — which is also exactly what a league nobody has read looks
 * like. Everything below is about telling those two apart, because calling
 * the second one a chop would announce the end of a season on the strength
 * of a failed request.
 */
const empty = (teamId: string, manager: string) => ({ teamId, manager, players: [] })
const standing = (teamId: string, mine: boolean) => ({
  teamId, name: `Team ${teamId}`, manager: teamId, mine,
  rank: null, wins: null, losses: null, ties: null, pointsFor: null, pointsAgainst: null,
  rankWeek: 1, fromChop: 0, projectedWeek: 100, pointsWeek: 0, faab: 50,
}) as any

test('an empty squad beside full ones, in a guillotine league, is a chop', () => {
  record({
    yahooLeagueId: 'C1', myTeamId: '1', guillotine: true,
    squads: [empty('1', 'Me'), squad('2', 'Rival'), squad('3', 'Other')],
    standings: [standing('2', false), standing('3', false)],
    // Read in week 15, two weeks after the week it actually happened in.
    current: { week: 15 } as any,
    weeks: [
      { week: 12, teams: [{ teamId: '1', points: 88.4 }, { teamId: '2', points: 101.2 }] },
      { week: 13, teams: [{ teamId: '1', points: 71.6 }, { teamId: '2', points: 96.0 }] },
      { week: 14, teams: [{ teamId: '2', points: 94.5 }, { teamId: '3', points: 90.1 }] },
    ],
  })
  assert.ok(choppedOut('C1'))
  /*
   * The week it happened in, not the week being read. It used to report
   * `current.week`, so a banner raised in week 13 announced a fresh disaster
   * every Tuesday after it.
   */
  assert.equal(choppedOut('C1')!.week, 13)
})

test('and where nothing says which week it was, it says nothing', () => {
  // A null week is left out of every sentence that would carry it, which is
  // the right outcome — unlike a confident wrong number.
  record({
    yahooLeagueId: 'C1b', myTeamId: '1', guillotine: true,
    squads: [empty('1', 'Me'), squad('2', 'Rival')],
    standings: [standing('2', false)],
    current: { week: 15 } as any,
    // Yahoo keeps listing a chopped team at nothing, which dates nothing.
    weeks: [{ week: 14, teams: [{ teamId: '1', points: 0 }, { teamId: '2', points: 94.5 }] }],
  })
  assert.ok(choppedOut('C1b'))
  assert.equal(choppedOut('C1b')!.week, null)
})

test('and chopFor cannot say it, which is why this exists', () => {
  // It filters the chopped out of the standings and then finds no row for me,
  // returning the same null as a league the API has never touched.
  assert.equal(chopFor('C1'), null)
})

test('a squad with players in it is not a chop', () => {
  record({
    yahooLeagueId: 'C2', myTeamId: '1', guillotine: true,
    squads: [squad('1', 'Me'), squad('2', 'Rival')],
    standings: [standing('1', true), standing('2', false)],
    current: { week: 13 } as any,
  })
  assert.equal(choppedOut('C2'), null)
})

test('a read that came back empty for everybody is not a chop', () => {
  /*
   * The failure this is really guarding: one bad league-wide request empties
   * every squad, and announcing "you were cut" off that would be the worst
   * thing the app could get wrong.
   */
  record({
    yahooLeagueId: 'C3', myTeamId: '1', guillotine: true,
    squads: [empty('1', 'Me'), empty('2', 'Rival')],
    standings: [standing('1', true), standing('2', false)],
    current: { week: 13 } as any,
  })
  assert.equal(choppedOut('C3'), null)
})

test('nobody is chopped out of a league that does not chop anyone', () => {
  // A head-to-head league whose squad read came back thin is a gap, not a cut.
  record({
    yahooLeagueId: 'C4', myTeamId: '1',
    squads: [empty('1', 'Me'), squad('2', 'Rival')],
    standings: [standing('2', false)],
    current: { week: 13 } as any,
  })
  assert.equal(choppedOut('C4'), null)
})

test('a guillotine league whose standings are unread says nothing either way', () => {
  record({
    yahooLeagueId: 'C5', myTeamId: '1', guillotine: true,
    squads: [empty('1', 'Me'), squad('2', 'Rival')],
  })
  assert.equal(choppedOut('C5'), null)
})

/*
 * A season that is over, and how. Every one of these looked to the app like a
 * league whose scoreline had not been read yet — see `outcomeFor`.
 */
const settings = (playoffStartWeek: number | null, playoffTeams: number | null) => ({
  positions: [], scored: [], faab: true, waiverType: null, waiverRule: null,
  waiverDays: null, draftTime: null, playoffStartWeek, playoffTeams,
})
const seeded = (teamId: string, mine: boolean, rank: number) =>
  ({ ...standing(teamId, mine), rank })

test('the last team standing in a guillotine league has won it', () => {
  /*
   * The mirror of a chop, and the state the board had no word for: it went on
   * reading "Survival risk · 1st of 2" off the final it had already won, and
   * once Yahoo released the runner-up it would have read "On the block · 1st
   * of 1", because the lowest of one survivor is also the highest.
   */
  record({
    yahooLeagueId: 'W1', myTeamId: '1', guillotine: true,
    squads: [squad('1', 'Me'), empty('2', 'Runner up'), empty('3', 'Chopped')],
    standings: [standing('1', true)],
    current: { week: 15 } as any,
  })
  assert.deepEqual(outcomeFor('W1')?.kind, 'won')
  assert.equal(outcomeFor('W1')!.week, 15)
})

test('a guillotine final Yahoo has marked finished is won on the scoreline', () => {
  /*
   * Yahoo does not release the final loser's roster the way it releases every
   * earlier one — both finalists were still holding full squads a week after
   * the final — so waiting for an empty board waits forever. `is_finished`
   * is the fact it does publish.
   *
   * Which means holding a roster at the end proves nothing on its own: the
   * man I beat is holding one too. 141.24 to 119.38 is what settles it.
   */
  record({
    yahooLeagueId: 'F1', myTeamId: '1', guillotine: true, finished: true,
    squads: [squad('1', 'Me'), squad('2', 'Runner up'), empty('3', 'Chopped')],
    standings: [
      { ...standing('1', true), pointsWeek: 141.24 },
      { ...standing('2', false), pointsWeek: 119.38 },
    ] as any,
    current: { week: 14 } as any,
  })
  assert.equal(outcomeFor('F1')?.kind, 'won')
})

test('the only roster read, in a league Yahoo calls finished, is still not a win', () => {
  /*
   * There is nobody to have beaten. An empty field passes "I outscored
   * everyone left" without ever making the comparison, which is how a read
   * that returned one squad would crown it.
   */
  record({
    yahooLeagueId: 'F7', myTeamId: '1', guillotine: true, finished: true,
    squads: [squad('1', 'Me')],
    standings: [{ ...standing('1', true), pointsWeek: 130.5 }] as any,
    current: { week: 14 } as any,
  })
  assert.equal(outcomeFor('F7'), null)
})

test('my own final score unread settles nothing either', () => {
  // The standings arrive as one part and the squads as another, so a rival's
  // score can be on hand before mine is.
  record({
    yahooLeagueId: 'F8', myTeamId: '1', guillotine: true, finished: true,
    squads: [squad('1', 'Me'), squad('2', 'Rival')],
    standings: [{ ...standing('2', false), pointsWeek: 119.38 }] as any,
    current: { week: 14 } as any,
  })
  assert.equal(outcomeFor('F8'), null)
})

test('a final that ended level is not a final anybody won', () => {
  record({
    yahooLeagueId: 'F5', myTeamId: '1', guillotine: true, finished: true,
    squads: [squad('1', 'Me'), squad('2', 'Runner up')],
    standings: [
      { ...standing('1', true), pointsWeek: 130.5 },
      { ...standing('2', false), pointsWeek: 130.5 },
    ] as any,
    current: { week: 14 } as any,
  })
  assert.equal(outcomeFor('F5'), null)
})

test('beating one of the men left standing is not beating them all', () => {
  /*
   * Yahoo's chops can lag by a week, so a finished league can still show
   * several rosters. Top of one of them is not the last man standing.
   */
  record({
    yahooLeagueId: 'F6', myTeamId: '1', guillotine: true, finished: true,
    squads: [squad('1', 'Me'), squad('2', 'Rival'), squad('3', 'Other')],
    standings: [
      { ...standing('1', true), pointsWeek: 130.5 },
      { ...standing('2', false), pointsWeek: 119.38 },
      { ...standing('3', false), pointsWeek: 141.24 },
    ] as any,
    current: { week: 14 } as any,
  })
  assert.equal(outcomeFor('F6'), null)
})

test('and the man who lost that final is not told he won it', () => {
  // The same board, read from the other side of it. Both rosters survive the
  // end, so only the scoreline tells the two apart.
  record({
    yahooLeagueId: 'F2', myTeamId: '2', guillotine: true, finished: true,
    squads: [squad('1', 'Winner'), squad('2', 'Me'), empty('3', 'Chopped')],
    standings: [
      { ...standing('1', false), pointsWeek: 141.24 },
      { ...standing('2', true), pointsWeek: 119.38 },
    ] as any,
    current: { week: 14 } as any,
  })
  assert.equal(outcomeFor('F2'), null)
})

test('a season Yahoo has not called finished is not won on a lead', () => {
  // Top of the survivors with a week still to play is the ordinary state of
  // every guillotine league, every week.
  record({
    yahooLeagueId: 'F3', myTeamId: '1', guillotine: true, finished: false,
    squads: [squad('1', 'Me'), squad('2', 'Rival')],
    standings: [
      { ...standing('1', true), pointsWeek: 141.24 },
      { ...standing('2', false), pointsWeek: 119.38 },
    ] as any,
    current: { week: 14 } as any,
  })
  assert.equal(outcomeFor('F3'), null)
})

test('a rival whose final score was never read is not a beaten one', () => {
  record({
    yahooLeagueId: 'F4', myTeamId: '1', guillotine: true, finished: true,
    squads: [squad('1', 'Me'), squad('2', 'Rival')],
    standings: [{ ...standing('1', true), pointsWeek: 141.24 }] as any,
    current: { week: 14 } as any,
  })
  assert.equal(outcomeFor('F4'), null)
})

test('holding the only roster read so far is not winning anything', () => {
  // A league-wide read that came back empty would otherwise crown whoever was
  // read first — the same trap `choppedOut` is written around.
  record({
    yahooLeagueId: 'W2', myTeamId: '1', guillotine: true,
    squads: [squad('1', 'Me')],
    standings: [standing('1', true)],
    current: { week: 15 } as any,
  })
  assert.equal(outcomeFor('W2'), null)
})

test('a read that came back empty for everybody has not crowned anyone', () => {
  /*
   * The same trap `choppedOut` is written around, from the other side. Every
   * squad empty is a read that failed, not a league with one man left in it —
   * and without asking whether my own roster survived, a failed read declares
   * a title.
   */
  record({
    yahooLeagueId: 'W4', myTeamId: '1', guillotine: true,
    squads: [empty('1', 'Me'), empty('2', 'Rival'), empty('3', 'Other')],
    standings: [standing('1', true)],
    current: { week: 15 } as any,
  })
  assert.equal(outcomeFor('W4'), null)
})

test('a rival still holding a roster means it is not over', () => {
  record({
    yahooLeagueId: 'W3', myTeamId: '1', guillotine: true,
    squads: [squad('1', 'Me'), squad('2', 'Rival'), empty('3', 'Chopped')],
    standings: [standing('1', true), standing('2', false)],
    current: { week: 15 } as any,
  })
  assert.equal(outcomeFor('W3'), null)
})

test('a seed inside the bracket with no game is through, not out', () => {
  /*
   * Second of twelve with six berths: the reason there is no game is that the
   * first round is being played without him. The board was offering 15.2
   * points of lineup changes for a week he does not score in.
   */
  record({
    yahooLeagueId: 'B1', myTeamId: '1',
    squads: [squad('1', 'Me')],
    standings: [seeded('1', true, 2), seeded('2', false, 3), seeded('3', false, 4)],
    settings: settings(15, 6) as any,
    current: { week: 15, pairs: [['2', '3']] } as any,
  })
  const out = outcomeFor('B1')!
  assert.equal(out.kind, 'bye')
  assert.equal(out.week, 15)
  assert.equal(out.place, 2)
})

test('a seed outside it with no game has finished the season', () => {
  // Seventh of twelve with six berths. It was still being told its only
  // quarterback was questionable with no cover.
  record({
    yahooLeagueId: 'E1', myTeamId: '1',
    squads: [squad('1', 'Me')],
    standings: [seeded('1', true, 7), seeded('2', false, 1), seeded('3', false, 2)],
    settings: settings(15, 6) as any,
    current: { week: 15, pairs: [['2', '3']] } as any,
  })
  const out = outcomeFor('E1')!
  assert.equal(out.kind, 'eliminated')
  assert.equal(out.place, 7)
  assert.equal(out.of, 3)
  assert.equal(out.kind === 'eliminated' && out.round, null,
    'a bracket never reached is not a round it ended in')
})

test('a seed inside it with no game in a LATER round was knocked out of the one before', () => {
  /*
   * The bug the first version shipped with. After the first round everybody
   * still alive is drawn, so no game means a game was lost — but the rule
   * only asked about the seed, and read a side knocked out of round one as a
   * side that had advanced. It was congratulating a loss.
   */
  record({
    yahooLeagueId: 'K1', myTeamId: '1',
    squads: [squad('1', 'Me')],
    standings: [seeded('1', true, 2), seeded('2', false, 1), seeded('3', false, 4)],
    settings: settings(15, 6) as any,
    current: { week: 16, pairs: [['2', '3']] } as any,
  })
  const out = outcomeFor('K1')!
  assert.equal(out.kind, 'eliminated')
  assert.equal(out.kind === 'eliminated' && out.round, 1,
    'week 16 with the bracket starting in 15 is the second round')
})

test('and the round it names is the one it lost, not the one it is missing', () => {
  record({
    yahooLeagueId: 'K2', myTeamId: '1',
    squads: [squad('1', 'Me')],
    standings: [seeded('1', true, 1), seeded('2', false, 2), seeded('3', false, 3)],
    settings: settings(14, 4) as any,
    current: { week: 16, pairs: [['2', '3']] } as any,
  })
  const out = outcomeFor('K2')!
  assert.equal(out.kind, 'eliminated')
  assert.equal(out.kind === 'eliminated' && out.round, 2,
    'drawn in 14 and 15, out of 16: it lost round 2')
})

test('only the first round of the bracket can be a bye', () => {
  // The same seed, the same absence, one week apart: through, then out.
  for (const [week, kind] of [[15, 'bye'], [16, 'eliminated']] as const) {
    record({
      yahooLeagueId: 'K3', myTeamId: '1',
      squads: [squad('1', 'Me')],
      standings: [seeded('1', true, 2), seeded('2', false, 3)],
      settings: settings(15, 6) as any,
      current: { week, pairs: [['2', '3']] } as any,
    })
    assert.equal(outcomeFor('K3')?.kind, kind, `week ${week}`)
  }
})

test('a team that was drawn this week has a game, whatever its seed', () => {
  record({
    yahooLeagueId: 'E2', myTeamId: '1',
    squads: [squad('1', 'Me')],
    standings: [seeded('1', true, 7), seeded('2', false, 1)],
    settings: settings(15, 6) as any,
    current: { week: 15, pairs: [['1', '2']] } as any,
  })
  assert.equal(outcomeFor('E2'), null)
})

test('before the bracket starts, not being drawn is a scoreboard nobody read', () => {
  // Which is most leagues most of the time, and the state this must not
  // mistake for a season ending.
  record({
    yahooLeagueId: 'E3', myTeamId: '1',
    squads: [squad('1', 'Me')],
    standings: [seeded('1', true, 7), seeded('2', false, 1)],
    settings: settings(15, 6) as any,
    current: { week: 14, pairs: [['2', '3']] } as any,
  })
  assert.equal(outcomeFor('E3'), null)
})

test('a scoreboard with no pairs in it at all is unread, not a week nobody plays', () => {
  record({
    yahooLeagueId: 'E4', myTeamId: '1',
    squads: [squad('1', 'Me')],
    standings: [seeded('1', true, 7)],
    settings: settings(15, 6) as any,
    current: { week: 15, pairs: [] } as any,
  })
  assert.equal(outcomeFor('E4'), null)
})

test('a first-round bye Yahoo draws as a one-sided matchup is still a bye', () => {
  /*
   * Yahoo lists the man on a bye as a matchup with one side in it, so he is in
   * the week's teams and in nobody's pair. Read against the teams he has a
   * game; read against the pairs, which is the question, he does not.
   */
  record({
    yahooLeagueId: 'B2', myTeamId: '1',
    squads: [squad('1', 'Me')],
    standings: [seeded('1', true, 1), seeded('2', false, 4), seeded('3', false, 5)],
    settings: settings(15, 6) as any,
    current: {
      week: 15,
      sides: [{ teamId: '1' }, { teamId: '2' }, { teamId: '3' }],
      pairs: [['2', '3']],
    } as any,
  })
  assert.equal(outcomeFor('B2')?.kind, 'bye')
})

test('without the berths or the seed it says neither rather than the wrong one', () => {
  for (const [label, s, rank] of [
    ['no berth count', settings(15, null), 2],
    ['no seed', settings(15, 6), null],
    ['no bracket week', settings(null, 6), 2],
  ] as const) {
    record({
      yahooLeagueId: 'U1', myTeamId: '1',
      squads: [squad('1', 'Me')],
      standings: [{ ...standing('1', true), rank }, seeded('2', false, 3)],
      settings: s as any,
      current: { week: 15, pairs: [['2', '3']] } as any,
    })
    assert.equal(outcomeFor('U1'), null, label)
  }
})

test('a league nobody has read has no outcome to report', () => {
  assert.equal(outcomeFor('NEVER'), null)
})
