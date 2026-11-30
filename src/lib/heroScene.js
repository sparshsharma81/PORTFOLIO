// The 3D landscape behind the hero: glowing ridgelines over a solid terrain that
// scrolls towards the viewer, as if flying low over a phosphor-lit mountain range.
// The cursor raises the ground under it, a click sends out a shockwave, scrolling
// tilts the camera and sparks drift up through the air. Colours come from the
// CSS theme tokens, so it follows the theme switcher.
//
// Loaded with a dynamic import so three.js never blocks the first paint.

import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Clock,
  Color,
  LineSegments,
  Mesh,
  NormalBlending,
  PerspectiveCamera,
  Plane,
  Points,
  Raycaster,
  Scene,
  ShaderMaterial,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three'

const COLS = 200 // vertices per ridgeline
const ROWS = 64 // number of ridgelines
const WIDTH = 34 // world units, x
const DEPTH = 26 // world units, z (from the horizon to just under the camera)
const NEAR_Z = 5
const MAX_WAVES = 5
const SPARKS = 420

// Shared by every part of the terrain so the lines, dots and solid fill line up.
const terrainGLSL = /* glsl */ `
  uniform float uTime;
  uniform float uIntro;
  uniform vec2 uPointer;
  uniform float uPointerOn;
  uniform vec3 uWaves[${MAX_WAVES}];
  uniform float uValleyX;

  float hash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
               mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 5; i++) {
      v += a * noise(p);
      p = p * 2.03 + vec2(1.7, 9.2);
      a *= 0.5;
    }
    return v;
  }

  // Returns height; spark (0..1) tells the shaders how "lit" this spot is.
  float terrain(vec2 xz, out float spark) {
    // The ground slides towards the camera: sample noise further "ahead" over time.
    vec2 q = vec2(xz.x, xz.y - uTime * 1.1);
    float n = fbm(q * 0.16);
    // Sharpen into ridges and peaks.
    float ridge = 1.0 - abs(n * 2.0 - 1.0);
    float h = pow(n, 1.7) * 3.2 + pow(ridge, 6.0) * 0.6;

    // A calm valley runs under the text column. Mountains rise steeply on the
    // right (beside the terminal) and only gently on the far left.
    float dx = xz.x - uValleyX;
    float rise = dx > 0.0 ? smoothstep(2.0, 10.0, dx) : smoothstep(5.0, 15.0, -dx) * 0.4;
    h *= mix(0.08, 1.6, rise);

    // Cursor: the ground swells up under the pointer.
    float d = distance(xz, uPointer);
    float lift = exp(-d * d * 0.22) * 1.3 * uPointerOn;
    h += lift;

    // Click shockwaves: rings that expand and fade.
    float ring = 0.0;
    for (int i = 0; i < ${MAX_WAVES}; i++) {
      vec3 w = uWaves[i];
      if (w.z < 0.0) continue;
      float age = uTime - w.z;
      if (age > 3.5) continue;
      float dw = distance(xz, w.xy);
      float r = exp(-pow(dw - age * 6.0, 2.0) * 0.9) * (1.0 - age / 3.5);
      h += r * 0.8;
      ring = max(ring, r);
    }

    // Intro: the range rises out of a flat line, front rows first.
    float sweep = smoothstep(0.0, 1.0, uIntro * 1.7 - (${NEAR_Z.toFixed(1)} - xz.y) / ${DEPTH.toFixed(1)} * 0.7);
    spark = max(ring, lift * 0.7);
    return h * sweep;
  }
`

const lineVertex = /* glsl */ `
  ${terrainGLSL}
  varying float vHeight;
  varying float vSpark;
  varying float vFade;
  void main() {
    vec3 p = position;
    float spark;
    p.y = terrain(p.xz, spark);
    vHeight = p.y;
    vSpark = spark;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    // Fade into the distance and at the left/right edges.
    float far = smoothstep(${(DEPTH + 2).toFixed(1)}, 6.0, -mv.z);
    float side = 1.0 - smoothstep(0.7, 1.0, abs(position.x) / ${(WIDTH / 2).toFixed(1)});
    vFade = far * side;
  }
`

const lineFragment = /* glsl */ `
  uniform vec3 uLow;
  uniform vec3 uHigh;
  uniform vec3 uHot;
  uniform float uOpacity;
  varying float vHeight;
  varying float vSpark;
  varying float vFade;
  void main() {
    float k = clamp(vHeight / 3.0, 0.0, 1.0);
    vec3 col = mix(uLow, uHigh, k);
    col = mix(col, uHot, clamp(vSpark, 0.0, 1.0));
    float a = vFade * uOpacity * (0.45 + 0.55 * k + vSpark);
    gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
    #include <colorspace_fragment>
  }
`

const dotVertex = /* glsl */ `
  ${terrainGLSL}
  uniform float uPixelRatio;
  varying float vAlpha;
  varying float vSpark;
  void main() {
    vec3 p = position;
    float spark;
    p.y = terrain(p.xz, spark) + 0.01;
    vSpark = spark;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    // Only the peaks carry visible dots, and a few twinkle.
    float peak = smoothstep(1.4, 3.2, p.y);
    float tw = step(0.985, hash(position.xz + floor(uTime * 1.5)));
    float far = smoothstep(${(DEPTH + 2).toFixed(1)}, 6.0, -mv.z);
    vAlpha = (peak * 0.8 + tw * 0.9 + spark) * far;
    gl_PointSize = (2.0 + 3.5 * (peak + tw + spark)) * uPixelRatio * (8.0 / -mv.z);
  }
`

const dotFragment = /* glsl */ `
  uniform vec3 uHot;
  uniform vec3 uHigh;
  uniform float uOpacity;
  varying float vAlpha;
  varying float vSpark;
  void main() {
    float r = length(gl_PointCoord - 0.5);
    if (r > 0.5) discard;
    float soft = smoothstep(0.5, 0.0, r);
    gl_FragColor = vec4(mix(uHigh, uHot, vSpark), soft * vAlpha * uOpacity);
    #include <colorspace_fragment>
  }
`

// Solid ground in the page background colour. It hides the ridgelines behind
// each hill, which is what makes the landscape read as 3D.
const fillVertex = /* glsl */ `
  ${terrainGLSL}
  void main() {
    vec3 p = position;
    float spark;
    p.y = terrain(p.xz, spark);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`
const fillFragment = /* glsl */ `
  uniform vec3 uBg;
  void main() {
    gl_FragColor = vec4(uBg, 1.0);
    #include <colorspace_fragment>
  }
`

const sparkVertex = /* glsl */ `
  uniform float uTime;
  uniform float uPixelRatio;
  attribute float aSeed;
  varying float vAlpha;
  void main() {
    vec3 p = position;
    float speed = 0.25 + aSeed * 0.5;
    p.y = mod(p.y + uTime * speed, 7.0);
    p.x += sin(uTime * 0.4 + aSeed * 40.0) * 0.4;
    p.z += uTime * 1.1; // drift with the terrain
    p.z = mod(p.z + ${(DEPTH - NEAR_Z).toFixed(1)}, ${DEPTH.toFixed(1)}) - ${(DEPTH - NEAR_Z).toFixed(1)};
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    float life = smoothstep(0.0, 1.0, p.y) * (1.0 - smoothstep(4.5, 7.0, p.y));
    float tw = 0.55 + 0.45 * sin(uTime * (2.0 + aSeed * 3.0) + aSeed * 30.0);
    float far = smoothstep(${(DEPTH + 2).toFixed(1)}, 4.0, -mv.z);
    vAlpha = life * tw * far;
    gl_PointSize = (1.5 + aSeed * 2.5) * uPixelRatio * (9.0 / -mv.z);
  }
`
const sparkFragment = /* glsl */ `
  uniform vec3 uHot;
  uniform float uOpacity;
  varying float vAlpha;
  void main() {
    float r = length(gl_PointCoord - 0.5);
    if (r > 0.5) discard;
    gl_FragColor = vec4(uHot, smoothstep(0.5, 0.0, r) * vAlpha * uOpacity * 0.8);
    #include <colorspace_fragment>
  }
`

function readColors() {
  const root = document.documentElement
  const css = getComputedStyle(root)
  const get = (name, fallback) => css.getPropertyValue(name).trim() || fallback
  const light = root.getAttribute('data-theme') === 'paper'
  return {
    bg: new Color(get('--bg', '#14110d')),
    low: new Color(get(light ? '--muted' : '--amber-dim', '#a8732a')),
    high: new Color(get('--amber', '#ffb547')),
    hot: new Color(get(light ? '--amber' : '--amber-2', '#ffc977')),
    light,
  }
}

function buildGrid() {
  const positions = new Float32Array(COLS * ROWS * 3)
  let i = 0
  for (let r = 0; r < ROWS; r++) {
    // Rows are spaced closer together in the distance, like real perspective.
    const t = r / (ROWS - 1)
    const z = NEAR_Z - DEPTH * Math.pow(t, 1.25)
    for (let c = 0; c < COLS; c++) {
      positions[i++] = (c / (COLS - 1) - 0.5) * WIDTH
      positions[i++] = 0
      positions[i++] = z
    }
  }
  const position = new BufferAttribute(positions, 3)

  const lineIndex = []
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS - 1; c++) lineIndex.push(r * COLS + c, r * COLS + c + 1)
  }
  const triIndex = []
  for (let r = 0; r < ROWS - 1; r++) {
    for (let c = 0; c < COLS - 1; c++) {
      const a = r * COLS + c
      const b = a + 1
      const d = a + COLS
      const e = d + 1
      triIndex.push(a, d, b, b, d, e)
    }
  }

  const lines = new BufferGeometry()
  lines.setAttribute('position', position)
  lines.setIndex(lineIndex)
  const fill = new BufferGeometry()
  fill.setAttribute('position', position)
  fill.setIndex(triIndex)
  const dots = new BufferGeometry()
  dots.setAttribute('position', position)
  return { lines, fill, dots }
}

function buildSparks() {
  const positions = new Float32Array(SPARKS * 3)
  const seeds = new Float32Array(SPARKS)
  for (let i = 0; i < SPARKS; i++) {
    positions[i * 3] = (Math.random() - 0.5) * WIDTH * 0.9
    positions[i * 3 + 1] = Math.random() * 7
    positions[i * 3 + 2] = NEAR_Z - Math.random() * DEPTH
    seeds[i] = Math.random()
  }
  const g = new BufferGeometry()
  g.setAttribute('position', new BufferAttribute(positions, 3))
  g.setAttribute('aSeed', new BufferAttribute(seeds, 1))
  return g
}

export function createHeroScene(container, { reduceMotion = false } = {}) {
  const renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' })
  const pixelRatio = Math.min(window.devicePixelRatio || 1, 2)
  renderer.setPixelRatio(pixelRatio)
  renderer.setClearColor(0x000000, 0)
  container.appendChild(renderer.domElement)

  const scene = new Scene()
  const camera = new PerspectiveCamera(50, 1, 0.1, 80)

  const colors = readColors()
  const uniforms = {
    uTime: { value: 0 },
    uIntro: { value: reduceMotion ? 1 : 0 },
    uPointer: { value: new Vector2(999, 999) },
    uPointerOn: { value: 0 },
    uWaves: { value: Array.from({ length: MAX_WAVES }, () => new Vector3(0, 0, -1)) },
    uValleyX: { value: -3.5 },
    uPixelRatio: { value: pixelRatio },
    uBg: { value: colors.bg },
    uLow: { value: colors.low },
    uHigh: { value: colors.high },
    uHot: { value: colors.hot },
    uOpacity: { value: 1 },
  }

  const grid = buildGrid()
  const glow = () => (readColors().light ? NormalBlending : AdditiveBlending)

  const fill = new Mesh(
    grid.fill,
    new ShaderMaterial({
      uniforms,
      vertexShader: fillVertex,
      fragmentShader: fillFragment,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    }),
  )
  fill.renderOrder = 0

  const lineMat = new ShaderMaterial({
    uniforms,
    vertexShader: lineVertex,
    fragmentShader: lineFragment,
    transparent: true,
    depthWrite: false,
    blending: glow(),
  })
  const lines = new LineSegments(grid.lines, lineMat)
  lines.renderOrder = 1

  const dotMat = new ShaderMaterial({
    uniforms,
    vertexShader: dotVertex,
    fragmentShader: dotFragment,
    transparent: true,
    depthWrite: false,
    blending: glow(),
  })
  const dots = new Points(grid.dots, dotMat)
  dots.renderOrder = 2

  const sparkGeo = buildSparks()
  const sparkMat = new ShaderMaterial({
    uniforms,
    vertexShader: sparkVertex,
    fragmentShader: sparkFragment,
    transparent: true,
    depthWrite: false,
    blending: glow(),
  })
  const sparks = new Points(sparkGeo, sparkMat)
  sparks.renderOrder = 3

  // The terrain moves in the shader, so three's bounding-sphere culling would be wrong.
  for (const obj of [fill, lines, dots, sparks]) {
    obj.frustumCulled = false
    scene.add(obj)
  }

  // --- input -------------------------------------------------------------
  const raycaster = new Raycaster()
  const ground = new Plane(new Vector3(0, 1, 0), -0.6)
  const ndc = new Vector2()
  const hit = new Vector3()
  const pointerTarget = new Vector2(999, 999)
  let pointerInside = false
  let mouseX = 0
  let mouseY = 0

  function projectPointer(clientX, clientY) {
    const rect = renderer.domElement.getBoundingClientRect()
    if (clientY < rect.top || clientY > rect.bottom) return null
    ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1)
    raycaster.setFromCamera(ndc, camera)
    const p = raycaster.ray.intersectPlane(ground, hit)
    // Ignore hits beyond the far edge (pointer above the horizon).
    return p && p.z > NEAR_Z - DEPTH ? p : null
  }

  function onPointerMove(e) {
    mouseX = (e.clientX / window.innerWidth) * 2 - 1
    mouseY = (e.clientY / window.innerHeight) * 2 - 1
    const p = projectPointer(e.clientX, e.clientY)
    pointerInside = !!p
    if (p) pointerTarget.set(p.x, p.z)
  }
  function onPointerLeave() {
    pointerInside = false
  }

  let waveIndex = 0
  function onPointerDown(e) {
    // Links, buttons and the terminal keep their own clicks.
    if (e.target.closest?.('a, button, input, textarea, .term, [role="dialog"]')) return
    const p = projectPointer(e.clientX, e.clientY)
    if (!p) return
    uniforms.uWaves.value[waveIndex].set(p.x, p.z, uniforms.uTime.value)
    waveIndex = (waveIndex + 1) % MAX_WAVES
  }

  window.addEventListener('pointermove', onPointerMove, { passive: true })
  window.addEventListener('pointerdown', onPointerDown, { passive: true })
  document.documentElement.addEventListener('pointerleave', onPointerLeave)

  // --- theme -------------------------------------------------------------
  const themeObserver = new MutationObserver(() => {
    const next = readColors()
    uniforms.uBg.value.copy(next.bg)
    uniforms.uLow.value.copy(next.low)
    uniforms.uHigh.value.copy(next.high)
    uniforms.uHot.value.copy(next.hot)
    for (const m of [lineMat, dotMat, sparkMat]) {
      m.blending = next.light ? NormalBlending : AdditiveBlending
      m.needsUpdate = true
    }
    if (!running) render(lastTime)
  })
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })

  // --- sizing ------------------------------------------------------------
  let narrow = false
  function resize() {
    const w = container.clientWidth || 1
    const h = container.clientHeight || 1
    renderer.setSize(w, h, false)
    camera.aspect = w / h
    narrow = w < 980
    // On a single-column layout the valley moves to the centre.
    uniforms.uValleyX.value = narrow ? 0 : -3.5
    camera.fov = narrow ? 62 : 50
    camera.updateProjectionMatrix()
    if (!running) render(lastTime)
  }
  const resizeObserver = new ResizeObserver(resize)
  resizeObserver.observe(container)

  // --- loop --------------------------------------------------------------
  let running = false
  let raf = 0
  let lastTime = 0
  let smoothX = 0
  let smoothY = 0
  const clock = new Clock(false)

  function render(time) {
    uniforms.uTime.value = time
    uniforms.uIntro.value = reduceMotion ? 1 : Math.min(time / 2.8, 1)
    uniforms.uPointer.value.lerp(pointerTarget, 0.1)
    uniforms.uPointerOn.value += ((pointerInside ? 1 : 0) - uniforms.uPointerOn.value) * 0.06

    // Camera: low over the ground, drifting with the mouse, rising as you scroll.
    smoothX += (mouseX - smoothX) * 0.05
    smoothY += (mouseY - smoothY) * 0.05
    const scroll = Math.min(window.scrollY / window.innerHeight, 1.2)
    camera.position.set(smoothX * 1.4, 2.6 + scroll * 3 - smoothY * 0.4, NEAR_Z + 3.5)
    camera.lookAt(smoothX * 0.6, 1.1 - scroll * 1.2, -8)
    camera.rotateZ(-smoothX * 0.025) // a slight bank when the mouse moves sideways

    renderer.render(scene, camera)
  }

  function tick() {
    lastTime = clock.getElapsedTime()
    render(lastTime)
    raf = requestAnimationFrame(tick)
  }

  function start() {
    if (running || reduceMotion) return
    running = true
    clock.start()
    clock.elapsedTime = lastTime
    raf = requestAnimationFrame(tick)
  }
  function stop() {
    running = false
    cancelAnimationFrame(raf)
    clock.stop()
  }

  // Only animate while the hero is on screen and the tab is visible.
  let visible = true
  const io = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting
    if (visible && !document.hidden) start()
    else stop()
  })
  io.observe(container)
  function onVisibility() {
    if (document.hidden) stop()
    else if (visible) start()
  }
  document.addEventListener('visibilitychange', onVisibility)

  resize()
  if (reduceMotion) {
    lastTime = 8
    render(lastTime) // one still frame
  } else start()

  return {
    setReduceMotion(next) {
      reduceMotion = next
      if (next) stop()
      else if (visible && !document.hidden) start()
      if (!running) render(lastTime)
    },
    dispose() {
      stop()
      io.disconnect()
      resizeObserver.disconnect()
      themeObserver.disconnect()
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerdown', onPointerDown)
      document.documentElement.removeEventListener('pointerleave', onPointerLeave)
      document.removeEventListener('visibilitychange', onVisibility)
      for (const g of [grid.lines, grid.fill, grid.dots, sparkGeo]) g.dispose()
      for (const m of [fill.material, lineMat, dotMat, sparkMat]) m.dispose()
      renderer.dispose()
      renderer.domElement.remove()
    },
  }
}
