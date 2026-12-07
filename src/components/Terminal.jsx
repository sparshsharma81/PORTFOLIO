import { Component, useEffect, useMemo, useRef, useState } from 'react'
import { usePortfolio } from '../context/portfolio.js'
import { createCommands } from './terminal/commands.jsx'
import { createController } from './terminal/controller.jsx'
import { complete, createShell, promptInfo } from './terminal/shell.jsx'
import { stopAll } from './terminal/machine.js'
import { Ansi, Prompt } from './terminal/spans.jsx'
import TitleBar from './TitleBar.jsx'
import './Terminal.css'

const CHIPS = ['help', 'ls -la', 'activity', 'neofetch', 'resume', 'sudo hire sparsh']

function TerminalApp() {
  const actions = usePortfolio()
  const commands = useMemo(() => createCommands(actions), [actions])

  const [sh] = useState(createShell)
  const [lines, setLines] = useState([])
  const [mode, setMode] = useState('intro')
  const [ask, setAsk] = useState(null)
  const [info, setInfo] = useState(() => promptInfo(sh))
  const [typing, setTyping] = useState(null)
  const [value, setValue] = useState('')
  const [cont, setCont] = useState(false)
  const [c] = useState(() => createController(sh, { setLines, setMode, setAsk, setInfo, setTyping, setValue, setCont }))

  const bodyRef = useRef(null)
  const inputRef = useRef(null)
  const focused = useRef(false)

  useEffect(() => {
    c.commands = commands
    c.reduceMotion = actions.reduceMotion
  }, [c, commands, actions.reduceMotion])

  useEffect(() => {
    c.mounted = true
    c.commands = commands
    c.intro()
    return () => {
      c.mounted = false
      c.epoch++
      if (c.job) c.job.aborted = true
      if (c.ask) c.answer(null)
      stopAll(sh.vm)
    }
    // The intro runs once per mount; commands are read from the controller.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c, sh])

  // Keep the newest output in view, and the keyboard in the input once the visitor is typing.
  useEffect(() => {
    const body = bodyRef.current
    if (body) body.scrollTop = body.scrollHeight
    if (focused.current && (mode === 'prompt' || mode === 'busy' || mode === 'login')) inputRef.current?.focus({ preventScroll: true })
  }, [lines, typing, mode, ask])

  const interactive = mode === 'prompt' || mode === 'busy' || mode === 'login'

  const onKeyDown = (e) => {
    const k = e.key.toLowerCase()
    if (e.ctrlKey && k === 'c') {
      // Copying selected text still works.
      if (window.getSelection()?.toString()) return
      e.preventDefault()
      c.interrupt(value)
      setValue('')
      return
    }
    if (e.ctrlKey && k === 'd') {
      e.preventDefault()
      c.eof(value)
      return
    }
    if (e.ctrlKey && k === 'l') {
      e.preventDefault()
      c.clear()
      return
    }
    if (e.ctrlKey && k === 'u') {
      e.preventDefault()
      setValue('')
      return
    }
    if (e.ctrlKey && k === 'w') {
      e.preventDefault()
      setValue((v) => v.replace(/\S+\s*$/, ''))
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      const input = value
      setValue('')
      c.enter(input)
      return
    }
    if (c.ask || mode !== 'prompt') return
    const history = sh.history
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (c.historyIndex > 0) {
        c.historyIndex -= 1
        setValue(history[c.historyIndex])
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      c.historyIndex = Math.min(history.length, c.historyIndex + 1)
      setValue(history[c.historyIndex] ?? '')
    } else if (e.key === 'Tab') {
      e.preventDefault()
      const result = complete(value, sh)
      if (result.options) c.push([{ prompt: { ...promptInfo(sh), cont: c.cont !== null }, text: value }, { content: result.options.join('  ') }])
      setValue(result.value)
    }
  }

  const focusInput = (e) => {
    if (mode === 'off') {
      c.powerOn()
      return
    }
    if (interactive && !e.target.closest('a, button') && !window.getSelection()?.toString()) inputRef.current?.focus({ preventScroll: true })
  }

  const onBodyKey = (e) => {
    if (mode === 'off' && !e.metaKey && !e.ctrlKey && e.key !== 'Tab') {
      e.preventDefault()
      c.powerOn()
    }
  }

  const title = info.login ? `${info.host} login` : `${info.user ?? 'sparsh'}@${info.host ?? 'portfolio'}: ${info.path}`
  const promptView = (p) => (p.cont ? <span className="p">&gt;</span> : <Prompt {...p} />)
  const waiting = mode === 'busy' || mode === 'login' || !!ask

  return (
    <div>
      <div className="term" role="region" aria-label="Interactive terminal">
        <TitleBar title={title} colored>
          <span className="term-badge" title="Everything runs in a throwaway VM inside this page">
            sandbox
          </span>
          <button type="button" className="term-reset" onClick={() => c.restore()} disabled={mode === 'intro'} title="Throw the VM away and boot a fresh copy">
            reset vm
          </button>
        </TitleBar>
        <div className={`term-body${mode === 'off' ? ' term-off' : ''}`} ref={bodyRef} onClick={focusInput} onKeyDown={onBodyKey} tabIndex={mode === 'off' ? 0 : -1}>
          <div aria-live={waiting ? 'off' : 'polite'}>
            {lines.map((line) => (
              <div className="ln" key={line.id}>
                {line.prompt ? (
                  <>
                    {promptView(line.prompt)} <span className="o">{line.text}</span>
                  </>
                ) : typeof line.content === 'string' ? (
                  <Ansi text={line.content} />
                ) : (
                  line.content
                )}
              </div>
            ))}
          </div>
          {typing !== null && (
            <div className="ln">
              <Prompt {...info} /> <span className="o">{typing}</span>
              <span className="cursor" />
            </div>
          )}
          {mode === 'off' && (
            <button type="button" className="power" onClick={() => c.powerOn()}>
              <span aria-hidden="true">⏻</span> System halted. Press any key or click to power on.
            </button>
          )}
          {interactive && typing === null && (
            <div className="input-row">
              {ask ? ask.label.trimEnd() && <span className="o">{ask.label.trimEnd()}</span> : mode === 'prompt' && (cont ? <span className="p">&gt;</span> : <Prompt {...info} />)}
              <input
                ref={inputRef}
                value={value}
                className={ask?.mask ? 'masked' : undefined}
                onChange={(e) => setValue(e.target.value.slice(0, 8192))}
                onKeyDown={onKeyDown}
                onFocus={() => (focused.current = true)}
                onBlur={() => (focused.current = false)}
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                aria-label={ask ? ask.label || 'Input for the running command' : 'Type a terminal command'}
              />
            </div>
          )}
        </div>
      </div>
      <div className="chips">
        {waiting && mode !== 'intro' ? (
          <>
            <span>keys:</span>
            <button type="button" onClick={() => c.interrupt(value)}>
              Ctrl+C
            </button>
            <button type="button" onClick={() => c.eof(value)}>
              Ctrl+D
            </button>
          </>
        ) : (
          <>
            <span>run:</span>
            {CHIPS.map((chip) => (
              <button key={chip} type="button" onClick={() => c.chip(chip)} disabled={mode !== 'prompt'}>
                {chip}
              </button>
            ))}
          </>
        )}
      </div>
    </div>
  )
}

/** If rendering ever throws, offer a fresh terminal instead of taking the page down with it. */
class TerminalBoundary extends Component {
  state = { crashed: false, key: 0 }

  static getDerivedStateFromError() {
    return { crashed: true }
  }

  componentDidCatch(error) {
    console.error('terminal crashed:', error)
  }

  render() {
    if (this.state.crashed)
      return (
        <div className="term" role="region" aria-label="Interactive terminal">
          <TitleBar title="sparsh@portfolio" colored />
          <div className="term-body">
            <div className="ln r">The terminal hit an unexpected error.</div>
            <button type="button" className="power" onClick={() => this.setState((s) => ({ crashed: false, key: s.key + 1 }))}>
              ⏻ Start a fresh terminal
            </button>
          </div>
        </div>
      )
    return <TerminalApp key={this.state.key} />
  }
}

export default function Terminal() {
  return <TerminalBoundary />
}
