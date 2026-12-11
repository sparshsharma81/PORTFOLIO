// The virtual machine's filesystem: a tree of nodes in memory, with Unix
// owners, groups and permission bits. Nothing here touches the real computer
// or the page. Wiping it only wipes this tree; `restore` (or a page reload)
// builds a fresh copy.

import { profile } from '../../data/profile.js'
import { projects, archive } from '../../data/projects.js'
import { timeline } from '../../data/experience.js'
import { coreStack, alsoShipped } from '../../data/stack.js'

export const HOME = ['home', 'sparsh']
const BOOT = new Date()

/** A map with no prototype, so names like __proto__ or constructor are just names. */
export const dict = (entries = {}) => Object.assign(Object.create(null), entries)

// Sandbox limits. They keep a visitor's experiments from exhausting the tab.
export const LIMITS = {
  memory: 8 * 1024 * 1024, // characters of file content visitors may add
  fileSize: 2 * 1024 * 1024, // characters in one file
  nodes: 20000, // files and folders visitors may add
  name: 255, // characters in one file name
  depth: 64, // folders deep
}

// ---------- nodes ----------

const node = (type, extra) => ({ type, mode: 0o644, owner: 'root', group: 'root', mtime: BOOT, ...extra })
export const fileNode = (content, extra = {}) => node('file', { content, ...extra })
export const dirNode = (children = {}, extra = {}) => node('dir', { mode: 0o755, ...extra, children: dict(children) })
const dev = (name, extra = {}) => node('dev', { dev: name, mode: 0o666, ...extra })
const link = (target) => node('link', { target, mode: 0o777 })
const bin = (size) => fileNode(null, { mode: 0o755, binary: true, size })
const proc = (gen, extra = {}) => fileNode(null, { mode: 0o444, gen, ...extra })
const mine = { owner: 'sparsh', group: 'sparsh' }

// ---------- paths ----------

/** Turns a path into absolute segments, resolving . and .. against cwd. */
export function resolvePath(cwd, path = '') {
  const segs = path.startsWith('/') ? [] : [...cwd]
  for (const part of path.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') segs.pop()
    else segs.push(part)
  }
  return segs
}

function rawGet(root, segs) {
  let n = root
  for (const s of segs) n = n.children[s]
  return n
}

// Canonical segments for `segs`, following symbolic links (the last one only
// when `followLast`). Null when something on the way is missing.
function canonical(root, segs, followLast, depth) {
  if (depth > 40) return null
  let canon = []
  let current = root
  for (let i = 0; i < segs.length; i++) {
    if (current?.type !== 'dir' || !Object.hasOwn(current.children, segs[i])) return null
    const child = current.children[segs[i]]
    if (child.type === 'link' && (followLast || i < segs.length - 1)) {
      const target = canonical(root, resolvePath(canon, child.target), true, depth + 1)
      if (!target) return null
      canon = target
      current = rawGet(root, target)
    } else {
      canon = [...canon, segs[i]]
      current = child
    }
  }
  return canon
}

export function getNode(root, segs, follow = true) {
  const canon = canonical(root, segs, follow, 0)
  return canon ? rawGet(root, canon) : null
}

export const realSegs = (root, segs) => canonical(root, segs, true, 0)

/** /home/sparsh/projects -> ~/projects (relative to the given home). */
export function displayPath(segs, home = HOME) {
  if (home.length && home.every((s, i) => segs[i] === s)) {
    const rest = segs.slice(home.length)
    return rest.length ? `~/${rest.join('/')}` : '~'
  }
  return '/' + segs.join('/')
}

export const absPath = (segs) => '/' + segs.join('/')

// ---------- users and permissions ----------

export const isRoot = (sh) => sh.user === 'root'

/** Users and groups, read from /etc/passwd and /etc/group (cached per edit). */
export function accounts(sh) {
  const vm = sh.vm
  const passwd = getNode(vm.fs, ['etc', 'passwd'])
  const group = getNode(vm.fs, ['etc', 'group'])
  const p = passwd?.type === 'file' ? passwd.content ?? '' : ''
  const g = group?.type === 'file' ? group.content ?? '' : ''
  if (vm.accountCache?.p === p && vm.accountCache?.g === g) return vm.accountCache.value
  const users = dict()
  for (const line of p.split('\n')) {
    const f = line.split(':')
    if (f.length < 7 || !f[0]) continue
    users[f[0]] = { name: f[0], uid: Number(f[2]), gid: Number(f[3]), gecos: f[4], home: f[5], shell: f[6], groups: [] }
  }
  const groups = dict()
  for (const line of g.split('\n')) {
    const f = line.split(':')
    if (f.length < 4 || !f[0]) continue
    const members = f[3] ? f[3].split(',') : []
    groups[f[0]] = { name: f[0], gid: Number(f[2]), members }
    for (const m of members) users[m]?.groups.push(f[0])
  }
  for (const u of Object.values(users)) {
    const primary = Object.values(groups).find((gr) => gr.gid === u.gid)
    if (primary && !u.groups.includes(primary.name)) u.groups.unshift(primary.name)
  }
  const value = { users, groups }
  vm.accountCache = { p, g, value }
  return value
}

export function homeOf(sh, user) {
  const entry = accounts(sh).users[user]
  if (entry) return entry.home
  return user === 'root' ? '/root' : `/home/${user}`
}

/** May the current user read (r), write (w) or execute/search (x) this node? */
export function can(sh, n, perm) {
  if (!n) return false
  const bit = { r: 4, w: 2, x: 1 }[perm]
  if (isRoot(sh)) return perm !== 'x' || n.type === 'dir' || (n.mode & 0o111) !== 0
  let bits
  if (n.owner === sh.user) bits = n.mode >> 6
  else if ((accounts(sh).users[sh.user]?.groups ?? [sh.user]).includes(n.group)) bits = n.mode >> 3
  else bits = n.mode
  return (bits & bit) !== 0
}

/**
 * Finds a path the way the kernel would for the current user, checking
 * search permission on every directory on the way.
 * Returns { segs, node, parent, name, err }.
 */
export function lookup(sh, path, { follow = true } = {}) {
  const segs = resolvePath(sh.cwd, path)
  const fs = sh.fs
  for (let i = 0; i < segs.length; i++) {
    const d = getNode(fs, segs.slice(0, i))
    if (!d) return { segs, node: null, parent: null, name: segs[segs.length - 1], err: 'No such file or directory' }
    if (d.type !== 'dir') return { segs, node: null, parent: null, name: segs[segs.length - 1], err: 'Not a directory' }
    if (!can(sh, d, 'x')) return { segs, node: null, parent: null, name: segs[segs.length - 1], err: 'Permission denied' }
  }
  const n = getNode(fs, segs, follow)
  const parent = segs.length ? getNode(fs, segs.slice(0, -1)) : null
  return { segs, node: n, parent, name: segs[segs.length - 1], err: n ? null : 'No such file or directory' }
}

/** Why the current user may not add or remove `child` in `dir`, or null if they may. */
export function cannotModify(sh, dir, child) {
  if (!dir || dir.type !== 'dir') return 'No such file or directory'
  if (dir.pseudo || child?.pseudo) return 'Operation not permitted'
  if (!can(sh, dir, 'w') || !can(sh, dir, 'x')) return 'Permission denied'
  // The sticky bit (/tmp): only the owner may remove their own files.
  if (child && dir.mode & 0o1000 && !isRoot(sh) && child.owner !== sh.user && dir.owner !== sh.user)
    return 'Operation not permitted'
  return null
}

// ---------- reading and writing ----------

const ELF = [
  '\u007fELF\u0002\u0001\u0001\u0000\u0000\u0000\u0000\u0000\u0000\u0000\u0000\u0000\u0003\u0000>\u0000\u0001\u0000\u0000\u0000�m\u0000\u0000\u0000\u0000\u0000\u0000@\u0000',
  '�\u0013\u0000\u0000\u0000\u0000\u0000\u0000/lib64/ld-linux-x86-64.so.2\u0000GNU\u0000\u0000\u0000\u0000\u0003\u0000\u0000\u0000�\u0000\u0000',
  '__cxa_finalize\u0000__libc_start_main\u0000GLIBC_2.34\u0000�H�\u0005�\u0000\u0000H��t\u0002��H��\u0008�',
]

/** A file's text. Binary files give a few lines of what cat would spray. */
export function readText(n, sh) {
  if (n.gen) return n.gen(sh)
  if (n.binary) return n.pdf ? '%PDF-1.7\n%����\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n' : ELF.join('\n') + '\n'
  return n.content ?? ''
}

export const textLines = (n, sh) => {
  const t = readText(n, sh)
  return t ? t.replace(/\n$/, '').split('\n') : []
}

export function nodeSize(n) {
  if (n.type === 'dir') return 4096
  if (n.type === 'link') return n.target.length
  if (n.type === 'dev') return 0
  if (n.gen) return 0
  return n.size ?? new TextEncoder().encode(n.content ?? '').length
}

function subtreeStats(n) {
  let count = 1
  let chars = n.type === 'file' && !n.binary ? (n.content ?? '').length : 0
  if (n.type === 'dir') for (const c of Object.values(n.children)) {
    const s = subtreeStats(c)
    count += s.count
    chars += s.chars
  }
  return { count, chars }
}

/** Replaces or appends to a file's text, within the sandbox quotas. Returns an error or null. */
export function writeContent(sh, n, text, append = false) {
  if (n.sysrq) {
    sh.vm.sysrq?.(text.trim()[0])
    return null
  }
  if (n.gen) return 'Permission denied'
  const before = n.binary ? 0 : (n.content ?? '').length
  const next = append && !n.binary ? (n.content ?? '') + text : text
  if (next.length > LIMITS.fileSize) return 'File too large'
  const vm = sh.vm
  if (vm.mem + next.length - before > LIMITS.memory) return 'No space left on device'
  vm.mem += next.length - before
  vm.disk += next.length - before - (n.binary ? n.size ?? 0 : 0)
  if (n.binary) {
    delete n.binary
    delete n.bin
    delete n.size
    delete n.pdf
  }
  n.content = next
  n.mtime = new Date()
  return null
}

/** Adds a node to a directory, within the quotas. Returns an error or null. */
export function addChild(sh, dir, name, child) {
  if (!name || name.length > LIMITS.name) return 'File name too long'
  const vm = sh.vm
  const s = subtreeStats(child)
  if (vm.nodes + s.count > LIMITS.nodes) return 'No space left on device'
  if (vm.mem + s.chars > LIMITS.memory) return 'No space left on device'
  const old = Object.hasOwn(dir.children, name) ? dir.children[name] : null
  if (old) forget(sh, old)
  vm.nodes += s.count
  vm.mem += s.chars
  vm.disk += s.chars
  dir.children[name] = child
  dir.mtime = new Date()
  return null
}

function forget(sh, n) {
  const s = subtreeStats(n)
  const vm = sh.vm
  vm.nodes = Math.max(0, vm.nodes - s.count)
  vm.mem = Math.max(0, vm.mem - s.chars)
  vm.disk -= s.chars + (n.binary ? n.size ?? 0 : 0)
}

export function removeChild(sh, dir, name) {
  const n = dir.children[name]
  if (!n) return
  forget(sh, n)
  delete dir.children[name]
  dir.mtime = new Date()
}

/** A new file or folder owned by the current user, with the usual umask applied. */
export function newNode(sh, type, extra = {}) {
  const root = isRoot(sh)
  const mode = type === 'dir' ? (root ? 0o755 : 0o775) : root ? 0o644 : 0o664
  const base = { type, mode, owner: sh.user, group: sh.user, mtime: new Date(), created: true, ...extra }
  if (type === 'dir') base.children = dict(extra.children)
  return base
}

/** Every path below a node (not following links), for tree, find and grep -r. */
export function walk(n, prefix, out = [], depth = 0) {
  if (n.type !== 'dir') return out
  for (const [name, child] of Object.entries(n.children).sort(([a], [b]) => a.localeCompare(b))) {
    out.push({ path: prefix ? `${prefix}/${name}` : name, name, node: child, depth })
    if (out.length > 50000) break
    walk(child, prefix ? `${prefix}/${name}` : name, out, depth + 1)
  }
  return out
}

/** The repository a path sits in (nearest folder with a repo), as { repo, segs }. */
export function repoAt(root, segs) {
  for (let i = segs.length; i > 0; i--) {
    const n = getNode(root, segs.slice(0, i))
    if (n?.repo) return { repo: n.repo, segs: segs.slice(0, i) }
  }
  return null
}

export function modeString(n) {
  const type = { dir: 'd', link: 'l', dev: n.block ? 'b' : 'c', file: '-' }[n.type]
  const m = n.mode
  const triple = (shift, special, ch) => {
    const b = (m >> shift) & 7
    let x = b & 1 ? 'x' : '-'
    if (m & special) x = b & 1 ? ch : ch.toUpperCase()
    return (b & 4 ? 'r' : '-') + (b & 2 ? 'w' : '-') + x
  }
  return type + triple(6, 0o4000, 's') + triple(3, 0o2000, 's') + triple(0, 0o1000, 't')
}

// ---------- passwords ----------

/** A stand-in for crypt(3): deterministic, and never a real password hash. */
export function fakeHash(password) {
  let h = 0x811c9dc5
  let h2 = 0x01000193
  for (const ch of `sandbox:${password}`) {
    h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0
    h2 = Math.imul(h2 + ch.charCodeAt(0), 0x5bd1e995) >>> 0
  }
  return `$6$sandbox$${h.toString(36)}${h2.toString(36)}`
}

export const SANDBOX_PASSWORD = 'sparsh'

// ---------- the portfolio's files ----------

/** Repo folder name for an archive entry, e.g. "Java guide" -> "java-guide". */
export const repoName = (name) => name.toLowerCase().replace(/\+/g, '').replace(/\s+/g, '-')

function projectReadme(entry) {
  const p = projects.find((x) => repoName(x.name) === repoName(entry.name) || x.id === repoName(entry.name))
  const lines = [`# ${entry.name}`, '']
  if (p) {
    lines.push(`> ${p.tagline}`, '', p.description, '')
    for (const section of p.readme) {
      lines.push(`## ${section.title}`)
      if (section.text) lines.push(section.text)
      for (const item of section.items || []) lines.push(`- ${item}`)
      if (section.table) {
        const { head, rows } = section.table
        lines.push(`| ${head.join(' | ')} |`, `|${head.map(() => ' --- |').join('')}`)
        for (const row of rows) lines.push(`| ${row.join(' | ')} |`)
        if (section.note) lines.push('', `_${section.note}_`)
      }
      lines.push('')
    }
    lines.push('## stack', p.tags.join(', '), '', `${p.built}`, '')
    lines.push('## links')
    for (const l of p.links) lines.push(`- ${l.label}: ${l.href}`)
  } else {
    lines.push(`Built in ${entry.year} · ${entry.commits} commits`, '', '## stack', entry.stack.join(', '), '', '## links')
    if (entry.live) lines.push(`- Live demo: ${entry.live}`)
    lines.push(`- Source: ${entry.code}`)
  }
  return lines.join('\n') + '\n'
}

/** What a repo is built with, which decides its config files and `npm run dev`. */
export function projectKind(entry) {
  const stack = entry.stack.join(' ')
  if (stack.includes('Next.js')) return 'next'
  if (stack.includes('Spring')) return 'spring'
  if (/Express|Node\.js/.test(stack)) return 'node'
  if (stack.includes('React')) return 'vite'
  return 'java'
}

// Placeholder config: variable names only, never real values.
const ENV_EXAMPLE = {
  next: (entry) =>
    entry.stack.includes('Appwrite')
      ? 'NEXT_PUBLIC_APP_URL=http://localhost:3000\nNEXT_PUBLIC_APPWRITE_ENDPOINT=https://cloud.appwrite.io/v1\nNEXT_PUBLIC_APPWRITE_PROJECT=\nNEXT_APPWRITE_KEY=\n'
      : 'DATABASE_URL=postgresql://user:password@localhost:5432/app\nNEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=\nCLERK_SECRET_KEY=\nNEXT_PUBLIC_VONAGE_APPLICATION_ID=\nVONAGE_PRIVATE_KEY=\n',
  node: () => 'PORT=5000\nMONGODB_URI=mongodb://localhost:27017/app\nJWT_SECRET=change-me\nCLOUDINARY_CLOUD_NAME=\nCLOUDINARY_API_KEY=\nCLOUDINARY_API_SECRET=\n',
  spring: () => 'SPRING_DATASOURCE_URL=jdbc:mysql://localhost:3306/jobportal\nSPRING_DATASOURCE_USERNAME=root\nSPRING_DATASOURCE_PASSWORD=\n',
}

const GITIGNORE = {
  next: 'node_modules/\n.next/\n.env\n.env.local\n*.log\n',
  node: 'node_modules/\n.env\ndist/\nuploads/\n*.log\n',
  vite: 'node_modules/\ndist/\n.env\n*.log\n',
  spring: 'target/\n.idea/\n*.iml\n.env\n',
  java: '*.class\nout/\n.idea/\n',
}

const SCRIPTS = {
  next: { dev: 'next dev', build: 'next build', start: 'next start', lint: 'next lint' },
  node: { dev: 'nodemon server.js', start: 'node server.js' },
  vite: { dev: 'vite', build: 'vite build', preview: 'vite preview' },
}

function buildProjects() {
  const children = {}
  for (const entry of archive) {
    const kind = projectKind(entry)
    const name = repoName(entry.name)
    const files = {
      'README.md': fileNode(projectReadme(entry), mine),
      '.gitignore': fileNode(GITIGNORE[kind], mine),
      '.git': dirNode(
        { HEAD: fileNode('ref: refs/heads/main\n', mine), config: fileNode(`[remote "origin"]\n\turl = ${entry.code}.git\n`, mine) },
        mine,
      ),
    }
    if (ENV_EXAMPLE[kind]) files['.env.example'] = fileNode(ENV_EXAMPLE[kind](entry), mine)
    if (SCRIPTS[kind])
      files['package.json'] = fileNode(
        JSON.stringify({ name, version: '0.1.0', private: true, scripts: SCRIPTS[kind] }, null, 2) + '\n',
        mine,
      )
    children[name] = dirNode(files, { ...mine, repo: { ...entry, kind } })
  }
  return dirNode(children, mine)
}

const stamp = (offset) => {
  const d = new Date(BOOT.getTime() - offset * 1000)
  const mon = d.toLocaleString('en-US', { month: 'short' })
  const t = [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':')
  return `${mon} ${String(d.getDate()).padStart(2)} ${t}`
}

const syslog = () =>
  [
    `${stamp(9)} portfolio kernel: [    0.000000] Linux version 6.8.0-portfolio (gcc 13.2.0) #19 SMP PREEMPT_DYNAMIC`,
    `${stamp(9)} portfolio kernel: [    0.004211] Detected visitor: probably a recruiter`,
    `${stamp(8)} portfolio systemd[1]: Started ssh.service - OpenBSD Secure Shell server.`,
    `${stamp(8)} portfolio systemd[1]: Started nginx.service - A high performance web server.`,
    `${stamp(8)} portfolio systemd[1]: Started curiosity.service - Endless Curiosity Daemon.`,
    `${stamp(7)} portfolio CRON[777]: (sparsh) CMD (leetcode --daily)`,
    `${stamp(6)} portfolio vite[1337]: ready in 312 ms`,
    `${stamp(2)} portfolio systemd-logind[588]: New session 1 of user sparsh.`,
  ].join('\n') + '\n'

const authlog = () =>
  [
    `${stamp(3)} portfolio sshd[1040]: Accepted publickey for sparsh from 10.0.2.2 port 52814 ssh2`,
    `${stamp(3)} portfolio sshd[1040]: pam_unix(sshd:session): session opened for user sparsh(uid=1000) by (uid=0)`,
  ].join('\n') + '\n'

const README = `# ~ (sparsh@portfolio)

Hi! This is a real, working Linux shell running in a sandboxed VM in your
browser. Poke around, or try to break it. Nothing here can touch your
computer or this website.

  ls -la            list everything here
  cd projects       go into my projects
  cat about.txt     read a file
  tree              see the whole layout
  cd projects/aura  step into a repo, then git log or npm run dev
  activity          commits across all my repos
  man <command>     read a manual page
  help              every command

Scripting works: pipes, &&, ||, redirects, $(...), loops, functions.
  for f in *.txt; do wc -l "$f"; done
  cat skills.txt | grep -i react | wc -l

Want to practise the dangerous stuff? Go ahead:
  sudo -i           become root (password: ${SANDBOX_PASSWORD})
  sudo rm -rf --no-preserve-root /
  :(){ :|:& };:
  restore           roll the whole VM back afterwards
`

const about = () =>
  [
    `${profile.first} ${profile.last}`,
    `${profile.badge.long} at ${profile.badge.org}`,
    '',
    profile.lede,
    profile.sub,
    '',
    `location:      ${profile.location}`,
    `availability:  ${profile.availability}`,
    `motto:         ${profile.motto}`,
  ].join('\n') + '\n'

const contact = () =>
  [
    `email     ${profile.email}`,
    `github    ${profile.github.url}`,
    `linkedin  ${profile.linkedin.url}`,
    `leetcode  ${profile.leetcode.url}`,
  ].join('\n') + '\n'

const skills = () =>
  [
    '# core stack (skill · since · used in)',
    ...coreStack.map((s) => `${s.skill.padEnd(20)} ${s.since}  ${s.usedIn}`),
    '',
    '# also shipped',
    ...alsoShipped.map((s) => `${s.area.padEnd(10)} ${s.items}`),
  ].join('\n') + '\n'

const experience = () =>
  timeline
    .map((t) =>
      [`## ${t.title} — ${t.where}`, t.period, t.summary, ...t.highlights.map((h) => `- [${h.area}] ${h.text}`)].join('\n'),
    )
    .join('\n\n') + '\n'

const BASHRC = `# ~/.bashrc: executed by bash for interactive shells.
export PS1='\\u@\\h:\\w\\$ '
alias ll='ls -la'
alias la='ls -A'
alias l='ls -CF'
alias cls='clear'
alias gs='git status'
alias gl='git log'
alias grep='grep --color=auto'
`

const ROOT_BASHRC = `# ~/.bashrc for root
export PS1='\\u@\\h:\\w\\$ '
alias ll='ls -la'
`

const SUDOERS = `#
# This file MUST be edited with the 'visudo' command as root.
#
Defaults\tenv_reset
Defaults\tmail_badpass
Defaults\tsecure_path="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
Defaults\tuse_pty

# User privilege specification
root\tALL=(ALL:ALL) ALL

# Members of the admin group may gain root privileges
%admin ALL=(ALL) ALL

# Allow members of group sudo to execute any command
%sudo\tALL=(ALL:ALL) ALL
`

const INDEX_HTML = `<!DOCTYPE html>
<html>
<head><title>Welcome to nginx on PortfolioOS</title></head>
<body>
<h1>It works.</h1>
<p>${profile.first}'s portfolio is served from somewhere else; this nginx only answers on localhost inside the sandbox.</p>
</body>
</html>
`

function procFiles() {
  return {
    cpuinfo: proc(
      () =>
        Array.from({ length: 4 }, (_, i) =>
          [
            `processor\t: ${i}`,
            'vendor_id\t: GenuineIntel',
            'model name\t: Portfolio Virtual CPU @ 3.20GHz',
            'cpu MHz\t\t: 3200.000',
            'cache size\t: 16384 KB',
            'flags\t\t: fpu vme de pse tsc msr pae mce cx8 apic sep mtrr sse sse2 ht syscall nx lm avx avx2',
            '',
          ].join('\n'),
        ).join('\n'),
    ),
    meminfo: proc(() => 'MemTotal:       16777216 kB\nMemFree:         5242880 kB\nMemAvailable:    8912896 kB\nSwapTotal:       2097152 kB\nSwapFree:        2097152 kB\n'),
    version: proc(() => 'Linux version 6.8.0-portfolio (builder@portfolio) (gcc 13.2.0, GNU ld 2.42) #19 SMP PREEMPT_DYNAMIC\n'),
    uptime: proc((sh) => {
      const s = (Date.now() - sh.vm.bootedAt) / 1000
      return `${s.toFixed(2)} ${(s * 3.7).toFixed(2)}\n`
    }),
    loadavg: proc((sh) => `0.08 0.03 0.01 1/${sh.vm.procs.length + 90} ${sh.vm.nextPid}\n`),
    'sysrq-trigger': proc(() => '', { mode: 0o200, sysrq: true }),
    cmdline: proc(() => 'BOOT_IMAGE=/boot/vmlinuz-6.8.0-portfolio root=/dev/sda1 ro quiet splash\n'),
  }
}

function etc() {
  return {
    hostname: fileNode('portfolio\n'),
    hosts: fileNode('127.0.0.1\tlocalhost\n127.0.1.1\tportfolio\n::1\tip6-localhost ip6-loopback\n'),
    'resolv.conf': fileNode('# sandbox: no upstream DNS. This VM has no network.\nnameserver 127.0.0.53\n'),
    motd: fileNode(
      `Welcome to PortfolioOS 1.0 (GNU/Linux 6.8.0-portfolio x86_64)\n\n * Owner:     ${profile.first} ${profile.last}, ${profile.badge.short} @ ${profile.badge.org}\n * Motto:     ${profile.motto}\n * Sandbox:   break anything; \`restore\` rolls the VM back.\n * Hint:      there is a hidden file in ~. ls -a finds it.\n`,
    ),
    issue: fileNode('PortfolioOS 1.0 \\n \\l\n'),
    'os-release': fileNode(
      'PRETTY_NAME="PortfolioOS 1.0"\nNAME="PortfolioOS"\nVERSION_ID="1.0"\nVERSION="1.0 (React 19 + Vite)"\nID=portfolio\nID_LIKE=ubuntu debian\nHOME_URL="https://github.com/sparshsharma81"\n',
    ),
    passwd: fileNode(
      [
        'root:x:0:0:root:/root:/bin/bash',
        'daemon:x:1:1:daemon:/usr/sbin:/usr/sbin/nologin',
        'bin:x:2:2:bin:/bin:/usr/sbin/nologin',
        'www-data:x:33:33:www-data:/var/www:/usr/sbin/nologin',
        'nobody:x:65534:65534:nobody:/nonexistent:/usr/sbin/nologin',
        'sshd:x:110:65534::/run/sshd:/usr/sbin/nologin',
        'sparsh:x:1000:1000:Sparsh Sharma,,,:/home/sparsh:/bin/bash',
        'recruiter:x:1001:1001:You,,,:/home/recruiter:/bin/bash',
      ].join('\n') + '\n',
    ),
    group: fileNode(
      [
        'root:x:0:',
        'daemon:x:1:',
        'bin:x:2:',
        'adm:x:4:syslog,sparsh',
        'disk:x:6:',
        'sudo:x:27:sparsh',
        'www-data:x:33:',
        'shadow:x:42:',
        'developers:x:100:sparsh',
        'nogroup:x:65534:',
        'sparsh:x:1000:',
        'recruiter:x:1001:',
      ].join('\n') + '\n',
    ),
    shadow: fileNode(
      [
        'root:!:20430:0:99999:7:::',
        'daemon:*:20430:0:99999:7:::',
        'bin:*:20430:0:99999:7:::',
        'www-data:*:20430:0:99999:7:::',
        'nobody:*:20430:0:99999:7:::',
        'sshd:*:20430:0:99999:7:::',
        `sparsh:${fakeHash(SANDBOX_PASSWORD)}:20430:0:99999:7:::`,
        `recruiter:${fakeHash(`${Math.random()}`)}:20430:0:99999:7:::`,
      ].join('\n') + '\n',
      { mode: 0o640, group: 'shadow' },
    ),
    sudoers: fileNode(SUDOERS, { mode: 0o440 }),
    'sudoers.d': dirNode({ README: fileNode('# Files in this directory are read by sudo.\n', { mode: 0o440 }) }, { mode: 0o750 }),
    shells: fileNode('/bin/sh\n/bin/bash\n/usr/bin/bash\n'),
    fstab: fileNode('# <file system> <mount point> <type> <options> <dump> <pass>\n/dev/sda1  /      ext4  errors=remount-ro  0  1\n'),
    crontab: fileNode('SHELL=/bin/sh\nPATH=/usr/local/sbin:/usr/local/bin:/sbin:/bin:/usr/sbin:/usr/bin\n17 *\t* * *\troot\tcd / && run-parts --report /etc/cron.hourly\n'),
    profile: fileNode('# /etc/profile: system-wide .profile file for the Bourne shell\nif [ -d /etc/profile.d ]; then\n  for i in /etc/profile.d/*.sh; do . $i; done\nfi\n'),
    'bash.bashrc': fileNode('# System-wide .bashrc file for interactive bash(1) shells.\n[ -z "$PS1" ] && return\n'),
    ssh: dirNode({
      sshd_config: fileNode('Port 22\nPermitRootLogin prohibit-password\nPasswordAuthentication yes\nKbdInteractiveAuthentication no\nUsePAM yes\nX11Forwarding yes\n'),
    }),
    nginx: dirNode({
      'nginx.conf': fileNode('user www-data;\nworker_processes auto;\nevents { worker_connections 768; }\nhttp {\n  include /etc/nginx/sites-enabled/*;\n}\n'),
      'sites-enabled': dirNode({ default: fileNode('server {\n  listen 80 default_server;\n  root /var/www/html;\n  index index.html;\n}\n') }),
    }),
    'profile.d': dirNode({}),
  }
}

export function createFs() {
  return dirNode({
    bin: dirNode({}),
    boot: dirNode({
      'vmlinuz-6.8.0-portfolio': fileNode(null, { binary: true, size: 14_946_312, mode: 0o600 }),
      'initrd.img-6.8.0-portfolio': fileNode(null, { binary: true, size: 71_204_864, mode: 0o644 }),
      grub: dirNode({ 'grub.cfg': fileNode('set default=0\nmenuentry "PortfolioOS" {\n  linux /boot/vmlinuz-6.8.0-portfolio root=/dev/sda1 ro\n  initrd /boot/initrd.img-6.8.0-portfolio\n}\n', { mode: 0o444 }) }),
    }),
    dev: dirNode({
      null: dev('null'),
      zero: dev('zero'),
      full: dev('full'),
      random: dev('random'),
      urandom: dev('urandom'),
      tty: dev('tty'),
      sda: dev('sda', { block: true, mode: 0o660, group: 'disk' }),
      sda1: dev('sda1', { block: true, mode: 0o660, group: 'disk' }),
      stdin: link('/proc/self/fd/0'),
      stdout: link('/proc/self/fd/1'),
      stderr: link('/proc/self/fd/2'),
    }),
    etc: dirNode(etc()),
    home: dirNode({
      sparsh: dirNode(
        {
          'README.md': fileNode(README, mine),
          'about.txt': fileNode(about(), mine),
          'contact.txt': fileNode(contact(), mine),
          'skills.txt': fileNode(skills(), mine),
          'experience.txt': fileNode(experience(), mine),
          [profile.resume.file]: fileNode(null, { ...mine, binary: true, pdf: true, size: 92_160 }),
          projects: buildProjects(),
          '.bashrc': fileNode(BASHRC, mine),
          '.profile': fileNode('# ~/.profile\nif [ -f "$HOME/.bashrc" ]; then . "$HOME/.bashrc"; fi\n', mine),
          '.gitconfig': fileNode(`[user]\n\tname = ${profile.first} ${profile.last}\n\temail = ${profile.email}\n[init]\n\tdefaultBranch = main\n`, mine),
          '.secret': fileNode('You found it. Now run: sudo hire sparsh\n', mine),
          '.ssh': dirNode(
            {
              authorized_keys: fileNode('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAISANDBOXSANDBOXSANDBOXSANDBOXSANDBOX sparsh@laptop\n', { ...mine, mode: 0o600 }),
              id_ed25519: fileNode(
                '-----BEGIN OPENSSH PRIVATE KEY-----\nsandbox placeholder: this is not a real key, and nothing here can log in anywhere.\n-----END OPENSSH PRIVATE KEY-----\n',
                { ...mine, mode: 0o600 },
              ),
              'id_ed25519.pub': fileNode('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAISANDBOXSANDBOXSANDBOXSANDBOXSANDBOX sparsh@portfolio\n', mine),
            },
            { ...mine, mode: 0o700 },
          ),
        },
        { ...mine, mode: 0o750 },
      ),
      recruiter: dirNode(
        {
          'shortlist.txt': fileNode('Candidates to call back:\n  1. Sparsh Sharma  ✓ (built a whole Linux sandbox into his portfolio)\n', { owner: 'recruiter', group: 'recruiter', mode: 0o600 }),
        },
        { owner: 'recruiter', group: 'recruiter', mode: 0o750 },
      ),
    }),
    lib: dirNode({
      'x86_64-linux-gnu': dirNode({
        'libc.so.6': fileNode(null, { binary: true, size: 2_125_328, mode: 0o755 }),
        'libtinfo.so.6': fileNode(null, { binary: true, size: 204_216, mode: 0o644 }),
        'libpam.so.0': fileNode(null, { binary: true, size: 66_856, mode: 0o644 }),
      }),
    }),
    lib64: dirNode({ 'ld-linux-x86-64.so.2': fileNode(null, { binary: true, size: 236_616, mode: 0o755 }) }),
    media: dirNode({}),
    mnt: dirNode({}),
    opt: dirNode({}),
    proc: dirNode(procFiles(), { pseudo: true, mode: 0o555 }),
    root: dirNode(
      {
        '.bashrc': fileNode(ROOT_BASHRC),
        '.profile': fileNode('# ~/.profile: executed by Bourne-compatible login shells.\n'),
        'flag.txt': fileNode(
          'You got root.\n\nOn a real server this is the moment it stops being a game: every file, every\nuser and the disk itself are now yours to destroy. Here, go ahead, then\nrun `restore`.\n\n(the one command a recruiter should run as root: sudo hire sparsh)\n',
          { mode: 0o600 },
        ),
      },
      { mode: 0o700 },
    ),
    run: dirNode({ sshd: dirNode({}), 'nginx.pid': fileNode('702\n') }),
    sbin: dirNode({ init: bin(1_904_216) }),
    srv: dirNode({}),
    tmp: dirNode({}, { mode: 0o1777 }),
    usr: dirNode({
      bin: dirNode({}),
      sbin: dirNode({}),
      local: dirNode({ bin: dirNode({}), sbin: dirNode({}), share: dirNode({}) }),
      share: dirNode({ dict: dirNode({ words: fileNode('apple\nbanana\ncode\ndebug\nfix\nlearn\nrepeat\nship\n') }) }),
      lib: dirNode({}),
    }),
    var: dirNode({
      log: dirNode({
        syslog: fileNode(syslog(), { mode: 0o640, owner: 'syslog', group: 'adm' }),
        'auth.log': fileNode(authlog(), { mode: 0o640, owner: 'syslog', group: 'adm' }),
        'kern.log': fileNode(`${stamp(9)} portfolio kernel: [    0.000000] Command line: BOOT_IMAGE=/boot/vmlinuz-6.8.0-portfolio root=/dev/sda1 ro\n`, { mode: 0o640, owner: 'syslog', group: 'adm' }),
        nginx: dirNode({ 'access.log': fileNode('', { mode: 0o640, owner: 'www-data', group: 'adm' }) }),
      }),
      www: dirNode({ html: dirNode({ 'index.html': fileNode(INDEX_HTML) }) }),
      lib: dirNode({ dpkg: dirNode({ 'lock-frontend': fileNode('', { mode: 0o640 }) }) }),
      tmp: dirNode({}, { mode: 0o1777 }),
      mail: dirNode({}),
    }),
  })
}

// Where each command's executable lives. Anything not listed goes in /usr/bin.
const IN_BIN = new Set(
  'bash sh ls cat cp mv rm mkdir rmdir touch chmod chown chgrp ln pwd echo date df dd grep egrep fgrep hostname kill mount umount ps sed sleep su uname true false readlink sync more less which login'.split(' '),
)
const IN_SBIN = new Set('reboot shutdown halt poweroff mkfs mkfs.ext4 fdisk fsck iptables ifconfig ip telinit'.split(' '))
const IN_USR_SBIN = new Set('useradd userdel usermod adduser deluser sshd nginx service chpasswd visudo'.split(' '))
export const SETUID = new Set(['sudo', 'su', 'passwd', 'mount', 'umount', 'chsh', 'newgrp'])
const LOCAL = new Set(
  'projects open activity skills experience dsa leetcode lc cloc theme resume cv contact motto'.split(' '),
)

export function binDir(name) {
  if (LOCAL.has(name)) return ['usr', 'local', 'bin']
  if (IN_BIN.has(name)) return ['bin']
  if (IN_SBIN.has(name)) return ['sbin']
  if (IN_USR_SBIN.has(name)) return ['usr', 'sbin']
  return ['usr', 'bin']
}

/** Puts an executable for every command into its directory, once per filesystem. */
export function installBins(fs, names) {
  if (fs.binsInstalled) return
  fs.binsInstalled = true
  for (const name of names) {
    if (!/^[\w.[-]+$/.test(name)) continue
    const dir = getNode(fs, binDir(name))
    if (!dir || Object.hasOwn(dir.children, name)) continue
    let h = 0
    for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0
    const size = name === 'bash' ? 1_446_024 : 18_000 + (h % 280_000)
    dir.children[name] = fileNode(null, {
      mode: SETUID.has(name) ? 0o4755 : 0o755,
      binary: true,
      size,
      bin: name,
    })
  }
}

/** Can this filesystem still boot? Returns null, or what the kernel would complain about. */
export function bootProblem(vm) {
  const fs = vm.fs
  if (vm.corrupt) return 'disk'
  if (!getNode(fs, ['boot', 'vmlinuz-6.8.0-portfolio'])) return 'kernel'
  if (!getNode(fs, ['sbin', 'init'])) return 'init'
  if (!getNode(fs, ['lib', 'x86_64-linux-gnu', 'libc.so.6'])) return 'libc'
  const bash = getNode(fs, ['bin', 'bash'])
  if (!bash || !bash.bin) return 'shell'
  return null
}
