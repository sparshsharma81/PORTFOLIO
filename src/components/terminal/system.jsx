// System administration: sudo, su, passwd, users, power, processes, the
// (offline) network, disks and apt. Everything acts on the in-memory VM:
// `sudo rm -rf /` really empties this VM's disk, and nothing else.

import { A, C, M, R, V } from './spans.jsx'
import {
  absPath,
  accounts,
  addChild,
  binDir,
  can,
  dirNode,
  fakeHash,
  fileNode,
  getNode,
  homeOf,
  installBins,
  isRoot,
  lookup,
  newNode,
  readText,
  removeChild,
  resolvePath,
  writeContent,
  cannotModify,
  dict,
} from './fs.js'
import { DISK_SIZE, note, raise, serviceUp } from './machine.js'
import { Interrupt } from './signals.js'
import { humanSize, parseOpts } from './coreutils.jsx'
import { defaultEnv, junk } from './shell.jsx'

// ---------- accounts ----------

const etcFile = (sh, name) => getNode(sh.fs, ['etc', name])

function appendLog(sh, file, line) {
  const n = getNode(sh.fs, ['var', 'log', file])
  if (n?.type !== 'file') return
  const d = new Date()
  const stamp = `${d.toLocaleString('en-US', { month: 'short' })} ${String(d.getDate()).padStart(2)} ${d.toTimeString().slice(0, 8)}`
  const next = `${n.content ?? ''}${stamp} ${sh.vm.hostname} ${line}\n`
  n.content = next.length > 64000 ? next.slice(-48000) : next
}

function shadowHash(sh, user) {
  const n = etcFile(sh, 'shadow')
  if (n?.type !== 'file') return undefined
  const line = (n.content ?? '').split('\n').find((l) => l.split(':')[0] === user)
  return line ? line.split(':')[1] : undefined
}

function setShadowHash(sh, user, hash) {
  const n = etcFile(sh, 'shadow')
  if (n?.type !== 'file') return false
  const lines = (n.content ?? '').replace(/\n$/, '').split('\n')
  const k = lines.findIndex((l) => l.split(':')[0] === user)
  const entry = `${user}:${hash}:20430:0:99999:7:::`
  if (k === -1) lines.push(entry)
  else {
    const f = lines[k].split(':')
    f[1] = hash
    lines[k] = f.join(':')
  }
  n.content = lines.join('\n') + '\n'
  return true
}

export function checkPassword(sh, user, password) {
  const hash = shadowHash(sh, user)
  if (hash === undefined) return false
  if (hash === '') return true
  if (hash.startsWith('!') || hash.startsWith('*')) return false
  return hash === fakeHash(password)
}

/** What /etc/sudoers says about `user`: { error } or { allowed, nopasswd }. */
function sudoers(sh, user) {
  const n = etcFile(sh, 'sudoers')
  if (!n || n.type !== 'file')
    return { error: ['sudo: unable to stat /etc/sudoers: No such file or directory', 'sudo: no valid sudoers sources found, quitting', 'sudo: error initializing audit plugin sudoers_audit'] }
  if (n.owner !== 'root') return { error: [`sudo: /etc/sudoers is owned by uid ${accounts(sh).users[n.owner]?.uid ?? 1000}, should be 0`, 'sudo: no valid sudoers sources found, quitting'] }
  if (n.mode & 0o002) return { error: ['sudo: /etc/sudoers is world writable', 'sudo: no valid sudoers sources found, quitting'] }
  const groups = accounts(sh).users[user]?.groups ?? []
  let allowed = false
  let nopasswd = false
  const lines = (n.content ?? '').split('\n')
  for (let k = 0; k < lines.length; k++) {
    const line = lines[k].trim()
    if (!line || line.startsWith('#') || /^Defaults\b/.test(line) || /^@include/.test(line)) continue
    const m = /^(%?[\w.-]+)\s+[\w.,-]+\s*=\s*(\([^)]*\))?\s*((?:NO)?PASSWD:)?\s*(\S.*)$/.exec(line)
    if (!m) return { error: [`sudo: >>> /etc/sudoers: syntax error near line ${k + 1} <<<`, `sudo: parse error in /etc/sudoers near line ${k + 1}`, 'sudo: no valid sudoers sources found, quitting'] }
    const who = m[1]
    const match = who.startsWith('%') ? groups.includes(who.slice(1)) : who === user || who === 'ALL'
    if (match && /\bALL\b/.test(m[4])) {
      allowed = true
      if (m[3] === 'NOPASSWD:') nopasswd = true
    }
  }
  return { allowed, nopasswd }
}

/** Up to `tries` password prompts. Prints sudo's messages; true when one was right. */
async function authenticate(api, user, prompt, tries = 3, fromStdin = false) {
  const { sh } = api
  if (shadowHash(sh, user) === undefined) {
    api.error([`${api.name}: Authentication service cannot retrieve authentication info`])
    return false
  }
  for (let k = 0; k < tries; k++) {
    const pw = fromStdin ? (api.stdin?.length ? api.stdin.shift() : null) : await api.readLine(prompt, { mask: true, tty: true })
    if (pw == null) {
      api.error([`${api.name}: no password was provided`])
      return false
    }
    if (checkPassword(sh, user, pw)) return true
    await api.sleep(700)
    if (k < tries - 1) api.error(['Sorry, try again.'])
  }
  api.error([`${api.name}: ${tries} incorrect password attempt${tries > 1 ? 's' : ''}`])
  return false
}

/** A view of the shell running as another user (sudo, su -c). */
function runAs(sh, user, { login = true } = {}) {
  const as = Object.create(sh)
  as.user = user
  as.cwd = [...sh.cwd]
  as.env = dict({ ...sh.env })
  as.exported = new Set(sh.exported)
  const fresh = defaultEnv(sh, user)
  for (const k of ['USER', 'LOGNAME', 'HOME', 'PATH', 'SHELL']) if (login || k !== 'PATH') as.env[k] = fresh[k]
  as.env.SUDO_USER = sh.user
  as.sessions = []
  return as
}

const usage = (lines) => ({ err: lines, code: 1 })

// ---------- packages ----------

const COREUTILS = 'ls cat cp mv rm mkdir rmdir touch chmod chown chgrp ln pwd echo date df dd head tail wc sort uniq tac nl cut tr tee basename dirname realpath readlink stat du seq yes sleep true false env printenv id whoami uname sha256sum sha1sum sha512sum base64 shuf printf test mktemp'.split(' ')
const PACKAGES = {
  coreutils: { version: '9.4-3ubuntu6', essential: true, bins: COREUTILS },
  bash: { version: '5.2.21-2ubuntu4', essential: true, bins: ['bash', 'sh'] },
  sudo: { version: '1.9.15p5-3ubuntu5', bins: ['sudo', 'visudo'] },
  git: { version: '1:2.43.0-1ubuntu7', bins: ['git'] },
  curl: { version: '8.5.0-2ubuntu10', bins: ['curl'] },
  wget: { version: '1.21.4-1ubuntu4', bins: ['wget'] },
  vim: { version: '2:9.1.0016-1ubuntu7', bins: ['vim', 'vi'] },
  'openssh-server': { version: '1:9.6p1-3ubuntu13', bins: ['sshd'], service: 'ssh' },
  nginx: { version: '1.24.0-2ubuntu7', bins: ['nginx'], service: 'nginx' },
  python3: { version: '3.12.3-0ubuntu2', bins: ['python3', 'python', 'pip'] },
  nodejs: { version: '22.12.0-1nodesource1', bins: ['node', 'npm', 'npx'] },
  libc6: { version: '2.39-0ubuntu8', essential: true, files: [['lib', 'x86_64-linux-gnu', 'libc.so.6']] },
  cowsay: { version: '3.03+dfsg2-8', bins: ['cowsay'] },
  'fortune-mod': { version: '1:1.99.1-7.3', bins: ['fortune'] },
  sl: { version: '5.02-1', bins: ['sl'] },
  nmap: { version: '7.94+git20230807-3build2', bins: ['nmap'] },
  'netcat-openbsd': { version: '1.226-1ubuntu2', bins: ['nc'] },
  'net-tools': { version: '2.10-0.1ubuntu4', bins: ['ifconfig', 'netstat'] },
}

const pkgFiles = (pkg) => [...(pkg.bins ?? []).map((b) => [...binDir(b), b]), ...(pkg.files ?? [])]
const installed = (sh, pkg) => pkgFiles(pkg).every((segs) => getNode(sh.fs, segs))

// ---------- network (there is none) ----------

const LOCAL = new Set(['localhost', '127.0.0.1', '::1', 'portfolio', '0.0.0.0', '127.0.1.1', 'ip6-localhost'])
const isLocal = (sh, host) => LOCAL.has(host) || host === sh.vm.hostname
const isIp = (host) => /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')

function openPorts(vm) {
  const ports = []
  if (serviceUp(vm, 'ssh')) ports.push([22, 'ssh', 'sshd', 640])
  if (serviceUp(vm, 'nginx')) ports.push([80, 'http', 'nginx', 702])
  if (vm.procs.some((p) => p.pid === 1337)) ports.push([5173, 'unknown', 'node', 1337])
  return ports
}

const OFFLINE = <M>(sandbox: this VM has no network; only localhost answers)</M>

function parseUrl(raw) {
  const m = /^(?:([a-z]+):\/\/)?([^/:?#]+)(?::(\d+))?([^?#]*)/i.exec(raw)
  if (!m) return null
  const scheme = (m[1] ?? 'http').toLowerCase()
  return { scheme, host: m[2], port: Number(m[3] ?? (scheme === 'https' ? 443 : 80)), path: m[4] || '/' }
}

function fetchLocal(sh, url) {
  const ports = openPorts(sh.vm)
  if (!ports.some(([p]) => p === url.port)) return { refused: true }
  if (url.port === 5173) return { status: 200, body: '<!doctype html>\n<html lang="en">\n  <head><script type="module" src="/@vite/client"></script></head>\n  <body><div id="root"></div></body>\n</html>' }
  if (url.port !== 80) return { status: 400, body: 'SSH-2.0-OpenSSH_9.6p1 Ubuntu-3ubuntu13\nProtocol mismatch.' }
  const segs = resolvePath(['var', 'www', 'html'], url.path === '/' ? 'index.html' : url.path)
  const n = getNode(sh.fs, segs)
  if (n?.type === 'file') return { status: 200, body: readText(n, sh).replace(/\n$/, '') }
  return { status: 404, body: '<html>\n<head><title>404 Not Found</title></head>\n<body>\n<center><h1>404 Not Found</h1></center>\n<hr><center>nginx/1.24.0 (Ubuntu)</center>\n</body>\n</html>' }
}

function saveFile(sh, path, text) {
  const r = lookup(sh, path)
  if (r.err && r.err !== 'No such file or directory') return r.err
  if (r.node) {
    if (r.node.type !== 'file' || !can(sh, r.node, 'w')) return 'Permission denied'
    return writeContent(sh, r.node, text)
  }
  const parent = getNode(sh.fs, r.segs.slice(0, -1))
  const why = cannotModify(sh, parent)
  if (why) return why
  return addChild(sh, parent, r.name, newNode(sh, 'file', { content: text }))
}

// ---------- disks ----------

function parseSize(s) {
  const m = /^(\d+)([KMGkmgcwb]?)(B|iB)?$/.exec(s ?? '')
  if (!m) return null
  const unit = { '': 1, c: 1, w: 2, b: 512, k: 1024, K: 1024, m: 1024 ** 2, M: 1024 ** 2, g: 1024 ** 3, G: 1024 ** 3 }[m[2]]
  return Number(m[1]) * unit
}

const bytesHuman = (n) => {
  const units = [['TB', 1e12], ['GB', 1e9], ['MB', 1e6], ['kB', 1e3]]
  const iec = [['TiB', 1024 ** 4], ['GiB', 1024 ** 3], ['MiB', 1024 ** 2], ['KiB', 1024]]
  const pick = (list) => list.find(([, v]) => n >= v)
  const si = pick(units)
  const bi = pick(iec)
  if (!si) return `${n} bytes`
  return `${n} bytes (${(n / si[1]).toFixed(1)} ${si[0]}, ${(n / bi[1]).toFixed(1)} ${bi[0]}) copied`
}

/** Destroys the disk under the running system: everything still in memory works until it doesn't. */
function wreckDisk(api) {
  const vm = api.sh.vm
  vm.corrupt = true
  appendLog(api.sh, 'kern.log', 'kernel: EXT4-fs error (device sda1): ext4_validate_block_bitmap: bad block bitmap checksum')
}

// ---------- the commands ----------

export function createSystem() {
  const sudo = async (api) => {
    const { args, sh } = api
    let i = 0
    let shell = null
    let user = 'root'
    let stdinPw = false
    let list = false
    let validate = false
    for (; i < args.length; i++) {
      const a = args[i]
      if (a === '--') {
        i++
        break
      }
      if (!a.startsWith('-') || a === '-') break
      if (a === '-u' || a === '--user') user = args[++i] ?? ''
      else if (a === '-V' || a === '--version') return ['Sudo version 1.9.15p5', 'Sudoers policy plugin version 1.9.15p5']
      else if (a === '-h' || a === '--help') return ['usage: sudo -h | -K | -k | -V', 'usage: sudo -v [-ns] [-u user]', 'usage: sudo -l [-ns] [-u user] [command]', 'usage: sudo [-EHkS] [-u user] [-i | -s] [command [arg ...]]']
      else if (a === '-k' || a === '-K') sh.vm.sudoUntil = 0
      else {
        for (const f of a.slice(1)) {
          if (f === 'i') shell = 'login'
          else if (f === 's') shell = 'shell'
          else if (f === 'S') stdinPw = true
          else if (f === 'l') list = true
          else if (f === 'v') validate = true
          else if (f === 'k' || f === 'K') sh.vm.sudoUntil = 0
          else if (f === 'u') user = args[++i] ?? ''
          else if (!'EHnbP'.includes(f)) return usage([`sudo: invalid option -- '${f}'`, 'usage: sudo -h | -K | -k | -V'])
        }
      }
    }
    const cmd = args.slice(i)
    if (!cmd.length && !shell && !list && !validate) {
      if (args.some((a) => /^-[kK]$/.test(a))) return []
      return usage(['usage: sudo -h | -K | -k | -V', 'usage: sudo -v [-ns] [-u user]', 'usage: sudo -l [-ns] [-u user] [command]', 'usage: sudo [-EHkS] [-u user] [-i | -s] [command [arg ...]]'])
    }

    // The one sudo every recruiter should run.
    if (cmd[0] === 'hire')
      return [
        <M>[sudo] password for {sh.user}: ********</M>,
        <>
          <A>Access granted.</A> Sparsh has been added to your shortlist.
        </>,
        <>
          <M>next step:</M> <C>resume</C> <M>or</M> <C>contact</C>
        </>,
      ]

    // sudo checks its own binary and its policy before anything else.
    const self = getNode(sh.fs, ['usr', 'bin', 'sudo'])
    if (!self || self.owner !== 'root' || !(self.mode & 0o4000)) return note(sh.vm, 'sudo-broken'), usage(['sudo: /usr/bin/sudo must be owned by uid 0 and have the setuid bit set'])
    if (!accounts(sh).users[sh.user]) return usage([`sudo: you do not exist in the passwd database`])
    const policy = sudoers(sh, sh.user)
    if (policy.error) return note(sh.vm, 'sudo-broken'), usage(policy.error)
    if (!accounts(sh).users[user]) return usage([`sudo: unknown user ${user}`, 'sudo: error initializing audit plugin sudoers_audit'])

    if (!isRoot(sh) && !(policy.nopasswd || Date.now() < sh.vm.sudoUntil)) {
      const ok = await authenticate(api, sh.user, `[sudo] password for ${sh.user}: `, 3, stdinPw)
      if (!ok) {
        note(sh.vm, 'sudo-fail')
        appendLog(sh, 'auth.log', `sudo: ${sh.user} : 3 incorrect password attempts ; TTY=pts/0 ; PWD=${absPath(sh.cwd)} ; USER=${user} ; COMMAND=${cmd.join(' ')}`)
        return { code: 1 }
      }
      if (policy.allowed) sh.vm.sudoUntil = Date.now() + 15 * 60 * 1000
    }
    if (!isRoot(sh) && !policy.allowed) {
      appendLog(sh, 'auth.log', `sudo: ${sh.user} : user NOT in sudoers ; TTY=pts/0 ; PWD=${absPath(sh.cwd)} ; USER=${user} ; COMMAND=${cmd.join(' ')}`)
      note(sh.vm, 'sudo-denied')
      return usage([`${sh.user} is not in the sudoers file.`, <M>(this incident has been logged to /var/log/auth.log)</M>])
    }
    if (validate) return []
    if (list)
      return [
        `Matching Defaults entries for ${sh.user} on ${sh.vm.hostname}:`,
        '    env_reset, mail_badpass, secure_path=/usr/local/sbin\\:/usr/local/bin\\:/usr/sbin\\:/usr/bin\\:/sbin\\:/bin, use_pty',
        '',
        `User ${sh.user} may run the following commands on ${sh.vm.hostname}:`,
        `    (ALL : ALL) ${policy.nopasswd ? 'NOPASSWD: ' : ''}ALL`,
      ]
    appendLog(sh, 'auth.log', `sudo: ${sh.user} : TTY=pts/0 ; PWD=${absPath(sh.cwd)} ; USER=${user} ; COMMAND=${cmd.length ? cmd.join(' ') : '/bin/bash'}`)

    if (shell && !cmd.length) {
      if (api.rt.atPrompt(api.ctx)) {
        await api.rt.pushSession(api.ctx, user, { login: shell === 'login' })
        if (user === 'root') note(sh.vm, 'root-shell')
        return []
      }
      if (api.stdin) return { code: await api.rt.runScript(api.stdin.join('\n'), ['bash'], { ...api.ctx, sh: runAs(sh, user) }) }
      return []
    }
    const as = runAs(sh, user, { login: true })
    const found = api.rt.findExecutable(cmd[0], as)
    if (found.missing) return usage([`sudo: ${cmd[0]}: command not found`])
    return { code: await api.run(cmd, { sh: as }) }
  }

  const su = async (api) => {
    const { args, sh } = api
    let login = false
    let command = null
    let user = null
    for (let i = 0; i < args.length; i++) {
      const a = args[i]
      if (a === '-' || a === '-l' || a === '--login') login = true
      else if (a === '-c' || a === '--command') command = args[++i] ?? ''
      else if (a === '-h' || a === '--help') return ['Usage:', ' su [options] [-] [<user> [<argument>...]]']
      else if (a.startsWith('-')) continue
      else if (!user) user = a
    }
    user ??= 'root'
    if (!accounts(sh).users[user]) return usage([`su: user ${user} does not exist or the user entry does not contain all the required fields`])
    if (!isRoot(sh)) {
      const pw = await api.readLine('Password: ', { mask: true, tty: true })
      if (pw == null || !checkPassword(sh, user, pw)) {
        await api.sleep(1500)
        appendLog(sh, 'auth.log', `su: FAILED SU (to ${user}) ${sh.user} on pts/0`)
        const locked = (shadowHash(sh, user) ?? '').startsWith('!')
        note(sh.vm, 'su-fail')
        return usage(['su: Authentication failure', ...(locked && user === 'root' ? [<M>(root has no password on this box yet. set one with: sudo passwd root)</M>] : [])])
      }
    }
    appendLog(sh, 'auth.log', `su: (to ${user}) ${sh.user} on pts/0`)
    if (command !== null) return { code: await api.rt.runScript(command, ['bash'], { ...api.ctx, sh: runAs(sh, user, { login }) }) }
    if (api.rt.atPrompt(api.ctx)) {
      await api.rt.pushSession(api.ctx, user, { login })
      if (user === 'root') note(sh.vm, 'root-shell')
      return []
    }
    if (api.stdin) return { code: await api.rt.runScript(api.stdin.join('\n'), ['bash'], { ...api.ctx, sh: runAs(sh, user, { login }) }) }
    return []
  }

  const passwd = async (api) => {
    const { args, sh } = api
    const { flags, rest } = parseOpts(args)
    const target = rest[0] ?? sh.user
    if (target !== sh.user && !isRoot(sh)) return usage([`passwd: You may not view or modify password information for ${target}.`])
    if (!accounts(sh).users[target]) return usage([`passwd: user '${target}' does not exist`])
    if (flags.has('S')) {
      const h = shadowHash(sh, target) ?? ''
      return [`${target} ${h.startsWith('!') ? 'L' : h === '' ? 'NP' : 'P'} 12/07/2026 0 99999 7 -1`]
    }
    if (flags.has('l') || flags.has('d') || flags.has('u')) {
      if (!isRoot(sh)) return usage(['passwd: Permission denied.'])
      const h = shadowHash(sh, target) ?? ''
      setShadowHash(sh, target, flags.has('d') ? '' : flags.has('l') ? (h.startsWith('!') ? h : `!${h}`) : h.replace(/^!/, ''))
      return ['passwd: password changed.']
    }
    if (!isRoot(sh)) {
      api.write([`Changing password for ${target}.`])
      const cur = await api.readLine('Current password: ', { mask: true, tty: true })
      if (cur == null || !checkPassword(sh, target, cur)) {
        await api.sleep(700)
        return usage(['passwd: Authentication token manipulation error', 'passwd: password unchanged'])
      }
    }
    const a = await api.readLine('New password: ', { mask: true, tty: true })
    if (a == null) return usage(['passwd: Authentication token manipulation error', 'passwd: password unchanged'])
    if (!a) return usage(['No password has been supplied.', 'passwd: Authentication token manipulation error', 'passwd: password unchanged'])
    const b = await api.readLine('Retype new password: ', { mask: true, tty: true })
    if (a !== b) return usage(['Sorry, passwords do not match.', 'passwd: Authentication token manipulation error', 'passwd: password unchanged'])
    if (!setShadowHash(sh, target, fakeHash(a))) return usage(['passwd: Authentication token manipulation error', 'passwd: password unchanged'])
    note(sh.vm, target === 'root' ? 'root-password' : 'password-changed')
    return ['passwd: password updated successfully']
  }

  const useradd = async (api) => {
    const { args, sh, name } = api
    if (!isRoot(sh)) return usage([`${name}: Permission denied.`, `${name}: cannot lock /etc/passwd; try again later.`])
    const { flags, values, rest } = parseOpts(args, ['s', 'G', 'g', 'd', 'c'])
    const user = rest[0]
    if (!user) return usage([`Usage: ${name} [options] LOGIN`])
    if (!/^[a-z_][a-z0-9_-]*$/.test(user)) return usage([`${name}: invalid user name '${user}'`])
    const { users } = accounts(sh)
    if (users[user]) return usage([`${name}: user '${user}' already exists`])
    const uid = Math.max(1000, ...Object.values(users).filter((u) => u.uid < 60000).map((u) => u.uid)) + 1
    const home = values.d ?? `/home/${user}`
    const passwdNode = etcFile(sh, 'passwd')
    const groupNode = etcFile(sh, 'group')
    if (!passwdNode || !groupNode) return usage([`${name}: cannot open /etc/passwd`])
    passwdNode.content += `${user}:x:${uid}:${uid}:${values.c ?? ''}:${home}:${values.s ?? '/bin/bash'}\n`
    groupNode.content += `${user}:x:${uid}:\n`
    setShadowHash(sh, user, '!')
    const out = []
    if (name === 'adduser' || flags.has('m')) {
      const parent = getNode(sh.fs, resolvePath([], home).slice(0, -1))
      if (parent?.type === 'dir' && !getNode(sh.fs, resolvePath([], home)))
        addChild(sh, parent, home.split('/').pop(), dirNode({ '.bashrc': fileNode("export PS1='\\u@\\h:\\w\\$ '\n", { owner: user, group: user }) }, { owner: user, group: user, mode: 0o750 }))
    }
    if (values.G) for (const g of values.G.split(',')) addToGroup(sh, user, g)
    if (name === 'adduser') {
      out.push(`info: Adding user \`${user}' ...`, `info: Adding new group \`${user}' (${uid}) ...`, `info: Adding new user \`${user}' (${uid}) with group \`${user} (${uid})' ...`, `info: Creating home directory \`${home}' ...`)
      api.write(out.splice(0))
      const a = await api.readLine('New password: ', { mask: true, tty: true })
      const b = a == null ? null : await api.readLine('Retype new password: ', { mask: true, tty: true })
      if (a && a === b) {
        setShadowHash(sh, user, fakeHash(a))
        out.push('passwd: password updated successfully')
      } else out.push('passwd: password unchanged (no password set; the account is locked)')
    }
    return out
  }

  function addToGroup(sh, user, group) {
    const n = etcFile(sh, 'group')
    if (!n) return false
    const lines = (n.content ?? '').replace(/\n$/, '').split('\n')
    const k = lines.findIndex((l) => l.split(':')[0] === group)
    if (k === -1) return false
    const f = lines[k].split(':')
    const members = f[3] ? f[3].split(',') : []
    if (!members.includes(user)) members.push(user)
    f[3] = members.join(',')
    lines[k] = f.join(':')
    n.content = lines.join('\n') + '\n'
    return true
  }

  const usermod = ({ args, sh }) => {
    if (!isRoot(sh)) return usage(['usermod: Permission denied.', 'usermod: cannot lock /etc/passwd; try again later.'])
    const { values, rest } = parseOpts(args, ['G', 'g', 's', 'd', 'l', 'a'])
    const user = rest[rest.length - 1]
    if (!user || !accounts(sh).users[user]) return usage([`usermod: user '${user ?? ''}' does not exist`])
    const groups = values.G ?? values.a
    if (groups)
      for (const g of groups.split(',')) if (!addToGroup(sh, user, g)) return usage([`usermod: group '${g}' does not exist`])
    if (args.includes('-L')) setShadowHash(sh, user, `!${shadowHash(sh, user) ?? ''}`)
    return []
  }

  const userdel = ({ args, sh, name }) => {
    if (!isRoot(sh)) return usage([`${name}: Permission denied.`, `${name}: cannot lock /etc/passwd; try again later.`])
    const { flags, rest } = parseOpts(args)
    const user = rest[0]
    if (!user || !accounts(sh).users[user]) return usage([`${name}: user '${user ?? ''}' does not exist`])
    const home = homeOf(sh, user)
    for (const file of ['passwd', 'shadow']) {
      const n = etcFile(sh, file)
      if (n) n.content = (n.content ?? '').split('\n').filter((l) => l.split(':')[0] !== user).join('\n')
    }
    if (flags.has('r') || flags.has('remove-home')) {
      const segs = resolvePath([], home)
      const parent = getNode(sh.fs, segs.slice(0, -1))
      if (parent && Object.hasOwn(parent.children, segs[segs.length - 1])) removeChild(sh, parent, segs[segs.length - 1])
    }
    return user === 'sparsh' ? [<M>(you just deleted the account you are logged in as. the next login will be interesting.)</M>] : []
  }

  const power = (kind) => async (api) => {
    const { sh, name, args } = api
    if (!isRoot(sh)) {
      const verb = { reboot: 'Reboot', halt: 'Halt', poweroff: 'PowerOff' }[kind]
      note(sh.vm, 'power-denied')
      return usage([`Call to ${verb} failed: Interactive authentication required.`])
    }
    if (args.includes('--help')) return [`${name} [OPTIONS...]`]
    appendLog(sh, 'syslog', `systemd-logind[588]: System is ${kind === 'reboot' ? 'rebooting' : 'powering down'}.`)
    api.raise({ type: kind === 'reboot' ? 'reboot' : 'halt', force: args.includes('-f') })
  }

  const shutdown = async (api) => {
    const { sh, args } = api
    const { flags, rest } = parseOpts(args)
    if (!isRoot(sh)) note(sh.vm, 'power-denied')
    if (!isRoot(sh))
      return usage(['Failed to set wall message, ignoring: Interactive authentication required.', `Call to ${flags.has('r') ? 'Reboot' : 'PowerOff'} failed: Interactive authentication required.`])
    const vm = sh.vm
    if (flags.has('c')) {
      clearTimeout(vm.shutdownTimer)
      vm.shutdownTimer = null
      return [`Broadcast message from root@${vm.hostname} on pts/0:`, '', 'System shutdown has been cancelled']
    }
    const type = flags.has('r') ? 'reboot' : 'halt'
    const when = rest[0] ?? '+1'
    let minutes = 0
    if (when === 'now' || when === '+0' || when === '0') minutes = 0
    else if (/^\+\d+$/.test(when)) minutes = Number(when.slice(1))
    else if (/^\d{1,2}:\d{2}$/.test(when)) {
      const [h, m] = when.split(':').map(Number)
      const at = new Date()
      at.setHours(h, m, 0, 0)
      if (at < new Date()) at.setDate(at.getDate() + 1)
      minutes = Math.round((at - Date.now()) / 60000)
    } else return usage([`Failed to parse time specification: ${when}`])
    if (flags.has('k')) return [`Broadcast message from root@${vm.hostname} on pts/0:`, '', `The system will ${type === 'reboot' ? 'reboot' : 'power off'} now! (not really: -k only warns)`]
    if (!minutes) api.raise({ type })
    clearTimeout(vm.shutdownTimer)
    vm.shutdownTimer = setTimeout(() => raise(vm, { type }), Math.min(minutes, 1440) * 60000)
    const at = new Date(Date.now() + minutes * 60000)
    return [`Shutdown scheduled for ${at.toDateString()} ${at.toTimeString().slice(0, 8)}, use 'shutdown -c' to cancel.`]
  }

  const init = async (api) => {
    const { sh, args } = api
    if (!isRoot(sh)) return usage([`${api.name}: must be superuser.`])
    if (args[0] === '0') api.raise({ type: 'halt' })
    if (args[0] === '6') api.raise({ type: 'reboot' })
    if (args[0] === '1' || args[0] === 's') return [<M>(single-user mode isn&apos;t available here)</M>]
    return []
  }

  const SERVICES = { ssh: 'OpenBSD Secure Shell server', nginx: 'A high performance web server and a reverse proxy server', cron: 'Regular background program processing daemon' }
  const SERVICE_PROCS = {
    ssh: [{ pid: 640, user: 'root', cmd: 'sshd: /usr/sbin/sshd -D [listener]', name: 'sshd', service: 'ssh' }],
    nginx: [
      { pid: 702, user: 'root', cmd: 'nginx: master process /usr/sbin/nginx', name: 'nginx', service: 'nginx' },
      { pid: 703, user: 'www-data', cmd: 'nginx: worker process', name: 'nginx', service: 'nginx' },
    ],
    cron: [{ pid: 512, user: 'root', cmd: '/usr/sbin/cron -f', name: 'cron', service: 'cron' }],
  }
  const serviceName = (s) => (s ?? '').replace(/\.service$/, '').replace(/^sshd$/, 'ssh')

  const systemctl = async (api) => {
    const { sh, args } = api
    const vm = sh.vm
    const [sub, unit] = args.filter((a) => !a.startsWith('-'))
    if (!sub || sub === 'list-units')
      return [
        <M>  UNIT                      LOAD   ACTIVE SUB     DESCRIPTION</M>,
        ...Object.keys(SERVICES).map((s) => `  ${`${s}.service`.padEnd(26)}loaded ${serviceUp(vm, s) ? 'active   running' : 'inactive dead   '} ${SERVICES[s]}`),
      ]
    if (sub === 'reboot') return power('reboot')(api)
    if (sub === 'poweroff' || sub === 'halt') return power('halt')(api)
    const svc = serviceName(unit)
    if (['status', 'is-active', 'start', 'stop', 'restart', 'enable', 'disable', 'reload'].includes(sub) && !svc)
      return usage([`Too few arguments.`])
    if (svc && !SERVICES[svc]) return usage([`Unit ${unit}${unit?.endsWith('.service') ? '' : '.service'} could not be found.`])
    const up = serviceUp(vm, svc)
    if (sub === 'is-active') return { out: [up ? 'active' : 'inactive'], code: up ? 0 : 3 }
    if (sub === 'status')
      return {
        out: [
          <>
            {up ? <V>●</V> : '○'} {svc}.service - {SERVICES[svc]}
          </>,
          `     Loaded: loaded (/usr/lib/systemd/system/${svc}.service; enabled; preset: enabled)`,
          <>
            {'     Active: '}
            {up ? <V>active (running)</V> : 'inactive (dead)'}
            {up ? ` since ${new Date(vm.bootedAt).toString().slice(0, 24)}` : ''}
          </>,
          ...(up ? SERVICE_PROCS[svc].map((p) => `   Main PID: ${p.pid} (${p.name})`).slice(0, 1) : []),
        ],
        code: up ? 0 : 3,
      }
    if (!isRoot(sh)) {
      const verb = { start: 'start', stop: 'stop', restart: 'restart', reload: 'reload', enable: 'enable unit', disable: 'disable unit' }[sub] ?? sub
      return usage([`Failed to ${verb} ${svc}.service: Interactive authentication required.`, `See system logs and 'systemctl status ${svc}.service' for details.`])
    }
    if (sub === 'stop' || sub === 'restart') vm.procs = vm.procs.filter((p) => p.service !== svc)
    if (sub === 'start' || sub === 'restart' || sub === 'reload') {
      if (svc === 'ssh' && !getNode(sh.fs, ['usr', 'sbin', 'sshd'])) return usage(['Job for ssh.service failed because the control process exited with error code.', 'See "systemctl status ssh.service" and "journalctl -xeu ssh.service" for details.'])
      if (svc === 'nginx' && !getNode(sh.fs, ['usr', 'sbin', 'nginx'])) return usage(['Job for nginx.service failed because the control process exited with error code.'])
      if (!serviceUp(vm, svc)) vm.procs.push(...SERVICE_PROCS[svc].map((p) => ({ ...p })))
    }
    if (sub === 'enable' || sub === 'disable') return [`${sub === 'enable' ? 'Created' : 'Removed'} symlink /etc/systemd/system/multi-user.target.wants/${svc}.service.`]
    return []
  }

  const kill = async (api) => {
    const { args, sh } = api
    const vm = sh.vm
    const SIGNALS = { 1: 'HUP', 2: 'INT', 3: 'QUIT', 9: 'KILL', 15: 'TERM', 18: 'CONT', 19: 'STOP', 0: '0' }
    let sig = 'TERM'
    const targets = []
    for (let i = 0; i < args.length; i++) {
      const a = args[i]
      if (a === '-l' || a === '-L') return [' 1) SIGHUP\t 2) SIGINT\t 3) SIGQUIT\t 4) SIGILL\t 5) SIGTRAP', ' 6) SIGABRT\t 7) SIGBUS\t 8) SIGFPE\t 9) SIGKILL\t10) SIGUSR1', '11) SIGSEGV\t12) SIGUSR2\t13) SIGPIPE\t14) SIGALRM\t15) SIGTERM']
      if ((a === '-s' || a === '-n') && !targets.length) {
        const v = args[++i] ?? ''
        sig = SIGNALS[v] ?? v.toUpperCase().replace(/^SIG/, '')
        continue
      }
      if (/^-\w+$/.test(a) && !targets.length && sig === 'TERM' && i === 0) {
        const v = a.slice(1)
        sig = SIGNALS[v] ?? v.toUpperCase().replace(/^SIG/, '')
        continue
      }
      targets.push(a)
    }
    if (!targets.length) return usage(['kill: usage: kill [-s sigspec | -n signum | -sigspec] pid | jobspec ... or kill -l [sigspec]'])
    const err = []
    const fatal = ['KILL', 'TERM', 'HUP', 'INT', 'QUIT'].includes(sig)
    for (const t of targets) {
      if (t.startsWith('%')) {
        const job = vm.jobs.find((j) => !j.done && j.id === Number(t.slice(1)))
        if (!job) err.push(`bash: kill: ${t}: no such job`)
        else if (fatal) {
          job.aborted = true
          job.signal = sig === 'KILL' ? 'Killed' : 'Terminated'
        }
        continue
      }
      const pid = Number(t)
      if (!Number.isInteger(pid)) {
        err.push(`bash: kill: ${t}: arguments must be process or job IDs`)
        continue
      }
      if (pid === -1) {
        if (!fatal || sig === 'INT') continue
        if (isRoot(sh)) api.raise({ type: 'killall' })
        api.raise({ type: 'logout', reason: 'killed' })
      }
      const job = vm.jobs.find((j) => !j.done && j.pid === pid)
      if (job) {
        if (fatal) {
          job.aborted = true
          job.signal = sig === 'KILL' ? 'Killed' : 'Terminated'
        }
        continue
      }
      if (pid === sh.pid) {
        // Interactive bash ignores SIGTERM and SIGINT; SIGKILL and SIGHUP end the session.
        if (sig === 'KILL' || sig === 'HUP') api.raise({ type: 'logout', reason: 'killed' })
        continue
      }
      const proc = vm.procs.find((p) => p.pid === pid)
      if (!proc) {
        err.push(`bash: kill: (${pid}) - No such process`)
        continue
      }
      if (!isRoot(sh) && proc.user !== sh.user) {
        err.push(`bash: kill: (${pid}) - Operation not permitted`)
        continue
      }
      if (pid === 1 && fatal) note(vm, 'kill-init')
      if (sig === '0' || !fatal || pid === 1 || proc.transient) continue
      if (proc.name === 'curiosity') {
        api.write([<M>curiosity respawned (pid 2024). it always does.</M>])
        continue
      }
      if (pid === 1040) api.raise({ type: 'logout', reason: 'killed' })
      vm.procs = vm.procs.filter((p) => p !== proc && !(proc.service && proc.cmd.includes('master') && p.service === proc.service))
    }
    return { err, code: err.length ? 1 : 0 }
  }

  const pkill = async (api) => {
    const { args, sh } = api
    const { rest } = parseOpts(args)
    const pattern = rest[0]
    if (!pattern) return usage([`${api.name}: no process selection criteria`])
    const re = api.name === 'killall' ? new RegExp(`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) : new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    const procs = sh.vm.procs.filter((p) => !p.transient && re.test(p.name))
    if (re.test('bash')) procs.push({ pid: sh.pid, user: sh.user, name: 'bash' })
    if (!procs.length) return api.name === 'killall' ? usage([`${pattern}: no process found`]) : { code: 1 }
    const sig = args.find((a) => /^-\w+$/.test(a) && a !== '-f') ?? '-TERM'
    return kill({ ...api, args: [sig, ...procs.map((p) => String(p.pid))] })
  }

  const ps = ({ args, sh }) => {
    const vm = sh.vm
    const all = args.some((a) => /[aex]/.test(a.replace(/^-/, '')))
    const full = args.some((a) => /u/.test(a.replace(/^-/, '')) || a === '-ef' || a === 'aux')
    const mine = [
      { pid: sh.pid, user: sh.user, cmd: '-bash', name: 'bash', tty: 'pts/0' },
      ...vm.jobs.filter((j) => !j.done).map((j) => ({ pid: j.pid, user: j.user, cmd: j.cmd, name: j.cmd.split(' ')[0], tty: 'pts/0' })),
      ...vm.procs.filter((p) => p.transient).map((p) => ({ ...p, tty: 'pts/0' })),
    ]
    const list = all ? [...vm.procs.filter((p) => !p.transient).map((p) => ({ ...p, tty: p.pid === 1337 || p.pid >= 2024 ? 'pts/1' : '?' })), ...mine] : mine
    list.sort((a, b) => a.pid - b.pid)
    if (!full) return [<M>{'    PID TTY          TIME CMD'}</M>, ...list.map((p) => `${String(p.pid).padStart(7)} ${p.tty.padEnd(8)} 00:00:0${p.pid % 10} ${p.name}`)]
    return [
      <M>{'USER         PID %CPU %MEM    VSZ   RSS TTY      STAT START   TIME COMMAND'}</M>,
      ...list.map((p) => {
        const cpu = p.name === 'leetcode' ? '42.0' : p.name === 'node' ? '31.5' : p.name === 'curiosity' ? '18.2' : '0.0'
        return `${p.user.padEnd(10)}${String(p.pid).padStart(7)} ${cpu.padStart(4)}  0.${p.pid % 9} ${String(10000 + p.pid * 7).padStart(6)} ${String(1000 + p.pid * 3).padStart(5)} ${p.tty.padEnd(8)} ${p.transient ? 'R+' : 'Ss'}   ${new Date(vm.bootedAt).toTimeString().slice(0, 5)}   0:00 ${p.cmd}`
      }),
    ]
  }

  const top = ({ sh }) => {
    const vm = sh.vm
    const up = Math.max(1, Math.round((Date.now() - vm.bootedAt) / 60000))
    const procs = vm.procs.filter((p) => !p.transient)
    const row = (pid, user, cpu, mem, cmd) => `${String(pid).padStart(7)} ${user.padEnd(9)}${cpu.padStart(6)}${mem.padStart(6)} ${cmd}`
    const busy = { 2025: ['42.0', '8.1'], 1337: ['31.5', '12.4'], 2024: ['18.2', '3.3'] }
    return [
      `top - ${new Date().toTimeString().slice(0, 8)} up ${up} min,  1 user,  load average: 0.08, 0.03, 0.01`,
      `Tasks: ${procs.length + 1 + vm.jobs.length} total,   1 running, ${procs.length + vm.jobs.length} sleeping,   0 stopped,   0 zombie`,
      'MiB Mem :  16384.0 total,   5120.0 free,   7578.0 used,   3686.0 buff/cache',
      '',
      <M>{'    PID USER       %CPU  %MEM COMMAND'}</M>,
      ...procs
        .map((p) => [p, busy[p.pid] ?? ['0.0', '0.1']])
        .sort((a, b) => Number(b[1][0]) - Number(a[1][0]))
        .map(([p, [cpu, mem]]) => row(p.pid, p.user, cpu, mem, p.name)),
      row(sh.pid, sh.user, '0.3', '0.1', 'bash'),
      <M>(a snapshot: press nothing, it already exited. try ps aux or kill)</M>,
    ]
  }

  const ping = async (api) => {
    const { args, sh } = api
    const { values, rest } = parseOpts(args, ['c', 'i', 'W', 's'])
    const host = rest[0]
    if (!host) return usage(['ping: usage error: Destination address required'])
    if (!isLocal(sh, host)) {
      if (isIp(host)) return { err: ['ping: connect: Network is unreachable', OFFLINE], code: 2 }
      return { err: [`ping: ${host}: Temporary failure in name resolution`, OFFLINE], code: 2 }
    }
    const ip = host.includes(':') ? '::1' : host === sh.vm.hostname || host === 'portfolio' ? '127.0.1.1' : '127.0.0.1'
    const count = values.c ? Number(values.c) : Infinity
    api.write([`PING ${host} (${ip}) 56(84) bytes of data.`])
    const times = []
    const stats = () => [
      '',
      `--- ${host} ping statistics ---`,
      `${times.length} packets transmitted, ${times.length} received, 0% packet loss, time ${Math.max(0, times.length - 1) * 1000}ms`,
      ...(times.length
        ? [`rtt min/avg/max/mdev = ${Math.min(...times).toFixed(3)}/${(times.reduce((a, b) => a + b, 0) / times.length).toFixed(3)}/${Math.max(...times).toFixed(3)}/0.012 ms`]
        : []),
    ]
    try {
      for (let seq = 1; seq <= count; seq++) {
        const t = 0.02 + Math.random() * 0.05
        times.push(t)
        api.write([`64 bytes from ${host === ip ? ip : `${host} (${ip})`}: icmp_seq=${seq} ttl=64 time=${t.toFixed(3)} ms`])
        if (seq < count) await api.sleep(api.piped ? 0 : 1000)
        if (api.piped && seq >= 4 && count === Infinity) break
      }
    } catch (e) {
      if (e instanceof Interrupt) api.write(stats())
      throw e
    }
    return stats()
  }

  const curl = async (api) => {
    const { args, sh } = api
    const { flags, values, rest } = parseOpts(args, ['o', 'X', 'H', 'd', 'u', 'A', 'm', 'w', 'e'])
    const raw = rest[0]
    if (!raw) return usage(["curl: try 'curl --help' or 'curl --manual' for more information"])
    const url = parseUrl(raw)
    if (!url) return usage([`curl: (3) URL rejected: Malformed input to a URL function`])
    if (!isLocal(sh, url.host)) return { err: [`curl: (6) Could not resolve host: ${url.host}`, ...(flags.has('s') ? [] : [OFFLINE])], code: 6 }
    const res = fetchLocal(sh, url)
    if (res.refused) return { err: [`curl: (7) Failed to connect to ${url.host} port ${url.port} after 0 ms: Couldn't connect to server`], code: 7 }
    if (url.scheme === 'https') return { err: [`curl: (35) OpenSSL/3.0.13: error:0A00010B:SSL routines::wrong version number`], code: 35 }
    const head = [`HTTP/1.1 ${res.status} ${res.status === 200 ? 'OK' : res.status === 404 ? 'Not Found' : 'Bad Request'}`, 'Server: nginx/1.24.0 (Ubuntu)', `Date: ${new Date().toUTCString()}`, 'Content-Type: text/html']
    if (flags.has('I') || flags.has('head')) return head
    const body = res.body.split('\n')
    if (values.o || flags.has('O')) {
      const file = values.o ?? (url.path.split('/').pop() || 'index.html')
      const e = saveFile(sh, file, res.body + '\n')
      if (e) return usage([`curl: (23) Failure writing output to destination, passed ${res.body.length} returned 0`, <M>({file}: {e})</M>])
      return flags.has('s') ? [] : ['  % Total    % Received % Xferd  Average Speed   Time    Time     Time  Current', `100   ${String(res.body.length).padStart(4)}  100   ${String(res.body.length).padStart(4)}    0     0   612k      0 --:--:-- --:--:-- --:--:--  612k`]
    }
    return { out: [...(flags.has('i') ? [...head, ''] : []), ...body], code: res.status >= 400 && flags.has('f') ? 22 : 0 }
  }

  const wget = async (api) => {
    const { args, sh } = api
    const { flags, values, rest } = parseOpts(args, ['O'])
    const raw = rest[0]
    if (!raw) return usage(['wget: missing URL', 'Usage: wget [OPTION]... [URL]...'])
    const url = parseUrl(raw)
    const stamp = `--${new Date().toISOString().slice(0, 19).replace('T', ' ')}--  ${raw}`
    if (!url || !isLocal(sh, url.host)) return { err: [stamp, `Resolving ${url?.host ?? raw} (${url?.host ?? raw})... failed: Temporary failure in name resolution.`, `wget: unable to resolve host address '${url?.host ?? raw}'`, OFFLINE], code: 4 }
    const res = fetchLocal(sh, url)
    if (res.refused) return { err: [stamp, `Connecting to ${url.host} (${url.host})|127.0.0.1|:${url.port}... failed: Connection refused.`], code: 4 }
    if (res.status !== 200) return { err: [stamp, `HTTP request sent, awaiting response... ${res.status} Not Found`, `${new Date().toISOString().slice(0, 19).replace('T', ' ')} ERROR ${res.status}: Not Found.`], code: 8 }
    const file = values.O ?? (url.path.split('/').pop() || 'index.html')
    if (file === '-') return res.body.split('\n')
    const e = saveFile(sh, file, res.body + '\n')
    if (e) return usage([`${file}: ${e}`])
    if (flags.has('q')) return []
    return [stamp, `Connecting to ${url.host} (${url.host})|127.0.0.1|:${url.port}... connected.`, 'HTTP request sent, awaiting response... 200 OK', `Length: ${res.body.length} [text/html]`, `Saving to: '${file}'`, '', `${file.padEnd(20)}100%[===================>]     ${res.body.length}  --.-KB/s    in 0s`, '', `'${file}' saved [${res.body.length}/${res.body.length}]`]
  }

  const ssh = async (api) => {
    const { args, sh } = api
    const { values, rest } = parseOpts(args, ['p', 'i', 'l', 'o', 'L', 'R', 'D'])
    const target = rest[0]
    if (!target) return usage(['usage: ssh [-46AaCfGgKkMNnqsTtVvXxYy] [-B bind_interface] [-b bind_address]', '           destination [command [argument ...]]'])
    const [user, host] = target.includes('@') ? target.split('@') : [values.l ?? sh.user, target]
    if (!isLocal(sh, host)) return { err: [`ssh: Could not resolve hostname ${host}: Temporary failure in name resolution`, OFFLINE], code: 255 }
    if (!serviceUp(sh.vm, 'ssh') || (values.p && values.p !== '22')) return usage([`ssh: connect to host ${host} port ${values.p ?? 22}: Connection refused`])
    if (!accounts(sh).users[user]) {
      for (let k = 0; k < 3; k++) await api.readLine(`${user}@${host}'s password: `, { mask: true, tty: true })
      return { err: [`${user}@${host}: Permission denied (publickey,password).`], code: 255 }
    }
    let ok = false
    for (let k = 0; k < 3 && !ok; k++) {
      const pw = await api.readLine(`${user}@${host}'s password: `, { mask: true, tty: true })
      if (pw == null) break
      ok = user !== 'root' && checkPassword(sh, user, pw)
      if (!ok && k < 2) api.error(['Permission denied, please try again.'])
    }
    if (!ok) return { err: [`${user}@${host}: Permission denied (publickey,password).`], code: 255 }
    appendLog(sh, 'auth.log', `sshd[${sh.vm.nextPid}]: Accepted password for ${user} from 127.0.0.1 port 51234 ssh2`)
    const command = rest.slice(1)
    if (command.length) return { code: await api.rt.runScript(command.join(' '), ['bash'], { ...api.ctx, sh: runAs(sh, user) }) }
    if (!api.rt.atPrompt(api.ctx)) return []
    api.write([`Welcome to PortfolioOS 1.0 (GNU/Linux 6.8.0-portfolio x86_64)`, '', `Last login: ${new Date().toString().slice(0, 24)} from 127.0.0.1`])
    await api.rt.pushSession(api.ctx, user, { login: true })
    return []
  }

  const nc = async (api) => {
    const { args, sh } = api
    if (args.some((a) => /^-\w*e/.test(a) || a === '-c'))
      return usage([`nc: invalid option -- '${args.find((a) => /^-\w*e/.test(a)) ? 'e' : 'c'}'`, 'usage: nc [-46CDdFhklNnrStUuvZz] [-I length] [-i interval] [-M ttl]', <M>(this is OpenBSD netcat: no -e. and this VM has no network to call home to anyway.)</M>])
    const { flags, values, rest } = parseOpts(args, ['p', 'w', 'q', 's'])
    if (flags.has('l')) {
      const port = values.p ?? rest[rest.length - 1]
      if (!port) return usage(['nc: missing port number'])
      if (Number(port) < 1024 && !isRoot(sh)) return usage(['nc: Permission denied'])
      if (openPorts(sh.vm).some(([p]) => p === Number(port))) return usage(['nc: Address already in use'])
      api.write([`Listening on 0.0.0.0 ${port}`])
      for (;;) await api.sleep(500)
    }
    const [host, port] = rest
    if (!host || !port) return usage(['usage: nc [-46CDdFhklNnrStUuvZz] [-I length] [-i interval] [-M ttl]', '\t  [-m minttl] [-O length] [-P proxy_username] [-p source_port]', '\t  [destination] [port]'])
    if (!isLocal(sh, host)) return { err: [`nc: getaddrinfo for host "${host}" port ${port}: Temporary failure in name resolution`], code: 1 }
    const open = openPorts(sh.vm).find(([p]) => p === Number(port))
    if (!open) return { err: flags.has('v') || flags.has('z') ? [`nc: connect to ${host} port ${port} (tcp) failed: Connection refused`] : [], code: 1 }
    if (flags.has('z')) return { err: [`Connection to ${host} ${port} port [tcp/${open[1]}] succeeded!`] }
    if (open[0] === 22) api.write(['SSH-2.0-OpenSSH_9.6p1 Ubuntu-3ubuntu13'])
    for (;;) {
      const line = await api.readLine('')
      if (line == null) break
      if (open[0] === 80) {
        api.write(['HTTP/1.1 400 Bad Request', 'Server: nginx/1.24.0 (Ubuntu)', ''])
        break
      }
    }
    return []
  }

  const nmap = async (api) => {
    const { args, sh } = api
    const target = parseOpts(args, ['p']).rest[0]
    const head = [`Starting Nmap 7.94SVN ( https://nmap.org ) at ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`]
    if (!target) return usage(['Nmap 7.94SVN ( https://nmap.org )', 'Usage: nmap [Scan Type(s)] [Options] {target specification}'])
    note(sh.vm, isLocal(sh, target.replace(/\/\d+$/, '')) ? 'nmap-local' : 'nmap-remote')
    if (!isLocal(sh, target.replace(/\/\d+$/, ''))) {
      if (isIp(target.replace(/\/\d+$/, ''))) return [...head, 'Note: Host seems down. If it is really up, but blocking our ping probes, try -Pn', 'Nmap done: 1 IP address (0 hosts up) scanned in 3.04 seconds', OFFLINE]
      return [...head, `Failed to resolve "${target}".`, 'WARNING: No targets were specified, so 0 hosts scanned.', 'Nmap done: 0 IP addresses (0 hosts up) scanned in 0.04 seconds', OFFLINE]
    }
    api.write(head)
    await api.sleep(900)
    const ports = openPorts(sh.vm)
    return [
      `Nmap scan report for ${target} (127.0.0.1)`,
      'Host is up (0.000060s latency).',
      `Not shown: ${1000 - ports.length} closed tcp ports (conn-refused)`,
      <M>PORT     STATE SERVICE</M>,
      ...ports.map(([p, s]) => `${`${p}/tcp`.padEnd(9)}open  ${s}`),
      '',
      'Nmap done: 1 IP address (1 host up) scanned in 0.91 seconds',
    ]
  }

  const ifconfig = () => [
    'eth0: flags=4099<UP,BROADCAST,MULTICAST>  mtu 1500',
    '        ether 52:54:00:12:34:56  txqueuelen 1000  (Ethernet)',
    '        RX packets 0  bytes 0 (0.0 B)',
    '        TX packets 0  bytes 0 (0.0 B)',
    <M>        (no carrier: the sandbox has no network)</M>,
    '',
    'lo: flags=73<UP,LOOPBACK,RUNNING>  mtu 65536',
    '        inet 127.0.0.1  netmask 255.0.0.0',
    '        inet6 ::1  prefixlen 128  scopeid 0x10<host>',
    '        loop  txqueuelen 1000  (Local Loopback)',
  ]

  const ip = ({ args }) => {
    const sub = args[0] ?? ''
    if (sub.startsWith('r')) return []
    if (sub.startsWith('l'))
      return ['1: lo: <LOOPBACK,UP,LOWER_UP> mtu 65536 qdisc noqueue state UNKNOWN mode DEFAULT', '    link/loopback 00:00:00:00:00:00 brd 00:00:00:00:00:00', '2: eth0: <NO-CARRIER,BROADCAST,MULTICAST,UP> mtu 1500 qdisc fq_codel state DOWN mode DEFAULT', '    link/ether 52:54:00:12:34:56 brd ff:ff:ff:ff:ff:ff']
    if (sub.startsWith('a'))
      return ['1: lo: <LOOPBACK,UP,LOWER_UP> mtu 65536 qdisc noqueue state UNKNOWN', '    inet 127.0.0.1/8 scope host lo', '    inet6 ::1/128 scope host', '2: eth0: <NO-CARRIER,BROADCAST,MULTICAST,UP> mtu 1500 qdisc fq_codel state DOWN', '    link/ether 52:54:00:12:34:56 brd ff:ff:ff:ff:ff:ff']
    return usage(['Usage: ip [ OPTIONS ] OBJECT { COMMAND | help }', '       OBJECT := { link | address | route | ... }'])
  }

  const netstat = ({ sh }) => [
    'Active Internet connections (only servers)',
    <M>Proto Recv-Q Send-Q Local Address           Foreign Address         State</M>,
    ...openPorts(sh.vm).map(([p, , name, pid]) => `tcp        0      0 ${`${p === 5173 ? '127.0.0.1' : '0.0.0.0'}:${p}`.padEnd(24)}0.0.0.0:*               LISTEN      ${isRoot(sh) ? `${pid}/${name}` : '-'}`),
  ]

  const dig = ({ args, name }) => {
    const host = args.find((a) => !a.startsWith('-') && !a.startsWith('@')) ?? '.'
    if (name === 'host') return usage([`;; communications error to 127.0.0.53#53: timed out`, `;; no servers could be reached`])
    if (name === 'nslookup') return usage([';; communications error to 127.0.0.53#53: timed out', ';; no servers could be reached', '', `** server can't find ${host}: no servers could be reached`])
    return usage([`; <<>> DiG 9.18.28 <<>> ${host}`, ';; global options: +cmd', ';; communications error to 127.0.0.53#53: timed out', ';; no servers could be reached'])
  }

  const iptables = ({ args, sh }) => {
    if (!isRoot(sh)) return usage(['iptables v1.8.10 (nf_tables): Could not fetch rule set generation id: Permission denied (you must be root)'])
    if (args.includes('-L') || args.includes('-S'))
      return ['Chain INPUT (policy ACCEPT)', 'target     prot opt source               destination', '', 'Chain FORWARD (policy ACCEPT)', 'target     prot opt source               destination', '', 'Chain OUTPUT (policy ACCEPT)', 'target     prot opt source               destination']
    return []
  }

  const ufw = ({ args, sh }) => {
    if (!isRoot(sh)) return usage(['ERROR: You need to be root to run this script'])
    if (args[0] === 'status') return [`Status: ${sh.vm.ufw ? 'active' : 'inactive'}`]
    if (args[0] === 'enable') {
      sh.vm.ufw = true
      return ['Firewall is active and enabled on system startup']
    }
    if (args[0] === 'disable') {
      sh.vm.ufw = false
      return ['Firewall stopped and disabled on system startup']
    }
    return ['Rules updated']
  }

  const df = ({ args, sh }) => {
    const human = args.some((a) => /^-\w*h/.test(a))
    const used = Math.max(0, Math.min(DISK_SIZE, sh.vm.disk))
    const fmt = (n) => (human ? humanSize(n) : String(Math.round(n / 1024)))
    const row = (fsName, size, u, mount) => `${fsName.padEnd(16)}${fmt(size).padStart(human ? 5 : 10)} ${fmt(u).padStart(human ? 5 : 10)} ${fmt(size - u).padStart(human ? 5 : 10)} ${`${Math.round((u / size) * 100)}%`.padStart(4)} ${mount}`
    if (sh.vm.corrupt) return usage(['df: /: Input/output error'])
    return [
      <M>{`Filesystem      ${(human ? 'Size' : '1K-blocks').padStart(human ? 5 : 10)} ${'Used'.padStart(human ? 5 : 10)} ${'Avail'.padStart(human ? 5 : 10)} Use% Mounted on`}</M>,
      row('/dev/sda1', DISK_SIZE, used, '/'),
      row('tmpfs', 1.6 * 1024 ** 3, 1.2 * 1024 ** 2, '/run'),
      row('tmpfs', 7.8 * 1024 ** 3, 0, '/dev/shm'),
    ]
  }

  const free = ({ args }) => {
    const h = args.some((a) => /h/.test(a))
    return h
      ? [<M>{'               total        used        free      shared  buff/cache   available'}</M>, 'Mem:            16Gi       7.4Gi       5.0Gi       112Mi       3.6Gi       8.5Gi', 'Swap:          2.0Gi          0B       2.0Gi']
      : [<M>{'               total        used        free      shared  buff/cache   available'}</M>, 'Mem:        16777216     7759872     5242880      114688     3774464     8912896', 'Swap:        2097152           0     2097152']
  }

  const lsblk = ({ sh }) => [
    <M>NAME   MAJ:MIN RM SIZE RO TYPE MOUNTPOINTS</M>,
    'sda      8:0    0  10G  0 disk ',
    `└─sda1   8:1    0   9G  0 part ${sh.vm.corrupt ? '' : '/'}`,
  ]

  const fdisk = ({ args, sh }) => {
    if (!args.includes('-l')) return usage(['Usage:', ' fdisk [options] <disk>      change partition table', ' fdisk [options] -l [<disk>] list partition table(s)'])
    if (!isRoot(sh)) return usage(['fdisk: cannot open /dev/sda: Permission denied'])
    if (sh.vm.corrupt) return ['Disk /dev/sda: 10 GiB, 10737418240 bytes, 20971520 sectors', 'Disk model: QEMU HARDDISK', <R>The device contains no recognised partition table.</R>]
    return ['Disk /dev/sda: 10 GiB, 10737418240 bytes, 20971520 sectors', 'Disk model: QEMU HARDDISK', 'Units: sectors of 1 * 512 = 512 bytes', 'Disklabel type: gpt', '', <M>Device     Start      End  Sectors Size Type</M>, '/dev/sda1   2048 18876415 18874368   9G Linux filesystem']
  }

  const mount = ({ args, sh }) => {
    if (!args.length) return ['/dev/sda1 on / type ext4 (rw,relatime,errors=remount-ro)', 'proc on /proc type proc (rw,nosuid,nodev,noexec,relatime)', 'tmpfs on /run type tmpfs (rw,nosuid,nodev,noexec,relatime,size=1638400k)', 'devtmpfs on /dev type devtmpfs (rw,nosuid,relatime)']
    if (!isRoot(sh)) return usage(['mount: only root can do that'])
    return usage([`mount: ${args[args.length - 1]}: special device ${args[0]} does not exist.`])
  }

  const umount = ({ args, sh }) => {
    const target = args.find((a) => !a.startsWith('-'))
    if (!target) return usage(['Usage: umount [-hV]', '       umount -a [options]', '       umount [options] <source> | <directory>'])
    if (!isRoot(sh)) return usage([`umount: ${target}: must be superuser to unmount.`])
    if (['/', '/dev/sda1', '/proc', '/dev'].includes(target)) return usage([`umount: ${target}: target is busy.`])
    return usage([`umount: ${target}: not mounted.`])
  }

  const mkfs = async (api) => {
    const { args, sh } = api
    const force = args.filter((a) => a === '-F').length + args.filter((a) => /^-F+$/.test(a) && a !== '-F').reduce((n, a) => n + a.length - 1, 0)
    const dev = args.filter((a) => !a.startsWith('-')).pop()
    if (!dev) return usage([`Usage: ${api.name} [-c|-l filename] [-b block-size] [-F] device`])
    const r = lookup(sh, dev)
    if (r.err) return usage([`mke2fs 1.47.0 (5-Feb-2023)`, `The file ${dev} does not exist and no size was specified.`])
    if (r.node.type === 'dev' && r.node.block) {
      if (!can(sh, r.node, 'w')) return usage(['mke2fs 1.47.0 (5-Feb-2023)', `${api.name}: Permission denied while trying to determine filesystem size`])
      if (!sh.vm.corrupt && force < 2) note(sh.vm, 'mkfs-refused')
      if (!sh.vm.corrupt && force < 2)
        return usage(
          r.node.dev === 'sda'
            ? ['mke2fs 1.47.0 (5-Feb-2023)', `/dev/sda is apparently in use by the system; will not make a filesystem here!`]
            : ['mke2fs 1.47.0 (5-Feb-2023)', '/dev/sda1 contains a ext4 file system', `\tlast mounted on / on ${new Date(sh.vm.bootedAt).toString().slice(0, 24)}`, '/dev/sda1 is mounted; will not make a filesystem here!', <M>(the safety net. -F -F forces it, the way people actually destroy servers)</M>],
        )
      wreckDisk(api)
      api.write(['mke2fs 1.47.0 (5-Feb-2023)', `Creating filesystem with 2359296 4k blocks and 589824 inodes`, 'Allocating group tables: done'])
      await api.sleep(900)
      api.write(['Writing inode tables: done', 'Creating journal (16384 blocks): done'])
      await api.sleep(600)
      return ['Writing superblocks and filesystem accounting information: done', '', <R>(the running system was living on that filesystem.)</R>]
    }
    return usage([`mke2fs 1.47.0 (5-Feb-2023)`, `${dev}: not a block device`])
  }

  const dd = async (api) => {
    const { args, sh } = api
    const opts = {}
    for (const a of args) {
      const m = /^(\w+)=(.*)$/.exec(a)
      if (!m) return usage([`dd: unrecognized operand '${a}'`, "Try 'dd --help' for more information."])
      opts[m[1]] = m[2]
    }
    const bs = opts.bs ? parseSize(opts.bs) : 512
    if (bs === null) return usage([`dd: invalid number: '${opts.bs}'`])
    const count = opts.count !== undefined ? Number(opts.count) : null
    if (opts.count !== undefined && !Number.isInteger(count)) return usage([`dd: invalid number: '${opts.count}'`])
    const progress = opts.status === 'progress'

    // Source
    let srcText = null
    let infinite = false
    let srcSize = 0
    if (opts.if) {
      const r = lookup(sh, opts.if)
      if (r.err) return usage([`dd: failed to open '${opts.if}': ${r.err}`])
      if (!can(sh, r.node, 'r')) return usage([`dd: failed to open '${opts.if}': Permission denied`])
      if (r.node.type === 'dir') return usage([`dd: error reading '${opts.if}': Is a directory`])
      if (r.node.type === 'dev') {
        infinite = ['zero', 'random', 'urandom', 'full'].includes(r.node.dev)
        srcSize = ['sda', 'sda1'].includes(r.node.dev) ? 9 * 1024 ** 3 : 0
      } else {
        srcText = readText(r.node, sh)
        srcSize = r.node.binary ? r.node.size ?? 0 : srcText.length
      }
    } else {
      srcText = (api.stdin ?? []).join('\n') + (api.stdin?.length ? '\n' : '')
      srcSize = srcText.length
    }
    let total = count !== null ? count * bs : infinite ? Infinity : srcSize
    if (srcSize && count !== null) total = Math.min(total, infinite ? total : srcSize)
    const summary = (bytes, err) => {
      const recs = Math.floor(bytes / bs)
      const part = bytes % bs ? 1 : 0
      const secs = Math.max(0.001, bytes / 9e8)
      return [...(err ? [err] : []), `${recs}+${part} records in`, `${recs}+${part} records out`, `${bytesHuman(bytes)}, ${secs.toFixed(secs < 1 ? 5 : 1)} s, ${humanSize(Math.round(bytes / secs)).replace(/(\d)([KMG])/, '$1 $2')}B/s`]
    }

    // Destination
    if (!opts.of) {
      if (srcText !== null) api.write(srcText.slice(0, Number.isFinite(total) ? total : undefined).replace(/\n$/, '').split('\n'))
      else api.write(Array.from({ length: Math.min(64, Number.isFinite(total) ? Math.ceil(total / 64) : 64) }, () => junk(64)))
      return { err: summary(Number.isFinite(total) ? total : 64 * 64) }
    }
    const r = lookup(sh, opts.of)
    if (r.node?.type === 'dev') {
      if (!can(sh, r.node, 'w')) return usage([`dd: failed to open '${opts.of}': Permission denied`])
      if (r.node.dev === 'null' || r.node.dev === 'zero') return { err: summary(Number.isFinite(total) ? total : 1024 ** 3) }
      if (r.node.dev === 'full') return { err: summary(0, `dd: error writing '${opts.of}': No space left on device`), code: 1 }
      if (r.node.dev === 'tty') return summary(0)
      // Writing to the raw disk: the filesystem underneath us is gone from the first block.
      wreckDisk(api)
      const disk = r.node.dev === 'sda' ? 10 * 1024 ** 3 : 9 * 1024 ** 3
      const goal = Math.min(Number.isFinite(total) ? total : disk, disk)
      let written = 0
      const step = goal / 8
      try {
        while (written < goal) {
          written = Math.min(goal, written + step)
          if (progress) api.error([<M>{`${bytesHuman(Math.round(written))}, ${(written / 9e8).toFixed(0)} s, 894 MB/s`}</M>])
          await api.sleep(goal > 1e8 ? 350 : 50)
        }
      } catch (e) {
        if (e instanceof Interrupt) api.error(summary(Math.round(written)))
        throw e
      }
      if (goal >= disk) return { err: summary(disk, `dd: error writing '${opts.of}': No space left on device`), code: 1 }
      return { err: summary(goal) }
    }
    if (r.err && r.err !== 'No such file or directory') return usage([`dd: failed to open '${opts.of}': ${r.err}`])
    // A regular file: text is copied; anything else becomes a sized binary blob.
    const avail = DISK_SIZE - sh.vm.disk
    const want = Number.isFinite(total) ? total : avail + 1
    let target = r.node
    if (!target) {
      const parent = getNode(sh.fs, r.segs.slice(0, -1))
      const why = parent ? cannotModify(sh, parent) : 'No such file or directory'
      if (why) return usage([`dd: failed to open '${opts.of}': ${why}`])
      target = newNode(sh, 'file', { content: '' })
      const e = addChild(sh, parent, r.name, target)
      if (e) return usage([`dd: failed to open '${opts.of}': ${e}`])
    } else if (!can(sh, target, 'w') || target.type !== 'file') return usage([`dd: failed to open '${opts.of}': ${target.type === 'dir' ? 'Is a directory' : 'Permission denied'}`])
    if (srcText !== null && srcSize <= 2 * 1024 * 1024) {
      const e = writeContent(sh, target, srcText.slice(0, want))
      if (e) return usage([`dd: error writing '${opts.of}': ${e}`])
      return { err: summary(Math.min(want, srcText.length)) }
    }
    const size = Math.min(want, avail)
    writeContent(sh, target, '')
    target.binary = true
    target.size = Math.max(0, size)
    target.content = null
    sh.vm.disk += target.size
    if (size > 1e8) await api.sleep(Math.min(2500, size / 1e7))
    if (want > avail) return { err: summary(Math.max(0, size), `dd: error writing '${opts.of}': No space left on device`), code: 1 }
    return { err: summary(size) }
  }

  const shred = async (api) => {
    const { args, sh } = api
    const { flags, rest } = parseOpts(args, ['n'])
    if (!rest.length) return usage(['shred: missing file operand'])
    const err = []
    for (const p of rest) {
      const r = lookup(sh, p)
      if (r.err) {
        err.push(`shred: ${p}: failed to open for writing: ${r.err}`)
        continue
      }
      if (!can(sh, r.node, 'w')) {
        err.push(`shred: ${p}: failed to open for writing: Permission denied`)
        continue
      }
      if (r.node.type === 'dev' && r.node.block) {
        wreckDisk(api)
        for (let pass = 1; pass <= 3; pass++) {
          if (flags.has('v')) api.error([`shred: ${p}: pass ${pass}/3 (random)...`])
          await api.sleep(600)
        }
        continue
      }
      if (r.node.type !== 'file') {
        err.push(`shred: ${p}: invalid file type`)
        continue
      }
      if (flags.has('v')) api.error([`shred: ${p}: pass 1/3 (random)...`, `shred: ${p}: pass 2/3 (random)...`, `shred: ${p}: pass 3/3 (random)...`])
      if (!r.node.binary) writeContent(sh, r.node, junk(Math.min(4096, (r.node.content ?? '').length)))
      if (flags.has('u')) {
        const why = cannotModify(sh, r.parent, r.node)
        if (why) err.push(`shred: ${p}: failed to remove: ${why}`)
        else {
          removeChild(sh, r.parent, r.name)
          if (flags.has('v')) api.error([`shred: ${p}: removed`])
        }
      }
    }
    return { err }
  }

  const apt = async (api) => {
    const { args, sh, name } = api
    const { flags, rest } = parseOpts(args)
    const [sub, ...pkgs] = rest
    const yes = flags.has('y') || flags.has('yes') || flags.has('assume-yes')
    const reading = ['Reading package lists... Done', 'Building dependency tree... Done', 'Reading state information... Done']
    if (!sub) return [`${name} 2.7.14 (amd64)`, `Usage: ${name} [options] command`, '', 'Most used commands:', '  list - list packages based on package names', '  search - search in package descriptions', '  show - show package details', '  install - install packages', '  reinstall - reinstall packages', '  remove - remove packages', '  update - update list of available packages', '  upgrade - upgrade the system by installing/upgrading packages']
    if (sub === 'list')
      return ['Listing... Done', ...Object.entries(PACKAGES).filter(([, p]) => !flags.has('installed') || installed(sh, p)).map(([n, p]) => `${n}/noble,now ${p.version} amd64 [installed${installed(sh, p) ? '' : ', but files missing'}]`)]
    if (sub === 'search') return Object.keys(PACKAGES).filter((n) => n.includes(pkgs[0] ?? '')).map((n) => `${n}/noble ${PACKAGES[n].version} amd64`)
    if (sub === 'show') {
      const p = PACKAGES[pkgs[0]]
      if (!p) return usage([`E: No packages found`])
      return [`Package: ${pkgs[0]}`, `Version: ${p.version}`, `Priority: ${p.essential ? 'required' : 'optional'}`, `Essential: ${p.essential ? 'yes' : 'no'}`]
    }
    if (!isRoot(sh))
      return usage(
        sub === 'update'
          ? ['Reading package lists... Done', 'E: Could not open lock file /var/lib/apt/lists/lock - open (13: Permission denied)', 'E: Unable to lock directory /var/lib/apt/lists/']
          : ['E: Could not open lock file /var/lib/dpkg/lock-frontend - open (13: Permission denied)', 'E: Unable to acquire the dpkg frontend lock (/var/lib/dpkg/lock-frontend), are you root?'],
      )
    if (sub === 'update') {
      api.write(['Ign:1 http://archive.ubuntu.com/ubuntu noble InRelease', 'Ign:2 http://security.ubuntu.com/ubuntu noble-security InRelease'])
      await api.sleep(1200)
      return {
        out: ['Err:1 http://archive.ubuntu.com/ubuntu noble InRelease', "  Temporary failure resolving 'archive.ubuntu.com'", ...reading, 'All packages are up to date.'],
        err: ["W: Failed to fetch http://archive.ubuntu.com/ubuntu/dists/noble/InRelease  Temporary failure resolving 'archive.ubuntu.com'", 'W: Some index files failed to download. They have been ignored, or old ones used instead.'],
      }
    }
    if (sub === 'upgrade' || sub === 'full-upgrade' || sub === 'dist-upgrade') return [...reading, 'Calculating upgrade... Done', '0 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.']
    if (sub === 'autoremove') return [...reading, '0 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.']
    if (sub === 'install' || sub === 'reinstall') {
      if (!pkgs.length) return [...reading, '0 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.']
      api.write(reading)
      for (const n of pkgs) {
        const p = PACKAGES[n]
        if (!p) return usage([`E: Unable to locate package ${n}`, <M>(offline sandbox: only packages already on this VM can be reinstalled, from /var/cache/apt/archives)</M>])
        if (installed(sh, p) && sub === 'install' && !flags.has('reinstall')) {
          api.write([`${n} is already the newest version (${p.version}).`])
          continue
        }
        api.write([`Get:1 file:/var/cache/apt/archives ${n} ${p.version} [cached]`, `Preparing to unpack .../${n}_${p.version}_amd64.deb ...`, `Unpacking ${n} (${p.version}) ...`])
        await api.sleep(500)
        for (const segs of pkgFiles(p)) {
          if (getNode(sh.fs, segs)) continue
          const dir = getNode(sh.fs, segs.slice(0, -1))
          if (dir?.type !== 'dir') continue
          if (segs[segs.length - 1] === 'libc.so.6') dir.children['libc.so.6'] = fileNode(null, { binary: true, size: 2_125_328, mode: 0o755 })
        }
        sh.fs.binsInstalled = false
        installBins(sh.fs, (p.bins ?? []).filter((b) => Object.hasOwn(api.commands, b)))
        sh.fs.binsInstalled = true
        if (p.service && !serviceUp(sh.vm, p.service)) sh.vm.procs.push(...SERVICE_PROCS[p.service].map((x) => ({ ...x })))
        api.write([`Setting up ${n} (${p.version}) ...`])
      }
      return ['0 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.']
    }
    if (sub === 'remove' || sub === 'purge') {
      if (!pkgs.length) return [...reading, '0 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.']
      const list = pkgs.map((n) => [n, PACKAGES[n]])
      const unknown = list.find(([, p]) => !p)
      if (unknown) return usage([...reading, `E: Unable to locate package ${unknown[0]}`])
      api.write([...reading, 'The following packages will be REMOVED:', `  ${pkgs.join(' ')}`])
      const essential = list.filter(([, p]) => p.essential)
      if (essential.length) {
        api.write(['WARNING: The following essential packages will be removed.', 'This should NOT be done unless you know exactly what you are doing!', `  ${essential.map(([n]) => n).join(' ')}`, `0 upgraded, 0 newly installed, ${pkgs.length} to remove and 0 not upgraded.`, 'You are about to do something potentially harmful.', "To continue type in the phrase 'Yes, do as I say!'"])
        const answer = await api.readLine(' ?] ')
        if (answer !== 'Yes, do as I say!') return usage(['Abort.'])
      } else if (!yes) {
        const answer = await api.readLine('Do you want to continue? [Y/n] ')
        if (answer == null || /^n/i.test(answer)) return usage(['Abort.'])
      }
      for (const [n, p] of list) {
        note(sh.vm, `apt-removed:${n}`)
        api.write([`Removing ${n} (${p.version}) ...`])
        await api.sleep(250)
        for (const segs of pkgFiles(p)) {
          const parent = getNode(sh.fs, segs.slice(0, -1))
          if (parent && Object.hasOwn(parent.children, segs[segs.length - 1])) removeChild(sh, parent, segs[segs.length - 1])
        }
        if (p.service) sh.vm.procs = sh.vm.procs.filter((x) => x.service !== p.service)
      }
      return []
    }
    return usage([`E: Invalid operation ${sub}`])
  }

  const dpkg = async (api) => {
    const { args, sh } = api
    if (args[0] === '-l' || args[0] === '--list')
      return [<M>{'||/ Name             Version              Architecture Description'}</M>, ...Object.entries(PACKAGES).map(([n, p]) => `${installed(sh, p) ? 'ii' : 'rc'}  ${n.padEnd(17)}${p.version.padEnd(21)}amd64        ${n}`)]
    if (args[0] === '-r' || args[0] === '--remove' || args[0] === '-P' || args[0] === '--purge') {
      if (!isRoot(sh)) return usage(['dpkg: error: requested operation requires superuser privilege'])
      const n = args.find((a, k) => k > 0 && !a.startsWith('-'))
      const p = PACKAGES[n]
      if (!p) return usage([`dpkg: warning: ignoring request to remove ${n} which isn't installed`])
      if (p.essential && !args.includes('--force-remove-essential'))
        return usage([`dpkg: error processing package ${n} (--remove):`, ' this is an essential package; it should not be removed', 'Errors were encountered while processing:', ` ${n}`])
      return apt({ ...api, name: 'apt', args: ['remove', '-y', n], readLine: async () => 'Yes, do as I say!' })
    }
    return usage(["dpkg: error: need an action option", "Type dpkg --help for help about installing and deinstalling packages [*];"])
  }

  const crontab = ({ args, sh, stdin }) => {
    const vm = sh.vm
    vm.crontabs ??= {}
    if (args.includes('-l')) return vm.crontabs[sh.user] ? vm.crontabs[sh.user].split('\n') : usage([`no crontab for ${sh.user}`])
    if (args.includes('-r')) {
      delete vm.crontabs[sh.user]
      return []
    }
    if (args.includes('-e')) return usage(['crontab: no editor in this sandbox.', "try: (crontab -l; echo '*/5 * * * * echo hi') | crontab -"])
    if (args[0] === '-' && stdin) {
      vm.crontabs[sh.user] = stdin.filter(Boolean).join('\n')
      return []
    }
    return usage(['usage:\tcrontab [-u user] file', '\tcrontab [ -u user ] [ -i ] { -e | -l | -r }'])
  }

  const hostname = ({ args, sh }) => {
    const name = args.find((a) => !a.startsWith('-'))
    if (args.includes('-I') || args.includes('-i')) return ['127.0.1.1']
    if (!name) return [sh.vm.hostname]
    if (!isRoot(sh)) return usage(['hostname: you must be root to change the host name'])
    if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,62}$/.test(name)) return usage(['hostname: the specified hostname is invalid'])
    sh.vm.hostname = name
    return []
  }

  const visudo = ({ sh }) => {
    if (!isRoot(sh)) return usage(['visudo: /etc/sudoers: Permission denied'])
    return usage(['visudo: no full-screen editor in this sandbox.', "edit with: echo 'sparsh ALL=(ALL) NOPASSWD:ALL' | sudo tee -a /etc/sudoers", <M>(careful: a typo in sudoers locks sudo out. that is the lesson.)</M>])
  }

  const bash = async (api) => {
    const { args, sh } = api
    if (args[0] === '--version' || args[0] === '-version')
      return ['GNU bash, version 5.2.21(1)-release (x86_64-pc-linux-gnu)', 'Copyright (C) 2022 Free Software Foundation, Inc.']
    const c = args.indexOf('-c')
    if (c !== -1) {
      if (args[c + 1] === undefined) return usage([`${api.name}: -c: option requires an argument`])
      return { code: await api.rt.runScript(args[c + 1], [args[c + 2] ?? api.name, ...args.slice(c + 3)], api.ctx) }
    }
    const file = args.find((a) => !a.startsWith('-'))
    if (file) {
      const r = lookup(sh, file)
      if (r.err) return { err: [`${api.name}: ${file}: ${r.err}`], code: 127 }
      if (r.node.type === 'dir') return { err: [`${api.name}: ${file}: Is a directory`], code: 126 }
      if (!can(sh, r.node, 'r')) return { err: [`${api.name}: ${file}: Permission denied`], code: 126 }
      return { code: await api.rt.runScript(readText(r.node, sh), [file, ...args.slice(args.indexOf(file) + 1)], api.ctx) }
    }
    if (api.stdin) return { code: await api.rt.runScript(api.stdin.join('\n'), [api.name], api.ctx) }
    if (api.rt.atPrompt(api.ctx)) await api.rt.pushSession(api.ctx, sh.user, { login: false })
    return []
  }

  const env = async (api) => {
    const { args, sh } = api
    let i = 0
    let clean = false
    const assigns = []
    for (; i < args.length; i++) {
      if (args[i] === '-i' || args[i] === '-') clean = true
      else if (/^[A-Za-z_]\w*=/.test(args[i])) {
        const eq = args[i].indexOf('=')
        assigns.push([args[i].slice(0, eq), args[i].slice(eq + 1)])
      } else if (args[i] === '-u') i++
      else break
    }
    const cmd = args.slice(i)
    if (!cmd.length) {
      const vars = clean ? {} : Object.fromEntries([...sh.exported].filter((k) => Object.hasOwn(sh.env, k)).map((k) => [k, sh.env[k]]))
      for (const [k, v] of assigns) vars[k] = v
      return Object.entries(vars).map(([k, v]) => `${k}=${v}`)
    }
    return { code: await api.rt.runCommand(cmd, api.ctx, { assigns, noFunc: true, noBuiltin: true }) }
  }

  const printenv = ({ args, sh }) => {
    const exported = [...sh.exported].filter((k) => Object.hasOwn(sh.env, k))
    if (!args.length) return exported.map((k) => `${k}=${sh.env[k]}`)
    const out = args.filter((k) => exported.includes(k)).map((k) => sh.env[k])
    return { out, code: out.length === args.length ? 0 : 1 }
  }

  const sleep = async (api) => {
    if (!api.args.length) return usage(['sleep: missing operand', "Try 'sleep --help' for more information."])
    let ms = 0
    for (const a of api.args) {
      if (a === 'infinity') ms = Infinity
      const m = /^(\d*\.?\d+)([smhd]?)$/.exec(a)
      if (!m && a !== 'infinity') return usage([`sleep: invalid time interval '${a}'`])
      if (m) ms += Number(m[1]) * { '': 1000, s: 1000, m: 60000, h: 3600000, d: 86400000 }[m[2]]
    }
    if (ms === Infinity) for (;;) await api.sleep(60000)
    await api.sleep(ms)
    return []
  }

  const yes = async (api) => {
    const text = api.args.join(' ') || 'y'
    if (api.piped) return Array(2000).fill(text)
    for (;;) {
      api.write(Array(24).fill(text))
      await api.sleep(30)
    }
  }

  const timeout = async (api) => {
    const { args } = api
    const k = args.findIndex((a) => !a.startsWith('-'))
    const m = /^(\d*\.?\d+)([smh]?)$/.exec(args[k] ?? '')
    if (!m || !args[k + 1]) return usage(['Usage: timeout [OPTION] DURATION COMMAND [ARG]...'])
    const ms = Number(m[1]) * { '': 1000, s: 1000, m: 60000, h: 3600000 }[m[2]]
    const parent = api.ctx.job
    const job = {
      kind: parent.kind,
      timedOut: false,
      get aborted() {
        return this.timedOut || parent.aborted
      },
      set aborted(v) {
        if (v) parent.aborted = true
      },
    }
    const timer = setTimeout(() => (job.timedOut = true), ms)
    try {
      return { code: await api.run(args.slice(k + 1), { job }) }
    } catch (e) {
      if (e instanceof Interrupt && job.timedOut && !parent.aborted && !api.sh.vm.halted) return { code: 124 }
      throw e
    } finally {
      clearTimeout(timer)
    }
  }

  const nohup = async (api) => {
    if (!api.args.length) return usage(['nohup: missing operand'])
    if (!api.piped) api.error(['nohup: ignoring input'])
    return { code: await api.run(api.args) }
  }

  const which = ({ args, sh, rt }) => {
    const all = args.includes('-a')
    const out = []
    let code = 0
    for (const n of args.filter((a) => !a.startsWith('-'))) {
      if (!all) {
        const f = rt.findExecutable(n, sh)
        if (f.node && !n.includes('/')) out.push(f.path)
        else if (f.node) out.push(n)
        else code = 1
        continue
      }
      let found = false
      for (const dir of (sh.env.PATH ?? '').split(':')) {
        const r = lookup(sh, `${dir}/${n}`)
        if (r.node?.type === 'file' && can(sh, r.node, 'x')) {
          out.push(`${dir}/${n}`)
          found = true
        }
      }
      if (!found) code = 1
    }
    return { out, code }
  }

  const whereis = ({ args, sh, rt }) =>
    args.map((n) => {
      const f = rt.findExecutable(n, sh)
      return `${n}:${f.node ? ` ${f.path} /usr/share/man/man1/${n}.1.gz` : ''}`
    })

  const id = ({ args, sh }) => {
    const user = args.find((a) => !a.startsWith('-')) ?? sh.user
    const entry = accounts(sh).users[user]
    if (!entry) return usage([user === sh.user ? `id: cannot find name for user ID ${isRoot(sh) ? 0 : 1000}` : `id: '${user}': no such user`])
    const { groups } = accounts(sh)
    if (args.includes('-u')) return [String(entry.uid)]
    if (args.includes('-un') || args.includes('-nu')) return [user]
    if (args.includes('-G')) return [entry.groups.map((g) => groups[g]?.gid ?? '').join(' ')]
    return [`uid=${entry.uid}(${user}) gid=${entry.gid}(${entry.groups[0] ?? user}) groups=${entry.groups.map((g) => `${groups[g]?.gid}(${g})`).join(',')}`]
  }

  const groupsCmd = ({ args, sh }) => {
    const user = args[0] ?? sh.user
    const entry = accounts(sh).users[user]
    if (!entry) return usage([`groups: '${user}': no such user`])
    return [args[0] ? `${user} : ${entry.groups.join(' ')}` : entry.groups.join(' ')]
  }

  const who = ({ sh }) => [`${(sh.sessions[0]?.user ?? sh.user).padEnd(9)}pts/0        ${new Date(sh.vm.bootedAt).toISOString().slice(0, 16).replace('T', ' ')} (10.0.2.2)`]

  const w = ({ sh }) => {
    const up = Math.max(1, Math.round((Date.now() - sh.vm.bootedAt) / 60000))
    return [
      ` ${new Date().toTimeString().slice(0, 8)} up ${up} min,  1 user,  load average: 0.08, 0.03, 0.01`,
      <M>USER     TTY      FROM             LOGIN@   IDLE   JCPU   PCPU WHAT</M>,
      `${sh.user.padEnd(9)}pts/0    10.0.2.2         ${new Date(sh.vm.bootedAt).toTimeString().slice(0, 5)}    0.00s  0.04s  0.00s w`,
    ]
  }

  const last = ({ sh }) => [
    `${sh.user.padEnd(9)}pts/0        10.0.2.2         ${new Date(sh.vm.bootedAt).toString().slice(0, 16)}   still logged in`,
    `reboot   system boot  6.8.0-portfolio  ${new Date(sh.vm.bootedAt).toString().slice(0, 16)}   still running`,
    '',
    `wtmp begins ${new Date(sh.vm.bootedAt).toString().slice(0, 24)}`,
  ]

  const sshd = ({ sh, args }) => {
    if (args.includes('-t')) return isRoot(sh) ? [] : usage(['sshd: no hostkeys available -- exiting.'])
    return usage(['sshd re-exec requires execution with an absolute path'])
  }

  const nginx = ({ sh, args }) => {
    if (!isRoot(sh)) return usage(['nginx: [alert] could not open error log file: open() "/var/log/nginx/error.log" failed (13: Permission denied)', '2026/12/07 10:00:00 [emerg] 4242#4242: open() "/run/nginx.pid" failed (13: Permission denied)'])
    if (args.includes('-t')) return { err: ['nginx: the configuration file /etc/nginx/nginx.conf syntax is ok', 'nginx: configuration file /etc/nginx/nginx.conf test is successful'] }
    if (args.includes('-v')) return { err: ['nginx version: nginx/1.24.0 (Ubuntu)'] }
    if (serviceUp(sh.vm, 'nginx')) return usage(['nginx: [emerg] bind() to 0.0.0.0:80 failed (98: Address already in use)'])
    sh.vm.procs.push(...SERVICE_PROCS.nginx.map((p) => ({ ...p })))
    return []
  }

  const service = (api) => {
    const [svc, action] = api.args
    if (!svc) return usage(['Usage: service < option > | --status-all | [ service_name [ command | --full-restart ] ]'])
    if (svc === '--status-all') return Object.keys(SERVICES).map((s) => ` [ ${serviceUp(api.sh.vm, s) ? '+' : '-'} ]  ${s}`)
    return systemctl({ ...api, args: [action ?? 'status', svc] })
  }

  const fsck = ({ sh }) =>
    sh.vm.corrupt
      ? usage(['fsck from util-linux 2.39.3', 'e2fsck 1.47.0 (5-Feb-2023)', 'ext2fs_open2: Bad magic number in super-block', 'fsck.ext4: Superblock invalid, trying backup blocks...', 'fsck.ext4: Bad magic number in super-block while trying to open /dev/sda1', <R>(nothing left to recover.)</R>])
      : { err: ['fsck from util-linux 2.39.3', 'e2fsck 1.47.0 (5-Feb-2023)', '/dev/sda1 is mounted.', 'e2fsck: Cannot continue, aborting.'], code: 8 }

  return {
    sudo,
    su,
    passwd,
    useradd,
    adduser: useradd,
    usermod,
    userdel,
    deluser: userdel,
    reboot: power('reboot'),
    poweroff: power('halt'),
    halt: power('halt'),
    shutdown,
    init,
    telinit: init,
    systemctl,
    service,
    kill,
    pkill,
    killall: pkill,
    ps,
    top,
    htop: top,
    ping,
    curl,
    wget,
    ssh,
    nc,
    netcat: nc,
    nmap,
    ifconfig,
    ip,
    netstat,
    ss: netstat,
    dig,
    nslookup: dig,
    host: dig,
    iptables,
    ufw,
    df,
    free,
    lsblk,
    fdisk,
    mount,
    umount,
    mkfs,
    'mkfs.ext4': mkfs,
    fsck,
    dd,
    shred,
    sync: () => [],
    apt,
    'apt-get': apt,
    dpkg,
    crontab,
    hostname,
    visudo,
    bash,
    sh: bash,
    env,
    printenv,
    sleep,
    yes,
    timeout,
    nohup,
    which,
    whereis,
    id,
    groups: groupsCmd,
    who,
    w,
    users: ({ sh }) => [sh.user],
    last,
    sshd,
    nginx,
  }
}
