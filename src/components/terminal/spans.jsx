// Coloured text for terminal output. Class names map to theme colours in Terminal.css.

export function A({ children }) {
  return <span className="a">{children}</span>
}

export function C({ children }) {
  return <span className="c">{children}</span>
}

export function M({ children }) {
  return <span className="m">{children}</span>
}

export function R({ children }) {
  return <span className="r">{children}</span>
}

export function V({ children }) {
  return <span className="v">{children}</span>
}

/**
 * The shell prompt: user@host:path$ (or # for root). A custom PS1 is shown
 * as plain text, the way bash would print it.
 */
export function Prompt({ path = '~', user = 'sparsh', host = 'portfolio', root = false, custom }) {
  if (custom !== undefined) return <span className={root ? 'p p-root' : 'p'}>{custom.trimEnd()}</span>
  return (
    <span className={root ? 'p p-root' : 'p'}>
      <b>{user}</b>@{host}:{path}
      {root ? '#' : '$'}
    </span>
  )
}

const ESC = String.fromCharCode(27)
const ESCAPE_SPLIT = new RegExp(`(${ESC}\\[[\\d;]*[A-Za-z])`)
const ESCAPE_CODE = new RegExp(`^${ESC}\\[([\\d;]*)([A-Za-z])$`)

const SGR = { 30: 'm', 31: 'r', 32: 'c', 33: 'a', 34: 'c', 35: 'v', 36: 'c', 37: 'o', 90: 'm', 91: 'r', 92: 'c', 93: 'a', 94: 'c', 95: 'v', 96: 'c', 97: 'o' }

/** Renders ANSI colour codes (echo -e "\e[31mred\e[0m") as coloured spans. */
export function Ansi({ text }) {
  if (!text.includes('\u001b[')) return text
  const parts = []
  let cls = null
  let bold = false
  let key = 0
  for (const piece of text.split(ESCAPE_SPLIT)) {
    const m = ESCAPE_CODE.exec(piece)
    if (m) {
      if (m[2] !== 'm') continue
      for (const code of (m[1] || '0').split(';').map(Number)) {
        if (code === 0) {
          cls = null
          bold = false
        } else if (code === 1) bold = true
        else if (code === 22) bold = false
        else if (code === 39) cls = null
        else if (SGR[code]) cls = SGR[code]
      }
      continue
    }
    if (!piece) continue
    parts.push(
      cls || bold ? (
        <span key={key++} className={cls ?? undefined} style={bold ? { fontWeight: 600 } : undefined}>
          {piece}
        </span>
      ) : (
        piece
      ),
    )
  }
  return <>{parts}</>
}
