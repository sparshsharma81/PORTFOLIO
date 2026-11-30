import { useEffect, useState } from 'react'
import { usePortfolio } from '../context/portfolio.js'
import './Boot.css'

// A short CRT boot screen on the first visit of a session. Any key or click
// skips it, and it never shows with reduced motion.
const LINES = [
  ['SPARSH BIOS v27.0  (c) 2026 Sparsh Sharma', ''],
  ['CPU: full-stack @ 4.2 GHz, caffeine-cooled', 'OK'],
  ['Memory check: 800+ DSA problems', 'OK'],
  ['Mounting /projects (6 live apps)', 'OK'],
  ['Loading /experience/bajaj-finserv-health', 'OK'],
  ['Starting portfolio.service', 'OK'],
]
const KEY = 'sp-booted'

function alreadyBooted() {
  try {
    return sessionStorage.getItem(KEY) === '1'
  } catch {
    return false
  }
}

export default function Boot() {
  const { reduceMotion } = usePortfolio()
  const [phase, setPhase] = useState(() => (reduceMotion || alreadyBooted() ? 'gone' : 'boot'))
  const [shown, setShown] = useState(0)

  useEffect(() => {
    if (phase !== 'boot') return
    try {
      sessionStorage.setItem(KEY, '1')
    } catch {
      // Without storage it simply plays again next visit.
    }
    const timers = LINES.map((_, i) => setTimeout(() => setShown(i + 1), 160 + i * 190))
    timers.push(setTimeout(() => setPhase('off'), 160 + LINES.length * 190 + 380))
    const skip = () => setPhase('off')
    window.addEventListener('keydown', skip)
    window.addEventListener('pointerdown', skip)
    return () => {
      timers.forEach(clearTimeout)
      window.removeEventListener('keydown', skip)
      window.removeEventListener('pointerdown', skip)
    }
  }, [phase])

  useEffect(() => {
    if (phase !== 'off') return
    const id = setTimeout(() => setPhase('gone'), 700)
    return () => clearTimeout(id)
  }, [phase])

  if (phase === 'gone') return null
  return (
    <div className={`boot ${phase}`} aria-hidden="true">
      <div className="boot-screen">
        {LINES.slice(0, shown).map(([text, status]) => (
          <div className="boot-line" key={text}>
            <span>{text}</span>
            {status && <b>[ {status} ]</b>}
          </div>
        ))}
        {shown >= LINES.length && <div className="boot-line login">guest@portfolio:~$ ./start</div>}
        <span className="boot-caret" />
        <div className="boot-skip">press any key to skip</div>
      </div>
    </div>
  )
}
