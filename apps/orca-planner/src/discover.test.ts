import { expect, it } from 'vitest'
import { inventoryReader } from './discover'

it('combines paired projects by durable ID and keeps last-known rows on disconnection', async () => {
  let online = true
  const catalog = (id: string) => ({ id, displayName: 'Same label', kind: 'git' })
  const discover = inventoryReader('local', 'desktop', async (cli, args) => {
    if (args[0] === 'environment')
      return { environments: cli === 'desktop' ? [{ id: 'remote', name: 'server' }] : [] }
    if (args[1] === 'setups')
      return { setups: cli === 'local' ? [{ projectId: 'shared', hostId: 'local', path: '/work/shared' }] : [] }
    if (!args.includes('--environment')) return { projects: [catalog('shared')] }
    if (!online) throw Error('unavailable')
    return { projects: [catalog('shared'), catalog('remote-only')] }
  })
  const first = await discover()
  expect(first.projects.map((p) => p.id)).toEqual(['shared', 'remote-only'])
  expect(first.projects[0].paths).toEqual(['/work/shared'])
  expect(first.projects[0].hosts).toEqual(['로컬 Orca', 'Windows Orca', 'server'])
  expect(first.projects[1].paths).toEqual([])
  online = false
  expect(await discover()).toMatchObject({
    projects: first.projects,
    warnings: ['server의 프로젝트를 갱신하지 못했습니다.'],
  })
})
