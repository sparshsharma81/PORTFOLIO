// The shell: a small bash. A line is lexed and parsed into a syntax tree,
// then run asynchronously, so long jobs can stream output, sleep, ask for a
// password and be stopped with Ctrl+C. Everything runs against the in-memory
// machine (fs.js, machine.js): no command can reach the page, the network or
// the visitor's computer, and every loop yields so the tab stays responsive.

import { isValidElement } from 'react'
import { M, R } from './spans.jsx'
import {
  HOME,
  absPath,
  accounts,
  can,
  cannotModify,
  addChild,
  dict,
  displayPath,
  getNode,
  homeOf,
  installBins,
  isRoot,
  lookup,
  newNode,
  readText,
  resolvePath,
  textLines,
  writeContent,
} from './fs.js'
import { createVm, note, raise, stopAll } from './machine.js'
import { arithEval } from './arith.js'
import { createBuiltins, KEYWORDS } from './builtins.jsx'

import {
  ExitSignal,
  ExpandError,
  Incomplete,
  Interrupt,
  LimitError,
  LoopSignal,
  ReturnSignal,
  SyntaxErr,
  isControl,
} from './signals.js'


const MAX_VAR = 1024 * 1024
const MAX_ARGS = 128 * 1024
const MAX_CAPTURE_LINES = 200000
const MAX_PIPE_WRITES = 10000
const MAX_CAPTURE_CHARS = 4 * 1024 * 1024
const MAX_FUNC_DEPTH = 200
const MAX_LINE = 64 * 1024

// ---------- the shell state ----------

export const DEFAULT_PS1 = '\\u@\\h:\\w\\$ '
const PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'

export function defaultEnv(sh, user) {
  const home = homeOf(sh, user)
  return dict({
    USER: user,
    LOGNAME: user,
    HOME: home,
    SHELL: '/bin/bash',
    TERM: 'xterm-256color',
    LANG: 'en_IN.UTF-8',
    EDITOR: 'vim',
    PATH,
    SHLVL: '1',
    PS1: DEFAULT_PS1,
    PWD: home,
  })
}

const EXPORTED = ['USER', 'LOGNAME', 'HOME', 'SHELL', 'TERM', 'LANG', 'EDITOR', 'PATH', 'SHLVL', 'PWD', 'OLDPWD']

export function createShell() {
  const sh = {
    vm: createVm(),
    get fs() {
      return this.vm.fs
    },
    user: 'sparsh',
    cwd: [...HOME],
    prevCwd: null,
    env: dict(),
    exported: new Set(EXPORTED),
    aliases: dict(),
    funcs: dict(),
    history: [],
    lastCode: 0,
    lastBg: null,
    pid: 1042,
    sessions: [],
    positional: ['-bash'],
    opts: { x: false, u: false },
    dirStack: [],
    startedAt: Date.now(),
    git: { branch: 'main', staged: new Set(), commits: [] },
  }
  sh.env = defaultEnv(sh, 'sparsh')
  return sh
}

/** Home directory segments for the current user (for ~ in the prompt). */
export const homeSegs = (sh) => resolvePath([], homeOf(sh, sh.user))

/** What the prompt shows: user, host, path and whether PS1 was customised. */
export function promptInfo(sh) {
  const path = displayPath(sh.cwd, homeSegs(sh))
  const ps1 = sh.env.PS1 ?? ''
  if (ps1 === DEFAULT_PS1) return { user: sh.user, host: sh.vm.hostname, path, root: isRoot(sh) }
  const text = ps1.replace(/\\([uhHwW$n\\])/g, (_, c) =>
    ({
      u: sh.user,
      h: sh.vm.hostname.split('.')[0],
      H: sh.vm.hostname,
      w: path,
      W: sh.cwd.length ? sh.cwd[sh.cwd.length - 1] : '/',
      $: isRoot(sh) ? '#' : '$',
      n: ' ',
      '\\': '\\',
    })[c],
  )
  return { custom: text, root: isRoot(sh), path }
}

// ---------- output ----------

/** Plain text of a printed line, React nodes included (used by pipes and redirects). */
export function toText(node) {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(toText).join('')
  if (isValidElement(node)) return toText(node.props.children)
  return ''
}

function screenOut(sh) {
  return {
    tty: true,
    write(lines) {
      if (lines.length) sh.vm.tty?.print(lines)
    },
    clear() {
      sh.vm.tty?.clear()
    },
  }
}

function screenErr(sh) {
  return {
    tty: true,
    write(lines) {
      if (lines.length) sh.vm.tty?.print(lines.map((l) => (typeof l === 'string' ? <R>{l}</R> : l)))
    },
  }
}

/** Thrown at a writer whose pipe is full: like SIGPIPE, the reader takes what was written. */
class PipeFull extends LimitError {}

export function captureSink({ pipe = false } = {}) {
  let chars = 0
  let writes = 0
  const sink = {
    tty: false,
    lines: [],
    write(items) {
      writes++
      for (const item of items) {
        for (const l of toText(item).split('\n')) {
          sink.lines.push(l)
          chars += l.length
        }
      }
      // A loop writing into a pipe forever (`yes`-style) is cut off like SIGPIPE would.
      const full = sink.lines.length > MAX_CAPTURE_LINES || chars > MAX_CAPTURE_CHARS || (pipe && writes > MAX_PIPE_WRITES)
      if (full) {
        if (pipe) throw new PipeFull()
        throw new LimitError('output too large for a substitution (sandbox limit)')
      }
    },
  }
  return sink
}

const nullSink = () => ({ tty: false, write() {} })

// ---------- lexer ----------

const OPS = ['&&', '||', ';;', '&>>', '&>', '>>', '>&', '<<<', '<<', '|&', '<', '>', '|', '&', ';', '(', ')']
const META = new Set([' ', '\t', '\r', '\n', '|', '&', ';', '<', '>', '(', ')'])
const REDIR = new Set(['<', '>', '>>', '&>', '&>>', '>&', '<<<', '<<'])

export function lex(src) {
  const toks = []
  let i = 0
  while (i < src.length) {
    const ch = src[i]
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      i++
      continue
    }
    if (ch === '\\' && src[i + 1] === '\n') {
      i += 2
      continue
    }
    if (ch === '\n') {
      toks.push({ type: 'op', value: '\n', start: i, end: i + 1 })
      i++
      continue
    }
    if (ch === '#') {
      while (i < src.length && src[i] !== '\n') i++
      continue
    }
    const io = /^(\d)(>>|>&|>|<)/.exec(src.slice(i, i + 4))
    if (io) {
      toks.push({ type: 'op', value: io[2], fd: Number(io[1]), start: i, end: i + io[0].length })
      i += io[0].length
      continue
    }
    const op = OPS.find((o) => src.startsWith(o, i))
    if (op) {
      toks.push({ type: 'op', value: op, start: i, end: i + op.length })
      i += op.length
      continue
    }
    const [word, next] = lexWord(src, i)
    toks.push(word)
    i = next
  }
  return toks
}

function lexWord(src, i, meta = true) {
  const start = i
  const parts = []
  let lit = ''
  const flush = () => {
    if (lit) parts.push({ t: 'lit', v: lit, q: false })
    lit = ''
  }
  while (i < src.length) {
    const c = src[i]
    if (meta && META.has(c)) break
    if (c === '\\') {
      if (i + 1 >= src.length) throw new Incomplete()
      if (src[i + 1] !== '\n') {
        flush()
        parts.push({ t: 'lit', v: src[i + 1], q: true })
      }
      i += 2
      continue
    }
    if (c === "'") {
      const end = src.indexOf("'", i + 1)
      if (end === -1) throw new Incomplete()
      flush()
      parts.push({ t: 'lit', v: src.slice(i + 1, end), q: true })
      i = end + 1
      continue
    }
    if (c === '"') {
      flush()
      const [ps, next] = lexDouble(src, i + 1, true)
      parts.push(...ps)
      i = next
      continue
    }
    if (c === '$') {
      const [p, next] = lexDollar(src, i, false)
      if (p) {
        flush()
        parts.push(p)
      } else lit += '$'
      i = next
      continue
    }
    if (c === '`') {
      const end = findBacktick(src, i + 1)
      flush()
      parts.push({ t: 'sub', src: src.slice(i + 1, end).replace(/\\([`$\\])/g, '$1'), q: false })
      i = end + 1
      continue
    }
    if (c === '~' && i === start) {
      let j = i + 1
      while (j < src.length && /[\w.-]/.test(src[j])) j++
      if (j >= src.length || META.has(src[j]) || src[j] === '/') {
        parts.push({ t: 'tilde', user: src.slice(i + 1, j) })
        i = j
        continue
      }
    }
    lit += c
    i++
  }
  flush()
  return [{ type: 'word', parts, start, end: i, raw: src.slice(start, i) }, i]
}

/** Parses the inside of "..." (or a whole string when !closing) into parts. */
function lexDouble(src, i, closing) {
  const parts = []
  let lit = ''
  const flush = () => {
    if (lit) parts.push({ t: 'lit', v: lit, q: true })
    lit = ''
  }
  while (i < src.length && !(closing && src[i] === '"')) {
    const c = src[i]
    if (c === '\\' && i + 1 < src.length) {
      const n = src[i + 1]
      if ('$`"\\\n'.includes(n)) {
        if (n !== '\n') lit += n
        i += 2
      } else {
        lit += c
        i++
      }
      continue
    }
    if (c === '$') {
      const [p, next] = lexDollar(src, i, true)
      if (p) {
        flush()
        parts.push(p)
      } else lit += '$'
      i = next
      continue
    }
    if (c === '`') {
      const end = findBacktick(src, i + 1)
      flush()
      parts.push({ t: 'sub', src: src.slice(i + 1, end).replace(/\\([`$\\])/g, '$1'), q: true })
      i = end + 1
      continue
    }
    lit += c
    i++
  }
  if (closing && i >= src.length) throw new Incomplete()
  flush()
  if (!parts.length) parts.push({ t: 'lit', v: '', q: true })
  return [parts, closing ? i + 1 : i]
}

function findBacktick(src, i) {
  for (; i < src.length; i++) {
    if (src[i] === '\\') i++
    else if (src[i] === '`') return i
  }
  throw new Incomplete()
}

/** Index of the ) matching the ( at `open`, skipping quotes. */
function matchParen(src, open) {
  let depth = 0
  for (let k = open; k < src.length; k++) {
    const c = src[k]
    if (c === '\\') {
      k++
      continue
    }
    if (c === "'") {
      const e = src.indexOf("'", k + 1)
      if (e === -1) throw new Incomplete()
      k = e
      continue
    }
    if (c === '"') {
      k++
      while (k < src.length && src[k] !== '"') {
        if (src[k] === '\\') k++
        k++
      }
      if (k >= src.length) throw new Incomplete()
      continue
    }
    if (c === '(') depth++
    else if (c === ')' && --depth === 0) return k
  }
  throw new Incomplete()
}

function lexDollar(src, i, q) {
  const n = src[i + 1]
  if (n === '(') {
    const end = matchParen(src, i + 1)
    if (src[i + 2] === '(' && src[end - 1] === ')') return [{ t: 'arith', src: src.slice(i + 3, end - 1), q }, end + 1]
    return [{ t: 'sub', src: src.slice(i + 2, end), q }, end + 1]
  }
  if (n === '{') {
    let depth = 0
    let k = i + 1
    for (; k < src.length; k++) {
      if (src[k] === '\\') k++
      else if (src[k] === '{') depth++
      else if (src[k] === '}' && --depth === 0) break
    }
    if (k >= src.length) throw new Incomplete()
    return [braceParam(src.slice(i + 2, k), q), k + 1]
  }
  const name = /^[A-Za-z_]\w*/.exec(src.slice(i + 1, i + 256))
  if (name) return [{ t: 'var', name: name[0], q }, i + 1 + name[0].length]
  if (n && /[0-9@*#?$!-]/.test(n)) return [{ t: 'var', name: n, q }, i + 2]
  if (n === "'" && !q) {
    let v = ''
    let k = i + 2
    for (; k < src.length && src[k] !== "'"; k++) {
      if (src[k] === '\\' && k + 1 < src.length) {
        const e = src[++k]
        v += { n: '\n', t: '\t', r: '\r', a: '\u0007', e: '\u001b', 0: '\0', '\\': '\\', "'": "'", '"': '"' }[e] ?? `\\${e}`
      } else v += src[k]
    }
    if (k >= src.length) throw new Incomplete()
    return [{ t: 'lit', v, q: true }, k + 1]
  }
  return [null, i + 1]
}

function braceParam(inner, q) {
  if (/^#([A-Za-z_]\w*|\d+|[@*#?])$/.test(inner)) return { t: 'var', name: inner.slice(1), op: 'len', q }
  const m = /^([A-Za-z_]\w*|\d+|[@*#?$!-])(.*)$/s.exec(inner)
  if (!m) return { t: 'bad', src: inner }
  if (!m[2]) return { t: 'var', name: m[1], q }
  const op = /^(:-|:=|:\+|:\?|-|=|\+|\?|##|#|%%|%|\/\/|\/|:)(.*)$/s.exec(m[2])
  if (!op) return { t: 'bad', src: inner }
  return { t: 'var', name: m[1], op: op[1], arg: op[2], q }
}

// ---------- parser ----------

const plain = (t) => (t?.type === 'word' && t.parts.length === 1 && t.parts[0].t === 'lit' && !t.parts[0].q ? t.parts[0].v : null)

/** Parses a whole program. Throws Incomplete when more input could finish it. */
export function parse(src) {
  if (src.length > MAX_LINE) throw new SyntaxErr('line too long (sandbox limit)')
  const toks = lex(src)
  let i = 0
  const peek = (k = 0) => toks[i + k]
  const isOp = (v, t = peek()) => t?.type === 'op' && t.value === v
  const isWord = (v, t = peek()) => plain(t) === v
  const fail = (t) => {
    if (!t) throw new Incomplete()
    const shown = t.type === 'op' ? (t.value === '\n' ? 'newline' : t.value) : t.raw
    throw new SyntaxErr(`syntax error near unexpected token \`${shown}'`)
  }
  const expect = (v) => (isWord(v) ? i++ : fail(peek()))
  const expectOp = (v) => (isOp(v) ? i++ : fail(peek()))
  const skipNl = () => {
    while (isOp('\n')) i++
  }
  const nonEmpty = (l) => {
    if (!l.items.length) fail(peek())
    return l
  }
  const STOP_OPS = new Set([')', ';;'])

  function list(stops) {
    const items = []
    for (;;) {
      skipNl()
      const t = peek()
      if (!t || (t.type === 'op' && STOP_OPS.has(t.value)) || stops.includes(plain(t))) break
      const node = andOr()
      const last = toks[i - 1]
      let bg = false
      const sep = peek()
      if (isOp('&')) {
        bg = true
        i++
      } else if (isOp(';') || isOp('\n')) i++
      else if (sep && !(sep.type === 'op' && STOP_OPS.has(sep.value)) && !stops.includes(plain(sep))) fail(sep)
      items.push({ node, bg, src: src.slice(t.start, last.end) })
    }
    return { t: 'list', items }
  }

  function andOr() {
    const first = pipeline()
    const rest = []
    while (isOp('&&') || isOp('||')) {
      const op = toks[i++].value
      skipNl()
      rest.push({ op, node: pipeline() })
    }
    return rest.length ? { t: 'andor', first, rest } : first
  }

  function pipeline() {
    let bang = false
    if (isWord('!')) {
      bang = true
      i++
    }
    const cmds = [command()]
    while (isOp('|') || isOp('|&')) {
      if (toks[i++].value === '|&') cmds[cmds.length - 1].pipeErr = true
      skipNl()
      cmds.push(command())
    }
    return cmds.length === 1 && !bang ? cmds[0] : { t: 'pipe', cmds, bang }
  }

  function command() {
    const t = peek()
    if (!t) throw new Incomplete()
    if (t.type === 'op') {
      if (t.value === '(') {
        if (isOp('(', peek(1))) return redirs({ t: 'arith', expr: rawArith() })
        i++
        const body = list([])
        if (!peek()) throw new Incomplete()
        expectOp(')')
        if (!body.items.length) fail(toks[i - 1])
        return redirs({ t: 'subshell', body })
      }
      if (!REDIR.has(t.value)) fail(t)
      return simple()
    }
    const w = plain(t)
    switch (w) {
      case '{': {
        i++
        const body = nonEmpty(list(['}']))
        expect('}')
        return redirs({ t: 'group', body })
      }
      case 'if':
        return ifCmd()
      case 'for':
        return forCmd()
      case 'while':
      case 'until':
        return whileCmd(w === 'until')
      case 'case':
        return caseCmd()
      case 'function': {
        i++
        const name = plain(peek())
        if (!name) fail(peek())
        i++
        if (isOp('(') && isOp(')', peek(1))) i += 2
        skipNl()
        return funcDef(name, t)
      }
      case 'then':
      case 'else':
      case 'elif':
      case 'fi':
      case 'do':
      case 'done':
      case '}':
      case 'esac':
        fail(t)
    }
    if (w && /^[^$`'"\\=]+$/.test(w) && isOp('(', peek(1)) && isOp(')', peek(2))) {
      i += 3
      skipNl()
      return funcDef(w, t)
    }
    return simple()
  }

  function funcDef(name, startTok) {
    const t = peek()
    if (!t) throw new Incomplete()
    const ok = ['{', 'if', 'for', 'while', 'until', 'case'].includes(plain(t)) || isOp('(')
    if (!ok) fail(t)
    const body = command()
    return { t: 'func', name, body, src: src.slice(startTok.start, toks[i - 1].end) }
  }

  function rawArith() {
    const start = peek().start + 2
    let depth = 0
    let k = start
    for (; k < src.length; k++) {
      if (src[k] === '(') depth++
      else if (src[k] === ')') {
        if (depth === 0) {
          if (src[k + 1] !== ')') fail(peek())
          break
        }
        depth--
      }
    }
    if (k >= src.length) throw new Incomplete()
    while (peek() && peek().start < k + 2) i++
    return src.slice(start, k)
  }

  function ifCmd() {
    i++
    const clauses = []
    const cond = nonEmpty(list(['then']))
    expect('then')
    clauses.push({ cond, body: nonEmpty(list(['elif', 'else', 'fi'])) })
    let otherwise = null
    for (;;) {
      if (isWord('elif')) {
        i++
        const c = nonEmpty(list(['then']))
        expect('then')
        clauses.push({ cond: c, body: nonEmpty(list(['elif', 'else', 'fi'])) })
        continue
      }
      if (isWord('else')) {
        i++
        otherwise = nonEmpty(list(['fi']))
      }
      break
    }
    expect('fi')
    return redirs({ t: 'if', clauses, otherwise })
  }

  function forCmd() {
    i++
    if (isOp('(') && isOp('(', peek(1))) {
      const [init = '', cond = '', step = ''] = rawArith().split(';')
      if (isOp(';') || isOp('\n')) i++
      skipNl()
      expect('do')
      const body = nonEmpty(list(['done']))
      expect('done')
      return redirs({ t: 'cfor', init, cond, step, body })
    }
    const t = peek()
    if (!t) throw new Incomplete()
    const name = plain(t)
    if (!name || !/^[A-Za-z_]\w*$/.test(name)) throw new SyntaxErr(`\`${t.raw ?? t.value}': not a valid identifier`)
    i++
    skipNl()
    let items = null
    if (isWord('in')) {
      i++
      items = []
      while (peek()?.type === 'word') items.push(toks[i++])
    }
    if (isOp(';') || isOp('\n')) i++
    skipNl()
    expect('do')
    const body = nonEmpty(list(['done']))
    expect('done')
    return redirs({ t: 'for', name, items, body })
  }

  function whileCmd(until) {
    i++
    const cond = nonEmpty(list(['do']))
    expect('do')
    const body = nonEmpty(list(['done']))
    expect('done')
    return redirs({ t: 'while', cond, body, until })
  }

  function caseCmd() {
    i++
    const subject = peek()
    if (subject?.type !== 'word') fail(subject)
    i++
    skipNl()
    expect('in')
    const arms = []
    for (;;) {
      skipNl()
      if (isWord('esac')) break
      if (!peek()) throw new Incomplete()
      if (isOp('(')) i++
      const pats = []
      for (;;) {
        const p = peek()
        if (p?.type !== 'word') fail(p)
        pats.push(p)
        i++
        if (isOp('|')) {
          i++
          continue
        }
        break
      }
      expectOp(')')
      const body = list(['esac'])
      arms.push({ pats, body })
      if (isOp(';;')) i++
      else if (!isWord('esac')) fail(peek())
    }
    expect('esac')
    return redirs({ t: 'case', subject, arms })
  }

  function redir() {
    const op = toks[i++]
    if (op.value === '<<') throw new SyntaxErr('here-documents (<<) are not supported in this terminal; use <<< or a pipe')
    const target = peek()
    if (!target) fail({ type: 'op', value: '\n' })
    if (target.type !== 'word') fail(target)
    i++
    return { op: op.value, fd: op.fd, target }
  }

  function redirs(n) {
    n.redirs = []
    while (peek()?.type === 'op' && REDIR.has(peek().value)) n.redirs.push(redir())
    return n
  }

  function simple() {
    const n = { t: 'simple', assigns: [], words: [], redirs: [], start: peek().start }
    let end = n.start
    for (;;) {
      const t = peek()
      if (!t) break
      if (t.type === 'op') {
        if (!REDIR.has(t.value)) break
        const r = redir()
        n.redirs.push(r)
        end = r.target.end
        continue
      }
      if (!n.words.length && isAssign(t)) n.assigns.push(t)
      else n.words.push(t)
      end = t.end
      i++
    }
    if (!n.words.length && !n.assigns.length && !n.redirs.length) fail(peek())
    n.src = src.slice(n.start, end)
    return n
  }

  const program = list([])
  if (peek()) fail(peek())
  return program
}

const isAssign = (t) => t.parts[0]?.t === 'lit' && !t.parts[0].q && /^[A-Za-z_]\w*=/.test(t.parts[0].v)

// ---------- expansion ----------

const IFS_WS = /[ \t\n]+/

export function globToRegex(pat, anchored = true) {
  let re = ''
  for (let i = 0; i < pat.length; i++) {
    const c = pat[i]
    if (c === '\\') re += escapeRe(pat[++i] ?? '\\')
    else if (c === '*') re += '.*'
    else if (c === '?') re += '.'
    else if (c === '[') {
      const end = pat.indexOf(']', i + 2)
      if (end === -1) re += '\\['
      else {
        let cls = pat.slice(i + 1, end)
        if (cls[0] === '!' || cls[0] === '^') cls = '^' + cls.slice(1)
        re += '[' + cls.replace(/\\/g, '\\\\').replace(/\[/g, '\\[') + ']'
        i = end
      }
    } else re += escapeRe(c)
  }
  try {
    return new RegExp(anchored ? `^${re}$` : re, 's')
  } catch {
    return new RegExp(`^${escapeRe(pat)}$`, 's')
  }
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
const escapeGlob = (s) => s.replace(/[*?[\\]/g, '\\$&')
const hasGlob = (s) => /(^|[^\\])[*?[]/.test(s)
const unescapeGlob = (s) => s.replace(/\\(.)/g, '$1')

/** Expands a glob pattern against the filesystem, like `cat *.txt`. Sorted; [] when nothing matches. */
export function globMatch(pattern, ctx) {
  const sh = ctx.sh
  const abs = pattern.startsWith('/')
  const comps = pattern.split('/').filter(Boolean)
  let results = [{ segs: abs ? [] : [...sh.cwd], text: abs ? '/' : '' }]
  const join = (text, name) => (text === '' ? name : text.endsWith('/') ? text + name : `${text}/${name}`)
  for (const comp of comps) {
    const next = []
    if (!hasGlob(comp)) {
      const name = unescapeGlob(comp)
      for (const r of results) next.push({ segs: resolvePath(r.segs, name), text: join(r.text, name) })
    } else {
      const re = globToRegex(comp)
      for (const r of results) {
        const d = getNode(sh.fs, r.segs)
        if (d?.type !== 'dir' || !can(sh, d, 'r') || !can(sh, d, 'x')) continue
        for (const name of Object.keys(d.children)) {
          if (name.startsWith('.') && !comp.startsWith('.')) continue
          if (re.test(name)) next.push({ segs: [...r.segs, name], text: join(r.text, name) })
        }
      }
    }
    results = next
    if (results.length > 20000) throw new LimitError('too many files match (sandbox limit)')
  }
  if (pattern.endsWith('/')) results = results.filter((r) => getNode(sh.fs, r.segs)?.type === 'dir').map((r) => ({ ...r, text: r.text + '/' }))
  return results
    .filter((r) => getNode(sh.fs, r.segs, false))
    .map((r) => r.text)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

function braceExpand(str, out = [], budget = { n: 0 }) {
  for (let i = 0; i < str.length; i++) {
    if (str[i] !== '{' || str[i - 1] === '$') continue
    let depth = 0
    let j = i
    const commas = []
    for (; j < str.length; j++) {
      if (str[j] === '{') depth++
      else if (str[j] === '}') {
        if (--depth === 0) break
      } else if (str[j] === ',' && depth === 1) commas.push(j)
    }
    if (j >= str.length) break
    const inner = str.slice(i + 1, j)
    let alts = null
    if (commas.length) {
      alts = []
      let from = i + 1
      for (const c of commas) {
        alts.push(str.slice(from, c))
        from = c + 1
      }
      alts.push(str.slice(from, j))
    } else {
      const num = /^(-?\d+)\.\.(-?\d+)(?:\.\.(-?\d+))?$/.exec(inner)
      const chr = /^([a-zA-Z])\.\.([a-zA-Z])$/.exec(inner)
      if (num) {
        const [a, b] = [Number(num[1]), Number(num[2])]
        const step = Math.abs(Number(num[3] ?? 1)) || 1
        if (Math.abs(b - a) / step > 100000) throw new LimitError('brace expansion too large (sandbox limit)')
        const width = /^-?0\d/.test(num[1]) || /^-?0\d/.test(num[2]) ? Math.max(num[1].length, num[2].length) : 0
        alts = []
        for (let n = a; a <= b ? n <= b : n >= b; n += a <= b ? step : -step) alts.push(String(n).padStart(width, '0'))
      } else if (chr) {
        const [a, b] = [chr[1].charCodeAt(0), chr[2].charCodeAt(0)]
        alts = []
        for (let n = a; a <= b ? n <= b : n >= b; n += a <= b ? 1 : -1) alts.push(String.fromCharCode(n))
      }
    }
    if (!alts) continue
    const pre = str.slice(0, i)
    const post = str.slice(j + 1)
    for (const a of alts) {
      braceExpand(pre + a + post, out, budget)
      if (out.length > 100000) throw new LimitError('brace expansion too large (sandbox limit)')
    }
    return out
  }
  out.push(str)
  return out
}

const PH = 0xe000
function braceVariants(word) {
  if (!word.parts.some((p) => p.t === 'lit' && !p.q && p.v.includes('{'))) return [word.parts]
  const template = word.parts.map((p, k) => (p.t === 'lit' && !p.q ? p.v : String.fromCharCode(PH + k))).join('')
  return braceExpand(template).map((s) => {
    const parts = []
    let lit = ''
    for (const ch of s) {
      const code = ch.charCodeAt(0)
      if (code >= PH && code < PH + word.parts.length) {
        if (lit) parts.push({ t: 'lit', v: lit, q: false })
        lit = ''
        parts.push(word.parts[code - PH])
      } else lit += ch
    }
    if (lit) parts.push({ t: 'lit', v: lit, q: false })
    return parts
  })
}

function tilde(user, ctx) {
  if (!user) return ctx.sh.env.HOME ?? homeOf(ctx.sh, ctx.sh.user)
  if (user === '+') return absPath(ctx.sh.cwd)
  if (user === '-') return ctx.sh.prevCwd ? absPath(ctx.sh.prevCwd) : '~-'
  const entry = accounts(ctx.sh).users[user]
  return entry ? entry.home : `~${user}`
}

export function getParam(name, ctx) {
  const sh = ctx.sh
  switch (name) {
    case '?':
      return String(sh.lastCode)
    case '$':
      return String(sh.pid)
    case '!':
      return sh.lastBg ? String(sh.lastBg) : undefined
    case '#':
      return String(ctx.args.length - 1)
    case '@':
    case '*':
      return ctx.args.slice(1).join(' ')
    case '-':
      return 'himBHs'
    case 'RANDOM':
      return String(Math.floor(Math.random() * 32768))
    case 'PWD':
      return absPath(sh.cwd)
    case 'OLDPWD':
      return sh.prevCwd ? absPath(sh.prevCwd) : undefined
    case 'SECONDS':
      return String(Math.floor((Date.now() - sh.startedAt) / 1000))
    case 'UID':
    case 'EUID':
      return String(accounts(sh).users[sh.user]?.uid ?? (isRoot(sh) ? 0 : 1000))
    case 'HOSTNAME':
      return sh.vm.hostname
    case 'BASH_VERSION':
      return '5.2.21(1)-release'
    case 'BASHPID':
      return String(sh.pid)
    case 'PPID':
      return '1040'
  }
  if (/^\d+$/.test(name)) return ctx.args[Number(name)]
  for (let k = ctx.locals.length - 1; k >= 0; k--) if (Object.hasOwn(ctx.locals[k], name)) return ctx.locals[k][name]
  return Object.hasOwn(sh.env, name) ? sh.env[name] : undefined
}

export function setVar(ctx, name, value) {
  if (value.length > MAX_VAR) throw new LimitError(`xmalloc: cannot allocate ${value.length * 2} bytes (sandbox memory limit)`)
  for (let k = ctx.locals.length - 1; k >= 0; k--)
    if (Object.hasOwn(ctx.locals[k], name)) {
      ctx.locals[k][name] = value
      return
    }
  ctx.sh.env[name] = value
}

const arithVars = (ctx) => ({ get: (n) => getParam(n, ctx), set: (n, v) => setVar(ctx, n, v) })

export function arith(expr, ctx) {
  try {
    return arithEval(expr, arithVars(ctx))
  } catch (e) {
    if (isControl(e)) throw e
    throw new ExpandError(`${expr.trim()}: ${e.message}`)
  }
}

async function paramValue(p, ctx) {
  const raw = getParam(p.name, ctx)
  const arg = () => expandString(p.arg ?? '', ctx)
  switch (p.op) {
    case undefined:
      if (raw === undefined && ctx.sh.opts.u && !/^[@*#?$!-]$/.test(p.name)) throw new ExpandError(`${p.name}: unbound variable`)
      return raw ?? ''
    case 'len':
      return String(p.name === '@' || p.name === '*' ? ctx.args.length - 1 : (raw ?? '').length)
    case ':-':
      return raw ? raw : arg()
    case '-':
      return raw !== undefined ? raw : arg()
    case ':=':
    case '=':
      if (p.op === ':=' ? !raw : raw === undefined) {
        const v = await arg()
        setVar(ctx, p.name, v)
        return v
      }
      return raw
    case ':+':
      return raw ? arg() : ''
    case '+':
      return raw !== undefined ? arg() : ''
    case ':?':
    case '?':
      if (p.op === ':?' ? !raw : raw === undefined) throw new ExpandError(`${p.name}: ${(await arg()) || 'parameter null or not set'}`)
      return raw
    case '#':
    case '##':
    case '%':
    case '%%': {
      const s = raw ?? ''
      if (s.length > 20000) return s
      const re = globToRegex(await expandPatternString(p.arg ?? '', ctx))
      const longest = p.op.length === 2
      if (p.op[0] === '#') {
        for (let k = longest ? s.length : 0; longest ? k >= 0 : k <= s.length; k += longest ? -1 : 1)
          if (re.test(s.slice(0, k))) return s.slice(k)
      } else {
        for (let k = longest ? 0 : s.length; longest ? k <= s.length : k >= 0; k += longest ? 1 : -1)
          if (re.test(s.slice(k))) return s.slice(0, k)
      }
      return s
    }
    case '/':
    case '//': {
      const s = raw ?? ''
      const a = p.arg ?? ''
      let slash = -1
      for (let k = 0; k < a.length; k++) {
        if (a[k] === '\\') k++
        else if (a[k] === '/') {
          slash = k
          break
        }
      }
      const pat = slash === -1 ? a : a.slice(0, slash)
      const rep = slash === -1 ? '' : await expandString(a.slice(slash + 1), ctx)
      const patText = await expandPatternString(pat, ctx)
      if (!patText) return s
      const re = new RegExp(globToRegex(patText, false).source, p.op === '//' ? 'gs' : 's')
      return s.replace(re, () => rep)
    }
    case ':': {
      const s = raw ?? ''
      const [offSrc, lenSrc] = (p.arg ?? '').split(':')
      let off = arith(await expandString(offSrc || '0', ctx), ctx)
      if (off < 0) off = Math.max(0, s.length + off)
      if (lenSrc === undefined) return s.slice(off)
      let len = arith(await expandString(lenSrc, ctx), ctx)
      if (len < 0) return s.slice(off, Math.max(off, s.length + len))
      return s.slice(off, off + len)
    }
  }
  return raw ?? ''
}

async function commandSub(src, ctx) {
  if ((ctx.subDepth ?? 0) > 24) throw new LimitError('command substitution nested too deeply (sandbox limit)')
  const sink = captureSink()
  let code = 0
  try {
    const ast = parse(src)
    code = await inSubshell({ ...ctx, io: { ...ctx.io, out: sink }, subDepth: (ctx.subDepth ?? 0) + 1 }, (s) => execList(ast, s))
  } catch (e) {
    if (e instanceof SyntaxErr || e instanceof Incomplete) {
      ctx.io.err.write([`bash: command substitution: ${e instanceof Incomplete ? 'syntax error: unexpected end of file' : e.message}`])
      code = 2
    } else throw e
  }
  ctx.sh.lastCode = code
  return sink.lines.join('\n').replace(/\n+$/, '')
}

async function expandParts(parts, ctx) {
  const segs = []
  for (const p of parts) {
    switch (p.t) {
      case 'lit':
        segs.push({ text: p.v, q: p.q, lit: true })
        break
      case 'tilde':
        segs.push({ text: tilde(p.user, ctx), q: true })
        break
      case 'var':
        if ((p.name === '@' || (p.name === '*' && !p.q)) && !p.op) {
          const args = ctx.args.slice(1)
          if (p.q) args.forEach((a, k) => segs.push(...(k ? [{ brk: true }] : []), { text: a, q: true }))
          else segs.push({ text: args.join(' '), split: true })
          break
        }
        segs.push({ text: await paramValue(p, ctx), q: p.q, split: !p.q })
        break
      case 'sub':
        segs.push({ text: await commandSub(p.src, ctx), q: p.q, split: !p.q })
        break
      case 'arith':
        segs.push({ text: String(arith(await expandString(p.src, ctx), ctx)), q: p.q, split: !p.q })
        break
      case 'bad':
        throw new ExpandError(`\${${p.src}}: bad substitution`)
    }
  }
  return segs
}

function toFields(segs, split) {
  const fields = []
  let cur = null
  const ensure = () => (cur ??= { text: '', pat: '', glob: false })
  for (const s of segs) {
    if (s.brk) {
      if (cur) fields.push(cur)
      cur = null
      continue
    }
    if (s.split && split) {
      s.text.split(IFS_WS).forEach((piece, k) => {
        if (k > 0 && cur) {
          fields.push(cur)
          cur = null
        }
        if (piece) {
          ensure()
          cur.text += piece
          cur.pat += piece
          if (/[*?[]/.test(piece)) cur.glob = true
        }
      })
      continue
    }
    ensure()
    cur.text += s.text
    if (s.lit && !s.q) {
      cur.pat += s.text
      if (/[*?[]/.test(s.text)) cur.glob = true
    } else cur.pat += escapeGlob(s.text)
  }
  if (cur) fields.push(cur)
  return fields
}

/** Expands one word into fields: braces, ~, $vars, $(...), $((...)), splitting and globs. */
export async function expandWord(word, ctx, { split = true, glob = true } = {}) {
  const out = []
  for (const parts of braceVariants(word)) {
    const fields = toFields(await expandParts(parts, ctx), split)
    for (const f of fields) {
      if (glob && f.glob) {
        const matches = globMatch(f.pat, ctx)
        if (matches.length) {
          out.push(...matches)
          continue
        }
      }
      out.push(f.text)
    }
  }
  return out
}

async function expandSingle(word, ctx) {
  const fields = toFields(await expandParts(word.parts, ctx), false)
  return fields.map((f) => f.text).join(' ')
}

async function expandPattern(word, ctx) {
  const fields = toFields(await expandParts(word.parts, ctx), false)
  return fields.map((f) => f.pat).join(' ')
}

/** Expands $vars, $(...) and $((...)) in a string, as if it were in double quotes. */
export async function expandString(src, ctx) {
  const [parts] = lexDouble(src, 0, false)
  const segs = await expandParts(parts, ctx)
  return segs.map((s) => (s.brk ? ' ' : s.text)).join('')
}

async function expandPatternString(src, ctx) {
  const [word] = lexWord(src, 0, false)
  return toFields(await expandParts(word.parts, ctx), false)
    .map((f) => f.pat)
    .join('')
}

// ---------- running ----------

const yieldToBrowser = () => new Promise((resolve) => setTimeout(resolve, 0))

/** Lets the browser breathe and notices Ctrl+C. Called before every command. */
export async function checkpoint(ctx) {
  const vm = ctx.sh.vm
  if (ctx.job.aborted || vm.halted) throw new Interrupt()
  const now = performance.now()
  if (now - vm.lastYield > 12) {
    vm.lastYield = now
    await yieldToBrowser()
    if (ctx.job.aborted || vm.halted) throw new Interrupt()
  }
}

export async function sleep(ms, ctx) {
  const end = Date.now() + ms
  for (;;) {
    if (ctx.job.aborted || ctx.sh.vm.halted) throw new Interrupt()
    const left = end - Date.now()
    if (left <= 0) return
    await new Promise((resolve) => setTimeout(resolve, Math.min(left, 50)))
  }
}

/** Reads a line from stdin, or from the keyboard when stdin is the terminal. Null at end of input. */
export async function readLine(ctx, prompt = '', { mask = false, tty = false } = {}) {
  // Passwords come from the terminal itself, never from a pipe (tty: true).
  if (ctx.io.stdin != null && !tty) return ctx.io.stdin.length ? ctx.io.stdin.shift() : null
  if (ctx.job.kind !== 'fg' || !ctx.sh.vm.tty) return null
  const line = await ctx.sh.vm.tty.readLine(prompt, { mask, job: ctx.job })
  if (ctx.job.aborted) throw new Interrupt()
  return line
}

/** A copy of the shell for a subshell: same machine, its own variables and directory. */
export function subshell(ctx, extra = {}) {
  const parent = ctx.sh
  const sh = Object.create(parent)
  sh.cwd = [...parent.cwd]
  sh.prevCwd = parent.prevCwd
  sh.env = dict({ ...parent.env })
  sh.exported = new Set(parent.exported)
  sh.aliases = dict({ ...parent.aliases })
  sh.funcs = dict({ ...parent.funcs })
  sh.lastCode = parent.lastCode
  sh.opts = { ...parent.opts }
  sh.user = parent.user
  sh.sessions = []
  sh.dirStack = [...parent.dirStack]
  return { ...ctx, sh, interactive: false, locals: ctx.locals.map((f) => dict({ ...f })), args: [...ctx.args], ...extra }
}

async function inSubshell(ctx, fn) {
  const s = subshell(ctx)
  try {
    return await fn(s)
  } catch (e) {
    if (e instanceof ExitSignal || e instanceof ReturnSignal) return e.code
    if (e instanceof LoopSignal) return 0
    throw e
  }
}

export async function execList(list, ctx) {
  let code = 0
  for (const { node, bg, src } of list.items) {
    code = bg ? spawn(node, src, ctx) : await execNode(node, ctx)
    ctx.sh.lastCode = code
  }
  return code
}

async function execNode(node, ctx) {
  await checkpoint(ctx)
  const code = await execInner(node, ctx)
  ctx.sh.lastCode = code
  return code
}

async function runLoopBody(body, ctx) {
  try {
    return { code: await execList(body, { ...ctx, loopDepth: (ctx.loopDepth ?? 0) + 1 }) }
  } catch (e) {
    if (e instanceof LoopSignal) {
      if (e.n > 1) {
        e.n--
        throw e
      }
      return { code: 0, stop: e.kind === 'break' }
    }
    throw e
  }
}

async function execInner(node, ctx) {
  switch (node.t) {
    case 'list':
      return execList(node, ctx)
    case 'andor': {
      let code = await execNode(node.first, ctx)
      for (const { op, node: n } of node.rest) if ((op === '&&') === (code === 0)) code = await execNode(n, ctx)
      return code
    }
    case 'pipe':
      return execPipe(node, ctx)
    case 'simple':
      return execSimple(node, ctx)
    case 'group':
      return withRedirs(node.redirs, ctx, (c) => execList(node.body, c))
    case 'subshell':
      return withRedirs(node.redirs, ctx, (c) => inSubshell(c, (s) => execList(node.body, s)))
    case 'if':
      return withRedirs(node.redirs, ctx, async (c) => {
        for (const clause of node.clauses) if ((await execList(clause.cond, c)) === 0) return execList(clause.body, c)
        return node.otherwise ? execList(node.otherwise, c) : 0
      })
    case 'for':
      return withRedirs(node.redirs, ctx, async (c) => {
        const values = []
        if (node.items) for (const w of node.items) values.push(...(await expandWord(w, c)))
        else values.push(...c.args.slice(1))
        let code = 0
        for (const v of values) {
          setVar(c, node.name, v)
          const r = await runLoopBody(node.body, c)
          code = r.code
          if (r.stop) break
          await checkpoint(c)
        }
        return code
      })
    case 'cfor':
      return withRedirs(node.redirs, ctx, async (c) => {
        let code = 0
        if (node.init.trim()) arith(await expandString(node.init, c), c)
        for (;;) {
          if (node.cond.trim() && !arith(await expandString(node.cond, c), c)) break
          const r = await runLoopBody(node.body, c)
          code = r.code
          if (r.stop) break
          if (node.step.trim()) arith(await expandString(node.step, c), c)
          await checkpoint(c)
        }
        return code
      })
    case 'while':
      return withRedirs(node.redirs, ctx, async (c) => {
        let code = 0
        for (;;) {
          const cond = await execList(node.cond, c)
          if ((cond === 0) === node.until) break
          const r = await runLoopBody(node.body, c)
          code = r.code
          if (r.stop) break
          await checkpoint(c)
        }
        return code
      })
    case 'case':
      return withRedirs(node.redirs, ctx, async (c) => {
        const subject = await expandSingle(node.subject, c)
        for (const arm of node.arms)
          for (const p of arm.pats) if (globToRegex(await expandPattern(p, c)).test(subject)) return execList(arm.body, c)
        return 0
      })
    case 'func':
      ctx.sh.funcs[node.name] = { body: node.body, src: node.src }
      return 0
    case 'arith':
      return withRedirs(node.redirs, ctx, async (c) => {
        try {
          return arith(await expandString(node.expr, c), c) !== 0 ? 0 : 1
        } catch (e) {
          if (!(e instanceof ExpandError)) throw e
          c.io.err.write([`bash: ${e.message}`])
          return 1
        }
      })
  }
  return 0
}

async function execPipe(node, ctx) {
  let input = ctx.io.stdin
  let code = 0
  const n = node.cmds.length
  for (let k = 0; k < n; k++) {
    const last = k === n - 1
    // Only a head downstream stops reading early (SIGPIPE); tail, wc, sort… wait for the end.
    const next = node.cmds[k + 1]
    const headNext = next?.t === 'simple' && next.words[0] && plain(next.words[0]) === 'head'
    const sink = last ? ctx.io.out : captureSink({ pipe: headNext })
    const io = { ...ctx.io, stdin: input, out: sink }
    if (node.cmds[k].pipeErr) io.err = sink
    const run = (c) => execNode(node.cmds[k], c)
    try {
      code = n > 1 ? await inSubshell({ ...ctx, io }, run) : await run({ ...ctx, io })
    } catch (e) {
      if (!(e instanceof PipeFull) || last) throw e
      code = 141
    }
    if (!last) input = sink.lines
  }
  return node.bang ? (code === 0 ? 1 : 0) : code
}

/** Starts `node` in the background (`cmd &`). Notices fork bombs. */
function spawn(node, src, ctx) {
  const sh = ctx.sh
  const vm = sh.vm
  if (vm.halted) throw new Interrupt()
  const now = Date.now()
  vm.spawns = vm.spawns.filter((t) => now - t < 3000)
  vm.spawns.push(now)
  const live = vm.jobs.filter((j) => !j.done)
  if (vm.spawns.length > 250 || live.length >= 48) {
    raise(vm, { type: 'forkbomb' })
    throw new Interrupt()
  }
  const id = live.reduce((m, j) => Math.max(m, j.id), 0) + 1
  const pid = vm.nextPid++
  const job = { id, pid, cmd: src, aborted: false, done: false, kind: 'bg', user: sh.user, started: now }
  vm.jobs.push(job)
  sh.lastBg = pid
  const announce = ctx.interactive && !ctx.depth
  if (announce) ctx.io.err.write([`[${id}] ${pid}`])
  const sub = subshell({ ...ctx, job, io: { ...ctx.io, stdin: [] } })
  Promise.resolve()
    .then(() => execNode(node, sub))
    .then(
      (code) => {
        job.status = code === 0 ? 'Done' : `Exit ${code}`
      },
      (e) => {
        if (e instanceof Interrupt) job.status = job.signal ?? 'Terminated'
        else if (e instanceof ExitSignal) job.status = e.code ? `Exit ${e.code}` : 'Done'
        else if (e instanceof LimitError) {
          sub.io.err.write([`bash: ${e.message}`])
          job.status = 'Exit 1'
        } else job.status = 'Done'
      },
    )
    .finally(() => {
      job.done = true
      vm.jobs = vm.jobs.filter((j) => j !== job)
      if (announce && job.announce !== false && !vm.halted) vm.notices.push(`[${id}]+  ${job.status.padEnd(24)}${job.cmd}`)
    })
  return 0
}

async function execSimple(node, ctx) {
  const sh = ctx.sh
  const first = node.words[0]
  // Aliases expand on the first word, once per name, in interactive shells.
  if (first && !ctx.script) {
    const name = plain(first)
    if (name && Object.hasOwn(sh.aliases, name) && !ctx.aliasSeen?.has(name)) {
      const text = node.src.slice(0, first.start - node.start) + sh.aliases[name] + node.src.slice(first.end - node.start)
      let ast
      try {
        ast = parse(text)
      } catch (e) {
        ctx.io.err.write([`bash: ${e instanceof Incomplete ? 'syntax error: unexpected end of file' : e.message}`])
        return 2
      }
      return execList(ast, { ...ctx, aliasSeen: new Set([...(ctx.aliasSeen ?? []), name]) })
    }
  }

  let argv
  const assigns = []
  try {
    argv = []
    // Inside [[ ]] words are patterns, not globs to expand against files.
    const literal = plain(first) === '[['
    for (const w of node.words) argv.push(...(await expandWord(w, ctx, literal ? { glob: false } : {})))
    for (const a of node.assigns) {
      const lit = a.parts[0].v
      const eq = lit.indexOf('=')
      const name = lit.slice(0, eq)
      const rest = lit.slice(eq + 1)
      const parts = [...(rest ? [{ t: 'lit', v: rest, q: true }] : []), ...a.parts.slice(1)]
      assigns.push([name, await expandSingle({ parts: parts.length ? parts : [{ t: 'lit', v: '', q: true }] }, ctx)])
    }
  } catch (e) {
    if (e instanceof ExpandError) {
      ctx.io.err.write([`bash: ${e.message}`])
      return 1
    }
    throw e
  }

  if (!argv.length) {
    for (const [k, v] of assigns) setVar(ctx, k, v)
    const code = node.redirs.length ? await withRedirs(node.redirs, ctx, async () => 0) : 0
    return node.assigns.some((a) => a.parts.some((p) => p.t === 'sub')) ? sh.lastCode : code
  }
  if (argv.reduce((n, a) => n + a.length + 1, 0) > MAX_ARGS) {
    ctx.io.err.write([`bash: ${argv[0]}: Argument list too long`])
    return 126
  }
  return withRedirs(node.redirs, ctx, (c) => runCommand(argv, c, { assigns }))
}

/** Runs argv: a function, a builtin or a program found on $PATH. */
export async function runCommand(argv, ctx, { assigns = [], noFunc = false, noBuiltin = false } = {}) {
  const sh = ctx.sh
  const [name, ...args] = argv
  await checkpoint(ctx)
  if (sh.opts.x) ctx.io.err.write([<M>+ {argv.join(' ')}</M>])
  const saved = assigns.map(([k]) => [k, Object.hasOwn(sh.env, k) ? sh.env[k] : undefined, sh.exported.has(k)])
  for (const [k, v] of assigns) {
    sh.env[k] = v
    sh.exported.add(k)
  }
  try {
    if (!noFunc && Object.hasOwn(sh.funcs, name)) return await callFunction(name, sh.funcs[name].body, args, ctx)
    if (!noBuiltin && Object.hasOwn(ctx.rt.builtins, name)) return await ctx.rt.builtins[name](args, ctx)
    return await runExternal(argv, ctx)
  } finally {
    for (const [k, v, wasExported] of saved) {
      if (v === undefined) delete sh.env[k]
      else sh.env[k] = v
      if (!wasExported) sh.exported.delete(k)
    }
  }
}

async function callFunction(name, body, args, ctx) {
  if ((ctx.depth ?? 0) >= MAX_FUNC_DEPTH) throw new LimitError(`${name}: maximum function nesting level exceeded (${MAX_FUNC_DEPTH})`)
  const fctx = { ...ctx, args: [ctx.args[0], ...args], depth: (ctx.depth ?? 0) + 1, locals: [...ctx.locals, dict()] }
  try {
    return await execNode(body, fctx)
  } catch (e) {
    if (e instanceof ReturnSignal) return e.code
    throw e
  }
}

const libcOk = (sh) => !!getNode(sh.fs, ['lib', 'x86_64-linux-gnu', 'libc.so.6']) && !!getNode(sh.fs, ['lib64', 'ld-linux-x86-64.so.2'])

/** Finds what a command name runs, the way bash searches $PATH. */
export function findExecutable(name, sh) {
  if (name.includes('/')) {
    const r = lookup(sh, name)
    if (r.err) return { err: `${name}: ${r.err}`, code: r.err === 'Permission denied' ? 126 : 127 }
    if (r.node.type === 'dir') return { err: `${name}: Is a directory`, code: 126 }
    if (r.node.type !== 'file' || !can(sh, r.node, 'x')) return { err: `${name}: Permission denied`, code: 126 }
    return { node: r.node, path: name }
  }
  let denied = null
  for (const dir of (sh.env.PATH ?? '').split(':')) {
    const r = lookup(sh, `${(dir || '.').replace(/\/$/, '')}/${name}`)
    if (r.node?.type !== 'file') continue
    if (can(sh, r.node, 'x')) return { node: r.node, path: absPath(r.segs) }
    denied ??= absPath(r.segs)
  }
  if (denied) return { err: `${denied}: Permission denied`, code: 126 }
  return { missing: true, code: 127 }
}

function levenshtein(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 9
  const row = Array.from({ length: b.length + 1 }, (_, k) => k)
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j]
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1))
      prev = tmp
    }
  }
  return row[b.length]
}

const packageOf = (name) =>
  ({ git: 'git', python3: 'python3', python: 'python3', node: 'nodejs', npm: 'npm', vim: 'vim', curl: 'curl', sudo: 'sudo', ssh: 'openssh-client' })[name] ??
  'coreutils'

function notFound(name, ctx) {
  note(ctx.sh.vm, `not-found:${name}`)
  const known = Object.keys(ctx.commands)
  if (known.includes(name) && !ctx.sh.vm.corrupt)
    return [`Command '${name}' not found, but can be installed with:`, `sudo apt install ${packageOf(name)}`]
  if (name.length > 2) {
    const close = known.filter((k) => k.length > 1 && levenshtein(name, k) === 1).slice(0, 3)
    if (close.length)
      return [
        `Command '${name}' not found, did you mean:`,
        ...close.map((c) => `  command '${c}' from deb ${packageOf(c)}`),
        'Try: sudo apt install <deb name>',
      ]
  }
  return [
    `${name}: command not found`,
    <>
      <M>type</M> <span className="c">help</span> <M>for a list</M>
    </>,
  ]
}

async function runExternal(argv, ctx) {
  const sh = ctx.sh
  const name = argv[0]
  const found = findExecutable(name, sh)
  if (found.missing) {
    ctx.io.err.write(notFound(name, ctx))
    return 127
  }
  if (found.err) {
    ctx.io.err.write([`bash: ${found.err}`])
    return found.code
  }
  const { node, path } = found
  if (sh.vm.corrupt) {
    ctx.io.err.write([`bash: ${path}: Input/output error`])
    return 126
  }
  if (node.bin) {
    if (!libcOk(sh)) {
      ctx.io.err.write([`${name}: error while loading shared libraries: libc.so.6: cannot open shared object file: No such file or directory`])
      return 127
    }
    const impl = Object.hasOwn(ctx.commands, node.bin) ? ctx.commands[node.bin] : null
    if (!impl) {
      ctx.io.err.write([`bash: ${path}: cannot execute binary file: Exec format error`])
      return 126
    }
    return invoke(impl, argv, ctx, path)
  }
  if (node.binary || node.type !== 'file') {
    ctx.io.err.write([`bash: ${path}: cannot execute binary file: Exec format error`])
    return 126
  }
  if (!can(sh, node, 'r')) {
    ctx.io.err.write([`bash: ${path}: Permission denied`])
    return 126
  }
  return runScript(readText(node, sh), [name, ...argv.slice(1)], ctx)
}

/** Runs a shell script (a file or `bash -c`) in a subshell. */
export async function runScript(text, args, ctx, { subshellOf = true } = {}) {
  const shebang = /^#!\s*(\S+)(?:\s+(\S+))?/.exec(text)
  if (shebang) {
    const interp = shebang[1].split('/').pop() === 'env' ? shebang[2] ?? '' : shebang[1].split('/').pop()
    if (!['bash', 'sh', 'dash', 'zsh'].includes(interp)) {
      if (!Object.hasOwn(ctx.commands, interp)) {
        ctx.io.err.write([`bash: ${args[0]}: ${shebang[1]}: bad interpreter: No such file or directory`])
        return 126
      }
      return invoke(ctx.commands[interp], [interp, ...args], ctx, interp)
    }
  }
  let ast
  try {
    ast = parse(text)
  } catch (e) {
    ctx.io.err.write([`${args[0]}: ${e instanceof Incomplete ? 'syntax error: unexpected end of file' : e.message}`])
    return 2
  }
  const run = (c) => execList(ast, { ...c, args, script: true, depth: 0, locals: [] })
  if (subshellOf) return inSubshell(ctx, run)
  try {
    return await run({ ...ctx, sourcing: true })
  } catch (e) {
    if (e instanceof ReturnSignal) return e.code
    throw e
  }
}

/** Calls a JS command with the API it expects, and prints what it returns. */
export async function invoke(impl, argv, ctx, path) {
  const name = argv[0].split('/').pop()
  const out = ctx.io.out
  const err = ctx.io.err
  const vm = ctx.sh.vm
  const proc = { pid: vm.nextPid++, user: ctx.sh.user, cmd: argv.join(' ').slice(0, 80), name, transient: true }
  vm.procs.push(proc)
  const api = {
    args: argv.slice(1),
    stdin: ctx.io.stdin,
    piped: !out.tty,
    sh: ctx.sh,
    name,
    path,
    commands: ctx.commands,
    ctx,
    rt: ctx.rt,
    write: (lines) => out.write(lines),
    error: (lines) => err.write(lines),
    sleep: (ms) => sleep(ms, ctx),
    check: () => checkpoint(ctx),
    readLine: (prompt, opts) => readLine(ctx, prompt, opts),
    run: (argv2, extra = {}) => runCommand(argv2, { ...ctx, ...extra }, { noFunc: true, noBuiltin: true }),
    raise: (effect) => {
      raise(vm, effect)
      throw new Interrupt()
    },
  }
  let result
  try {
    result = await impl(api)
  } catch (e) {
    if (isControl(e)) throw e
    result = { err: [`${name}: ${e.message}`], code: 1 }
  } finally {
    vm.procs = vm.procs.filter((p) => p !== proc)
  }
  const r = normalize(result)
  if (r.clear) out.clear?.()
  if (r.err.length) err.write(r.err)
  if (r.out.length) out.write(r.out)
  return r.code
}

/** Normalises what a command returns into { out, err, code, clear }. */
function normalize(result) {
  if (Array.isArray(result)) return { out: result, err: [], code: 0 }
  if (!result) return { out: [], err: [], code: 0 }
  return {
    out: result.out || [],
    err: result.err || [],
    code: result.code ?? (result.err?.length ? 1 : 0),
    clear: result.clear,
  }
}

// ---------- redirections ----------

/** Opens a path for writing. Returns { sink, close() } or { err }. */
function openOutput(path, append, ctx) {
  const sh = ctx.sh
  if (path === '/dev/stdout') return { sink: ctx.io.out, close() {} }
  if (path === '/dev/stderr') return { sink: ctx.io.err, close() {} }
  const r = lookup(sh, path)
  if (r.err && r.err !== 'No such file or directory') return { err: r.err }
  const n = r.node
  if (n) {
    if (n.type === 'dir') return { err: 'Is a directory' }
    if (!can(sh, n, 'w')) return { err: 'Permission denied' }
    if (n.type === 'dev') return openDevice(n, ctx)
    if (n.sysrq) {
      const sink = captureSink()
      return { sink, close: () => (sh.vm.sysrq(sink.lines.join('').trim()[0]), null) }
    }
    if (n.gen) return { err: 'Permission denied' }
    if (!append) {
      const e = writeContent(sh, n, '')
      if (e) return { err: e }
    }
    const sink = captureSink()
    return {
      sink,
      close: () => {
        if (!sink.lines.length) return null
        const e = writeContent(sh, n, sink.lines.join('\n') + '\n', true)
        return e ? `${path}: ${e}` : null
      },
    }
  }
  const parent = getNode(sh.fs, r.segs.slice(0, -1))
  if (!parent) return { err: 'No such file or directory' }
  if (parent.type !== 'dir') return { err: 'Not a directory' }
  const why = cannotModify(sh, parent)
  if (why) return { err: why }
  const created = newNode(sh, 'file', { content: '' })
  const e = addChild(sh, parent, r.name, created)
  if (e) return { err: e }
  const sink = captureSink()
  return {
    sink,
    close: () => {
      if (!sink.lines.length) return null
      const e2 = writeContent(sh, created, sink.lines.join('\n') + '\n', true)
      return e2 ? `${path}: ${e2}` : null
    },
  }
}

function openDevice(n, ctx) {
  const sh = ctx.sh
  switch (n.dev) {
    case 'tty':
      return { sink: screenOut(sh), close() {} }
    case 'full': {
      const sink = captureSink()
      return { sink, close: () => (sink.lines.length ? 'write error: No space left on device' : null) }
    }
    case 'sda':
    case 'sda1': {
      const sink = captureSink()
      return {
        sink,
        close: () => {
          if (sink.lines.length) {
            sh.vm.corrupt = true
            sh.vm.tty?.print([<R>[{(Date.now() - sh.vm.bootedAt) / 1000}] EXT4-fs error (device sda1): ext4_find_entry: inode #2: comm bash: reading directory lblock 0</R>])
          }
          return null
        },
      }
    }
    default:
      return { sink: nullSink(), close() {} }
  }
}

/** Lines a device gives when read. Infinite devices give a bounded sample. */
export function deviceLines(n, count = 64) {
  switch (n.dev) {
    case 'zero':
    case 'full':
      return Array(count).fill('\0'.repeat(64))
    case 'random':
    case 'urandom':
    case 'sda':
    case 'sda1':
      return Array.from({ length: count }, () => junk(64))
    default:
      return []
  }
}

export function junk(len) {
  let s = ''
  for (let k = 0; k < len; k++) {
    const c = Math.floor(Math.random() * 94) + 33
    s += Math.random() < 0.35 ? '�' : String.fromCharCode(c)
  }
  return s
}

async function withRedirs(redirs, ctx, fn) {
  if (!redirs?.length) return fn(ctx)
  const io = { ...ctx.io }
  const opened = []
  const fail = (msg) => {
    ctx.io.err.write([`bash: ${msg}`])
    return 1
  }
  for (const r of redirs) {
    let fields
    try {
      fields = await expandWord(r.target, ctx, { split: true, glob: true })
    } catch (e) {
      if (e instanceof ExpandError) return fail(e.message)
      throw e
    }
    if (fields.length !== 1) return fail(`${r.target.raw}: ambiguous redirect`)
    const target = fields[0]
    let op = r.op
    if (op === '>&') {
      const from = r.fd ?? 1
      if (target === '1' || target === '2') {
        const to = target === '1' ? io.out : io.err
        if (from === 2) io.err = to
        else io.out = to
        continue
      }
      if (target === '-') continue
      op = '&>'
    }
    if (op === '<') {
      const res = lookup(ctx.sh, target)
      if (res.err) return fail(`${target}: ${res.err}`)
      if (res.node.type === 'dir') return fail(`${target}: Is a directory`)
      if (!can(ctx.sh, res.node, 'r')) return fail(`${target}: Permission denied`)
      io.stdin = res.node.type === 'dev' ? deviceLines(res.node) : textLines(res.node, ctx.sh)
      continue
    }
    if (op === '<<<') {
      io.stdin = target.split('\n')
      continue
    }
    const res = openOutput(target, op === '>>' || op === '&>>', ctx)
    if (res.err) return fail(`${target}: ${res.err}`)
    opened.push(res)
    if (op === '&>' || op === '&>>') {
      io.out = res.sink
      io.err = res.sink
    } else if ((r.fd ?? 1) === 2) io.err = res.sink
    else io.out = res.sink
  }
  try {
    return await fn({ ...ctx, io })
  } finally {
    for (const o of opened) {
      const e = o.close()
      if (e) ctx.io.err.write([`bash: ${e}`])
    }
  }
}

// ---------- sessions (su, sudo -i, nested bash) ----------

/** The context for a command typed at the prompt. */
export function topContext(sh, commands, job) {
  return {
    sh,
    root: sh,
    commands,
    job,
    io: { stdin: null, out: screenOut(sh), err: screenErr(sh) },
    args: sh.positional,
    depth: 0,
    locals: [],
    interactive: true,
    rt: runtime,
  }
}

/** Is this the terminal's own shell, in the foreground, talking to the keyboard? */
export const atPrompt = (ctx) => ctx.sh === ctx.root && ctx.interactive && ctx.job.kind === 'fg' && ctx.io.stdin == null && ctx.io.out.tty

async function sourceFile(path, ctx) {
  const r = lookup(ctx.sh, path)
  if (!r.node || r.node.type !== 'file' || !can(ctx.sh, r.node, 'r')) return 0
  return runScript(readText(r.node, ctx.sh), ctx.args, { ...ctx, sourcing: true }, { subshellOf: false })
}

/** Starts a new shell for `user` on the terminal, like su or sudo -i. */
export async function pushSession(ctx, user, { login = true } = {}) {
  const sh = ctx.root
  sh.sessions.push({
    user: sh.user,
    cwd: sh.cwd,
    prevCwd: sh.prevCwd,
    env: sh.env,
    exported: sh.exported,
    aliases: sh.aliases,
    funcs: sh.funcs,
    login,
  })
  const level = Number(sh.env.SHLVL ?? 1) + 1
  const keep = login ? null : sh.env
  sh.user = user
  sh.env = defaultEnv(sh, user)
  if (keep) for (const k of Object.keys(keep)) if (!['USER', 'LOGNAME', 'HOME', 'PS1'].includes(k)) sh.env[k] = keep[k]
  sh.env.SHLVL = String(level)
  sh.exported = new Set(EXPORTED)
  sh.aliases = dict()
  sh.funcs = dict()
  if (login) {
    const home = lookup(sh, sh.env.HOME)
    sh.prevCwd = null
    sh.cwd = home.node?.type === 'dir' ? home.segs : []
  }
  await sourceFile(`${sh.env.HOME}/.bashrc`, { ...topContext(sh, ctx.commands, ctx.job), interactive: true })
}

/** Leaves the innermost su / sudo -i / bash. Returns false at the login shell. */
export function popSession(sh) {
  const s = sh.sessions.pop()
  if (!s) return false
  Object.assign(sh, { user: s.user, cwd: s.cwd, prevCwd: s.prevCwd, env: s.env, exported: s.exported, aliases: s.aliases, funcs: s.funcs })
  return true
}

/** A fresh login for `user` on the terminal (after boot or login). */
export async function startSession(sh, commands, job, user = 'sparsh') {
  sh.sessions = []
  sh.user = user
  sh.env = defaultEnv(sh, user)
  sh.exported = new Set(EXPORTED)
  sh.aliases = dict()
  sh.funcs = dict()
  sh.lastCode = 0
  sh.dirStack = []
  sh.positional.splice(0, sh.positional.length, '-bash')
  const home = lookup(sh, sh.env.HOME)
  sh.cwd = home.node?.type === 'dir' ? home.segs : []
  sh.prevCwd = null
  installBins(sh.fs, Object.keys(commands))
  const ctx = topContext(sh, commands, job)
  try {
    await sourceFile(`${sh.env.HOME}/.bashrc`, ctx)
  } catch (e) {
    if (e instanceof ExitSignal) return { effect: { type: 'logout' } }
    if (!(e instanceof Interrupt)) throw e
  }
  return takeEffect(sh)
}

function takeEffect(sh) {
  const effect = sh.vm.pendingEffect
  if (!effect) return {}
  sh.vm.pendingEffect = null
  return { effect }
}

// ---------- the prompt ----------

/** !!, !n, !-n, !prefix and !$ from history, like bash. Throws if an event is missing. */
function expandHistory(line, history) {
  if (!line.includes('!')) return line
  let missing = null
  const out = line.replace(/!(!|\$|-?\d+|[A-Za-z][\w-]*)/g, (match, ref, offset) => {
    if (line[offset - 1] === '\\' || line[offset + match.length] === '=') return match
    let found
    if (ref === '!') found = history[history.length - 1]
    else if (ref === '$') found = (history[history.length - 1] ?? '').trim().split(/\s+/).pop()
    else if (/^-?\d+$/.test(ref)) {
      const n = Number(ref)
      found = n < 0 ? history[history.length + n] : history[n - 1]
    } else found = [...history].reverse().find((h) => h.startsWith(ref))
    if (found == null) missing = missing ?? match
    return found ?? match
  })
  if (missing) throw new Error(`${missing}: event not found`)
  return out
}

/** A multi-line command as one history line: `for …; do⏎echo⏎done` -> `for …; do echo; done`. */
function joinLines(text) {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .reduce((acc, l) => (!acc ? l : /(\bdo|\bthen|\belse|[{|(;]|&&|\|\|)$/.test(acc) ? `${acc} ${l}` : `${acc}; ${l}`), '')
}

/**
 * Runs one line typed at the prompt. Resolves to
 *   { incomplete: true }   the line needs more input (the > prompt)
 *   { effect }             the machine must reboot, halt, log out…
 *   {}                     done
 */
export async function runLine(raw, sh, commands, job) {
  installBins(sh.fs, Object.keys(commands))
  const ctx = topContext(sh, commands, job)
  const say = (line) => ctx.io.err.write([line])
  if (!raw.trim()) return {}

  let line
  try {
    line = expandHistory(raw, sh.history)
  } catch (e) {
    sh.lastCode = 1
    say(`bash: ${e.message}`)
    return {}
  }

  let ast
  try {
    ast = parse(line)
  } catch (e) {
    if (e instanceof Incomplete) return { incomplete: true, line }
    sh.history.push(line)
    sh.lastCode = 2
    say(`bash: ${e.message}`)
    return {}
  }
  const entry = line.includes('\n') ? joinLines(line) : line
  if (sh.history[sh.history.length - 1] !== entry) sh.history.push(entry)
  if (sh.history.length > 1000) sh.history.splice(0, sh.history.length - 1000)
  if (line !== raw) ctx.io.out.write([line])

  try {
    sh.lastCode = await execList(ast, ctx)
  } catch (e) {
    if (e instanceof Interrupt) sh.lastCode = 130
    else if (e instanceof ExitSignal) {
      sh.lastCode = e.code
      const login = sh.sessions[sh.sessions.length - 1]?.login ?? true
      if (popSession(sh)) ctx.io.out.write([login ? 'logout' : 'exit'])
      else return { effect: { type: 'logout' } }
    } else if (e instanceof ReturnSignal) {
      say("bash: return: can only `return' from a function or sourced script")
      sh.lastCode = 1
    } else if (e instanceof LoopSignal) sh.lastCode = 0
    else if (e instanceof LimitError) {
      say(`bash: ${e.message}`)
      sh.lastCode = 1
    } else {
      say(`bash: internal error: ${e.message}`)
      sh.lastCode = 1
    }
  }
  return takeEffect(sh)
}

/** Throws the whole VM away and starts a fresh one (sandbox `restore`). */
export function resetMachine(sh) {
  const old = sh.vm
  stopAll(old)
  sh.vm = createVm()
  sh.vm.tty = old.tty
  sh.git = { branch: 'main', staged: new Set(), commits: [] }
  sh.lastBg = null
  sh.sessions = []
}

/** A reboot: processes and memory start over, the disk (and any damage to it) stays. */
export function rebootMachine(sh) {
  const old = sh.vm
  stopAll(old)
  const vm = createVm()
  for (const k of ['fs', 'corrupt', 'mem', 'nodes', 'disk', 'crontabs', 'tty']) vm[k] = old[k]
  const hostname = getNode(vm.fs, ['etc', 'hostname'])
  vm.hostname = (hostname?.type === 'file' && (hostname.content ?? '').trim().split('\n')[0]) || 'localhost'
  if (!getNode(vm.fs, ['usr', 'sbin', 'sshd'])) vm.procs = vm.procs.filter((p) => p.service !== 'ssh')
  if (!getNode(vm.fs, ['usr', 'sbin', 'nginx'])) vm.procs = vm.procs.filter((p) => p.service !== 'nginx')
  sh.vm = vm
  sh.sessions = []
}

/** Background job notices (`[1]+ Done …`), printed before the next prompt. */
export function takeNotices(sh) {
  const notes = sh.vm.notices
  sh.vm.notices = []
  return notes
}

// ---------- tab completion ----------

export function commandNames(sh) {
  const names = new Set([...Object.keys(runtime.builtins), ...KEYWORDS, ...Object.keys(sh.funcs), ...Object.keys(sh.aliases)])
  for (const dir of (sh.env.PATH ?? '').split(':')) {
    const d = lookup(sh, dir || '.')
    if (d.node?.type === 'dir' && can(sh, d.node, 'r'))
      for (const [n, c] of Object.entries(d.node.children)) if (c.type === 'file' && can(sh, c, 'x')) names.add(n)
  }
  return [...names]
}

/** Tab completion. Returns { value }, plus { options } when several names match. */
export function complete(value, sh) {
  const m = /(^|\s)(\S*)$/.exec(value)
  const word = m[2]
  const before = value.slice(0, value.length - word.length)
  const isCommand = !before.trim() || /(\||&&|;|\$\()\s*$/.test(before) || /^\s*sudo\s+$/.test(before)

  let candidates
  let prefix = ''
  if (isCommand && !word.includes('/')) {
    candidates = [...new Set(commandNames(sh).filter((c) => c.startsWith(word)))].sort()
  } else {
    const slash = word.lastIndexOf('/')
    prefix = slash >= 0 ? word.slice(0, slash + 1) : ''
    const partial = word.slice(slash + 1)
    const expanded = prefix.startsWith('~') ? (sh.env.HOME ?? '') + prefix.slice(1) : prefix
    const dir = lookup(sh, expanded || '.')
    if (dir.node?.type !== 'dir' || !can(sh, dir.node, 'r')) return { value }
    candidates = Object.entries(dir.node.children)
      .filter(([name]) => name.startsWith(partial) && (partial.startsWith('.') || !name.startsWith('.')))
      .map(([name, n]) => (n.type === 'dir' || (n.type === 'link' && getNode(sh.fs, [...dir.segs, name])?.type === 'dir') ? `${name}/` : name))
      .sort()
  }
  if (!candidates.length) return { value }
  if (candidates.length === 1) {
    const done = candidates[0]
    return { value: before + prefix + done + (done.endsWith('/') ? '' : ' ') }
  }
  let common = candidates[0]
  for (const c of candidates) while (!c.startsWith(common)) common = common.slice(0, -1)
  const typed = isCommand && !word.includes('/') ? word : word.slice(prefix.length)
  return {
    value: before + prefix + (common.length > typed.length ? common : typed),
    options: candidates.length > 200 ? [...candidates.slice(0, 200), `… ${candidates.length - 200} more`] : candidates,
  }
}

// The functions builtins and commands reach through ctx.rt.
const runtime = {
  builtins: null,
  runCommand,
  runScript,
  execList,
  parse,
  expandString,
  readLine,
  sleep,
  invoke,
  findExecutable,
  pushSession,
  popSession,
  subshell,
  setVar,
  getParam,
  arith,
  globToRegex,
  checkpoint,
  sourceFile,
  atPrompt,
  isRoot,
  commandNames,
}
runtime.builtins = createBuiltins()

export { displayPath }
