// File and text commands: ls, cd, cat, grep, tree and friends.

import { A, C, M } from './spans.jsx'
import { absPath, canWrite, getNode, nodeSize, resolvePath, walk } from './fs.js'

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

const humanSize = (n) => (n < 1024 ? `${n}` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)}K` : `${(n / 1048576).toFixed(1)}M`)

const linesOf = (node) => node.content.replace(/\n$/, '').split('\n')

/** Reads the files named in `paths` (or stdin), reporting errors like coreutils. */
function readInputs(cmd, paths, ctx) {
  if (!paths.length) {
    // No file and nothing piped in: a real shell would wait on the keyboard,
    // which can't happen here, so say what's missing instead.
    if (ctx.stdin == null) return { inputs: [], err: [`${cmd}: missing file operand`, `Try '${cmd} --help' or 'man ${cmd}'.`] }
    return { inputs: [{ name: null, lines: ctx.stdin }], err: [] }
  }
  const inputs = []
  const err = []
  for (const p of paths) {
    const node = getNode(ctx.sh.fs, resolvePath(ctx.sh.cwd, p))
    if (!node) err.push(`${cmd}: ${p}: No such file or directory`)
    else if (node.type === 'dir') err.push(`${cmd}: ${p}: Is a directory`)
    else if (node.binary) err.push(`${cmd}: ${p}: binary file (try: open ${p})`)
    else inputs.push({ name: p, lines: linesOf(node) })
  }
  return { inputs, err }
}

/** Colours markdown headings and bullets when printing to the screen. */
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

function cloneNode(node) {
  const copy = { ...node, readonly: false, created: true, mtime: new Date() }
  if (node.type === 'dir') copy.children = Object.fromEntries(Object.entries(node.children).map(([k, v]) => [k, cloneNode(v)]))
  delete copy.repo
  return copy
}

export const coreutils = {
  pwd: ({ sh }) => [absPath(sh.cwd)],

  cd: ({ args, sh }) => {
    const target = args[0] ?? '~'
    if (target === '-') {
      if (!sh.prevCwd) return { err: ['bash: cd: OLDPWD not set'] }
      const previous = sh.prevCwd
      sh.prevCwd = sh.cwd
      sh.cwd = previous
      return [absPath(sh.cwd)]
    }
    const segs = resolvePath(sh.cwd, target)
    const node = getNode(sh.fs, segs)
    if (!node) return { err: [`bash: cd: ${target}: No such file or directory`] }
    if (node.type !== 'dir') return { err: [`bash: cd: ${target}: Not a directory`] }
    sh.prevCwd = sh.cwd
    sh.cwd = segs
    return []
  },

  ls: ({ args, sh, piped }) => {
    const { flags, rest } = parseOpts(args)
    const all = flags.has('a')
    const almostAll = flags.has('A')
    const long = flags.has('l')
    const human = flags.has('h')
    const onePerLine = flags.has('1') || piped
    const targets = rest.length ? rest : ['.']
    const out = []
    const err = []

    for (const target of targets) {
      const segs = resolvePath(sh.cwd, target)
      const node = getNode(sh.fs, segs)
      if (!node) {
        err.push(`ls: cannot access '${target}': No such file or directory`)
        continue
      }
      let entries
      if (node.type === 'file') entries = [[target, node]]
      else {
        entries = Object.entries(node.children)
          .filter(([name]) => all || almostAll || !name.startsWith('.'))
          .sort(([a], [b]) => a.replace(/^\./, '').localeCompare(b.replace(/^\./, '')))
        if (all) entries.unshift(['.', node], ['..', getNode(sh.fs, segs.slice(0, -1)) ?? node])
      }
      if (targets.length > 1 && node.type === 'dir') out.push(`${target}:`)
      const name = (n, child) => (child.type === 'dir' && !piped ? <C>{n}</C> : n)

      if (long) {
        if (node.type === 'dir') out.push(`total ${entries.length * 4}`)
        for (const [n, child] of entries) {
          const size = nodeSize(child)
          const perms = child.type === 'dir' ? 'drwxr-xr-x' : child.exec ? '-rwxr-xr-x' : '-rw-r--r--'
          const links = child.type === 'dir' ? Object.keys(child.children).length + 2 : 1
          const meta = `${perms} ${String(links).padStart(2)} sparsh sparsh ${(human ? humanSize(size) : String(size)).padStart(human ? 5 : 6)} ${fmtDate(child.mtime)} `
          out.push(
            <>
              {meta}
              {name(n, child)}
            </>,
          )
        }
      } else if (onePerLine) out.push(...entries.map(([n, child]) => name(n, child)))
      else if (entries.length)
        out.push(
          <>
            {entries.map(([n, child], i) => (
              <span key={n}>
                {i > 0 && '  '}
                {name(n, child)}
              </span>
            ))}
          </>,
        )
      if (targets.length > 1 && node.type === 'dir') out.push('')
    }
    return { out, err, code: err.length ? 2 : 0 }
  },

  tree: ({ args, sh, piped }) => {
    const { flags, values, rest } = parseOpts(args, ['L'])
    const target = rest[0] ?? '.'
    const node = getNode(sh.fs, resolvePath(sh.cwd, target))
    if (!node) return { err: [`${target} [error opening dir]`] }
    const maxDepth = values.L ? Number(values.L) : Infinity
    const out = [piped ? target : <C>{target}</C>]
    let dirs = 0
    let files = 0
    const draw = (dirNode, indent, depth) => {
      const entries = Object.entries(dirNode.children)
        .filter(([n]) => flags.has('a') || !n.startsWith('.'))
        .sort(([a], [b]) => a.localeCompare(b))
      entries.forEach(([n, child], i) => {
        const lastOne = i === entries.length - 1
        const branch = indent + (lastOne ? '└── ' : '├── ')
        if (child.type === 'dir') dirs++
        else files++
        out.push(
          <>
            <M>{branch}</M>
            {child.type === 'dir' && !piped ? <C>{n}</C> : n}
          </>,
        )
        if (child.type === 'dir' && depth + 1 < maxDepth) draw(child, indent + (lastOne ? '    ' : '│   '), depth + 1)
      })
    }
    if (node.type === 'dir') draw(node, '', 0)
    out.push('', `${dirs} director${dirs === 1 ? 'y' : 'ies'}, ${files} file${files === 1 ? '' : 's'}`)
    return out
  },

  cat: (ctx) => {
    const { flags, rest } = parseOpts(ctx.args)
    const { inputs, err } = readInputs('cat', rest, ctx)
    const out = []
    let n = 1
    for (const { name, lines } of inputs) {
      const md = !ctx.piped && name?.endsWith('.md')
      for (const line of lines) {
        const shown = md ? pretty(line) : line
        if (flags.has('n')) {
          out.push(
            <>
              <M>{String(n++).padStart(6)}  </M>
              {shown}
            </>,
          )
        } else out.push(shown)
      }
    }
    return { out, err }
  },

  head: (ctx) => headTail('head', ctx),
  tail: (ctx) => headTail('tail', ctx),

  grep: (ctx) => {
    const { flags, rest } = parseOpts(ctx.args)
    const [pattern, ...paths] = rest
    if (pattern === undefined) return { err: ['usage: grep [-invcr] PATTERN [FILE...]'], code: 2 }
    let re
    try {
      re = new RegExp(pattern, flags.has('i') ? 'gi' : 'g')
    } catch {
      re = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags.has('i') ? 'gi' : 'g')
    }
    let sources
    let err = []
    if (flags.has('r') || flags.has('R')) {
      sources = []
      for (const p of paths.length ? paths : ['.']) {
        const node = getNode(ctx.sh.fs, resolvePath(ctx.sh.cwd, p))
        if (!node) err.push(`grep: ${p}: No such file or directory`)
        else if (node.type === 'file') sources.push({ name: p, lines: linesOf(node) })
        else
          for (const e of walk(node, p === '.' ? '' : p.replace(/\/$/, '')))
            if (e.node.type === 'file' && !e.node.binary) sources.push({ name: e.path, lines: linesOf(e.node) })
      }
    } else ({ inputs: sources, err } = readInputs('grep', paths, ctx))

    const showName = sources.length > 1 || flags.has('r') || flags.has('R')
    const out = []
    let total = 0
    for (const { name, lines } of sources) {
      let count = 0
      lines.forEach((line, i) => {
        re.lastIndex = 0
        const hit = re.test(line) !== flags.has('v')
        if (!hit) return
        count++
        if (flags.has('c') || flags.has('l')) return
        const prefix = `${showName ? `${name}:` : ''}${flags.has('n') ? `${i + 1}:` : ''}`
        const body = ctx.piped || flags.has('v') ? line : markMatches(line, re)
        out.push(
          <>
            {prefix && <span className="v">{prefix}</span>}
            {body}
          </>,
        )
      })
      if (flags.has('c')) out.push(showName ? `${name}:${count}` : String(count))
      if (flags.has('l') && count) out.push(name ?? '(standard input)')
      total += count
    }
    return { out, err, code: err.length ? 2 : total ? 0 : 1 }
  },

  wc: (ctx) => {
    const { flags, rest } = parseOpts(ctx.args)
    const { inputs, err } = readInputs('wc', rest, ctx)
    const pick = flags.size ? flags : new Set(['l', 'w', 'c'])
    const totals = [0, 0, 0]
    const row = (counts, name) =>
      [['l', counts[0]], ['w', counts[1]], ['c', counts[2]]]
        .filter(([f]) => pick.has(f))
        .map(([, v]) => String(v).padStart(pick.size > 1 ? 7 : 0))
        .join(' ') + (name ? ` ${name}` : '')
    const out = inputs.map(({ name, lines }) => {
      const text = lines.join('\n') + (lines.length ? '\n' : '')
      const counts = [lines.length, text.split(/\s+/).filter(Boolean).length, new TextEncoder().encode(text).length]
      counts.forEach((v, i) => (totals[i] += v))
      return row(counts, name)
    })
    if (inputs.length > 1) out.push(row(totals, 'total'))
    return { out, err }
  },

  sort: (ctx) => {
    const { flags, rest } = parseOpts(ctx.args)
    const { inputs, err } = readInputs('sort', rest, ctx)
    let lines = inputs.flatMap((x) => x.lines)
    lines = flags.has('n') ? lines.sort((a, b) => parseFloat(a) - parseFloat(b)) : lines.sort((a, b) => a.localeCompare(b))
    if (flags.has('r')) lines.reverse()
    if (flags.has('u')) lines = [...new Set(lines)]
    return { out: lines, err }
  },

  uniq: (ctx) => {
    const { flags, rest } = parseOpts(ctx.args)
    const { inputs, err } = readInputs('uniq', rest, ctx)
    const groups = []
    for (const line of inputs.flatMap((x) => x.lines)) {
      if (groups.length && groups[groups.length - 1][0] === line) groups[groups.length - 1][1]++
      else groups.push([line, 1])
    }
    return { out: groups.map(([l, n]) => (flags.has('c') ? `${String(n).padStart(7)} ${l}` : l)), err }
  },

  rev: (ctx) => {
    const { inputs, err } = readInputs('rev', ctx.args, ctx)
    return { out: inputs.flatMap((x) => x.lines).map((l) => [...l].reverse().join('')), err }
  },

  echo: ({ args }) => {
    const noNewline = args[0] === '-n'
    const words = noNewline || args[0] === '-e' ? args.slice(1) : args
    return [words.join(' ')]
  },

  touch: ({ args, sh }) => {
    if (!args.length) return { err: ['touch: missing file operand'] }
    const err = []
    for (const p of args) {
      const segs = resolvePath(sh.cwd, p)
      const node = getNode(sh.fs, segs)
      if (node) {
        if (node.readonly) err.push(`touch: cannot touch '${p}': Read-only file system`)
        else node.mtime = new Date()
        continue
      }
      const parent = getNode(sh.fs, segs.slice(0, -1))
      if (parent?.type !== 'dir') err.push(`touch: cannot touch '${p}': No such file or directory`)
      else if (!canWrite(segs)) err.push(`touch: cannot touch '${p}': Read-only file system`)
      else parent.children[segs[segs.length - 1]] = { type: 'file', content: '', mtime: new Date(), created: true }
    }
    return { err }
  },

  mkdir: ({ args, sh }) => {
    const { flags, rest } = parseOpts(args)
    if (!rest.length) return { err: ['mkdir: missing operand'] }
    const err = []
    for (const p of rest) {
      const segs = resolvePath(sh.cwd, p)
      if (getNode(sh.fs, segs)) {
        if (!flags.has('p')) err.push(`mkdir: cannot create directory '${p}': File exists`)
        continue
      }
      if (!canWrite(segs)) {
        err.push(`mkdir: cannot create directory '${p}': Read-only file system`)
        continue
      }
      let node = sh.fs
      for (let i = 0; i < segs.length; i++) {
        let next = node.children[segs[i]]
        if (!next) {
          if (i < segs.length - 1 && !flags.has('p')) {
            err.push(`mkdir: cannot create directory '${p}': No such file or directory`)
            break
          }
          next = node.children[segs[i]] = { type: 'dir', children: {}, mtime: new Date(), created: true }
        } else if (next.type !== 'dir') {
          err.push(`mkdir: cannot create directory '${p}': Not a directory`)
          break
        }
        node = next
      }
    }
    return { err }
  },

  rm: ({ args, sh }) => {
    const { flags, rest } = parseOpts(args)
    const recursive = flags.has('r') || flags.has('R') || flags.has('recursive')
    if (!rest.length) return { err: ['rm: missing operand', "Try 'rm --help' for more information."] }
    if (rest.some((p) => ['/', '/*', '~', '~/', sh.env.HOME, sh.env.HOME + '/'].includes(p) || resolvePath(sh.cwd, p).length === 0))
      return {
        err: [
          "rm: it is dangerous to operate recursively on '/'",
          <M>nice try. this portfolio took months to build 🙂</M>,
        ],
      }
    const err = []
    for (const p of rest) {
      const segs = resolvePath(sh.cwd, p)
      const node = getNode(sh.fs, segs)
      if (!node) {
        if (!flags.has('f')) err.push(`rm: cannot remove '${p}': No such file or directory`)
      } else if (node.type === 'dir' && !recursive) err.push(`rm: cannot remove '${p}': Is a directory`)
      else if (node.readonly || walk(node, '').some((e) => e.node.readonly))
        err.push(`rm: cannot remove '${p}': Read-only file system`)
      else {
        delete getNode(sh.fs, segs.slice(0, -1)).children[segs[segs.length - 1]]
        sh.git.staged.delete(absPath(segs))
      }
    }
    return { err }
  },

  rmdir: ({ args, sh }) => {
    const err = []
    for (const p of args) {
      const segs = resolvePath(sh.cwd, p)
      const node = getNode(sh.fs, segs)
      if (!node) err.push(`rmdir: failed to remove '${p}': No such file or directory`)
      else if (node.type !== 'dir') err.push(`rmdir: failed to remove '${p}': Not a directory`)
      else if (Object.keys(node.children).length) err.push(`rmdir: failed to remove '${p}': Directory not empty`)
      else if (node.readonly) err.push(`rmdir: failed to remove '${p}': Read-only file system`)
      else delete getNode(sh.fs, segs.slice(0, -1)).children[segs[segs.length - 1]]
    }
    return { err }
  },

  cp: (ctx) => copyMove('cp', ctx),
  mv: (ctx) => copyMove('mv', ctx),

  find: ({ args, sh }) => {
    const start = args[0] && !args[0].startsWith('-') ? args[0] : '.'
    const opts = args[0] === start ? args.slice(1) : args
    const nameIdx = opts.findIndex((a) => a === '-name' || a === '-iname')
    const typeIdx = opts.indexOf('-type')
    const node = getNode(sh.fs, resolvePath(sh.cwd, start))
    if (!node) return { err: [`find: '${start}': No such file or directory`] }
    let re = null
    if (nameIdx >= 0 && opts[nameIdx + 1]) {
      const pattern = opts[nameIdx + 1].replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
      re = new RegExp(`^${pattern}$`, opts[nameIdx] === '-iname' ? 'i' : '')
    }
    const type = typeIdx >= 0 ? opts[typeIdx + 1] : null
    const base = start.replace(/\/$/, '')
    const entries = [{ path: base, name: base, node }, ...walk(node, base)]
    return entries
      .filter((e) => !re || re.test(e.name))
      .filter((e) => !type || (type === 'd' ? e.node.type === 'dir' : e.node.type === 'file'))
      .map((e) => e.path)
  },

  file: ({ args, sh }) =>
    args.map((p) => {
      const node = getNode(sh.fs, resolvePath(sh.cwd, p))
      if (!node) return `${p}: cannot open (No such file or directory)`
      if (node.type === 'dir') return `${p}: directory`
      if (node.binary) return `${p}: PDF document, version 1.7`
      if (!node.content) return `${p}: empty`
      return `${p}: ${p.endsWith('.md') ? 'Markdown' : 'ASCII'} text`
    }),

  stat: ({ args, sh }) => {
    const out = []
    for (const p of args) {
      const segs = resolvePath(sh.cwd, p)
      const node = getNode(sh.fs, segs)
      if (!node) return { err: [`stat: cannot statx '${p}': No such file or directory`] }
      out.push(
        `  File: ${p}`,
        `  Size: ${nodeSize(node)}\tType: ${node.type === 'dir' ? 'directory' : 'regular file'}`,
        `Access: (${node.type === 'dir' ? '0755/drwxr-xr-x' : '0644/-rw-r--r--'})  Uid: ( 1000/  sparsh)`,
        `Modify: ${node.mtime.toISOString().replace('T', ' ').slice(0, 19)}`,
      )
    }
    return out
  },

  du: ({ args, sh }) => {
    const { rest } = parseOpts(args)
    const target = rest[0] ?? '.'
    const node = getNode(sh.fs, resolvePath(sh.cwd, target))
    if (!node) return { err: [`du: cannot access '${target}': No such file or directory`] }
    const total = walk(node, '').reduce((sum, e) => sum + nodeSize(e.node), nodeSize(node))
    return [`${humanSize(total)}\t${target}`]
  },
}

function headTail(cmd, ctx) {
  const { values, rest } = parseOpts(ctx.args, ['n'])
  const n = Number(values.n ?? 10)
  if (Number.isNaN(n)) return { err: [`${cmd}: invalid number of lines: '${values.n}'`] }
  const { inputs, err } = readInputs(cmd, rest, ctx)
  const out = []
  inputs.forEach(({ name, lines }, i) => {
    if (inputs.length > 1) out.push(...(i ? [''] : []), `==> ${name} <==`)
    out.push(...(cmd === 'head' ? lines.slice(0, n) : lines.slice(Math.max(0, lines.length - n))))
  })
  return { out, err }
}

function copyMove(cmd, { args, sh }) {
  const { flags, rest } = parseOpts(args)
  if (rest.length < 2) return { err: [`${cmd}: missing destination file operand`] }
  const [src, dest] = rest
  const srcSegs = resolvePath(sh.cwd, src)
  const node = getNode(sh.fs, srcSegs)
  if (!node) return { err: [`${cmd}: cannot stat '${src}': No such file or directory`] }
  if (cmd === 'cp' && node.type === 'dir' && !flags.has('r') && !flags.has('R'))
    return { err: [`cp: -r not specified; omitting directory '${src}'`] }
  if (cmd === 'mv' && node.readonly) return { err: [`mv: cannot move '${src}': Read-only file system`] }

  let destSegs = resolvePath(sh.cwd, dest)
  const destNode = getNode(sh.fs, destSegs)
  if (destNode?.type === 'dir') destSegs = [...destSegs, srcSegs[srcSegs.length - 1]]
  else if (destNode?.readonly) return { err: [`${cmd}: cannot create '${dest}': Read-only file system`] }
  const parent = getNode(sh.fs, destSegs.slice(0, -1))
  if (parent?.type !== 'dir') return { err: [`${cmd}: cannot create '${dest}': No such file or directory`] }
  if (!canWrite(destSegs)) return { err: [`${cmd}: cannot create '${dest}': Read-only file system`] }

  parent.children[destSegs[destSegs.length - 1]] = cmd === 'cp' ? cloneNode(node) : node
  if (cmd === 'mv') delete getNode(sh.fs, srcSegs.slice(0, -1)).children[srcSegs[srcSegs.length - 1]]
  return []
}
