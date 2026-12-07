// The terminal's controller: output buffering, the prompt, keyboard reads
// (passwords, cat), and what happens when the VM reboots, halts, panics or
// is restored. A plain object; the React component only renders its state.

import {
  promptInfo,
  rebootMachine,
  resetMachine,
  runLine,
  startSession,
  takeNotices,
} from './shell.jsx'
import { SANDBOX_PASSWORD, accounts, bootProblem, getNode, readText } from './fs.js'
import { stopAll } from './machine.js'
import { checkPassword } from './system.jsx'
import { quipFor } from './quips.js'
import { C, M, R } from './spans.jsx'

const MAX_LINES = 1500
const CLEAR = Symbol('clear')

const stamp = (vm) => `[${((Date.now() - vm.bootedAt) / 1000).toFixed(6).padStart(12)}]`

/**
 * Drives one terminal: output, the prompt, keyboard reads (passwords, cat),
 * and what happens when the VM reboots, halts, panics or is restored. Plain
 * object, created once; React only renders what it reports through `ui`.
 */
export function createController(sh, ui) {
  const c = {
    commands: null,
    reduceMotion: false,
    mounted: false,
    generation: 0,
    epoch: 0,
    pending: [],
    flushTimer: null,
    nextId: 0,
    job: null,
    ask: null,
    cont: null,
    busy: false,
    mode: 'intro',
    typeahead: [],
    crashes: [],
    historyIndex: 0,
  }

  // ---------- output ----------
  c.flush = () => {
    c.flushTimer = null
    const ops = c.pending
    c.pending = []
    ui.setLines((prev) => {
      let next = prev
      for (const op of ops) next = op === CLEAR ? [] : next.concat(op)
      return next.length > MAX_LINES ? next.slice(-MAX_LINES) : next
    })
  }
  c.schedule = () => {
    if (!c.flushTimer) c.flushTimer = setTimeout(c.flush, 16)
  }
  c.push = (items) => {
    c.pending.push(items.map((item) => ({ ...item, id: c.nextId++ })))
    c.schedule()
  }
  c.print = (contents) => c.push(contents.map((content) => ({ content })))
  c.clear = () => {
    c.pending.push(CLEAR)
    c.schedule()
  }
  c.sleep = (ms) => new Promise((resolve) => setTimeout(resolve, c.reduceMotion ? 0 : ms))
  c.setMode = (mode) => {
    c.mode = mode
    ui.setMode(mode)
  }
  c.refreshPrompt = () => ui.setInfo(promptInfo(sh))

  // ---------- running commentary ----------
  c.misses = 0
  c.laterQuip = null
  c.lastLine = ''
  c.snapshot = () => ({ user: sh.user, broken: !!bootProblem(sh.vm), corrupt: sh.vm.corrupt })
  /** Prints a comment like a code comment, with `backticks` as highlighted commands. */
  c.quip = (text) => {
    const parts = text.split('`').map((part, k) => (k % 2 ? <C key={k}>{part}</C> : part))
    c.print([<span className="quip">// {parts}</span>])
  }
  c.sayLater = () => {
    if (c.laterQuip) c.quip(c.laterQuip)
    c.laterQuip = null
  }

  // ---------- keyboard reads (sudo's password, cat, read…) ----------
  c.read = (label, { mask = false } = {}) =>
    new Promise((resolve) => {
      c.ask = { resolve, label, mask }
      ui.setAsk({ label, mask })
      ui.setValue('')
    })
  c.answer = (text) => {
    const a = c.ask
    if (!a) return
    c.ask = null
    ui.setAsk(null)
    a.resolve(text)
  }
  c.tty = {
    print: (lines) => c.print(lines),
    clear: () => c.clear(),
    readLine: (label, opts) => c.read(label, opts),
    // Something happened in the background (a fork bomb, a scheduled shutdown…).
    notify: () => {
      if (!c.busy && c.mode === 'prompt') c.idleEffect()
    },
  }
  c.attach = () => {
    sh.vm.tty = c.tty
  }

  // ---------- running commands ----------
  c.takePending = () => {
    const e = sh.vm.pendingEffect
    sh.vm.pendingEffect = null
    return e
  }

  c.execute = async (raw, { echo = raw } = {}) => {
    const epoch = c.epoch
    c.push([{ prompt: { ...promptInfo(sh), cont: c.cont !== null }, text: echo }])
    const full = c.cont !== null ? `${c.cont}\n${raw}` : raw
    c.busy = true
    c.setMode('busy')
    const job = { kind: 'fg', aborted: false }
    c.job = job
    const before = c.snapshot()
    sh.vm.events = []
    let res = {}
    try {
      res = await runLine(full, sh, c.commands, job)
    } catch (e) {
      console.error(e)
      c.print([<R key="e">bash: internal error: {String(e?.message ?? e)}</R>])
    }
    if (epoch !== c.epoch) return
    c.job = null
    c.cont = res.incomplete ? res.line : null
    ui.setCont(!!res.incomplete)
    const notes = takeNotices(sh)
    if (notes.length) c.print(notes)
    c.historyIndex = sh.history.length
    const effect = res.effect ?? c.takePending()
    const events = sh.vm.events
    c.misses = events.some((e) => e.startsWith('not-found:')) ? c.misses + 1 : 0
    if (!res.incomplete) c.lastLine = full
    const quip = res.incomplete ? null : quipFor({ line: full, code: sh.lastCode, effect, events, before, after: c.snapshot(), misses: c.misses })
    if (quip && c.misses >= 3) c.misses = 0
    // Crashes and reboots get their comment once the machine is back.
    if (effect) c.laterQuip = quip
    else if (quip) c.quip(quip)
    // Once per VM: say how to get out of a machine the visitor just wrecked.
    if (!effect && !sh.vm.brokenNoticed && bootProblem(sh.vm)) {
      sh.vm.brokenNoticed = true
      c.print([
        <M key="b">
          [sandbox] you just broke this VM the way it would break a real one. builtins (cd, echo, pwd, type) still work; most programs won&apos;t, and it
          won&apos;t boot again. type <C>restore</C> or press reset vm to roll everything back.
        </M>,
      ])
    }
    if (effect) await c.effect(effect)
    if (epoch !== c.epoch) return
    c.busy = false
    c.refreshPrompt()
    if (c.mode === 'busy') c.setMode('prompt')
    const next = c.typeahead.shift()
    if (next !== undefined && c.mode === 'prompt') c.execute(next)
  }

  c.idleEffect = async () => {
    const effect = c.takePending()
    if (!effect) return
    const epoch = c.epoch
    c.busy = true
    c.setMode('busy')
    // Raised by a background job (a fork bomb, say): blame the last command.
    const now = c.snapshot()
    c.laterQuip = quipFor({ line: c.lastLine, code: 0, effect, events: [], before: now, after: now, misses: 0 })
    await c.effect(effect)
    if (epoch !== c.epoch) return
    c.busy = false
    c.refreshPrompt()
    if (c.mode === 'busy') c.setMode('prompt')
  }

  // Types a command character by character, then runs it (intro and chips).
  c.typeOut = async (text, speed, alive) => {
    for (let i = 1; i <= text.length; i++) {
      if (!alive()) return
      ui.setTyping(text.slice(0, i))
      await c.sleep(speed + Math.random() * speed * 0.8)
    }
    await c.sleep(160)
    if (!alive()) return
    ui.setTyping(null)
    await c.execute(text)
  }

  c.chip = async (text) => {
    if (c.busy || c.mode !== 'prompt' || c.ask) return
    c.busy = true
    c.setMode('busy')
    const epoch = c.epoch
    await c.typeOut(text, 30, () => c.mounted && epoch === c.epoch)
  }

  // ---------- keys ----------
  c.enter = (value) => {
    if (c.ask) {
      c.print([
        <>
          {c.ask.label}
          {c.ask.mask ? '' : value}
        </>,
      ])
      c.answer(value)
    } else if (c.busy) c.typeahead.push(value)
    else if (c.mode === 'prompt') c.execute(value)
  }

  c.interrupt = (value) => {
    if (c.ask) {
      c.print([
        <>
          {c.ask.label}
          {c.ask.mask ? '' : value}^C
        </>,
      ])
      if (c.job) c.job.aborted = true
      c.answer(null)
    } else if (c.busy && c.job) {
      c.job.aborted = true
      c.typeahead = []
      c.print(['^C'])
    } else if (c.mode === 'prompt') {
      c.push([{ prompt: { ...promptInfo(sh), cont: c.cont !== null }, text: `${value}^C` }])
      c.cont = null
      ui.setCont(false)
      sh.lastCode = 130
      c.historyIndex = sh.history.length
    }
  }

  c.eof = (value) => {
    if (c.ask) {
      if (value) return
      if (c.ask.label.trim() && !c.ask.mask) c.print([c.ask.label])
      c.answer(null)
    } else if (c.mode === 'prompt' && !value && c.cont === null) c.execute('exit', { echo: '' })
  }

  // ---------- the machine's life cycle ----------
  c.shutdownLines = async (kind) => {
    const svc = (name, desc) => [
      <>
        [ <span className="ok">OK</span> ] Stopped {name} - {desc}.
      </>,
    ]
    const steps = [
      ...svc('nginx.service', 'A high performance web server'),
      ...svc('ssh.service', 'OpenBSD Secure Shell server'),
      <>
        [<R>FAILED</R>] Failed to stop curiosity.service - Endless Curiosity Daemon.
      </>,
      ...svc('cron.service', 'Regular background program processing daemon'),
      <>
        [ <span className="ok">OK</span> ] Reached target shutdown.target - System Shutdown.
      </>,
      `${stamp(sh.vm)} ${kind === 'reboot' ? 'reboot: Restarting system' : 'reboot: Power down'}`,
    ]
    c.print(['', <M key="b">Broadcast message from root@{sh.vm.hostname} on pts/0:</M>, `The system will ${kind === 'reboot' ? 'reboot' : 'power off'} now!`, ''])
    for (const line of steps) {
      await c.sleep(140)
      c.print([line])
    }
    await c.sleep(500)
  }

  c.effect = async (effect) => {
    const epoch = c.epoch
    c.job = null
    if (c.ask) c.answer(null)
    switch (effect.type) {
      case 'restore':
        return c.restore()
      case 'logout':
        c.print(effect.reason === 'killed' ? ['', 'Connection to portfolio closed.'] : ['logout'])
        await c.sleep(400)
        if (epoch === c.epoch) return c.login()
        return
      case 'panic': {
        const t = stamp(sh.vm)
        c.print(
          [
            `${t} sysrq: Trigger a crash`,
            `${t} Kernel panic - not syncing: sysrq triggered crash`,
            `${t} CPU: 2 PID: ${sh.pid} Comm: bash Not tainted 6.8.0-portfolio #19`,
            `${t} Call Trace:`,
            `${t}  <TASK>`,
            `${t}  dump_stack_lvl+0x48/0x70`,
            `${t}  panic+0x34f/0x380`,
            `${t}  sysrq_handle_crash+0x1a/0x20`,
            `${t}  write_sysrq_trigger+0x2b/0x40`,
            `${t} ---[ end Kernel panic - not syncing: sysrq triggered crash ]---`,
          ].map((l, k) => <R key={k}>{l}</R>),
        )
        await c.sleep(2600)
        return c.crash(epoch)
      }
      case 'forkbomb': {
        for (let k = 0; k < 7; k++) {
          await c.sleep(110)
          c.print(['bash: fork: retry: Resource temporarily unavailable'])
        }
        c.print(['bash: fork: Resource temporarily unavailable', 'bash: fork: Resource temporarily unavailable'])
        await c.sleep(500)
        c.print([
          <R key="o">{stamp(sh.vm)} Out of memory: Killed process 1042 (bash) total-vm:1489320kB, anon-rss:1302112kB</R>,
          <R key="w">{stamp(sh.vm)} watchdog: BUG: soft lockup - CPU#0 stuck for 22s! [bash:31337]</R>,
        ])
        await c.sleep(1800)
        c.print(['', <M key="s">[sandbox] the VM stopped responding: that is what a fork bomb does. power-cycling it…</M>])
        await c.sleep(1400)
        return c.crash(epoch)
      }
      case 'killall':
        c.print(['', 'Connection to portfolio closed by remote host.', <M key="s">[sandbox] every process is gone, including the ones that keep the machine usable. power-cycling…</M>])
        await c.sleep(1600)
        return c.crash(epoch)
      case 'reboot':
        if (!effect.hard) await c.shutdownLines('reboot')
        if (epoch === c.epoch) return c.boot()
        return
      case 'halt':
        if (!effect.hard) await c.shutdownLines('halt')
        if (epoch !== c.epoch) return
        stopAll(sh.vm)
        c.busy = false
        c.clear()
        c.setMode('off')
        return
    }
  }

  // A crash reboots. Three in a row and the sandbox steps in.
  c.crash = async (epoch) => {
    if (epoch !== c.epoch) return
    const now = Date.now()
    c.crashes = [...c.crashes.filter((t) => now - t < 90000), now]
    if (c.crashes.length >= 3) {
      c.crashes = []
      c.print(['', <M key="s">[sandbox] three crashes in a row: something on this disk keeps taking the machine down. restoring a fresh image…</M>])
      await c.sleep(1200)
      return c.restore()
    }
    return c.boot()
  }

  /** Boots the disk as it is now. An unbootable disk is replaced with a fresh image. */
  c.boot = async () => {
    const epoch = c.epoch
    c.busy = true
    c.setMode('busy')
    rebootMachine(sh)
    c.attach()
    c.clear()
    await c.sleep(300)
    const problem = bootProblem(sh.vm)
    const t = (s) => `[${s.toFixed(6).padStart(12)}]`
    const lines = []
    if (problem === 'disk' || problem === 'kernel') {
      lines.push('GRUB loading.', problem === 'disk' ? 'error: unknown filesystem.' : "error: file `/boot/vmlinuz-6.8.0-portfolio' not found.", 'Entering rescue mode...', 'grub rescue> ')
    } else {
      lines.push(
        `${t(0)} Linux version 6.8.0-portfolio (gcc 13.2.0) #19 SMP PREEMPT_DYNAMIC`,
        `${t(0)} Command line: BOOT_IMAGE=/boot/vmlinuz-6.8.0-portfolio root=/dev/sda1 ro quiet splash`,
        `${t(0.41)} EXT4-fs (sda1): mounted filesystem with ordered data mode.`,
      )
      if (problem === 'libc') lines.push(`${t(1.2)} /sbin/init: error while loading shared libraries: libc.so.6: cannot open shared object file`, `${t(1.21)} Kernel panic - not syncing: Attempted to kill init! exitcode=0x00007f00`)
      else if (problem) lines.push(`${t(1.2)} Kernel panic - not syncing: No working init found.  Try passing init= option to kernel.`)
    }
    for (const l of lines) {
      if (epoch !== c.epoch) return
      c.print([problem ? <R key="l">{l}</R> : l])
      await c.sleep(160)
    }
    if (problem) {
      await c.sleep(1600)
      c.print(['', <M key="s">[sandbox] this disk will never boot again (that is what you did to it). restoring a fresh PortfolioOS image…</M>])
      await c.sleep(1800)
      if (epoch === c.epoch) return c.restore()
      return
    }
    const ok = (unit, desc) => (
      <>
        [ <span className="ok">OK</span> ] Started {unit} - {desc}.
      </>
    )
    const started = [ok('systemd-journald.service', 'Journal Service'), ok('cron.service', 'Regular background program processing daemon')]
    if (sh.vm.procs.some((p) => p.service === 'ssh')) started.push(ok('ssh.service', 'OpenBSD Secure Shell server'))
    if (sh.vm.procs.some((p) => p.service === 'nginx')) started.push(ok('nginx.service', 'A high performance web server'))
    started.push(ok('curiosity.service', 'Endless Curiosity Daemon'))
    for (const l of started) {
      if (epoch !== c.epoch) return
      c.print([l])
      await c.sleep(120)
    }
    await c.sleep(300)
    if (epoch !== c.epoch) return
    c.clear()
    c.print([`PortfolioOS 1.0 ${sh.vm.hostname} tty1`, ''])
    return c.login()
  }

  /** The login prompt, after a reboot or a logout. */
  c.login = async () => {
    const epoch = c.epoch
    c.busy = true
    c.setMode('login')
    let quick = 0
    c.print([<M key="h">(sandbox: log in as sparsh, password {SANDBOX_PASSWORD}. or type restore to start over.)</M>])
    for (;;) {
      ui.setInfo({ login: true, host: sh.vm.hostname })
      const user = await c.read(`${sh.vm.hostname} login: `)
      if (epoch !== c.epoch) return
      if (user == null || !user.trim()) continue
      if (user.trim() === 'restore') return c.restore()
      const pw = await c.read('Password: ', { mask: true })
      if (epoch !== c.epoch) return
      const entry = accounts(sh).users[user.trim()]
      await c.sleep(400)
      if (!entry || pw == null || !checkPassword(sh, user.trim(), pw)) {
        await c.sleep(900)
        c.print(['', 'Login incorrect'])
        continue
      }
      if (/nologin|false$/.test(entry.shell)) {
        c.print(['This account is currently not available.'])
        continue
      }
      const motd = getNode(sh.fs, ['etc', 'motd'])
      c.print([...(motd?.type === 'file' ? readText(motd, sh).replace(/\n$/, '').split('\n') : []), '', `Last login: ${new Date().toString().slice(0, 24)} on tty1`])
      const job = { kind: 'fg', aborted: false }
      c.job = job
      const res = await startSession(sh, c.commands, job, user.trim())
      c.job = null
      if (epoch !== c.epoch) return
      if (res.effect?.type === 'logout') {
        c.print(['logout', ''])
        if (++quick >= 2) c.print([<M key="q">[sandbox] something in ~/.bashrc logs you straight out. type restore at the login prompt to roll back.</M>, ''])
        continue
      }
      if (res.effect) return c.effect(res.effect)
      break
    }
    c.cont = null
    ui.setCont(false)
    c.historyIndex = sh.history.length
    c.sayLater()
    c.busy = false
    c.refreshPrompt()
    c.setMode('prompt')
  }

  /** Throws the VM away and boots a fresh copy, straight to a logged-in shell. */
  c.restore = async () => {
    const epoch = ++c.epoch
    if (c.job) c.job.aborted = true
    c.job = null
    if (c.ask) c.answer(null)
    c.typeahead = []
    c.cont = null
    ui.setCont(false)
    c.busy = true
    c.setMode('busy')
    resetMachine(sh)
    c.attach()
    c.clear()
    c.print([<M key="r">[sandbox] restoring a fresh PortfolioOS image…</M>])
    await c.sleep(500)
    const job = { kind: 'fg', aborted: false }
    c.job = job
    await startSession(sh, c.commands, job)
    c.job = null
    if (epoch !== c.epoch) return
    c.print([
      <M key="d">[sandbox] done. everything you changed or broke is gone; the VM is as good as new.</M>,
      '',
      ...readText(getNode(sh.fs, ['etc', 'motd']), sh).replace(/\n$/, '').split('\n'),
      '',
    ])
    c.sayLater()
    c.historyIndex = sh.history.length
    c.busy = false
    c.refreshPrompt()
    c.setMode('prompt')
  }

  c.powerOn = () => {
    if (c.mode !== 'off') return
    c.epoch++
    c.boot()
  }

  /** The first visit: type whoami and projects, then hand over. */
  c.intro = async () => {
    const generation = ++c.generation
    const alive = () => c.mounted && generation === c.generation
    c.attach()
    c.mode = 'intro'
    ui.setLines([])
    ui.setTyping(null)
    c.print([<M key="l">Last login: {new Date().toDateString()} on ttys001</M>])
    await startSession(sh, c.commands, { kind: 'fg', aborted: false })
    c.refreshPrompt()
    await c.sleep(450)
    if (!alive()) return
    await c.typeOut('whoami', 60, alive)
    await c.sleep(550)
    if (!alive()) return
    await c.typeOut('projects', 60, alive)
    if (!alive()) return
    c.print([
      '',
      <M key="t">your turn: type a command or tap one below</M>,
      <>
        <M>this is a real Linux shell in a throwaway VM: try anything, even</M> <C>sudo rm -rf --no-preserve-root /</C>
        <M> (password {SANDBOX_PASSWORD}).</M> <C>restore</C> <M>undoes it all.</M>
      </>,
    ])
    c.busy = false
    c.historyIndex = sh.history.length
    c.refreshPrompt()
    c.setMode('prompt')
  }

  return c
}

