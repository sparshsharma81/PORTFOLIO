import { A, C, M, R, V } from './spans.jsx'
import { profile } from '../../data/profile.js'
import { archive } from '../../data/projects.js'
import { asset, downloadFile, openExternal } from '../../lib/browser.js'
import { THEMES } from '../../hooks/useTheme.js'
import lc from '../../data/leetcode-snapshot.json'
import { coreutils } from './coreutils.jsx'
import { activity, createGit } from './git.jsx'
import { createExtras } from './extras.jsx'
import { createSystem } from './system.jsx'
import { SANDBOX_PASSWORD, accounts, bootProblem, lookup, repoName } from './fs.js'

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
  ['files', 'ls cd pwd tree cat less find file stat du touch mkdir rm cp mv ln chmod chown'],
  ['text', 'echo printf grep sed awk cut tr sort uniq wc head tail tee xargs diff base64'],
  ['shell', 'pipes | && || ; & > >> 2>&1 < $(...) $((...)) for while if case functions'],
  ['users', 'sudo su passwd id whoami adduser usermod userdel groups who'],
  ['system', 'ps top kill jobs systemctl df free lsblk mount uname uptime reboot shutdown'],
  ['network', 'ping curl wget ssh nc nmap ip ifconfig netstat (offline: localhost only)'],
  ['git/dev', 'git gh npm node python java mvn docker vim'],
  ['danger', 'dd mkfs shred apt remove  ·  restore rolls the VM back'],
  ['fun', 'cowsay fortune sl yes neofetch cal'],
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
  alias: ['alias [name=value]', 'List or define aliases.'],
  env: ['env', 'Print environment variables.'],
  export: ['export NAME=value', 'Set an environment variable.'],
  which: ['which command...', 'Show where a command lives.'],
  type: ['type command...', 'Describe how a name would be interpreted.'],
  man: ['man command', 'Show the manual page for a command.'],
  neofetch: ['neofetch', 'System information, with a logo.'],
  top: ['top', 'Show what is using the CPU right now.'],
  clear: ['clear', 'Clear the screen (also Ctrl+L).'],
  open: ['open <project | file | url>', 'Jump to a project on the page, open the resume or a link.'],
  theme: ['theme [amber | green | paper]', 'Change the colour theme.'],
  resume: ['resume', 'Download my resume as a PDF.'],
  whoami: ['whoami', 'Who I am.'],
  projects: ['projects', 'What I have built.'],
  cowsay: ['cowsay [text]', 'A talking cow.'],
  fortune: ['fortune', 'A random programming quote.'],
  help: ['help', 'List the commands.'],
  chmod: ['chmod [-R] mode file...', 'Change file mode bits: octal (755) or symbolic (u+x, go-w, a=r). Only the owner or root may.'],
  chown: ['chown [-R] user[:group] file...', 'Change file owner and group. Only root may give files away.'],
  ln: ['ln [-sf] target [link]', 'Make links between files. -s makes a symbolic link.'],
  sed: ['sed [-nEi] [-e script] [file...]', 'Stream editor: s/re/repl/g, d, p, q, line and /regex/ addresses. -i edits in place.'],
  awk: ['awk [-F fs] [-v var=val] program [file...]', "Pattern scanning and processing: awk -F: '{print $1}' /etc/passwd"],
  cut: ['cut -d delim -f list [file...]', 'Print selected fields or characters of each line.'],
  tr: ['tr [-ds] set1 [set2]', 'Translate or delete characters: echo hi | tr a-z A-Z'],
  tee: ['tee [-a] file...', 'Copy standard input to files and to standard output. sudo tee writes where > cannot.'],
  xargs: ['xargs [-n N] [-I {}] [command]', 'Build command lines from standard input.'],
  diff: ['diff [-u] file1 file2', 'Compare files line by line.'],
  sudo: ['sudo [-i | -s | -u user] [command]', `Run a command as root. Your password is ${SANDBOX_PASSWORD}. Also try: sudo -l, sudo -k, and sudo hire sparsh.`],
  su: ['su [-] [user]', 'Switch user. root has no password until you set one (sudo passwd root).'],
  passwd: ['passwd [user]', 'Change a password (stored, hashed, in /etc/shadow).'],
  kill: ['kill [-SIGNAL] pid | %job', 'Send a signal. kill -9 $$ ends your shell; as root, kill -9 -1 ends everything.'],
  ps: ['ps [aux]', 'Report a snapshot of the current processes.'],
  jobs: ['jobs [-l]', 'List background jobs started with &.'],
  systemctl: ['systemctl [status | start | stop | restart] unit', 'Control services: ssh, nginx, cron.'],
  reboot: ['reboot', 'Reboot the VM (as root). Your changes to the disk survive a reboot; a broken disk does not boot.'],
  shutdown: ['shutdown [-r | -h] [now | +MIN] | -c', 'Power off or reboot, now or later.'],
  dd: ['dd if=src of=dst [bs=N] [count=N] [status=progress]', 'Copy and convert raw data. dd of=/dev/sda as root wipes the disk.'],
  mkfs: ['mkfs.ext4 [-F] device', 'Make a filesystem. Refuses a mounted disk unless forced twice.'],
  apt: ['apt [install | remove | purge | list | update] pkg', 'Package manager. Offline: it can only reinstall what is cached.'],
  ping: ['ping [-c N] host', 'Send ICMP echo requests. This VM has no network: only localhost answers.'],
  curl: ['curl [-o file] [-I] url', 'Transfer a URL. Only http://localhost (nginx) answers inside the sandbox.'],
  ssh: ['ssh [user@]host', 'OpenSSH client. ssh localhost works while sshd runs.'],
  nc: ['nc [-l] [-p port] [host port]', 'Netcat (OpenBSD flavour: no -e).'],
  nmap: ['nmap host', 'Port scanner. Try nmap localhost.'],
  history: ['history [-c] [N]', 'List previous commands. Re-run with !!, !N or !prefix; !$ is the last argument.'],
  restore: ['restore', 'Sandbox builtin: throw this VM away and boot a fresh copy. Always works.'],
  bash: ['bash [-c cmd | script]', 'Run a script or a command, or start a nested shell (exit to leave).'],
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
    help: ({ sh }) => [
      ...(sh.vm.corrupt || bootProblem(sh.vm)
        ? [
            <span className="r">this VM is broken (you broke it). builtins like cd, echo and pwd still work.</span>,
            <>
              <M>run</M> <C>restore</C> <M>to roll everything back.</M>
            </>,
            '',
          ]
        : []),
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
      <M>Tab completes · ↑/↓ history · Ctrl+C interrupts · Ctrl+D ends input · Ctrl+L clears</M>,
      <>
        <A>sandbox</A>{' '}
        <M>
          a real Linux shell in a throwaway VM: nothing here can touch your computer or this site. sudo password:
        </M>{' '}
        <C>{SANDBOX_PASSWORD}</C>
      </>,
      <>
        <M>{'        '}break it on purpose (sudo rm -rf --no-preserve-root /, :(){'{'} :|:&amp; {'}'};:, sudo dd if=/dev/zero of=/dev/sda), then</M>{' '}
        <C>restore</C>
      </>,
      <>
        <M>tip: press</M> <A>{isMac ? '⌘K' : 'Ctrl K'}</A> <M>anywhere to jump around</M>
      </>,
    ],

    man: ({ args, sh }) => {
      const name = args.find((a) => !a.startsWith('-'))?.toLowerCase()
      if (args.includes('-k')) return [`${name ?? ''}: nothing appropriate.`]
      if (!name) return { err: ['What manual page do you want?', "For example, try 'man man'."] }
      if (Object.hasOwn(sh.aliases, name)) return [`${name} is an alias for '${sh.aliases[name]}'. Try: man ${sh.aliases[name].split(' ')[0]}`]
      const key = Object.hasOwn(ALIASES, name) ? ALIASES[name] : name
      const page = Object.hasOwn(MAN, key) ? MAN[key] : null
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

    clear: () => ({ clear: true }),
    test: async ({ args, rt, ctx }) => ({ code: await rt.builtins.test(args, ctx) }),
    '[': async ({ args, rt, ctx }) => ({ code: await rt.builtins['['](args, ctx) }),
    true: () => [],
    false: () => ({ code: 1 }),

    // The portfolio's whoami introduces me; scripts and other users get the real answer.
    whoami: ({ sh, piped }) => {
      if (!accounts(sh).users[sh.user]) return { err: [`whoami: cannot find name for user ID ${sh.user === 'root' ? 0 : 1000}`] }
      if (piped || sh.user !== 'sparsh') return [sh.user]
      return [
      <A>{`${profile.first} ${profile.last}`}</A>,
      `Full-stack engineer, SDE intern at ${profile.badge.org}`,
      <M>CSE at Chitkara University, class of 2027</M>,
      ]
    },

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
      const found = lookup(sh, raw.replace(/^~/, sh.env.HOME ?? ''))
      const segs = found.segs
      const node = found.node
      if (node?.pdf) {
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
      if (node?.type === 'file') return [<M>{raw} is a file, not a project. read it with: cat {raw}</M>]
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

  Object.assign(commands, coreutils, createGit(), createExtras({ theme }), createSystem())

  for (const [alias, target] of Object.entries(ALIASES)) if (commands[target]) commands[alias] = commands[target]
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
  python3: 'python',
  pip: 'python',
  javac: 'java',
  egrep: 'grep',
  fgrep: 'grep',
  fastfetch: 'neofetch',
  'xdg-open': 'open',
  reset: 'clear',
  '?': 'help',
}
