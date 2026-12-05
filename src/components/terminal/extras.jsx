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

function upFor(sh) {
  const mins = Math.max(1, Math.round((Date.now() - sh.startedAt) / 60000))
  return mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)}:${pad2(mins % 60)}`
}

const SANDBOX = <M>(simulated: this terminal runs in your browser)</M>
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
    date: () => {
      const d = new Date()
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

    hostname: () => ['portfolio'],
    id: () => ['uid=1000(sparsh) gid=1000(sparsh) groups=1000(sparsh),100(developers)'],
    who: () => [`sparsh   ttys001      ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`],

    env: ({ sh }) => Object.entries(sh.env).map(([k, v]) => `${k}=${v}`),
    printenv: ({ args, sh }) =>
      args.length ? args.filter((k) => k in sh.env).map((k) => sh.env[k]) : Object.entries(sh.env).map(([k, v]) => `${k}=${v}`),
    export: ({ args, sh }) => {
      if (!args.length) return Object.entries(sh.env).map(([k, v]) => `declare -x ${k}="${v}"`)
      for (const a of args) {
        const [k, ...v] = a.split('=')
        if (!/^[A-Za-z_]\w*$/.test(k)) return { err: [`bash: export: \`${a}': not a valid identifier`] }
        if (v.length) sh.env[k] = v.join('=')
      }
      return []
    },
    unset: ({ args, sh }) => {
      args.forEach((k) => delete sh.env[k])
      return []
    },

    alias: ({ args, sh }) => {
      if (!args.length) return Object.entries(sh.aliases).map(([k, v]) => `alias ${k}='${v}'`)
      const out = []
      const text = args.join(' ')
      const m = /^([\w.-]+)=(.*)$/s.exec(text)
      if (m) sh.aliases[m[1]] = m[2]
      else for (const a of args) out.push(a in sh.aliases ? `alias ${a}='${sh.aliases[a]}'` : `bash: alias: ${a}: not found`)
      return out
    },
    unalias: ({ args, sh }) => {
      for (const a of args) {
        if (!(a in sh.aliases)) return { err: [`bash: unalias: ${a}: not found`] }
        delete sh.aliases[a]
      }
      return []
    },

    history: ({ args, sh }) => {
      if (args[0] === '-c') {
        sh.history.length = 0
        return []
      }
      const n = Number(args[0]) || sh.history.length
      const start = Math.max(0, sh.history.length - n)
      return sh.history.slice(start).map((h, i) => (
        <>
          <M>{String(start + i + 1).padStart(5)}</M>
          {'  '}
          {h}
        </>
      ))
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
          <A>sparsh</A>@<A>portfolio</A>
        </>,
        <M>----------------</M>,
        ['OS', 'PortfolioOS 1.0 (React 19 + Vite 7)'],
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

    ps: ({ args }) => {
      const rows = [
        ['1', 'init'],
        ['1042', 'bash'],
        ['1337', 'node vite --port 5173'],
        ['2024', 'curiosity --daemon'],
        ['2025', 'leetcode --daily'],
        ['4004', 'ps'],
      ]
      const all = args.some((a) => a.includes('a') || a.includes('e'))
      return [<M>{'  PID TTY          TIME CMD'}</M>, ...(all ? rows : rows.slice(1, 2).concat(rows.slice(-1))).map(([pid, cmd]) => `${pid.padStart(5)} ttys001  00:00:0${cmd.length % 10} ${cmd}`)]
    },

    top: ({ sh }) => [
      `top - ${clock(new Date())} up ${upFor(sh)},  1 user,  load average: 0.08, 0.03, 0.01`,
      'Tasks:   6 total,   2 running,   4 sleeping',
      '',
      <M>{'  PID USER      %CPU %MEM COMMAND'}</M>,
      ' 2025 sparsh    42.0  8.1 leetcode --daily',
      ' 1337 sparsh    31.5 12.4 node vite --port 5173',
      ' 2024 sparsh    18.2  3.3 curiosity --daemon',
      '  777 sparsh     6.6  1.0 coffee --refill',
      '    1 root       0.0  0.1 init',
      SANDBOX,
    ],

    kill: ({ args }) => {
      const pid = args.find((a) => !a.startsWith('-'))
      if (!pid) return { err: ['kill: usage: kill [-s sigspec | -n signum | -sigspec] pid'] }
      if (pid === '2024') return { err: ['bash: kill: (2024) - Operation not permitted: curiosity cannot be killed'] }
      return { err: [`bash: kill: (${pid}) - Operation not permitted`] }
    },

    df: () => [
      <M>Filesystem      Size  Used Avail Use% Mounted on</M>,
      'portfolio-fs    9.0G  6.6G  2.4G  73% /',
      'tmpfs           512M     0  512M   0% /tmp',
    ],
    free: () => [
      <M>{'               total        used        free'}</M>,
      'Mem:            16Gi        11Gi       5.0Gi',
      'Swap:          2.0Gi          0B       2.0Gi',
    ],

    ping: ({ args }) => {
      const host = args.find((a) => !a.startsWith('-'))
      if (!host) return { err: ['ping: usage error: Destination address required'], code: 2 }
      const times = [0, 1, 2, 3].map(() => (18 + Math.random() * 14).toFixed(1))
      return [
        `PING ${host}: 56 data bytes`,
        ...times.map((t, i) => `64 bytes from ${host}: icmp_seq=${i} ttl=56 time=${t} ms`),
        `--- ${host} ping statistics ---`,
        '4 packets transmitted, 4 packets received, 0.0% packet loss',
        SANDBOX,
      ]
    },

    curl: ({ args }) =>
      args.length
        ? {
            err: [`curl: (7) Failed to connect to ${args.find((a) => !a.startsWith('-')) ?? 'host'}: network is sandboxed here`],
            out: [
              <>
                <M>to visit a project, try</M> <C>open aura</C> <M>or</M> <C>gh browse</C>
              </>,
            ],
            code: 7,
          }
        : { err: ["curl: try 'curl --help' for more information"], code: 2 },

    ssh: ({ args }) => ({
      err: [`ssh: connect to host ${args.find((a) => !a.startsWith('-')) ?? 'localhost'} port 22: Connection refused`],
      out: [<M>this is a portfolio, not a server. try contact instead.</M>],
      code: 255,
    }),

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

      const pkg = JSON.parse(pkgNode.content)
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
      const cmd = pkg.scripts[name]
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

    exit: () => [
      'logout',
      <>
        <M>there is no escape. but you can always</M> <C>contact</C> <M>me 🙂</M>
      </>,
    ],

    reboot: ({ name }) => ({ err: [`${name}: must be superuser.`] }),

    make: ({ args }) => {
      if (args.join(' ') === 'me a sandwich') return ['What? Make it yourself.']
      if (!args.length) return { err: ['make: *** No targets specified and no makefile found.  Stop.'], code: 2 }
      return { err: [`make: *** No rule to make target '${args[0]}'.  Stop.`], code: 2 }
    },

    sleep: () => [],
    true: () => [],
    false: () => ({ code: 1 }),

    seq: ({ args }) => {
      const nums = args.map(Number)
      if (!nums.length || nums.some(Number.isNaN)) return { err: ['seq: missing operand'] }
      const [first, last] = nums.length === 1 ? [1, nums[0]] : nums
      const out = []
      for (let n = first; n <= last && out.length < 500; n++) out.push(String(n))
      return out
    },

    yes: ({ args }) => [...Array(12).fill(args.join(' ') || 'y'), <M>^C</M>],

    base64: ({ args, stdin }) => {
      const decode = args.includes('-d') || args.includes('--decode')
      const text = (stdin ?? []).join('\n')
      try {
        if (decode) return [new TextDecoder().decode(Uint8Array.from(atob(text.trim()), (c) => c.charCodeAt(0))).replace(/\n$/, '')]
        return [btoa(String.fromCharCode(...new TextEncoder().encode(text + '\n')))]
      } catch {
        return { err: ['base64: invalid input'] }
      }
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
