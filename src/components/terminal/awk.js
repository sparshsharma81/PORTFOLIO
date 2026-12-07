// A small awk: patterns and actions, fields, variables, arrays, user
// functions, the common built-ins and printf. Enough for the one-liners
// people actually type. Parsed and interpreted here; never handed to eval.

import { ereToJs, safeRegExp } from './regex.js'
import { formatPrintf } from './builtins.jsx'

const KW = new Set(['BEGIN', 'END', 'print', 'printf', 'if', 'else', 'while', 'for', 'in', 'do', 'next', 'exit', 'delete', 'function', 'return', 'getline', 'break', 'continue'])
const OPS = ['+=', '-=', '*=', '/=', '%=', '^=', '==', '<=', '>=', '!=', '++', '--', '&&', '||', '!~', '>>']

function lex(src) {
  const toks = []
  let i = 0
  const prevOperand = () => {
    const t = toks[toks.length - 1]
    return !!t && (t.t === 'num' || t.t === 'str' || t.t === 'name' || (t.t === 'op' && [')', ']', '++', '--'].includes(t.v)))
  }
  while (i < src.length) {
    const c = src[i]
    if (c === ' ' || c === '\t' || c === '\r') {
      i++
      continue
    }
    if (c === '\\' && src[i + 1] === '\n') {
      i += 2
      continue
    }
    if (c === '\n') {
      toks.push({ t: 'nl' })
      i++
      continue
    }
    if (c === '#') {
      while (i < src.length && src[i] !== '\n') i++
      continue
    }
    const num = /^(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/.exec(src.slice(i))
    if (num && /[0-9.]/.test(c)) {
      toks.push({ t: 'num', v: Number(num[0]) })
      i += num[0].length
      continue
    }
    if (c === '"') {
      let s = ''
      i++
      while (i < src.length && src[i] !== '"') {
        if (src[i] === '\\' && i + 1 < src.length) {
          const e = src[++i]
          s += { n: '\n', t: '\t', '"': '"', '\\': '\\', '/': '/' }[e] ?? `\\${e}`
          i++
        } else s += src[i++]
      }
      if (i >= src.length) throw new Error('non-terminated string')
      i++
      toks.push({ t: 'str', v: s })
      continue
    }
    if (c === '/' && !prevOperand()) {
      let s = ''
      i++
      while (i < src.length && src[i] !== '/') {
        if (src[i] === '\\' && src[i + 1] === '/') {
          s += '/'
          i += 2
        } else if (src[i] === '\\') {
          s += src[i] + (src[i + 1] ?? '')
          i += 2
        } else s += src[i++]
      }
      if (i >= src.length) throw new Error('non-terminated regular expression')
      i++
      toks.push({ t: 're', v: s })
      continue
    }
    const name = /^[A-Za-z_]\w*/.exec(src.slice(i))
    if (name) {
      const v = name[0]
      i += v.length
      if (KW.has(v)) toks.push({ t: 'kw', v })
      else if (src[i] === '(') toks.push({ t: 'fn', v })
      else toks.push({ t: 'name', v })
      continue
    }
    const op = OPS.find((o) => src.startsWith(o, i)) ?? c
    if (!'+-*/%^=<>!~&|?:,;(){}[]$'.includes(op[0])) throw new Error(`syntax error: unexpected character '${c}'`)
    toks.push({ t: 'op', v: op })
    i += op.length
  }
  return toks
}

function parse(toks) {
  let i = 0
  const peek = () => toks[i]
  const is = (t, v) => peek()?.t === t && (v === undefined || peek().v === v)
  const isOp = (v) => is('op', v)
  const fail = () => new Error(`syntax error at source line 1 near ${peek() ? `'${peek().v ?? 'newline'}'` : 'end of program'}`)
  const expectOp = (v) => {
    if (!isOp(v)) throw fail()
    i++
  }
  const skipSep = () => {
    while (is('nl') || isOp(';')) i++
  }
  const optNl = () => {
    while (is('nl')) i++
  }
  const atEnd = () => isOp(';') || is('nl') || isOp('}') || i >= toks.length

  const begin = []
  const end = []
  const items = []
  const funcs = Object.create(null)

  function block() {
    expectOp('{')
    const body = []
    skipSep()
    while (!isOp('}')) {
      if (i >= toks.length) throw fail()
      body.push(stmt())
      skipSep()
    }
    i++
    return { t: 'block', body }
  }
  function simpleEnd() {
    if (isOp(';') || is('nl')) i++
    else if (!isOp('}') && i < toks.length) throw fail()
  }
  function stmt() {
    if (isOp('{')) return block()
    if (isOp(';')) {
      i++
      return { t: 'block', body: [] }
    }
    if (is('kw', 'if')) {
      i++
      expectOp('(')
      const cond = expr()
      expectOp(')')
      optNl()
      const then = stmt()
      const save = i
      skipSep()
      if (is('kw', 'else')) {
        i++
        optNl()
        return { t: 'if', cond, then, otherwise: stmt() }
      }
      i = save
      return { t: 'if', cond, then, otherwise: null }
    }
    if (is('kw', 'while')) {
      i++
      expectOp('(')
      const cond = expr()
      expectOp(')')
      optNl()
      return { t: 'while', cond, body: stmt() }
    }
    if (is('kw', 'do')) {
      i++
      optNl()
      const body = stmt()
      skipSep()
      if (!is('kw', 'while')) throw fail()
      i++
      expectOp('(')
      const cond = expr()
      expectOp(')')
      simpleEnd()
      return { t: 'do', cond, body }
    }
    if (is('kw', 'for')) {
      i++
      expectOp('(')
      if (is('name') && toks[i + 1]?.t === 'kw' && toks[i + 1].v === 'in') {
        const v = toks[i].v
        i += 2
        const arr = toks[i++]?.v
        expectOp(')')
        optNl()
        return { t: 'forin', v, arr, body: stmt() }
      }
      const init = isOp(';') ? null : expr()
      expectOp(';')
      const cond = isOp(';') ? null : expr()
      expectOp(';')
      const step = isOp(')') ? null : expr()
      expectOp(')')
      optNl()
      return { t: 'for', init, cond, step, body: stmt() }
    }
    for (const k of ['next', 'break', 'continue']) {
      if (is('kw', k)) {
        i++
        simpleEnd()
        return { t: k }
      }
    }
    if (is('kw', 'exit') || is('kw', 'return')) {
      const t = toks[i++].v
      const e = atEnd() ? null : expr()
      simpleEnd()
      return { t, e }
    }
    if (is('kw', 'delete')) {
      i++
      const name = toks[i++]?.v
      let key = null
      if (isOp('[')) {
        i++
        key = exprList()
        expectOp(']')
      }
      simpleEnd()
      return { t: 'delete', name, key }
    }
    if (is('kw', 'print') || is('kw', 'printf')) {
      const kind = toks[i++].v
      let args = []
      if (!atEnd() && !isOp('>') && !isOp('|')) args = exprList(true)
      if (isOp('>') || isOp('>>') || isOp('|')) throw new Error('output redirection is not supported in this sandbox')
      simpleEnd()
      return { t: kind, args: args.length === 1 && args[0].t === 'group' && args[0].list ? args[0].list : args }
    }
    const e = expr()
    simpleEnd()
    return { t: 'expr', e }
  }
  function exprList(noGt) {
    const list = [expr(noGt)]
    while (isOp(',')) {
      i++
      optNl()
      list.push(expr(noGt))
    }
    return list
  }
  const LV = new Set(['var', 'field', 'index'])
  function expr(noGt) {
    const left = ternary(noGt)
    if (is('op') && ['=', '+=', '-=', '*=', '/=', '%=', '^='].includes(peek().v) && LV.has(left.t)) {
      const op = toks[i++].v
      optNl()
      return { t: 'assign', op, target: left, value: expr(noGt) }
    }
    return left
  }
  function ternary(noGt) {
    const c = or(noGt)
    if (!isOp('?')) return c
    i++
    const a = expr(noGt)
    expectOp(':')
    return { t: 'cond', c, a, b: expr(noGt) }
  }
  function or(noGt) {
    let l = and(noGt)
    while (isOp('||')) {
      i++
      optNl()
      l = { t: 'or', l, r: and(noGt) }
    }
    return l
  }
  function and(noGt) {
    let l = inExpr(noGt)
    while (isOp('&&')) {
      i++
      optNl()
      l = { t: 'and', l, r: inExpr(noGt) }
    }
    return l
  }
  function inExpr(noGt) {
    let l = match(noGt)
    while (is('kw', 'in')) {
      i++
      l = { t: 'in', key: l, arr: toks[i++]?.v }
    }
    return l
  }
  function match(noGt) {
    let l = rel(noGt)
    while (isOp('~') || isOp('!~')) {
      const neg = toks[i++].v === '!~'
      l = { t: 'match', neg, l, r: rel(noGt) }
    }
    return l
  }
  function rel(noGt) {
    let l = concat()
    const ops = ['<', '<=', '==', '!=', '>=', ...(noGt ? [] : ['>'])]
    while (is('op') && ops.includes(peek().v)) {
      const op = toks[i++].v
      l = { t: 'cmp', op, l, r: concat() }
    }
    return l
  }
  function startsOperand() {
    const t = peek()
    if (!t) return false
    if (['num', 'str', 're', 'name', 'fn'].includes(t.t)) return true
    return t.t === 'op' && ['$', '(', '++', '--'].includes(t.v)
  }
  function concat() {
    let l = add()
    while (startsOperand()) l = { t: 'concat', l, r: add() }
    return l
  }
  function add() {
    let l = mul()
    while (isOp('+') || isOp('-')) {
      const op = toks[i++].v
      l = { t: 'bin', op, l, r: mul() }
    }
    return l
  }
  function mul() {
    let l = unary()
    while (isOp('*') || isOp('/') || isOp('%')) {
      const op = toks[i++].v
      l = { t: 'bin', op, l, r: unary() }
    }
    return l
  }
  function unary() {
    if (isOp('!')) {
      i++
      return { t: 'not', e: unary() }
    }
    if (isOp('-')) {
      i++
      return { t: 'neg', e: unary() }
    }
    if (isOp('+')) {
      i++
      return { t: 'pos', e: unary() }
    }
    return power()
  }
  function power() {
    const b = postfix()
    if (isOp('^')) {
      i++
      return { t: 'bin', op: '^', l: b, r: unary() }
    }
    return b
  }
  function postfix() {
    if (isOp('++') || isOp('--')) {
      const op = toks[i++].v
      return { t: 'incr', op, target: primary(), pre: true }
    }
    const p = primary()
    if ((isOp('++') || isOp('--')) && LV.has(p.t)) return { t: 'incr', op: toks[i++].v, target: p, pre: false }
    return p
  }
  function primary() {
    const t = toks[i++]
    if (!t) throw fail()
    if (t.t === 'num') return { t: 'num', v: t.v }
    if (t.t === 'str') return { t: 'str', v: t.v }
    if (t.t === 're') return { t: 're', src: t.v }
    if (t.t === 'op' && t.v === '$') return { t: 'field', e: primary() }
    if (t.t === 'op' && t.v === '(') {
      const list = exprList()
      expectOp(')')
      return list.length > 1 ? { t: 'group', e: list[0], list } : { t: 'group', e: list[0] }
    }
    if (t.t === 'op' && t.v === '-') return { t: 'neg', e: primary() }
    if (t.t === 'op' && t.v === '!') return { t: 'not', e: primary() }
    if (t.t === 'fn') {
      expectOp('(')
      const args = isOp(')') ? [] : exprList()
      expectOp(')')
      return { t: 'call', name: t.v, args }
    }
    if (t.t === 'name') {
      if (isOp('[')) {
        i++
        const key = exprList()
        expectOp(']')
        return { t: 'index', name: t.v, key }
      }
      return { t: 'var', name: t.v }
    }
    if (t.t === 'kw' && t.v === 'getline') return { t: 'num', v: 0 }
    i--
    throw fail()
  }

  skipSep()
  while (i < toks.length) {
    if (is('kw', 'BEGIN')) {
      i++
      optNl()
      begin.push(block())
    } else if (is('kw', 'END')) {
      i++
      optNl()
      end.push(block())
    } else if (is('kw', 'function')) {
      i++
      const name = toks[i++]?.v
      expectOp('(')
      const params = []
      while (!isOp(')')) {
        if (i >= toks.length) throw fail()
        params.push(toks[i++].v)
        if (isOp(',')) i++
      }
      i++
      optNl()
      funcs[name] = { params, body: block() }
    } else {
      let pattern = null
      let pattern2 = null
      if (!isOp('{')) {
        pattern = expr()
        if (isOp(',')) {
          i++
          pattern2 = expr()
        }
      }
      items.push({ pattern, pattern2, action: isOp('{') ? block() : null, active: false })
    }
    skipSep()
  }
  return { begin, end, items, funcs }
}

class Next {}
class Exit {
  constructor(code) {
    this.code = code
  }
}
class Brk {}
class Cont {}
class Ret {
  constructor(v) {
    this.v = v
  }
}

const NUMLIKE = /^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?\s*$/
const isNumLike = (v) => typeof v === 'number' || (typeof v === 'string' && NUMLIKE.test(v))
const toNum = (v) => {
  if (typeof v === 'number') return v
  const m = /^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/.exec(v ?? '')
  return m ? Number(m[0]) : 0
}
const toStr = (v) => (typeof v === 'string' ? v : Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(6))))
const truthy = (v) => (typeof v === 'number' ? v !== 0 : isNumLike(v) ? toNum(v) !== 0 : v !== '')

/** Does the program read input at all? (A BEGIN-only program does not.) */
export function awkReadsInput(program) {
  const prog = parse(lex(program))
  return prog.items.length > 0 || prog.end.length > 0
}

/** Runs an awk program over `lines`. Returns { out, code }. */
export function awk(program, lines, { fs, vars = {} } = {}) {
  const prog = parse(lex(program))
  const V = Object.create(null)
  const arrays = Object.create(null)
  Object.assign(V, { FS: fs ?? ' ', OFS: ' ', ORS: '\n', NR: 0, NF: 0, FNR: 0, SUBSEP: '\u001c', RSTART: 0, RLENGTH: -1, FILENAME: '' }, vars)
  const regexCache = new Map()
  const compile = (src) => {
    if (!regexCache.has(src)) regexCache.set(src, safeRegExp(ereToJs(src)))
    return regexCache.get(src)
  }
  let fields = ['']
  let buf = ''
  let steps = 0
  const frames = []
  const tick = () => {
    if (++steps > 2_000_000) throw new Error('program ran too long (sandbox limit)')
  }
  const emit = (s) => {
    buf += s
    if (buf.length > 4 * 1024 * 1024) throw new Error('output too large (sandbox limit)')
  }
  const split = (s, sep = toStr(V.FS)) => {
    if (sep === ' ') return s.trim() ? s.trim().split(/\s+/) : []
    if (sep.length === 1 && sep !== '\\') return s === '' ? [] : s.split(sep)
    return s.split(compile(sep))
  }
  const setRecord = (s) => {
    fields = [s, ...split(s)]
    V.NF = fields.length - 1
  }
  const rebuild = () => {
    fields[0] = fields.slice(1).join(toStr(V.OFS))
  }
  const arr = (name) => {
    const frame = frames[frames.length - 1]
    if (frame && name in frame) {
      if (!(frame[name] instanceof Map)) frame[name] = new Map()
      return frame[name]
    }
    return (arrays[name] ??= new Map())
  }
  const key = (list) => list.map((k) => toStr(evaluate(k))).join(toStr(V.SUBSEP))

  const get = (n) => {
    if (n.t === 'field') {
      const k = Math.trunc(toNum(evaluate(n.e)))
      if (k < 0) throw new Error(`trying to access out of range field ${k}`)
      return fields[k] ?? ''
    }
    if (n.t === 'index') return arr(n.name).get(key(n.key)) ?? ''
    const frame = frames[frames.length - 1]
    if (frame && n.name in frame) return frame[n.name] instanceof Map ? '' : frame[n.name]
    if (n.name === 'length') return fields[0].length
    return n.name in V ? V[n.name] : ''
  }
  const set = (n, v) => {
    if (n.t === 'field') {
      const k = Math.trunc(toNum(evaluate(n.e)))
      if (k > 10000) throw new Error('field index too large')
      if (k === 0) setRecord(toStr(v))
      else {
        while (fields.length <= k) fields.push('')
        fields[k] = toStr(v)
        V.NF = fields.length - 1
        rebuild()
      }
      return v
    }
    if (n.t === 'index') {
      arr(n.name).set(key(n.key), v)
      return v
    }
    const frame = frames[frames.length - 1]
    if (frame && n.name in frame) frame[n.name] = v
    else {
      V[n.name] = v
      if (n.name === 'NF') {
        fields.length = Math.max(1, Math.trunc(toNum(v)) + 1)
        while (fields.length < toNum(v) + 1) fields.push('')
        rebuild()
      }
    }
    return v
  }

  const subst = (args, global) => {
    const re = args[0].t === 're' ? compile(args[0].src) : compile(toStr(evaluate(args[0])))
    const rep = toStr(evaluate(args[1]))
    const target = args[2] ?? { t: 'field', e: { t: 'num', v: 0 } }
    const text = toStr(get(target))
    let count = 0
    const g = new RegExp(re.source, global ? 'g' : '')
    const next = text.replace(g, (m) => {
      count++
      return rep.replace(/\\&|&/g, (x) => (x === '&' ? m : '&'))
    })
    if (count) set(target, next)
    return count
  }

  function call(name, args) {
    const v = (k) => evaluate(args[k])
    switch (name) {
      case 'length':
        if (!args.length) return fields[0].length
        if (args[0].t === 'var' && (arrays[args[0].name] instanceof Map)) return arrays[args[0].name].size
        return toStr(v(0)).length
      case 'substr': {
        const s = toStr(v(0))
        const m = Math.round(toNum(v(1)))
        const n = args[2] ? Math.round(toNum(v(2))) : Infinity
        const start = Math.max(1, m)
        const stop = n === Infinity ? s.length + 1 : m + n
        return s.slice(start - 1, Math.max(start - 1, stop - 1))
      }
      case 'index':
        return toStr(v(0)).indexOf(toStr(v(1))) + 1
      case 'split': {
        const parts = split(toStr(v(0)), args[2] ? (args[2].t === 're' ? args[2].src : toStr(v(2))) : toStr(V.FS))
        const a = arr(args[1].name)
        a.clear()
        parts.forEach((p, k) => a.set(String(k + 1), p))
        return parts.length
      }
      case 'toupper':
        return toStr(v(0)).toUpperCase()
      case 'tolower':
        return toStr(v(0)).toLowerCase()
      case 'sprintf':
        return formatPrintf(toStr(v(0)), args.slice(1).map((a) => toStr(evaluate(a)))).text
      case 'int':
        return Math.trunc(toNum(v(0)))
      case 'sqrt':
        return Math.sqrt(toNum(v(0)))
      case 'exp':
        return Math.exp(toNum(v(0)))
      case 'log':
        return Math.log(toNum(v(0)))
      case 'sin':
        return Math.sin(toNum(v(0)))
      case 'cos':
        return Math.cos(toNum(v(0)))
      case 'atan2':
        return Math.atan2(toNum(v(0)), toNum(v(1)))
      case 'rand':
        return Math.random()
      case 'srand':
        return 0
      case 'sub':
        return subst(args, false)
      case 'gsub':
        return subst(args, true)
      case 'match': {
        const re = args[1].t === 're' ? compile(args[1].src) : compile(toStr(v(1)))
        const m = re.exec(toStr(v(0)))
        V.RSTART = m ? m.index + 1 : 0
        V.RLENGTH = m ? m[0].length : -1
        return V.RSTART
      }
      case 'system':
        throw new Error('system() is disabled in this sandbox')
    }
    const fn = prog.funcs[name]
    if (!fn) throw new Error(`calling undefined function ${name}`)
    if (frames.length > 200) throw new Error('function call nesting too deep')
    const frame = Object.create(null)
    fn.params.forEach((p, k) => {
      const a = args[k]
      if (a?.t === 'var' && arrays[a.name] instanceof Map) frame[p] = arrays[a.name]
      else frame[p] = a ? evaluate(a) : ''
    })
    frames.push(frame)
    try {
      exec(fn.body)
      return ''
    } catch (e) {
      if (e instanceof Ret) return e.v
      throw e
    } finally {
      frames.pop()
    }
  }

  function evaluate(n) {
    tick()
    switch (n.t) {
      case 'num':
      case 'str':
        return n.v
      case 're':
        return compile(n.src).test(fields[0]) ? 1 : 0
      case 'field':
      case 'var':
      case 'index':
        return get(n)
      case 'group':
        return evaluate(n.e)
      case 'assign': {
        const value = evaluate(n.value)
        if (n.op === '=') return set(n.target, value)
        const cur = toNum(get(n.target))
        return set(n.target, arithmetic(n.op[0], cur, toNum(value)))
      }
      case 'cond':
        return truthy(evaluate(n.c)) ? evaluate(n.a) : evaluate(n.b)
      case 'or':
        return truthy(evaluate(n.l)) || truthy(evaluate(n.r)) ? 1 : 0
      case 'and':
        return truthy(evaluate(n.l)) && truthy(evaluate(n.r)) ? 1 : 0
      case 'in':
        return arr(n.arr).has(toStr(evaluate(n.key))) ? 1 : 0
      case 'match': {
        const re = n.r.t === 're' ? compile(n.r.src) : compile(toStr(evaluate(n.r)))
        return re.test(toStr(evaluate(n.l))) !== n.neg ? 1 : 0
      }
      case 'cmp': {
        const a = evaluate(n.l)
        const b = evaluate(n.r)
        const c = isNumLike(a) && isNumLike(b) ? toNum(a) - toNum(b) : toStr(a) < toStr(b) ? -1 : toStr(a) > toStr(b) ? 1 : 0
        return { '<': c < 0, '<=': c <= 0, '==': c === 0, '!=': c !== 0, '>=': c >= 0, '>': c > 0 }[n.op] ? 1 : 0
      }
      case 'concat': {
        const s = toStr(evaluate(n.l)) + toStr(evaluate(n.r))
        if (s.length > 1024 * 1024) throw new Error('string too long (sandbox limit)')
        return s
      }
      case 'bin':
        return arithmetic(n.op, toNum(evaluate(n.l)), toNum(evaluate(n.r)))
      case 'not':
        return truthy(evaluate(n.e)) ? 0 : 1
      case 'neg':
        return -toNum(evaluate(n.e))
      case 'pos':
        return toNum(evaluate(n.e))
      case 'incr': {
        const old = toNum(get(n.target))
        const next = old + (n.op === '++' ? 1 : -1)
        set(n.target, next)
        return n.pre ? next : old
      }
      case 'call':
        return call(n.name, n.args)
    }
    return ''
  }

  function exec(s) {
    tick()
    switch (s.t) {
      case 'block':
        for (const x of s.body) exec(x)
        return
      case 'expr':
        evaluate(s.e)
        return
      case 'print':
        emit((s.args.length ? s.args.map((a) => toStr(evaluate(a))).join(toStr(V.OFS)) : fields[0]) + toStr(V.ORS))
        return
      case 'printf': {
        if (!s.args.length) throw new Error('printf: no format')
        emit(formatPrintf(toStr(evaluate(s.args[0])), s.args.slice(1).map((a) => toStr(evaluate(a)))).text)
        return
      }
      case 'if':
        if (truthy(evaluate(s.cond))) exec(s.then)
        else if (s.otherwise) exec(s.otherwise)
        return
      case 'while':
        while (truthy(evaluate(s.cond))) if (loopBody(s.body)) break
        return
      case 'do':
        do if (loopBody(s.body)) break
        while (truthy(evaluate(s.cond)))
        return
      case 'for':
        for (s.init && evaluate(s.init); !s.cond || truthy(evaluate(s.cond)); s.step && evaluate(s.step)) if (loopBody(s.body)) break
        return
      case 'forin':
        for (const k of [...arr(s.arr).keys()]) {
          set({ t: 'var', name: s.v }, k)
          if (loopBody(s.body)) break
        }
        return
      case 'next':
        throw new Next()
      case 'break':
        throw new Brk()
      case 'continue':
        throw new Cont()
      case 'exit':
        throw new Exit(s.e ? Math.trunc(toNum(evaluate(s.e))) : 0)
      case 'return':
        throw new Ret(s.e ? evaluate(s.e) : '')
      case 'delete':
        if (s.key) arr(s.name).delete(key(s.key))
        else arr(s.name).clear()
        return
    }
  }

  function loopBody(body) {
    try {
      exec(body)
    } catch (e) {
      if (e instanceof Brk) return true
      if (e instanceof Cont) return false
      throw e
    }
    return false
  }

  let code = 0
  let exited = false
  try {
    for (const b of prog.begin) exec(b)
  } catch (e) {
    if (!(e instanceof Exit)) throw e
    code = e.code
    exited = true
  }
  if (!exited && (prog.items.length || prog.end.length)) {
    try {
      for (const line of lines) {
        V.NR = toNum(V.NR) + 1
        V.FNR = V.NR
        setRecord(line)
        try {
          for (const item of prog.items) {
            let hit
            if (!item.pattern) hit = true
            else if (item.pattern2) {
              if (item.active) {
                hit = true
                if (truthy(evaluate(item.pattern2))) item.active = false
              } else if (truthy(evaluate(item.pattern))) {
                hit = true
                item.active = !truthy(evaluate(item.pattern2))
              } else hit = false
            } else hit = truthy(evaluate(item.pattern))
            if (!hit) continue
            if (item.action) exec(item.action)
            else emit(fields[0] + toStr(V.ORS))
          }
        } catch (e) {
          if (!(e instanceof Next)) throw e
        }
      }
    } catch (e) {
      if (!(e instanceof Exit)) throw e
      code = e.code
    }
  }
  try {
    for (const b of prog.end) exec(b)
  } catch (e) {
    if (!(e instanceof Exit)) throw e
    code = e.code
  }
  const out = buf === '' ? [] : buf.replace(/\n$/, '').split('\n')
  return { out, code }
}

function arithmetic(op, a, b) {
  switch (op) {
    case '+':
      return a + b
    case '-':
      return a - b
    case '*':
      return a * b
    case '/':
      if (b === 0) throw new Error('division by zero')
      return a / b
    case '%':
      if (b === 0) throw new Error('division by zero in %')
      return a % b
    case '^':
      return a ** b
  }
  return 0
}
