import { execFile } from 'node:child_process'
import { access, readFile } from 'node:fs/promises'
import { release } from 'node:os'
import { join, win32 } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'

const run = promisify(execFile)
export interface ConnectedProject {
  id: string
  name: string
  kind: 'git' | 'folder'
  paths: string[]
  hosts?: string[]
}
export interface Inventory {
  projects: ConnectedProject[]
  warnings: string[]
}
type Result = Record<string, unknown>
type Reader = (cli: string, args: string[]) => Promise<Result>
const rows = z.array(z.object({ id: z.string(), displayName: z.string(), kind: z.enum(['git', 'folder']) }))
const setups = z.array(z.object({ projectId: z.string(), hostId: z.string(), path: z.string().nullish() }))
const environments = z.array(z.object({ id: z.string(), name: z.string() }))

async function read(cli: string, args: string[]) {
  const { stdout } = await run(cli, [...args, '--json'], {
    timeout: 7000,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  })
  return z.object({ ok: z.literal(true), result: z.record(z.unknown()) }).parse(JSON.parse(stdout)).result
}

async function desktopCli(): Promise<string | undefined> {
  const configured = process.env.ORCA_PLANNER_DESKTOP_CLI
  if (configured !== undefined) return configured || undefined
  if (process.platform !== 'linux' || !release().toLowerCase().includes('microsoft')) return
  try {
    const { stdout } = await run('/mnt/c/Windows/System32/cmd.exe', ['/d', '/u', '/c', 'echo %LOCALAPPDATA%'], {
      timeout: 3000,
      encoding: 'buffer',
      cwd: '/mnt/c/Windows',
    })
    const path = win32.join(stdout.toString('utf16le').trim(), 'Programs/orca/resources/bin/orca.exe')
    const cli = (await run('wslpath', ['-u', path])).stdout.trim()
    await access(cli)
    return cli
  } catch {
    return undefined
  }
}

export function inventoryReader(localCli: string, windowsCli?: string, query: Reader = read) {
  const lastKnown = new Map<string, ConnectedProject[]>()
  const knownEnvironments = new Map<string, Array<{ id: string; name: string }>>()
  // Reachability and path ownership are separate: only a local setup can supply a writable next.yml.
  async function inventory(): Promise<Inventory> {
    const warnings: string[] = []
    async function projectsOn(cli: string, name: string, remote?: string) {
      const args = remote ? ['--environment', remote] : []
      const key = JSON.stringify([cli, remote || 'local'])
      try {
        const [catalog, locations] = await Promise.all([
          query(cli, ['project', 'list', ...args]),
          remote ? Promise.resolve({ setups: [] }) : query(cli, ['project', 'setups']),
        ])
        const local = setups.parse(locations.setups).filter((s) => s.hostId === 'local' && !!s.path)
        const paths = new Map<string, Set<string>>()
        for (const s of local) {
          let path = s.path!
          if (cli === windowsCli && process.platform !== 'win32') {
            path = (await run('wslpath', ['-u', path], { timeout: 3000 })).stdout.trim()
          }
          const group = paths.get(s.projectId) || new Set()
          group.add(path)
          paths.set(s.projectId, group)
        }
        const list = rows.parse(catalog.projects).map((p) => ({
          id: p.id,
          name: p.displayName,
          kind: p.kind,
          paths: [...(paths.get(p.id) || [])],
          hosts: [name],
        }))
        lastKnown.set(key, list)
        return list
      } catch {
        warnings.push(name + '의 프로젝트를 갱신하지 못했습니다.')
        return lastKnown.get(key) || []
      }
    }
    async function host(cli: string, name: string) {
      const remoteList = async () => {
        try {
          const list = environments.parse((await query(cli, ['environment', 'list'])).environments)
          knownEnvironments.set(cli, list)
          return list
        } catch {
          warnings.push(name + '의 페어링 목록을 갱신하지 못했습니다.')
          return knownEnvironments.get(cli) || []
        }
      }
      const [own, remotes] = await Promise.all([
        projectsOn(cli, name),
        remoteList().then((list) => Promise.all(list.map((e) => projectsOn(cli, e.name, e.id)))),
      ])
      return [...own, ...remotes.flat()]
    }
    const groups = await Promise.all([
      host(localCli, '로컬 Orca'),
      ...(windowsCli && windowsCli !== localCli ? [host(windowsCli, 'Windows Orca')] : []),
    ])
    const byId = new Map<string, ConnectedProject>()
    for (const p of groups.flat()) {
      const first = byId.get(p.id)
      if (first) {
        first.hosts = [...new Set([...(first.hosts || []), ...(p.hosts || [])])]
        if (!first.paths.length && p.paths.length) first.paths = p.paths
      } else byId.set(p.id, { ...p })
    }
    if (!byId.size && warnings.length) throw Error('Orca registry is unavailable')
    return { projects: [...byId.values()], warnings }
  }
  // Concurrent page loads share a single discovery round.
  let inflight: Promise<Inventory> | undefined
  return () =>
    (inflight ||= inventory().finally(() => {
      inflight = undefined
    }))
}

export function scopedInventory(list: () => Promise<Inventory>, configPath: string) {
  return async (): Promise<Inventory> => {
    const [inventory, config] = await Promise.all([
      list(),
      readFile(configPath, 'utf8').catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') return null
        throw err
      }),
    ])
    if (config === null) return inventory
    const ids = z.array(z.string().min(1)).parse(JSON.parse(config))
    const byId = new Map(inventory.projects.map((p) => [p.id, p]))
    const projects: ConnectedProject[] = []
    for (const id of new Set(ids)) {
      const project = byId.get(id)
      if (project) projects.push(project)
    }
    return { projects, warnings: inventory.warnings }
  }
}

export async function discovery(dataDir: string, useNotebookCatalog = false) {
  let cli = process.env.ORCA_CLI_COMMAND || (process.platform === 'linux' ? 'orca-ide' : 'orca')
  if (process.platform === 'win32' && !process.env.ORCA_CLI_COMMAND && process.env.LOCALAPPDATA) {
    const installed = join(process.env.LOCALAPPDATA, 'Programs', 'orca', 'resources', 'bin', 'orca.exe')
    if (await access(installed).then(() => true, () => false)) cli = installed
  }
  const list = inventoryReader(cli, await desktopCli())
  return useNotebookCatalog ? list : scopedInventory(list, join(dataDir, 'visible-projects.json'))
}
