import { createServer, type IncomingMessage } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { Inventory } from './discover'
import { timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { PlannerError, type Planner } from './planner'
import type { Board } from './model'
import type { ConnectedProject } from './discover'

async function requestBody(req: IncomingMessage) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json')
    throw new PlannerError('JSON 요청이 필요합니다.', 415)
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 16384) throw new PlannerError('요청이 너무 큽니다.', 413)
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString())
  } catch {
    throw new PlannerError('잘못된 JSON입니다.', 400)
  }
}
export interface BoardActions {
  board(projects: ConnectedProject[]): Board | Promise<Board>
  apply(projects: ConnectedProject[], body: unknown): { pending: boolean } | Promise<{ pending: boolean }>
}

export function plannerServer(planner: BoardActions, list: () => Promise<Inventory>, dist: string) {
  return createServer(async (req, res) => {
    const json = (code: number, body: unknown) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(body))
    }
    try {
      const host = req.headers.host || ''
      const port = req.socket.localPort
      if (
        !['localhost', '127.0.0.1'].some((h) => host === h + ':' + port) ||
        (req.headers.origin && req.headers.origin !== 'http://' + host)
      )
        throw new PlannerError('허용되지 않은 요청입니다.', 403)
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      )
      const path = new URL(req.url || '/', 'http://localhost').pathname
      if (path === '/api/health' && req.method === 'GET') return json(200, { service: 'orca-project-planner' })
      if (path === '/api/board' && req.method === 'GET') {
        const inventory = await list()
        const board = await planner.board(inventory.projects)
        return json(200, { ...board, warnings: [...inventory.warnings, ...(board.warnings || [])] })
      }
      if (path === '/api/change' && req.method === 'POST') {
        if (req.headers.origin !== 'http://' + host) throw new PlannerError('페이지에서 다시 시도하세요.', 403)
        const body = await requestBody(req)
        return json(200, await planner.apply((await list()).projects, body))
      }
      if (req.method !== 'GET' || !(path === '/' || /^\/assets\/[\w.-]+\.(css|js)$/.test(path)))
        throw new PlannerError('찾을 수 없습니다.', 404)
      const file = path === '/' ? 'index.html' : path.slice(1)
      const data = await readFile(resolve(dist, file)).catch(() => {
        throw new PlannerError('화면 빌드 파일이 없습니다.', 404)
      })
      res.setHeader(
        'Content-Type',
        path === '/' ? 'text/html; charset=utf-8' : path.endsWith('css') ? 'text/css' : 'text/javascript',
      )
      res.end(data)
    } catch (error) {
      if (!(error instanceof PlannerError))
        console.error('Orca planner request failed:', error instanceof Error ? error.name : 'error')
      json(error instanceof PlannerError ? error.status : 503, {
        error: error instanceof PlannerError ? error.message : 'Orca 연결 또는 저장소를 확인하고 새로고침하세요.',
      })
    }
  })
}

// A separate loopback listener behind Tailscale Serve. It exposes only authenticated board operations.
export function sharedServer(planner: Planner, list: () => Promise<Inventory>, token: string) {
  if (!/^[a-f0-9]{64}$/.test(token)) throw Error('Invalid planner sharing key')
  const expected = Buffer.from('Bearer ' + token)
  return createServer(async (req, res) => {
    const send = (code: number, body: unknown) => {
      res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(body))
    }
    const auth = Buffer.from(req.headers.authorization || '')
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) return send(401, { error: '연결 인증이 필요합니다.' })
    if (req.method !== 'POST' || req.headers.origin || !['/board', '/change'].includes(req.url || ''))
      return send(403, { error: '허용되지 않은 요청입니다.' })
    try {
      const body = await requestBody(req)
      if (req.url === '/change') return send(200, planner.apply((await list()).projects, body))
      const ids = z.array(z.string().min(1)).max(2000).safeParse(body)
      if (!ids.success) throw new PlannerError('프로젝트 목록을 확인하세요.', 400)
      const requested = new Set(ids.data)
      const inventory = await list()
      return send(200, { ...planner.board(inventory.projects.filter((p) => requested.has(p.id))), warnings: inventory.warnings })
    } catch (error) {
      send(error instanceof PlannerError ? error.status : 503, { error: error instanceof PlannerError ? error.message : '공유 관리표를 불러올 수 없습니다.' })
    }
  })
}
