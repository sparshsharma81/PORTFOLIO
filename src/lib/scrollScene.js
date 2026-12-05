// A particle field that sits behind every section below the hero. As you scroll
// past the hero it gathers out of drifting dust, and each time a new section
// comes into view the particles spiral out of the old shape and into a new one:
//
//   capabilities  a sphere          (the core)
//   work          six cubes         (six featured projects)
//   about         a spiral galaxy
//   leetcode      a binary tree     (DSA)
//   experience    a double helix    (a timeline that keeps climbing)
//   stack         a torus knot      (tools woven together)
//   contact       ripple rings      (a signal going out)
//
// Morphs are timed, not scrubbed by the scrollbar, so a shape is never left
// half-formed when you stop scrolling. Scrolling still spins and nudges the
// shape, and the cursor pushes particles aside. One draw call; the morph runs
// on the GPU. Colours come from the CSS theme tokens.

import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Clock,
  Color,
  NormalBlending,
  PerspectiveCamera,
  Points,
  Scene,
  ShaderMaterial,
  Vector2,
  WebGLRenderer,
} from 'three'

const SECTIONS = ['capabilities', 'work', 'about', 'leetcode', 'experience', 'stack', 'contact']
const FOV = 45
const CAMERA_Z = 11

// --- shapes ----------------------------------------------------------------
// Each returns n points (x, y, z) roughly within a 6-unit-tall box.

const TAU = Math.PI * 2
const rand = (a = -1, b = 1) => a + Math.random() * (b - a)

function gaussian() {
  return Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(TAU * Math.random())
}

function cloud(n) {
  const out = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) {
    const r = 6 + Math.random() * 9
    const t = Math.acos(rand())
    const p = rand(0, TAU)
    out.set([r * Math.sin(t) * Math.cos(p), r * Math.cos(t) * 0.6, r * Math.sin(t) * Math.sin(p) - 4], i * 3)
  }
  return out
}

function sphere(n) {
  const out = new Float32Array(n * 3)
  const golden = Math.PI * (3 - Math.sqrt(5))
  for (let i = 0; i < n; i++) {
    // Mostly a Fibonacci shell, with a faint core inside.
    const shell = Math.random() < 0.82
    const r = shell ? 2.6 + gaussian() * 0.03 : Math.cbrt(Math.random()) * 1.6
    const y = 1 - (i / (n - 1)) * 2
    const ring = Math.sqrt(1 - y * y)
    const a = golden * i
    out.set([Math.cos(a) * ring * r, y * r, Math.sin(a) * ring * r], i * 3)
  }
  return out
}

function cubes(n) {
  const out = new Float32Array(n * 3)
  const size = 1.25
  const centers = []
  for (let row = 0; row < 2; row++) for (let col = 0; col < 3; col++) centers.push([(col - 1) * 2.05, (0.5 - row) * 2.05, 0])
  for (let i = 0; i < n; i++) {
    const [cx, cy, cz] = centers[i % 6]
    const h = size / 2
    let p
    if (Math.random() < 0.55) {
      // On an edge: two coordinates pinned to ±h, one free.
      const axis = Math.floor(Math.random() * 3)
      p = [Math.sign(rand()) * h, Math.sign(rand()) * h, Math.sign(rand()) * h]
      p[axis] = rand(-h, h)
    } else {
      // On a face.
      const axis = Math.floor(Math.random() * 3)
      p = [rand(-h, h), rand(-h, h), rand(-h, h)]
      p[axis] = Math.sign(rand()) * h
    }
    out.set([cx + p[0], cy + p[1], cz + p[2]], i * 3)
  }
  return out
}

function galaxy(n) {
  const out = new Float32Array(n * 3)
  const arms = 3
  for (let i = 0; i < n; i++) {
    const r = Math.pow(Math.random(), 0.7) * 3.6
    const arm = (i % arms) * (TAU / arms)
    const a = arm + r * 1.35 + gaussian() * 0.22 * (1.2 - r / 3.6)
    const spread = 0.12 + r * 0.05
    out.set(
      [Math.cos(a) * r + gaussian() * spread, gaussian() * 0.16 * (1.4 - r / 3.6), Math.sin(a) * r + gaussian() * spread],
      i * 3,
    )
  }
  return out
}

function binaryTree(n) {
  // Nodes of a depth-6 tree. Children split along x on even levels and along
  // z on odd ones, so it reads as a tree from every angle while it turns.
  const nodes = [{ p: [0, 2.7, 0], level: 0, parent: null }]
  const levels = 6
  for (let l = 1; l < levels; l++) {
    const spread = 2.1 / Math.pow(1.55, l - 1)
    for (const parent of nodes.filter((x) => x.level === l - 1)) {
      for (const side of [-1, 1]) {
        const p = [...parent.p]
        p[1] -= 1.0
        if (l % 2) p[0] += side * spread
        else p[2] += side * spread
        nodes.push({ p, level: l, parent })
      }
    }
  }
  const edges = nodes.filter((x) => x.parent)
  const out = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) {
    let p
    if (Math.random() < 0.45) {
      const node = nodes[i % nodes.length]
      const r = 0.16 - node.level * 0.012
      p = [node.p[0] + gaussian() * r, node.p[1] + gaussian() * r, node.p[2] + gaussian() * r]
    } else {
      const e = edges[i % edges.length]
      const t = Math.random()
      p = [0, 1, 2].map((k) => e.parent.p[k] + (e.p[k] - e.parent.p[k]) * t + gaussian() * 0.025)
    }
    out.set(p, i * 3)
  }
  return out
}

function helix(n) {
  const out = new Float32Array(n * 3)
  const turns = 3.2
  const height = 6
  const r = 1.25
  for (let i = 0; i < n; i++) {
    const t = Math.random()
    const a = t * turns * TAU
    const y = (t - 0.5) * height
    if (Math.random() < 0.72) {
      const strand = i % 2 ? Math.PI : 0
      out.set([Math.cos(a + strand) * r + gaussian() * 0.05, y, Math.sin(a + strand) * r + gaussian() * 0.05], i * 3)
    } else {
      // Rungs between the two strands at regular steps.
      const step = Math.round(t * 34) / 34
      const sa = step * turns * TAU
      const k = rand()
      out.set([Math.cos(sa) * r * k, (step - 0.5) * height, Math.sin(sa) * r * k], i * 3)
    }
  }
  return out
}

function torusKnot(n) {
  const out = new Float32Array(n * 3)
  const p = 2
  const q = 3
  for (let i = 0; i < n; i++) {
    const t = Math.random() * TAU
    const rr = 1.75 + 0.75 * Math.cos(q * t)
    const c = [rr * Math.cos(p * t), rr * Math.sin(p * t), 0.75 * Math.sin(q * t)]
    const tube = 0.26 * Math.sqrt(Math.random())
    const a = rand(0, TAU)
    const b = rand(0, Math.PI)
    out.set([c[0] + tube * Math.cos(a) * Math.sin(b), c[1] + tube * Math.sin(a) * Math.sin(b), c[2] + tube * Math.cos(b)], i * 3)
  }
  return out
}

function rings(n) {
  const out = new Float32Array(n * 3)
  const count = 9
  for (let i = 0; i < n; i++) {
    const ring = i % count
    const r = 0.45 + ring * 0.42 + gaussian() * 0.025
    const a = rand(0, TAU)
    out.set([Math.cos(a) * r, gaussian() * 0.03, Math.sin(a) * r], i * 3)
  }
  return out
}

// Shape 0 is the dust the first shape assembles from; 1..7 follow SECTIONS.
const SHAPES = [cloud, sphere, cubes, galaxy, binaryTree, helix, torusKnot, rings]
// Resting tilt (x rotation) and spin speed for each shape.
const TILT = [0.1, 0.25, 0.18, 0.95, 0.08, 0.15, 0.35, 1.05]
const SPIN = [0.05, 0.16, 0.14, 0.12, 0.2, 0.3, 0.22, 0.08]
// Shapes alternate sides on wide screens so they sit beside the content.
const SIDE = [0, 1, -1, 1, -1, 1, 1, 0]

// --- shaders -----------------------------------------------------------------

const vertexShader = /* glsl */ `
  attribute vec3 aFrom;
  attribute vec3 aTo;
  attribute vec4 aRand;
  uniform float uProgress;
  uniform float uTime;
  uniform float uScale;
  uniform float uSize;
  uniform float uRipple;
  uniform vec2 uMouse;
  uniform float uMouseOn;
  uniform float uAspect;
  varying float vAlpha;
  varying float vPick;
  varying float vHeat;

  vec3 rotateY(vec3 p, float a) {
    float c = cos(a);
    float s = sin(a);
    return vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z);
  }

  void main() {
    // Particles leave in a staggered wave, so a shape unravels and re-forms
    // as a sweep rather than all at once.
    float delay = aRand.w * 0.4;
    float m = clamp((uProgress - delay) / 0.6, 0.0, 1.0);
    m = m < 0.5 ? 4.0 * m * m * m : 1.0 - pow(-2.0 * m + 2.0, 3.0) / 2.0; // easeInOutCubic
    vec3 p = mix(aFrom, aTo, m);

    // The transition is a vortex: spiral out around the vertical axis, then back in.
    float swirl = sin(m * 3.14159);
    vec3 outward = normalize(vec3(p.x, p.y * 0.35, p.z) + (aRand.xyz - 0.5) * 0.8 + 1e-4);
    p += outward * swirl * (0.7 + aRand.w * 1.6);
    p = rotateY(p, swirl * (1.2 + aRand.x * 1.6));

    // Always alive: a slow shimmer, and a ripple on the rings.
    p += 0.035 * vec3(
      sin(uTime * 0.9 + aRand.x * 40.0),
      cos(uTime * 0.7 + aRand.y * 40.0),
      sin(uTime * 0.8 + aRand.z * 40.0)
    );
    p.y += uRipple * 0.2 * sin(length(p.xz) * 2.6 - uTime * 2.2);

    vec4 mv = modelViewMatrix * vec4(p, 1.0);

    // The cursor pushes particles aside, measured on screen so it works at any depth.
    vec4 clip = projectionMatrix * mv;
    vec2 d = (clip.xy / clip.w - uMouse) * vec2(uAspect, 1.0);
    float push = uMouseOn * smoothstep(0.32, 0.0, length(d));
    mv.xy += normalize(d + 1e-5) * push * 0.55 * (-mv.z / ${CAMERA_Z.toFixed(1)});

    gl_Position = projectionMatrix * mv;
    float size = uSize * (0.7 + aRand.w * 0.6) * (1.0 + swirl * 0.5 + push * 0.6);
    gl_PointSize = max(1.0, size * uScale / -mv.z);

    vAlpha = smoothstep(${(CAMERA_Z + 8).toFixed(1)}, ${(CAMERA_Z - 2).toFixed(1)}, -mv.z) * (0.55 + 0.45 * aRand.y);
    vPick = fract(aRand.x * 7.31 + aRand.z * 3.7);
    vHeat = max(swirl, push);
  }
`

const fragmentShader = /* glsl */ `
  uniform vec3 uA;
  uniform vec3 uB;
  uniform vec3 uC;
  uniform float uOpacity;
  uniform float uLight;
  varying float vAlpha;
  varying float vPick;
  varying float vHeat;

  void main() {
    float d = length(gl_PointCoord - 0.5);
    if (d > 0.5) discard;
    // A bright core with a soft halo.
    float core = smoothstep(0.22, 0.0, d);
    float halo = smoothstep(0.5, 0.1, d) * 0.45;
    vec3 col = vPick < 0.6 ? uA : (vPick < 0.84 ? uB : uC);
    col = mix(col, vec3(1.0), (core * 0.35 + vHeat * 0.2) * (1.0 - uLight));
    gl_FragColor = vec4(col, (core + halo) * vAlpha * uOpacity);
  }
`

function readColors() {
  const root = document.documentElement
  const css = getComputedStyle(root)
  const get = (name, fallback) => css.getPropertyValue(name).trim() || fallback
  return {
    a: new Color(get('--amber', '#ffb547')),
    b: new Color(get('--cyan', '#7fd4c1')),
    c: new Color(get('--violet', '#c3a6ff')),
    light: root.getAttribute('data-theme') === 'paper',
  }
}

const clamp01 = (x) => Math.min(1, Math.max(0, x))
const lerp = (a, b, t) => a + (b - a) * t
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)
// Frame-rate independent smoothing: `rate` is how much of the gap closes per second.
const damp = (a, b, rate, dt) => lerp(a, b, 1 - Math.exp(-rate * dt))

const MORPH_SECONDS = 1.6

export function createScrollScene(container) {
  const narrowScreen = window.innerWidth < 760
  const COUNT = narrowScreen ? 4000 : 8000

  const renderer = new WebGLRenderer({ antialias: false, alpha: true, powerPreference: 'low-power' })
  const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5)
  renderer.setPixelRatio(pixelRatio)
  renderer.setClearColor(0x000000, 0)
  container.appendChild(renderer.domElement)

  const scene = new Scene()
  const camera = new PerspectiveCamera(FOV, 1, 0.1, 60)
  camera.position.set(0, 0, CAMERA_Z)

  // Every shape is built once and kept on the GPU; a morph just swaps which
  // two buffers feed aFrom and aTo.
  const shapes = SHAPES.map((make) => new BufferAttribute(make(COUNT), 3))
  const randoms = new Float32Array(COUNT * 4)
  for (let i = 0; i < randoms.length; i++) randoms[i] = Math.random()

  const geometry = new BufferGeometry()
  geometry.setAttribute('position', shapes[0])
  geometry.setAttribute('aFrom', shapes[0])
  geometry.setAttribute('aTo', shapes[0])
  geometry.setAttribute('aRand', new BufferAttribute(randoms, 4))

  const colors = readColors()
  const uniforms = {
    uProgress: { value: 1 },
    uTime: { value: 0 },
    uScale: { value: 1 },
    uSize: { value: narrowScreen ? 0.06 : 0.05 },
    uRipple: { value: 0 },
    uMouse: { value: new Vector2(9, 9) },
    uMouseOn: { value: 0 },
    uAspect: { value: 1 },
    uOpacity: { value: 1 },
    uLight: { value: colors.light ? 1 : 0 },
    uA: { value: colors.a },
    uB: { value: colors.b },
    uC: { value: colors.c },
  }
  const material = new ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader,
    transparent: true,
    depthWrite: false,
    blending: colors.light ? NormalBlending : AdditiveBlending,
  })
  const points = new Points(geometry, material)
  points.frustumCulled = false
  scene.add(points)

  // --- which section is on screen ------------------------------------------
  // Section tops are cached in page coordinates and refreshed when the page
  // changes size, so scrolling never has to measure the layout.
  let tops = []
  let firstTop = Infinity
  function measure() {
    const y = window.scrollY
    tops = SECTIONS.map((id) => document.getElementById(id))
      .filter(Boolean)
      .map((el) => el.getBoundingClientRect().top + y)
    firstTop = tops[0] ?? Infinity
  }

  /** 0 = dust (still in the hero), k + 1 = the k-th section. */
  function activeShape() {
    const line = window.scrollY + window.innerHeight * 0.6
    let active = 0
    tops.forEach((top, i) => {
      if (line >= top) active = i + 1
    })
    return active
  }

  // --- morph state ------------------------------------------------------------
  // A morph is a timed tween between two shapes. If the target changes mid-way,
  // the new tween starts from whichever shape is closer, at the same distance
  // from it, so particles never jump.
  let from = 0
  let to = 0
  let progress = 1
  function morphTo(target) {
    if (target === to) return
    if (progress < 1) {
      const nearer = progress < 0.5 ? from : to
      progress = Math.min(progress, 1 - progress)
      from = nearer
    } else {
      from = to
      progress = 0
    }
    to = target
    if (from === to) progress = 1
    geometry.setAttribute('aFrom', shapes[from])
    geometry.setAttribute('aTo', shapes[to])
  }

  // --- input -----------------------------------------------------------------
  let mouseX = 0
  let mouseY = 0
  let mouseSeen = false
  function onPointerMove(e) {
    if (e.pointerType === 'touch') return
    mouseX = (e.clientX / window.innerWidth) * 2 - 1
    mouseY = (e.clientY / window.innerHeight) * 2 - 1
    mouseSeen = true
  }
  function onPointerLeave() {
    mouseSeen = false
  }
  window.addEventListener('pointermove', onPointerMove, { passive: true })
  document.documentElement.addEventListener('pointerleave', onPointerLeave)

  // --- theme -----------------------------------------------------------------
  let light = colors.light
  const themeObserver = new MutationObserver(() => {
    const next = readColors()
    uniforms.uA.value.copy(next.a)
    uniforms.uB.value.copy(next.b)
    uniforms.uC.value.copy(next.c)
    light = next.light
    uniforms.uLight.value = light ? 1 : 0
    material.blending = light ? NormalBlending : AdditiveBlending
    material.needsUpdate = true
  })
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })

  // --- sizing ----------------------------------------------------------------
  let wide = false
  let halfWidth = 4
  function resize() {
    const w = container.clientWidth || 1
    const h = container.clientHeight || 1
    renderer.setSize(w, h, false)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    // Pixels per world unit at distance 1, for perspective-correct point sizes.
    uniforms.uScale.value = (h * pixelRatio) / (2 * Math.tan((FOV * Math.PI) / 360))
    uniforms.uAspect.value = w / h
    wide = w >= 1240
    halfWidth = Math.tan((FOV * Math.PI) / 360) * CAMERA_Z * camera.aspect
    measure()
  }
  window.addEventListener('resize', resize)
  // Images and live data change section heights after load.
  const pageObserver = new ResizeObserver(() => measure())
  pageObserver.observe(document.body)

  // --- loop ------------------------------------------------------------------
  const clock = new Clock()
  let raf = 0
  let running = false
  let angle = 0
  let lastScrollY = window.scrollY
  let spinBoost = 0
  let lift = 0
  let side = 0
  let tilt = TILT[0]
  let shownOpacity = 0
  let mouseOn = 0
  const smoothMouse = { x: 0, y: 0 }

  function tick() {
    const dt = Math.min(clock.getDelta(), 0.25) // real time, so slow frames don't slow the morph
    const time = clock.elapsedTime
    const vh = window.innerHeight
    const sy = window.scrollY

    // Fade in as the hero leaves; quieter on narrow screens where the field
    // sits behind text, and softer on the light theme.
    const fade = clamp01((sy + vh - firstTop) / (vh * 0.6))
    const base = (wide ? 0.95 : 0.38) * (light ? 0.8 : 1)
    shownOpacity = damp(shownOpacity, fade * base, 8, dt)
    renderer.domElement.style.opacity = shownOpacity.toFixed(3)
    if (shownOpacity < 0.004 && fade === 0) {
      running = false // asleep until the next scroll
      return
    }

    morphTo(activeShape())
    progress = Math.min(1, progress + dt / MORPH_SECONDS)
    const m = easeInOut(progress)
    uniforms.uProgress.value = progress
    uniforms.uTime.value = time
    uniforms.uRipple.value = to === SHAPES.length - 1 ? m : from === SHAPES.length - 1 ? 1 - m : 0

    // Scrolling spins the shape and nudges it along; both settle back.
    const velocity = (sy - lastScrollY) / Math.max(dt, 1e-3)
    lastScrollY = sy
    spinBoost = damp(spinBoost, Math.max(-2.5, Math.min(2.5, velocity * 0.0012)), 6, dt)
    lift = damp(lift, Math.max(-0.8, Math.min(0.8, velocity * 0.0004)), 5, dt)
    angle += dt * (lerp(SPIN[from], SPIN[to], m) + spinBoost)

    smoothMouse.x = damp(smoothMouse.x, mouseX, 3, dt)
    smoothMouse.y = damp(smoothMouse.y, mouseY, 3, dt)
    tilt = damp(tilt, lerp(TILT[from], TILT[to], m), 4, dt)
    points.rotation.set(tilt + smoothMouse.y * 0.15, angle + smoothMouse.x * 0.3, 0)

    // Slide sideways between sections on wide screens, in step with the morph.
    const targetSide = wide ? lerp(SIDE[from], SIDE[to], m) * halfWidth * 0.58 : 0
    side = damp(side, targetSide, 10, dt)
    points.position.set(side, Math.sin(time * 0.4) * 0.12 + lift, 0)
    points.scale.setScalar(wide ? 0.92 : Math.min(1, (halfWidth * 2) / 8.5))

    // Cursor push, eased on and off.
    mouseOn = damp(mouseOn, mouseSeen ? 1 : 0, 4, dt)
    uniforms.uMouse.value.set(mouseX, -mouseY)
    uniforms.uMouseOn.value = mouseOn

    renderer.render(scene, camera)
    raf = requestAnimationFrame(tick)
  }

  function wake() {
    if (running || document.hidden) return
    running = true
    clock.getDelta()
    raf = requestAnimationFrame(tick)
  }
  function sleep() {
    running = false
    cancelAnimationFrame(raf)
  }
  function onVisibility() {
    if (document.hidden) sleep()
    else wake()
  }
  window.addEventListener('scroll', wake, { passive: true })
  document.addEventListener('visibilitychange', onVisibility)

  resize()
  // Opening the page mid-way (a #link or a reload): start on that section's shape.
  const initial = activeShape()
  if (initial > 0) {
    from = to = initial
    geometry.setAttribute('aFrom', shapes[initial])
    geometry.setAttribute('aTo', shapes[initial])
    tilt = TILT[initial]
  }
  wake()

  return {
    dispose() {
      sleep()
      themeObserver.disconnect()
      pageObserver.disconnect()
      window.removeEventListener('pointermove', onPointerMove)
      document.documentElement.removeEventListener('pointerleave', onPointerLeave)
      window.removeEventListener('resize', resize)
      window.removeEventListener('scroll', wake)
      document.removeEventListener('visibilitychange', onVisibility)
      geometry.dispose()
      material.dispose()
      renderer.dispose()
      renderer.domElement.remove()
    },
  }
}
