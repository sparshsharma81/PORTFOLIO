import { useContext, useEffect, useRef } from 'react'
import { PortfolioContext } from '../context/portfolio.js'

// Mounts the three.js hero background. three.js is fetched after first paint,
// and nothing renders if WebGL is unavailable.
export default function HeroScene() {
  const { reduceMotion } = useContext(PortfolioContext)
  const ref = useRef(null)
  const sceneRef = useRef(null)
  const reduceRef = useRef(reduceMotion)

  useEffect(() => {
    let cancelled = false
    import('../lib/heroScene.js')
      .then(({ createHeroScene }) => {
        if (cancelled || !ref.current) return
        try {
          sceneRef.current = createHeroScene(ref.current, { reduceMotion: reduceRef.current })
          ref.current.classList.add('ready')
        } catch {
          // No WebGL (old GPU, disabled in settings): the page works fine without it.
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
      sceneRef.current?.dispose()
      sceneRef.current = null
    }
  }, [])

  useEffect(() => {
    reduceRef.current = reduceMotion
    sceneRef.current?.setReduceMotion(reduceMotion)
  }, [reduceMotion])

  return <div className="hero-scene" ref={ref} aria-hidden="true" />
}
