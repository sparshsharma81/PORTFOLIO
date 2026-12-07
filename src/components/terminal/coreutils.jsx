// File and text commands: ls, cat, cp, rm, chmod, grep, sed, awk and
// friends. They obey Unix permissions on the in-memory filesystem, so the
// same command can work as root and fail as a normal user, like the real ones.

import { A, C, M, V } from './spans.jsx'
import {
  absPath,
  accounts,
  addChild,
  can,
  cannotModify,
  dict,
  getNode,
  isRoot,
  lookup,
  modeString,
  newNode,
  nodeSize,
  readText,
  realSegs,
  removeChild,
  resolvePath,
  textLines,
  writeContent,
} from './fs.js'
import { deviceLines, junk } from './shell.jsx'
import { breToJs, ereToJs, safeRegExp, MATCH_LIMIT } from './regex.js'
import { formatPrintf, unescape } from './builtins.jsx'
import { awk, awkReadsInput } from './awk.js'
import { note } from './machine.js'

// My own files in ~. Deleting them earns a comment.
const PORTFOLIO_FILES = ['README.md', 'about.txt', 'contact.txt', 'skills.txt', 'experience.txt', 'projects', 'Sparsh_Sharma_Resume.pdf']

/** Splits flags from arguments. Options in `withValue` take the next word, e.g. `-n 5`. */
export function parseOpts(args, withValue = []) {
  const flags = new Set()
  const values = {}
  const rest = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--') {
      rest.push(...args.slice(i + 1))
      break
    }
    if (a.startsWith('--') && a.length > 2) {
      const [k, v] = a.slice(2).split('=')
      flags.add(k)
      if (v !== undefined) values[k] = v
      else if (withValue.includes(k)) values[k] = args[++i]
    } else if (/^-\d+$/.test(a)) values.n = a.slice(1)
    else if (a.startsWith('-') && a.length > 1) {
      for (let j = 1; j < a.length; j++) {
        const f = a[j]
        if (withValue.includes(f)) {
          values[f] = a.slice(j + 1) || args[++i]
          break
        }
        flags.add(f)
      }
    } else rest.push(a)
  }
  return { flags, values, rest }
}

const fmtDate = (d) => {
  const month = d.toLocaleString('en-US', { month: 'short' })
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return `${month} ${String(d.getDate()).padStart(2)} ${time}`
}

export const humanSize = (n) =>
  n < 1024 ? `${n}` : n < 1024 ** 2 ? `${(n / 1024).toFixed(1)}K` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)}M` : `${(n / 1024 ** 3).toFixed(1)}G`

const INFINITE = new Set(['zero', 'random', 'urandom', 'sda', 'sda1', 'full'])

/**
 * Reads the files named in `paths`, or stdin. With nothing piped in, reads
 * the keyboard until Ctrl+D, like the real tools.
 */
async function readInputs(cmd, paths, ctx) {
  const inputs = []
  const err = []
  const list = paths.length ? paths : ['-']
  for (const p of list) {
    if (p === '-') {
      if (ctx.stdin != null) inputs.push({ name: null, lines: ctx.stdin })
      else {
        const lines = []
        for (;;) {
          const l = await ctx.readLine('')
          if (l == null) break
          lines.push(l)
        }
        inputs.push({ name: null, lines })
      }
      continue
    }
    const r = lookup(ctx.sh, p)
    if (r.err) err.push(`${cmd}: ${p}: ${r.err}`)
    else if (r.node.type === 'dir') err.push(`${cmd}: ${p}: Is a directory`)
    else if (!can(ctx.sh, r.node, 'r')) err.push(`${cmd}: ${p}: Permission denied`)
    else if (r.node.type === 'dev') inputs.push({ name: p, lines: deviceLines(r.node), node: r.node })
    else inputs.push({ name: p, lines: textLines(r.node, ctx.sh), node: r.node })
  }
  return { inputs, err }
}

/** Visits a tree the way find and grep -r do, reporting unreadable folders. */
function visit(sh, node, path, fn, err, cmd, depth = 0, budget = { n: 0 }) {
  if (++budget.n > 60000) return
  if (fn(node, path, depth) === false) return
  if (node.type !== 'dir') return
  if (!can(sh, node, 'r') || !can(sh, node, 'x')) {
    err.push(`${cmd}: '${path}': Permission denied`)
    return
  }
  for (const name of Object.keys(node.children).sort()) {
    const child = node.children[name]
    const p = path === '/' ? `/${name}` : `${path.replace(/\/$/, '')}/${name}`
    visit(sh, child, p, fn, err, cmd, depth + 1, budget)
  }
}

/** Colours markdown headings and quotes when printing to the screen. */
function pretty(line) {
  if (/^#{1,6} /.test(line)) return <A>{line}</A>
  if (/^> /.test(line)) return <M>{line}</M>
  return line
}

function markMatches(line, re) {
  const parts = []
  let last = 0
  for (const m of line.matchAll(re)) {
    if (!m[0]) break
    parts.push(line.slice(last, m.index), <A key={m.index}>{m[0]}</A>)
    last = m.index + m[0].length
  }
  parts.push(line.slice(last))
  return <>{parts}</>
}

function colorName(name, n, piped) {
  if (piped) return name
  if (n.type === 'dir') return <C>{name}</C>
  if (n.type === 'link') return <A>{name}</A>
  if (n.type === 'dev') return <A>{name}</A>
  if (n.mode & 0o111) return <V>{name}</V>
  return name
}

function cloneTree(sh, n, preserve) {
  const copy = { ...n, mtime: preserve ? n.mtime : new Date(), created: true }
  if (!preserve || !isRoot(sh)) {
    copy.owner = sh.user
    copy.group = sh.user
    if (!isRoot(sh)) copy.mode = n.mode & 0o777
  }
  delete copy.repo
  delete copy.committed
  delete copy.pseudo
  delete copy.gen
  delete copy.sysrq
  if (n.gen) copy.content = n.gen(sh)
  if (n.type === 'dir') copy.children = dict(Object.fromEntries(Object.entries(n.children).map(([k, v]) => [k, cloneTree(sh, v, preserve)])))
  return copy
}

const unreadable = (sh, n) => {
  if (!can(sh, n, 'r')) return true
  if (n.type === 'dir') return Object.values(n.children).some((c) => unreadable(sh, c))
  return false
}

// ---------- sed ----------

function compileRegex(pattern, { extended, ignoreCase, global }) {
  const src = extended ? ereToJs(pattern) : breToJs(pattern)
  return safeRegExp(src, `${global ? 'g' : ''}${ignoreCase ? 'i' : ''}`)
}

function sedReplacement(rep) {
  return (match, ...rest) => {
    const groups = rest.slice(0, -2)
    let out = ''
    for (let i = 0; i < rep.length; i++) {
      const c = rep[i]
      if (c === '\\' && i + 1 < rep.length) {
        const n = rep[++i]
        if (/\d/.test(n)) out += groups[Number(n) - 1] ?? ''
        else if (n === 'n') out += '\n'
        else if (n === 't') out += '\t'
        else out += n
      } else if (c === '&') out += match
      else out += c
    }
    return out
  }
}

function parseSed(script, extended) {
  const cmds = []
  let i = 0
  const src = script
  const ws = () => {
    while (i < src.length && /[\s;]/.test(src[i])) i++
  }
  const delimited = (d) => {
    let s = ''
    while (i < src.length && src[i] !== d) {
      if (src[i] === '\\' && src[i + 1] === d) {
        s += d
        i += 2
        continue
      }
      if (src[i] === '\\' && i + 1 < src.length) {
        s += src[i] + src[i + 1]
        i += 2
        continue
      }
      s += src[i++]
    }
    if (src[i] !== d) throw new Error(`-e expression #1, char ${i}: unterminated \`s' command`)
    i++
    return s
  }
  const address = () => {
    if (src[i] === '$') {
      i++
      return { last: true }
    }
    const n = /^\d+/.exec(src.slice(i))
    if (n) {
      i += n[0].length
      return { line: Number(n[0]) }
    }
    if (src[i] === '/') {
      i++
      return { re: compileRegex(delimited('/'), { extended }) }
    }
    return null
  }
  while (i < src.length) {
    ws()
    if (i >= src.length) break
    const cmd = { a1: address(), a2: null, neg: false }
    if (cmd.a1 && src[i] === ',') {
      i++
      cmd.a2 = address()
    }
    while (src[i] === ' ') i++
    if (src[i] === '!') {
      cmd.neg = true
      i++
    }
    while (src[i] === ' ') i++
    const c = src[i++]
    cmd.c = c
    if (c === 's') {
      const d = src[i++]
      const pat = delimited(d)
      const rep = delimited(d)
      const fl = /^[gipI0-9]*/.exec(src.slice(i))[0]
      i += fl.length
      cmd.re = compileRegex(pat, { extended, ignoreCase: /[iI]/.test(fl), global: fl.includes('g') })
      cmd.nth = Number(/\d+/.exec(fl)?.[0] ?? 0)
      cmd.print = fl.includes('p')
      cmd.rep = sedReplacement(rep)
    } else if (c === 'y') {
      const d = src[i++]
      cmd.from = delimited(d)
      cmd.to = delimited(d)
    } else if ('aic'.includes(c)) {
      const m = /^\\?\s*([^;\n]*)/.exec(src.slice(i))
      cmd.text = m[1]
      i += m[0].length
    } else if (c === 'q' || c === 'Q') {
      const m = /^\s*(\d*)/.exec(src.slice(i))
      cmd.code = Number(m[1] || 0)
      i += m[0].length
    } else if (!'dpPn=hHgGxNDl'.includes(c ?? '')) throw new Error(`-e expression #1, char ${i}: unknown command: \`${c ?? ''}'`)
    cmds.push(cmd)
  }
  return cmds
}

function runSed(cmds, lines, quiet) {
  const out = []
  let code = 0
  const total = lines.length
  const active = cmds.map(() => false)
  const matches = (a, n, text) => (a.last ? n === total : a.line !== undefined ? n === a.line : a.re.test(text))
  for (let n = 1; n <= total; n++) {
    let ps = lines[n - 1]
    let deleted = false
    let quit = false
    const after = []
    for (let k = 0; k < cmds.length && !deleted && !quit; k++) {
      const cmd = cmds[k]
      let hit = true
      if (cmd.a1) {
        if (cmd.a2) {
          if (active[k]) {
            hit = true
            if (matches(cmd.a2, n, ps) || (cmd.a2.line !== undefined && n >= cmd.a2.line)) active[k] = false
          } else if (matches(cmd.a1, n, ps)) {
            hit = true
            active[k] = !(cmd.a2.line !== undefined && cmd.a2.line <= n)
          } else hit = false
        } else hit = matches(cmd.a1, n, ps)
      }
      if (cmd.re) cmd.re.lastIndex = 0
      if (hit === cmd.neg) continue
      switch (cmd.c) {
        case 's': {
          let count = 0
          const next = ps.slice(0, MATCH_LIMIT).replace(cmd.re, (...m) => {
            count++
            if (cmd.nth && count !== cmd.nth) return m[0]
            return cmd.rep(...m)
          })
          if (next !== ps.slice(0, MATCH_LIMIT) || count) {
            ps = next + ps.slice(MATCH_LIMIT)
            if (cmd.print) out.push(ps)
          }
          break
        }
        case 'y':
          ps = [...ps].map((ch) => (cmd.from.includes(ch) ? cmd.to[cmd.from.indexOf(ch)] ?? ch : ch)).join('')
          break
        case 'd':
          deleted = true
          break
        case 'p':
          out.push(ps)
          break
        case '=':
          out.push(String(n))
          break
        case 'a':
          after.push(cmd.text)
          break
        case 'i':
          out.push(cmd.text)
          break
        case 'c':
          out.push(cmd.text)
          deleted = true
          break
        case 'q':
          quit = true
          code = cmd.code
          break
        case 'Q':
          quit = true
          deleted = true
          code = cmd.code
          break
      }
    }
    if (!deleted && !quiet) out.push(ps)
    out.push(...after)
    if (quit) break
  }
  return { out, code }
}

// ---------- commands ----------

export const coreutils = {
  pwd: ({ sh, args }) => [absPath(args.includes('-P') ? realSegs(sh.fs, sh.cwd) ?? sh.cwd : sh.cwd)],

  echo: ({ args }) => {
    let i = 0
    let esc = false
    while (i < args.length && /^-[neE]+$/.test(args[i])) {
      if (args[i].includes('e')) esc = true
      i++
    }
    const text = args.slice(i).join(' ')
    return [esc ? unescape(text).text : text]
  },

  printf: ({ args }) => {
    if (!args.length) return { err: ['printf: missing operand'] }
    const { text, errors } = formatPrintf(args[0], args.slice(1))
    return { out: text ? text.replace(/\n$/, '').split('\n') : [], err: errors }
  },

  ls: ({ args, sh, piped }) => {
    const { flags, rest } = parseOpts(args)
    const all = flags.has('a') || flags.has('all')
    const almostAll = flags.has('A')
    const long = flags.has('l') || flags.has('n') || flags.has('g') || flags.has('o')
    const human = flags.has('h')
    const dirOnly = flags.has('d')
    const classify = flags.has('F')
    const recursive = flags.has('R')
    const onePerLine = flags.has('1') || piped
    const targets = rest.length ? rest : ['.']
    const out = []
    const err = []
    const users = accounts(sh).users

    const sortEntries = (entries) => {
      const sorted = [...entries]
      if (flags.has('t')) sorted.sort(([, a], [, b]) => b.mtime - a.mtime)
      else if (flags.has('S')) sorted.sort(([, a], [, b]) => nodeSize(b) - nodeSize(a))
      else sorted.sort(([a], [b]) => a.replace(/^\./, '').toLowerCase().localeCompare(b.replace(/^\./, '').toLowerCase()))
      if (flags.has('r')) sorted.reverse()
      return sorted
    }
    const suffix = (n) => (!classify ? '' : n.type === 'dir' ? '/' : n.type === 'link' ? '@' : n.mode & 0o111 ? '*' : '')

    const render = (entries, isDir) => {
      if (long) {
        if (isDir) out.push(`total ${entries.reduce((s, [, n]) => s + Math.ceil(nodeSize(n) / 1024) * (n.type === 'dir' ? 4 : 1), 0)}`)
        const owner = (n) => (flags.has('n') ? String(users[n.owner]?.uid ?? n.owner) : n.owner)
        const group = (n) => (flags.has('n') ? String(n.group === 'root' ? 0 : users[n.group]?.gid ?? n.group) : n.group)
        const size = (n) => (n.type === 'dev' ? `${n.block ? 8 : 1}, ${n.block ? (n.dev === 'sda' ? 0 : 1) : 3}` : human ? humanSize(nodeSize(n)) : String(nodeSize(n)))
        const wo = Math.max(0, ...entries.map(([, n]) => owner(n).length))
        const wg = Math.max(0, ...entries.map(([, n]) => group(n).length))
        const ws = Math.max(0, ...entries.map(([, n]) => size(n).length))
        const wl = Math.max(0, ...entries.map(([, n]) => String(n.type === 'dir' ? Object.keys(n.children).length + 2 : 1).length))
        for (const [name, n] of entries) {
          const links = String(n.type === 'dir' ? Object.keys(n.children).length + 2 : 1).padStart(wl)
          const cols = [modeString(n), links]
          if (!flags.has('g')) cols.push(owner(n).padEnd(wo))
          if (!flags.has('o')) cols.push(group(n).padEnd(wg))
          cols.push(size(n).padStart(ws), fmtDate(n.mtime))
          out.push(
            <>
              {cols.join(' ')} {colorName(name, n, piped)}
              {suffix(n)}
              {n.type === 'link' ? ` -> ${n.target}` : ''}
            </>,
          )
        }
      } else if (onePerLine) out.push(...entries.map(([name, n]) => <>{colorName(name, n, piped)}{suffix(n)}</>))
      else if (entries.length)
        out.push(
          <>
            {entries.map(([name, n], i) => (
              <span key={name}>
                {i > 0 && '  '}
                {colorName(name, n, piped)}
                {suffix(n)}
              </span>
            ))}
          </>,
        )
    }

    const listDir = (target, segs, n, header) => {
      if (!can(sh, n, 'r')) {
        err.push(`ls: cannot open directory '${target}': Permission denied`)
        return
      }
      let entries = Object.entries(n.children).filter(([name]) => all || almostAll || !name.startsWith('.'))
      entries = sortEntries(entries)
      if (all) entries.unshift(['.', n], ['..', getNode(sh.fs, segs.slice(0, -1)) ?? n])
      if (header) out.push(`${target}:`)
      render(entries, true)
      if (recursive) {
        for (const [name, child] of entries) {
          if (name === '.' || name === '..' || child.type !== 'dir') continue
          out.push('')
          listDir(`${target.replace(/\/$/, '')}/${name}`, [...segs, name], child, true)
          if (out.length > 20000) return
        }
      }
    }

    const files = []
    const dirs = []
    for (const target of targets) {
      const r = lookup(sh, target, { follow: !long || target.endsWith('/') })
      if (r.err) {
        err.push(`ls: cannot access '${target}': ${r.err}`)
        continue
      }
      let n = r.node
      if (n.type === 'link' && !long) n = getNode(sh.fs, r.segs) ?? n
      if (n.type === 'dir' && !dirOnly) dirs.push([target, r.segs, n])
      else files.push([target, n])
    }
    if (files.length) render(files, false)
    dirs.forEach(([target, segs, n], k) => {
      if (files.length || k > 0) out.push('')
      listDir(target, segs, n, targets.length > 1 || recursive)
    })
    return { out, err, code: err.length ? 2 : 0 }
  },

  tree: ({ args, sh, piped }) => {
    const { flags, values, rest } = parseOpts(args, ['L'])
    const target = rest[0] ?? '.'
    const r = lookup(sh, target)
    if (r.err) return { out: [`${target}  [error opening dir]`, '', '0 directories, 0 files'], code: 2 }
    const maxDepth = values.L ? Number(values.L) : Infinity
    const out = [piped ? target : <C>{target}</C>]
    let dirs = 0
    let files = 0
    const draw = (dirNode, indent, depth) => {
      if (!can(sh, dirNode, 'r')) return
      const entries = Object.entries(dirNode.children)
        .filter(([name, c]) => (flags.has('a') || !name.startsWith('.')) && (!flags.has('d') || c.type === 'dir'))
        .sort(([a], [b]) => a.localeCompare(b))
      entries.forEach(([name, child], i) => {
        if (out.length > 5000) return
        const lastOne = i === entries.length - 1
        if (child.type === 'dir') dirs++
        else files++
        const denied = child.type === 'dir' && !can(sh, child, 'r')
        out.push(
          <>
            <M>{indent + (lastOne ? '└── ' : '├── ')}</M>
            {colorName(name, child, piped)}
            {child.type === 'link' ? ` -> ${child.target}` : ''}
            {denied ? '  [error opening dir]' : ''}
          </>,
        )
        if (child.type === 'dir' && depth + 1 < maxDepth) draw(child, indent + (lastOne ? '    ' : '│   '), depth + 1)
      })
    }
    if (r.node.type === 'dir') draw(r.node, '', 0)
    out.push('', `${dirs} director${dirs === 1 ? 'y' : 'ies'}, ${files} file${files === 1 ? '' : 's'}`)
    return out
  },

  cat: async (ctx) => {
    const { flags, rest } = parseOpts(ctx.args)
    const number = flags.has('n') || flags.has('b')
    let n = 1
    const num = (line) =>
      number && !(flags.has('b') && !line) ? (
        <>
          <M>{String(n++).padStart(6)}  </M>
          {line}
        </>
      ) : (
        line
      )
    const err = []
    for (const p of rest.length ? rest : ['-']) {
      if (p === '-' && ctx.stdin == null) {
        // Like real cat: echo each line typed until Ctrl+D.
        for (;;) {
          const l = await ctx.readLine('')
          if (l == null) break
          ctx.write([num(l)])
        }
        continue
      }
      if (p === '-') {
        ctx.write(ctx.stdin.map(num))
        continue
      }
      const r = lookup(ctx.sh, p)
      if (r.err) err.push(`cat: ${p}: ${r.err}`)
      else if (r.node.type === 'dir') err.push(`cat: ${p}: Is a directory`)
      else if (!can(ctx.sh, r.node, 'r')) err.push(`cat: ${p}: Permission denied`)
      else if (r.node.type === 'dev') {
        if (!INFINITE.has(r.node.dev)) continue
        if (ctx.piped) {
          ctx.write(deviceLines(r.node, 256))
          continue
        }
        // An endless device: keep printing until Ctrl+C.
        ctx.error(err.splice(0))
        for (;;) {
          if (r.node.dev !== 'zero' && r.node.dev !== 'full') ctx.write(Array.from({ length: 6 }, () => junk(72)))
          await ctx.sleep(40)
        }
      } else {
        const md = !ctx.piped && p.endsWith('.md')
        ctx.write(textLines(r.node, ctx.sh).map((l) => num(md ? pretty(l) : l)))
      }
    }
    return { err }
  },

  tac: async (ctx) => {
    const { inputs, err } = await readInputs('tac', ctx.args, ctx)
    return { out: inputs.flatMap((x) => [...x.lines].reverse()), err }
  },

  nl: async (ctx) => {
    const { inputs, err } = await readInputs('nl', parseOpts(ctx.args).rest, ctx)
    let n = 1
    return { out: inputs.flatMap((x) => x.lines.map((l) => (l ? `${String(n++).padStart(6)}\t${l}` : ''))), err }
  },

  head: (ctx) => headTail('head', ctx),
  tail: (ctx) => headTail('tail', ctx),

  grep: async (ctx) => {
    const { args, sh } = ctx
    const flags = new Set()
    const patterns = []
    const rest = []
    let after = 0
    let before = 0
    for (let i = 0; i < args.length; i++) {
      const a = args[i]
      if (a === '-e') patterns.push(args[++i] ?? '')
      else if (/^-[ABC]\d*$/.test(a)) {
        const n = Number(a.slice(2) || args[++i])
        if (a[1] !== 'B') after = n
        if (a[1] !== 'A') before = n
      } else if (a.startsWith('--')) flags.add(a.slice(2).split('=')[0])
      else if (/^-[a-zA-Z]+$/.test(a)) for (const f of a.slice(1)) flags.add(f)
      else rest.push(a)
    }
    if (!patterns.length) {
      if (!rest.length) return { err: ['Usage: grep [OPTION]... PATTERNS [FILE]...', "Try 'grep --help' for more information."], code: 2 }
      patterns.push(rest.shift())
    }
    const extended = flags.has('E') || ctx.name === 'egrep'
    const fixed = flags.has('F') || ctx.name === 'fgrep'
    let re
    try {
      const src = patterns
        .map((p) => (fixed ? p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : extended ? ereToJs(p) : breToJs(p)))
        .map((p) => (flags.has('w') ? `\\b(?:${p})\\b` : flags.has('x') ? `^(?:${p})$` : p))
        .join('|')
      re = safeRegExp(src, flags.has('i') || flags.has('ignore-case') ? 'gi' : 'g')
    } catch (e) {
      return { err: [`grep: ${e.message}`], code: 2 }
    }
    const recursive = flags.has('r') || flags.has('R')
    let sources = []
    let err = []
    if (recursive) {
      for (const p of rest.length ? rest : ['.']) {
        const r = lookup(sh, p)
        if (r.err) {
          err.push(`grep: ${p}: ${r.err}`)
          continue
        }
        visit(
          sh,
          r.node,
          p,
          (n, path) => {
            if (n.type === 'file' && !n.binary) {
              if (can(sh, n, 'r')) sources.push({ name: path.replace(/^\.\//, ''), lines: textLines(n, sh) })
              else err.push(`grep: ${path}: Permission denied`)
            }
          },
          err,
          'grep',
        )
      }
      err = err.map((e) => e.replace(/^grep: '(.*)': /, 'grep: $1: '))
    } else ({ inputs: sources, err } = await readInputs('grep', rest, ctx))
    if (flags.has('s')) err = []

    const showName = !flags.has('h') && (flags.has('H') || sources.length > 1 || recursive)
    const out = []
    let total = 0
    for (const { name, lines, node } of sources) {
      if (node?.binary) {
        if (lines.some((l) => ((re.lastIndex = 0), re.test(l)))) out.push(`grep: ${name}: binary file matches`)
        continue
      }
      let count = 0
      let lastPrinted = -1
      lines.forEach((line, i) => {
        re.lastIndex = 0
        const hit = re.test(line.slice(0, MATCH_LIMIT)) !== flags.has('v')
        if (!hit) return
        count++
        if (flags.has('c') || flags.has('l') || flags.has('q') || flags.has('L')) return
        const prefix = (n, sep) => `${showName ? `${name ?? '(standard input)'}${sep}` : ''}${flags.has('n') ? `${n + 1}${sep}` : ''}`
        for (let k = Math.max(lastPrinted + 1, i - before); k < i; k++) out.push(`${prefix(k, '-')}${lines[k]}`)
        if (flags.has('o') && !flags.has('v')) {
          re.lastIndex = 0
          for (const m of line.slice(0, MATCH_LIMIT).matchAll(re)) if (m[0]) out.push(<>{prefix(i, ':') && <V>{prefix(i, ':')}</V>}{ctx.piped ? m[0] : <A>{m[0]}</A>}</>)
        } else {
          const p = prefix(i, ':')
          out.push(
            <>
              {p && (ctx.piped ? p : <V>{p}</V>)}
              {ctx.piped || flags.has('v') ? line : markMatches(line, re)}
            </>,
          )
        }
        lastPrinted = i
        for (let k = i + 1; k <= Math.min(lines.length - 1, i + after); k++) {
          out.push(`${prefix(k, '-')}${lines[k]}`)
          lastPrinted = k
        }
      })
      if (flags.has('c')) out.push(showName ? `${name}:${count}` : String(count))
      if (flags.has('l') && count) out.push(name ?? '(standard input)')
      if (flags.has('L') && !count) out.push(name ?? '(standard input)')
      total += count
    }
    if (flags.has('q')) return { code: total ? 0 : 1 }
    return { out, err, code: err.length && !total ? 2 : total ? 0 : 1 }
  },

  wc: async (ctx) => {
    const { flags, rest } = parseOpts(ctx.args)
    const { inputs, err } = await readInputs('wc', rest, ctx)
    const pick = ['l', 'w', 'c', 'm'].filter((f) => flags.has(f))
    const cols = pick.length ? pick.map((f) => (f === 'm' ? 'c' : f)) : ['l', 'w', 'c']
    const totals = { l: 0, w: 0, c: 0 }
    const row = (counts, name) => cols.map((f) => String(counts[f]).padStart(cols.length > 1 ? 7 : 0)).join(' ') + (name ? ` ${name}` : '')
    const out = inputs.map(({ name, lines, node }) => {
      const text = lines.join('\n') + (lines.length ? '\n' : '')
      const counts = { l: lines.length, w: text.split(/\s+/).filter(Boolean).length, c: node?.binary ? node.size : new TextEncoder().encode(text).length }
      for (const k of Object.keys(totals)) totals[k] += counts[k]
      return row(counts, name)
    })
    if (inputs.length > 1) out.push(row(totals, 'total'))
    return { out, err }
  },

  sort: async (ctx) => {
    const { flags, values, rest } = parseOpts(ctx.args, ['k', 't'])
    const { inputs, err } = await readInputs('sort', rest, ctx)
    let lines = inputs.flatMap((x) => x.lines)
    const field = values.k ? Number(values.k.split(',')[0].replace(/\D.*$/, '')) : 0
    const key = (l) => {
      if (!field) return l
      const parts = values.t ? l.split(values.t) : l.trim().split(/\s+/)
      return parts[field - 1] ?? ''
    }
    const numeric = flags.has('n') || flags.has('h') || /n/.test(values.k ?? '')
    const fold = flags.has('f')
    const cmp = numeric
      ? (a, b) => (parseFloat(key(a)) || 0) - (parseFloat(key(b)) || 0)
      : (a, b) => {
          const x = fold ? key(a).toLowerCase() : key(a)
          const y = fold ? key(b).toLowerCase() : key(b)
          return x < y ? -1 : x > y ? 1 : 0
        }
    lines = [...lines].sort(cmp)
    if (flags.has('r')) lines.reverse()
    if (flags.has('u')) lines = lines.filter((l, i) => i === 0 || cmp(l, lines[i - 1]) !== 0)
    if (flags.has('R')) lines.sort(() => Math.random() - 0.5)
    return { out: lines, err }
  },

  shuf: async (ctx) => {
    const { inputs, err } = await readInputs('shuf', parseOpts(ctx.args).rest, ctx)
    const lines = inputs.flatMap((x) => x.lines)
    for (let i = lines.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[lines[i], lines[j]] = [lines[j], lines[i]]
    }
    return { out: lines, err }
  },

  uniq: async (ctx) => {
    const { flags, rest } = parseOpts(ctx.args)
    const { inputs, err } = await readInputs('uniq', rest, ctx)
    const groups = []
    const same = (a, b) => (flags.has('i') ? a.toLowerCase() === b.toLowerCase() : a === b)
    for (const line of inputs.flatMap((x) => x.lines)) {
      if (groups.length && same(groups[groups.length - 1][0], line)) groups[groups.length - 1][1]++
      else groups.push([line, 1])
    }
    const kept = groups.filter(([, n]) => (flags.has('d') ? n > 1 : flags.has('u') ? n === 1 : true))
    return { out: kept.map(([l, n]) => (flags.has('c') ? `${String(n).padStart(7)} ${l}` : l)), err }
  },

  rev: async (ctx) => {
    const { inputs, err } = await readInputs('rev', ctx.args, ctx)
    return { out: inputs.flatMap((x) => x.lines).map((l) => [...l].reverse().join('')), err }
  },

  cut: async (ctx) => {
    const { flags, values, rest } = parseOpts(ctx.args, ['d', 'f', 'c', 'b'])
    const list = values.f ?? values.c ?? values.b
    if (!list) return { err: ['cut: you must specify a list of bytes, characters, or fields', "Try 'cut --help' for more information."] }
    const ranges = list.split(',').map((r) => {
      const [a, b] = r.split('-')
      return [a ? Number(a) : 1, r.includes('-') ? (b ? Number(b) : Infinity) : Number(a)]
    })
    const want = (n) => ranges.some(([a, b]) => n >= a && n <= b)
    const { inputs, err } = await readInputs('cut', rest, ctx)
    const delim = values.d ?? '\t'
    const out = []
    for (const line of inputs.flatMap((x) => x.lines)) {
      if (values.f) {
        if (!line.includes(delim)) {
          if (!flags.has('s')) out.push(line)
          continue
        }
        out.push(line.split(delim).filter((_, i) => want(i + 1)).join(delim))
      } else out.push([...line].filter((_, i) => want(i + 1)).join(''))
    }
    return { out, err }
  },

  tr: async (ctx) => {
    const { flags, rest } = parseOpts(ctx.args)
    const expand = (set) => {
      const named = { '[:upper:]': 'A-Z', '[:lower:]': 'a-z', '[:digit:]': '0-9', '[:alpha:]': 'a-zA-Z', '[:alnum:]': 'a-zA-Z0-9', '[:space:]': ' \t\n', '[:punct:]': '!-/:-@[-`{-~' }
      let s = unescape(set.replace(/\[:\w+:\]/g, (m) => named[m] ?? m)).text
      let outSet = ''
      for (let i = 0; i < s.length; i++) {
        if (s[i + 1] === '-' && i + 2 < s.length) {
          const a = s.charCodeAt(i)
          const b = s.charCodeAt(i + 2)
          for (let c = a; c <= b && outSet.length < 4096; c++) outSet += String.fromCharCode(c)
          i += 2
        } else outSet += s[i]
      }
      return outSet
    }
    if (!rest.length) return { err: ['tr: missing operand', "Try 'tr --help' for more information."] }
    const from = expand(rest[0])
    const to = rest[1] !== undefined ? expand(rest[1]) : ''
    if (ctx.stdin == null) return { err: ['tr: reading from the keyboard is not supported here; pipe text in: echo hi | tr a-z A-Z'] }
    const lines = ctx.stdin.map((line) => {
      let s = ''
      for (const ch of line) {
        const k = from.indexOf(ch)
        const inSet = flags.has('c') ? k === -1 : k !== -1
        if (flags.has('d') && inSet) continue
        if (!flags.has('d') && inSet && to) s += flags.has('c') ? to[to.length - 1] : to[Math.min(k, to.length - 1)]
        else s += ch
      }
      if (flags.has('s')) {
        const squeeze = to || from
        s = s.replace(/(.)\1+/g, (m, c) => (squeeze.includes(c) ? c : m))
      }
      return s
    })
    if (from.includes('\n') && (flags.has('d') || to)) return [lines.join(flags.has('d') ? '' : to[Math.min(from.indexOf('\n'), to.length - 1)])]
    return lines
  },

  tee: async (ctx) => {
    const { flags, rest } = parseOpts(ctx.args)
    const lines = ctx.stdin ?? []
    const err = []
    const text = lines.length ? lines.join('\n') + '\n' : ''
    for (const p of rest) {
      const r = lookup(ctx.sh, p)
      if (r.err && r.err !== 'No such file or directory') {
        err.push(`tee: ${p}: ${r.err}`)
        continue
      }
      let n = r.node
      if (n) {
        if (n.type === 'dir') {
          err.push(`tee: ${p}: Is a directory`)
          continue
        }
        if (!can(ctx.sh, n, 'w')) {
          err.push(`tee: ${p}: Permission denied`)
          continue
        }
        if (n.type === 'dev') continue
      } else {
        const parent = getNode(ctx.sh.fs, r.segs.slice(0, -1))
        const why = parent ? cannotModify(ctx.sh, parent) : 'No such file or directory'
        if (why) {
          err.push(`tee: ${p}: ${why}`)
          continue
        }
        n = newNode(ctx.sh, 'file', { content: '' })
        const e = addChild(ctx.sh, parent, r.name, n)
        if (e) {
          err.push(`tee: ${p}: ${e}`)
          continue
        }
      }
      const e = writeContent(ctx.sh, n, text, flags.has('a'))
      if (e) err.push(`tee: ${p}: ${e}`)
    }
    return { out: lines, err }
  },

  sed: async (ctx) => {
    const { args, sh } = ctx
    let quiet = false
    let inPlace = false
    let extended = false
    const scripts = []
    const files = []
    for (let i = 0; i < args.length; i++) {
      const a = args[i]
      if (a === '-e' || a === '--expression') scripts.push(args[++i] ?? '')
      else if (a === '-n' || a === '--quiet' || a === '--silent') quiet = true
      else if (a.startsWith('-i') || a === '--in-place') inPlace = true
      else if (a === '-E' || a === '-r') extended = true
      else if (/^-[nEr]+$/.test(a)) {
        if (a.includes('n')) quiet = true
        if (/[Er]/.test(a)) extended = true
      } else if (!scripts.length && !a.startsWith('-')) scripts.push(a)
      else files.push(a)
    }
    if (!scripts.length) return { err: ['Usage: sed [OPTION]... {script-only-if-no-other-script} [input-file]...'], code: 1 }
    let cmds
    try {
      cmds = parseSed(scripts.join('\n'), extended)
    } catch (e) {
      return { err: [`sed: ${e.message}`], code: 1 }
    }
    if (inPlace) {
      if (!files.length) return { err: ['sed: no input files'], code: 1 }
      const err = []
      for (const p of files) {
        const r = lookup(sh, p)
        if (r.err) err.push(`sed: can't read ${p}: ${r.err}`)
        else if (r.node.type !== 'file') err.push(`sed: couldn't edit ${p}: not a regular file`)
        else if (!can(sh, r.node, 'r')) err.push(`sed: couldn't open file ${p}: Permission denied`)
        else {
          const parent = getNode(sh.fs, r.segs.slice(0, -1))
          if (cannotModify(sh, parent) || !can(sh, r.node, 'w')) {
            err.push(`sed: couldn't open temporary file ${absPath(r.segs.slice(0, -1))}/sedXyZ12: Permission denied`)
            continue
          }
          const { out } = runSed(cmds, textLines(r.node, sh), quiet)
          const e = writeContent(sh, r.node, out.length ? out.join('\n') + '\n' : '')
          if (e) err.push(`sed: ${p}: ${e}`)
        }
      }
      return { err, code: err.length ? 4 : 0 }
    }
    const { inputs, err } = await readInputs('sed', files, ctx)
    const { out, code } = runSed(
      cmds,
      inputs.flatMap((x) => x.lines),
      quiet,
    )
    return { out, err: err.map((e) => e.replace(/^sed: (.*?): /, "sed: can't read $1: ")), code: err.length ? 2 : code }
  },

  awk: async (ctx) => {
    const { args } = ctx
    let fs = null
    const vars = {}
    let program = null
    const files = []
    for (let i = 0; i < args.length; i++) {
      const a = args[i]
      if (a === '-F') fs = args[++i]
      else if (a.startsWith('-F')) fs = a.slice(2)
      else if (a === '-v') {
        const [k, ...v] = (args[++i] ?? '').split('=')
        vars[k] = v.join('=')
      } else if (program === null) program = a
      else files.push(a)
    }
    if (program === null) return { err: ['usage: awk [-F fs][-v var=value][prog | -f progfile][file ...]'], code: 2 }
    let reads
    try {
      reads = awkReadsInput(program)
    } catch (e) {
      return { err: [`awk: ${e.message}`], code: 2 }
    }
    const { inputs, err } = reads ? await readInputs('awk', files, ctx) : { inputs: [], err: [] }
    try {
      const result = awk(program, inputs.flatMap((x) => x.lines), { fs: fs === 't' ? '\t' : fs, vars })
      return { out: result.out, err, code: result.code }
    } catch (e) {
      return { err: [...err, `awk: ${e.message}`], code: 2 }
    }
  },

  xargs: async (ctx) => {
    const { args } = ctx
    let i = 0
    let maxArgs = Infinity
    let replace = null
    let noEmpty = false
    for (; i < args.length; i++) {
      const a = args[i]
      if (a === '-n') maxArgs = Number(args[++i]) || 1
      else if (a.startsWith('-n') && a.length > 2) maxArgs = Number(a.slice(2)) || 1
      else if (a === '-I') replace = args[++i]
      else if (a === '-r' || a === '--no-run-if-empty') noEmpty = true
      else if (a === '-0' || a === '-t') continue
      else break
    }
    const cmd = args.slice(i).length ? args.slice(i) : ['echo']
    const lines = ctx.stdin ?? []
    let code = 0
    if (replace) {
      for (const line of lines) {
        if (!line.trim()) continue
        const c = await ctx.run(cmd.map((w) => w.split(replace).join(line)))
        if (c) code = 123
      }
      return { code }
    }
    const items = lines.join(' ').match(/"[^"]*"|'[^']*'|\S+/g)?.map((s) => s.replace(/^["']|["']$/g, '')) ?? []
    if (!items.length) {
      if (noEmpty) return { code: 0 }
      return { code: (await ctx.run(cmd)) ? 123 : 0 }
    }
    for (let k = 0; k < items.length; k += maxArgs === Infinity ? items.length : maxArgs) {
      const c = await ctx.run([...cmd, ...items.slice(k, k + (maxArgs === Infinity ? items.length : maxArgs))])
      if (c) code = 123
    }
    return { code }
  },

  diff: async (ctx) => {
    const { flags, rest } = parseOpts(ctx.args)
    if (rest.length < 2) return { err: [`diff: missing operand after '${rest[0] ?? 'diff'}'`, "diff: Try 'diff --help' for more information."], code: 2 }
    const { inputs, err } = await readInputs('diff', rest.slice(0, 2), ctx)
    if (err.length) return { err, code: 2 }
    const [a, b] = inputs.map((x) => x.lines)
    if (a.length * b.length > 4_000_000) return { err: ['diff: files too large to compare here (sandbox limit)'], code: 2 }
    const dp = Array.from({ length: a.length + 1 }, () => new Int32Array(b.length + 1))
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    const ops = []
    let i = 0
    let j = 0
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) {
        ops.push([' ', a[i]])
        i++
        j++
      } else if (j < b.length && (i >= a.length || dp[i][j + 1] >= dp[i + 1][j])) ops.push(['+', b[j++]])
      else ops.push(['-', a[i++]])
    }
    if (ops.every(([t]) => t === ' ')) return { code: 0 }
    if (flags.has('q')) return { out: [`Files ${rest[0]} and ${rest[1]} differ`], code: 1 }
    const color = (t, l) => (ctx.piped ? l : t === '+' ? <V>{l}</V> : t === '-' ? <span className="r">{l}</span> : l)
    if (flags.has('u')) return { out: [`--- ${rest[0]}`, `+++ ${rest[1]}`, `@@ -1,${a.length} +1,${b.length} @@`, ...ops.map(([t, l]) => color(t, `${t}${l}`))], code: 1 }
    const out = []
    let ai = 0
    let bi = 0
    for (let k = 0; k < ops.length; ) {
      if (ops[k][0] === ' ') {
        ai++
        bi++
        k++
        continue
      }
      const del = []
      const add = []
      while (k < ops.length && ops[k][0] !== ' ') (ops[k][0] === '-' ? del : add).push(ops[k++][1])
      const range = (start, n) => (n <= 1 ? `${start + (n ? 1 : 0)}` : `${start + 1},${start + n}`)
      const code = del.length && add.length ? 'c' : del.length ? 'd' : 'a'
      out.push(`${range(ai, del.length) || ai}${code}${range(bi, add.length) || bi}`)
      out.push(...del.map((l) => color('-', `< ${l}`)))
      if (del.length && add.length) out.push('---')
      out.push(...add.map((l) => color('+', `> ${l}`)))
      ai += del.length
      bi += add.length
    }
    return { out, code: 1 }
  },

  basename: ({ args }) => {
    if (!args.length) return { err: ['basename: missing operand'] }
    const base = args[0].replace(/\/+$/, '').split('/').pop() || '/'
    return [args[1] && base.endsWith(args[1]) && base !== args[1] ? base.slice(0, -args[1].length) : base]
  },

  dirname: ({ args }) => {
    if (!args.length) return { err: ['dirname: missing operand'] }
    return args.map((p) => {
      const t = p.replace(/\/+$/, '')
      if (!t.includes('/')) return '.'
      return t.slice(0, t.lastIndexOf('/')) || '/'
    })
  },

  realpath: ({ args, sh }) => {
    const out = []
    const err = []
    for (const p of parseOpts(args).rest) {
      const segs = realSegs(sh.fs, resolvePath(sh.cwd, p))
      if (segs) out.push(absPath(segs))
      else err.push(`realpath: ${p}: No such file or directory`)
    }
    return { out, err }
  },

  readlink: ({ args, sh }) => {
    const { flags, rest } = parseOpts(args)
    const out = []
    for (const p of rest) {
      if (flags.has('f') || flags.has('e') || flags.has('m')) {
        const segs = realSegs(sh.fs, resolvePath(sh.cwd, p))
        if (segs) out.push(absPath(segs))
        continue
      }
      const n = getNode(sh.fs, resolvePath(sh.cwd, p), false)
      if (n?.type === 'link') out.push(n.target)
    }
    return { out, code: out.length ? 0 : 1 }
  },

  touch: ({ args, sh }) => {
    const { rest, flags } = parseOpts(args)
    if (!rest.length) return { err: ['touch: missing file operand', "Try 'touch --help' for more information."] }
    const err = []
    for (const p of rest) {
      const r = lookup(sh, p)
      if (r.err && r.err !== 'No such file or directory') {
        err.push(`touch: cannot touch '${p}': ${r.err}`)
        continue
      }
      if (r.node) {
        if (r.node.pseudo || r.node.gen) err.push(`touch: setting times of '${p}': Permission denied`)
        else if (!can(sh, r.node, 'w') && r.node.owner !== sh.user && !isRoot(sh)) err.push(`touch: cannot touch '${p}': Permission denied`)
        else r.node.mtime = new Date()
        continue
      }
      if (flags.has('c')) continue
      const parent = getNode(sh.fs, r.segs.slice(0, -1))
      if (parent?.type !== 'dir') {
        err.push(`touch: cannot touch '${p}': No such file or directory`)
        continue
      }
      const why = cannotModify(sh, parent)
      if (why) {
        err.push(`touch: cannot touch '${p}': ${why}`)
        continue
      }
      const e = addChild(sh, parent, r.name, newNode(sh, 'file', { content: '' }))
      if (e) err.push(`touch: cannot touch '${p}': ${e}`)
    }
    return { err }
  },

  mkdir: ({ args, sh }) => {
    const { flags, rest } = parseOpts(args, ['m'])
    if (!rest.length) return { err: ['mkdir: missing operand', "Try 'mkdir --help' for more information."] }
    const err = []
    const out = []
    for (const p of rest) {
      const target = resolvePath(sh.cwd, p)
      if (target.length > 64) {
        err.push(`mkdir: cannot create directory '${p}': File name too long`)
        continue
      }
      const existing = lookup(sh, p)
      if (existing.node) {
        if (!flags.has('p') || existing.node.type !== 'dir') err.push(`mkdir: cannot create directory '${p}': File exists`)
        continue
      }
      for (let i = 1; i <= target.length; i++) {
        const segs = target.slice(0, i)
        const here = getNode(sh.fs, segs)
        if (here) {
          if (here.type !== 'dir') {
            err.push(`mkdir: cannot create directory '${p}': Not a directory`)
            break
          }
          continue
        }
        if (i < target.length && !flags.has('p')) {
          err.push(`mkdir: cannot create directory '${p}': No such file or directory`)
          break
        }
        const parent = getNode(sh.fs, segs.slice(0, -1))
        const why = cannotModify(sh, parent)
        if (why) {
          err.push(`mkdir: cannot create directory '${p}': ${why}`)
          break
        }
        const e = addChild(sh, parent, segs[segs.length - 1], newNode(sh, 'dir'))
        if (e) {
          err.push(`mkdir: cannot create directory '${p}': ${e}`)
          break
        }
        if (flags.has('v')) out.push(`mkdir: created directory '${absPath(segs)}'`)
      }
    }
    return { out, err }
  },

  rm: async (ctx) => {
    const { args, sh } = ctx
    const { flags, rest } = parseOpts(args)
    const recursive = flags.has('r') || flags.has('R') || flags.has('recursive')
    // Like GNU rm, whichever of -i and -f comes last wins.
    const order = args.filter((a) => /^-[a-zA-Z]*[if]/.test(a) || a === '--force' || a === '--interactive').join('')
    const force = order.lastIndexOf('f') > order.lastIndexOf('i') || flags.has('force')
    const interactive = !force && flags.has('i')
    const preserveRoot = !flags.has('no-preserve-root')
    if (!rest.length) {
      if (force) return []
      return { err: ['rm: missing operand', "Try 'rm --help' for more information."] }
    }
    const err = []
    const out = []
    let removed = 0
    const mine = getNode(sh.fs, ['home', 'sparsh'])
    const portfolio = mine?.type === 'dir' ? PORTFOLIO_FILES.filter((f) => Object.hasOwn(mine.children, f)) : []
    const remove = async (parent, name, shown) => {
      const n = parent.children[name]
      if (++removed % 64 === 0) await ctx.check()
      if (n.type === 'dir') {
        if (!can(sh, n, 'r') || !can(sh, n, 'x')) {
          if (Object.keys(n.children).length) {
            err.push(`rm: cannot remove '${shown}': Permission denied`)
            return false
          }
        }
        let all = true
        for (const child of Object.keys(n.children)) if (!(await remove(n, child, `${shown.replace(/\/$/, '')}/${child}`))) all = false
        if (!all) return false
      }
      const why = cannotModify(sh, parent, n)
      if (why) {
        err.push(`rm: cannot remove '${shown}': ${why}`)
        return false
      }
      if (interactive) {
        const kind = n.type === 'dir' ? 'directory' : n.content === '' ? 'regular empty file' : 'regular file'
        const answer = await ctx.readLine(`rm: remove ${kind} '${shown}'? `)
        if (!/^y/i.test(answer ?? '')) return false
      }
      removeChild(sh, parent, name)
      if (flags.has('v')) out.push(`removed ${n.type === 'dir' ? 'directory ' : ''}'${shown}'`)
      return true
    }
    for (const p of rest) {
      const last = p.replace(/\/+$/, '').split('/').pop()
      if (last === '.' || last === '..') {
        err.push(`rm: refusing to remove '.' or '..' directory: skipping '${p}'`)
        continue
      }
      const r = lookup(sh, p, { follow: false })
      if (r.segs.length === 0) {
        if (!recursive) err.push(`rm: cannot remove '${p}': Is a directory`)
        else if (preserveRoot) note(sh.vm, 'rm-root-refused'), err.push(`rm: it is dangerous to operate recursively on '${p}'`, 'rm: use --no-preserve-root to override this failsafe')
        else {
          for (const name of Object.keys(sh.fs.children)) await remove(sh.fs, name, `/${name}`)
        }
        continue
      }
      if (r.err) {
        if (!force || r.err !== 'No such file or directory') err.push(`rm: cannot remove '${p}': ${r.err}`)
        continue
      }
      if (r.node.type === 'dir' && !recursive) {
        if (flags.has('d') && !Object.keys(r.node.children).length) await remove(r.parent, r.name, p)
        else err.push(`rm: cannot remove '${p}': Is a directory`)
        continue
      }
      await remove(r.parent, r.name, p)
      for (const staged of [...sh.git.staged]) if (!getNode(sh.fs, resolvePath([], staged))) sh.git.staged.delete(staged)
    }
    const home = getNode(sh.fs, ['home', 'sparsh'])
    if (portfolio.some((f) => home?.type !== 'dir' || !Object.hasOwn(home.children, f))) note(sh.vm, 'rm-portfolio')
    return { out, err }
  },

  rmdir: ({ args, sh }) => {
    const err = []
    for (const p of parseOpts(args).rest) {
      const r = lookup(sh, p, { follow: false })
      if (r.err) err.push(`rmdir: failed to remove '${p}': ${r.err}`)
      else if (r.node.type !== 'dir') err.push(`rmdir: failed to remove '${p}': Not a directory`)
      else if (Object.keys(r.node.children).length) err.push(`rmdir: failed to remove '${p}': Directory not empty`)
      else if (!r.parent) err.push(`rmdir: failed to remove '${p}': Device or resource busy`)
      else {
        const why = cannotModify(sh, r.parent, r.node)
        if (why) err.push(`rmdir: failed to remove '${p}': ${why}`)
        else removeChild(sh, r.parent, r.name)
      }
    }
    return { err }
  },

  cp: (ctx) => copyMove('cp', ctx),
  mv: (ctx) => copyMove('mv', ctx),

  ln: ({ args, sh }) => {
    const { flags, rest } = parseOpts(args)
    if (!rest.length) return { err: ['ln: missing file operand'] }
    const [target, dest = target.split('/').pop()] = rest
    const symbolic = flags.has('s')
    if (!symbolic) {
      const src = lookup(sh, target)
      if (src.err) return { err: [`ln: failed to access '${target}': ${src.err}`] }
      if (src.node.type === 'dir') return { err: [`ln: ${target}: hard link not allowed for directory`] }
    }
    let r = lookup(sh, dest, { follow: false })
    if (r.node?.type === 'dir' || (r.node?.type === 'link' && getNode(sh.fs, r.segs)?.type === 'dir' && !flags.has('n'))) r = lookup(sh, `${dest}/${target.split('/').pop()}`, { follow: false })
    if (r.node) {
      if (!flags.has('f')) return { err: [`ln: failed to create ${symbolic ? 'symbolic ' : 'hard '}link '${dest}': File exists`] }
      const why = cannotModify(sh, r.parent, r.node)
      if (why) return { err: [`ln: cannot remove '${dest}': ${why}`] }
      removeChild(sh, r.parent, r.name)
    }
    const parent = getNode(sh.fs, r.segs.slice(0, -1))
    if (parent?.type !== 'dir') return { err: [`ln: failed to create ${symbolic ? 'symbolic ' : 'hard '}link '${dest}': No such file or directory`] }
    const why = cannotModify(sh, parent)
    if (why) return { err: [`ln: failed to create ${symbolic ? 'symbolic ' : 'hard '}link '${dest}': ${why}`] }
    const node = symbolic ? newNode(sh, 'link', { target, mode: 0o777 }) : lookup(sh, target).node
    if (symbolic) node.mode = 0o777
    if (!symbolic) {
      parent.children[r.name] = node
      return []
    }
    const e = addChild(sh, parent, r.name, node)
    return e ? { err: [`ln: failed to create symbolic link '${dest}': ${e}`] } : []
  },

  chmod: async (ctx) => {
    const { args, sh } = ctx
    const recursive = args.includes('-R') || args.includes('--recursive')
    const verbose = args.includes('-v')
    const rest = args.filter((a) => !['-R', '--recursive', '-v', '-f', '-c'].includes(a))
    if (rest.length < 2) return { err: [rest.length ? `chmod: missing operand after '${rest[0]}'` : 'chmod: missing operand', "Try 'chmod --help' for more information."] }
    const [spec, ...paths] = rest
    if (applyMode(spec, 0, false) === null) return { err: [`chmod: invalid mode: '${spec}'`, "Try 'chmod --help' for more information."] }
    const err = []
    const out = []
    let count = 0
    const apply = async (n, shown) => {
      if (++count % 200 === 0) await ctx.check()
      if (n.type === 'link') return
      if (n.pseudo && !isRoot(sh)) return
      if (!isRoot(sh) && n.owner !== sh.user) {
        err.push(`chmod: changing permissions of '${shown}': Operation not permitted`)
        return
      }
      const before = n.mode
      n.mode = applyMode(spec, n.mode, n.type === 'dir')
      if (verbose) out.push(`mode of '${shown}' changed from ${(before & 0o7777).toString(8).padStart(4, '0')} to ${(n.mode & 0o7777).toString(8).padStart(4, '0')}`)
      if (recursive && n.type === 'dir' && can(sh, n, 'r'))
        for (const [name, child] of Object.entries(n.children)) await apply(child, `${shown.replace(/\/$/, '')}/${name}`)
    }
    for (const p of paths) {
      const r = lookup(sh, p)
      if (r.err) err.push(`chmod: cannot access '${p}': ${r.err}`)
      else await apply(r.node, p)
    }
    return { out, err }
  },

  chown: (ctx) => chownCmd('chown', ctx),
  chgrp: (ctx) => chownCmd('chgrp', ctx),

  find: async (ctx) => {
    const { args, sh } = ctx
    const starts = []
    let i = 0
    while (i < args.length && !args[i].startsWith('-') && args[i] !== '!' && args[i] !== '(') starts.push(args[i++])
    if (!starts.length) starts.push('.')
    const tests = []
    let maxDepth = Infinity
    let minDepth = 0
    const actions = []
    let negate = false
    for (; i < args.length; i++) {
      const a = args[i]
      const v = args[i + 1]
      const add = (fn) => {
        const neg = negate
        tests.push(neg ? (...x) => !fn(...x) : fn)
        negate = false
      }
      switch (a) {
        case '!':
        case '-not':
          negate = true
          continue
        case '-name':
        case '-iname': {
          const re = ctx.rt.globToRegex(v ?? '')
          const ci = new RegExp(re.source, 'si')
          add((n, name) => (a === '-iname' ? ci : re).test(name))
          i++
          break
        }
        case '-path':
        case '-wholename': {
          const re = ctx.rt.globToRegex(v ?? '')
          add((n, name, path) => re.test(path))
          i++
          break
        }
        case '-type':
          add((n) => ({ f: 'file', d: 'dir', l: 'link', c: 'dev', b: 'dev' })[v] === n.type)
          i++
          break
        case '-maxdepth':
          maxDepth = Number(v)
          i++
          break
        case '-mindepth':
          minDepth = Number(v)
          i++
          break
        case '-user':
          add((n) => n.owner === v)
          i++
          break
        case '-group':
          add((n) => n.group === v)
          i++
          break
        case '-perm': {
          const any = v?.startsWith('/')
          const all = v?.startsWith('-')
          const bits = applyMode((v ?? '').replace(/^[-/]/, ''), 0, false) ?? 0
          add((n) => (all ? (n.mode & bits) === bits : any ? (n.mode & bits) !== 0 : (n.mode & 0o7777) === bits))
          i++
          break
        }
        case '-size': {
          const m = /^([-+]?)(\d+)([ckMG]?)$/.exec(v ?? '')
          const unit = { c: 1, k: 1024, M: 1024 ** 2, G: 1024 ** 3, '': 512 }[m?.[3] ?? '']
          const want = Number(m?.[2] ?? 0) * unit
          add((n) => {
            const s = nodeSize(n)
            return m?.[1] === '+' ? s > want : m?.[1] === '-' ? s < want : Math.ceil(s / unit) === Number(m?.[2])
          })
          i++
          break
        }
        case '-empty':
          add((n) => (n.type === 'dir' ? !Object.keys(n.children).length : nodeSize(n) === 0))
          break
        case '-newer': {
          const ref = lookup(sh, v ?? '').node
          add((n) => !!ref && n.mtime > ref.mtime)
          i++
          break
        }
        case '-print':
        case '-print0':
          actions.push({ t: 'print' })
          break
        case '-delete':
          actions.push({ t: 'delete' })
          break
        case '-exec':
        case '-ok': {
          const cmd = []
          i++
          while (i < args.length && args[i] !== ';' && args[i] !== '+') cmd.push(args[i++])
          if (i >= args.length) return { err: ["find: missing argument to `-exec'"], code: 1 }
          actions.push({ t: 'exec', cmd, batch: args[i] === '+' })
          break
        }
        case '-o':
        case '-a':
        case '-and':
        case '-or':
        case '(':
        case ')':
          break
        default:
          return { err: [`find: unknown predicate \`${a}'`], code: 1 }
      }
    }
    if (!actions.length) actions.push({ t: 'print' })
    const out = []
    const err = []
    const found = []
    for (const start of starts) {
      const r = lookup(sh, start)
      if (r.err) {
        err.push(`find: '${start}': ${r.err}`)
        continue
      }
      visit(
        sh,
        r.node,
        start,
        (n, path, depth) => {
          if (depth > maxDepth) return false
          const name = depth === 0 ? start.replace(/\/+$/, '').split('/').pop() || start : path.split('/').pop()
          if (depth >= minDepth && tests.every((t) => t(n, name, path))) found.push({ n, path })
          if (depth >= maxDepth) return false
        },
        err,
        'find',
      )
    }
    let code = err.length ? 1 : 0
    for (const action of actions) {
      if (action.t === 'print') out.push(...found.map((f) => f.path))
      else if (action.t === 'delete') {
        for (const f of [...found].reverse()) {
          const segs = resolvePath(sh.cwd, f.path)
          const parent = getNode(sh.fs, segs.slice(0, -1))
          const why = parent ? cannotModify(sh, parent, f.n) : 'Device or resource busy'
          if (why || (f.n.type === 'dir' && Object.keys(f.n.children).length)) {
            err.push(`find: cannot delete '${f.path}': ${why ?? 'Directory not empty'}`)
            code = 1
          } else removeChild(sh, parent, segs[segs.length - 1])
        }
      } else if (action.t === 'exec') {
        ctx.write(out.splice(0))
        if (action.batch) {
          const argv = action.cmd.flatMap((w) => (w === '{}' ? found.map((f) => f.path) : [w]))
          if ((await ctx.run(argv)) !== 0) code = 1
        } else
          for (const f of found) {
            await ctx.check()
            if ((await ctx.run(action.cmd.map((w) => w.split('{}').join(f.path)))) !== 0) code = 1
          }
      }
    }
    return { out, err, code }
  },

  file: ({ args, sh }) =>
    parseOpts(args).rest.map((p) => {
      const r = lookup(sh, p, { follow: false })
      if (r.err) return `${p}: cannot open \`${p}' (${r.err})`
      const n = r.node
      if (n.type === 'dir') return `${p}: directory`
      if (n.type === 'link') return `${p}: symbolic link to ${n.target}`
      if (n.type === 'dev') return `${p}: ${n.block ? 'block' : 'character'} special (${n.block ? 8 : 1}/${n.block ? (n.dev === 'sda' ? 0 : 1) : 3})`
      if (n.pdf) return `${p}: PDF document, version 1.7, 1 page(s)`
      if (n.binary)
        return n.bin || n.mode & 0o111
          ? `${p}: ELF 64-bit LSB pie executable, x86-64, version 1 (SYSV), dynamically linked, interpreter /lib64/ld-linux-x86-64.so.2, stripped`
          : `${p}: data`
      const text = readText(n, sh)
      if (!text) return `${p}: empty`
      if (text.startsWith('#!')) return `${p}: ${text.slice(2).split('\n')[0].trim().split('/').pop()} script, ASCII text executable`
      if (p.endsWith('.md')) return `${p}: Markdown, UTF-8 Unicode text`
      if (p.endsWith('.json')) return `${p}: JSON text data`
      if (/^<!DOCTYPE html/i.test(text)) return `${p}: HTML document, ASCII text`
      return `${p}: ${/[\u0080-￿]/.test(text) ? 'UTF-8 Unicode' : 'ASCII'} text`
    }),

  stat: ({ args, sh }) => {
    const out = []
    const err = []
    const users = accounts(sh).users
    for (const p of parseOpts(args).rest) {
      const r = lookup(sh, p, { follow: false })
      if (r.err) {
        err.push(`stat: cannot statx '${p}': ${r.err}`)
        continue
      }
      const n = r.node
      const type = { dir: 'directory', link: 'symbolic link', dev: n.block ? 'block special file' : 'character special file', file: nodeSize(n) ? 'regular file' : 'regular empty file' }[n.type]
      const when = n.mtime.toISOString().replace('T', ' ').replace('Z', ' +0000')
      out.push(
        `  File: ${p}${n.type === 'link' ? ` -> ${n.target}` : ''}`,
        `  Size: ${String(nodeSize(n)).padEnd(15)} Blocks: ${String(Math.ceil(nodeSize(n) / 512)).padEnd(10)} IO Block: 4096   ${type}`,
        `Access: (${(n.mode & 0o7777).toString(8).padStart(4, '0')}/${modeString(n)})  Uid: (${String(users[n.owner]?.uid ?? '?').padStart(5)}/${n.owner.padStart(8)})   Gid: (${String(users[n.group]?.gid ?? (n.group === 'root' ? 0 : '?')).padStart(5)}/${n.group.padStart(8)})`,
        `Modify: ${when}`,
        `Change: ${when}`,
      )
    }
    return { out, err }
  },

  du: ({ args, sh }) => {
    const { flags, rest } = parseOpts(args)
    const out = []
    const err = []
    const fmt = (n) => (flags.has('h') ? humanSize(n) : String(Math.ceil(n / 1024)))
    for (const target of rest.length ? rest : ['.']) {
      const r = lookup(sh, target)
      if (r.err) {
        err.push(`du: cannot access '${target}': ${r.err}`)
        continue
      }
      const sizes = new Map()
      const total = (n, path) => {
        let s = nodeSize(n)
        if (n.type === 'dir') {
          if (!can(sh, n, 'r')) err.push(`du: cannot read directory '${path}': Permission denied`)
          else for (const [name, c] of Object.entries(n.children)) s += c.type === 'link' ? 0 : total(c, `${path.replace(/\/$/, '')}/${name}`)
          sizes.set(path, s)
        }
        return s
      }
      const t = total(r.node, target)
      if (!flags.has('s')) for (const [path, s] of [...sizes].reverse()) if (path !== target) out.push(`${fmt(s)}\t${path}`)
      out.push(`${fmt(t)}\t${target}`)
    }
    return { out, err }
  },

  strings: async (ctx) => {
    const { inputs, err } = await readInputs('strings', parseOpts(ctx.args).rest, ctx)
    const out = []
    for (const { lines, node } of inputs) {
      if (node?.bin) out.push('/lib64/ld-linux-x86-64.so.2', 'libc.so.6', '__cxa_finalize', '__libc_start_main', 'GLIBC_2.34', `Usage: ${node.bin} [OPTION]...`, 'GCC: (Ubuntu 13.2.0) 13.2.0')
      else out.push(...lines.flatMap((l) => l.match(/[\x20-\x7e]{4,}/g) ?? []))
    }
    return { out, err }
  },

  xxd: async (ctx) => hexdump(ctx, false),
  hexdump: async (ctx) => hexdump(ctx, true),
  od: async (ctx) => hexdump(ctx, true),

  base64: async (ctx) => {
    const { flags, rest } = parseOpts(ctx.args)
    const { inputs, err } = await readInputs('base64', rest, ctx)
    const text = inputs.flatMap((x) => x.lines).join('\n')
    try {
      if (flags.has('d') || flags.has('decode'))
        return [new TextDecoder().decode(Uint8Array.from(atob(text.replace(/\s/g, '')), (c) => c.charCodeAt(0))).replace(/\n$/, '')]
      const encoded = btoa(String.fromCharCode(...new TextEncoder().encode(text + (inputs.length ? '\n' : ''))))
      return { out: encoded.match(/.{1,76}/g) ?? [''], err }
    } catch {
      return { err: ['base64: invalid input'] }
    }
  },

  sha256sum: (ctx) => digest(ctx, 'SHA-256'),
  sha1sum: (ctx) => digest(ctx, 'SHA-1'),
  sha512sum: (ctx) => digest(ctx, 'SHA-512'),
}

async function digest(ctx, algo) {
  const { inputs, err } = await readInputs(ctx.name, parseOpts(ctx.args).rest, ctx)
  if (!globalThis.crypto?.subtle) return { err: [`${ctx.name}: hashing needs a secure (https) page`] }
  const out = []
  for (const { name, lines, node } of inputs) {
    const text = node?.binary ? `${node.bin ?? 'binary'}:${node.size}` : lines.join('\n') + (lines.length ? '\n' : '')
    const buf = await crypto.subtle.digest(algo, new TextEncoder().encode(text))
    out.push(`${[...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')}  ${name ?? '-'}`)
  }
  return { out, err }
}

async function hexdump(ctx, canonical) {
  const { inputs, err } = await readInputs(ctx.name, parseOpts(ctx.args).rest, ctx)
  const bytes = new TextEncoder().encode(inputs.map((x) => x.lines.join('\n') + (x.lines.length ? '\n' : '')).join('')).slice(0, 4096)
  const out = []
  for (let off = 0; off < bytes.length; off += 16) {
    const row = [...bytes.slice(off, off + 16)]
    const hex = row.map((b) => b.toString(16).padStart(2, '0'))
    const ascii = row.map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('')
    if (canonical) out.push(`${off.toString(16).padStart(8, '0')}  ${hex.slice(0, 8).join(' ').padEnd(23)}  ${hex.slice(8).join(' ').padEnd(23)}  |${ascii}|`)
    else {
      const pairs = []
      for (let k = 0; k < hex.length; k += 2) pairs.push(hex.slice(k, k + 2).join(''))
      out.push(`${off.toString(16).padStart(8, '0')}: ${pairs.join(' ').padEnd(39)}  ${ascii}`)
    }
  }
  if (canonical && bytes.length) out.push(bytes.length.toString(16).padStart(8, '0'))
  return { out, err }
}

/** chmod modes: octal (755) or symbolic (u+x, go-w, a=r, +x). Null when invalid. */
export function applyMode(spec, mode, isDir) {
  if (/^[0-7]{1,4}$/.test(spec)) return parseInt(spec, 8) | (spec.length < 4 ? mode & (isDir ? 0o3000 : 0) : 0)
  let m = mode
  for (const clause of spec.split(',')) {
    const mm = /^([ugoa]*)([-+=])([rwxXst]*)$/.exec(clause)
    if (!mm) return null
    let who = mm[1] || 'a'
    if (who.includes('a')) who = 'ugo'
    let bits = 0
    for (const p of mm[3]) {
      for (const w of who) {
        const shift = { u: 6, g: 3, o: 0 }[w]
        if (p === 'r') bits |= 4 << shift
        if (p === 'w') bits |= 2 << shift
        if (p === 'x' || (p === 'X' && (isDir || mode & 0o111))) bits |= 1 << shift
        if (p === 's') bits |= w === 'u' ? 0o4000 : w === 'g' ? 0o2000 : 0
        if (p === 't') bits |= 0o1000
      }
    }
    if (mm[2] === '+') m |= bits
    else if (mm[2] === '-') m &= ~bits
    else {
      let mask = 0
      for (const w of who) mask |= (7 << { u: 6, g: 3, o: 0 }[w]) | (w === 'u' ? 0o4000 : w === 'g' ? 0o2000 : 0o1000)
      m = (m & ~mask) | bits
    }
  }
  return m
}

async function chownCmd(cmd, ctx) {
  const { args, sh } = ctx
  const recursive = args.includes('-R')
  const rest = args.filter((a) => !['-R', '-v', '-f', '-h', '--recursive'].includes(a))
  if (rest.length < 2) return { err: [`${cmd}: missing operand`, `Try '${cmd} --help' for more information.`] }
  const [spec, ...paths] = rest
  let [user, group] = cmd === 'chgrp' ? [null, spec] : spec.split(/[:.]/)
  if (spec.includes(':') && group === '') group = user
  const { users, groups } = accounts(sh)
  if (user && !users[user] && !/^\d+$/.test(user)) return { err: [`${cmd}: invalid user: '${spec}'`] }
  if (group && !groups[group] && !/^\d+$/.test(group)) return { err: [`${cmd}: invalid group: '${spec}'`] }
  const err = []
  let count = 0
  const apply = async (n, shown) => {
    if (++count % 200 === 0) await ctx.check()
    const allowed = isRoot(sh) || (!user && n.owner === sh.user && (users[sh.user]?.groups ?? []).includes(group))
    if (!allowed) {
      err.push(`${cmd}: changing ${user ? 'ownership' : 'group'} of '${shown}': Operation not permitted`)
      return
    }
    if (user) {
      n.owner = user
      n.mode &= ~0o6000
    }
    if (group) n.group = group
    if (recursive && n.type === 'dir')
      for (const [name, child] of Object.entries(n.children)) await apply(child, `${shown.replace(/\/$/, '')}/${name}`)
  }
  for (const p of paths) {
    const r = lookup(sh, p)
    if (r.err) err.push(`${cmd}: cannot access '${p}': ${r.err}`)
    else await apply(r.node, p)
  }
  return { err }
}

async function headTail(cmd, ctx) {
  const { values, rest, flags } = parseOpts(ctx.args, ['n', 'c'])
  const raw = values.n ?? '10'
  const fromStart = cmd === 'tail' && raw.startsWith('+')
  const n = Number(raw.replace(/^[+-]/, ''))
  if (Number.isNaN(n)) return { err: [`${cmd}: invalid number of lines: '${raw}'`] }
  const negative = cmd === 'head' && raw.startsWith('-')
  if (flags.has('f') && cmd === 'tail') {
    const { inputs, err } = await readInputs(cmd, rest, ctx)
    ctx.write(inputs.flatMap((x) => x.lines.slice(-n)))
    ctx.error(err)
    // Follow: nothing more will be written here, so wait for Ctrl+C like the real tail -f.
    for (;;) await ctx.sleep(500)
  }
  const { inputs, err } = await readInputs(cmd, rest, ctx)
  const out = []
  inputs.forEach(({ name, lines }, i) => {
    if (inputs.length > 1) out.push(...(i ? [''] : []), `==> ${name} <==`)
    if (values.c !== undefined) {
      const text = lines.join('\n')
      const c = Number(values.c)
      out.push(cmd === 'head' ? text.slice(0, c) : text.slice(-c))
      return
    }
    if (cmd === 'head') out.push(...(negative ? lines.slice(0, Math.max(0, lines.length - n)) : lines.slice(0, n)))
    else out.push(...(fromStart ? lines.slice(Math.max(0, n - 1)) : lines.slice(Math.max(0, lines.length - n))))
  })
  return { out, err }
}

async function copyMove(cmd, ctx) {
  const { args, sh } = ctx
  const { flags, rest } = parseOpts(args)
  if (rest.length < 2)
    return { err: [rest.length ? `${cmd}: missing destination file operand after '${rest[0]}'` : `${cmd}: missing file operand`, `Try '${cmd} --help' for more information.`] }
  const recursive = flags.has('r') || flags.has('R') || flags.has('a')
  const sources = rest.slice(0, -1)
  const dest = rest[rest.length - 1]
  const destInfo = lookup(sh, dest)
  const intoDir = destInfo.node?.type === 'dir'
  if (sources.length > 1 && !intoDir) return { err: [`${cmd}: target '${dest}' is not a directory`] }
  const err = []
  const out = []
  for (const src of sources) {
    const s = lookup(sh, src, { follow: cmd === 'cp' })
    if (s.err) {
      err.push(`${cmd}: cannot stat '${src}': ${s.err}`)
      continue
    }
    if (cmd === 'cp' && s.node.type === 'dir' && !recursive) {
      err.push(`cp: -r not specified; omitting directory '${src}'`)
      continue
    }
    const destSegs = intoDir ? [...destInfo.segs, s.segs[s.segs.length - 1]] : resolvePath(sh.cwd, dest)
    const shownDest = intoDir ? `${dest.replace(/\/$/, '')}/${s.segs[s.segs.length - 1]}` : dest
    if (destSegs.length > s.segs.length && s.segs.every((x, k) => destSegs[k] === x) && s.node.type === 'dir') {
      err.push(cmd === 'cp' ? `cp: cannot copy a directory, '${src}', into itself, '${shownDest}'` : `mv: cannot move '${src}' to a subdirectory of itself, '${shownDest}'`)
      continue
    }
    if (destSegs.join('/') === s.segs.join('/')) {
      err.push(`${cmd}: '${src}' and '${shownDest}' are the same file`)
      continue
    }
    const parent = getNode(sh.fs, destSegs.slice(0, -1))
    if (parent?.type !== 'dir') {
      err.push(`${cmd}: cannot create regular file '${shownDest}': No such file or directory`)
      continue
    }
    const name = destSegs[destSegs.length - 1]
    const existing = Object.hasOwn(parent.children, name) ? parent.children[name] : null
    if (existing && flags.has('n')) continue
    if (existing?.type === 'dir' && s.node.type !== 'dir') {
      err.push(`${cmd}: cannot overwrite directory '${shownDest}' with non-directory`)
      continue
    }
    const why = cannotModify(sh, parent, existing)
    if (why) {
      err.push(`${cmd}: cannot ${cmd === 'cp' ? 'create regular file' : 'move'} '${cmd === 'cp' ? shownDest : src}'${cmd === 'mv' ? ` to '${shownDest}'` : ''}: ${why}`)
      continue
    }
    if (cmd === 'cp') {
      if (unreadable(sh, s.node)) {
        err.push(`cp: cannot open '${src}' for reading: Permission denied`)
        continue
      }
      if (existing && existing.type === 'file' && s.node.type === 'file') {
        if (!can(sh, existing, 'w')) {
          err.push(`cp: cannot create regular file '${shownDest}': Permission denied`)
          continue
        }
      }
      const e = addChild(sh, parent, name, cloneTree(sh, s.node, flags.has('p') || flags.has('a')))
      if (e) err.push(`cp: cannot create regular file '${shownDest}': ${e}`)
    } else {
      const from = s.parent
      const whyFrom = cannotModify(sh, from, s.node)
      if (whyFrom) {
        err.push(`mv: cannot move '${src}' to '${shownDest}': ${whyFrom}`)
        continue
      }
      delete from.children[s.name]
      parent.children[name] = s.node
      s.node.created = true
      if (s.segs.length && sh.cwd.join('/').startsWith(s.segs.join('/'))) sh.cwd = [...destSegs, ...sh.cwd.slice(s.segs.length)]
    }
    if (flags.has('v')) out.push(`'${src}' -> '${shownDest}'`)
  }
  return { out, err }
}
