/**
 * One basketball league's season, in the cockpit's look.
 *
 * Basketball is a daily game, so the first tab is today: is the lineup right,
 * and if not, what to change before which tip. Then the week (where it can
 * still be won), adds (what is left to spend and on whom), news, and the
 * season-long views — power, luck, the playoff weeks, trades.
 *
 * The server works everything out (src/nba/seasonView.ts); this only draws it.
 */
import React, { createContext, Fragment, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { SeasonView } from '../../../nba/seasonView'
import type { CatRace } from '../../../nba/matchup'
import type { MoveEffect } from '../../../nba/inseason'
import type { StartSit } from '../../../nba/startsit'
import type { Review as ReviewData, OddsEntry } from '../../../nba/history'
import type { Cat } from '../../../nba/value'
import { LeagueSize } from './LeagueSize'

const LABEL: Record<Cat, string> = { fg: 'FG%', ft: 'FT%', tpm: '3PM', pts: 'PTS', reb: 'REB', ast: 'AST', stl: 'STL', blk: 'BLK', to: 'TO' }
const pct = (x: number) => `${Math.round(x * 100)}%`
const TABS = ['Today', 'Week', 'Adds', 'Ranks', 'News', 'Season', 'Review'] as const
type Tab = typeof TABS[number]

/**
 * A tip time in the phone's own zone, the zone named: "1:00 PM PT". PDT/PST read as PT (2026-10-23: a 1pm tip read as
 * Eastern).
 */
const time = (iso: string | null) => (iso
  ? new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).replace(/\b([A-Z])[SD]T\b/, '$1T')
  : '')
const day = (d: string) => new Date(d + 'T12:00:00Z').toLocaleDateString(undefined, { weekday: 'short', timeZone: 'UTC' })
const ago = (ms: number) => {
  const m = Math.round((Date.now() - ms) / 60000)
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`
}

function useSeason(id: string) {
  const [view, setView] = useState<SeasonView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const refresh = useCallback(async (force = false) => {
    try {
      const res = await fetch(`/api/nba/season/${id}${force ? '/refresh' : ''}`, force ? { method: 'POST' } : undefined)
      if (res.status === 401) { setError('Sign in on the home screen first'); return }
      if (!res.ok) { setError((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`); return }
      setView(await res.json())
      setError(null)
    } catch (e) {
      setError(`Can't reach the companion (${(e as Error).message})`)
    }
  }, [id])
  useEffect(() => {
    refresh()
    const t = setInterval(() => refresh(), 60000)
    return () => clearInterval(t)
  }, [refresh])
  return { view, error, refresh }
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="nl-sect">
      <h2 className="nl-h">{title}{hint && <span className="nl-hint">{hint}</span>}</h2>
      {children}
    </section>
  )
}

/**
 * One basketball league, inside the home app under its tab bar. Before the
 * draft it is the league's draft prep — the draft room, mocks and what they
 * say; after it, the season.
 */
/** The league on screen and a way to read it again, for parts deep in it that change a setting (the status card). */
const LeagueCtx = createContext<{ leagueId: string; refresh: () => void } | null>(null)

// ── Ranks (src/nba/ranks.ts): per game, Basketball Monster's way, by window ──

type PRanks = NonNullable<SeasonView['players'][string]['ranks']>
type RankWin = keyof PRanks
const WIN_LABEL: Record<RankWin, string> = { d7: '7 days', d30: '30 days', season: 'Season', ros: 'Rest of season' }
const WIN_SHORT: Record<RankWin, string> = { d7: '7d', d30: '30d', season: 'Szn', ros: 'RoS' }
const RanksCtx = createContext<{ players: SeasonView['players']; rostered: number; punted: boolean; points: boolean } | null>(null)
/** Recent rank this many places from his rest-of-season rank shows as a trend. */
const TREND = 30

/** The rank shown: under my build where I punt. */
const shown = (w: PRanks[RankWin], build: boolean) => (build ? w.build : w.rank)

/**
 * A player's rank beside his name, rest of season: on all nine and for my build where I punt ("#58 · you #30"), with
 * ▲ or ▼ where his last 7 days say otherwise for me; a tap shows all four windows. Green inside the line a league this
 * size rosters, for my build.
 */
type MarketF = NonNullable<SeasonView['players'][string]['market']>
const WHY_WORDS: Record<MarketF['why'], string> = { form: 'his recent games', punt: 'your punts', both: 'his recent games and your punts' }
/** In words: how the league sees him, what he is worth to you, and why. */
const marketWords = (m: MarketF, punted: boolean, points: boolean) =>
  `The league sees him at #${m.seen} (last 30 days, ${points ? 'fantasy points a game' : 'all categories'}); he is worth #${m.worth} to you${punted ? ' for your build' : ''} the rest of the way. The gap is ${WHY_WORDS[m.why]}: ${m.kind === 'sell' ? 'sell while he looks good' : 'buy while he looks cheap'}.`

/** SELL or BUY beside a name, when the league rates him differently from what he is worth to me. */
function MarketTag({ id }: { id: string }) {
  const c = useContext(RanksCtx)
  const m = c?.players[id]?.market
  if (!c || !m) return null
  const t = marketWords(m, c.punted, c.points)
  return <span className={`nl-mkt ${m.kind}`} title={t} aria-label={t}>{m.kind === 'sell' ? 'SELL HIGH' : 'BUY LOW'}</span>
}

function Rank({ id }: { id: string }) {
  const c = useContext(RanksCtx)
  const [open, setOpen] = useState(false)
  const r = c?.players[id]?.ranks
  if (!c || !r) return null
  const ros = shown(r.ros, c.punted), d7 = shown(r.d7, c.punted)
  const trend = ros != null && d7 != null ? (ros - d7 >= TREND ? 'up' : d7 - ros >= TREND ? 'down' : null) : null
  const nine = r.ros.rank
  const windows = (build: boolean) => (Object.keys(WIN_SHORT) as RankWin[]).map((w) => `${WIN_SHORT[w]} ${shown(r[w], build) != null ? `#${shown(r[w], build)}` : '—'}`).join(' · ')
  const all = c.punted ? `All 9: ${windows(false)}. Your build: ${windows(true)}` : windows(false)
  const title = `Rank per game, rest of season${c.punted ? ' on all 9 categories, then for your punt build' : ''}. ${all}. The top ${c.rostered} are roster players in a league this size.`
  // With a punt, both: all nine first, then mine (2026-11-16: Thybulle's #30 read as his overall rank; it was mine).
  const label = ros == null ? '—' : c.punted && nine != null && nine !== ros ? `#${nine} · you #${ros}` : `#${ros}`
  return (<>
    <button type="button" className={`nl-rank ${ros != null && ros <= c.rostered ? 'in' : 'out'}`} title={title} aria-label={title} onClick={(e) => { e.stopPropagation(); setOpen(!open) }}>
      {label}{trend === 'up' ? ' ▲' : trend === 'down' ? ' ▼' : ''}
      {open && <span className="nl-rank-all"> {all}</span>}
    </button>
    {c.players[id]?.market && <> <MarketTag id={id} /></>}
  </>)
}

export function NbaLeague({ id, onBack }: { id: string; onBack: () => void }) {
  const { view, error, refresh } = useSeason(id)
  const [tab, setTab] = useState<Tab>(() => { try { return (sessionStorage.getItem(`nl-tab-${id}`) as Tab) || 'Today' } catch { return 'Today' } })
  useEffect(() => { try { sessionStorage.setItem(`nl-tab-${id}`, tab) } catch { /* private window */ } }, [id, tab])
  const crumb = <div className="ckcrumb"><button onClick={onBack}>‹ Now</button></div>
  if (!view) return <div className="nl">{crumb}<div className="ckempty">{error ?? 'Reading the league…'}</div></div>
  const v = view
  const rec = v.standing && v.standing.w != null ? `${v.standing.w}-${v.standing.l}${v.standing.t ? `-${v.standing.t}` : ''}${v.standing.rank ? ` · ${ordinal(v.standing.rank)}` : ''}` : null
  return (
    <LeagueCtx.Provider value={{ leagueId: v.league.id, refresh: () => refresh() }}>
    <RanksCtx.Provider value={{ players: v.players, rostered: v.rankings?.rostered ?? 0, punted: (v.punts ?? []).length > 0, points: v.league.scoring === 'points' }}>
    <div className="nl">
      {crumb}
      <header className="ckhdr">
        <div className="ckbig">{v.league.label}</div>
        <div className="cksub">
          {v.league.scoring === 'categories' ? '9-cat' : 'Points'} · {v.league.teams} teams
          {v.myTeam?.name ? ` · ${v.myTeam.name}` : ''}{rec ? ` · ${rec}` : ''}
          <span className="nl-fresh"> · {v.at ? `read ${ago(v.at)}` : 'not read yet'} <button className="nl-link" onClick={() => refresh(true)}>refresh</button></span>
        </div>
      </header>
      {error && <div className="nl-warn">{error}</div>}
      {v.phase === 'before-draft' ? <Prep leagueId={v.league.id} /> : (
        <>
          <div className="ckseg" role="tablist">
            {TABS.map((o) => <button key={o} role="tab" aria-selected={o === tab} className={o === tab ? 'on' : ''} onClick={() => setTab(o)}>{o}</button>)}
          </div>
          {tab === 'Today' && <Today v={v} />}
          {tab === 'Week' && <Week v={v} />}
          {tab === 'Adds' && <Adds v={v} onChange={() => refresh()} />}
          {tab === 'News' && <News v={v} />}
          {tab === 'Season' && <Season v={v} onChange={() => refresh()} />}
          {tab === 'Review' && <Review v={v} />}
          {tab === 'Ranks' && <Ranks v={v} />}
        </>
      )}
    </div>
    </RanksCtx.Provider>
    </LeagueCtx.Provider>
  )
}

// ── Before the draft: the league's draft prep ──

type DraftLeague = { id: string; label: string; scoring: string; teams: number; picks: number; mock: { baseId: string; apiOk: boolean | null; createdAt: number } | null }
type Lesson = { leagueId: string; label: string; scoring: string; report: import('../../../nba/tendencies').MockReport }

async function post(path: string, data: unknown = {}) {
  const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`)
  return res.json()
}

type TakeByView = {
  slot: number; teams: number; knownSlot: number | null
  gone: { id: string; name: string; rank: number; adp: number; chance: number }[]
  picks: { overall: number; also?: number; round: number; players: { id: string; name: string; team: string | null; positions: string[]; rank: number; adp: number; chance: number; simMark: { kind: 'up' | 'lean' | 'down'; gap: number } | null }[] }[]
}

/**
 * Where your picks land: for each of your first turns, the best players (by value) likely still
 * there then but gone by your next — what you will be choosing from. Prep only: in the draft the
 * cards already weigh who comes back.
 */
function TakeBySection({ leagueId }: { leagueId: string }) {
  const key = `takeby-slot-${leagueId}`
  const [slot, setSlot] = useState<number | null>(() => { try { const v = localStorage.getItem(key); return v ? Number(v) : null } catch { return null } })
  const [tb, setTb] = useState<TakeByView | null>(null)
  const [sized, setSized] = useState(0)
  useEffect(() => {
    fetch(`/api/nba/takeby/${leagueId}${slot ? `?slot=${slot}` : ''}`).then((r) => r.json()).then((x) => { if (x?.picks) setTb(x) }).catch(() => {})
  }, [leagueId, slot, sized])
  const choose = (n: number) => { setSlot(n); try { localStorage.setItem(key, String(n)) } catch { /* private window */ } }
  if (!tb) return null
  const pc = (x: number) => `${Math.round(x * 100)}%`
  return (
    <Section title="Where your picks land" hint="by value, among those likely still there">
      {!leagueId.startsWith('nba-mock-') && <LeagueSize leagueId={leagueId} onChange={() => setSized((n) => n + 1)} />}
      <div className="nl-slots">
        <span className="nl-dim">Your slot</span>
        {Array.from({ length: tb.teams }, (_, i) => i + 1).map((n) => (
          <button key={n} className={`nl-slot ${n === tb.slot ? 'on' : ''}`} onClick={() => choose(n)}>{n}</button>
        ))}
        {tb.knownSlot != null && tb.knownSlot !== tb.slot && <button className="nl-link" onClick={() => choose(tb.knownSlot!)}>yours is {tb.knownSlot}</button>}
      </div>
      {tb.gone.length > 0 && <p className="nl-note">Likely gone before your first pick: {tb.gone.map((g) => g.name).join(', ')}.</p>}
      {tb.picks.map((g, i) => {
        // Pick numbers count picks, not turns: a turn at the snake's end holds two.
        const n = tb.picks.slice(0, i).reduce((k, x) => k + (x.also ? 2 : 1), 1)
        return (
        <div key={g.overall} className="nl-takeby">
          <div className="nl-takebyh">{g.also
            ? <>Your picks {n}–{n + 1} <span className="nl-dim">· back to back, rounds {g.round}–{g.round + 1}, #{g.overall} &amp; #{g.also}</span></>
            : <>Your pick {n} <span className="nl-dim">· round {g.round}, #{g.overall}</span></>}</div>
          {g.players.length === 0 ? <div className="nl-dim">—</div> : (
            <div className="nl-takebylist">{g.players.map((p) => (
              <span key={p.id}><b>{p.name}</b> <span className="nl-dim">#{p.rank}{p.simMark ? ` ${p.simMark.kind === 'down' ? '▼' : p.simMark.kind === 'up' ? '▲' : '△'}` : ''} · ADP {Math.round(p.adp)} · {pc(p.chance)}</span></span>
            ))}</div>
          )}
        </div>
        )
      })}
      <p className="nl-note">Each player sits at the last of your picks where he is more likely there than not; # is the board's order (the simulations' top 5, then by usual round where the league has a Draft rank, else value; ▼ the simulations say let him go, ▲ they like him more than his round, △ a lean), the % his chance at that pick. Grouped by when players go, not tiers of value; in the draft itself the cards already weigh who will be back.</p>
    </Section>
  )
}

/**
 * Everything for getting ready: the draft room, this league's mocks, and what
 * they say. Mocks copy this league's settings; their lessons are kept apart
 * from the other league's, since points and categories teach different things.
 */
function Prep({ leagueId }: { leagueId: string }) {
  const [all, setAll] = useState<DraftLeague[] | null>(null)
  const [lessons, setLessons] = useState<Lesson[] | null>(null)
  const [link, setLink] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const base = leagueId.replace(/-test$/, '')
  const load = () => {
    fetch('/api/nba/leagues?all=1').then((r) => r.json()).then(setAll).catch(() => setAll([]))
    fetch('/api/nba/tendencies').then((r) => r.json()).then(setLessons).catch(() => setLessons([]))
  }
  useEffect(load, [])
  useEffect(() => { if (location.hash === '#mocks') document.getElementById('mocks')?.scrollIntoView() }, [lessons])
  const me = all?.find((l) => l.id === leagueId)
  const mocks = (all ?? []).filter((l) => l.mock?.baseId === base).sort((a, b) => b.mock!.createdAt - a.mock!.createdAt)
  const lesson = lessons?.find((l) => l.leagueId === base)
  const follow = async () => {
    setErr(null)
    try {
      const r = await post('/api/nba/mock', { link, baseId: base })
      location.href = `/nba/draft/${r.leagueId}`
    } catch (e) { setErr((e as Error).message) }
  }
  const discard = async (id: string) => { await post(`/api/nba/draft/${id}/discard`); load() }
  const cats = lesson?.report.scoring === 'categories'
  const fmt = (x: number) => (cats ? x.toFixed(2) : Math.round(x).toLocaleString())
  const place = (n: number | null | undefined, of: number | undefined) => (n == null || !of ? '—' : <>{ordinal(n)} <span className="nl-dim">of {of}</span></>)
  return (
    <>
      <a className="nl-room" href={`/nba/draft/${leagueId}`}>
        <span className="nl-roomk">Draft room</span>
        <span>{me?.picks ? `${me.picks} picks in — resume` : 'Open it when the draft starts; Yahoo\u2019s picks arrive by themselves'}</span>
        <span className="ckchev">›</span>
      </a>
      <TakeBySection leagueId={leagueId} />
      <Section title="Mock drafts" hint="each copies this league">
        <p className="nl-note" style={{ marginTop: 0 }}>Start an Instant Mock Draft on Yahoo with the extension loaded and it appears here by itself. If it does not, paste the room's address.</p>
        {mocks.map((m) => (
          <div key={m.id} className="nl-mock">
            <a href={`/nba/draft/${m.id}`}>{new Date(m.mock!.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</a>
            <span className="nl-dim"> · {m.picks} picks · {m.mock!.apiOk === true ? 'read by the Yahoo API' : m.mock!.apiOk === false ? 'read by the extension' : 'checking the API…'}</span>
            <span className="cksp" /><button className="nl-link" onClick={() => discard(m.id)}>Discard</button>
          </div>
        ))}
        <div className="nl-follow">
          <input className="field" value={link} placeholder="Mock draft room address" onChange={(e) => setLink(e.target.value)} />
          <button className="ckbtn" onClick={follow} disabled={!link.trim()}>Follow</button>
        </div>
        {err && <div className="nl-warn">{err}</div>}
      </Section>
      <section className="nl-sect" id="mocks">
        <h2 className="nl-h">What your mocks say{lesson && <span className="nl-hint">{lesson.report.headline}</span>}</h2>
        {!lesson ? <div className="nl-none">No finished mocks yet.</div> : (() => {
          const r = lesson.report
          return <>
            {r.playbook.length > 0 && (
              <ol className="nl-playbook">
                {r.playbook.map((p) => (
                  <li key={p.id}>
                    <div><b>{p.action}</b> <span className="nl-kind">{p.strength}</span></div>
                    <div className="nl-dim">When: {p.when} · Because: {p.because} · Check: {p.check}</div>
                  </li>
                ))}
              </ol>
            )}
            {r.tendencies.map((t) => (
              <div key={t.id} className="nl-news"><div className="nl-newsh">{t.headline} <span className="nl-kind">{t.strength}</span></div><div className="nl-dim">{t.detail}{t.tryNext ? ` Try: ${t.tryNext}` : ''}</div></div>
            ))}
            {r.table.length > 0 && (
              <table className="nl-table">
                <thead><tr><th className="l">Mock</th><th title="Your draft position: where you picked in round one">Pick</th>
                  {cats
                    ? <><th className="l" title="The punt your roster ended with, or the one you locked">Build</th><th title="Categories a week against an average team">Cats/wk</th><th title="Where that placed in the room">Place</th></>
                    : <><th title="Season value over replacement: points a game above the waiver line, times games, summed over your roster">Value</th><th title="Your roster's fantasy points over the season: a game times games">FP season</th><th title="Where your season points placed against every other team's in the mock">Place</th></>}
                  <th title="Picks where you took what the cards advised">Advice</th></tr></thead>
                <tbody>{r.table.map((m) => (
                  <tr key={m.id}>
                    <td className="l"><a href={`/nba/draft/${m.id}`}>{m.when ? new Date(m.when).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : m.id}</a></td>
                    <td>{m.seat ?? '—'}</td>
                    {cats
                      ? <><td className="l">{m.build}</td><td>{fmt(m.result)}</td><td>{place(m.place?.result, m.place?.of)}</td></>
                      : <><td>{fmt(m.result)}</td><td>{m.fpSeason != null ? Math.round(m.fpSeason).toLocaleString() : '—'}</td><td>{place(m.place?.fpSeason, m.place?.of)}</td></>}
                    <td>{m.followed}</td>
                  </tr>
                ))}</tbody>
              </table>
            )}
            <p className="nl-note">{cats
              ? 'Cats/wk: categories your roster wins a week against an average team. Build: the categories it gave up. Place is against the other teams in the mock, which are Yahoo\u2019s bots.'
              : 'Value: points a game above the waiver line, times games, over your roster — what the board ranks by. FP season: every drafted player\u2019s projected points a game, at Harker\u2019s scoring, times his games, added up; bench games are counted, so it runs above what a 7-seat lineup would score. Value is the one to compare. Place is against the other teams in the mock, which are Yahoo\u2019s bots.'}
              {' '}{r.caveat}</p>
          </>
        })()}
      </section>
    </>
  )
}

const ordinal = (n: number) => `${n}${[11, 12, 13].includes(n % 100) ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`

// ── Today ──

/**
 * A designation with what is known behind it, as football's screens show it: the code on the row, and on hover
 * (or a tap, which focuses it) a card with the status, the note, the chance he plays and a way out to the news.
 */
const SEVERITY: Record<string, string> = { out: 'likely-out', injured: 'likely-out', suspended: 'likely-out', inactive: 'likely-out', doubtful: 'likely-out', questionable: 'coin-flip', probable: 'likely-plays' }
/**
 * Where the card goes: placed against the window, so the scrolling table it sits in cannot cut it off (2026-11-14:
 * Jalen Smith's news lost its top lines, the card opening upward past the top of the table's scroll box). Above the
 * tag where there is room, else below; kept inside the window's width.
 */
function cardPlace(tag: HTMLElement): React.CSSProperties {
  const b = tag.getBoundingClientRect()
  const width = Math.min(352, window.innerWidth - 16)
  const left = Math.max(8, Math.min(b.left, window.innerWidth - width - 8))
  const above = b.top > window.innerHeight - b.bottom
  const room = (above ? b.top : window.innerHeight - b.bottom) - 8
  return above
    ? { position: 'fixed', left, bottom: window.innerHeight - b.top - 1, top: 'auto', right: 'auto', maxHeight: room, overflowY: 'auto', maxWidth: width }
    : { position: 'fixed', left, top: b.bottom - 1, bottom: 'auto', right: 'auto', maxHeight: room, overflowY: 'auto', maxWidth: width }
}
/**
 * When he is expected back, set from his card (2026-11-14: "where do I set the return date for Caleb?" — it was on the
 * draft board). Your date counts in every league until you clear it; cleared, CBS's comes back.
 */
function BackDate({ r }: { r: NonNullable<SeasonView['lineup']>['rows'][number] }) {
  const lg = useContext(LeagueCtx)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  if (!lg || !r.back) return null
  const save = async (date: string | null) => {
    setBusy(true); setErr(null)
    try {
      const res = await fetch(`/api/nba/season/${lg.leagueId}/return`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ playerId: r.id, date }) })
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`)
      lg.refresh()
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }
  return (
    <span className="nl-back">
      <label>
        <span className="nl-backk">Back</span>
        <input type="date" aria-label={`When ${r.name} is back`} value={r.back.date ?? ''} disabled={busy}
          onChange={(e) => void save(e.target.value || null)} />
      </label>
      <span className="nl-dim">{r.back.yours ? 'your date' : r.back.date ? "CBS's date" : 'no date known'}</span>
      {r.back.yours && <button className="nl-link" disabled={busy} onClick={() => void save(null)}>use CBS's</button>}
      {err && <span className="nl-hurt">{err}</span>}
    </span>
  )
}

function InjuryTag({ r }: { r: NonNullable<SeasonView['lineup']>['rows'][number] }) {
  // Drawn at the top of the page (a portal), so neither the table's scroll box nor its pinned column can cover it.
  const [place, setPlace] = useState<React.CSSProperties | null>(null)
  const closing = useRef<number | null>(null)
  const hold = () => { if (closing.current) { window.clearTimeout(closing.current); closing.current = null } }
  const open = (e: React.SyntheticEvent<HTMLElement>) => { hold(); setPlace(cardPlace((e.currentTarget.querySelector('.ckinj') as HTMLElement) ?? e.currentTarget)) }
  const card = useRef<HTMLSpanElement | null>(null)
  // Not while something in the card has focus: picking a date opens the browser's calendar outside the card.
  const close = () => { hold(); closing.current = window.setTimeout(() => { if (!card.current?.contains(document.activeElement)) setPlace(null) }, 150) }
  useEffect(() => () => hold(), [])
  return (
    <span className="ckinjwrap" onMouseEnter={open} onMouseLeave={close} onFocus={open} onBlur={close}>
      <span className={`ckinj ${SEVERITY[r.status] ?? 'coin-flip'}`} tabIndex={0} role="button" aria-label={`${r.status} — what is known`} aria-expanded={!!place}>{r.code ?? r.status}</span>
      {place && createPortal(
        <span ref={card} className="ckinjcard nl-injcard" style={{ ...place, display: 'block' }} onMouseEnter={hold} onMouseLeave={close} onFocus={hold} onBlur={close}>
        <span className="ckics">{r.status[0].toUpperCase() + r.status.slice(1)}</span>
        {r.game && <span className="ckicr">Plays {pct(r.play)}</span>}
        {r.note ? <span className="ckicn">{r.note}</span> : <span className="ckicn dim">No note published</span>}
        <BackDate r={r} />
        {(r.headlines ?? []).length > 0 && (
          <span className="nl-heads">
            <span className="nl-headsk">Latest news</span>
            {r.headlines!.map((h) => (
              <a key={h.link} className="nl-head" href={h.link} target="_blank" rel="noreferrer noopener">
                <span className="nl-heads-src">{h.source} · {ago(h.at)}</span>
                <span>{h.title}</span>
              </a>
            ))}
          </span>
        )}
        <a className="ckicl" href={`https://www.google.com/search?q=${encodeURIComponent(`${r.name} injury news`)}&tbm=nws`} target="_blank" rel="noreferrer noopener">Search the news ›</a>
        </span>,
        // Inside the app's root, where its colours are set; placed against the window all the same.
        document.querySelector('.ckapp') ?? document.body,
      )}
    </span>
  )
}

function Today({ v }: { v: SeasonView }) {
  const l = v.lineup
  const name = (id: string | null) => (id ? v.players[id]?.name ?? id : '')
  if (!l) return <div className="ckempty">{v.startsOn ? `No games yet: the season starts ${dateWord(v.startsOn)}${v.week?.opponent ? `, week 1 against ${v.week.opponent.name}` : ''}.` : "Today's lineup has not been read yet."}</div>
  const first = l.moves.map((m) => m.by).filter(Boolean).sort()[0] ?? null
  const order = (s: string | null) => ['PG', 'SG', 'G', 'SF', 'PF', 'F', 'C', 'Util', 'BN', 'IL', 'IL+'].indexOf(s ?? 'BN')
  const sorted = [...l.rows].sort((a, b) => order(a.slot) - order(b.slot))
  const out = (r: typeof sorted[number]) => r.slot === 'IL' || r.slot === 'IL+' || r.status === 'out' || r.status === 'injured'
  const tonight = sorted.filter((r) => r.game && !out(r))
  const noGame = sorted.filter((r) => !r.game && !out(r))
  const hurt = sorted.filter(out)
  const gamesToday = l.rows.some((r) => r.game)
  const actions = l.moves.length + l.ilMoves.length
  return (
    <>
      {/* One block for everything to do before tip: the verdict, the moves, IL, and tonight in a line. */}
      <div className={`nl-act ${actions ? 'fix' : 'ok'}`}>
        <div className="nl-acth">
          {actions
            ? `${actions} thing${actions === 1 ? '' : 's'} to do${first ? ` — first by ${time(first)}` : ''}`
            : gamesToday ? 'Lineup is right for tonight' : v.startsOn ? `The season starts ${dateWord(v.startsOn)}${v.week?.opponent ? ` — week 1 against ${v.week.opponent.name}` : ''}` : 'No games for your players today'}
        </div>
        {gamesToday && (
          <div className="nl-acts">
            <b>{l.playing}</b> of yours play tonight · {l.emptyTonight > 0 ? <><b>{l.emptyTonight}</b> empty spot{l.emptyTonight === 1 ? '' : 's'}</> : 'every spot filled'}
            {l.firstLock && <> · first lock <b>{time(l.firstLock)}</b></>}
            {l.lostStarts > 0 && <> · <span className="nl-cost">{l.lostStarts} start{l.lostStarts === 1 ? '' : 's'} lost as it stands</span></>}
          </div>
        )}
        {actions > 0 && (
          <ul className="nl-moves">
            {l.moves.map((m) => (
              <li key={m.start}><MoveLine m={m} name={name} /><span className="nl-why">{m.why}{m.by ? ` · by ${time(m.by)}` : ''}</span><MoveWhy e={m.effect} /></li>
            ))}
            {l.ilMoves.map((m) => (
              <li key={m.id}><b className="nl-amber">{m.action === 'to-il' ? `Move ${m.name} to IL` : `Take ${m.name} off IL`}</b><span className="nl-why">{m.why}</span></li>
            ))}
          </ul>
        )}
      </div>
      <Tomorrow v={v} />
      <StartSitCard v={v} />
      {gamesToday
        ? <>
            <RosterGroup title="Playing tonight" rows={tonight} points={v.league.points} total />
            <RosterGroup title="No game today" rows={noGame} points={v.league.points} />
          </>
        : <RosterGroup title={v.startsOn ? 'Your roster' : 'Next games'} rows={[...tonight, ...noGame]} preseason={!!v.startsOn} points={v.league.points} />}
      {hurt.length > 0 && <RosterGroup title="Out or on IL" rows={hurt} preseason={!!v.startsOn} points={v.league.points} />}
      <p className="nl-note">Yahoo locks each player at his game's tip. Once his game starts, each cell is what he has done, read from Yahoo about every ten minutes, shaded green where he is ahead of his projection and red where he is behind, deeper the further (part way through a game, against the share of it played so far). Before then, the italic numbers are his projection for tonight or his next game. "Games" is how many games his team plays in the matchup week from today on.</p>
    </>
  )
}

/** A lineup move as Yahoo needs it done: the seat he takes, who moves along first, and who sits. */
function MoveLine({ m, name }: { m: NonNullable<SeasonView['lineup']>['moves'][number]; name: (id: string) => string }) {
  return (
    <>
      <b>Start {name(m.start)}</b>{m.slot && <> at <b>{m.slot}</b></>}
      {(m.shifts ?? []).length > 0 && <span className="nl-shift"> (first move {(m.shifts ?? []).map((x, i) => <span key={x.id}>{i ? ', then ' : ''}{name(x.id)} {x.from} → {x.to}</span>)})</span>}
      {m.bench && <> for <b>{name(m.bench)}</b></>}
    </>
  )
}

/**
 * Why a start, in numbers: what he adds tonight over the player benched (a turnover more is red), the minutes each is
 * projected for, the week's category races it moves, and the chance of winning the week as set and with the move.
 */
function MoveWhy({ e }: { e: MoveEffect | undefined }) {
  if (!e) return null
  const sign = (d: number, digits = 1) => `${d >= 0 ? '+' : '−'}${Math.abs(d).toFixed(digits)}`
  const minutes = e.min.start != null && e.min.bench != null && Math.abs(e.min.start - e.min.bench) >= 2
  return (
    <span className="nl-movewhy" title="Tonight: his projected line less the benched player's, each at his chance to play. Then this week's chance to win each category it moves, and the week, as the lineup stands → with the move; and the categories you expect to win this week, more or fewer">
      {e.points != null && <span className={`nl-catchip ${e.points >= 0 ? 'up' : 'down'}`}>{sign(e.points)} FP tonight</span>}
      {e.points == null && e.stats.map((s) => <span key={s.cat} className={`nl-catchip ${(s.cat === 'to' ? -s.diff : s.diff) > 0 ? 'up' : 'down'}`}>{sign(s.diff)} {LABEL[s.cat]}</span>)}
      {minutes && <span className={`nl-catchip ${e.min.start! > e.min.bench! ? 'up' : 'down'}`}>{Math.round(e.min.start!)} min vs {Math.round(e.min.bench!)}</span>}
      {e.races.slice(0, 3).map((r) => <span key={r.cat} className={`nl-catchip ${r.after > r.before ? 'up' : 'down'}`}>{LABEL[r.cat]} {pct(r.before)}→{pct(r.after)}</span>)}
      {e.win && <span className={`nl-catchip ${e.win.after > e.win.before + 0.005 ? 'up' : e.win.after < e.win.before - 0.005 ? 'down' : 'flat'}`}>week {pct(e.win.before)}→{pct(e.win.after)}</span>}
      {e.cats && <span className={`nl-catchip ${e.cats.after > e.cats.before + 0.005 ? 'up' : e.cats.after < e.cats.before - 0.005 ? 'down' : 'flat'}`}>{sign(e.cats.after - e.cats.before, 2)} cats expected</span>}
    </span>
  )
}

/**
 * Start/sit: any two of mine on a day this week, which to start and how sure (src/nba/startsit.ts). How sure is
 * backtested: a coin flip is right about half the time, "confident" about four times in five.
 */
function StartSitCard({ v }: { v: SeasonView }) {
  const rows = (v.lineup?.rows ?? []).filter((r) => r.slot !== 'IL' && r.slot !== 'IL+')
  const days = [...new Set([v.today, ...(v.week?.days ?? []).map((d) => d.date).filter((d) => d >= v.today)])].sort()
  const [date, setDate] = useState(days[0])
  const [a, setA] = useState('')
  const [b, setB] = useState('')
  const [res, setRes] = useState<StartSit | { error: string } | null>(null)
  useEffect(() => {
    if (!a || !b || a === b) { setRes(null); return }
    let live = true
    fetch(`/api/nba/season/${v.league.id}/startsit?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}&date=${date}`)
      .then((r) => r.json()).then((x) => { if (live) setRes(x) }).catch(() => { if (live) setRes({ error: 'could not reach the server' }) })
    return () => { live = false }
  }, [a, b, date, v.league.id, v.at])
  if (rows.length < 2) return null
  const pick = (val: string, set: (x: string) => void, other: string, label: string) => (
    <select className="nl-ss-sel" value={val} onChange={(e) => set(e.target.value)} aria-label={label}>
      <option value="">{label}</option>
      {rows.filter((r) => r.id !== other).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
    </select>
  )
  const ok = res && !('error' in res) ? res : null
  const basis = ok?.basis === 'week' ? "by what each does for this week's matchup" : ok?.basis === 'points' ? 'by fantasy points' : 'by overall value'
  return (
    <div className="nl-act nl-ss">
      <div className="nl-acth">Start/Sit <span className="nl-dim">· any two of yours</span></div>
      <div className="nl-ss-pick">
        {pick(a, setA, b, 'First player')}
        <span className="nl-dim">or</span>
        {pick(b, setB, a, 'Second player')}
        <select className="nl-ss-sel" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Day">
          {days.map((d) => <option key={d} value={d}>{d === v.today ? 'Today' : dateWord(d)}</option>)}
        </select>
      </div>
      {res && 'error' in res && <div className="nl-dim">{res.error}</div>}
      {ok && (
        <div className="nl-ss-out">
          <div className="nl-ss-head">{ok.pick && <><span className={`nl-ss-sure ${ok.sureness.replace(' ', '-')}`}>{ok.sureness}</span> </>}<b>{ok.headline}</b></div>
          <ul className="nl-ss-why">
            {ok.reasons.map((r, i) => <li key={i}>{r}</li>)}
            {ok.flip && <li className="nl-amber">{ok.flip}</li>}
          </ul>
          <div className="nl-dim">Judged {basis}{ok.lock ? ` · first lock ${time(ok.lock)}` : ''}</div>
        </div>
      )}
    </div>
  )
}

/**
 * Tomorrow's lineup as set, a day ahead: Yahoo keeps a lineup for each day, and one left as today's can start players
 * whose teams do not play while bench players who do sit (2026-10-20: Harden, Murray and Allen started a Wednesday
 * their teams were off, Wilson, Powell and Turner on the bench). Shown whenever tomorrow's needs a change; a quiet
 * "right" only once tonight has nothing left to set.
 */
function Tomorrow({ v }: { v: SeasonView }) {
  const t = v.tomorrow
  if (!t) return null
  const name = (id: string | null) => (id ? v.players[id]?.name ?? id : '')
  const tonightLeft = (v.lineup?.rows ?? []).some((r) => r.game && !r.game.started)
  if (!t.moves.length) return tonightLeft ? null : <div className="nl-act ok nl-tomorrow"><div className="nl-acth">Tomorrow's lineup is right <span className="nl-dim">· {dateWord(t.date)}, {t.playing} of yours play</span></div></div>
  const lost = t.lostStarts
  return (
    <div className="nl-act fix nl-tomorrow">
      <div className="nl-acth">Tomorrow, {dateWord(t.date)}: {t.moves.length} change{t.moves.length === 1 ? '' : 's'} to the lineup as set{lost ? <span className="nl-cost"> · {lost} start{lost === 1 ? '' : 's'} lost otherwise</span> : null}</div>
      <ul className="nl-moves">
        {t.moves.map((m) => (
          <li key={m.start}><MoveLine m={m} name={name} /><span className="nl-why">{m.why}{m.by ? ` · his game tips ${time(m.by)}` : ''}</span><MoveWhy e={m.effect} /></li>
        ))}
      </ul>
      <div className="nl-acts nl-dim">Yahoo keeps a lineup for each day: set tomorrow's in Yahoo (pick the date) any time before each tip.</div>
    </div>
  )
}

// ── Up or down, and by how much ──

type Box = NonNullable<NonNullable<SeasonView['lineup']>['rows'][number]['tonight']>
type CatKey = 'fg' | 'ft' | 'tpm' | 'pts' | 'reb' | 'ast' | 'stl' | 'blk' | 'to'
/** What a full shade takes in each counting category, a game's worth or so. */
const UNIT: Record<string, number> = { tpm: 1.5, pts: 6, reb: 3, ast: 3, stl: 1, blk: 1, to: 1.5 }
const clamp1 = (x: number) => Math.max(-1, Math.min(1, x))
/**
 * How far a line runs from what it is measured against: −1 well short, 1 well past; 0 for about the same. A
 * percentage on a handful of attempts says little, so it is shaded less. Turnovers: fewer is better.
 */
function heat(cat: CatKey, a: Box, p: Box): number {
  if (cat === 'fg' || cat === 'ft') {
    const m = cat === 'fg' ? 'fgm' : 'ftm', at = cat === 'fg' ? 'fga' : 'fta'
    if (!a[at] || !p[at]) return 0
    const d = a[m] / a[at] - p[m] / p[at]
    return clamp1((d / 0.12) * Math.min(1, a[at] / Math.max(1, p[at])))
  }
  const x = (a[cat] - p[cat]) / Math.max(UNIT[cat], p[cat] * 0.5)
  return clamp1(cat === 'to' ? -x : x)
}
/** A shade for a cell: green up, red down, deeper the further; nothing for about the same. */
const shade = (x: number) => (Math.abs(x) < 0.15 ? undefined : { background: `color-mix(in srgb, var(${x > 0 ? '--green' : '--red'}) ${Math.round(8 + Math.abs(x) * 26)}%, transparent)` })
const scaleBox = (b: Box, f: number): Box => Object.fromEntries(Object.entries(b).map(([k, x]) => [k, (x as number) * f])) as unknown as Box
const sumBox = (bs: Box[]): Box => bs.reduce((a, b) => Object.fromEntries(Object.keys(a).map((k) => [k, (a as any)[k] + (b as any)[k]])) as Box, { fgm: 0, fga: 0, ftm: 0, fta: 0, tpm: 0, pts: 0, reb: 0, ast: 0, stl: 0, blk: 0, to: 0 } as Box)

/** Today's columns, in Yahoo's order: makes and attempts beside each percentage, then the counting categories. */
const TCOLS: { key: string; label: string; cat: CatKey | null; cell: (b: Box, real: boolean) => string }[] = [
  { key: 'fgma', label: 'FGM/A', cat: null, cell: (b, real) => (real ? `${b.fgm}/${b.fga}` : `${b.fgm.toFixed(1)}/${b.fga.toFixed(1)}`) },
  { key: 'fg', label: 'FG%', cat: 'fg', cell: (b) => rate(b.fgm, b.fga) },
  { key: 'ftma', label: 'FTM/A', cat: null, cell: (b, real) => (real ? `${b.ftm}/${b.fta}` : `${b.ftm.toFixed(1)}/${b.fta.toFixed(1)}`) },
  { key: 'ft', label: 'FT%', cat: 'ft', cell: (b) => rate(b.ftm, b.fta) },
  { key: 'tpm', label: '3PTM', cat: 'tpm', cell: (b, real) => one(b.tpm, real) },
  { key: 'pts', label: 'PTS', cat: 'pts', cell: (b) => Math.round(b.pts).toString() },
  { key: 'reb', label: 'REB', cat: 'reb', cell: (b, real) => one(b.reb, real) },
  { key: 'ast', label: 'AST', cat: 'ast', cell: (b, real) => one(b.ast, real) },
  { key: 'stl', label: 'ST', cat: 'stl', cell: (b, real) => one(b.stl, real) },
  { key: 'blk', label: 'BLK', cat: 'blk', cell: (b, real) => one(b.blk, real) },
  { key: 'to', label: 'TO', cat: 'to', cell: (b, real) => one(b.to, real) },
]
const one = (x: number, whole: boolean) => (whole ? Math.round(x).toString() : x.toFixed(1))
const rate = (m: number, a: number) => (a > 0 ? (m / a).toFixed(3).replace(/^0/, '') : '—')
/** Fantasy points from a line at a points league's weights. */
const fpOf = (b: Box, w: NonNullable<SeasonView['league']['points']>) =>
  (w.pts ?? 0) * b.pts + (w.reb ?? 0) * b.reb + (w.ast ?? 0) * b.ast + (w.stl ?? 0) * b.stl + (w.blk ?? 0) * b.blk + (w.to ?? 0) * b.to + (w.tpm ?? 0) * b.tpm
const fpHeat = (a: number, p: number) => clamp1((a - p) / Math.max(8, p * 0.4))
const isZero = (b: Box, c: { key: string; cat: CatKey | null }) => c.cat && c.cat !== 'fg' && c.cat !== 'ft' ? (b as any)[c.cat] === 0 : c.key === 'fgma' ? b.fga === 0 : c.key === 'ftma' ? b.fta === 0 : false

type TodayRow = NonNullable<SeasonView['lineup']>['rows'][number]
const GAME_MS = 2.4 * 3_600_000
/** Where a row stands tonight: a game going, one finished, one to come, or none. */
const stateOf = (r: TodayRow) => (!r.game ? 'none' : !r.game.started ? 'upcoming' : r.game.final ? 'final' : 'live')
/**
 * His projection, as much of it as the game has had time for: the whole of it once final; part way through a live
 * game, the share of a game's length since tip (Yahoo sends no clock, so this is an estimate).
 */
function paceOf(r: TodayRow, now: number): Box | null {
  if (!r.tonight) return null
  return scaleBox(r.tonight, playedShare(r, now))
}
/** The share of his game played so far: all of it once final; otherwise time since tip over a game's length. */
const playedShare = (r: TodayRow, now: number) => (stateOf(r) === 'final' ? 1
  : r.game?.played != null ? Math.max(0.05, r.game.played)
  : Math.max(0.1, Math.min(1, (now - (r.game?.tip ? Date.parse(r.game.tip) : now)) / GAME_MS)))
/** Early in a game a steal or two swings the pace a long way, so the shade deepens as the game goes on. */
const sure = (r: TodayRow, now: number) => 0.35 + 0.65 * playedShare(r, now)
const ACTIVE_SLOT = (slot: string | null) => !!slot && !['BN', 'IL', 'IL+'].includes(slot)

/**
 * A group of today's roster: slot, player and tag, the game (or the next one), his line by category, games left in
 * the week. A game going or done shows what he has done, one number a cell, shaded by how far it runs from his
 * projection (green up, red down, deeper the further); a game to come shows the projection, in italics. A game in
 * progress tints the row; a player with no game is dimmed. The group playing tonight ends with what my starters have
 * done so far (2026-10-20: the projection under each live number read as a second number, and too faint to read).
 */
function RosterGroup({ title, rows, preseason, points, total }: { title: string; rows: TodayRow[]; preseason?: boolean; points: SeasonView['league']['points']; total?: boolean }) {
  if (!rows.length) return null
  const tonight = rows.some((r) => r.game)
  const now = Date.now()
  const counted = rows.filter((r) => r.live && r.game?.started && ACTIVE_SLOT(r.slot))
  const tot = counted.length ? sumBox(counted.map((r) => r.live!)) : null
  const totPace = counted.length ? sumBox(counted.map((r) => paceOf(r, now) ?? r.live!)) : null
  return (
    <>
      <div className="nl-subh nl-grouph">{title} <span className="nl-dim">· {rows.length}</span></div>
      <div className="nl-scroll">
        <table className="nl-table nl-today">
          <colgroup>
            <col className="nl-c-slot" /><col className="nl-c-player" /><col className="nl-c-game" />
            {points && <col className="nl-c-fp" />}
            {TCOLS.map((c) => <col key={c.key} className={c.cat ? 'nl-c-cat' : 'nl-c-ma'} />)}
            <col className="nl-c-wk" />
          </colgroup>
          <thead>
            <tr>
              <th className="l nl-slotc">Slot</th>
              <th className="l nl-playerh">Player</th>
              <th className="l">{tonight ? 'Tonight' : 'Next game'}</th>
              {points && <th className="nl-catc nl-fpc" title="Fantasy points at this league's scoring">FP</th>}
              {TCOLS.map((c) => <th key={c.key} className="nl-catc">{c.label}</th>)}
              <th className="nl-wkc" title={preseason ? 'Games his team plays in week 1' : 'Games his team has left in this matchup week, today included'}>Games<div className="nl-thsub">{preseason ? 'in wk 1' : 'left in wk'}</div></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const st = stateOf(r)
              const real = (st === 'live' || st === 'final') && r.live ? r.live : null
              const pace = real ? paceOf(r, now) : null
              const line = real ?? r.tonight
              return (
                <tr key={r.id} className={`nl-r-${st}${ACTIVE_SLOT(r.slot) ? '' : ' nl-r-bench'}`}>
                  <td className="l nl-slotc">{r.slot ?? '—'}</td>
                  <td className="l nl-playerc"><span className="nl-slot-m">{r.slot ?? '—'}</span>{r.name} <span className="nl-dim nl-pos">{r.positions.join('/')}</span> <Rank id={r.id} />{r.status !== 'healthy' && <> <InjuryTag r={r} /></>}</td>
                  <td className="l nl-gamec">{r.game
                    ? <>{r.game.home ? 'v' : '@'} {r.game.vs} · <GameState r={r} /></>
                    : r.next ? <span className="nl-dim">{dateWord(r.next.date)} {r.next.home ? 'v' : '@'} {r.next.vs} · proj</span> : '—'}</td>
                  {points && (
                    <td className={`nl-catc nl-fpc${real ? '' : ' nl-projv'}`} style={real && pace ? shade(fpHeat(fpOf(real, points), fpOf(pace, points)) * sure(r, now)) : undefined}>
                      {line ? (real ? <b>{fpOf(real, points).toFixed(1)}</b> : fpOf(line, points).toFixed(1)) : ''}
                    </td>
                  )}
                  {TCOLS.map((c) => (
                    <td key={c.key} className={`nl-catc${real ? (isZero(real, c) ? ' nl-zero' : '') : ' nl-projv'}`} style={real && pace && c.cat ? shade(heat(c.cat, real, pace) * sure(r, now)) : undefined}>
                      {line ? c.cell(line, !!real) : ''}
                    </td>
                  ))}
                  <td className="nl-wkc">{r.weekGames ?? ''}</td>
                </tr>
              )
            })}
            {total && tot && totPace && (
              <tr className="nl-total">
                <td className="nl-slotc" /><td className="l nl-playerc">Tonight so far · {counted.length} starter{counted.length === 1 ? '' : 's'}</td><td className="nl-gamec" />
                {points && <td className="nl-catc nl-fpc" style={shade(fpHeat(fpOf(tot, points), fpOf(totPace, points)))}><b>{fpOf(tot, points).toFixed(1)}</b></td>}
                {TCOLS.map((c) => <td key={c.key} className="nl-catc" style={c.cat ? shade(heat(c.cat, tot, totPace)) : undefined}>{c.cell(tot, true)}</td>)}
                <td />
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  )
}

/**
 * Where his game stands, as Yahoo's matchup page has it: "Final (W) 106–100" in italics once over; the period and
 * clock with the score while on ("Q2 4:12 · 55–48", his team first); the tip time before. Without the scoreboard,
 * "live" or "final" from the tip time.
 */
function GameState({ r }: { r: TodayRow }) {
  const g = r.game!
  const st = stateOf(r)
  const score = g.score ? `${g.score.us}–${g.score.them}` : ''
  if (st === 'final') return <i className="nl-final">{g.status ?? 'Final'}{g.won != null ? ` (${g.won ? 'W' : 'L'})` : ''}{score ? ` ${score}` : ''}</i>
  if (st === 'live') return <><b className="nl-live">{g.status ?? 'live'}</b>{score && <span className={g.score!.us > g.score!.them ? 'nl-up' : g.score!.us < g.score!.them ? 'nl-down' : ''}> · {score}</span>}</>
  return <span className="nl-dim">{time(g.tip)} · proj</span>
}

// ── Week ──

const STATE_WORD: Record<CatRace['state'], string> = { safe: 'safe', leaning: 'leaning yours', swing: 'in play', behind: 'leaning theirs', lost: 'gone', done: 'decided' }

function fmt(cat: Cat, x: number) {
  return cat === 'fg' || cat === 'ft' ? x.toFixed(3).replace(/^0/, '') : Math.round(x).toString()
}

type WBox = SeasonView['week'] extends infer W ? W extends { players: { box: infer B }[] } ? B : never : never
const emptyBoxUI = (): WBox => ({ fgm: 0, fga: 0, ftm: 0, fta: 0, tpm: 0, pts: 0, reb: 0, ast: 0, stl: 0, blk: 0, to: 0 }) as WBox
const addBoxUI = (a: WBox, b: WBox): WBox => Object.fromEntries(Object.keys(a).map((k) => [k, (a as any)[k] + (b as any)[k]])) as WBox
/** Yahoo's column order: MPG, FGM/A, FG%, FTM/A, FT%, 3PTM, PTS, REB, AST, ST, BLK, TO. */
const num = (x: number) => (x >= 10 ? Math.round(x).toString() : x.toFixed(1))
const YCOLS: { key: string; label: string; cat: Cat | null; dim?: boolean; cell: (b: WBox) => string }[] = [
  { key: 'fgma', label: 'FGM/A', cat: null, dim: true, cell: (b) => `${num(b.fgm)}/${num(b.fga)}` },
  { key: 'fg', label: 'FG%', cat: 'fg', cell: (b) => boxCell(b, 'fg') },
  { key: 'ftma', label: 'FTM/A', cat: null, dim: true, cell: (b) => `${num(b.ftm)}/${num(b.fta)}` },
  { key: 'ft', label: 'FT%', cat: 'ft', cell: (b) => boxCell(b, 'ft') },
  { key: 'tpm', label: '3PTM', cat: 'tpm', cell: (b) => boxCell(b, 'tpm') },
  { key: 'pts', label: 'PTS', cat: 'pts', cell: (b) => boxCell(b, 'pts') },
  { key: 'reb', label: 'REB', cat: 'reb', cell: (b) => boxCell(b, 'reb') },
  { key: 'ast', label: 'AST', cat: 'ast', cell: (b) => boxCell(b, 'ast') },
  { key: 'stl', label: 'ST', cat: 'stl', cell: (b) => boxCell(b, 'stl') },
  { key: 'blk', label: 'BLK', cat: 'blk', cell: (b) => boxCell(b, 'blk') },
  { key: 'to', label: 'TO', cat: 'to', cell: (b) => boxCell(b, 'to') },
]

/** A week's box in one category: the percentages as made over attempted, the rest rounded. */
function boxCell(b: WBox, c: Cat): string {
  if (c === 'fg') return b.fga ? (b.fgm / b.fga).toFixed(3).replace(/^0/, '') : '—'
  if (c === 'ft') return b.fta ? (b.ftm / b.fta).toFixed(3).replace(/^0/, '') : '—'
  const x = (b as any)[c] as number
  return x >= 10 ? Math.round(x).toString() : x.toFixed(1)
}

/**
 * The week's remaining days as lineup spots: each day a bar of the league's starting spots, filled where one of my
 * players has a game and a spot, empty where nobody of mine plays. Empty spots are where an added player's game counts,
 * so the headline names the best days for that; the opponent's starters sit beside for the race in games played.
 */
function DaysLeft({ w, today }: { w: NonNullable<SeasonView['week']>; today: string }) {
  const seats = Math.max(1, ...w.days.map((d) => d.mine + d.open))
  // An add counts from tomorrow, so today is never one of the best days to add (2026-10-20: it named Tuesday at 9pm).
  const best = [...w.days].filter((d) => d.date > today && d.open >= 2).sort((a, b) => b.open - a.open).slice(0, 3).sort((a, b) => a.date.localeCompare(b.date))
  const gap = Math.round(w.startsLeft.mine - w.startsLeft.theirs)
  return (
    <>
      <p className="nl-line">
        You start <b>{Math.round(w.startsLeft.mine)}</b> games the rest of this week, {w.opponent?.name ?? 'your opponent'} <b>{Math.round(w.startsLeft.theirs)}</b>
        {gap < 0 ? ` (${-gap} fewer).` : gap > 0 ? ` (${gap} more).` : '.'}{' '}
        {best.length
          ? <>Best days to add a player: <b>{best.map((d) => day(d.date)).join(', ')}</b>, the days with the most empty spots.</>
          : w.days.some((d) => d.date > today) ? 'Your spots are nearly full every day left: an added player would mostly sit.' : 'No days left this week to add a player for.'}
      </p>
      <div className="nl-dl">
        {w.days.map((d) => (
          <div key={d.date} className="nl-dlrow">
            <span className="nl-dlday">{day(d.date)}</span>
            <span className="nl-dlbar" aria-label={`${d.mine} of ${seats} spots filled`}>
              {Array.from({ length: seats }, (_, i) => <i key={i} className={i < d.mine ? 'on' : ''} />)}
            </span>
            <span className="nl-dlnum"><b>{d.mine}</b>/{seats}</span>
            <span className="nl-dlnote">
              {d.open > 0 ? <span className={d.open >= 2 ? 'nl-dlopen' : ''}>{d.open} empty</span> : <span className="nl-dim">full</span>}
              {d.idle > 0 && <span className="nl-dim"> · {d.idle} of yours sit{d.idle === 1 ? 's' : ''} (no spot)</span>}
            </span>
            <span className={`nl-dlopp${d.theirs > d.mine ? ' ahead' : ''}`}>them {d.theirs}</span>
          </div>
        ))}
      </div>
      <p className="nl-note">Filled: your players with a game that day and a lineup spot. Empty: spots nobody of yours plays in — a player added who plays that day fills one, and his stats count.</p>
    </>
  )
}

type SoFarRow = NonNullable<NonNullable<SeasonView['week']>['soFar']>['mine'][number]
type WeekRow = { id: string; name: string; gp: number | null; gs: number; mpg: number | null; box: Box; proj: Box | null; bench: Box | null }

/** A side's so-far rows, kept to one day when one is picked: what counted, its projection, what sat on the bench. */
function soFarRows(rows: SoFarRow[], day: string): WeekRow[] {
  return rows.map((r) => {
    const ds = r.days.filter((d) => day === 'all' || d.date === day)
    const on = ds.filter((d) => d.active), off = ds.filter((d) => !d.active)
    return { id: r.id, name: r.name, gp: ds.length, gs: on.length, mpg: null, box: sumBox(on.map((d) => d.box)), proj: sumBox(on.map((d) => d.proj)), bench: off.length ? sumBox(off.map((d) => d.box)) : null }
  }).filter((r) => r.gp > 0).sort((a, b) => b.gs - a.gs || b.box.pts - a.box.pts)
}

/** Two lines side by side, category by category: who leads (green for the leader's cell, red for the other) and by how much. */
function vsHeat(cat: CatKey, a: Box, b: Box): number {
  if (cat === 'fg' || cat === 'ft') {
    const m = cat === 'fg' ? 'fgm' : 'ftm', at = cat === 'fg' ? 'fga' : 'fta'
    if (!a[at] || !b[at]) return 0
    return clamp1((a[m] / a[at] - b[m] / b[at]) / 0.06)
  }
  const x = (a[cat] - b[cat]) / Math.max(UNIT[cat] * 2, ((a[cat] + b[cat]) / 2) * 0.35)
  return clamp1(cat === 'to' ? -x : x)
}
const benchWords = (b: Box) => [b.pts ? `${Math.round(b.pts)} pts` : '', b.reb ? `${Math.round(b.reb)} reb` : '', b.ast ? `${Math.round(b.ast)} ast` : '', b.tpm ? `${Math.round(b.tpm)} 3s` : '', b.stl ? `${Math.round(b.stl)} stl` : '', b.blk ? `${Math.round(b.blk)} blk` : ''].filter(Boolean).join(', ')

/**
 * The week's players three ways: so far (what counted, game by game in active spots, each cell shaded by how far it
 * ran from his projection for those games, and the two sides' totals shaded against each other), the rest of the week
 * (expected starts and what they produce), or the whole week (both). The so-far totals are the tiles' "so far"
 * (2026-10-20: once games had started the table was still projections, and nothing showed who made up the tiles).
 */
function WeekPlayers({ v, w, side, setSide, mode, setMode, dayPick, setDayPick, swingCats, fpw }: {
  v: SeasonView; w: NonNullable<SeasonView['week']>; side: 'mine' | 'theirs'; setSide: (s: 'mine' | 'theirs') => void
  mode: 'sofar' | 'rest' | 'whole'; setMode: (m: 'sofar' | 'rest' | 'whole') => void; dayPick: string; setDayPick: (d: string) => void
  swingCats: Set<Cat>; fpw: SeasonView['league']['points']
}) {
  const sf = w.soFar
  const m = mode === 'sofar' && !sf ? 'rest' : mode
  const restOf = (rs: NonNullable<SeasonView['week']>['players']): WeekRow[] => rs.map((p) => ({ id: p.id, name: p.name, gp: null, gs: p.starts, mpg: p.mpg, box: p.box as Box, proj: null, bench: null }))
  const restRows = restOf(side === 'theirs' ? w.oppPlayers : w.players)
  const soRows = sf ? soFarRows(side === 'theirs' ? sf.theirs : sf.mine, m === 'whole' ? 'all' : dayPick) : []
  let rows: WeekRow[]
  if (m === 'sofar') rows = soRows
  else if (m === 'rest') rows = restRows
  else {
    const byId = new Map<string, WeekRow>()
    for (const r of soRows) byId.set(r.id, { ...r, proj: null })
    for (const r of restRows) {
      const o = byId.get(r.id)
      byId.set(r.id, o ? { ...o, gs: o.gs + r.gs, mpg: r.mpg, box: sumBox([o.box, r.box]) } : r)
    }
    rows = [...byId.values()].sort((a, b) => b.gs - a.gs)
  }
  const usDay = (rs: SoFarRow[]) => sumBox(soFarRows(rs, dayPick).map((r) => r.box))
  const us = sf ? usDay(sf.mine) : null, them = sf ? usDay(sf.theirs) : null
  const cats = !fpw
  const cols = YCOLS
  const real = m === 'sofar'
  const total = sumBox(rows.map((r) => r.box))
  return (
    <>
      <div className="nl-weekbar">
        <div className="nl-sidepick" role="tablist" aria-label="What the table shows">
          {sf && <button role="tab" aria-selected={m === 'sofar'} className={m === 'sofar' ? 'on' : ''} onClick={() => setMode('sofar')}>So far</button>}
          <button role="tab" aria-selected={m === 'rest'} className={m === 'rest' ? 'on' : ''} onClick={() => setMode('rest')}>Rest of week</button>
          {sf && <button role="tab" aria-selected={m === 'whole'} className={m === 'whole' ? 'on' : ''} onClick={() => setMode('whole')}>Whole week</button>}
        </div>
        {w.oppPlayers.length > 0 && (
          <div className="nl-sidepick" role="tablist" aria-label="Whose players">
            <button role="tab" aria-selected={side === 'mine'} className={side === 'mine' ? 'on' : ''} onClick={() => setSide('mine')}>Yours</button>
            <button role="tab" aria-selected={side === 'theirs'} className={side === 'theirs' ? 'on' : ''} onClick={() => setSide('theirs')}>{w.opponent?.name ?? 'Opponent'}</button>
          </div>
        )}
      </div>
      {m === 'sofar' && sf && sf.days.length > 1 && (
        <div className="nl-daychips" role="tablist" aria-label="Which day">
          {['all', ...sf.days].map((d) => <button key={d} role="tab" aria-selected={dayPick === d} className={dayPick === d ? 'on' : ''} onClick={() => setDayPick(d)}>{d === 'all' ? 'All days' : day(d)}</button>)}
        </div>
      )}
      <div className="nl-scroll">
        <table className="nl-table nl-wkp">
          <thead><tr>
            <th className="l">Player</th>
            {m === 'sofar'
              ? <><th title="Games played">GP</th><th title="Games in an active spot: the ones that counted">GS</th></>
              : <><th title={m === 'rest' ? 'Expected starts from here: his games with a lineup spot, less his chance of sitting hurt' : 'Games that counted plus expected starts from here'}>Starts</th><th title="Projected minutes a game">MPG</th></>}
            {fpw && <th title="Fantasy points at this league's scoring">FP</th>}
            {cols.map((c) => <th key={c.key} className={cats && !real && c.cat && swingCats.has(c.cat) ? 'nl-inplay' : c.dim ? 'nl-dimh' : ''} title={cats && !real && c.cat && swingCats.has(c.cat) ? 'In play this week' : undefined}>{c.label}</th>)}
          </tr></thead>
          <tbody>
            {!rows.length && <tr><td className="l nl-dim" colSpan={cols.length + 4}>{m === 'sofar' ? 'Nobody has played on this day.' : 'No games left this week.'}</td></tr>}
            {rows.map((p) => (
              <Fragment key={p.id}>
                <tr className={m === 'sofar' && p.gs === 0 ? 'nl-r-benchonly' : p.gs < 0.5 && m !== 'sofar' ? 'nl-idle' : ''}>
                  <td className="l">{p.name} <Rank id={p.id} /></td>
                  {m === 'sofar' ? <><td>{p.gp}</td><td>{p.gs}</td></> : <><td>{p.gs.toFixed(1)}</td><td>{p.mpg != null ? p.mpg.toFixed(0) : '—'}</td></>}
                  {fpw && <td style={real && p.proj && p.gs ? shade(fpHeat(fpOf(p.box, fpw), fpOf(p.proj, fpw))) : undefined}>{real && !p.gs ? '—' : <b>{real ? fpOf(p.box, fpw).toFixed(1) : fpOf(p.box, fpw).toFixed(0)}</b>}</td>}
                  {cols.map((c) => (
                    <td key={c.key} className={`${cats && c.cat && swingCats.has(c.cat) && !real ? 'nl-inplay' : c.dim ? 'nl-dim' : ''}${real && p.gs && isZero(p.box, { key: c.key, cat: c.cat as CatKey | null }) ? ' nl-zero' : ''}`}
                      style={real && p.proj && p.gs && c.cat ? shade(heat(c.cat as CatKey, p.box, p.proj)) : undefined}>
                      {real && !p.gs ? '—' : real ? realCell(c.key, p.box) : c.cell(p.box)}
                    </td>
                  ))}
                </tr>
                {m === 'sofar' && p.bench && benchWords(p.bench) && (
                  <tr className="nl-r-benchnote"><td className="l" colSpan={cols.length + 3 + (fpw ? 1 : 0)}>On the bench {(p.gp ?? 0) - p.gs === 1 ? 'for 1 game' : `for ${(p.gp ?? 0) - p.gs} games`}: {benchWords(p.bench)}{fpw ? ` (${fpOf(p.bench, fpw).toFixed(1)} FP)` : ''} — did not count</td></tr>
                )}
              </Fragment>
            ))}
            {m === 'sofar' && us && them
              ? (['mine', 'theirs'] as const).map((who) => {
                  const a = who === 'mine' ? us : them, b = who === 'mine' ? them : us
                  return (
                    <tr key={who} className={`nl-total${who === side ? '' : ' nl-total-other'}`}>
                      <td className="l">{who === 'mine' ? 'You' : (w.opponent?.name ?? 'Them')} · counted</td><td /><td />
                      {fpw && <td style={shade(fpHeat(fpOf(a, fpw), fpOf(b, fpw)))}><b>{fpOf(a, fpw).toFixed(1)}</b></td>}
                      {cols.map((c) => <td key={c.key} style={c.cat ? shade(vsHeat(c.cat as CatKey, a, b)) : undefined}>{realCell(c.key, a)}</td>)}
                    </tr>
                  )
                })
              : rows.length > 0 && (
                <tr className="nl-total"><td className="l">{side === 'mine' ? 'Your week' : 'Their week'}</td><td>{rows.reduce((a, p) => a + p.gs, 0).toFixed(0)}</td><td />
                  {fpw && <td><b>{fpOf(total, fpw).toFixed(0)}</b></td>}
                  {cols.map((c) => <td key={c.key} className={cats && c.cat && swingCats.has(c.cat) ? 'nl-inplay' : c.dim ? 'nl-dim' : ''}>{c.cell(total)}</td>)}</tr>
              )}
          </tbody>
        </table>
      </div>
      <p className="nl-note">
        {m === 'sofar'
          ? <>What counted: each player's games in an active spot, from Yahoo's lineups day by day; games on the bench are listed under him and did not count. Each cell is shaded green where he ran ahead of his projection for those games and red where he fell short, deeper the further. The last two lines are the two sides' totals, each category shaded for whoever leads and by how much{cats ? '; they are the tiles\u2019 "so far"' : ''}.</>
          : m === 'rest'
            ? <>Expected starts from here times his line, seated night by night{fpw ? '; FP is that at this league\u2019s scoring, the sum of which plus the points so far is the projected week above' : ''}.{cats && <> Highlighted columns are this week's categories in play (35–65%): the players strongest in them are the ones not to bench, and what a stream should bring.</>}</>
            : <>What counted so far plus what is expected from here: the whole week, player by player.</>}
      </p>
    </>
  )
}

/** A real week's cell: whole counts and made/attempted, the percentages to three places. */
function realCell(key: string, b: Box): string {
  if (key === 'fgma') return `${Math.round(b.fgm)}/${Math.round(b.fga)}`
  if (key === 'ftma') return `${Math.round(b.ftm)}/${Math.round(b.fta)}`
  if (key === 'fg') return rate(b.fgm, b.fga)
  if (key === 'ft') return rate(b.ftm, b.fta)
  return Math.round((b as any)[key]).toString()
}

function Week({ v }: { v: SeasonView }) {
  const w = v.week
  // Whose players the table shows: mine by default, the opponent's on a tap (one table, not two).
  const [side, setSide] = useState<'mine' | 'theirs'>('mine')
  // What the table shows: what has counted so far (once anyone has played), what is still to come, or both.
  const [mode, setMode] = useState<'sofar' | 'rest' | 'whole'>(() => (v.week?.soFar ? 'sofar' : 'rest'))
  const [dayPick, setDayPick] = useState<string>('all')
  if (!w) return <div className="ckempty">No matchup this week.</div>
  const rows = side === 'theirs' && w.oppPlayers.length ? w.oppPlayers : w.players
  // A points league's weights: the table leads with each player's fantasy points (it showed only for categories).
  const fpw = v.league.scoring === 'points' ? v.league.points : null
  const swing = w.odds?.races.filter((r) => r.state === 'swing').map((r) => LABEL[r.cat]) ?? []
  const swingCats = new Set<Cat>(w.odds?.races.filter((r) => r.state === 'swing').map((r) => r.cat) ?? [])
  return (
    <>
      <div className="nl-score">
        <div>
          <div className="nl-vs">Week {w.week}{w.playoffs ? ' · playoffs' : ''} · vs {w.opponent?.name ?? '—'}</div>
          {w.odds && (
            <div className="nl-big">{w.score.mine ?? 0}–{w.score.theirs ?? 0}
              <span className="nl-sub"> now · {w.odds.expected.toFixed(1)} of 9 categories expected this week · {pct(w.odds.win)} chance to win the matchup</span></div>
          )}
          {w.points && (
            <div className="nl-big">{w.points.mineNow.toFixed(0)}–{w.points.theirsNow.toFixed(0)}
              <span className="nl-sub"> now · {w.points.mine.toFixed(0)}–{w.points.theirs.toFixed(0)} projected · win {pct(w.points.win)}</span></div>
          )}
        </div>
      </div>
      {w.odds && (() => {
        const by = (st: string[]) => w.odds!.races.filter((r) => st.includes(r.state)).map((r) => LABEL[r.cat])
        const fav = by(['safe', 'leaning']), against = by(['behind', 'lost']), play = by(['swing'])
        return (
          <p className="nl-preview">
            {fav.length > 0 && <>Favored in <b>{fav.join(', ')}</b>. </>}
            {against.length > 0 && <>Behind in <b>{against.join(', ')}</b>. </>}
            {play.length > 0 ? <>In play: <b className="nl-amber">{play.join(', ')}</b> — that is where a start or a stream decides the week.</> : 'Nothing is close: the week is mostly decided by who plays.'}
          </p>
        )
      })()}
      <p className="nl-line">
        {w.startsLeft.mine.toFixed(0)} starts left for you, {w.startsLeft.theirs.toFixed(0)} for them.
        {w.idleGames >= 1 && ` ${w.idleGames.toFixed(0)} of your players' games fall on days with no seat for them.`}
        {swing.length > 0 && ` In play: ${swing.join(', ')}.`}
      </p>
      {w.odds && <div className="nl-subh">Each category, you vs {w.opponent?.name ?? 'them'}: so far · your chance to win it · where it ends (projected)</div>}
      {w.odds && (
        <div className="nl-cats">
          {w.odds.races.map((r) => (
            <div key={r.cat} className={`nl-cat ${r.state}`} title={STATE_WORD[r.state]}>
              <div className="nl-catk">{LABEL[r.cat]}</div>
              <div className="nl-catv" title="The week so far: you vs them">{fmt(r.cat, r.mineNow)}<span> vs {fmt(r.cat, r.theirsNow)}</span></div>
              <div className="nl-catp">{pct(r.win + r.tie / 2)}</div>
              <div className="nl-catf" title="Where the week is projected to end: you vs them">ends {fmt(r.cat, r.mine)} vs {fmt(r.cat, r.theirs)}</div>
            </div>
          ))}
        </div>
      )}
      {w.players.length > 0 && (
        <Section title="Players this week" hint={mode === 'sofar' ? 'what has counted, player by player' : mode === 'rest' ? 'expected starts from here and what they produce' : 'what has counted plus what is expected from here'}>
          <WeekPlayers v={v} w={w} side={side} setSide={setSide} mode={mode} setMode={setMode} dayPick={dayPick} setDayPick={setDayPick} swingCats={swingCats} fpw={fpw} />
        </Section>
      )}
      <Section title="Days left" hint="your lineup spots, day by day">
        <DaysLeft w={w} today={v.today} />
      </Section>
      {w.odds
        ? <p className="nl-note">Each category is the week so far plus what both lineups are expected to do from here, seated day by day. A race at 35–65% is in play: that is where a stream helps.</p>
        : <p className="nl-note">The projected week is the points so far plus what both lineups are expected to score from here, seated day by day.</p>}
    </>
  )
}

// ── Adds ──

function Adds({ v, onChange }: { v: SeasonView; onChange: () => void }) {
  const b = v.budget
  const streams = v.pickups.filter((p) => p.kind === 'stream')
  const ups = v.pickups.filter((p) => p.kind === 'upgrade')
  const stashes = v.pickups.filter((p) => p.kind === 'stash')
  const cats = v.league.scoring === 'categories'
  return (
    <>
      {v.startsOn && <div className="nl-pre">The season starts {dateWord(v.startsOn)}. Season upgrades and stashes can be made now; streams appear once games begin.</div>}
      {b && (
        <div className="nl-budget">
          {b.week && <div><b>{Math.max(0, b.week.max - b.week.used)}</b> of {b.week.max} left this week</div>}
          {b.season && <div><b>{Math.max(0, b.season.max - b.season.used)}</b> of {b.season.max} left this season</div>}
          <div className="nl-dim">{b.note}</div>
          {v.addsOpen && <div className="nl-pre">This week's adds open at midnight: until then Yahoo still counts last week's. Every move below still works from then.</div>}
        </div>
      )}
      {cats && <PuntPicker v={v} onChange={onChange} />}
      <KeepPicker v={v} onChange={onChange} />
      <IlBack v={v} />
      <PendingClaims v={v} />
      <WeekCard v={v} />
      <NextWeekCard v={v} />
      <VerdictCard v={v} />
      <Risers v={v} />
      <details className="nl-alloptions">
        <summary>All options <span className="nl-dim">· the week's plan, every move scored, how sure each is</span></summary>
      {v.addPlan && v.addPlan.steps.length > 0 && (
        <Section title="This week's plan" hint={`${v.addPlan.left} add${v.addPlan.left === 1 ? '' : 's'} left${v.addPlan.reserve ? `, ${v.addPlan.reserve} kept for an injury` : ''}`}>
          <ol className="nl-plan">
            {v.addPlan.steps.map((st, i) => (
              <li key={i}><b>Add {st.add}</b>{st.drop && <>, drop {st.drop}</>} <span className="nl-dim">— {st.when}</span>
                <div className="nl-dim">{st.why}{st.season != null && <> · rest of season <SeasonWins w={st.season} /></>}{st.week && <> · <WeekWin before={st.week.before} after={st.week.after} prefix="this week " /></>}</div></li>
            ))}
          </ol>
        </Section>
      )}
      <Section title="For the rest of the season" hint="more matchups won over the weeks left, against each week’s real opponent; most first">
        {!ups.length && <div className="nl-none">Nobody on the wire beats your roster by enough to spend an add.</div>}
        {ups.map((p) => <PickupRow key={p.add} p={p} cats={cats} />)}
      </Section>
      {v.pairs?.length > 0 && (
        <Section title="Two moves together" hint="worth more than any one move by itself">
          {v.pairs.map((pr, i) => (
            <div key={i} className="nl-pick">
              <div className="nl-pickh"><span className="nl-kind upgrade">pair</span> <b>Rest of season: <SeasonWins w={pr.seasonWins} /></b> · <WeekWin before={pr.winBefore} after={pr.winAfter} prefix="this week: win " />{pr.confidence && <> · <Holds c={pr.confidence} /></>}</div>
              {pr.moves.map((m) => (
                <div key={m.add} className="nl-pickd">
                  <b>Add {m.name}</b>, drop {m.dropName} <span className="nl-dim">(<span className={effect(m.seasonWins, 0.03)}>{wins(m.seasonWins)}</span> alone{m.waiver ? ' · waivers' : ''})</span>
                </div>
              ))}
            </div>
          ))}
        </Section>
      )}
      {stashes.length > 0 && (
        <Section title="Injured stashes" hint="out now, worth an IL seat">
          {stashes.map((p) => <PickupRow key={p.add} p={p} cats={cats} />)}
        </Section>
      )}
      <Section title="Streams for this week" hint={b ? `${b.forStreams} to spend at your pace` : undefined}>
        {!streams.length && <div className="nl-none">{v.startsOn ? `No games until ${dateWord(v.startsOn)}: streams start then.` : 'No stream moves this week by enough to spend an add.'}</div>}
        {streams.map((p, i) => <PickupRow key={p.add} p={p} cats={cats} over={b ? i >= b.forStreams : false} />)}
      </Section>
      <p className="nl-note">Each move is re-scored under ten what-ifs: the players in it with their minutes up or down by about 15%, games played by about 10%, and form in each category by about 8%. "Holds" is how many of the ten it still helps in; the range is what it adds from a low case to a high one.</p>
      </details>
    </>
  )
}

/**
 * My waiver claims still pending, as Yahoo has them: who comes, who goes, the day. The moves below are planned as if
 * they clear (2026-10-27: "why can't the app read and understand claims I've put in?"). A claim that failed, with the
 * player who stays.
 */
function PendingClaims({ v }: { v: SeasonView }) {
  if (!v.pendingClaims.length && !v.claimsFailed.length) return null
  return (
    <div className="nl-ilback">
      {v.pendingClaims.length > 0 && (
        <div className="nl-ilrow">
          <div className="nl-vk">Claims pending</div>
          <ul className="nl-weeksteps">
            {v.pendingClaims.map((c) => (
              <li key={c.id}><b>Add {c.addName}</b>{c.dropName ? <>, drop {c.dropName}</> : ' into your open spot'}<span className="nl-dim"> · {c.from ? `processes ${dateWord(c.from)}, counts from then` : 'pending'}</span></li>
            ))}
          </ul>
          <div className="nl-dim">The moves below assume these clear.</div>
        </div>
      )}
      {v.claimsFailed.map((f) => (
        <div key={f.id} className="nl-ilrow ready"><div className="nl-vk">Claim failed</div><div>{f.addName} didn't come{f.dropName ? <>; {f.dropName} stays</> : ''}.</div></div>
      ))}
    </div>
  )
}

/**
 * Players on IL coming back, before any add: one no longer out has to come off IL first (Yahoo blocks adds while he
 * sits there), for the player named; the moves below already assume it. One still out but due back this week is
 * named, to keep a spot for (2026-10-23: Nesmith, questionable on IL, while Adds offered Bailey for Simons).
 */
function IlBack({ v }: { v: SeasonView }) {
  if (!v.ilBack.length) return null
  return (
    <div className="nl-ilback">
      {v.ilBack.map((r) => (
        <div key={r.id} className={`nl-ilrow${r.ready ? ' ready' : ''}`}>
          {r.ready
            ? <>
                <div className="nl-vk">First · off IL</div>
                <div className="nl-vh">{r.drop === r.id ? `Let ${r.name} go` : r.drop ? `Take ${r.name} off IL, drop ${r.dropName}` : `Take ${r.name} off IL`}</div>
                <div className="nl-dim">
                  Listed {r.status}: he cannot play from IL, and Yahoo blocks adds until he is off it.{' '}
                  {r.drop === r.id
                    ? 'Back, he adds nothing over your roster, so dropping him is the move.'
                    : <>Rest of season <span className={effect(r.seasonWins ?? 0, 0.03)}>{wins(r.seasonWins ?? 0)}</span>{r.drop ? ` over keeping ${r.dropName}` : ''}. The moves below assume it is done.</>}
                  {r.weekBefore != null && r.weekAfter != null && <>{' '}<WeekWin before={r.weekBefore} after={r.weekAfter} prefix="This week " />.</>}
                  {' '}If he is ruled out, he can stay on IL and none of this is needed.
                </div>
              </>
            : <div className="nl-dim"><b className="nl-amber">{r.name}</b> ({r.status}) is due back {dateWord(r.returns!)}: keep a spot in mind for him.</div>}
        </div>
      ))}
    </div>
  )
}

/**
 * Players you will not drop in this league, set here: no move, this week's or the season's, offers them as the drop
 * (2026-10-23: the week's plan dropped Caleb Wilson in Hoops and Herro in Public; "I won't drop them").
 */
function KeepPicker({ v, onChange }: { v: SeasonView; onChange: () => void }) {
  const [busy, setBusy] = useState(false)
  const roster = (v.lineup?.rows ?? []).filter((r) => r.slot !== 'IL' && r.slot !== 'IL+').map((r) => ({ id: r.id, name: r.name }))
  const men = roster.length ? roster : (v.week?.players ?? []).map((p) => ({ id: p.id, name: p.name }))
  if (!men.length) return null
  const toggle = async (id: string) => {
    setBusy(true)
    try {
      await fetch(`/api/nba/season/${v.league.id}/keep`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ playerId: id, keep: !v.keep.includes(id) }) })
      onChange()
    } finally { setBusy(false) }
  }
  const last = (n: string) => n.split(' ').slice(1).join(' ') || n
  return (
    <div className="nl-punts">
      <span className="nl-dim">Never drop</span>
      <div className="nl-chips" role="group" aria-label="Players you will not drop">
        {men.map((m) => (
          <button key={m.id} type="button" disabled={busy} aria-pressed={v.keep.includes(m.id)} title={m.name} className={`nl-keepchip${v.keep.includes(m.id) ? ' on' : ''}`} onClick={() => toggle(m.id)}>{last(m.name)}</button>
        ))}
      </div>
      <span className="nl-dim nl-puntnote">{v.keep.length ? 'No move will drop the players marked.' : 'Tap the players you will not drop: no move will offer them.'}</span>
    </div>
  )
}

/**
 * The categories you are punting in this league, set here: a season move is judged as if it cannot win or lose them,
 * and lineups in that judgment are seated without them. This week's odds and streams still count all nine
 * (2026-10-23: Hoops punts AST, Public FG% and REB; the app had guessed, and guessed differently on two screens).
 */
function PuntPicker({ v, onChange }: { v: SeasonView; onChange: () => void }) {
  const [busy, setBusy] = useState(false)
  const toggle = async (c: Cat) => {
    const next = v.punts.includes(c) ? v.punts.filter((x) => x !== c) : [...v.punts, c]
    setBusy(true)
    try {
      await fetch(`/api/nba/season/${v.league.id}/punts`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ punts: next }) })
      onChange()
    } finally { setBusy(false) }
  }
  return (
    <div className="nl-punts">
      <span className="nl-dim">Punting</span>
      <div className="nl-chips" role="group" aria-label="Categories you are punting">
        {(Object.keys(LABEL) as Cat[]).map((c) => (
          <button key={c} type="button" disabled={busy} aria-pressed={v.punts.includes(c)} className={`nl-puntchip${v.punts.includes(c) ? ' on' : ''}`} onClick={() => toggle(c)}>{LABEL[c]}</button>
        ))}
      </div>
      <span className="nl-dim nl-puntnote">{v.punts.length
        ? `Season moves ignore ${v.punts.map((c) => LABEL[c]).join(' and ')}; this week still counts all nine.`
        : 'Tap the categories you are giving up: season moves will not count them.'}</span>
    </div>
  )
}

/**
 * The one thing the Adds screen says first, per league: do this, worth a look, or nothing worth an add, with the move,
 * when, why, and how sure (2026-10-21: every move was listed at once, small and large, sure and unsure).
 */
function VerdictCard({ v }: { v: SeasonView }) {
  const d = v.verdict
  if (!d) return null
  const word = d.level === 'do' ? 'Do this' : d.level === 'look' ? 'Worth a look' : 'Nothing worth an add'
  const both = v.weekVerdict?.aligned
  return (
    <div className={`nl-verdictcard ${d.level}`}>
      <div className="nl-vk">For the season · {word}{d.when && d.level !== 'none' ? <span className="nl-dim"> · {d.when}</span> : null}{both && <span className="nl-both"> · also this week's</span>}</div>
      {d.level !== 'none' && <div className="nl-vh">{d.headline}</div>}
      <div className="nl-vr">
        {d.season != null && <span>Rest of season <SeasonWins w={d.season} /></span>}
        {d.week && <WeekWin before={d.week.before} after={d.week.after} prefix="This week " />}
        {d.confidence && <Holds c={d.confidence} week={d.kind === 'stream'} />}
      </div>
      {d.reasons.length > 0 && <ul className="nl-vwhy">{d.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
    </div>
  )
}

/**
 * This week's verdict, above the season's: the adds that give the week its best chance by its last game, each with
 * when it counts and what it does to the season, the races it moves, and how winnable the week is (2026-10-23: "I
 * will always try to win each week"; the only verdict was the season's).
 */
const CHANCE_WORD: Record<NonNullable<SeasonView['weekVerdict']>['chance'], string> = {
  'long shot': 'a long shot', uphill: 'uphill', 'in play': 'in play', ahead: 'leaning yours', 'nearly won': 'nearly won',
}
function WeekCard({ v }: { v: SeasonView }) {
  const d = v.weekVerdict
  if (!d) return null
  const gone = !!v.budget?.week && v.budget.week.used >= v.budget.week.max
  const word = gone ? 'Out of adds' : d.level === 'do' ? 'Do this' : d.level === 'look' ? 'Worth a look' : 'Nothing worth an add'
  const cats = v.league.scoring === 'categories'
  return (
    <div className={`nl-verdictcard nl-weekcard ${d.level}`}>
      <div className="nl-vk">To win this week · {word}<span className="nl-dim"> · the week is {CHANCE_WORD[d.chance]} ({pct(d.winBefore)})</span>{d.aligned && <span className="nl-both"> · also the season's move</span>}</div>
      {d.level !== 'none' ? (
        <>
          <ol className="nl-weeksteps">
            {(d.activations ?? []).map((x) => (
              <li key={`il-${x.id}`}>
                <b>Take {x.name} off IL</b>{x.drop && x.drop !== x.id ? <>, drop {x.dropName}</> : x.drop === x.id ? ' (let him go)' : ' into your open spot'}
                <span className="nl-dim"> · first: Yahoo blocks adds while he is on IL and not out</span>
              </li>
            ))}
            {d.moves.map((m) => (
              <li key={m.add}>
                {m.toIl ? <>{m.ilDrop && <><b>Drop {m.ilDropName}</b> from IL, </>}<b>move {m.dropName} to IL</b> (out; kept), <b>add {m.name}</b></> : <><b>Add {m.name}</b>{m.drop ? <>, drop {m.dropName}</> : ' into your open spot'}</>}
                <span className="nl-dim"> · counts from {dateWord(m.from)}{m.waiver ? ' (waivers)' : ''}</span>
                {m.seasonWins != null && <span className="nl-dim"> · season <span className={effect(m.seasonWins, 0.03)}>{wins(m.seasonWins)}</span> so far</span>}
              </li>
            ))}
          </ol>
          <div className="nl-vr">
            <WeekWin before={d.winBefore} after={d.winAfter} prefix="This week " />
            {d.season != null && <span>Rest of season <SeasonWins w={d.season} /></span>}
          </div>
          {cats && d.races.length > 0 && (
            <div className="nl-chips">{d.races.map((r) => <span key={r.cat} className={`nl-catchip ${r.after > r.before ? 'up' : 'down'}`}>{LABEL[r.cat]} {pct(r.before)}→{pct(r.after)}</span>)}</div>
          )}
        </>
      ) : (
        gone
          ? <div className="nl-dim">{d.headline}. What still moves this week: your lineup each night (Today), and IL moves, which use no add. Next week's adds are planned below.</div>
          : <div className="nl-dim">{d.headline}: no pickup within your adds, open spots and the players you could spare raises this week's chance by a point.</div>
      )}
    </div>
  )
}

/**
 * Out of adds this week: next week's best adds, planned from its first day against its opponent with every add free,
 * to make when they reset (2026-11-19: Public at 4 of 4 by Thursday).
 */
function NextWeekCard({ v }: { v: SeasonView }) {
  const n = v.nextWeek
  if (!n) return null
  const p = n.plan
  const gain = p ? p.winAfter - p.winBefore : 0
  const name = (id: string | null) => (id ? v.players[id]?.name ?? id : '')
  return (
    <div className={`nl-verdictcard nl-weekcard ${p && p.moves.length && gain >= 0.03 ? 'do' : 'look'}`}>
      <div className="nl-vk">Next week · {dateWord(n.start)}{n.opponent ? ` vs ${n.opponent}` : ''}<span className="nl-dim"> · make these when your adds reset</span></div>
      {p && p.moves.length > 0 ? (
        <>
          <ol className="nl-weeksteps">
            {p.moves.map((m) => (
              <li key={m.add}>
                {m.toIl ? <><b>Move {m.dropName} to IL</b>, <b>add {m.name}</b></> : <><b>Add {m.name}</b>{m.drop ? <>, drop {m.dropName}</> : ' into your open spot'}</>} <Rank id={m.add} />
                <span className="nl-dim"> · from {dateWord(m.from)}{m.waiver ? ' (waivers: claim so it clears by then)' : ''}</span>
                {m.seasonWins != null && <span className="nl-dim"> · season <span className={effect(m.seasonWins, 0.03)}>{wins(m.seasonWins)}</span></span>}
              </li>
            ))}
          </ol>
          <div className="nl-vr"><WeekWin before={p.winBefore} after={p.winAfter} prefix="Next week " /></div>
        </>
      ) : <div className="nl-dim">No add raises next week's chance by a point{p ? ` (it starts at ${pct(p.winBefore)})` : ''}.</div>}
      {n.pickups.length > 0 && (
        <div className="nl-pickd nl-dim">Best for the season: {n.pickups.map((x, i) => <span key={x.add}>{i ? ' · ' : ''}{x.name}{x.drop ? ` for ${name(x.drop)}` : ' into your open spot'} ({x.seasonWins != null ? wins(x.seasonWins) : '—'})</span>)}</div>
      )}
    </div>
  )
}

/** How sure a move is: holds in N of ten what-ifs, and its range low to high. Green 8+, yellow 6–7, red under 6. */
function Holds({ c, week }: { c: { holds: number; of: number; low: number; high: number }; week?: boolean }) {
  const tone = c.holds >= 8 ? 'nl-help' : c.holds >= 6 ? 'nl-flat' : 'nl-hurt'
  // A season move in matchups won; a stream in points of this week's chance of winning.
  const r = (x: number) => (x >= 0 ? '+' : '−') + (week ? `${Math.round(Math.abs(x) * 100)} pts` : Math.abs(x).toFixed(2))
  return <span className={`nl-holds ${tone}`} title={`Holds (still helps) in ${c.holds} of ${c.of} what-ifs; from ${r(c.low)} in a low case to ${r(c.high)} in a high one`}>holds {c.holds}/{c.of} <span className="nl-dim">({r(c.low)} to {r(c.high)})</span></span>
}

/**
 * What a move does, coloured by effect (2026-10-21: the week's win change read in white, like everything else):
 * green where it helps, a softer red where it hurts, yellow where it changes nothing worth the name.
 */
const effect = (d: number, eps: number) => (d > eps ? 'nl-help' : d < -eps ? 'nl-hurt' : 'nl-flat')
/** This week's chance of winning, before and after, coloured by the change. */
function WeekWin({ before, after, extra, prefix = 'This week: win ' }: { before: number; after: number; extra?: string; prefix?: string }) {
  const d = after - before
  return <span className={effect(d, 0.01)}>{prefix}{pct(before)} → {pct(after)}{extra ? ` ${extra}` : ''}{d < -0.02 ? ' — costs this week' : Math.abs(d) <= 0.01 ? ' — no change this week' : ''}</span>
}
/** Matchups won over the season, coloured by sign. */
const SeasonWins = ({ w }: { w: number }) => <b className={effect(w, 0.03)}>{wins(w)}</b>

/**
 * One pickup: who to add and drop, whether he is a free agent (now) or on waivers (a claim, a day), what it does for
 * the rest of the season and, separately, for this week, which can disagree; the other players he could replace.
 */
function PickupRow({ p, cats, over }: { p: SeasonView['pickups'][number]; cats: boolean; over?: boolean }) {
  const wk = (g: number) => (cats ? `${g >= 0 ? '+' : ''}${g.toFixed(2)} cats` : `${g >= 0 ? '+' : ''}${g.toFixed(0)} pts`)
  return (
    <div className={`nl-pick${over ? ' over' : ''}`}>
      <div className="nl-pickh">
        <span className={`nl-kind ${p.kind}`}>{p.kind}</span>
        <b>Add {p.name}</b> <span className="nl-dim">{p.team} · {p.positions.join('/')}</span> <Rank id={p.add} />
        <span className={`nl-src ${p.waiver ? 'waiver' : 'free'}`} title={p.waiver ? 'On waivers: put in a claim; it clears after the waiver period' : 'A free agent: add him now'}>{p.waiver ? 'waivers · claim' : 'free agent · add now'}</span>
      </div>
      <div className="nl-pickd">
        {p.dropName && <><b>Drop {p.dropName}</b>{p.drop && <> <Rank id={p.drop} /></>} · </>}{p.why}
      </div>
      <div className="nl-pickd nl-dim">
        {p.kind !== 'stream' && <SeasonGain p={p} />}
        {p.kind !== 'stream' && ' · '}
        <WeekWin before={p.winBefore} after={p.winAfter} extra={`(${wk(p.weekGain)})`} />
        {p.confidence && <> · <Holds c={p.confidence} week={p.kind === 'stream'} /></>}
        {over && <span> · beyond your pace</span>}
      </div>
      {cats && p.seasonCats.length > 0 && p.kind !== 'stream' && (
        <div className="nl-pickd nl-why2" title={`Per game, against ${p.dropName ?? 'the player dropped'}, in the categories you are competing in`}>
          Season, vs {p.dropName}: {p.seasonCats.map((c) => <span key={c.cat} className={`nl-catchip ${c.diff > 0 ? 'up' : 'down'}`}>{c.diff > 0 ? '+' : '−'}{LABEL[c.cat]}</span>)}
        </div>
      )}
      {cats && p.weekCats.length > 0 && (
        <div className="nl-pickd nl-why2" title="This week's chance to win each category, before and after the move">
          This week: {p.weekCats.map((c) => <span key={c.cat} className={`nl-catchip ${c.after > c.before ? 'up' : 'down'}`}>{LABEL[c.cat]} {pct(c.before)}→{pct(c.after)}</span>)}
        </div>
      )}
      {p.playDays.length > 0 && (
        <div className="nl-pickd nl-why2" title="The days he plays this week once added. ✓: you have an empty lineup spot he can fill that day, so his game counts without benching anyone">
          Plays: {p.playDays.map((d) => <span key={d.date} className={`nl-catchip ${d.open ? 'up' : 'flat'}`}>{day(d.date)}{d.open ? ' ✓' : ''}</span>)}
          <span className="nl-dim"> {p.playDays.filter((d) => d.open).length} of {p.playDays.length} games into empty spots</span>
        </div>
      )}
      {p.drop && <DropSellHigh id={p.drop} />}
      {p.steps && <div className="nl-steps">{p.steps}</div>}
      {p.alternatives.length > 0 && (
        <div className="nl-pickd nl-dim">Or drop: {p.alternatives.map((a, i) => <span key={a.drop}>{i ? ' · ' : ''}{a.dropName} <span title="this week's win chance after the move, and matchups won over the season">(week <span className={effect(a.winAfter - p.winBefore, 0.01)}>{pct(a.winAfter)}</span>, season {a.seasonWins != null ? <span className={effect(a.seasonWins, 0.03)}>{wins(a.seasonWins)}</span> : `+${Math.round(a.seasonGain)}`})</span></span>)}</div>
      )}
    </div>
  )
}

const wins = (w: number) => `${w >= 0 ? '+' : '−'}${Math.abs(w).toFixed(2)} wins`

/**
 * What a season move does for the rest of the regular season, in matchups won: every week's lineups against that
 * week's opponent, each player at his own rate of games played. Before the league's schedule is read, this week's
 * opponent stands in for every week, and the card says so.
 */
function SeasonGain({ p }: { p: SeasonView['pickups'][number] }) {
  if (p.seasonWins == null) {
    return <span title="His value over the games he has left, less the dropped player's: categories in play, summed per game">Season: +{Math.round(p.seasonGain)} value</span>
  }
  const how = p.scheduled
    ? `Every week left in the regular season (${p.seasonWeeks}), each against that week's opponent, with every player at his own rate of games played: matchups expected won, before and after the move. A pickup who fills spots left empty counts in full; one who would mostly sit barely counts.`
    : `The ${p.seasonWeeks} regular-season weeks left, with this week's opponent standing in for every week until the league's schedule is read.`
  return <span title={how}>Rest of season: <SeasonWins w={p.seasonWins} />{p.scheduled ? '' : ' (vs this week’s opponent)'}</span>
}

type ViewRow = { id: string; name: string; team: string | null; stats: Record<string, number>; scope: Record<string, 'all' | 'league'>; min: number | null; gp: number | null }
type PoolRow = { id: string; name: string; team: string; positions: string[]; min: number | null; gp: number; baseMin: number | null; baseGp: number }

/** For matching names as typed: no accents, no case, no punctuation (Dončić is doncic). */
const fold = (x: string) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, '')

/**
 * Your view of players in this league: the minutes or games you expect instead of the projection's (a rotation call,
 * a role you doubt, a camp injury). Minutes carry every stat you have not set at the same per-minute rate; games are
 * taken as given. Pickups, the week and the power table read them; so does the draft. A player is picked from the
 * list as you type, never typed free (2026-10-19: asked for), and his current minutes and games fill in as the
 * baseline to adjust from.
 */
function YourView({ leagueId, label, onChange }: { leagueId: string; label: string; onChange: () => void }) {
  const [rows, setRows] = useState<ViewRow[] | null>(null)
  const [pool, setPool] = useState<PoolRow[]>([])
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<PoolRow | null>(null)
  const [open, setOpen] = useState(false)
  const [hi, setHi] = useState(0)
  const [min, setMin] = useState('')
  const [gp, setGp] = useState('')
  // Minutes and games are the same in every league, so that is where they go unless you say otherwise.
  const [justHere, setJustHere] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const load = useCallback(() => {
    fetch(`/api/nba/draft/${leagueId}/adjust`).then((r) => (r.ok ? r.json() : null)).then((x) => { if (x) { setRows(x.players); setPool(x.pool ?? []) } }).catch(() => {})
  }, [leagueId])
  useEffect(load, [load])
  const q = fold(query.trim())
  // Each word typed starts a word of the name, in any order ("cam joh", "johnson cam"); or the name contains it whole.
  const words = q.split(/\s+/).filter(Boolean)
  const fits = (name: string) => { const n = fold(name), parts = n.split(/\s+/); return n.includes(q) || words.every((w) => parts.some((x) => x.startsWith(w))) }
  const matches = q.length < 2 || picked ? [] : pool
    .filter((p) => fits(p.name))
    .sort((a, b) => Number(fold(b.name).startsWith(q)) - Number(fold(a.name).startsWith(q)) || (b.min ?? 0) - (a.min ?? 0))
    .slice(0, 8)
  const pick = (p: PoolRow) => {
    setPicked(p); setQuery(p.name); setOpen(false); setErr(null)
    setMin(p.min != null ? String(p.min) : ''); setGp(String(p.gp))
    // Set for this league only before: keep it that way unless changed.
    const row = rows?.find((r) => r.id === p.id)
    setJustHere(!!row && ['min', 'gp'].some((k) => row.scope?.[k] === 'league'))
  }
  const save = async (playerId: string, stats: Record<string, number | null>, scope: 'all' | 'league') => {
    setBusy(true); setErr(null)
    try {
      const res = await fetch(`/api/nba/draft/${leagueId}/adjust`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ playerId, stats, merge: true, scope }) })
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`)
      load(); onChange()
      return true
    } catch (e) { setErr((e as Error).message); return false } finally { setBusy(false) }
  }
  const submit = async () => {
    if (!picked) { setErr('Pick a player from the list'); return }
    const m = Number(min), g = Number(gp)
    if (!(m > 0 && m <= 48) || !(g > 0 && g <= 82)) { setErr('Minutes 1–48 and games 1–82'); return }
    // Only what differs from the projection is kept as yours; back to the projection clears it.
    const stats: Record<string, number | null> = {
      min: picked.baseMin != null && Math.abs(m - picked.baseMin) < 0.05 ? null : m,
      gp: g === picked.baseGp ? null : g,
    }
    if (await save(picked.id, stats, justHere ? 'league' : 'all')) { setPicked(null); setQuery(''); setMin(''); setGp(''); setJustHere(false) }
  }
  const edit = (r: ViewRow) => { const p = pool.find((x) => x.id === r.id); if (p) pick(p) }
  const onKey = (e: React.KeyboardEvent) => {
    if (!matches.length) return
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(h + 1, matches.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)) }
    else if (e.key === 'Enter') { e.preventDefault(); pick(matches[hi] ?? matches[0]) }
    else if (e.key === 'Escape') setOpen(false)
  }
  const shown = (rows ?? []).filter((r) => r.stats.min != null || r.stats.gp != null)
  const rest = (rows ?? []).length - shown.length
  return (
    <Section title="Your view of players" hint="minutes and games you expect; pickups and the week use them">
      {!shown.length && <div className="nl-none">None set. The projections stand for everyone.</div>}
      {shown.map((r) => (
        <div key={r.id} className="nl-yv-row">
          <button className="nl-link nl-yv-name" onClick={() => edit(r)} title="Change">{r.name}</button> <span className="nl-dim">{r.team}</span>
          {(['min', 'gp'] as const).filter((k) => r.stats[k] != null).map((k) => (
            <span key={k}> · {r.stats[k]} {k === 'min' ? 'min' : 'games'} <span className="nl-dim">(projection {(k === 'min' ? r.min : r.gp)?.toFixed(0) ?? '—'}{r.scope?.[k] === 'league' ? `, ${label} only` : ', all leagues'})</span> <button className="nl-link" disabled={busy} onClick={() => save(r.id, { [k]: null }, r.scope?.[k] === 'league' ? 'league' : 'all')}>clear</button></span>
          ))}
        </div>
      ))}
      {rest > 0 && <div className="nl-none">{rest} more with stats set in the draft room.</div>}
      <div className="nl-yv-form">
        <div className="nl-yv-pick">
          <input aria-label="Player" placeholder="Player" value={query} autoComplete="off" role="combobox" aria-expanded={open && matches.length > 0}
            onChange={(e) => { setQuery(e.target.value); setPicked(null); setOpen(true); setHi(0) }} onKeyDown={onKey} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)} />
          {open && matches.length > 0 && (
            <ul className="nl-yv-list" role="listbox">
              {matches.map((p, i) => (
                <li key={p.id} role="option" aria-selected={i === hi} className={i === hi ? 'on' : ''} onMouseDown={(e) => { e.preventDefault(); pick(p) }} onMouseEnter={() => setHi(i)}>
                  <b>{p.name}</b> <span className="nl-dim">{p.team} · {p.positions.join('/')} · {p.min?.toFixed(0) ?? '—'} min · {p.gp} g</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <label className="nl-yv-num"><span>Minutes</span><input aria-label="Minutes a game" inputMode="decimal" value={min} disabled={!picked} onChange={(e) => setMin(e.target.value)} /></label>
        <label className="nl-yv-num"><span>Games</span><input aria-label="Games" inputMode="numeric" value={gp} disabled={!picked} onChange={(e) => setGp(e.target.value)} /></label>
        <div className="nl-yv-act">
          <button className="nl-yv-save" disabled={busy || !picked} onClick={submit}>Set</button>
          <label className="nl-yv-here"><input id="yv-just-here" type="checkbox" checked={justHere} onChange={(e) => setJustHere(e.target.checked)} /> Just {label}</label>
        </div>
      </div>
      {picked && <div className="nl-none">Projection: {picked.baseMin?.toFixed(1) ?? '—'} minutes, {picked.baseGp} games.{(picked.min !== picked.baseMin || picked.gp !== picked.baseGp) ? ' The boxes show yours.' : ''} Back to the projection clears yours. {justHere ? `Sets ${label} only.` : 'Sets all your leagues.'}</div>}
      {err && <div className="nl-warn">{err}</div>}
    </Section>
  )
}

const dateWord = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })

// ── News ──

const WHOSE: Record<string, string> = { mine: 'Your players', opponent: 'This week’s opponent', free: 'Free agents', other: 'Elsewhere' }

/**
 * News: first where my players stand now (every one with a designation, the reason and a way to the news), then what
 * changed in the last few days, grouped by whose player it is: mine, this week's opponent's, free agents, the rest.
 */
function News({ v }: { v: SeasonView }) {
  const flagged = (v.lineup?.rows ?? []).filter((r) => r.status !== 'healthy')
  const groups = ['mine', 'opponent', 'free', 'other'].map((w) => [w, v.news.filter((n) => n.whose === w)] as const).filter(([, xs]) => xs.length)
  return (
    <>
      <Section title="Your players now" hint={flagged.length ? `${flagged.length} with a designation` : 'all available'}>
        {!flagged.length && <div className="nl-none">Nobody on your roster carries an injury designation.</div>}
        {flagged.map((r) => (
          <div key={r.id} className="nl-news worse">
            <div className="nl-newsh">{r.name} <InjuryTag r={r} /></div>
            <div className="nl-dim">{r.note ?? `Listed ${r.status}; no reason published.`}{r.next ? ` · next game ${dateWord(r.next.date)}` : r.game ? ' · plays today' : ''}{' · '}
              <a href={`https://www.google.com/search?q=${encodeURIComponent(`${r.name} injury news`)}&tbm=nws`} target="_blank" rel="noreferrer">news ›</a></div>
          </div>
        ))}
      </Section>
      {!groups.length && <p className="nl-note">No changes in the last few days. News lists designation changes as they happen, minutes trends once games are played, and openings when a rotation player is out.</p>}
      {groups.map(([w, xs]) => (
        <Section key={w} title={`${WHOSE[w]}: what changed`}>
          {xs.map((n) => (
            <div key={n.key} className={`nl-news ${n.kind}`}>
              <div className="nl-newsh">{n.headline}</div>
              <div className="nl-dim">{n.detail}{n.at ? ` · ${ago(n.at)}` : ''}</div>
            </div>
          ))}
        </Section>
      ))}
    </>
  )
}

// ── Season ──

function Season({ v, onChange }: { v: SeasonView; onChange: () => void }) {
  const [exp, setExp] = useState<{ name: string; leagues: { label: string; starting: boolean }[]; status: string }[] | null>(null)
  useEffect(() => { fetch('/api/nba/season/exposure').then((r) => r.json()).then(setExp).catch(() => {}) }, [])
  const cats = v.league.scoring === 'categories'
  const ap = v.allPlay
  const po = v.playoffs
  const CAT_ORDER: Cat[] = ['fg', 'ft', 'tpm', 'pts', 'reb', 'ast', 'stl', 'blk', 'to']
  return (
    <>
      <a className="nl-room" href={`/nba/draft/${v.league.id}`}><span className="nl-roomk">Draft</span><span>How the draft came out, and the room</span><span className="ckchev">›</span></a>
      <YourView leagueId={v.league.id} label={v.league.label} onChange={onChange} />
      {v.catPlan && (
        <Section title="Category plan" hint="against this league's rosters">
          <p className="nl-line">
            {v.catPlan.strong.length > 0 && <>Winning: <b className="nl-green">{v.catPlan.strong.map((c) => LABEL[c]).join(', ')}</b>. </>}
            {v.catPlan.lean.length > 0 && <>Leaning: <b>{v.catPlan.lean.map((c) => LABEL[c]).join(', ')}</b>. </>}
            {v.catPlan.swing.length > 0 && <>In play: <b className="nl-amber">{v.catPlan.swing.map((c) => LABEL[c]).join(', ')}</b>. </>}
            {v.catPlan.givenUp.length > 0 && <>Given up: <span className="nl-dim">{v.catPlan.givenUp.map((c) => LABEL[c]).join(', ')}</span>.</>}
          </p>
          {v.catPlan.target && (
            <>
              <p className="nl-line">
                {v.catPlan.strong.length >= 5 ? 'A 6–3 week needs a sixth category won most weeks' : 'A 5–4 week needs five categories won most weeks'}: the closest is <b>{LABEL[v.catPlan.target]}</b>.
                {v.catPlan.targets.length ? ' Free agents who would push it without costing what you win:' : ' Nobody on the wire pushes it without costing what you win.'}
              </p>
              {v.catPlan.targets.length > 0 && (
                <div className="nl-chips">{v.catPlan.targets.map((t) => (
                  <span key={t.id} className="nl-chip">{t.name} <span className="nl-dim">{t.team} · {t.positions.join('/')}{t.waiver ? ' · waivers' : ''}</span> <b>+{LABEL[v.catPlan!.target!]}</b>{t.costs.length > 0 && <span className="nl-dim"> −{t.costs.map((c) => LABEL[c]).join(', −')}</span>}</span>
                ))}</div>
              )}
            </>
          )}
        </Section>
      )}
      <Section title="Power" hint={cats ? "categories a week against this league's average roster" : "chance of beating this league's average roster"}>
        <table className="nl-table">
          <thead><tr><th>#</th><th className="l">Team</th><th>{cats ? 'Cats' : 'Win'}</th>{cats && CAT_ORDER.map((c) => <th key={c} className="nl-edgeh">{LABEL[c]}</th>)}</tr></thead>
          <tbody>
            {v.power.map((r) => (
              <tr key={r.teamId} className={r.mine ? 'nl-mine' : ''}>
                <td>{r.rank}</td>
                <td className="l">{r.name} <span className="nl-dim">{r.manager}</span></td>
                <td>{cats ? r.score.toFixed(2) : pct(r.score)}</td>
                {cats && CAT_ORDER.map((c) => {
                  const e = r.edges?.[c] ?? 0.5
                  return <td key={c} className="nl-edge" style={{ background: `color-mix(in srgb, ${e >= 0.5 ? 'var(--green)' : 'var(--red)'} ${Math.round(Math.abs(e - 0.5) * 140)}%, transparent)` }}>{Math.round(e * 100)}</td>
                })}
              </tr>
            ))}
          </tbody>
        </table>
        <p className="nl-note">From each roster's typical week as it stands, injuries and games left included — the same yardstick the trade ideas use.</p>
      </Section>

      <Section title="Luck" hint="all-play: every team, every week">
        {!ap ? <div className="nl-none">No finished weeks yet.</div> : (
          <p className="nl-line">
            You are {ap.record.w}-{ap.record.l}{ap.record.t ? `-${ap.record.t}` : ''}. Against every team every week you would have won {pct(ap.allPlay)},
            {' '}{Math.abs(ap.luck) < 0.05 ? 'about what your record says.' : ap.luck > 0 ? `so the schedule has been kind: ${Math.round(ap.luck * ap.weeks)} more win${Math.round(ap.luck * ap.weeks) === 1 ? '' : 's'} than your play earned.` : `so the schedule has cost you about ${Math.round(-ap.luck * ap.weeks)} win${Math.round(-ap.luck * ap.weeks) === 1 ? '' : 's'}.`}
          </p>
        )}
      </Section>

      <Section title="Playoff weeks" hint={po ? `weeks ${po.weeks.join(', ')}` : undefined}>
        {!po ? <div className="nl-none">No playoff weeks set.</div> : (
          <>
            <p className="nl-line">
              Your roster plays {po.total} games in them — {ordinal(po.rank)} in the league (average {po.leagueAverage.toFixed(0)}).
              {po.tradeDeadline && po.daysToDeadline != null && po.daysToDeadline >= 0 && ` Trade deadline ${new Date(po.tradeDeadline + 'T12:00:00Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })}, ${po.daysToDeadline} days away.`}
            </p>
            <div className="nl-chips">{po.mine.map((m) => <span key={m.id} className="nl-chip">{m.name} <b>{m.games}</b></span>)}</div>
            {po.targets.length > 0 && <>
              <div className="nl-subh">Free agents with more games than most</div>
              <div className="nl-chips">{po.targets.map((t) => <span key={t.id} className="nl-chip">{t.name} <span className="nl-dim">{t.team}</span> <b>{t.games}</b></span>)}</div>
            </>}
          </>
        )}
      </Section>

      <Section title="Trade ideas" hint="good for you, and no loss for them — or a loss that looks fair to them on recent games">
        {!v.trades.length && <div className="nl-none">{po?.daysToDeadline != null && po.daysToDeadline < 0 ? 'The trade deadline has passed.' : 'Nothing that helps you without hurting them.'}</div>}
        {v.trades.map((t, i) => (
          <div key={i} className="nl-trade">
            <div><span className="nl-dim">{t.teamName} ({t.manager}):</span> give <b>{t.give.map((g) => g.name).join(' + ')}</b>, get <b>{t.get.map((g) => g.name).join(' + ')}</b></div>
            <div className="nl-dim">{t.why}{t.looks === 'fair' ? ' · looks fair to them on recent ranks' : ''}</div>
            {t.angles.length > 0 && <div className="nl-pickd">{t.angles.map((a) => <span key={a.id} className={`nl-mkt ${a.kind}`} title={`League #${a.seen}, worth #${a.worth} to you`}>{a.kind === 'sell' ? `sells ${a.name} high` : `buys ${a.name} low`} (#{a.seen} → #{a.worth})</span>)}</div>}
          </div>
        ))}
      </Section>
      <MarketList v={v} />

      {exp && exp.length > 0 && (
        <Section title="In both leagues" hint="one injury, two lineups">
          <div className="nl-chips">{exp.map((e) => <span key={e.name} className={`nl-chip${e.status !== 'healthy' ? ' hurt' : ''}`}>{e.name}{e.status !== 'healthy' && <span className={`nl-stat ${e.status}`}>{e.status}</span>}</span>)}</div>
        </Section>
      )}
    </>
  )
}


// ── Review ──


/** A drop the league rates highly: trade him first. */
function DropSellHigh({ id }: { id: string }) {
  const c = useContext(RanksCtx)
  const m = c?.players[id]?.market
  if (!c || m?.kind !== 'sell') return null
  return <div className="nl-pickd nl-amber">The league rates {c.players[id].name} #{m.seen} lately: try trading him before you drop him.</div>
}

/**
 * Sell high and buy low: my players the league rates above what they are worth to me, and others' it rates below.
 * Trade ideas above already lean on these; this is the list to shop with.
 */
function MarketList({ v }: { v: SeasonView }) {
  const c = useContext(RanksCtx)
  if (!c || (!v.market.sell.length && !v.market.buy.length)) return null
  const row = (m: SeasonView['market']['sell'][number]) => (
    <li key={m.id}><b>{v.players[m.id]?.name ?? m.id}</b> <span className="nl-dim">{v.players[m.id]?.team}{m.kind === 'buy' ? ` · ${m.teamName}` : ''}</span>
      <span className="nl-dim"> — league #{m.seen}, worth #{m.worth} to you · {WHY_WORDS[m.why]}</span></li>
  )
  return (
    <Section title="Sell high · Buy low" hint={c.points ? "the league rates these by recent games; you rank them by the rest of the season" : "the league rates these by recent games on every category; you rank them by the rest of the season for your build"}>
      {v.market.sell.length > 0 && <><div className="nl-subh">Sell high <span className="nl-dim">· yours, rated above what they are worth to you</span></div><ul className="nl-risers">{v.market.sell.map(row)}</ul></>}
      {v.market.buy.length > 0 && <><div className="nl-subh">Buy low <span className="nl-dim">· theirs, worth more to you than the league thinks</span></div><ul className="nl-risers">{v.market.buy.map(row)}</ul></>}
    </Section>
  )
}

/**
 * Free agents playing above their line: ranked like roster players over the last 7 or 30 days, and at least 30 places
 * better than for the rest of the season. The moves above have already judged them on their line; this says who to watch.
 */
function Risers({ v }: { v: SeasonView }) {
  const c = useContext(RanksCtx)
  if (!v.risers?.length || !c) return null
  return (
    <Section title="Rising on the wire" hint="free agents ranked like roster players lately, and well above their rest-of-season rank: worth watching">
      <ul className="nl-risers">
        {v.risers.map((id) => {
          const p = v.players[id], r = p?.ranks
          if (!p || !r) return null
          return (
            <li key={id}><b>{p.name}</b> <span className="nl-dim">{p.team} · {p.positions.join('/')}</span> <Rank id={id} />
              <span className="nl-dim"> — 7 days {shown(r.d7, c.punted) != null ? `#${shown(r.d7, c.punted)} (${r.d7.games} g)` : '—'}, 30 days {shown(r.d30, c.punted) != null ? `#${shown(r.d30, c.punted)}` : '—'}, rest of season #{shown(r.ros, c.punted) ?? '—'}</span></li>
          )
        })}
      </ul>
    </Section>
  )
}

/**
 * The league's rankings, per game, by window: who is best lately and for the rest of the season, who has each, and
 * where the waiver line falls. Basketball Monster's way (Josh Lloyd's), not Yahoo's season totals.
 */
function Ranks({ v }: { v: SeasonView }) {
  const cats = v.league.scoring === 'categories'
  const punted = (v.punts ?? []).length > 0
  const [win, setWin] = useState<RankWin>('ros')
  const [who, setWho] = useState<'all' | 'free' | 'mine'>('all')
  const [build, setBuild] = useState(punted)
  const rk = v.rankings
  if (!rk) return <div className="nl-none">No rankings yet.</div>
  const of = (id: string, w: RankWin) => { const r = v.players[id]?.ranks; return r ? (build ? r[w].build : r[w].rank) : null }
  const rows = rk.rows
    .filter((r) => (who === 'all' ? true : who === 'free' ? !r.owner : r.mine))
    .filter((r) => of(r.id, win) != null)
    .sort((a, b) => of(a.id, win)! - of(b.id, win)!)
    .slice(0, 200)
  const line = rk.rostered
  const cell = (id: string, w: RankWin) => {
    const x = of(id, w), r = v.players[id]?.ranks?.[w]
    if (x == null) return <span className="nl-dim">—</span>
    return <span className={x <= line ? 'nl-rk-in' : 'nl-dim'} title={r && w !== 'ros' ? `${r.games} game${r.games === 1 ? '' : 's'}` : undefined}>{x}</span>
  }
  let crossed = false
  return (
    <>
      <p className="nl-note">
        Per game, the way Basketball Monster ranks{cats ? ': each category against the players a league this size rosters, FG% and FT% weighed by attempts, turnovers against' : ': fantasy points a game at this league’s scoring'}.
        Yahoo ranks by season totals, so a player who missed games sinks there. The 7 and 30 days and the season are from games played (at least {2} in 7 days, 4 otherwise); the rest of the season is the app’s own line, the one every move is judged on.
        The top {line} are roster players in a league this size.
      </p>
      <div className="ckseg" role="tablist" aria-label="Window">
        {(Object.keys(WIN_LABEL) as RankWin[]).map((w) => <button key={w} role="tab" aria-selected={w === win} className={w === win ? 'on' : ''} onClick={() => setWin(w)}>{WIN_LABEL[w]}</button>)}
      </div>
      <div className="ckseg nl-rk-seg" role="tablist" aria-label="Players">
        {([['all', 'Everyone'], ['free', 'Free agents'], ['mine', 'Mine']] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={k === who} className={k === who ? 'on' : ''} onClick={() => setWho(k)}>{l}</button>)}
        {cats && punted && <button type="button" className={`nl-rk-build${build ? ' on' : ''}`} aria-pressed={build} onClick={() => setBuild(!build)} title="Rank with your punted categories left out, or on all nine">{build ? `Your build (no ${v.punts.map((c) => LABEL[c]).join(', ')})` : 'All 9 categories'}</button>}
      </div>
      <div className="nl-scroll">
        <table className="nl-table nl-ranks">
          <thead><tr>
            <th className="l">#</th><th className="l">Player <span className="nl-dim">· who has him</span></th>
            {(Object.keys(WIN_SHORT) as RankWin[]).map((w) => <th key={w} className={w === win ? 'nl-inplay' : ''}>{WIN_SHORT[w]}</th>)}
          </tr></thead>
          <tbody>
            {!rows.length && <tr><td className="l nl-dim" colSpan={6}>Nobody here in this window.</td></tr>}
            {rows.map((r) => {
              const p = v.players[r.id]
              const x = of(r.id, win)!
              const divider = !crossed && x > line ? (crossed = true) : false
              return (
                <Fragment key={r.id}>
                  {divider && <tr className="nl-rk-line"><td className="l" colSpan={6}>Waiver line: the top {line} are rostered in a league this size</td></tr>}
                  <tr className={r.mine ? 'nl-rk-mine' : ''}>
                    <td className="l"><b>{x}</b></td>
                    <td className="l nl-rk-who">{p?.name ?? r.id} <span className="nl-dim">{p?.team} · {p?.positions.join('/')}</span> <MarketTag id={r.id} />
                      <div className="nl-rk-owner">{r.mine ? <b>You</b> : r.owner ?? <span className="nl-rk-fa">Free agent</span>}</div></td>
                    {(Object.keys(WIN_SHORT) as RankWin[]).map((w) => <td key={w}>{cell(r.id, w)}</td>)}
                  </tr>
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>
    </>
  )
}

/**
 * The week looked back on, any time (2026-11-07: "save the odds so we can do an anytime analysis like we just did"):
 * what the week opened at and how it moved, race by race; each side against its projection so far; past weeks'
 * openings against how they ended; and the nightly lines saved for my players against the games they played.
 */
const FP_YARD: Record<string, number> = { pts: 1, reb: 1.2, ast: 1.5, stl: 3, blk: 3, to: -1 }
const fpYard = (b: Record<string, number>, w?: Record<string, number> | null) => Object.entries(w && Object.keys(w).length ? w : FP_YARD).reduce((t, [k, x]) => t + x * (b[k] ?? 0), 0)
const signed = (x: number, d = 1) => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(d)}`
const chanceOf = (e: OddsEntry) => e.cats?.win ?? e.points?.win ?? 0

function Review({ v }: { v: SeasonView }) {
  const [rv, setRv] = useState<ReviewData | null>(null)
  const [err, setErr] = useState(false)
  useEffect(() => {
    let live = true
    fetch(`/api/nba/season/${v.league.id}/review`).then((r) => r.json()).then((x) => { if (live) setRv(x) }).catch(() => { if (live) setErr(true) })
    return () => { live = false }
  }, [v.league.id, v.at])
  const w = v.week
  const cats = v.league.scoring === 'categories'
  const weights = v.league.points as Record<string, number> | null
  const thisWeek = rv?.weeks.find((x) => x.week === w?.week) ?? null
  const past = (rv?.weeks ?? []).filter((x) => x.week !== w?.week)
  const now = w?.odds?.win ?? w?.points?.win ?? null
  const result = (week: number) => v.allPlay?.byWeek.find((b) => b.week === week)?.result ?? null
  return (
    <>
      {err && <div className="nl-none">Could not reach the server for the saved days.</div>}
      <Section title="This week" hint={w ? `week ${w.week}${w.opponent ? ` · against ${w.opponent.name}` : ''}` : undefined}>
        {!w ? <div className="nl-none">No matchup this week.</div> : (
          <>
            <p className="nl-line">
              {thisWeek
                ? <>{thisWeek.days[0].date <= thisWeek.start ? 'It opened' : 'First saved'} {day(thisWeek.days[0].date)} at <b>{pct(chanceOf(thisWeek.opening))}</b>{cats && thisWeek.opening.cats ? <> ({thisWeek.opening.cats.expected.toFixed(1)} categories expected)</> : null}{thisWeek.days[0].date > thisWeek.start ? ' (saving began mid-week)' : ''}; </>
                : <>This week's first read was not saved (saving began {rv?.weeks.length ? 'later in the week' : 'today'}); </>}
              {now != null && <>it stands at <b className={thisWeek ? effect(now - chanceOf(thisWeek.opening), 0.03) : ''}>{pct(now)}</b> now</>}
              {w.score.mine != null && <>, {cats ? `${w.score.mine}–${w.score.theirs} in categories` : `${w.score.mine.toFixed(1)}–${w.score.theirs!.toFixed(1)}`} so far</>}.
            </p>
            {thisWeek && thisWeek.days.length > 1 && (
              <div className="nl-chips">{thisWeek.days.map((d) => <span key={d.date} className="nl-chip">{day(d.date)} <b>{pct(d.first)}</b>{Math.abs(d.last - d.first) >= 0.01 && <span className="nl-dim"> → {pct(d.last)}</span>}</span>)}</div>
            )}
            {cats && w.odds && (
              <table className="nl-table nl-rv">
                <thead><tr><th className="l">Cat</th>{thisWeek?.opening.cats && <th>{thisWeek.days[0].date <= thisWeek.start ? 'Opened' : 'First saved'}</th>}<th>So far</th><th>Projected end</th><th>Chance</th></tr></thead>
                <tbody>
                  {w.odds.races.map((r) => {
                    const o = thisWeek?.opening.cats?.races.find((x) => x.cat === r.cat)
                    const shot = (x: number) => (r.cat === 'fg' || r.cat === 'ft' ? (x * 100).toFixed(1) : Math.round(x).toString())
                    const ch = r.win + r.tie / 2
                    return (
                      <tr key={r.cat}>
                        <td className="l">{LABEL[r.cat]}</td>
                        {thisWeek?.opening.cats && <td>{o ? <>{shot(o.mine)}–{shot(o.theirs)} <span className="nl-dim">{pct(o.win + o.tie / 2)}</span></> : '—'}</td>}
                        <td>{shot(r.mineNow)}–{shot(r.theirsNow)}</td>
                        <td>{shot(r.mine)}–{shot(r.theirs)}</td>
                        <td className={o ? effect(ch - (o.win + o.tie / 2), 0.05) : ''}>{pct(ch)}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
            {!cats && w.points && (
              <p className="nl-line">
                {thisWeek?.opening.points && <>{thisWeek.days[0].date <= thisWeek.start ? 'Opened' : 'First saved'} projected <b>{thisWeek.opening.points.mine.toFixed(0)}–{thisWeek.opening.points.theirs.toFixed(0)}</b>; </>}
                now projected <b>{w.points.mine.toFixed(0)}–{w.points.theirs.toFixed(0)}</b>.
              </p>
            )}
          </>
        )}
      </Section>

      {w?.soFar && <AgainstProjection v={v} weights={cats ? null : weights} />}

      <Section title="Past weeks" hint="how each opened, against how it ended">
        {!past.length ? <div className="nl-none">Nothing saved yet: from now on each week keeps its first read and its last.</div> : (
          <table className="nl-table nl-rv">
            <thead><tr><th className="l">Week</th><th className="l">Against</th><th>Opened</th><th>Last read</th><th>Result</th></tr></thead>
            <tbody>
              {past.map((x) => (
                <tr key={x.week}>
                  <td className="l">{x.week}</td>
                  <td className="l">{x.opponent ?? '—'}</td>
                  <td>{pct(chanceOf(x.opening))}</td>
                  <td>{pct(chanceOf(x.latest))}{x.latest.score.mine != null && <span className="nl-dim"> · {cats ? `${x.latest.score.mine}–${x.latest.score.theirs}` : `${Math.round(x.latest.score.mine)}–${Math.round(x.latest.score.theirs ?? 0)}`}</span>}</td>
                  <td className={result(x.week) === 'W' ? 'nl-help' : result(x.week) === 'L' ? 'nl-hurt' : ''}>{result(x.week) ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>

      <Section title="The season" hint="as it stands">
        <p className="nl-line">
          {v.standing?.rank != null && <>{ordinal(v.standing.rank)} in the standings{v.standing.w != null && <> ({v.standing.w}–{v.standing.l}{v.standing.t ? `–${v.standing.t}` : ''})</>}. </>}
          {(() => { const me = v.power.find((p) => p.mine); return me ? <>Your roster is {ordinal(me.rank)} of {v.power.length} on strength. </> : null })()}
          {v.allPlay && <>Against every team every week you would have won {pct(v.allPlay.allPlay)}{Math.abs(v.allPlay.luck) >= 0.1 ? (v.allPlay.luck < 0 ? ', better than your record' : ', worse than your record') : ''}.</>}
        </p>
      </Section>

      <Section title="Projections against real games" hint="your players' lines as saved before each tip">
        {!rv?.lines ? <div className="nl-none">No saved lines with games played yet: each night's line for your players is kept from now on.</div> : (
          <>
            <p className="nl-line">
              Over {rv.lines.games} games, {rv.lines.minErr != null && <>minutes were off by <b>{rv.lines.minErr.toFixed(1)}</b> a game ({Math.abs(rv.lines.minBias!) < 0.5 ? 'no lean either way' : rv.lines.minBias! > 0 ? `${rv.lines.minBias!.toFixed(1)} high on average` : `${(-rv.lines.minBias!).toFixed(1)} low on average`}) and </>}
              fantasy points by <b>{rv.lines.fpErr.toFixed(1)}</b> ({Math.abs(rv.lines.fpBias) < 1 ? 'no lean either way' : rv.lines.fpBias > 0 ? `${rv.lines.fpBias.toFixed(1)} high on average` : `${(-rv.lines.fpBias).toFixed(1)} low on average`}).
            </p>
            <table className="nl-table nl-rv">
              <thead><tr><th className="l">Player</th><th>Games</th><th>Min: line · real</th><th>FP: line · real</th></tr></thead>
              <tbody>
                {rv.lines.players.slice(0, 15).map((p) => (
                  <tr key={p.id}>
                    <td className="l">{p.name}</td>
                    <td>{p.games}</td>
                    <td>{p.min != null ? p.min.toFixed(1) : '—'} · {p.realMin.toFixed(1)}</td>
                    <td>{p.fp.toFixed(1)} · <span className={effect(p.realFp - p.fp, 2)}>{p.realFp.toFixed(1)}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="nl-note">{cats ? 'Fantasy points here are a yardstick for a whole line (points, 1.2 a rebound, 1.5 an assist, 3 a steal or block, −1 a turnover). ' : ''}Green ran above his line, red below.</p>
          </>
        )}
      </Section>
    </>
  )
}

/** Each side this week against what its projection said for the games that counted, and who ran furthest from it. */
function AgainstProjection({ v, weights }: { v: SeasonView; weights: Record<string, number> | null }) {
  const sf = v.week!.soFar!
  const cats = v.league.scoring === 'categories'
  const side = (rows: SoFarRow[]) => {
    const tot = (k: 'box' | 'proj') => rows.reduce((acc, r) => { for (const [s, x] of Object.entries(r[k])) acc[s] = (acc[s] ?? 0) + (x as number); return acc }, {} as Record<string, number>)
    const act = tot('box'), proj = tot('proj')
    const who = rows.filter((r) => r.started > 0).map((r) => ({ name: r.name, d: fpYard(r.box as any, weights) - fpYard(r.proj as any, weights) })).sort((a, b) => b.d - a.d)
    return { act, proj, fa: fpYard(act, weights), fp: fpYard(proj, weights), up: who.filter((x) => x.d > 3).slice(0, 3), down: who.filter((x) => x.d < -3).reverse().slice(0, 3) }
  }
  const me = side(sf.mine), them = side(sf.theirs)
  const sentence = (label: string, s: ReturnType<typeof side>) => (
    <p className="nl-line">
      <b>{label}</b> {Math.round(s.fa)} fantasy points against {Math.round(s.fp)} projected (<span className={effect(s.fa - s.fp, s.fp * 0.02)}>{signed(s.fp ? ((s.fa - s.fp) / s.fp) * 100 : 0, 0)}%</span>).
      {s.up.length > 0 && <> Above: {s.up.map((x) => `${x.name} ${signed(x.d, 0)}`).join(', ')}.</>}
      {s.down.length > 0 && <> Below: {s.down.map((x) => `${x.name} ${signed(x.d, 0)}`).join(', ')}.</>}
    </p>
  )
  const CAT_KEYS: { c: Cat; k: string }[] = [{ c: 'pts', k: 'pts' }, { c: 'reb', k: 'reb' }, { c: 'ast', k: 'ast' }, { c: 'tpm', k: 'tpm' }, { c: 'stl', k: 'stl' }, { c: 'blk', k: 'blk' }, { c: 'to', k: 'to' }]
  const shot = (b: Record<string, number>, m: string, a: string) => (b[a] ? ((b[m] / b[a]) * 100).toFixed(1) : '—')
  return (
    <Section title="Against the projection so far" hint={`the games that counted, ${sf.days.map(day).join(', ')}`}>
      {sentence('You:', me)}
      {sentence(`${v.week!.opponent?.name ?? 'Them'}:`, them)}
      {cats && (
        <table className="nl-table nl-rv">
          <thead><tr><th className="l">You</th>{CAT_KEYS.map((x) => <th key={x.c}>{LABEL[x.c]}</th>)}<th>FG%</th><th>FT%</th></tr></thead>
          <tbody>
            <tr><td className="l">Real</td>{CAT_KEYS.map((x) => <td key={x.c} className={effect(x.c === 'to' ? me.proj[x.k] - me.act[x.k] : me.act[x.k] - me.proj[x.k], Math.max(1, me.proj[x.k] * 0.05))}>{Math.round(me.act[x.k] ?? 0)}</td>)}<td>{shot(me.act, 'fgm', 'fga')}</td><td>{shot(me.act, 'ftm', 'fta')}</td></tr>
            <tr><td className="l nl-dim">Projected</td>{CAT_KEYS.map((x) => <td key={x.c} className="nl-dim">{Math.round(me.proj[x.k] ?? 0)}</td>)}<td className="nl-dim">{shot(me.proj, 'fgm', 'fga')}</td><td className="nl-dim">{shot(me.proj, 'ftm', 'fta')}</td></tr>
          </tbody>
        </table>
      )}
    </Section>
  )
}
