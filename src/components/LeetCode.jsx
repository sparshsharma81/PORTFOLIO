import { useEffect, useMemo, useRef, useState } from 'react'
import { profile } from '../data/profile.js'
import { usePortfolio } from '../context/portfolio.js'
import { useCountUp, useLeetCode } from '../hooks/useLeetCode.js'
import Section from './Section.jsx'
import TitleBar from './TitleBar.jsx'
import './LeetCode.css'

const DAY = 86400
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const fmt = new Intl.NumberFormat('en-IN')
const rel = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })

function timeAgo(seconds) {
  const diff = seconds - Date.now() / 1000
  const abs = Math.abs(diff)
  if (abs < 3600) return rel.format(Math.round(diff / 60), 'minute')
  if (abs < DAY) return rel.format(Math.round(diff / 3600), 'hour')
  if (abs < DAY * 30) return rel.format(Math.round(diff / DAY), 'day')
  return rel.format(Math.round(diff / (DAY * 30)), 'month')
}

function dateOf(dayIndex) {
  return new Date(dayIndex * DAY * 1000)
}

function useInView(ref) {
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting) {
        setSeen(true)
        io.disconnect()
      }
    }, { threshold: 0.25 })
    io.observe(el)
    return () => io.disconnect()
  }, [ref])
  return seen
}

// ---------- solved ring ----------
function SolvedRing({ data, seen, reduceMotion }) {
  const { solved, total } = data
  const count = useCountUp(solved.all, seen, reduceMotion)
  const r = 70
  const c = 2 * Math.PI * r
  const gap = 6
  // Three arcs sized by how many of each difficulty are solved.
  const parts = ['easy', 'medium', 'hard'].map((k) => solved[k] / Math.max(solved.all, 1))
  let offset = 0
  const arcs = parts.map((p, i) => {
    const len = Math.max(p * c - gap, 0)
    const arc = { k: ['easy', 'medium', 'hard'][i], len, offset }
    offset += p * c
    return arc
  })

  return (
    <div className="lc-ring-wrap">
      <svg className="lc-ring" viewBox="0 0 180 180" role="img" aria-label={`${solved.all} problems solved`}>
        <circle className="track" cx="90" cy="90" r={r} />
        {arcs.map((a) => (
          <circle
            key={a.k}
            className={`arc ${a.k}`}
            cx="90"
            cy="90"
            r={r}
            strokeDasharray={`${seen || reduceMotion ? a.len : 0} ${c}`}
            strokeDashoffset={-a.offset}
          />
        ))}
      </svg>
      <div className="lc-ring-center">
        <b>{fmt.format(count)}</b>
        <span>/ {fmt.format(total.all)} solved</span>
      </div>
    </div>
  )
}

function DifficultyBars({ data, seen }) {
  return (
    <ul className="lc-bars">
      {['easy', 'medium', 'hard'].map((k) => {
        const s = data.solved[k]
        const t = data.total[k] || 1
        return (
          <li key={k} className={k}>
            <div className="lc-bar-head">
              <span className="lbl">{k}</span>
              <span>
                <b>{s}</b> / {t}
              </span>
            </div>
            <div className="lc-bar">
              <i style={{ width: seen ? `${Math.max((s / t) * 100, 1.5)}%` : 0 }} />
            </div>
          </li>
        )
      })}
    </ul>
  )
}

function Stat({ value, label, sub, seen, reduceMotion, suffix = '', prefix = '', decimals = 0 }) {
  const scaled = Math.round(value * 10 ** decimals)
  const n = useCountUp(scaled, seen, reduceMotion)
  const text = decimals ? (n / 10 ** decimals).toFixed(decimals) : fmt.format(n)
  return (
    <div className="lc-stat">
      <b>
        {prefix}
        {text}
        {suffix}
      </b>
      <span>{label}</span>
      {sub && <small>{sub}</small>}
    </div>
  )
}

// ---------- year heatmap ----------
function YearHeatmap({ calendar }) {
  const { weeks, months, today } = useMemo(() => {
    const counts = new Map(calendar)
    const todayIdx = Math.floor(Date.now() / 1000 / DAY)
    let start = todayIdx - 364
    start -= (start + 4) % 7 // back to Sunday (day 0 was a Thursday)
    const weeks = []
    const months = []
    for (let d = start, w = 0; d <= todayIdx; d += 7, w++) {
      const week = []
      for (let i = 0; i < 7; i++) {
        const day = d + i
        week.push(day > todayIdx ? null : { day, count: counts.get(day) ?? 0 })
      }
      weeks.push(week)
      const first = dateOf(d)
      const prev = dateOf(d - 7)
      // Label each month where it starts, skipping a label too close to the previous one.
      const lastW = months.length ? months[months.length - 1].w : -9
      if ((w === 0 || first.getUTCMonth() !== prev.getUTCMonth()) && w - lastW >= 3) {
        months.push({ w, label: MONTHS[first.getUTCMonth()] })
      } else if (first.getUTCMonth() !== prev.getUTCMonth() && months.length === 1 && w - lastW < 3) {
        // The first partial month is too narrow for a label; the new month replaces it.
        months[0] = { w, label: MONTHS[first.getUTCMonth()] }
      }
    }
    return { weeks, months, today: todayIdx }
  }, [calendar])

  const level = (n) => (n === 0 ? '' : n < 3 ? 'l1' : n < 6 ? 'l2' : n < 11 ? 'l3' : 'l4')

  return (
    <div className="lc-heat-scroll">
      <div className="lc-heat" style={{ '--weeks': weeks.length }}>
        <div className="lc-months" aria-hidden="true">
          {months.map((m) => (
            <span key={`${m.w}-${m.label}`} style={{ gridColumn: m.w + 1 }}>
              {m.label}
            </span>
          ))}
        </div>
        <div className="lc-days">
          {weeks.map((week, w) =>
            week.map((cell, i) =>
              cell ? (
                <span
                  key={`${w}-${i}`}
                  className={`hc ${level(cell.count)}${cell.day === today ? ' today' : ''}`}
                  style={{ gridColumn: w + 1, gridRow: i + 1, '--i': w }}
                  title={`${cell.count} submission${cell.count === 1 ? '' : 's'} on ${dateOf(cell.day).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}`}
                />
              ) : null,
            ),
          )}
        </div>
      </div>
    </div>
  )
}

export default function LeetCode() {
  const { reduceMotion } = usePortfolio()
  const { data, live } = useLeetCode()
  const ref = useRef(null)
  const seen = useInView(ref)

  const todayIdx = Math.floor(Date.now() / 1000 / DAY)
  const todayCount = data.calendar.find(([d]) => d === todayIdx)?.[1] ?? 0
  const maxTopic = data.topics[0]?.solved || 1
  const updated = new Date(data.fetchedAt)

  return (
    <Section id="leetcode" command={`leetcode --stats ${data.username}`} subtitle="Pulled live from leetcode.com">
      <div className={seen ? 'lc seen' : 'lc'} ref={ref}>
        <div className={live ? 'lc-status live' : 'lc-status'}>
          <span className="dot" />
          {live ? 'live' : 'snapshot'} · updated{' '}
          {live ? timeAgo(updated.getTime() / 1000) : updated.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}
          {todayCount > 0 && <span className="today-pill">{todayCount} submissions today</span>}
          <a href={profile.leetcode.url} target="_blank" rel="noopener noreferrer">
            leetcode.com/u/{data.username} →
          </a>
        </div>

        <div className="lc-top">
          <div className="lc-card lc-solved">
            <TitleBar title="solved.sh" />
            <div className="lc-solved-body">
              <SolvedRing data={data} seen={seen} reduceMotion={reduceMotion} />
              <DifficultyBars data={data} seen={seen} />
            </div>
          </div>

          <div className="lc-stats">
            {data.ranking && <Stat value={data.ranking} prefix="#" label="global ranking" seen={seen} reduceMotion={reduceMotion} />}
            {data.acceptance != null && (
              <Stat value={data.acceptance} decimals={1} suffix="%" label="acceptance rate" sub={`${fmt.format(data.submissions)} accepted submissions`} seen={seen} reduceMotion={reduceMotion} />
            )}
            <Stat value={data.activeDays} label="active days" sub="in the last 12 months" seen={seen} reduceMotion={reduceMotion} />
            <Stat value={data.streak.max} suffix=" days" label="longest streak" sub={data.streak.current > 1 ? `current: ${data.streak.current} days` : 'solving almost every day'} seen={seen} reduceMotion={reduceMotion} />
            {data.contest && (
              <Stat value={data.contest.rating} label="contest rating" sub={`${data.contest.attended} contests · top ${data.contest.topPercentage}%`} seen={seen} reduceMotion={reduceMotion} />
            )}
            {data.languages[0] && (
              <Stat value={data.languages[0].solved} label={`solved in ${data.languages[0].name}`} sub="my interview language" seen={seen} reduceMotion={reduceMotion} />
            )}
          </div>
        </div>

        <div className="lc-card lc-year">
          <TitleBar title="submissions --last 365d" />
          <div className="lc-year-body">
            <YearHeatmap calendar={data.calendar} />
            <div className="lc-legend" aria-hidden="true">
              less <span className="hc" />
              <span className="hc l1" />
              <span className="hc l2" />
              <span className="hc l3" />
              <span className="hc l4" /> more
            </div>
          </div>
        </div>

        <div className="lc-bottom">
          <div className="lc-card lc-recent">
            <TitleBar title="tail -f accepted.log" />
            <ol>
              {data.recent.slice(0, 12).map((s) => (
                <li key={`${s.slug}-${s.ts}`}>
                  <span className="ok">AC</span>
                  <a href={`https://leetcode.com/problems/${s.slug}/`} target="_blank" rel="noopener noreferrer">
                    {s.id && <span className="num">{s.id}.</span>} {s.title}
                  </a>
                  {s.difficulty && <span className={`diff ${s.difficulty.toLowerCase()}`}>{s.difficulty}</span>}
                  <span className="when">{timeAgo(s.ts)}</span>
                </li>
              ))}
            </ol>
          </div>

          <div className="lc-side">
            <div className="lc-card lc-topics">
              <TitleBar title="top topics" />
              <ul>
                {data.topics.slice(0, 8).map((t, i) => (
                  <li key={t.name} style={{ '--d': `${i * 60}ms` }}>
                    <span className="topic">{t.name}</span>
                    <span className="tbar">
                      <i style={{ width: seen ? `${(t.solved / maxTopic) * 100}%` : 0 }} />
                    </span>
                    <b>{t.solved}</b>
                  </li>
                ))}
              </ul>
            </div>

            {data.badges.length > 0 && (
              <div className="lc-card lc-badges">
                <TitleBar title={`badges (${data.badges.length})`} />
                <ul>
                  {data.badges.slice(0, 8).map((b) => (
                    <li key={b.name} title={`${b.name} · ${b.date}`}>
                      <img src={b.icon} alt={b.name} loading="lazy" referrerPolicy="no-referrer" width="44" height="44" />
                      <span>{b.name.replace(' Badge', '')}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      </div>
    </Section>
  )
}
