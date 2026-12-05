// A small in-memory filesystem for the terminal. The portfolio's own files are
// read-only; anything a visitor creates lives in memory until the page reloads.

import { profile } from '../../data/profile.js'
import { projects, archive } from '../../data/projects.js'
import { timeline } from '../../data/experience.js'
import { coreStack, alsoShipped } from '../../data/stack.js'

export const HOME = ['home', 'sparsh']
const BOOT = new Date()

const file = (content, extra = {}) => ({ type: 'file', content, readonly: true, mtime: BOOT, ...extra })
const dir = (children, extra = {}) => ({ type: 'dir', children, readonly: true, mtime: BOOT, ...extra })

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
      lines.push('')
    }
    lines.push('## stack', p.tags.join(', '), '', `${p.built}`, '')
    lines.push('## links')
    for (const link of p.links) lines.push(`- ${link.label}: ${link.href}`)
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
      'README.md': file(projectReadme(entry)),
      '.gitignore': file(GITIGNORE[kind]),
      '.git': dir({ HEAD: file('ref: refs/heads/main\n'), config: file(`[remote "origin"]\n\turl = ${entry.code}.git\n`) }),
    }
    if (ENV_EXAMPLE[kind]) files['.env.example'] = file(ENV_EXAMPLE[kind](entry))
    if (SCRIPTS[kind])
      files['package.json'] = file(JSON.stringify({ name, version: '0.1.0', private: true, scripts: SCRIPTS[kind] }, null, 2) + '\n')
    children[name] = dir(files, { repo: { ...entry, kind } })
  }
  return dir(children)
}

const syslog = () => {
  const stamp = (offset) => {
    const d = new Date(BOOT.getTime() - offset * 1000)
    const mon = d.toLocaleString('en-US', { month: 'short' })
    const t = [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':')
    return `${mon} ${String(d.getDate()).padStart(2)} ${t}`
  }
  return [
    `${stamp(9)} portfolio kernel: [    0.000000] Booting PortfolioOS 1.0 (React 19 + Vite)`,
    `${stamp(9)} portfolio kernel: [    0.004211] Detected visitor: probably a recruiter`,
    `${stamp(8)} portfolio systemd[1]: Started curiosity.service - Endless Curiosity Daemon.`,
    `${stamp(8)} portfolio systemd[1]: Started coffee.service - Caffeine Supply.`,
    `${stamp(7)} portfolio CRON[777]: (sparsh) CMD (leetcode --daily)`,
    `${stamp(6)} portfolio vite[1337]: ready in 312 ms`,
    `${stamp(5)} portfolio sshd[404]: Connection closed: this is a portfolio, not a server`,
    `${stamp(2)} portfolio bash[1042]: session opened for user sparsh`,
  ].join('\n') + '\n'
}

/** Fills /bin with one entry per command, so `ls /bin` lists what works here. */
export function installBin(root, names) {
  const bin = root.children.bin
  for (const name of names) {
    if (Object.hasOwn(bin.children, name)) continue
    bin.children[name] = file(`#!/usr/bin/env portfolio\n# ${name}: built into this terminal. Try: man ${name}\n`, {
      exec: true,
    })
  }
}

const README = `# ~ (sparsh@portfolio)

Hi! This is a working shell. Poke around:

  ls -la            list everything here
  cd projects       go into my projects
  cat about.txt     read a file
  tree              see the whole layout
  cd projects/aura  step into a repo, then git log or npm run dev
  activity          commits across all my repos
  man <command>     read a manual page
  help              every command

Pipes, && and redirects work too:
  cat skills.txt | grep React
  history | tail -n 5
  echo "hello" > note.txt && cat note.txt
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
      [
        `## ${t.title} — ${t.where}`,
        t.period,
        t.summary,
        ...t.highlights.map((h) => `- [${h.area}] ${h.text}`),
      ].join('\n'),
    )
    .join('\n\n') + '\n'

export function createFs() {
  return dir({
    bin: dir({}),
    etc: dir({
      hostname: file('portfolio\n'),
      motd: file(
        `Welcome to PortfolioOS 1.0 (React 19 + Vite)\n\n * Owner:   ${profile.first} ${profile.last}, ${profile.badge.short} @ ${profile.badge.org}\n * Motto:   ${profile.motto}\n * Hint:    there is a hidden file in ~. ls -a finds it.\n`,
      ),
      'os-release': file('NAME="PortfolioOS"\nVERSION="1.0 (React 19 + Vite)"\nID=portfolio\nPRETTY_NAME="PortfolioOS 1.0"\n'),
      passwd: file('root:x:0:0:root:/root:/bin/bash\nsparsh:x:1000:1000:Sparsh Sharma:/home/sparsh:/bin/bash\nrecruiter:x:1001:1001:You:/home/recruiter:/bin/bash\n'),
    }),
    home: dir({
      sparsh: dir({
        'README.md': file(README),
        'about.txt': file(about()),
        'contact.txt': file(contact()),
        'skills.txt': file(skills()),
        'experience.txt': file(experience()),
        [profile.resume.file]: file('%PDF-1.7 (binary)\n', { binary: true, size: 92_160 }),
        projects: buildProjects(),
        '.bashrc': file(
          "# ~/.bashrc\nexport PS1='\\u@\\h:\\w\\$ '\nalias ll='ls -la'\nalias la='ls -a'\nalias cls='clear'\nalias gs='git status'\nalias gl='git log'\n",
        ),
        '.gitconfig': file(`[user]\n\tname = ${profile.first} ${profile.last}\n\temail = ${profile.email}\n[init]\n\tdefaultBranch = main\n`),
        '.secret': file('You found it. Now run: sudo hire sparsh\n'),
      }),
    }),
    tmp: dir({}, { readonly: false }),
    usr: dir({ bin: dir({}), share: dir({}) }),
    var: dir({ log: dir({ syslog: file(syslog()) }) }),
  })
}

/** Turns a path typed by the visitor into absolute path segments. */
export function resolvePath(cwd, path = '') {
  let segs
  if (path === '~' || path.startsWith('~/')) {
    segs = [...HOME]
    path = path.slice(1)
  } else if (path.startsWith('/')) segs = []
  else segs = [...cwd]
  for (const part of path.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') segs.pop()
    else segs.push(part)
  }
  return segs
}

export function getNode(root, segs) {
  let node = root
  for (const s of segs) {
    if (node?.type !== 'dir' || !Object.hasOwn(node.children, s)) return null
    node = node.children[s]
  }
  return node
}

/** /home/sparsh/projects -> ~/projects */
export function displayPath(segs) {
  if (HOME.every((s, i) => segs[i] === s)) {
    const rest = segs.slice(HOME.length)
    return rest.length ? `~/${rest.join('/')}` : '~'
  }
  return '/' + segs.join('/')
}

export const absPath = (segs) => '/' + segs.join('/')

/** Visitors may write in their home folder and in /tmp. */
export function canWrite(segs) {
  return (segs[0] === 'tmp' && segs.length > 1) || (HOME.every((s, i) => segs[i] === s) && segs.length > HOME.length)
}

export function nodeSize(node) {
  if (node.type === 'dir') return 4096
  return node.size ?? new TextEncoder().encode(node.content).length
}

/** The repository a path sits in (nearest folder with a repo), as { repo, segs }. */
export function repoAt(root, segs) {
  for (let i = segs.length; i > 0; i--) {
    const node = getNode(root, segs.slice(0, i))
    if (node?.repo) return { repo: node.repo, segs: segs.slice(0, i) }
  }
  return null
}

/** Every path below a node, for tree, find and tab completion. */
export function walk(node, prefix, out = [], depth = 0) {
  if (node.type !== 'dir') return out
  for (const [name, child] of Object.entries(node.children).sort(([a], [b]) => a.localeCompare(b))) {
    out.push({ path: prefix ? `${prefix}/${name}` : name, name, node: child, depth })
    walk(child, prefix ? `${prefix}/${name}` : name, out, depth + 1)
  }
  return out
}
