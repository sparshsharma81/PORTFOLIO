import { useEffect, useState } from 'react'
import snapshot from '../data/leetcode-snapshot.json'

// Starts with the saved snapshot (instant, works offline) and swaps in live
// numbers from /api/leetcode once they arrive.
export function useLeetCode() {
  const [state, setState] = useState({ data: snapshot, live: false })

  useEffect(() => {
    let cancelled = false
    fetch('/api/leetcode')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((data) => {
        if (!cancelled && data?.solved?.all) setState({ data, live: true })
      })
      .catch(() => {
        // Keep showing the snapshot.
      })
    return () => {
      cancelled = true
    }
  }, [])

  return state
}

// Counts a number up from 0 the first time `start` becomes true.
export function useCountUp(value, start, reduceMotion, duration = 1400) {
  const [shown, setShown] = useState(reduceMotion ? value : 0)

  useEffect(() => {
    if (!start || reduceMotion) {
      if (reduceMotion) setShown(value)
      return
    }
    let raf = 0
    const t0 = performance.now()
    const tick = (now) => {
      const t = Math.min((now - t0) / duration, 1)
      const eased = 1 - Math.pow(1 - t, 4)
      setShown(Math.round(value * eased))
      if (t < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [value, start, reduceMotion, duration])

  return shown
}
