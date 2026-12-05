// The shell: parses a line (quotes, $VARS, globs, |, &&, ||, ;, > and >>),
// runs each command and collects what to print.

import { isValidElement } from 'react'
import { C, M, R } from './spans.jsx'
import { HOME, canWrite, createFs, displayPath, getNode, installBin, resolvePath } from './fs.js'

export function createShell() {
  return {
    fs: createFs(),
    cwd: [...HOME],
    prevCwd: null,
    history: [],
    lastCode: 0,
    startedAt: Date.now(),
    env: {
      USER: 'sparsh',
      HOME: '/home/sparsh',
      SHELL: '/bin/bash',
      TERM: 'xterm-256color',
      LANG: 'en_IN.UTF-8',
      EDITOR: 'vim',
      PATH: '/usr/local/bin:/usr/bin:/bin',
    },
    aliases: { ll: 'ls -la', la: 'ls -a', cls: 'clear', gs: 'git status', gl: 'git log' },
    git: { branch: 'main', staged: new Set(), commits: [] },
  }
}

/** Plain text of a printed line, React nodes included (used by pipes and redirects). */
export function toText(node) {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(toText).join('')
  if (isValidElement(node)) return toText(node.props.children)
  return ''
}

/** Normalises what a command returns into { out, err, code, clear }. */
function normalize(result) {
  if (Array.isArray(result)) return { out: result, err: [], code: 0 }
  if (!result) return { out: [], err: [], code: 0 }
  return { out: result.out || [], err: result.err || [], code: result.code ?? (result.err?.length ? 1 : 0), clear: result.clear }
}

const OPERATORS = ['&&', '||', '>>', ';', '|', '>']

/** Splits a line into words and operators. Throws on an unclosed quote. */
export function tokenize(line, sh) {
  const tokens = []
  let word = ''
  let inWord = false
  let glob = false
  let quoted = false

  const vars = (name) => {
    if (name === '?') return String(sh.lastCode)
    if (name === 'PWD') return '/' + sh.cwd.join('/')
    if (name === 'RANDOM') return String(Math.floor(Math.random() * 32768))
    return sh.env[name] ?? ''
  }
  const push = () => {
    if (inWord) tokens.push({ type: 'word', value: word, glob: glob && !quoted, quoted })
    word = ''
    inWord = false
    glob = false
    quoted = false
  }
  const readVar = (i) => {
    // Returns [value, nextIndex] for a $NAME, ${NAME} or $? at line[i] === '$'.
    if (line[i + 1] === '{') {
      const end = line.indexOf('}', i)
      if (end === -1) return ['$', i + 1]
      return [vars(line.slice(i + 2, end)), end + 1]
    }
    if (line[i + 1] === '?') return [vars('?'), i + 2]
    const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(line.slice(i + 1))
    if (!m) return ['$', i + 1]
    return [vars(m[0]), i + 1 + m[0].length]
  }

  let i = 0
  while (i < line.length) {
    const ch = line[i]
    if (ch === ' ' || ch === '\t') {
      push()
      i++
      continue
    }
    const op = OPERATORS.find((o) => line.startsWith(o, i))
    if (op) {
      push()
      tokens.push({ type: 'op', value: op, start: i })
      i += op.length
      continue
    }
    inWord = true
    if (ch === "'") {
      const end = line.indexOf("'", i + 1)
      if (end === -1) throw new Error("unexpected EOF while looking for matching `''")
      word += line.slice(i + 1, end)
      quoted = true
      i = end + 1
    } else if (ch === '"') {
      i++
      quoted = true
      while (i < line.length && line[i] !== '"') {
        if (line[i] === '\\' && i + 1 < line.length) {
          word += line[i + 1]
          i += 2
        } else if (line[i] === '$') {
          const [v, next] = readVar(i)
          word += v
          i = next
        } else word += line[i++]
      }
      if (i >= line.length) throw new Error('unexpected EOF while looking for matching `"\'')
      i++
    } else if (ch === '\\' && i + 1 < line.length) {
      word += line[i + 1]
      i += 2
    } else if (ch === '$') {
      const [v, next] = readVar(i)
      word += v
      i = next
    } else if (ch === '~' && word === '' && (i + 1 === line.length || /[\s/]/.test(line[i + 1]))) {
      word += sh.env.HOME
      i++
    } else {
      if (ch === '*' || ch === '?') glob = true
      word += ch
      i++
    }
  }
  push()
  return tokens
}

const globToRegex = (pattern) =>
  new RegExp('^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$')

/** Expands * and ? in the last part of a path, like `cat *.txt`. */
function expandGlob(word, sh) {
  const slash = word.lastIndexOf('/')
  const dirPart = slash >= 0 ? word.slice(0, slash + 1) : ''
  const pattern = word.slice(slash + 1)
  const dirNode = getNode(sh.fs, resolvePath(sh.cwd, dirPart || '.'))
  if (dirNode?.type !== 'dir') return [word]
  const re = globToRegex(pattern)
  const matches = Object.keys(dirNode.children)
    .filter((name) => re.test(name) && (pattern.startsWith('.') || !name.startsWith('.')))
    .sort()
    .map((name) => dirPart + name)
  return matches.length ? matches : [word]
}

/** Groups tokens into [{ op, pipeline: [{ argv, redirect }] }]. */
function parse(tokens) {
  const list = []
  let pipeline = []
  let stage = { argv: [], redirect: null }
  let joinOp = null

  const near = (token) => new Error(`syntax error near unexpected token \`${token}'`)
  // A stage needs a command, except a bare redirect like `> note.txt`, which
  // creates an empty file just as bash does.
  const endStage = (token) => {
    if (!stage.argv.length && !stage.redirect) throw near(token)
    pipeline.push(stage)
    stage = { argv: [], redirect: null }
  }
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.type === 'word') stage.argv.push(t)
    else if (t.value === '>' || t.value === '>>') {
      const target = tokens[++i]
      if (!target) throw near('newline')
      if (target.type !== 'word') throw near(target.value)
      stage.redirect = { append: t.value === '>>', path: target.value }
    } else if (t.value === '|') endStage('|')
    else {
      endStage(t.value)
      list.push({ op: joinOp, pipeline })
      pipeline = []
      joinOp = t.value
    }
  }
  if (stage.argv.length || stage.redirect) endStage('newline')
  else if (pipeline.length || joinOp === '&&' || joinOp === '||') throw near('newline')
  if (pipeline.length) list.push({ op: joinOp, pipeline })
  return list
}

/** !! and !n from history, like bash. Throws if an event is missing. */
function expandHistory(line, history) {
  if (!line.includes('!')) return line
  let missing = null
  const out = line.replace(/!(!|-?\d+|[A-Za-z][\w-]*)/g, (match, ref) => {
    let found
    if (ref === '!') found = history[history.length - 1]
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

function writeFile(sh, path, text, append) {
  if (path === '/dev/null') return null
  const segs = resolvePath(sh.cwd, path)
  const node = getNode(sh.fs, segs)
  if (node?.type === 'dir') return `bash: ${path}: Is a directory`
  if (node?.readonly || (!node && !canWrite(segs))) return `bash: ${path}: Read-only file system`
  const parent = getNode(sh.fs, segs.slice(0, -1))
  if (parent?.type !== 'dir') return `bash: ${path}: No such file or directory`
  if (node) {
    node.content = append ? node.content + text : text
    node.mtime = new Date()
  } else {
    parent.children[segs[segs.length - 1]] = { type: 'file', content: text, mtime: new Date(), created: true }
  }
  return null
}

const notFound = (name) => [
  <R>{name}: command not found</R>,
  <>
    <M>type</M> <C>help</C> <M>for a list</M>
  </>,
]

function runStage(stage, stdin, piped, sh, commands) {
  if (!stage.argv.length) return { out: [], err: [], code: 0 } // bare `> file`
  let words = stage.argv.flatMap((w) => (w.glob ? expandGlob(w.value, sh) : [w.value]))

  // Aliases expand once, on the first word.
  const alias = !stage.argv[0].quoted && sh.aliases[words[0]]
  if (alias) words = [...tokenize(alias, sh).map((t) => t.value), ...words.slice(1)]

  // `VAR=value` on its own sets a shell variable.
  if (words.length === 1 && /^[A-Za-z_]\w*=/.test(words[0])) {
    const [k, ...v] = words[0].split('=')
    sh.env[k] = v.join('=')
    return { out: [], err: [], code: 0 }
  }

  const [rawName, ...args] = words

  // A path as the command: /bin/ls runs ls; anything else is not executable here.
  if (rawName.includes('/')) {
    const segs = resolvePath(sh.cwd, rawName)
    const node = getNode(sh.fs, segs)
    if (!node) return { out: [], err: [`bash: ${rawName}: No such file or directory`], code: 127 }
    if (node.type === 'dir') return { out: [], err: [`bash: ${rawName}: Is a directory`], code: 126 }
    if (!node.exec) return { out: [], err: [`bash: ${rawName}: Permission denied`], code: 126 }
    words = [segs[segs.length - 1], ...args]
    return runStage({ ...stage, argv: words.map((value) => ({ value, quoted: true })) }, stdin, piped, sh, commands)
  }

  const name = rawName.toLowerCase()
  const command = Object.hasOwn(commands, name) ? commands[name] : null
  if (!command) return { out: [], err: notFound(rawName), code: 127 }
  try {
    return normalize(command({ args, stdin, piped: piped || !!stage.redirect, sh, name, commands }))
  } catch (e) {
    return { out: [], err: [`${name}: ${e.message}`], code: 1 }
  }
}

/**
 * Runs one line of input. Returns { clear, lines }: whether to wipe the
 * screen first, and what to print.
 */
export function runLine(raw, sh, commands) {
  // /bin lists every command this terminal knows.
  if (!sh.binInstalled) {
    installBin(sh.fs, Object.keys(commands).filter((n) => /^[\w-]+$/.test(n)))
    sh.binInstalled = true
  }

  // Empty or whitespace-only input: just a fresh prompt, nothing recorded.
  const typed = raw.trim()
  if (!typed) return { clear: false, lines: [] }

  let line
  try {
    line = expandHistory(typed, sh.history)
  } catch (e) {
    sh.lastCode = 1
    return { clear: false, lines: [<R>bash: {e.message}</R>] }
  }
  sh.history.push(line)

  // Check the whole line first, then split it at &&, || and ; so each command
  // expands its $VARS when it runs (`export X=1; echo $X` works).
  const segments = []
  try {
    const tokens = tokenize(line, sh)
    parse(tokens)
    let from = 0
    let op = null
    for (const t of tokens) {
      if (t.type !== 'op' || !['&&', '||', ';'].includes(t.value)) continue
      segments.push({ op, text: line.slice(from, t.start) })
      op = t.value
      from = t.start + t.value.length
    }
    segments.push({ op, text: line.slice(from) })
  } catch (e) {
    sh.lastCode = 2
    return { clear: false, lines: [<R>bash: {e.message}</R>] }
  }

  // Like bash, show the command a history reference expanded to.
  let lines = line !== typed ? [line] : []
  let clear = false
  let code = 0
  for (const { op, text } of segments) {
    if (!text.trim()) continue
    if ((op === '&&' && code !== 0) || (op === '||' && code === 0)) continue
    const [{ pipeline }] = parse(tokenize(text, sh))
    let stdin = null
    for (let i = 0; i < pipeline.length; i++) {
      const stage = pipeline[i]
      const last = i === pipeline.length - 1
      const result = runStage(stage, stdin, !last, sh, commands)
      if (result.clear) {
        clear = true
        lines = []
      }
      lines.push(...result.err.map((e) => (typeof e === 'string' ? <R>{e}</R> : e)))
      code = result.code
      const text = result.out.map(toText)
      if (stage.redirect) {
        const error = writeFile(sh, stage.redirect.path, text.length ? text.join('\n') + '\n' : '', stage.redirect.append)
        if (error) {
          lines.push(<R>{error}</R>)
          code = 1
        }
        stdin = []
      } else if (last) lines.push(...result.out)
      else stdin = text.flatMap((t) => t.split('\n'))
    }
    sh.lastCode = code
  }
  return { clear, lines }
}

/**
 * Tab completion. Returns { value } with the completed input and, when there
 * is more than one match, { options } to show.
 */
export function complete(value, sh, commands) {
  const m = /(^|\s)(\S*)$/.exec(value)
  const word = m[2]
  const before = value.slice(0, value.length - word.length)
  const isCommand = !before.trim() || /(\||&&|;)\s*$/.test(before)

  let candidates
  let prefix = ''
  if (isCommand) {
    candidates = [...Object.keys(commands), ...Object.keys(sh.aliases)].filter((c) => c.startsWith(word.toLowerCase()))
    candidates = [...new Set(candidates)].sort()
  } else {
    const slash = word.lastIndexOf('/')
    prefix = slash >= 0 ? word.slice(0, slash + 1) : ''
    const partial = word.slice(slash + 1)
    const expandedPrefix = prefix.startsWith('~') ? sh.env.HOME + prefix.slice(1) : prefix
    const dirNode = getNode(sh.fs, resolvePath(sh.cwd, expandedPrefix || '.'))
    if (dirNode?.type !== 'dir') return { value }
    candidates = Object.entries(dirNode.children)
      .filter(([name]) => name.startsWith(partial) && (partial.startsWith('.') || !name.startsWith('.')))
      .map(([name, node]) => (node.type === 'dir' ? `${name}/` : name))
      .sort()
  }
  if (!candidates.length) return { value }
  if (candidates.length === 1) {
    const done = candidates[0]
    const tail = isCommand || !done.endsWith('/') ? ' ' : ''
    return { value: before + prefix + done + tail }
  }
  let common = candidates[0]
  for (const c of candidates) while (!c.startsWith(common)) common = common.slice(0, -1)
  const typedPart = isCommand ? word : word.slice(prefix.length)
  return {
    value: before + prefix + (common.length > typedPart.length ? common : typedPart),
    options: candidates,
  }
}

export { displayPath }
