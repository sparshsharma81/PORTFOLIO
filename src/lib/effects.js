// Page-wide motion and keyboard polish. Everything here is progressive: if this
// file never runs, the page looks and works exactly the same, just stiller.

const REVEAL = '.cap, .win, .tl, .stack-grid > *, .clist li, .heatmap'
const SPOTLIGHT = '.win, .cap'

// Section headings ("$ ls ./projects") type themselves out the first time
// they scroll into view, with a block cursor that blinks after.
function typeHeadings(reduceMotion) {
  const heads = [...document.querySelectorAll('.sec-head h2')]
  if (reduceMotion) return () => {}
  const timers = []
  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        io.unobserve(entry.target)
        const el = entry.target
        const full = el.dataset.full ?? el.textContent
        el.dataset.full = full
        el.setAttribute('aria-label', full)
        el.classList.add('typing')
        let i = 0
        el.textContent = ''
        const step = () => {
          i++
          el.textContent = full.slice(0, i)
          if (i < full.length) timers.push(setTimeout(step, 28 + Math.random() * 40))
          else {
            el.classList.remove('typing')
            el.classList.add('typed')
          }
        }
        timers.push(setTimeout(step, 180))
      }
    },
    { threshold: 0.6 },
  )
  heads.forEach((h) => io.observe(h))
  return () => {
    io.disconnect()
    timers.forEach(clearTimeout)
    heads.forEach((h) => {
      if (h.dataset.full) h.textContent = h.dataset.full
      h.classList.remove('typing')
    })
  }
}

// Cards rise into place as they enter the viewport, staggered by position.
function revealOnScroll(reduceMotion) {
  if (reduceMotion) return () => {}
  const items = [...document.querySelectorAll(REVEAL)].filter((el) => {
    // Anything already on screen at load stays put; no flash of hidden content.
    const r = el.getBoundingClientRect()
    return r.top > window.innerHeight
  })
  items.forEach((el) => {
    el.classList.add('reveal')
    const siblings = [...el.parentElement.children]
    el.style.setProperty('--reveal-delay', `${Math.min(siblings.indexOf(el), 5) * 70}ms`)
  })
  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        entry.target.classList.add('in')
        io.unobserve(entry.target)
      }
    },
    { rootMargin: '0px 0px -8% 0px' },
  )
  items.forEach((el) => io.observe(el))
  return () => {
    io.disconnect()
    items.forEach((el) => el.classList.remove('reveal', 'in'))
  }
}

// A soft glow that follows the pointer across cards. Mouse/pen only.
function spotlight() {
  const onMove = (e) => {
    if (e.pointerType === 'touch') return
    const card = e.target.closest?.(SPOTLIGHT)
    if (!card) return
    const r = card.getBoundingClientRect()
    card.style.setProperty('--mx', `${e.clientX - r.left}px`)
    card.style.setProperty('--my', `${e.clientY - r.top}px`)
  }
  document.addEventListener('pointermove', onMove, { passive: true })
  return () => document.removeEventListener('pointermove', onMove)
}

// Vim-style shortcuts: g then a letter jumps to a section, / opens search,
// t cycles the theme. Ignored while typing in a field or with a dialog open.
const GOTO = { w: 'work', a: 'about', l: 'leetcode', e: 'experience', s: 'stack', c: 'contact', h: 'top' }
const THEME_ORDER = ['amber', 'green', 'paper']

function shortcuts({ jumpTo, openPalette, theme, setTheme }) {
  let pendingG = 0
  const onKey = (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return
    const t = e.target
    if (t.closest?.('input, textarea, select, [contenteditable="true"], dialog[open]')) return
    if (document.querySelector('dialog[open]')) return

    const key = e.key.toLowerCase()
    if (pendingG && Date.now() - pendingG < 1200 && GOTO[key]) {
      e.preventDefault()
      pendingG = 0
      if (GOTO[key] === 'top') window.scrollTo({ top: 0, behavior: 'smooth' })
      else jumpTo(GOTO[key])
      return
    }
    pendingG = 0
    if (key === 'g') pendingG = Date.now()
    else if (key === '/') {
      e.preventDefault()
      openPalette()
    } else if (key === 't') {
      setTheme(THEME_ORDER[(THEME_ORDER.indexOf(theme) + 1) % THEME_ORDER.length])
    }
  }
  window.addEventListener('keydown', onKey)
  return () => window.removeEventListener('keydown', onKey)
}

// --- decode / scramble -----------------------------------------------------
// Text resolves from random glyphs into the real word. Works on text nodes in
// place (nodeValue), so React keeps ownership of the DOM.
const GLYPHS = '!<>-_\\/[]{}=+*^?#$%&01'

function scrambleNode(node, { duration = 700 } = {}) {
  const target = node.__full ?? node.nodeValue
  node.__full = target
  cancelAnimationFrame(node.__raf)
  const start = performance.now()
  const frame = (now) => {
    const t = Math.min((now - start) / duration, 1)
    const fixed = Math.floor(t * target.length)
    let out = target.slice(0, fixed)
    for (let i = fixed; i < target.length; i++) {
      out += target[i] === ' ' ? ' ' : GLYPHS[(Math.random() * GLYPHS.length) | 0]
    }
    node.nodeValue = out
    if (t < 1) node.__raf = requestAnimationFrame(frame)
    else node.nodeValue = target
  }
  node.__raf = requestAnimationFrame(frame)
}

function textNodes(el) {
  const out = []
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) if (walker.currentNode.nodeValue.trim()) out.push(walker.currentNode)
  return out
}

function decodeText(reduceMotion) {
  if (reduceMotion) return () => {}
  // The name decodes once on load (after the boot screen, if it is showing).
  const name = document.querySelector('.hero .name')
  const delay = document.querySelector('.boot') ? 1900 : 250
  const id = setTimeout(() => {
    if (!name) return
    textNodes(name).forEach((n, i) => setTimeout(() => scrambleNode(n, { duration: 900 }), i * 220))
  }, delay)

  // Nav links and the logo re-decode on hover.
  const onOver = (e) => {
    const link = e.target.closest?.('.nav-links a, .logo')
    if (!link || link.contains(e.relatedTarget)) return
    textNodes(link).forEach((n) => scrambleNode(n, { duration: 380 }))
  }
  document.addEventListener('pointerover', onOver)
  return () => {
    clearTimeout(id)
    document.removeEventListener('pointerover', onOver)
  }
}

const finePointer = () => window.matchMedia('(hover: hover) and (pointer: fine)').matches

// --- cursor ring -------------------------------------------------------------
// A glowing ring trails the pointer and grows over anything clickable.
// Mouse only; the real cursor stays visible.
function cursorRing(reduceMotion) {
  if (reduceMotion || !finePointer()) return () => {}
  const ring = document.createElement('div')
  ring.className = 'cursor-ring'
  ring.setAttribute('aria-hidden', 'true')
  document.body.appendChild(ring)
  let x = -100
  let y = -100
  let rx = x
  let ry = y
  let raf = 0
  const loop = () => {
    rx += (x - rx) * 0.2
    ry += (y - ry) * 0.2
    ring.style.transform = `translate(${rx}px, ${ry}px)`
    raf = requestAnimationFrame(loop)
  }
  const onMove = (e) => {
    if (e.pointerType !== 'mouse') return
    x = e.clientX
    y = e.clientY
    ring.classList.add('on')
    const hot = e.target.closest?.('a, button, [role="button"], summary, .shot')
    ring.classList.toggle('hot', !!hot)
    ring.classList.toggle('text', !hot && !!e.target.closest?.('input, textarea, .term'))
  }
  const onLeave = () => ring.classList.remove('on')
  const onDown = () => ring.classList.add('press')
  const onUp = () => ring.classList.remove('press')
  document.addEventListener('pointermove', onMove, { passive: true })
  document.documentElement.addEventListener('pointerleave', onLeave)
  document.addEventListener('pointerdown', onDown)
  document.addEventListener('pointerup', onUp)
  raf = requestAnimationFrame(loop)
  return () => {
    cancelAnimationFrame(raf)
    document.removeEventListener('pointermove', onMove)
    document.documentElement.removeEventListener('pointerleave', onLeave)
    document.removeEventListener('pointerdown', onDown)
    document.removeEventListener('pointerup', onUp)
    ring.remove()
  }
}

// --- magnetic buttons and tilting screenshots ---------------------------------
function magnetsAndTilt(reduceMotion) {
  if (reduceMotion || !finePointer()) return () => {}
  let current = null
  const reset = (el) => {
    if (!el) return
    el.style.transform = ''
    el.classList.remove('tilting')
  }
  const onMove = (e) => {
    const btn = e.target.closest?.('.btn, .resume-btn, .pal-btn')
    const shot = btn ? null : e.target.closest?.('.shot')
    const el = btn || shot || null
    if (el !== current) {
      reset(current)
      current = el
    }
    if (!el) return
    const r = el.getBoundingClientRect()
    const px = (e.clientX - r.left) / r.width - 0.5
    const py = (e.clientY - r.top) / r.height - 0.5
    if (btn) {
      el.style.transform = `translate(${px * 10}px, ${py * 8}px)`
    } else {
      el.classList.add('tilting')
      el.style.transform = `perspective(900px) rotateX(${-py * 7}deg) rotateY(${px * 9}deg) scale(1.015)`
      el.style.setProperty('--gx', `${(px + 0.5) * 100}%`)
      el.style.setProperty('--gy', `${(py + 0.5) * 100}%`)
    }
  }
  const onLeave = () => {
    reset(current)
    current = null
  }
  document.addEventListener('pointermove', onMove, { passive: true })
  document.documentElement.addEventListener('pointerleave', onLeave)
  return () => {
    reset(current)
    document.removeEventListener('pointermove', onMove)
    document.documentElement.removeEventListener('pointerleave', onLeave)
  }
}

export function initMotion(reduceMotion) {
  const undo = [
    typeHeadings(reduceMotion),
    revealOnScroll(reduceMotion),
    spotlight(),
    decodeText(reduceMotion),
    cursorRing(reduceMotion),
    magnetsAndTilt(reduceMotion),
  ]
  return () => undo.forEach((fn) => fn())
}

export function initShortcuts(opts) {
  return shortcuts(opts)
}
