// System, developer-tool and just-for-fun commands.

import { A, C, M, R, V } from './spans.jsx'
import { parseOpts } from './coreutils.jsx'
import { profile } from '../../data/profile.js'
import { activityRows } from '../../data/activity.js'
import lc from '../../data/leetcode-snapshot.json'
import { absPath, getNode, repoAt } from './fs.js'

const pad2 = (n) => String(n).padStart(2, '0')
const clock = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
const tzName = (d) =>
  new Intl.DateTimeFormat(undefined, { timeZoneName: 'short' }).formatToParts(d).find((p) => p.type === 'timeZoneName')?.value ?? ''

function strftime(fmt, d) {
  const day = d.toLocaleString('en-US', { weekday: 'long' })
  const mon = d.toLocaleString('en-US', { month: 'long' })
  const start = new Date(d.getFullYear(), 0, 0)
  const map = {
    Y: d.getFullYear(),
    y: String(d.getFullYear()).slice(2),
    m: pad2(d.getMonth() + 1),
    d: pad2(d.getDate()),
    e: String(d.getDate()).padStart(2),
    H: pad2(d.getHours()),
    I: pad2(d.getHours() % 12 || 12),
    M: pad2(d.getMinutes()),
    S: pad2(d.getSeconds()),
    p: d.getHours() < 12 ? 'AM' : 'PM',
    s: Math.floor(d.getTime() / 1000),
    N: String(d.getMilliseconds() * 1e6).padStart(9, '0'),
    A: day,
    a: day.slice(0, 3),
    B: mon,
    b: mon.slice(0, 3),
    h: mon.slice(0, 3),
    j: String(Math.floor((d - start) / 86400000)).padStart(3, '0'),
    u: d.getDay() || 7,
    w: d.getDay(),
    Z: tzName(d),
    z: (() => {
      const o = -d.getTimezoneOffset()
      return `${o < 0 ? '-' : '+'}${pad2(Math.floor(Math.abs(o) / 60))}${pad2(Math.abs(o) % 60)}`
    })(),
    F: `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`,
    T: clock(d),
    D: `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}/${String(d.getFullYear()).slice(2)}`,
    R: `${pad2(d.getHours())}:${pad2(d.getMinutes())}`,
    n: '\n',
    t: '\t',
    '%': '%',
  }
  return fmt.replace(/%([a-zA-Z%])/g, (m, c) => (c in map ? String(map[c]) : m))
}

function upFor(sh) {
  const mins = Math.max(1, Math.round((Date.now() - sh.vm.bootedAt) / 60000))
  return mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)}:${pad2(mins % 60)}`
}

const totalCommits = () => activityRows.reduce((sum, r) => sum + r.counts.reduce((a, b) => a + b, 0), 0)

const FORTUNES = [
  ['Talk is cheap. Show me the code.', 'Linus Torvalds'],
  ['Programs must be written for people to read, and only incidentally for machines to execute.', 'Harold Abelson'],
  ['Simplicity is prerequisite for reliability.', 'Edsger W. Dijkstra'],
  ['Make it work, make it right, make it fast.', 'Kent Beck'],
  ['There are only two hard things in Computer Science: cache invalidation and naming things.', 'Phil Karlton'],
  ['Premature optimization is the root of all evil.', 'Donald Knuth'],
  ['Any fool can write code that a computer can understand. Good programmers write code that humans can understand.', 'Martin Fowler'],
  [profile.motto, `${profile.first} ${profile.last}`],
]

function bubble(text) {
  const width = Math.min(40, Math.max(...text.split('\n').map((l) => l.length)))
  const words = text.split(/\s+/)
  const rows = []
  let row = ''
  for (const w of words) {
    if ((row + ' ' + w).trim().length > width) {
      rows.push(row)
      row = w
    } else row = (row + ' ' + w).trim()
  }
  rows.push(row)
  const w = Math.max(...rows.map((r) => r.length))
  const lines = [' ' + '_'.repeat(w + 2)]
  if (rows.length === 1) lines.push(`< ${rows[0].padEnd(w)} >`)
  else
    rows.forEach((r, i) => {
      const [l, rr] = i === 0 ? ['/', '\\'] : i === rows.length - 1 ? ['\\', '/'] : ['|', '|']
      lines.push(`${l} ${r.padEnd(w)} ${rr}`)
    })
  lines.push(' ' + '-'.repeat(w + 2))
  return lines
}

/** Startup logs for a package.json script, shaped like the real tools print them. */
function npmScriptLog(pkgName, script, cmd, repo) {
  const head = ['', `> ${pkgName}@0.1.0 ${script}`, `> ${cmd}`, '']
  const stack = repo.stack.join(' ')
  if (cmd === 'next dev' || cmd === 'next start')
    return [
      ...head,
      <>
        {'   '}
        <A>▲ Next.js 15</A>
      </>,
      <>
        {'   - Local:        '}
        <C>http://localhost:3000</C>
      </>,
      ...(cmd === 'next dev' ? ['   - Environments: .env.local'] : []),
      '',
      <V> ✓ Starting...</V>,
      <V> ✓ Ready in {cmd === 'next dev' ? '1874' : '412'}ms</V>,
    ]
  if (cmd === 'next build')
    return [...head, '   ▲ Next.js 15', '', '   Creating an optimized production build ...', <V> ✓ Compiled successfully</V>, <V> ✓ Generating static pages</V>]
  if (cmd === 'next lint') return [...head, <V>✔ No ESLint warnings or errors</V>]
  if (cmd.startsWith('nodemon') || cmd.startsWith('node ')) {
    const watch = cmd.startsWith('nodemon')
      ? [
          <A>[nodemon] to restart at any time, enter `rs`</A>,
          <A>[nodemon] watching path(s): *.*</A>,
          <V>[nodemon] starting `node server.js`</V>,
        ]
      : []
    return [
      ...head,
      ...watch,
      <>
        Server running on port <C>5000</C>
      </>,
      ...(stack.includes('MongoDB') ? ['MongoDB connected'] : []),
      ...(stack.includes('Socket.IO') ? ['Socket.IO ready for connections'] : []),
    ]
  }
  if (cmd === 'vite' || cmd === 'vite preview')
    return [
      ...head,
      <>
        {'  '}
        <V>VITE v5</V> <M>ready in 312 ms</M>
      </>,
      '',
      <>
        {'  ➜  Local:   '}
        <C>{cmd === 'vite' ? 'http://localhost:5173/' : 'http://localhost:4173/'}</C>
      </>,
    ]
  if (cmd === 'vite build') return [...head, 'vite building for production...', <V>✓ built in 2.41s</V>]
  return head
}

function demoNote(repo) {
  return [
    '',
    <M>(simulated: nothing is listening on that port. it runs in your browser.)</M>,
    ...(repo.live
      ? [
          <>
            <M>the real one is live:</M>{' '}
            <a className="a" href={repo.live} target="_blank" rel="noopener noreferrer">
              {repo.live.replace('https://', '')}
            </a>
          </>,
        ]
      : []),
  ]
}

export function createExtras({ theme }) {
  return {
    date: ({ args }) => {
      const d = args.includes('-u') || args.includes('--utc') ? new Date(Date.now() + new Date().getTimezoneOffset() * 60000) : new Date()
      const fmt = args.find((a) => a.startsWith('+'))
      if (fmt) return [strftime(fmt.slice(1), d)]
      if (args.includes('-s') || args.includes('--set')) return { err: ['date: cannot set date: Operation not permitted'] }
      const day = d.toLocaleString('en-US', { weekday: 'short' })
      const mon = d.toLocaleString('en-US', { month: 'short' })
      return [`${day} ${mon} ${String(d.getDate()).padStart(2)} ${clock(d)} ${tzName(d)} ${d.getFullYear()}`]
    },

    cal: () => {
      const d = new Date()
      const first = new Date(d.getFullYear(), d.getMonth(), 1)
      const days = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
      const title = d.toLocaleString('en-US', { month: 'long', year: 'numeric' })
      const out = [' '.repeat(Math.floor((20 - title.length) / 2)) + title, <M>Su Mo Tu We Th Fr Sa</M>]
      let cells = Array(first.getDay()).fill(null)
      const flush = () => {
        out.push(
          <>
            {cells.map((n, i) => (
              <span key={i}>
                {i > 0 && ' '}
                {n === d.getDate() ? <span className="today">{String(n).padStart(2)}</span> : n ? String(n).padStart(2) : '  '}
              </span>
            ))}
          </>,
        )
        cells = []
      }
      for (let n = 1; n <= days; n++) {
        cells.push(n)
        if (cells.length === 7) flush()
      }
      if (cells.length) flush()
      return out
    },

    uptime: ({ sh }) => [` ${clock(new Date())} up ${upFor(sh)},  1 user,  load average: 0.08, 0.03, 0.01`],

    uname: ({ args }) => {
      const { flags } = parseOpts(args)
      if (flags.has('a')) return ['Linux portfolio 6.8.0-react #19 SMP PREEMPT_DYNAMIC x86_64 GNU/Linux']
      if (flags.has('r')) return ['6.8.0-react']
      if (flags.has('n')) return ['portfolio']
      if (flags.has('m')) return ['x86_64']
      return ['Linux']
    },

    neofetch: ({ sh }) => {
      const art = [
        '        .--.      ',
        '       |o_o |     ',
        '       |:_/ |     ',
        '      //   \\ \\    ',
        '     (|     | )   ',
        "    /'\\_   _/`\\   ",
        '    \\___)=(___/   ',
      ]
      const info = [
        <>
          <A>{sh.user}</A>@<A>{sh.vm.hostname}</A>
        </>,
        <M>----------------</M>,
        ['OS', 'PortfolioOS 1.0 (sandboxed Linux in your browser)'],
        ['Host', `Chitkara University · CSE, class of 2027`],
        ['Role', `${profile.badge.short} @ ${profile.badge.org}`],
        ['Uptime', upFor(sh)],
        ['Shell', 'bash 5.2'],
        ['Theme', theme],
        ['Languages', 'JavaScript, TypeScript, Java, Python, C++'],
        ['Repos', `9 solo · ${totalCommits()} commits`],
        ['LeetCode', `${lc.solved.all} solved · ${profile.leetcode.solved} overall`],
        ['Location', profile.location],
      ]
      const rows = Math.max(art.length, info.length)
      const out = []
      for (let i = 0; i < rows; i++) {
        const item = info[i]
        out.push(
          <>
            <C>{art[i] ?? ' '.repeat(18)}</C>
            {Array.isArray(item) ? (
              <>
                <A>{item[0]}</A>: {item[1]}
              </>
            ) : (
              item
            )}
          </>,
        )
      }
      out.push(
        <>
          {' '.repeat(18)}
          <A>███</A>
          <C>███</C>
          <V>███</V>
          <R>███</R>
          <M>███</M>
        </>,
      )
      return out
    },

    node: ({ args }) =>
      args[0] === '-v' || args[0] === '--version'
        ? ['v22.12.0']
        : ['Welcome to Node.js v22.12.0.', <M>the REPL isn&apos;t available here. try: node -v</M>],

    npm: ({ args, sh }) => {
      const [sub, script] = args
      if (sub === '-v' || sub === '--version') return ['10.9.0']
      if (!sub || sub === 'help' || sub === '--help')
        return [
          'npm <command>',
          '',
          'Usage:',
          '  npm install        install all the dependencies',
          '  npm run <script>   run a script (try dev inside ~/projects/aura)',
          '  npm start          start the app',
          '  npm -v             show the version',
        ]

      // npm works from the nearest package.json, which only the Node repos have.
      const root = repoAt(sh.fs, sh.cwd)
      const pkgNode = root && getNode(sh.fs, [...root.segs, 'package.json'])
      if (!pkgNode) {
        const path = `${absPath(root ? root.segs : sh.cwd).replace(/\/$/, '')}/package.json`
        const hint =
          root?.repo.kind === 'spring'
            ? 'this one is Spring Boot. try: mvn spring-boot:run'
            : root
              ? 'this repo is plain Java, no npm here'
              : 'the Node apps live in ~/projects. try: cd ~/projects/aura && npm run dev'
        return {
          err: [
            'npm error code ENOENT',
            'npm error syscall open',
            `npm error path ${path}`,
            'npm error errno -2',
            `npm error enoent Could not read package.json: Error: ENOENT: no such file or directory, open '${path}'`,
            <M>hint: {hint}</M>,
          ],
          code: 254,
        }
      }

      let pkg
      try {
        pkg = JSON.parse(pkgNode.content ?? '')
        if (typeof pkg?.scripts !== 'object' || pkg.scripts === null) pkg.scripts = {}
      } catch (e) {
        return { err: ['npm error code EJSONPARSE', `npm error JSON.parse Invalid package.json: ${e.message}`], code: 1 }
      }
      const { repo } = root
      if (['install', 'i', 'ci', 'add'].includes(sub)) {
        const count = { next: 389, node: 214, vite: 162 }[repo.kind] ?? 200
        return ['', `up to date, audited ${count} packages in 1s`, '', 'found 0 vulnerabilities']
      }
      if ((sub === 'run' || sub === 'run-script') && !script)
        return [
          `Scripts available in ${pkg.name} via \`npm run-script\`:`,
          ...Object.entries(pkg.scripts).flatMap(([k, v]) => [`  ${k}`, `    ${v}`]),
        ]
      const name = sub === 'run' || sub === 'run-script' ? script : sub
      const cmd = Object.hasOwn(pkg.scripts, name) ? String(pkg.scripts[name]) : undefined
      if (!cmd) {
        if (!['start', 'test', 'build', 'dev'].includes(name) && sub !== 'run')
          return { err: [`Unknown command: "${sub}"`, '', 'To see a list of supported npm commands, run:', '  npm help'], code: 1 }
        return { err: [`npm error Missing script: "${name}"`, 'npm error', 'npm error To see a list of scripts, run:', 'npm error   npm run'], code: 1 }
      }
      return [...npmScriptLog(pkg.name, name, cmd, repo), ...demoNote(repo)]
    },

    mvn: ({ args, sh }) => {
      if (args[0] === '-v' || args[0] === '--version') return ['Apache Maven 3.9.9', 'Java version: 17.0.12']
      const repo = repoAt(sh.fs, sh.cwd)?.repo
      if (repo?.kind !== 'spring')
        return {
          err: [
            '[ERROR] The goal you specified requires a project to execute but there is no POM in this directory.',
            <M>hint: the Spring Boot app is in ~/projects/job-portal</M>,
          ],
          code: 1,
        }
      if (!args.some((a) => a.includes('run')))
        return ['[INFO] Scanning for projects...', '[INFO] BUILD SUCCESS', <M>try: mvn spring-boot:run</M>]
      return [
        '[INFO] Scanning for projects...',
        '[INFO] --- spring-boot:3:run (default-cli) @ job-portal ---',
        <>
          <V>INFO</V> Tomcat initialized with port <C>8080</C> (http)
        </>,
        <>
          <V>INFO</V> HikariPool-1 - Start completed.
        </>,
        <>
          <V>INFO</V> Tomcat started on port <C>8080</C> (http) with context path &apos;/&apos;
        </>,
        <>
          <V>INFO</V> Started JobPortalApplication in 3.2 seconds
        </>,
        '',
        <M>(simulated: nothing is listening on that port. it runs in your browser.)</M>,
      ]
    },

    npx: ({ args }) => (args.length ? { err: [`npm error could not determine executable to run: ${args[0]} (offline sandbox)`] } : { err: ['npx: missing command'] }),

    python: ({ args }) =>
      args[0] === '--version' || args[0] === '-V' ? ['Python 3.12.3'] : ['Python 3.12.3', <M>the REPL isn&apos;t available here. try: python3 --version</M>],

    java: ({ args }) =>
      args.some((a) => a.includes('version'))
        ? ['openjdk version "17.0.12" 2024-07-16', 'OpenJDK Runtime Environment (build 17.0.12+7)', 'OpenJDK 64-Bit Server VM (build 17.0.12+7, mixed mode, sharing)']
        : ['Usage: java [options] <mainclass> [args...]', <M>try: java -version</M>],

    docker: ({ args }) => {
      if (args[0] === '--version' || args[0] === '-v') return ['Docker version 27.3.1, build ce12230']
      if (args[0] === 'ps') return [<M>CONTAINER ID   IMAGE     COMMAND   CREATED   STATUS    PORTS     NAMES</M>]
      return { err: ['Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?'] }
    },

    vim: ({ name }) => [
      <R>{name}: you&apos;d never find your way out.</R>,
      <>
        <M>read with</M> <C>cat file</C><M>, write with</M> <C>echo &quot;text&quot; &gt; file</C>
      </>,
    ],

    code: () => [
      <>
        <M>no editor in here, but the source is on GitHub:</M>{' '}
        <a className="a" href={`${profile.github.url}/PORTFOLIO`} target="_blank" rel="noopener noreferrer">
          {profile.github.handle}/PORTFOLIO
        </a>
      </>,
    ],

    make: ({ args, sh }) => {
      // xkcd 149.
      if (args.join(' ') === 'me a sandwich') return [sh.user === 'root' ? 'Okay.' : 'What? Make it yourself.']
      if (!args.length) return { err: ['make: *** No targets specified and no makefile found.  Stop.'], code: 2 }
      return { err: [`make: *** No rule to make target '${args[0]}'.  Stop.`], code: 2 }
    },

    seq: ({ args }) => {
      const nums = args.filter((a) => !/^-[sw]$/.test(a)).map(Number)
      if (!nums.length || nums.some(Number.isNaN)) return { err: ['seq: missing operand', "Try 'seq --help' for more information."] }
      const [first, step, last] = nums.length === 1 ? [1, 1, nums[0]] : nums.length === 2 ? [nums[0], 1, nums[1]] : nums
      if (!step) return { err: ["seq: invalid Zero increment value: '0'"] }
      if (Math.abs((last - first) / step) > 100000) return { err: ['seq: too many numbers (sandbox limit: 100000)'] }
      const out = []
      for (let n = first; step > 0 ? n <= last : n >= last; n += step) out.push(String(Number(n.toFixed(10))))
      return out
    },

    cowsay: ({ args, stdin }) => {
      const text = args.length ? args.join(' ') : (stdin ?? []).join(' ') || 'Moo. Hire Sparsh.'
      return [...bubble(text), '        \\   ^__^', '         \\  (oo)\\_______', '            (__)\\       )\\/\\', '                ||----w |', '                ||     ||']
    },

    fortune: () => {
      const [quote, who] = FORTUNES[Math.floor(Math.random() * FORTUNES.length)]
      return [quote, <M>    — {who}</M>]
    },

    sl: () => [
      <A>{'      ____  ________________________'}</A>,
      <A>{'     |    ||   ship it express  |'}</A>,
      <A>{'  ___|____||____________________|'}</A>,
      <A>{'  (o)--(o)   (o)--(o)   (o)--(o)'}</A>,
      <>
        <M>choo choo. did you mean</M> <C>ls</C><M>?</M>
      </>,
    ],
  }
}
