// Shell arithmetic, as in $(( )) and (( )): integers, C operators, variables
// and assignment. A small recursive-descent parser; user input is never
// handed to eval or Function.

const OPS = [
  '<<=', '>>=', '**', '++', '--', '<=', '>=', '==', '!=', '&&', '||', '<<', '>>',
  '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=',
  '=', '+', '-', '*', '/', '%', '<', '>', '!', '~', '&', '|', '^', '?', ':', '(', ')', ',',
]

function tokenize(src) {
  const toks = []
  let i = 0
  while (i < src.length) {
    const c = src[i]
    if (/\s/.test(c)) {
      i++
      continue
    }
    const num = /^(0[xX][0-9a-fA-F]+|\d+#[0-9a-zA-Z@_]+|\d+)/.exec(src.slice(i))
    if (num) {
      toks.push({ t: 'num', v: parseNumber(num[0]) })
      i += num[0].length
      continue
    }
    const id = /^[A-Za-z_]\w*/.exec(src.slice(i))
    if (id) {
      toks.push({ t: 'id', v: id[0] })
      i += id[0].length
      continue
    }
    const op = OPS.find((o) => src.startsWith(o, i))
    if (!op) throw new Error(`syntax error: invalid arithmetic operator (error token is "${src.slice(i)}")`)
    toks.push({ t: 'op', v: op })
    i += op.length
  }
  return toks
}

function parseNumber(text) {
  if (/^0[xX]/.test(text)) return parseInt(text.slice(2), 16)
  const based = /^(\d+)#(.+)$/.exec(text)
  if (based) {
    const base = Number(based[1])
    if (base < 2 || base > 36) throw new Error(`invalid arithmetic base (error token is "${text}")`)
    return parseInt(based[2], base)
  }
  if (text.length > 1 && text.startsWith('0')) return parseInt(text, 8)
  return Number(text)
}

const int = (n) => (Number.isFinite(n) ? Math.trunc(n) : 0)

/**
 * Evaluates an arithmetic expression. `vars` reads and writes shell
 * variables: { get(name) -> string | undefined, set(name, value) }.
 */
export function arithEval(src, vars) {
  const toks = tokenize(src)
  if (!toks.length) return 0
  let i = 0
  const peek = () => toks[i]
  const isOp = (...vs) => peek()?.t === 'op' && vs.includes(peek().v)
  const take = () => toks[i++]
  const expectOp = (v) => {
    if (!isOp(v)) throw new Error(`syntax error in expression (error token is "${peek()?.v ?? ''}")`)
    i++
  }

  const read = (name) => {
    const raw = vars.get(name)
    if (raw === undefined || raw === '') return 0
    const n = Number(raw.trim())
    if (Number.isFinite(n)) return int(n)
    try {
      return /^[\w\s+\-*/%()]+$/.test(raw) && raw.length < 200 ? arithEval(raw, { get: () => undefined, set() {} }) : 0
    } catch {
      return 0
    }
  }
  const write = (name, value) => {
    vars.set(name, String(int(value)))
    return int(value)
  }

  // Each level returns a thunk-free value; assignment needs the name, so
  // primaries return { v, name } and callers unwrap with val().
  const val = (r) => (typeof r === 'number' ? r : r.v)

  function comma() {
    let v = assign()
    while (isOp(',')) {
      take()
      v = assign()
    }
    return val(v)
  }

  function assign() {
    const start = i
    if (peek()?.t === 'id' && toks[i + 1]?.t === 'op' && /^([-+*/%&|^]|<<|>>)?=$/.test(toks[i + 1].v) && toks[i + 1].v !== '==') {
      const name = take().v
      const op = take().v
      const rhs = val(assign())
      if (op === '=') return write(name, rhs)
      return write(name, binary(op.slice(0, -1), read(name), rhs))
    }
    i = start
    return ternary()
  }

  function ternary() {
    const cond = val(level(0))
    if (!isOp('?')) return cond
    take()
    const a = val(assign())
    expectOp(':')
    const b = val(assign())
    return cond ? a : b
  }

  const LEVELS = [['||'], ['&&'], ['|'], ['^'], ['&'], ['==', '!='], ['<', '>', '<=', '>='], ['<<', '>>'], ['+', '-'], ['*', '/', '%']]

  function level(n) {
    if (n === LEVELS.length) return power()
    let left = val(level(n + 1))
    while (isOp(...LEVELS[n])) {
      const op = take().v
      if (op === '&&' && !left) {
        level(n + 1)
        left = 0
        continue
      }
      if (op === '||' && left) {
        level(n + 1)
        left = 1
        continue
      }
      left = binary(op, left, val(level(n + 1)))
    }
    return left
  }

  function power() {
    const base = val(unary())
    if (isOp('**')) {
      take()
      const exp = val(power())
      if (exp < 0) throw new Error('exponent less than 0 (error token is "' + exp + '")')
      return int(base ** exp)
    }
    return base
  }

  function unary() {
    if (isOp('!')) return take() && (val(unary()) ? 0 : 1)
    if (isOp('~')) return take() && ~val(unary())
    if (isOp('-')) return take() && -val(unary())
    if (isOp('+')) return take() && val(unary())
    if (isOp('++', '--')) {
      const op = take().v
      const t = take()
      if (t?.t !== 'id') throw new Error('syntax error: operand expected')
      return write(t.v, read(t.v) + (op === '++' ? 1 : -1))
    }
    return postfix()
  }

  function postfix() {
    const t = peek()
    if (t?.t === 'id') {
      take()
      if (isOp('++', '--')) {
        const op = take().v
        const old = read(t.v)
        write(t.v, old + (op === '++' ? 1 : -1))
        return old
      }
      return { v: read(t.v), name: t.v }
    }
    return primary()
  }

  function primary() {
    const t = take()
    if (!t) throw new Error('syntax error: operand expected (error token is "")')
    if (t.t === 'num') return t.v
    if (t.t === 'op' && t.v === '(') {
      const v = comma()
      expectOp(')')
      return v
    }
    throw new Error(`syntax error: operand expected (error token is "${t.v}")`)
  }

  const result = comma()
  if (i < toks.length) throw new Error(`syntax error in expression (error token is "${toks[i].v}")`)
  return int(result)
}

function binary(op, a, b) {
  switch (op) {
    case '+': return int(a + b)
    case '-': return int(a - b)
    case '*': return int(a * b)
    case '/':
      if (b === 0) throw new Error('division by 0 (error token is "0")')
      return int(a / b)
    case '%':
      if (b === 0) throw new Error('division by 0 (error token is "0")')
      return int(a % b)
    case '<<': return a << b
    case '>>': return a >> b
    case '&': return a & b
    case '|': return a | b
    case '^': return a ^ b
    case '<': return a < b ? 1 : 0
    case '>': return a > b ? 1 : 0
    case '<=': return a <= b ? 1 : 0
    case '>=': return a >= b ? 1 : 0
    case '==': return a === b ? 1 : 0
    case '!=': return a !== b ? 1 : 0
    case '&&': return a && b ? 1 : 0
    case '||': return a || b ? 1 : 0
    default: throw new Error(`syntax error: invalid arithmetic operator (error token is "${op}")`)
  }
}
