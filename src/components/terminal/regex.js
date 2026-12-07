// Regular expressions typed by visitors (grep, sed, awk, [[ =~ ]]).
// POSIX syntax is translated to JavaScript, and patterns that could
// backtrack forever (and freeze the tab) are refused up front.

const CLASSES = {
  alpha: 'a-zA-Z',
  digit: '0-9',
  alnum: 'a-zA-Z0-9',
  upper: 'A-Z',
  lower: 'a-z',
  space: '\\s',
  blank: ' \\t',
  punct: '!-\\/:-@\\[-`{-~',
  xdigit: '0-9A-Fa-f',
  word: '\\w',
  cntrl: '\\x00-\\x1f',
  print: '\\x20-\\x7e',
  graph: '\\x21-\\x7e',
}

const posixClasses = (p) => p.replace(/\[:(\w+):\]/g, (m, name) => CLASSES[name] ?? m)

/** Basic regular expressions: \( \) \{ \} \+ \? \| are the operators; bare ones are literal. */
export function breToJs(p) {
  let out = ''
  for (let i = 0; i < p.length; i++) {
    const c = p[i]
    if (c === '\\' && i + 1 < p.length) {
      const n = p[++i]
      out += '(){}+?|'.includes(n) ? n : `\\${n}`
    } else if ('(){}+?|'.includes(c)) out += `\\${c}`
    else out += c
  }
  return posixClasses(out)
}

export const ereToJs = (p) => posixClasses(p)

// (a+)+, (.*)*, (x*){9}: a quantified group that itself repeats.
const NESTED = /\((?:[^()\\]|\\.)*[+*}](?:[^()\\]|\\.)*\)\s*[+*{]/
const QUANTIFIED_GROUP = /\(([^()]*)\)\s*[+*{]/g

function risky(src) {
  if (NESTED.test(src)) return true
  // (a|a)*, (a|ab)+: repeated alternatives that can match the same text.
  for (const m of src.matchAll(QUANTIFIED_GROUP)) {
    const alts = m[1].replace(/^\?:/, '').split('|')
    if (alts.length < 2) continue
    const firsts = alts.map((a) => a[0] ?? '')
    if (firsts.some((f) => f === '' || f === '.' || f === '\\' || f === '[')) return true
    if (new Set(firsts).size !== firsts.length) return true
  }
  return false
}

/** Builds a RegExp, refusing patterns that could hang the browser. Throws with a message. */
export function safeRegExp(src, flags = '') {
  if (src.length > 1000) throw new Error('regular expression too long (sandbox limit)')
  if (risky(src)) throw new Error('regular expression too complex: it could backtrack forever (sandbox limit)')
  try {
    return new RegExp(src, flags)
  } catch {
    throw new Error('Invalid regular expression')
  }
}

/** Longest line a regex is run against; longer lines are matched on their first part. */
export const MATCH_LIMIT = 20000
