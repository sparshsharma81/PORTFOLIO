// git and gh. Commit history comes from the real per-repo activity data;
// anything a visitor adds or commits lives only in this session.

import { A, C, M, R, V } from './spans.jsx'
import { absPath, can, getNode, repoAt, repoName, resolvePath, walk } from './fs.js'
import { activityMonths, activityRows } from '../../data/activity.js'
import { archive } from '../../data/projects.js'
import { profile } from '../../data/profile.js'
import { openExternal } from '../../lib/browser.js'

const NOT_A_REPO = 'fatal: not a git repository (or any of the parent directories): .git'
const monthLabel = (ym) => {
  const [y, m] = ym.split('-').map(Number)
  return new Date(y, m - 1).toLocaleString('en-US', { month: 'short', year: 'numeric' })
}
const hash = () => Math.floor(Math.random() * 0xfffffff).toString(16).padStart(7, '0')

/** Files a visitor created inside the repo that git would see as changes. */
function changes(sh, root) {
  const repoNode = getNode(sh.fs, root.segs)
  const base = absPath(root.segs)
  const created = walk(repoNode, '')
    .filter((e) => e.node.type === 'file' && e.node.created && !e.node.committed)
    // A file inside a nested repo (e.g. ~/projects/aura) belongs to that repo.
    .filter((e) => repoAt(sh.fs, [...root.segs, ...e.path.split('/')]).segs.length === root.segs.length)
    .map((e) => ({ rel: e.path, abs: `${base === '/' ? '' : base}/${e.path}`, node: e.node }))
  return {
    staged: created.filter((f) => sh.git.staged.has(f.abs)),
    untracked: created.filter((f) => !sh.git.staged.has(f.abs)),
  }
}

function repoLog(repo, sh, root, args) {
  const local = sh.git.commits.filter((c) => c.root === absPath(root.segs)).reverse()
  const out = local.flatMap((c) =>
    args.includes('--oneline')
      ? [
          <>
            <A>{c.hash}</A> {c.message}
          </>,
        ]
      : [
          <A>commit {c.hash}</A>,
          `Author: Recruiter <you@company.com>`,
          `Date:   ${c.date.toString().slice(0, 24)}`,
          '',
          `    ${c.message}`,
          '',
        ],
  )

  const row = activityRows.find((r) => r.repo === repoName(repo.name))
  if (!row) return [...out, <M>{repo.commits} commits on main</M>]
  const max = Math.max(...row.counts)
  const months = activityMonths.map((m, i) => [m, row.counts[i]]).filter(([, n]) => n > 0).reverse()
  return [
    ...out,
    <>
      <A>{repo.name}</A> <M>· {row.counts.reduce((a, b) => a + b, 0)} commits on main, by month</M>
    </>,
    ...months.map(([m, n]) => (
      <>
        <M>{monthLabel(m).padEnd(9)}</M> <span className="a">{'█'.repeat(Math.max(1, Math.round((n / max) * 24)))}</span> {n}
      </>
    )),
    <>
      <M>source:</M>{' '}
      <a className="a" href={repo.code} target="_blank" rel="noopener noreferrer">
        {repo.code.replace('https://', '')}
      </a>
    </>,
  ]
}

/** All repos at a glance: the summary that used to live in `git log` at ~. */
export function activity() {
  const totals = activityRows.map((r) => [r.repo, r.counts.reduce((a, b) => a + b, 0)]).sort((a, b) => b[1] - a[1])
  const max = totals[0][1]
  return [
    <>
      <A>{totals.reduce((a, [, n]) => a + n, 0)} commits</A> across <A>{totals.length}</A> solo repos
    </>,
    <>
      Jul 2024 → May 2026, <A>23 months</A> in a row
    </>,
    <M>busiest month: Jun 2025 (EduConnect + CareCall, 129 commits)</M>,
    '',
    ...totals.map(([repo, n]) => (
      <>
        <C>{repo.padEnd(12)}</C>
        <span className="a">{'█'.repeat(Math.max(1, Math.round((n / max) * 22))).padEnd(23)}</span>
        {n}
      </>
    )),
    '',
    <>
      <M>one repo in detail:</M> <C>cd projects/aura &amp;&amp; git log</C> <M>· heatmap:</M> <C>open activity</C>
    </>,
  ]
}

const GIT_HELP = [
  'usage: git <command> [<args>]',
  '',
  <A>examine</A>,
  '   status     show the working tree status',
  '   log        show commit history (try it inside projects/aura)',
  '   shortlog   commit count per author (-sn); all repos: activity',
  '   diff       show changes',
  <A>grow and work</A>,
  '   add        add file contents to the index',
  '   commit     record changes (-m "message")',
  '   branch     list branches        checkout/switch  change branch',
  <A>collaborate</A>,
  '   remote     show remotes (-v)    clone    clone a repo',
  '   pull       fetch and merge      push     update the remote',
]

export function createGit() {
  const git = ({ args, sh }) => {
    const [sub, ...rest] = args
    if (!sub || sub === 'help' || sub === '--help' || sub === '-h') return GIT_HELP
    if (sub === '--version' || sub === 'version') return ['git version 2.47.1']

    if (sub === 'clone') {
      const target = rest.find((a) => !a.startsWith('-'))
      if (!target) return { err: ['fatal: You must specify a repository to clone.'], code: 128 }
      const name = target.replace(/\.git$/, '').split('/').pop()
      const entry = archive.find((e) => repoName(e.name) === repoName(name))
      if (!entry) return { err: [`fatal: repository '${target}' not found`], code: 128 }
      const dir = repoName(entry.name)
      return [
        `Cloning into '${dir}'...`,
        `remote: Enumerating objects: done.`,
        `Receiving objects: 100% (${entry.commits}/${entry.commits}), done.`,
        <>
          <M>already here:</M> <C>cd ~/projects/{dir}</C> <M>· or on GitHub:</M>{' '}
          <a className="a" href={entry.code} target="_blank" rel="noopener noreferrer">
            {entry.code.replace('https://', '')}
          </a>
        </>,
      ]
    }

    if (sub === 'config') {
      if (rest.includes('user.name')) return [`${profile.first} ${profile.last}`]
      if (rest.includes('user.email')) return [profile.email]
      if (rest.includes('--list') || rest.includes('-l'))
        return [`user.name=${profile.first} ${profile.last}`, `user.email=${profile.email}`, 'init.defaultbranch=main', 'core.editor=vim']
      return { err: ['usage: git config [--list | <name>]'] }
    }

    if (sub === 'init') {
      const root = repoAt(sh.fs, sh.cwd)
      if (root) return [`Reinitialized existing Git repository in ${absPath(root.segs)}/.git/`]
      const node = getNode(sh.fs, sh.cwd)
      if (!node || !can(sh, node, 'w')) return { err: [`${absPath(sh.cwd)}/.git: Permission denied`], code: 1 }
      node.repo = { name: sh.cwd[sh.cwd.length - 1], code: null }
      return [`Initialized empty Git repository in ${absPath(sh.cwd)}/.git/`]
    }

    const root = repoAt(sh.fs, sh.cwd)
    if (!root) {
      const err = [NOT_A_REPO]
      // A nudge for visitors who try git in ~ or ~/projects.
      if (sh.cwd[0] === 'home') err.push(<M>hint: every folder in ~/projects is a repo. try: cd ~/projects/aura</M>)
      return { err, code: 128 }
    }
    const { repo } = root
    const { staged, untracked } = changes(sh, root)
    const unpushed = sh.git.commits.filter((c) => c.root === absPath(root.segs) && !c.pushed)

    switch (sub) {
      case 'status': {
        const short = rest.includes('-s') || rest.includes('--short')
        if (short) return [...staged.map((f) => <><V>A </V> {f.rel}</>), ...untracked.map((f) => <><R>??</R> {f.rel}</>)]
        const out = [`On branch ${sh.git.branch}`]
        if (unpushed.length) out.push(`Your branch is ahead of 'origin/main' by ${unpushed.length} commit${unpushed.length > 1 ? 's' : ''}.`, <M>  (use "git push" to publish your local commits)</M>)
        else out.push(`Your branch is up to date with 'origin/main'.`)
        if (staged.length)
          out.push('', 'Changes to be committed:', <M>  (use "git restore --staged &lt;file&gt;..." to unstage)</M>, ...staged.map((f) => <V>{`        new file:   ${f.rel}`}</V>))
        if (untracked.length)
          out.push('', 'Untracked files:', <M>  (use "git add &lt;file&gt;..." to include in what will be committed)</M>, ...untracked.map((f) => <R>{`        ${f.rel}`}</R>))
        if (!staged.length && !untracked.length) out.push('', 'nothing to commit, working tree clean')
        else if (!staged.length) out.push('', 'nothing added to commit but untracked files present (use "git add" to track)')
        return out
      }

      case 'add': {
        if (!rest.length) return ['Nothing specified, nothing added.', <M>hint: maybe you wanted to say 'git add .'?</M>]
        const all = rest.some((a) => a === '.' || a === '-A' || a === '--all' || a === '*')
        if (all) {
          untracked.forEach((f) => sh.git.staged.add(f.abs))
          return []
        }
        const err = []
        for (const p of rest) {
          const segs = resolvePath(sh.cwd, p)
          const node = getNode(sh.fs, segs)
          if (!node) {
            err.push(`fatal: pathspec '${p}' did not match any files`)
            continue
          }
          const abs = absPath(segs)
          untracked.filter((f) => f.abs === abs || f.abs.startsWith(abs + '/')).forEach((f) => sh.git.staged.add(f.abs))
        }
        return { err, code: err.length ? 128 : 0 }
      }

      case 'restore':
      case 'reset': {
        staged.forEach((f) => sh.git.staged.delete(f.abs))
        return []
      }

      case 'commit': {
        const mIdx = rest.findIndex((a) => a === '-m' || a.startsWith('-m') || a === '-am')
        const message = mIdx >= 0 ? (rest[mIdx].length > 2 && rest[mIdx] !== '-am' ? rest[mIdx].slice(2) : rest[mIdx + 1]) : null
        if (!staged.length) {
          if (untracked.length)
            return { out: [`On branch ${sh.git.branch}`, 'nothing added to commit but untracked files present (use "git add" to track)'], code: 1 }
          return { out: [`On branch ${sh.git.branch}`, 'nothing to commit, working tree clean'], code: 1 }
        }
        if (!message) return { err: ['Aborting commit due to empty commit message.', <M>hint: git commit -m "your message"</M>] }
        const commit = { hash: hash(), message, date: new Date(), root: absPath(root.segs), pushed: false }
        sh.git.commits.push(commit)
        staged.forEach((f) => {
          f.node.committed = true
          sh.git.staged.delete(f.abs)
        })
        return [
          `[${sh.git.branch} ${commit.hash}] ${message}`,
          ` ${staged.length} file${staged.length > 1 ? 's' : ''} changed`,
          ...staged.map((f) => ` create mode 100644 ${f.rel}`),
        ]
      }

      case 'push': {
        if (!unpushed.length) return ['Everything up-to-date']
        return {
          err: [
            `remote: Permission to ${profile.github.handle}/${repo.name}.git denied to recruiter.`,
            `fatal: unable to access '${repo.code ?? 'origin'}.git/': The requested URL returned error: 403`,
            <M>(want write access? run: contact 😄)</M>,
          ],
          code: 128,
        }
      }

      case 'pull':
      case 'fetch':
        return sub === 'pull' ? ['Already up to date.'] : []

      case 'log':
        return repoLog(repo, sh, root, rest)

      case 'shortlog': {
        const row = activityRows.find((r) => r.repo === repoName(repo.name))
        const total = row ? row.counts.reduce((a, b) => a + b, 0) : repo.commits
        return [`${String(total).padStart(6)}\t${profile.first} ${profile.last}`]
      }

      case 'branch':
        if (rest.length && !rest[0].startsWith('-')) {
          sh.git.branches = [...new Set([...(sh.git.branches ?? []), rest[0]])]
          return []
        }
        return [
          ...[...new Set(['main', sh.git.branch, ...(sh.git.branches ?? [])])].sort().map((b) =>
            b === sh.git.branch ? <V>* {b}</V> : `  ${b}`,
          ),
          ...(rest.includes('-a') ? [<R>  remotes/origin/main</R>] : []),
        ]

      case 'checkout':
      case 'switch': {
        const create = rest.includes('-b') || rest.includes('-c')
        const name = rest.find((a) => !a.startsWith('-'))
        if (!name) return { err: [`fatal: you must specify a branch to ${sub}`] }
        const known = ['main', ...(sh.git.branches ?? [])]
        if (name === sh.git.branch && !create) return [`Already on '${name}'`]
        if (create) {
          sh.git.branches = [...new Set([...(sh.git.branches ?? []), name])]
          sh.git.branch = name
          return [`Switched to a new branch '${name}'`]
        }
        if (!known.includes(name)) return { err: [`error: pathspec '${name}' did not match any file(s) known to git`] }
        sh.git.branch = name
        return [`Switched to branch '${name}'`]
      }

      case 'remote':
        if (!repo.code) return []
        return rest.includes('-v')
          ? [`origin\t${repo.code}.git (fetch)`, `origin\t${repo.code}.git (push)`]
          : ['origin']

      case 'diff':
        if (rest.includes('--staged') || rest.includes('--cached'))
          return staged.flatMap((f) => [
            <A>diff --git a/{f.rel} b/{f.rel}</A>,
            'new file mode 100644',
            ...f.node.content.replace(/\n$/, '').split('\n').filter(Boolean).map((l) => <V>+{l}</V>),
          ])
        return []

      case 'stash':
        return ['No local changes to save']

      case 'blame':
        return rest[0]
          ? [<M>every line: {profile.first} {profile.last}. solo builds, no one else to blame.</M>]
          : { err: ['usage: git blame <file>'] }

      default:
        return { err: [`git: '${sub}' is not a git command. See 'git --help'.`] }
    }
  }

  const gh = ({ args, sh }) => {
    const [sub, action, target] = args
    const usage = [
      'Work seamlessly with GitHub from the command line.',
      '',
      <A>usage</A>,
      '  gh repo list            list my repositories',
      '  gh repo view [name]     show a repo README',
      '  gh browse               open the current repo on GitHub',
      '  gh auth status          who is logged in',
    ]
    if (!sub || sub === '--help') return usage
    if (sub === '--version') return ['gh version 2.63.0']
    if (sub === 'auth') return [`github.com`, `  ✓ Logged in to github.com account ${profile.github.handle}`, `  - Active account: true`]
    if (sub === 'browse') {
      const root = repoAt(sh.fs, sh.cwd)
      const url = root?.repo.code ?? profile.github.url
      setTimeout(() => openExternal(url), 200)
      return [<>Opening <C>{url.replace('https://', '')}</C> in your browser.</>]
    }
    if (sub === 'repo' && action === 'list') {
      return [
        <M>Showing {archive.length} of {archive.length} repositories in @{profile.github.handle}</M>,
        '',
        ...archive.map((e) => (
          <>
            <C>{`${profile.github.handle}/${repoName(e.name)}`.padEnd(32)}</C>
            {e.stack.slice(0, 3).join(', ').slice(0, 28).padEnd(30)}
            <M>{e.year}</M>
          </>
        )),
      ]
    }
    if (sub === 'repo' && action === 'view') {
      const name = target ?? repoAt(sh.fs, sh.cwd)?.repo.name
      const node = name && getNode(sh.fs, resolvePath(['home', 'sparsh', 'projects'], `${repoName(name.split('/').pop())}/README.md`))
      if (!node) return { err: [`GraphQL: Could not resolve to a Repository with the name '${name ?? ''}'.`] }
      return node.content.replace(/\n$/, '').split('\n').map((l) => (l.startsWith('#') ? <A>{l}</A> : l))
    }
    return { err: [`unknown command "${args.join(' ')}" for "gh"`], out: usage }
  }

  return { git, gh }
}
