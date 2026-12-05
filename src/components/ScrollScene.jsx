import { useContext, useEffect, useRef } from 'react'
import { PortfolioContext } from '../context/portfolio.js'

// The three.js particle field behind the sections below the hero, morphing
// into a new shape per section as you scroll. Fetched after first paint, skipped
// for reduced motion, and nothing renders if WebGL is unavailable.
export default function ScrollScene() {
  const { reduceMotion } = useContext(PortfolioContext)
  const ref = useRef(null)

  useEffect(() => {
    if (reduceMotion) return
    let cancelled = false
    let scene = null
    // Let the hero (and its own scene) load first.
    const start = () =>
      import('../lib/scrollScene.js')
        .then(({ createScrollScene }) => {
          if (cancelled || !ref.current) return
          try {
            scene = createScrollScene(ref.current)
          } catch {
            // No WebGL: the page works fine without it.
          }
        })
        .catch(() => {})
    const idle = window.requestIdleCallback ?? ((fn) => setTimeout(fn, 600))
    const cancelIdle = window.cancelIdleCallback ?? clearTimeout
    const handle = idle(start, { timeout: 2500 })
    return () => {
      cancelled = true
      cancelIdle(handle)
      scene?.dispose()
    }
  }, [reduceMotion])

  return <div className="scroll-scene" ref={ref} aria-hidden="true" />
}
