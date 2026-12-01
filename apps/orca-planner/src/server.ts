import { createServer, type IncomingMessage } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { Inventory } from './discover'
import { Planner, PlannerError } from './planner'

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
export function plannerServer(planner: Planner, list: () => Promise<Inventory>, dist: string) {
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
      if (path === '/api/board' && req.method === 'GET') {
        const inventory = await list()
        return json(200, { ...planner.board(inventory.projects), warnings: inventory.warnings })
      }
      if (path === '/api/change' && req.method === 'POST') {
        if (req.headers.origin !== 'http://' + host) throw new PlannerError('페이지에서 다시 시도하세요.', 403)
        const body = await requestBody(req)
        return json(200, planner.apply((await list()).projects, body))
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
