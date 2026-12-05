import { A, C, M, R, V } from './spans.jsx'
import { profile } from '../../data/profile.js'
import { archive } from '../../data/projects.js'
import { asset, downloadFile, openExternal } from '../../lib/browser.js'
import { THEMES } from '../../hooks/useTheme.js'
import lc from '../../data/leetcode-snapshot.json'
import { coreutils } from './coreutils.jsx'
import { activity, createGit } from './git.jsx'
import { createExtras } from './extras.jsx'
import { getNode, resolvePath, repoName } from './fs.js'

const OPENABLE = ['aura', 'wow', 'educonnect', 'carecall', 'chat', 'job-portal']

const PORTFOLIO_HELP = [
  ['whoami', '', 'who I am'],
  ['projects', '', 'what I have built'],
  ['open', '<name>', 'jump to a project'],
  ['activity', '', 'how consistently I build'],
  ['skills', '', 'my stack'],
  ['experience', '', 'where I have worked'],
  ['dsa', '', 'problem solving + LeetCode'],
  ['cloc', '', 'lines of code'],
  ['theme', '<name>', 'amber, green or paper'],
  ['resume', '', 'download my resume (PDF)'],
  ['contact', '', 'how to reach me'],
]

const SHELL_HELP = [
  ['files', 'ls cd pwd tree cat find file stat du touch mkdir rm rmdir cp mv'],
  ['text', 'echo grep head tail wc sort uniq rev base64'],
  ['git', 'git status · log · branch · add · commit · push (in ~/projects/*) · gh repo list'],
  ['system', 'date cal uptime uname history alias env export which type man neofetch ps top df'],
  ['dev', 'npm run dev · npm start · mvn · node python java docker vim'],
  ['fun', 'cowsay fortune sl yes make sudo'],
]

// Manual pages: [synopsis, description]. Also drives `which` and `type`.
const MAN = {
  ls: ['ls [-laAh1] [path...]', 'List directory contents. -l long format, -a include hidden files, -h human sizes.'],
  cd: ['cd [dir | - | ~]', 'Change the working directory. `cd -` returns to the previous one.'],
  pwd: ['pwd', 'Print the full path of the working directory.'],
  tree: ['tree [-a] [-L depth] [dir]', 'Show a directory and everything inside it as a tree.'],
  cat: ['cat [-n] [file...]', 'Print files (or standard input). -n numbers the lines.'],
  head: ['head [-n N] [file...]', 'Print the first N lines (default 10).'],
  tail: ['tail [-n N] [file...]', 'Print the last N lines (default 10).'],
  grep: ['grep [-invclr] pattern [file...]', 'Print lines matching a regular expression. -i ignore case, -n line numbers, -v invert, -c count, -l file names, -r recurse.'],
  wc: ['wc [-lwc] [file...]', 'Count lines, words and bytes.'],
  sort: ['sort [-rnu] [file...]', 'Sort lines. -r reverse, -n numeric, -u unique.'],
  uniq: ['uniq [-c] [file...]', 'Collapse repeated adjacent lines. -c prefixes counts.'],
  rev: ['rev [file...]', 'Reverse each line.'],
  echo: ['echo [text...]', 'Print text. $VARS expand; redirect with > or >>.'],
  touch: ['touch file...', 'Create empty files (in ~ or /tmp) or update their time.'],
  mkdir: ['mkdir [-p] dir...', 'Create directories.'],
  rm: ['rm [-rf] path...', 'Remove files you created. The portfolio itself is read-only.'],
  rmdir: ['rmdir dir...', 'Remove empty directories.'],
  cp: ['cp [-r] src dest', 'Copy files and directories.'],
  mv: ['mv src dest', 'Move or rename files you created.'],
  find: ['find [path] [-name pattern] [-type f|d]', 'Search for files below a directory.'],
  file: ['file path...', 'Describe what kind of file something is.'],
  stat: ['stat path...', 'Show size, type and modification time.'],
  du: ['du [path]', 'Total size of a directory.'],
  git: ['git <command> [args]', 'Version control. Each folder in ~/projects is a repo: cd into one, then try status, log, branch, remote -v, add, commit -m, push.'],
  activity: ['activity', 'Commits across all my repos, month after month.'],
  npm: ['npm <install | run dev | start>', 'Run a project the way I would. Works inside ~/projects/<repo>.'],
  gh: ['gh <command>', 'GitHub CLI: gh repo list, gh repo view <name>, gh browse.'],
  date: ['date', 'Print the current date and time.'],
  cal: ['cal', 'Show this month with today highlighted.'],
  uptime: ['uptime', 'How long this terminal has been open.'],
  uname: ['uname [-a]', 'Print system information.'],
  history: ['history [-c] [N]', 'List previous commands. Re-run with !! or !N.'],
  alias: ['alias [name=value]', 'List or define aliases.'],
  env: ['env', 'Print environment variables.'],
  export: ['export NAME=value', 'Set an environment variable.'],
  which: ['which command...', 'Show where a command lives.'],
  type: ['type command...', 'Describe how a name would be interpreted.'],
  man: ['man command', 'Show the manual page for a command.'],
  neofetch: ['neofetch', 'System information, with a logo.'],
  ps: ['ps [aux]', 'List running processes.'],
  top: ['top', 'Show what is using the CPU right now.'],
  clear: ['clear', 'Clear the screen (also Ctrl+L).'],
  open: ['open <project | file | url>', 'Jump to a project on the page, open the resume or a link.'],
  theme: ['theme [amber | green | paper]', 'Change the colour theme.'],
  resume: ['resume', 'Download my resume as a PDF.'],
  whoami: ['whoami', 'Who I am.'],
  projects: ['projects', 'What I have built.'],
  sudo: ['sudo command', 'Run a command as root. Try sudo hire sparsh.'],
  cowsay: ['cowsay [text]', 'A talking cow.'],
  fortune: ['fortune', 'A random programming quote.'],
  help: ['help', 'List the commands.'],
}

const BUILTINS = ['cd', 'pwd', 'echo', 'history', 'alias', 'unalias', 'export', 'unset', 'type', 'help', 'exit', 'true', 'false']

const PROJECT_LIST = [
  ['aura/', 'Instagram-style social app', true],
  ['wow/', 'Jira-style workspace', true],
  ['educonnect/', 'student–mentor platform', true],
  ['carecall/', 'telemedicine platform', true],
  ['chat/', 'private messenger + AI', true],
  ['job-portal/', 'Spring Boot hiring app', false],
]

const CLOC = [
  ['JavaScript', '217', '21,353'],
  ['TypeScript', '143', '8,093'],
  ['CSS + HTML', '26', '2,117'],
  ['Java', '14', '503'],
  ['Prisma', '2', '228'],
]

const clocRow = ([lang, files, lines]) => `${lang.padEnd(12)}${files.padStart(6)}${lines.padStart(9)}`

/**
 * Builds the terminal's commands. Each command gets { args, stdin, piped, sh }
 * and returns the lines to print (strings or React nodes), or
 * { out, err, code } when it needs to report an error.
 */
export function createCommands({ theme, setTheme, focusProject, jumpTo, isMac }) {
  const live = (
    <A>
      ●<span className="lw"> live</span>
    </A>
  )

  const commands = {
    help: () => [
      <A>portfolio</A>,
      ...PORTFOLIO_HELP.map(([name, arg, desc]) => (
        <>
          {'  '}
          <C>{name}</C>
          {arg && <> <M>{arg}</M></>}
          {' '.repeat(Math.max(1, 15 - name.length - (arg ? arg.length + 1 : 0)))}
          {desc}
        </>
      )),
      '',
      <>
        <A>shell</A> <M>(man &lt;command&gt; for details)</M>
      </>,
      ...SHELL_HELP.map(([group, list]) => (
        <>
          {'  '}
          <V>{group.padEnd(8)}</V>
          {list}
        </>
      )),
      '',
      <M>Tab completes · ↑/↓ history · Ctrl+L clears · Ctrl+C cancels</M>,
      <M>pipes (|), &amp;&amp;, ||, ; and &gt; redirects all work: cat skills.txt | grep React</M>,
      <>
        <M>tip: press</M> <A>{isMac ? '⌘K' : 'Ctrl K'}</A> <M>anywhere to jump around</M>
      </>,
    ],

    man: ({ args, sh }) => {
      const name = args[0]?.toLowerCase()
      if (!name) return { err: ['What manual page do you want?', "For example, try 'man man'."] }
      if (sh.aliases[name]) return [`${name} is an alias for '${sh.aliases[name]}'. Try: man ${sh.aliases[name].split(' ')[0]}`]
      const page = MAN[ALIASES[name] ?? name]
      if (!page) return { err: [`No manual entry for ${name}`], code: 16 }
      return [
        <M>{`${name.toUpperCase()}(1)`.padEnd(24)}User Commands</M>,
        '',
        <A>NAME</A>,
        `       ${name} - ${page[1].split('. ')[0].replace(/\.$/, '')}`,
        '',
        <A>SYNOPSIS</A>,
        <>
          {'       '}
          <C>{page[0]}</C>
        </>,
        '',
        <A>DESCRIPTION</A>,
        `       ${page[1]}`,
      ]
    },

    which: ({ args, sh, commands: all }) => {
      const out = []
      let code = 0
      for (const a of args) {
        if (sh.aliases[a]) out.push(`${a}: aliased to ${sh.aliases[a]}`)
        else if (BUILTINS.includes(a)) out.push(`${a}: shell built-in command`)
        else if (Object.hasOwn(all, a)) out.push(`/bin/${a}`)
        else {
          out.push(`which: no ${a} in (${sh.env.PATH})`)
          code = 1
        }
      }
      return { out, code }
    },

    type: ({ args, sh, commands: all }) => {
      const out = []
      const err = []
      for (const a of args) {
        if (sh.aliases[a]) out.push(`${a} is aliased to \`${sh.aliases[a]}'`)
        else if (BUILTINS.includes(a)) out.push(`${a} is a shell builtin`)
        else if (Object.hasOwn(all, a)) out.push(`${a} is /bin/${a}`)
        else err.push(`bash: type: ${a}: not found`)
      }
      return { out, err }
    },

    clear: () => ({ clear: true }),

    whoami: () => [
      <A>{`${profile.first} ${profile.last}`}</A>,
      `Full-stack engineer, SDE intern at ${profile.badge.org}`,
      <M>CSE at Chitkara University, class of 2027</M>,
    ],

    projects: () => [
      ...PROJECT_LIST.map(([dir, desc, isLive]) => (
        <>
          <C>{dir.padEnd(13)}</C>
          {isLive ? desc.padEnd(28) : desc}
          {isLive && live}
        </>
      )),
      <>
        <M>type</M> <C>open aura</C> <M>to jump to one, or</M> <C>cd projects</C> <M>to browse</M>
      </>,
    ],

    experience: () => [
      <>
        <A>now </A>  SDE Intern, Bajaj Finserv Health
      </>,
      <M>      React + TypeScript portal features, prod triage via HyperDX</M>,
      <>
        <A>2024</A>  Dev Team, Apple Student Community
      </>,
      <M>      5+ projects, 500+ users, 10-member team</M>,
      <>
        <A>2027</A>  B.E. CSE, Chitkara University (CGPA 9.0)
      </>,
    ],

    skills: () => [
      <>
        <V>lang </V>  JavaScript TypeScript Java Python C++
      </>,
      <>
        <V>front</V>  React Next.js Redux Zustand Tailwind
      </>,
      <>
        <V>back </V>  Node Express Hono Spring Boot Socket.IO
      </>,
      <>
        <V>data </V>  MongoDB PostgreSQL MySQL Prisma
      </>,
    ],

    cloc: () => [
      <M>{clocRow(['language', 'files', 'lines'])}</M>,
      ...CLOC.map(clocRow),
      <A>{clocRow(['SUM', '344', '25,974'])}</A>,
    ],

    theme: ({ args }) => {
      const name = (args[0] || '').toLowerCase()
      if (setTheme(name)) {
        return [
          <>
            theme set to <A>{name}</A>
          </>,
        ]
      }
      return [
        <>
          <M>current theme:</M> <A>{theme}</A>
        </>,
        <>
          <M>try:</M>{' '}
          {Object.keys(THEMES).map((t, i) => (
            <span key={t}>
              {i > 0 && ', '}
              <C>theme {t}</C>
            </span>
          ))}
        </>,
      ]
    },

    contact: () => [
      <>
        email{'     '}
        <A>{profile.email}</A>
      </>,
      <>
        linkedin{'  '}
        <a className="a" href={profile.linkedin.url}>
          {profile.linkedin.handle}
        </a>
      </>,
      <>
        github{'    '}
        <a className="a" href={profile.github.url}>
          {profile.github.handle}
        </a>
      </>,
      <>
        leetcode{'  '}
        <a className="a" href={profile.leetcode.url}>
          {profile.leetcode.handle}
        </a>
      </>,
    ],

    motto: () => [<A>{profile.motto}</A>],

    dsa: () => [
      <>
        <R>♥</R> DSA: <A>{profile.leetcode.solved}</A> problems solved across platforms
      </>,
      <>
        <M>leetcode:</M> <A>{lc.solved.all}</A> solved <M>·</M> <V>{lc.solved.easy}</V> easy <M>·</M>{' '}
        <A>{lc.solved.medium}</A> medium <M>·</M> <R>{lc.solved.hard}</R> hard
      </>,
      <>
        <M>longest streak</M> <A>{lc.streak.max} days</A> <M>· active</M> <A>{lc.activeDays}</A>{' '}
        <M>days this year</M>
      </>,
      <>
        <M>live stats:</M> <C>g l</C> <M>or scroll to the leetcode section</M>
      </>,
      <>
        <M>most days on</M>{' '}
        <a className="a" href={profile.leetcode.url} target="_blank" rel="noopener noreferrer">
          leetcode.com/u/{profile.leetcode.handle}
        </a>
      </>,
    ],

    resume: () => {
      setTimeout(() => downloadFile(profile.resume.file), 250)
      return [
        <>
          downloading <C>{profile.resume.file}</C>… <M>(updated {profile.resume.updated})</M>
        </>,
        <>
          <M>no download?</M>{' '}
          <a className="a" href={asset(profile.resume.file)} target="_blank" rel="noopener noreferrer">
            open the PDF
          </a>
        </>,
      ]
    },

    // sudo never fails silently: one easter egg gets through, everything else
    // is refused the way a real box refuses a user outside sudoers.
    sudo: ({ args }) => {
      const text = args.join(' ')
      if (!args.length) return { err: ['usage: sudo -h | -K | -k | -V', 'usage: sudo [-u user] command'], code: 1 }
      if (/\bhire\b/.test(text))
        return [
          <M>[sudo] password for recruiter: ********</M>,
          <>
            <A>Access granted.</A> Sparsh has been added to your shortlist.
          </>,
          <>
            <M>next step:</M> <C>resume</C> <M>or</M> <C>contact</C>
          </>,
        ]
      if (text === 'make me a sandwich') return ['Okay.']
      if (['su', '-i', '-s', 'bash', 'sh', '-l'].includes(args[0])) return { err: ['sudo: a password is required'] }
      const out = [
        <M>[sudo] password for sparsh: ********</M>,
        'sparsh is not in the sudoers file.  This incident will be reported.',
      ]
      if (args[0] === 'rm' && /-\w*r\w*f|-\w*f\w*r/.test(text))
        out.push(<M>(even root couldn&apos;t delete this portfolio. it took months to build 🙂)</M>)
      else out.push(<M>(the one sudo that works: sudo hire sparsh)</M>)
      return { err: out, code: 1 }
    },

    activity: () => activity(),

    open: ({ args, sh }) => {
      const raw = args[0] || ''
      if (!raw) return { err: ['usage: open <project | file | url>'] }
      if (/^https?:\/\//.test(raw)) {
        setTimeout(() => openExternal(raw), 200)
        return [<>opening <C>{raw}</C>…</>]
      }
      const sites = { github: profile.github.url, linkedin: profile.linkedin.url, leetcode: profile.leetcode.url }
      if (sites[raw.toLowerCase()]) {
        setTimeout(() => openExternal(sites[raw.toLowerCase()]), 200)
        return [<>opening <C>{raw.toLowerCase()}</C>…</>]
      }

      // A path: the resume PDF or a project folder.
      const segs = resolvePath(sh.cwd, raw.replace(/^~/, sh.env.HOME))
      const node = getNode(sh.fs, segs)
      if (node?.binary) {
        setTimeout(() => downloadFile(profile.resume.file), 250)
        return [<>opening <C>{segs[segs.length - 1]}</C>…</>]
      }
      const name = (node?.repo ? segs[segs.length - 1] : raw.toLowerCase().replace(/\/$/, '').split('/').pop()).replace('aura++', 'aura')

      if (name === 'activity') {
        setTimeout(() => jumpTo('activity'), 250)
        return [
          <>
            opening <C>activity</C>…
          </>,
        ]
      }
      if (OPENABLE.includes(name)) {
        setTimeout(() => focusProject(`p-${name}`), 250)
        return [
          <>
            opening <C>{name}/</C>…
          </>,
        ]
      }
      const other = archive.find((e) => repoName(e.name) === name)
      if (other) {
        setTimeout(() => openExternal(other.live ?? other.code), 200)
        return [<>opening <C>{name}</C> <M>in a new tab…</M></>]
      }
      if (node?.type === 'file') return coreutils.cat({ args: [raw], sh, piped: false })
      return {
        err: [<R>open: no project named &quot;{name}&quot;</R>],
        out: [
          <>
            <M>try:</M>{' '}
            {OPENABLE.map((p, i) => (
              <span key={p}>
                {i > 0 && ' '}
                <C>{p}</C>
              </span>
            ))}
          </>,
        ],
      }
    },
  }

  Object.assign(commands, coreutils, createGit(), createExtras({ theme }))

  for (const [alias, target] of Object.entries(ALIASES)) commands[alias] = commands[target]
  return commands
}

// Other names for the same command.
const ALIASES = {
  cv: 'resume',
  leetcode: 'dsa',
  lc: 'dsa',
  less: 'cat',
  more: 'cat',
  vi: 'vim',
  nvim: 'vim',
  nano: 'vim',
  emacs: 'vim',
  logout: 'exit',
  shutdown: 'reboot',
  halt: 'reboot',
  poweroff: 'reboot',
  htop: 'top',
  python3: 'python',
  pip: 'python',
  javac: 'java',
  wget: 'curl',
  fastfetch: 'neofetch',
  'xdg-open': 'open',
  reset: 'clear',
  '?': 'help',
}
