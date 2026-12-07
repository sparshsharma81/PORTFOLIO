// Control flow inside the shell, thrown and caught like signals.

/** The line needs more input (an open quote, `do` without `done`…): show the > prompt. */
export class Incomplete extends Error {}
export class SyntaxErr extends Error {}
/** Ctrl+C, kill, or the machine going down. */
export class Interrupt extends Error {}
export class ExitSignal extends Error {
  constructor(code) {
    super('exit')
    this.code = code
  }
}
export class ReturnSignal extends Error {
  constructor(code) {
    super('return')
    this.code = code
  }
}
export class LoopSignal extends Error {
  constructor(kind, n) {
    super(kind)
    this.kind = kind
    this.n = n
  }
}
/** A sandbox resource limit was hit. */
export class LimitError extends Error {}
/** A bad ${...} or arithmetic error: the command fails, the line goes on. */
export class ExpandError extends Error {}

const CONTROL = [Interrupt, ExitSignal, ReturnSignal, LoopSignal, LimitError]
export const isControl = (e) => CONTROL.some((C) => e instanceof C)
