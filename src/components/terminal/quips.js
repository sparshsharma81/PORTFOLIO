// The terminal's running commentary. After a command runs (with its real
// output), the first rule that matches adds one comment, printed like a
// code comment: // nice try. `Backticks` become highlighted commands.
//
// Each rule sees:
//   line    the command line as typed
//   code    its exit status
//   effect  what the machine is about to do (forkbomb, panic, reboot…), if anything
//   events  what commands reported (sudo-fail, rm-portfolio, not-found:hydra…)
//   before / after   { user, broken, corrupt } around the command
//   misses  how many "command not found" in a row

import { SANDBOX_PASSWORD } from './fs.js'

const HACK_TOOLS = new Set(
  'hydra msfconsole metasploit msfvenom sqlmap john hashcat aircrack-ng nikto wireshark tshark burpsuite gobuster dirb dirbuster wpscan responder mimikatz hack hacker hackme exploit crack virus malware ddos botnet beef-xss setoolkit crackmapexec enum4linux'.split(
    ' ',
  ),
)

const has = (ctx, tag) => ctx.events.includes(tag)
const missing = (ctx) => ctx.events.filter((e) => e.startsWith('not-found:')).map((e) => e.slice(10))

export const RULES = [
  // ---------- the big ones (shown once the VM is back) ----------
  {
    id: 'forkbomb',
    test: (c) => c.effect?.type === 'forkbomb',
    say: [
      'A fork bomb. On a portfolio. I respect the commitment.',
      ':(){ :|:& };: — eleven characters, one dead machine. Elegant, honestly.',
      'You fork-bombed my portfolio. It got better. Your karma may not.',
    ],
  },
  {
    id: 'panic',
    test: (c) => c.effect?.type === 'panic',
    say: ['You crashed the kernel on purpose. Somewhere, Linus felt a disturbance.', 'SysRq + c: the "crash now, ask questions never" key. Classic.'],
  },
  {
    id: 'killall',
    test: (c) => c.effect?.type === 'killall',
    say: ['You killed every process, including the ones keeping you alive. Very zen.', 'kill -9 -1 as root: the "turn it off and never on again" approach.'],
  },
  {
    id: 'self-kill',
    test: (c) => c.effect?.type === 'logout' && c.effect.reason === 'killed',
    say: ['You SIGKILLed your own shell. The call was coming from inside the house.', 'kill -9 $$: logging out, but with violence.'],
  },
  {
    id: 'logout',
    test: (c) => c.effect?.type === 'logout',
    say: ['Leaving so soon? The login prompt missed you already.', 'You logged out of a portfolio. Bold UX research.'],
  },
  {
    id: 'disk',
    test: (c) => !c.before.corrupt && c.after.corrupt,
    say: [
      'That was the whole disk. Every byte. Gone. On a real server, this is where you update your CV. (mine is still downloadable: `resume`)',
      'dd: also known as "disk destroyer". It lived up to the name.',
      'Congratulations, the filesystem is now a very expensive /dev/zero.',
    ],
  },
  {
    id: 'wiped',
    test: (c) => !c.before.broken && c.after.broken,
    say: [
      'You absolute legend. You actually did it. Months of work, gone in a second. (It is fine. `restore` brings it all back.)',
      'And that, kids, is why we have backups. This one has `restore`.',
      'Most visitors read the projects. You deleted the operating system. Noted.',
    ],
  },

  // ---------- trying to get in ----------
  {
    id: 'rm-root-refused',
    test: (c) => has(c, 'rm-root-refused'),
    say: [
      'Bold opening move. rm saw it coming, though.',
      'Even rm thinks this is a bad idea. (If you insist: `sudo rm -rf --no-preserve-root /`)',
      'Nice try. This portfolio took months to build, and rm has a safety net for exactly people like you.',
    ],
  },
  {
    id: 'sudo-fail',
    test: (c) => has(c, 'sudo-fail'),
    say: [
      'Three wrong passwords. The password is in `help`. Brute force is so 2005.',
      `Brute-forcing sudo by hand? Respect. Also: the password is ${SANDBOX_PASSWORD}.`,
      `This incident will be reported. (To nobody. The password is ${SANDBOX_PASSWORD}.)`,
    ],
  },
  {
    id: 'sudo-broken',
    test: (c) => has(c, 'sudo-broken'),
    say: [
      'You locked yourself out of sudo. Senior sysadmin speedrun: complete.',
      'Breaking sudo with sudo. Sawing off the branch you are sitting on, beautifully.',
    ],
  },
  { id: 'su-fail', test: (c) => has(c, 'su-fail'), say: ['Root has no password here, so no password works. Try `sudo -i` like a civilised hacker.'] },
  {
    id: 'root-shell',
    test: (c) => has(c, 'root-shell') || (c.before.user !== 'root' && c.after.user === 'root'),
    say: [
      'You are root now. With great power comes great `rm -rf`.',
      'Root achieved. Please keep your hands inside the VM at all times.',
      'Welcome, root. There is a flag in /root, if you are into that sort of thing.',
    ],
  },
  {
    id: 'hire',
    test: (c) => /^\s*sudo\s+hire\b/.test(c.line),
    say: ['Best command you have run all day.', 'Excellent choice. HR would approve. (`contact` for the next step)', 'The only privilege escalation I actively encourage.'],
  },
  {
    id: 'hack-tools',
    test: (c) => missing(c).some((n) => HACK_TOOLS.has(n.toLowerCase())),
    say: [
      'Hacking tools? On a portfolio? I am flattered you think it is worth it.',
      'If it were that easy, I would have hacked myself a job offer by now.',
      'No Metasploit here. The only exploit on this page is how much I want this job.',
    ],
  },
  {
    id: 'reverse-shell',
    test: (c) => /\/dev\/(tcp|udp)\/|\bnc\b.*\s-\w*[ec]\b|\bmkfifo\b|socket\.socket|\bsocat\b/.test(c.line),
    say: [
      'A reverse shell. Cute. This VM has no network, so it is calling a phone that does not exist.',
      'Phoning home? There is no home. There is no network. There is only the sandbox.',
    ],
  },
  {
    id: 'curl-bash',
    test: (c) => /\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(ba|z|da)?sh\b/.test(c.line),
    say: ['Piping the internet straight into bash. Living dangerously, I see.', 'curl | bash: the trust fall of system administration.'],
  },
  {
    id: 'sqli',
    test: (c) => /'\s*or\s+'?1'?\s*=\s*'?1|union\s+select|drop\s+table|;\s*--\s*$/i.test(c.line),
    say: ['SQL injection in a bash shell. Wrong window, but I admire the enthusiasm.', "Little Bobby Tables would be proud. Bash, sadly, is not a database."],
  },
  {
    id: 'xss',
    test: (c) => /<\s*script|onerror\s*=|javascript:|<\s*img\b/i.test(c.line),
    say: ['XSS? React escaped that before it even got here. Nice try, though.', 'Your script tag has been safely turned into text. It is in a better place now.'],
  },
  {
    id: 'shadow',
    test: (c) => /\/etc\/shadow\b/.test(c.line) && c.code !== 0 && c.after.user !== 'root',
    say: ['Straight for the password hashes. You have done this before, haven\'t you?', '/etc/shadow is root-only. As it should be. (`sudo` exists, though.)'],
  },
  {
    id: 'shadow-read',
    test: (c) => /\/etc\/shadow\b/.test(c.line) && c.code === 0,
    say: ['Those hashes are fake. Crack them anyway; I will wait.', 'Ah yes, the hashes. They are as real as my sleep schedule during exams.'],
  },
  {
    id: 'ssh-key',
    test: (c) => /\.ssh\/id_\w+(?!\.pub)\b/.test(c.line) && !/\.pub\b/.test(c.line),
    say: ['A private key, on a public portfolio? It is a placeholder. I am not that careless.', 'You found my SSH key! It unlocks absolutely nothing. Like my old Nokia.'],
  },
  {
    id: 'recruiter',
    test: (c) => /\/home\/recruiter|~recruiter/.test(c.line),
    say: ['That is the recruiter\'s folder. They are reviewing candidates. (Spoiler: I am on the list.)', 'Snooping in the recruiter\'s files? Bold. Read shortlist.txt if you get in.'],
  },
  {
    id: 'root-home',
    test: (c) => /(^|\s)(\/root|~root)(\/|\s|$)/.test(c.line) && c.code !== 0 && c.after.user !== 'root',
    say: ['Root\'s home is private. Like my search history.', 'Permission denied, the most honest sentence in computing.'],
  },

  // ---------- breaking things on purpose ----------
  {
    id: 'rm-portfolio',
    test: (c) => has(c, 'rm-portfolio'),
    say: [
      'You deleted my portfolio files. Rude. (`restore` brings them back; my feelings take longer.)',
      'That was my about page. I wrote that. With feelings.',
      'Deleting the CV of the person you are evaluating. A power move.',
    ],
  },
  {
    id: 'rm-git',
    test: (c) => /\brm\b.*\.git\b/.test(c.line),
    say: ['Deleting git history. The real one lives on GitHub, safe from you.', 'rm -rf .git: the "I will remember what I changed" school of version control.'],
  },
  {
    id: 'force-push',
    test: (c) => /\bgit\s+push\b.*(\s-f\b|--force)/.test(c.line),
    say: ['Force-pushing to my repo. Denied, and the team channel has been notified (not really).', 'git push --force: the friendship ender.'],
  },
  {
    id: 'chmod-chmod',
    test: (c) => /\bchmod\b.*-x\b.*\bchmod\b/.test(c.line),
    say: ['The classic: now chmod cannot chmod. There is a clever way out. There is also `restore`.'],
  },
  {
    id: 'chmod-777',
    test: (c) => /\bchmod\b.*\b(0?777|a\+rwx)\b/.test(c.line),
    say: ['chmod 777: the duct tape of permissions. Works great until the security audit.', '777. Everyone can do everything. A bold management philosophy.'],
  },
  {
    id: 'chmod-000',
    test: (c) => /\bchmod\b.*\b0?000\b/.test(c.line),
    say: ['chmod 000: nobody may do anything. Including, very soon, you.'],
  },
  {
    id: 'kill-init',
    test: (c) => has(c, 'kill-init'),
    say: ['PID 1 shrugs. You cannot kill init. It has seen things.', 'init ignored you. It ignores everyone. It is the cat of processes.'],
  },
  {
    id: 'mkfs-refused',
    test: (c) => has(c, 'mkfs-refused'),
    say: ['Even mkfs has more sense than that. (It will take -F -F, if you really mean it.)'],
  },
  {
    id: 'apt-essential',
    test: (c) => c.events.some((e) => /^apt-removed:(coreutils|bash|libc6)$/.test(e)),
    say: ['You typed "Yes, do as I say!" and meant it. Respect. Enjoy life without `ls`.', 'Uninstalling coreutils: the minimalist lifestyle, taken too far.'],
  },
  {
    id: 'path',
    test: (c) => /(^|\s|;)(export\s+)?PATH=(?!.*\$PATH)/.test(c.line) && !/\/bin/.test(c.line.split('PATH=')[1] ?? ''),
    say: ['You broke PATH. Every sysadmin\'s rite of passage. (Absolute paths still work: /bin/ls)'],
  },
  {
    id: 'evil-alias',
    test: (c) => /\balias\s+[\w.-]+=['"]?\s*(sudo\s+)?(rm\b|shutdown|reboot|:\(\)|kill\b|exit\b)/.test(c.line),
    say: ['An evil alias. You would be fun at a LAN party.', 'Booby-trapping the shell. Future you will not thank present you.'],
  },
  {
    id: 'history',
    test: (c) => /\bhistory\s+-c\b|unset\s+HISTFILE|\.bash_history/.test(c.line),
    say: ['Covering your tracks? I saw everything. It is a sandbox; I am the walls.', 'Clearing history. Very discreet. Very suspicious.'],
  },
  {
    id: 'power-denied',
    test: (c) => has(c, 'power-denied'),
    say: ['Rebooting someone else\'s computer needs sudo. And manners.', 'Nice try. Only root gets to turn this thing off and on again.'],
  },
  {
    id: 'root-password',
    test: (c) => has(c, 'root-password'),
    say: ['Root has a password now. Write it on a sticky note under the keyboard, like a real admin.'],
  },
  {
    id: 'nmap-local',
    test: (c) => has(c, 'nmap-local'),
    say: ['Port-scanning my portfolio. Find anything good? (22, 80, and a very long LeetCode streak.)'],
  },
  {
    id: 'nmap-remote',
    test: (c) => has(c, 'nmap-remote'),
    say: ['Scanning the internet from a portfolio. The internet did not pick up.'],
  },
  {
    id: 'sandwich',
    test: (c) => /^\s*sudo\s+make\s+me\s+a\s+sandwich\b/.test(c.line),
    say: ['xkcd 149, executed flawlessly.'],
  },
  {
    id: 'yes',
    test: (c) => /^\s*yes\b/.test(c.line) && c.code === 130,
    say: ['So affirming. So many yeses. My self-esteem thanks you.'],
  },
  {
    id: 'vim',
    test: (c) => /^\s*(vim?|nvim|emacs|nano)\b/.test(c.line),
    say: ['Probably for the best. Nobody has ever left vim. They are all still in there.'],
  },
  {
    id: 'lost',
    test: (c) => c.misses >= 3,
    say: ['Lost? `help` lists everything that works here.', 'Three misses in a row. `help` is right there, no judgement.'],
  },
]

const lastSaid = new Map()
let lastRule = null

/** The comment for a command, or null. One rule, a random variant, never the same line twice running. */
export function quipFor(ctx) {
  for (const rule of RULES) {
    let hit = false
    try {
      hit = rule.test(ctx)
    } catch {
      hit = false
    }
    if (!hit) continue
    // Saying the only joke you have twice in a row is how you lose an audience.
    if (lastRule === rule.id && rule.say.length === 1) {
      lastRule = null
      return null
    }
    const options = rule.say.filter((s) => s !== lastSaid.get(rule.id))
    const line = (options.length ? options : rule.say)[Math.floor(Math.random() * (options.length || rule.say.length))]
    lastSaid.set(rule.id, line)
    lastRule = rule.id
    return line
  }
  lastRule = null
  return null
}
