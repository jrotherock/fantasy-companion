import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

process.env.STATE_DIR = mkdtempSync(join(tmpdir(), 'ff-league-'))
const { record, forLeague, squadsFor, choppedOut, chopFor } = await import('./yahooLeague.js')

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
    current: { week: 13 } as any,
  })
  assert.deepEqual(choppedOut('C1')?.week, 13)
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
