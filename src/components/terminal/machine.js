// The virtual machine around the filesystem: processes, services, sudo's
// password cache and the hooks to the terminal on screen. One per visit;
// `restore` replaces it with a fresh one.

import { createFs } from './fs.js'

const SYSTEM_PROCS = [
  { pid: 1, user: 'root', cmd: '/sbin/init splash', name: 'init' },
  { pid: 2, user: 'root', cmd: '[kthreadd]', name: 'kthreadd' },
  { pid: 213, user: 'root', cmd: '/lib/systemd/systemd-journald', name: 'systemd-journald' },
  { pid: 512, user: 'root', cmd: '/usr/sbin/cron -f', name: 'cron', service: 'cron' },
  { pid: 588, user: 'root', cmd: '/lib/systemd/systemd-logind', name: 'systemd-logind' },
  { pid: 640, user: 'root', cmd: 'sshd: /usr/sbin/sshd -D [listener]', name: 'sshd', service: 'ssh' },
  { pid: 702, user: 'root', cmd: 'nginx: master process /usr/sbin/nginx', name: 'nginx', service: 'nginx' },
  { pid: 703, user: 'www-data', cmd: 'nginx: worker process', name: 'nginx', service: 'nginx' },
  { pid: 1040, user: 'root', cmd: 'sshd: sparsh [priv]', name: 'sshd' },
  { pid: 1337, user: 'sparsh', cmd: 'node /usr/bin/vite --port 5173', name: 'node' },
  { pid: 2024, user: 'sparsh', cmd: 'curiosity --daemon', name: 'curiosity' },
  { pid: 2025, user: 'sparsh', cmd: 'leetcode --daily', name: 'leetcode' },
]

export function createVm() {
  const vm = {
    fs: createFs(),
    hostname: 'portfolio',
    bootedAt: Date.now(),
    procs: SYSTEM_PROCS.map((p) => ({ ...p })),
    nextPid: 4100,
    jobs: [],
    notices: [],
    spawns: [],
    sudoUntil: 0,
    corrupt: false,
    halted: false,
    pendingEffect: null,
    shutdownTimer: null,
    mem: 0,
    nodes: 0,
    disk: 6.6 * 1024 ** 3,
    lastYield: 0,
    events: [],
    tty: null,
    // Magic SysRq: echo c > /proc/sysrq-trigger crashes the kernel, b reboots, o powers off.
    sysrq(key) {
      if (key === 'c') raise(vm, { type: 'panic', reason: 'sysrq' })
      else if (key === 'b') raise(vm, { type: 'reboot', hard: true })
      else if (key === 'o') raise(vm, { type: 'halt', hard: true })
    },
  }
  return vm
}

/** Records something a command did, for the terminal's running commentary. */
export function note(vm, tag) {
  if (vm.events.length < 50) vm.events.push(tag)
}

/** Is a service running? Its processes are in the table. */
export const serviceUp = (vm, service) => vm.procs.some((p) => p.service === service)

export const DISK_SIZE = 9 * 1024 ** 3

/**
 * Asks the terminal to reboot, halt, log out… Stops every running job first,
 * then the terminal plays it out once the current line has unwound.
 */
export function raise(vm, effect) {
  if (!vm.pendingEffect) vm.pendingEffect = effect
  if (effect.type !== 'logout') vm.halted = true
  for (const job of vm.jobs) job.aborted = true
  vm.tty?.notify()
}

/** Stops every job and timer: used before a reboot or restore. */
export function stopAll(vm) {
  for (const job of vm.jobs) job.aborted = true
  vm.jobs = []
  clearTimeout(vm.shutdownTimer)
  vm.shutdownTimer = null
}
