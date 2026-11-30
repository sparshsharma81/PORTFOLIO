import { usePortfolio } from '../context/portfolio.js'

export default function Footer() {
  const { isMac } = usePortfolio()
  return (
    <footer className="footer">
      <div className="wrap">
        <span>© 2026 Sparsh Sharma</span>
        <span>
          Press <kbd>{isMac ? '⌘K' : 'Ctrl K'}</kbd> to jump anywhere
        </span>
        <span className="keys">
          <kbd>g</kbd> <kbd>w</kbd> work · <kbd>g</kbd> <kbd>l</kbd> leetcode · <kbd>g</kbd> <kbd>c</kbd> contact · <kbd>t</kbd> theme
        </span>
      </div>
    </footer>
  )
}
