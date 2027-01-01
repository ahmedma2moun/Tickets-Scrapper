import { readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'

const MB = 1024 * 1024

const read = path => {
  try { return readFileSync(path, 'utf8') } catch { return '' }
}

// Container total split into process memory, file cache and kernel memory (cgroup v2, else v1).
function containerMemory() {
  const v2 = read('/sys/fs/cgroup/memory.current')
  const dir = v2 ? '/sys/fs/cgroup' : '/sys/fs/cgroup/memory'
  const total = Number(v2 || read(`${dir}/memory.usage_in_bytes`))
  const stat = Object.fromEntries(read(`${dir}/memory.stat`).split('\n').map(line => line.split(' ')))
  const mb = value => value === undefined ? '?' : Math.round(value / MB)
  return `container=${total ? mb(total) : '?'} anon=${mb(stat.anon ?? stat.rss)} file=${mb(stat.file ?? stat.cache)} kernel=${mb(stat.kernel)}`
}

// Processes other than this one, by name; zombies are marked. Anything here between checks is a leftover.
function otherProcesses() {
  const counts = {}
  let pids = []
  try { pids = readdirSync('/proc').filter(name => /^\d+$/.test(name) && Number(name) !== process.pid) } catch {}
  for (const pid of pids) {
    const stat = read(`/proc/${pid}/stat`)
    if (!stat) continue
    const name = stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')'))
    const zombie = stat.slice(stat.lastIndexOf(')') + 2).startsWith('Z')
    // Kernel threads have no command line; zombies have none either, but are leftovers worth seeing.
    if (!zombie && !read(`/proc/${pid}/cmdline`)) continue
    const key = zombie ? `${name}(zombie)` : name
    counts[key] = (counts[key] ?? 0) + 1
  }
  return Object.entries(counts).map(([name, n]) => `${name}x${n}`).join(',') || 'none'
}

function tmpEntries() {
  try {
    const names = readdirSync(tmpdir())
    return names.length ? `${names.length} (${names.slice(0, 10).join(',')})` : 0
  } catch { return '?' }
}

export function logMemory() {
  const { rss, heapUsed } = process.memoryUsage()
  console.log(
    `[memory] MB ${containerMemory()} node=${Math.round(rss / MB)} heap=${Math.round(heapUsed / MB)}` +
    ` | tmp=${tmpEntries()} | other processes: ${otherProcesses()}`
  )
}
