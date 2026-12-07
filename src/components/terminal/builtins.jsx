// Shell builtins: commands bash runs itself, without a file on disk. They
// keep working even after a visitor deletes /bin, exactly as on a real box.
// Each takes (args, ctx) and returns an exit code.

import { M } from './spans.jsx'
import { absPath, can, getNode, lookup, nodeSize, readText, realSegs, resolvePath, isRoot } from './fs.js'
import { raise } from './machine.js'
import { ExitSignal, ExpandError, Incomplete, Interrupt, LimitError, LoopSignal, ReturnSignal } from './signals.js'
import { safeRegExp } from './regex.js'

export const KEYWORDS = ['if', 'then', 'else', 'elif', 'fi', 'case', 'esac', 'for', 'select', 'while', 'until', 'do', 'done', 'in', 'function', 'time', '{', '}', '!', '[[', ']]']

const out = (ctx, lines) => ctx.io.out.write(lines)
const err = (ctx, lines) => ctx.io.err.write(lines)
const validName = (n) => /^[A-Za-z_]\w*$/.test(n)

/** Writes text that may hold newlines as separate lines. */
export function writeText(ctx, text) {
  if (text === '') return
  out(ctx, text.replace(/\n$/, '').split('\n'))
}

/** echo -e and printf %b escapes. */
export function unescape(s) {
  let text = ''
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== '\\' || i + 1 >= s.length) {
      text += s[i]
      continue
    }
    const c = s[++i]
    switch (c) {
      case 'n':
        text += '\n'
        break
      case 't':
        text += '\t'
        break
      case 'e':
      case 'E':
        text += '\u001b'
        break
      case 'a':
      case 'r':
        break
      case 'b':
        text = text.slice(0, -1)
        break
      case 'f':
      case 'v':
        text += '\n'
        break
      case '\\':
        text += '\\'
        break
      case 'c':
        return { text, stop: true }
      case '0': {
        const m = /^[0-7]{0,3}/.exec(s.slice(i + 1))[0]
        text += String.fromCharCode(parseInt(m || '0', 8))
        i += m.length
        break
      }
      case 'x': {
        const m = /^[0-9a-fA-F]{1,2}/.exec(s.slice(i + 1))
        if (m) {
          text += String.fromCharCode(parseInt(m[0], 16))
          i += m[0].length
        } else text += '\\x'
        break
      }
      default:
        text += `\\${c}`
    }
  }
  return { text, stop: false }
}

function toInt(s, errors) {
  if (s === undefined || s === '') return 0
  const t = s.trim()
  if (/^[-+]?\d+$/.test(t)) return Number(t)
  if (/^0[xX][0-9a-fA-F]+$/.test(t)) return parseInt(t, 16)
  if (/^['"]/.test(t)) return t.charCodeAt(1) || 0
  errors.push(`printf: ${s}: invalid number`)
  return 0
}

/** printf(1): %s %d %i %x %o %c %f %e %b %q %%, widths, precision and flags. */
export function formatPrintf(fmt, args) {
  let text = ''
  let ai = 0
  const errors = []
  const next = () => (ai < args.length ? args[ai++] : undefined)
  const once = () => {
    for (let i = 0; i < fmt.length; i++) {
      const c = fmt[i]
      if (c === '\\') {
        const { text: t, stop } = unescape(fmt.slice(i, i + 5).replace(/^(\\[0-7]{1,3}|\\x[0-9a-fA-F]{1,2}|\\.).*$/s, '$1'))
        const len = /^(\\[0-7]{1,3}|\\x[0-9a-fA-F]{1,2}|\\.)/.exec(fmt.slice(i))?.[0].length ?? 1
        text += t
        i += len - 1
        if (stop) return false
        continue
      }
      if (c !== '%') {
        text += c
        continue
      }
      const m = /^%([-+ #0]*)(\d+|\*)?(?:\.(\d+|\*))?([sdifxXocbqeEgG%])/.exec(fmt.slice(i))
      if (!m) {
        text += c
        continue
      }
      i += m[0].length - 1
      const flags = m[1]
      let width = m[2]
      let prec = m[3]
      const conv = m[4]
      if (conv === '%') {
        text += '%'
        continue
      }
      if (width === '*') width = next() ?? '0'
      if (prec === '*') prec = next() ?? '0'
      const arg = next()
      let s
      switch (conv) {
        case 's':
          s = arg ?? ''
          if (prec !== undefined) s = s.slice(0, Number(prec))
          break
        case 'b':
          s = unescape(arg ?? '').text
          break
        case 'q':
          s = /^[\w./=:-]+$/.test(arg ?? '') ? arg : `'${(arg ?? '').replace(/'/g, "'\\''")}'`
          break
        case 'c':
          s = (arg ?? '')[0] ?? ''
          break
        case 'd':
        case 'i': {
          const n = toInt(arg, errors)
          s = String(n)
          if (flags.includes('+') && n >= 0) s = `+${s}`
          break
        }
        case 'x':
        case 'X':
        case 'o': {
          const n = toInt(arg, errors)
          s = (n >>> 0).toString(conv === 'o' ? 8 : 16)
          if (conv === 'X') s = s.toUpperCase()
          break
        }
        default: {
          const n = Number(arg ?? 0) || 0
          const p = prec !== undefined ? Number(prec) : 6
          s = conv === 'f' ? n.toFixed(p) : conv === 'e' || conv === 'E' ? n.toExponential(p) : String(n)
          if (conv === 'E') s = s.toUpperCase()
        }
      }
      const w = Number(width || 0)
      if (s.length < w) {
        if (flags.includes('-')) s = s.padEnd(w)
        else if (flags.includes('0') && /[dioxXfeE]/.test(conv)) s = s.startsWith('-') ? `-${s.slice(1).padStart(w - 1, '0')}` : s.padStart(w, '0')
        else s = s.padStart(w)
      }
      text += s
    }
    return true
  }
  let more = once()
  while (more && ai < args.length) {
    const before = ai
    more = once()
    if (ai === before) break
  }
  return { text, errors }
}

// ---------- test / [ / [[ ----------

const UNARY = new Set(['-e', '-f', '-d', '-L', '-h', '-r', '-w', '-x', '-s', '-z', '-n', '-b', '-c', '-p', '-S', '-u', '-g', '-k', '-O', '-G', '-t', '-a'])
const BINARY = new Set(['=', '==', '!=', '<', '>', '-eq', '-ne', '-lt', '-le', '-gt', '-ge', '-nt', '-ot', '-ef', '=~'])

function evalTest(argv, ctx, dbl) {
  const sh = ctx.sh
  let i = 0
  const int = (s) => {
    if (!/^\s*[-+]?\d+\s*$/.test(s)) throw new Error(`${s}: integer expression expected`)
    return Number(s)
  }
  const unary = (op, x) => {
    if (op === '-z') return x === ''
    if (op === '-n') return x !== ''
    if (op === '-t') return ctx.io.out.tty && (x === '0' || x === '1' || x === '2')
    const r = lookup(sh, x, { follow: op !== '-L' && op !== '-h' })
    const n = r.node
    switch (op) {
      case '-e':
      case '-a':
        return !!n
      case '-f':
        return n?.type === 'file'
      case '-d':
        return n?.type === 'dir'
      case '-L':
      case '-h':
        return n?.type === 'link'
      case '-r':
        return can(sh, n, 'r')
      case '-w':
        return can(sh, n, 'w')
      case '-x':
        return can(sh, n, 'x')
      case '-s':
        return !!n && nodeSize(n) > 0
      case '-b':
        return n?.type === 'dev' && !!n.block
      case '-c':
        return n?.type === 'dev' && !n.block
      case '-u':
        return !!n && (n.mode & 0o4000) !== 0
      case '-g':
        return !!n && (n.mode & 0o2000) !== 0
      case '-k':
        return !!n && (n.mode & 0o1000) !== 0
      case '-O':
        return n?.owner === sh.user
      case '-G':
        return n?.group === sh.user
      default:
        return false
    }
  }
  const binary = (a, op, b) => {
    switch (op) {
      case '=':
      case '==':
        return dbl ? ctx.rt.globToRegex(b).test(a) : a === b
      case '!=':
        return dbl ? !ctx.rt.globToRegex(b).test(a) : a !== b
      case '<':
        return a < b
      case '>':
        return a > b
      case '=~':
        if (!dbl) throw new Error(`=~: binary operator expected`)
        return safeRegExp(b).test(a)
      case '-eq':
        return int(a) === int(b)
      case '-ne':
        return int(a) !== int(b)
      case '-lt':
        return int(a) < int(b)
      case '-le':
        return int(a) <= int(b)
      case '-gt':
        return int(a) > int(b)
      case '-ge':
        return int(a) >= int(b)
      case '-nt':
      case '-ot': {
        const x = lookup(sh, a).node
        const y = lookup(sh, b).node
        if (!x || !y) return op === '-nt' ? !!x : !!y
        return op === '-nt' ? x.mtime > y.mtime : x.mtime < y.mtime
      }
      case '-ef':
        return !!lookup(sh, a).node && lookup(sh, a).node === lookup(sh, b).node
    }
    return false
  }
  const or = () => {
    let v = and()
    while (argv[i] === '-o' || (dbl && argv[i] === '||')) {
      i++
      const r = and()
      v = v || r
    }
    return v
  }
  const and = () => {
    let v = not()
    while (argv[i] === '-a' || (dbl && argv[i] === '&&')) {
      i++
      const r = not()
      v = v && r
    }
    return v
  }
  const not = () => {
    if (argv[i] === '!' && i + 1 < argv.length) {
      i++
      return !not()
    }
    return primary()
  }
  const primary = () => {
    const a = argv[i]
    if (a === undefined) throw new Error('argument expected')
    if (a === '(' && argv.length - i > 2) {
      i++
      const v = or()
      if (argv[i] !== ')') throw new Error("`)' expected")
      i++
      return v
    }
    if (argv[i + 1] !== undefined && BINARY.has(argv[i + 1]) && argv[i + 2] !== undefined) {
      i += 3
      return binary(a, argv[i - 2], argv[i - 1])
    }
    if (UNARY.has(a) && argv[i + 1] !== undefined) {
      i += 2
      return unary(a, argv[i - 1])
    }
    i++
    return a !== ''
  }
  if (!argv.length) return false
  const v = or()
  if (i < argv.length) throw new Error('too many arguments')
  return v
}

function testCmd(name, close) {
  return async (args, ctx) => {
    let argv = args
    if (close) {
      if (argv[argv.length - 1] !== close) {
        err(ctx, [`bash: ${name}: missing \`${close}'`])
        return 2
      }
      argv = argv.slice(0, -1)
    }
    try {
      return evalTest(argv, ctx, name === '[[') ? 0 : 1
    } catch (e) {
      err(ctx, [`bash: ${name}: ${e.message}`])
      return 2
    }
  }
}

// ---------- jobs ----------

function pickJob(spec, ctx) {
  const jobs = ctx.sh.vm.jobs.filter((j) => !j.done)
  if (spec === undefined || spec === '%' || spec === '%%' || spec === '%+') return jobs[jobs.length - 1]
  const n = Number(String(spec).replace(/^%/, ''))
  if (String(spec).startsWith('%')) return jobs.find((j) => j.id === n)
  return jobs.find((j) => j.id === n || j.pid === n)
}

async function waitFor(job, ctx) {
  while (!job.done) {
    try {
      await ctx.rt.sleep(30, ctx)
    } catch (e) {
      if (e instanceof Interrupt) {
        job.aborted = true
        job.signal = 'Interrupt'
      }
      throw e
    }
  }
  const m = /^Exit (\d+)/.exec(job.status ?? '')
  return m ? Number(m[1]) : job.status === 'Done' ? 0 : 130
}

// ---------- help ----------

const BUILTIN_HELP = {
  cd: ['cd [-L|-P] [dir]', 'Change the shell working directory. `cd -` goes back, `cd` goes home.'],
  echo: ['echo [-neE] [arg ...]', 'Write arguments to the standard output. -e interprets \\n, \\t, \\e[31m and friends.'],
  export: ['export [-n] [name[=value] ...]', 'Mark variables to be passed to child processes.'],
  alias: ['alias [-p] [name[=value] ...]', 'Define or display aliases.'],
  read: ['read [-rs] [-p prompt] [name ...]', 'Read a line from standard input and split it into fields.'],
  test: ['test [expr]', 'Evaluate conditional expression: -f file, -d dir, -z str, a -eq b, s = t …'],
  exit: ['exit [n]', 'Exit the shell with status n.'],
  source: ['source filename [arguments]', 'Execute commands from a file in the current shell.'],
  history: ['history [-c] [-d offset] [n]', 'Display or manipulate the history list.'],
  type: ['type [-at] name [name ...]', 'Display information about command type.'],
  jobs: ['jobs [-l]', 'Display status of jobs.'],
  kill: ['kill [-s sigspec | -n signum | -sigspec] pid | jobspec ...', 'Send a signal to a job or process.'],
  set: ['set [-xu] [-o option] [--] [arg ...]', 'Set or unset values of shell options and positional parameters.'],
  restore: ['restore', 'Sandbox only: throw this VM away and boot a fresh copy, undoing everything.'],
}

// ---------- the builtins ----------

export function createBuiltins() {
  const b = Object.create(null)

  b[':'] = async () => 0
  b.true = async () => 0
  b.false = async () => 1

  b.echo = async (args, ctx) => {
    let i = 0
    let esc = false
    while (i < args.length && /^-[neE]+$/.test(args[i])) {
      for (const f of args[i].slice(1)) {
        if (f === 'e') esc = true
        if (f === 'E') esc = false
      }
      i++
    }
    let text = args.slice(i).join(' ')
    if (esc) text = unescape(text).text
    out(ctx, [text])
    return 0
  }

  b.printf = async (args, ctx) => {
    let a = args
    let target = null
    if (a[0] === '-v') {
      target = a[1]
      a = a.slice(2)
    }
    if (!a.length) {
      err(ctx, ['printf: usage: printf [-v var] format [arguments]'])
      return 2
    }
    const { text, errors } = formatPrintf(a[0], a.slice(1))
    if (errors.length) err(ctx, errors.map((e) => `bash: ${e}`))
    if (target) ctx.rt.setVar(ctx, target, text)
    else writeText(ctx, text)
    return errors.length ? 1 : 0
  }

  b.pwd = async (args, ctx) => {
    const segs = args.includes('-P') ? realSegs(ctx.sh.fs, ctx.sh.cwd) ?? ctx.sh.cwd : ctx.sh.cwd
    out(ctx, [absPath(segs)])
    return 0
  }

  b.cd = async (args, ctx) => {
    const sh = ctx.sh
    const a = args.filter((x) => !['-L', '-P', '--'].includes(x))
    if (a.length > 1) {
      err(ctx, ['bash: cd: too many arguments'])
      return 1
    }
    let target = a[0]
    let print = false
    if (target === '') return 0
    if (target === undefined) {
      target = sh.env.HOME
      if (!target) {
        err(ctx, ['bash: cd: HOME not set'])
        return 1
      }
    }
    if (target === '-') {
      if (!sh.prevCwd) {
        err(ctx, ['bash: cd: OLDPWD not set'])
        return 1
      }
      target = absPath(sh.prevCwd)
      print = true
    }
    const r = lookup(sh, target)
    if (r.err) {
      err(ctx, [`bash: cd: ${target}: ${r.err}`])
      return 1
    }
    if (r.node.type !== 'dir') {
      err(ctx, [`bash: cd: ${target}: Not a directory`])
      return 1
    }
    if (!can(sh, r.node, 'x')) {
      err(ctx, [`bash: cd: ${target}: Permission denied`])
      return 1
    }
    sh.prevCwd = sh.cwd
    sh.cwd = r.segs
    sh.env.OLDPWD = absPath(sh.prevCwd)
    sh.env.PWD = absPath(r.segs)
    if (print) out(ctx, [absPath(r.segs)])
    return 0
  }

  b.export = async (args, ctx) => {
    const sh = ctx.sh
    const unexport = args.includes('-n')
    const names = args.filter((a) => !['-p', '-n', '-f'].includes(a))
    if (!names.length) {
      out(ctx, [...sh.exported].filter((k) => Object.hasOwn(sh.env, k)).sort().map((k) => `declare -x ${k}="${sh.env[k]}"`))
      return 0
    }
    let code = 0
    for (const a of names) {
      const m = /^([A-Za-z_]\w*)(?:=(.*))?$/s.exec(a)
      if (!m) {
        err(ctx, [`bash: export: \`${a}': not a valid identifier`])
        code = 1
        continue
      }
      if (m[2] !== undefined) ctx.rt.setVar(ctx, m[1], m[2])
      if (unexport) sh.exported.delete(m[1])
      else sh.exported.add(m[1])
    }
    return code
  }

  b.unset = async (args, ctx) => {
    const sh = ctx.sh
    let funcs = false
    for (const a of args) {
      if (a === '-f') funcs = true
      else if (a === '-v') funcs = false
      else if (funcs) delete sh.funcs[a]
      else {
        const frame = [...ctx.locals].reverse().find((f) => Object.hasOwn(f, a))
        if (frame) delete frame[a]
        else {
          delete sh.env[a]
          sh.exported.delete(a)
        }
      }
    }
    return 0
  }

  b.set = async (args, ctx) => {
    const sh = ctx.sh
    if (!args.length) {
      const q = (v) => (/^[\w./:@%+-]*$/.test(v) ? v : `'${v.replace(/'/g, "'\\''")}'`)
      out(ctx, Object.keys(sh.env).sort().map((k) => `${k}=${q(sh.env[k])}`))
      return 0
    }
    for (let i = 0; i < args.length; i++) {
      const a = args[i]
      if (a === '--') {
        ctx.args.splice(1, ctx.args.length, ...args.slice(i + 1))
        return 0
      }
      if (a === '-o' || a === '+o') {
        const name = args[++i]
        if (!name) {
          out(ctx, [`xtrace         \t${sh.opts.x ? 'on' : 'off'}`, `nounset        \t${sh.opts.u ? 'on' : 'off'}`])
          continue
        }
        const on = a === '-o'
        if (name === 'xtrace') sh.opts.x = on
        else if (name === 'nounset') sh.opts.u = on
        else sh.opts[name] = on
        continue
      }
      if (/^[-+][a-zA-Z]+$/.test(a)) {
        const on = a[0] === '-'
        for (const f of a.slice(1)) sh.opts[f] = on
        continue
      }
      ctx.args.splice(1, ctx.args.length, ...args.slice(i))
      return 0
    }
    return 0
  }

  b.shift = async (args, ctx) => {
    const n = args[0] === undefined ? 1 : Number(args[0])
    if (!Number.isInteger(n) || n < 0) {
      err(ctx, [`bash: shift: ${args[0]}: numeric argument required`])
      return 1
    }
    if (n > ctx.args.length - 1) return 1
    ctx.args.splice(1, n)
    return 0
  }

  b.local = async (args, ctx) => {
    if (!ctx.locals.length) {
      err(ctx, ['bash: local: can only be used in a function'])
      return 1
    }
    const frame = ctx.locals[ctx.locals.length - 1]
    let code = 0
    for (const a of args) {
      if (a.startsWith('-')) continue
      const m = /^([A-Za-z_]\w*)(?:=(.*))?$/s.exec(a)
      if (!m) {
        err(ctx, [`bash: local: \`${a}': not a valid identifier`])
        code = 1
        continue
      }
      frame[m[1]] = m[2] ?? (Object.hasOwn(frame, m[1]) ? frame[m[1]] : '')
    }
    return code
  }

  b.declare = async (args, ctx) => {
    const sh = ctx.sh
    const flags = args.filter((a) => /^[-+]\w+$/.test(a)).join('')
    const names = args.filter((a) => !/^[-+]\w+$/.test(a))
    if (flags.includes('f')) {
      const list = names.length ? names : Object.keys(sh.funcs)
      for (const n of list) if (Object.hasOwn(sh.funcs, n)) out(ctx, sh.funcs[n].src.split('\n'))
      return 0
    }
    if (flags.includes('p') || !names.length) {
      const list = names.length ? names : Object.keys(sh.env).sort()
      out(ctx, list.filter((n) => ctx.rt.getParam(n, ctx) !== undefined).map((n) => `declare ${sh.exported.has(n) ? '-x' : '--'} ${n}="${ctx.rt.getParam(n, ctx)}"`))
      return 0
    }
    if (ctx.locals.length) return b.local(names, ctx)
    for (const a of names) {
      const m = /^([A-Za-z_]\w*)(?:=(.*))?$/s.exec(a)
      if (!m) {
        err(ctx, [`bash: declare: \`${a}': not a valid identifier`])
        return 1
      }
      ctx.rt.setVar(ctx, m[1], m[2] ?? ctx.rt.getParam(m[1], ctx) ?? '')
      if (flags.includes('x')) sh.exported.add(m[1])
    }
    return 0
  }
  b.typeset = b.declare
  b.readonly = async (args, ctx) => b.declare(args.filter((a) => a !== '-p'), ctx)

  b.alias = async (args, ctx) => {
    const sh = ctx.sh
    const list = args.filter((a) => a !== '-p')
    if (!list.length) {
      out(ctx, Object.keys(sh.aliases).sort().map((k) => `alias ${k}='${sh.aliases[k]}'`))
      return 0
    }
    let code = 0
    for (const a of list) {
      const eq = a.indexOf('=')
      if (eq > 0) {
        const name = a.slice(0, eq)
        if (!/^[^\s/$`=|&;()<>'"\\]+$/.test(name)) {
          err(ctx, [`bash: alias: \`${name}': invalid alias name`])
          code = 1
          continue
        }
        sh.aliases[name] = a.slice(eq + 1)
      } else if (Object.hasOwn(sh.aliases, a)) out(ctx, [`alias ${a}='${sh.aliases[a]}'`])
      else {
        err(ctx, [`bash: alias: ${a}: not found`])
        code = 1
      }
    }
    return code
  }

  b.unalias = async (args, ctx) => {
    const sh = ctx.sh
    if (args.includes('-a')) {
      for (const k of Object.keys(sh.aliases)) delete sh.aliases[k]
      return 0
    }
    if (!args.length) {
      err(ctx, ['unalias: usage: unalias [-a] name [name ...]'])
      return 2
    }
    let code = 0
    for (const a of args) {
      if (Object.hasOwn(sh.aliases, a)) delete sh.aliases[a]
      else {
        err(ctx, [`bash: unalias: ${a}: not found`])
        code = 1
      }
    }
    return code
  }

  b.type = async (args, ctx) => {
    const sh = ctx.sh
    const short = args.includes('-t')
    const names = args.filter((a) => !/^-[atpP]+$/.test(a))
    let code = 0
    for (const n of names) {
      if (Object.hasOwn(sh.aliases, n)) out(ctx, [short ? 'alias' : `${n} is aliased to \`${sh.aliases[n]}'`])
      else if (KEYWORDS.includes(n)) out(ctx, [short ? 'keyword' : `${n} is a shell keyword`])
      else if (Object.hasOwn(sh.funcs, n)) out(ctx, short ? ['function'] : [`${n} is a function`, ...sh.funcs[n].src.split('\n')])
      else if (Object.hasOwn(ctx.rt.builtins, n)) out(ctx, [short ? 'builtin' : `${n} is a shell builtin`])
      else {
        const f = ctx.rt.findExecutable(n, sh)
        if (f.node) out(ctx, [short ? 'file' : `${n} is ${f.path}`])
        else {
          if (!short) err(ctx, [`bash: type: ${n}: not found`])
          code = 1
        }
      }
    }
    return code
  }

  b.command = async (args, ctx) => {
    const sh = ctx.sh
    if (args[0] === '-v' || args[0] === '-V') {
      let code = 0
      for (const n of args.slice(1)) {
        if (Object.hasOwn(sh.aliases, n)) out(ctx, [`alias ${n}='${sh.aliases[n]}'`])
        else if (KEYWORDS.includes(n) || Object.hasOwn(sh.funcs, n) || Object.hasOwn(ctx.rt.builtins, n)) out(ctx, [n])
        else {
          const f = ctx.rt.findExecutable(n, sh)
          if (f.node) out(ctx, [f.path])
          else code = 1
        }
      }
      return code
    }
    const rest = args[0] === '-p' ? args.slice(1) : args
    if (!rest.length) return 0
    return ctx.rt.runCommand(rest, ctx, { noFunc: true })
  }

  b.builtin = async (args, ctx) => {
    if (!args.length) return 0
    if (!Object.hasOwn(ctx.rt.builtins, args[0])) {
      err(ctx, [`bash: builtin: ${args[0]}: not a shell builtin`])
      return 1
    }
    return ctx.rt.builtins[args[0]](args.slice(1), ctx)
  }

  b.hash = async () => 0

  b.history = async (args, ctx) => {
    const h = ctx.sh.history
    if (args[0] === '-c') {
      h.length = 0
      return 0
    }
    if (args[0] === '-d') {
      const n = Number(args[1])
      if (!(n >= 1 && n <= h.length)) {
        err(ctx, [`bash: history: ${args[1]}: history position out of range`])
        return 1
      }
      h.splice(n - 1, 1)
      return 0
    }
    const n = args[0] ? Number(args[0]) : h.length
    if (!Number.isInteger(n)) {
      err(ctx, [`bash: history: ${args[0]}: numeric argument required`])
      return 1
    }
    const start = Math.max(0, h.length - n)
    out(
      ctx,
      h.slice(start).map((line, k) =>
        ctx.io.out.tty ? (
          <>
            <M>{String(start + k + 1).padStart(5)}</M>
            {'  '}
            {line}
          </>
        ) : (
          `${String(start + k + 1).padStart(5)}  ${line}`
        ),
      ),
    )
    return 0
  }

  b.exit = async (args, ctx) => {
    let code = ctx.sh.lastCode
    if (args[0] !== undefined) {
      if (!/^[-+]?\d+$/.test(args[0])) {
        err(ctx, [`bash: exit: ${args[0]}: numeric argument required`])
        code = 2
      } else if (args.length > 1) {
        err(ctx, ['bash: exit: too many arguments'])
        return 1
      } else code = ((Number(args[0]) % 256) + 256) % 256
    }
    throw new ExitSignal(code)
  }
  b.logout = b.exit

  const source = async (args, ctx) => {
    const sh = ctx.sh
    if (!args.length) {
      err(ctx, ['bash: source: filename argument required', 'source: usage: source filename [arguments]'])
      return 2
    }
    const [file, ...rest] = args
    let r = lookup(sh, file)
    if (!r.node && !file.includes('/')) {
      for (const dir of (sh.env.PATH ?? '').split(':')) {
        const c = lookup(sh, `${dir || '.'}/${file}`)
        if (c.node?.type === 'file') {
          r = c
          break
        }
      }
    }
    if (r.err) {
      err(ctx, [`bash: ${file}: ${r.err}`])
      return 1
    }
    if (r.node.type === 'dir') {
      err(ctx, [`bash: source: ${file}: is a directory`])
      return 1
    }
    if (!can(sh, r.node, 'r')) {
      err(ctx, [`bash: ${file}: Permission denied`])
      return 1
    }
    if ((ctx.sourceDepth ?? 0) > 32) throw new LimitError('source: nested too deeply (sandbox limit)')
    const params = rest.length ? [ctx.args[0], ...rest] : ctx.args
    return ctx.rt.runScript(readText(r.node, sh), params, { ...ctx, sourceDepth: (ctx.sourceDepth ?? 0) + 1 }, { subshellOf: false })
  }
  b.source = source
  b['.'] = source

  b.eval = async (args, ctx) => {
    const src = args.join(' ')
    if (!src.trim()) return 0
    if ((ctx.evalDepth ?? 0) > 64) throw new LimitError('eval: nested too deeply (sandbox limit)')
    let ast
    try {
      ast = ctx.rt.parse(src)
    } catch (e) {
      err(ctx, [`bash: eval: ${e instanceof Incomplete ? 'syntax error: unexpected end of file' : e.message}`])
      return 2
    }
    return ctx.rt.execList(ast, { ...ctx, evalDepth: (ctx.evalDepth ?? 0) + 1 })
  }

  b.exec = async (args, ctx) => {
    if (!args.length) return 0
    if (args.length === 1 && ['bash', 'sh', '-bash', '/bin/bash', '/bin/sh'].includes(args[0])) return 0
    const code = await ctx.rt.runCommand(args, ctx, { noFunc: true })
    throw new ExitSignal(code)
  }

  b.read = async (args, ctx) => {
    let raw = false
    let silent = false
    let prompt = ''
    const names = []
    for (let i = 0; i < args.length; i++) {
      const a = args[i]
      if (/^-[a-zA-Z]+$/.test(a)) {
        for (const f of a.slice(1)) {
          if (f === 'r') raw = true
          else if (f === 's') silent = true
          else if (f === 'p') prompt = args[++i] ?? ''
          else if ('tndua'.includes(f)) i++
        }
      } else names.push(a)
    }
    for (const n of names)
      if (!validName(n)) {
        err(ctx, [`bash: read: \`${n}': not a valid identifier`])
        return 1
      }
    const line = await ctx.rt.readLine(ctx, prompt, { mask: silent })
    if (line == null) return 1
    const text = raw ? line : line.replace(/\\(.)/g, '$1')
    if (!names.length) {
      ctx.rt.setVar(ctx, 'REPLY', text)
      return 0
    }
    let rest = text.replace(/^[ \t]+/, '')
    names.forEach((n, k) => {
      if (k === names.length - 1) {
        ctx.rt.setVar(ctx, n, rest.replace(/[ \t]+$/, ''))
        return
      }
      const m = /^(\S*)[ \t]*/.exec(rest)
      ctx.rt.setVar(ctx, n, m[1])
      rest = rest.slice(m[0].length)
    })
    return 0
  }

  b.return = async (args, ctx) => {
    if (!ctx.depth && !ctx.sourcing) {
      err(ctx, ["bash: return: can only `return' from a function or sourced script"])
      return 1
    }
    const n = args[0] !== undefined ? Number(args[0]) : ctx.sh.lastCode
    if (!Number.isInteger(n)) {
      err(ctx, [`bash: return: ${args[0]}: numeric argument required`])
      throw new ReturnSignal(2)
    }
    throw new ReturnSignal(((n % 256) + 256) % 256)
  }

  for (const kind of ['break', 'continue'])
    b[kind] = async (args, ctx) => {
      if (!ctx.loopDepth) {
        err(ctx, [`bash: ${kind}: only meaningful in a \`for', \`while', or \`until' loop`])
        return 0
      }
      const n = Math.max(1, Number(args[0] ?? 1) || 1)
      throw new LoopSignal(kind, Math.min(n, ctx.loopDepth))
    }

  b.test = testCmd('test', null)
  b['['] = testCmd('[', ']')
  b['[['] = testCmd('[[', ']]')

  b.let = async (args, ctx) => {
    let v = 0
    try {
      for (const a of args) v = ctx.rt.arith(a, ctx)
    } catch (e) {
      if (!(e instanceof ExpandError)) throw e
      err(ctx, [`bash: let: ${e.message}`])
      return 1
    }
    return v ? 0 : 1
  }

  b.jobs = async (args, ctx) => {
    const jobs = ctx.sh.vm.jobs.filter((j) => !j.done)
    out(
      ctx,
      jobs.map((j, k) => {
        const mark = k === jobs.length - 1 ? '+' : k === jobs.length - 2 ? '-' : ' '
        return `[${j.id}]${mark}  ${args.includes('-l') ? `${j.pid} ` : ''}${'Running'.padEnd(24)}${j.cmd} &`
      }),
    )
    return 0
  }

  b.fg = async (args, ctx) => {
    const job = pickJob(args[0], ctx)
    if (!job) {
      err(ctx, [`bash: fg: ${args[0] ?? 'current'}: no such job`])
      return 1
    }
    out(ctx, [job.cmd])
    job.announce = false
    return waitFor(job, ctx)
  }

  b.bg = async (args, ctx) => {
    const job = pickJob(args[0], ctx)
    if (!job) {
      err(ctx, [`bash: bg: ${args[0] ?? 'current'}: no such job`])
      return 1
    }
    err(ctx, [`bash: bg: job ${job.id} already in background`])
    return 0
  }

  b.wait = async (args, ctx) => {
    const jobs = args.length ? args.map((a) => pickJob(a, ctx)).filter(Boolean) : ctx.sh.vm.jobs.filter((j) => !j.done)
    let code = 0
    for (const j of jobs) code = await waitFor(j, ctx)
    return code
  }

  b.disown = async (args, ctx) => {
    const job = pickJob(args[0], ctx)
    if (job) ctx.sh.vm.jobs = ctx.sh.vm.jobs.filter((j) => j !== job)
    return 0
  }

  b.kill = async (args, ctx) => ctx.rt.invoke(ctx.commands.kill, ['kill', ...args], ctx, 'kill')

  b.umask = async (args, ctx) => {
    if (!args.length || args[0] === '-S') out(ctx, [args[0] === '-S' ? (isRoot(ctx.sh) ? 'u=rwx,g=rx,o=rx' : 'u=rwx,g=rwx,o=rx') : isRoot(ctx.sh) ? '0022' : '0002'])
    return 0
  }

  b.ulimit = async (args, ctx) => {
    if (args.includes('-a'))
      out(ctx, [
        'core file size              (blocks, -c) 0',
        'file size                   (blocks, -f) unlimited',
        'max user processes                  (-u) 48',
        'open files                          (-n) 1024',
        'virtual memory              (kbytes, -v) unlimited',
      ])
    else out(ctx, ['unlimited'])
    return 0
  }

  b.dirs = async (args, ctx) => {
    const sh = ctx.sh
    const home = resolvePath([], sh.env.HOME ?? '/')
    const show = (segs) => {
      const p = absPath(segs)
      const h = absPath(home)
      return p === h ? '~' : p.startsWith(`${h}/`) ? `~${p.slice(h.length)}` : p
    }
    out(ctx, [[sh.cwd, ...sh.dirStack].map(show).join(' ')])
    return 0
  }

  b.pushd = async (args, ctx) => {
    const sh = ctx.sh
    const old = sh.cwd
    if (!args.length) {
      if (!sh.dirStack.length) {
        err(ctx, ['bash: pushd: no other directory'])
        return 1
      }
      const top = sh.dirStack.shift()
      if ((await b.cd([absPath(top)], ctx)) !== 0) return 1
      sh.dirStack.unshift(old)
      return b.dirs([], ctx)
    }
    if ((await b.cd([args[0]], ctx)) !== 0) return 1
    sh.dirStack.unshift(old)
    return b.dirs([], ctx)
  }

  b.popd = async (args, ctx) => {
    const sh = ctx.sh
    if (!sh.dirStack.length) {
      err(ctx, ['bash: popd: directory stack empty'])
      return 1
    }
    const top = sh.dirStack.shift()
    if ((await b.cd([absPath(top)], ctx)) !== 0) return 1
    return b.dirs([], ctx)
  }

  b.time = async (args, ctx) => {
    const t0 = performance.now()
    const code = args.length ? await ctx.rt.runCommand(args, ctx) : 0
    const s = (performance.now() - t0) / 1000
    const f = (x) => `${Math.floor(x / 60)}m${(x % 60).toFixed(3)}s`
    err(ctx, ['', `real\t${f(s)}`, `user\t${f(s * 0.31)}`, `sys\t${f(s * 0.07)}`])
    return code
  }

  b.times = async (args, ctx) => {
    out(ctx, ['0m0.041s 0m0.012s', '0m0.000s 0m0.000s'])
    return 0
  }

  for (const name of ['trap', 'shopt', 'complete', 'bind', 'enable', 'caller', 'compopt', 'fc']) b[name] = async () => 0

  b.suspend = async (args, ctx) => {
    err(ctx, ['bash: suspend: cannot suspend a login shell'])
    return 1
  }

  b.compgen = async (args, ctx) => {
    const sh = ctx.sh
    const word = args.filter((a) => !a.startsWith('-') && !['function', 'command', 'builtin', 'alias', 'keyword', 'user'].includes(a)).pop() ?? ''
    const set = new Set()
    const has = (f, long) => args.includes(f) || (args.includes('-A') && args.includes(long))
    if (has('-c', 'command')) for (const n of ctx.rt.commandNames(sh)) set.add(n)
    if (has('-b', 'builtin')) for (const n of Object.keys(ctx.rt.builtins)) set.add(n)
    if (has('-a', 'alias')) for (const n of Object.keys(sh.aliases)) set.add(n)
    if (has('-k', 'keyword')) for (const n of KEYWORDS) set.add(n)
    if (args.includes('-A') && args.includes('function')) for (const n of Object.keys(sh.funcs)) set.add(n)
    if (has('-u', 'user')) {
      const passwd = getNode(sh.fs, ['etc', 'passwd'])
      for (const l of (passwd?.content ?? '').split('\n')) if (l) set.add(l.split(':')[0])
    }
    out(ctx, [...set].filter((n) => n.startsWith(word)).sort())
    return 0
  }

  b.help = async (args, ctx) => {
    if (args.length) {
      const t = BUILTIN_HELP[args[0]]
      if (!t) {
        err(ctx, [`bash: help: no help topics match \`${args[0]}'.  Try \`help help' or \`man -k ${args[0]}' or \`info ${args[0]}'.`])
        return 1
      }
      out(ctx, [`${args[0]}: ${t[0]}`, `    ${t[1]}`])
      return 0
    }
    return ctx.rt.invoke(ctx.commands.help, ['help'], ctx, 'help')
  }

  b.restore = async (args, ctx) => {
    raise(ctx.sh.vm, { type: 'restore' })
    throw new Interrupt()
  }

  return b
}
