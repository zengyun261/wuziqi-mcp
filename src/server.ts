import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import path from 'node:path'
import { MCP_PROTOCOL_VERSION } from '@mastra/mcp'
import {
  GAME_EVENT_NAME,
  GameError,
  NOTIFICATION_SOURCE,
  parseCoord,
  type WuziqiNotification,
} from './game.ts'
import { createWuziqiMcpServer } from './mcp.ts'

const PUBLIC_DIR = path.resolve(import.meta.dir, '..', 'public')
const MAX_BODY_BYTES = 64 * 1024

interface SseClient {
  res: ServerResponse
  heartbeat: ReturnType<typeof setInterval>
}

class SseHub {
  private clients = new Set<SseClient>()

  add(req: IncomingMessage, res: ServerResponse): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff',
    })
    res.write(': connected\n\n')

    const client: SseClient = {
      res,
      heartbeat: setInterval(() => {
        if (!res.writableEnded) res.write(`: heartbeat ${Date.now()}\n\n`)
      }, 15_000),
    }
    client.heartbeat.unref?.()
    this.clients.add(client)

    const cleanup = () => {
      clearInterval(client.heartbeat)
      this.clients.delete(client)
    }
    req.on('close', cleanup)
    res.on('close', cleanup)
  }

  broadcast(notification: WuziqiNotification): void {
    const frame = `event: wuziqi\ndata: ${JSON.stringify(notification)}\n\n`
    for (const client of [...this.clients]) {
      if (client.res.writableEnded || client.res.destroyed) {
        clearInterval(client.heartbeat)
        this.clients.delete(client)
        continue
      }
      try {
        client.res.write(frame)
      } catch {
        clearInterval(client.heartbeat)
        this.clients.delete(client)
      }
    }
  }

  close(): void {
    for (const client of this.clients) {
      clearInterval(client.heartbeat)
      if (!client.res.writableEnded) client.res.end()
    }
    this.clients.clear()
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) {
    if (!res.writableEnded) res.end()
    return
  }
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(JSON.stringify(body))
}

async function sendFile(res: ServerResponse, filePath: string, contentType: string): Promise<void> {
  const file = Bun.file(filePath)
  if (!(await file.exists())) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Not found')
    return
  }
  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  })
  res.end(Buffer.from(await file.arrayBuffer()))
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer)
    size += buffer.length
    if (size > MAX_BODY_BYTES) throw new GameError('请求体过大。', 413)
    chunks.push(buffer)
  }
  if (chunks.length === 0) return {}
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new GameError('请求体必须是 JSON 对象。', 400)
  }
  return parsed as Record<string, unknown>
}

export interface CreateAppOptions {
  persona: string
}

export function createWuziqiApp({ persona }: CreateAppOptions) {
  const hub = new SseHub()

  const { mcpServer, gameService, publish } = createWuziqiMcpServer({
    persona,
    onNotification: (notification) => hub.broadcast(notification),
  })

  const httpServer = createServer((req, res) => {
    void handleRequest(req, res).catch((error: unknown) => {
      if (error instanceof GameError) {
        sendJson(res, error.status, { error: error.message })
        return
      }
      if (error instanceof SyntaxError) {
        sendJson(res, 400, { error: '请求体不是合法的 JSON。' })
        return
      }
      console.error('[wuziqi] request failed:', error)
      if (!res.headersSent) {
        sendJson(res, 500, { error: '服务器内部错误。' })
      } else if (!res.writableEnded) {
        res.end()
      }
    })
  })

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)
    const method = req.method ?? 'GET'

    if (url.pathname === '/mcp') {
      await mcpServer.startHTTP({ url, httpPath: '/mcp', req, res })
      return
    }

    if (url.pathname === '/api/config' && method === 'GET') {
      sendJson(res, 200, {
        persona,
        source: NOTIFICATION_SOURCE,
        eventName: GAME_EVENT_NAME,
        protocolVersion: MCP_PROTOCOL_VERSION,
        mcpPath: '/mcp',
        mcpUrl: `${url.origin}/mcp`,
      })
      return
    }

    if (url.pathname === '/api/state' && method === 'GET') {
      sendJson(res, 200, {
        persona,
        game: gameService.getActiveGame(),
        pendingUndo: gameService.getPendingUndo(),
      })
      return
    }

    if (url.pathname === '/api/events' && method === 'GET') {
      const requestedPersona = url.searchParams.get('persona')
      if (requestedPersona && requestedPersona !== persona) {
        sendJson(res, 400, {
          error: `persona 不匹配：当前服务会话是 "${persona}"，收到 "${requestedPersona}"。`,
        })
        return
      }
      hub.add(req, res)
      return
    }

    if (url.pathname === '/api/message' && method === 'POST') {
      const body = await readJsonBody(req)
      const text = body.text
      if (typeof text !== 'string') {
        throw new GameError('text 必须是字符串。', 400)
      }
      const { notification } = gameService.sendMessage(text)
      await publish(notification)
      sendJson(res, 200, { ok: true, persona, notification })
      return
    }

    if (url.pathname === '/api/undo/respond' && method === 'POST') {
      const body = await readJsonBody(req)
      const requestId = body.requestId
      const approve = body.approve
      if (typeof requestId !== 'string' || !requestId) {
        throw new GameError('requestId 必须是非空字符串。', 400)
      }
      if (typeof approve !== 'boolean') {
        throw new GameError('approve 必须是布尔值。', 400)
      }
      const result = gameService.respondUndo(requestId, approve)
      await publish(result.notification)
      sendJson(res, 200, { ok: true, persona, approved: result.approved, game: result.game })
      return
    }

    if (url.pathname === '/api/game/move' && method === 'POST') {
      const body = await readJsonBody(req)
      if (typeof body.coord !== 'string') {
        throw new GameError('coord 必须是坐标字符串，如 "H8"（H8 是棋盘正中心）。', 400)
      }
      const { row, col } = parseCoord(body.coord)
      const gameId = typeof body.gameId === 'string' ? body.gameId : undefined
      const { game, notification } = gameService.playHuman(gameId, row, col)
      await publish(notification)
      sendJson(res, 200, { ok: true, persona, game })
      return
    }

    if (url.pathname === '/' && method === 'GET') {
      await sendFile(res, path.join(PUBLIC_DIR, 'index.html'), 'text/html; charset=utf-8')
      return
    }
    if (url.pathname === '/styles.css' && method === 'GET') {
      await sendFile(res, path.join(PUBLIC_DIR, 'styles.css'), 'text/css; charset=utf-8')
      return
    }
    if (url.pathname === '/app.js' && method === 'GET') {
      await sendFile(res, path.join(PUBLIC_DIR, 'app.js'), 'text/javascript; charset=utf-8')
      return
    }

    if (url.pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: '接口不存在。' })
      return
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Not found')
  }

  async function close(): Promise<void> {
    hub.close()
    await new Promise<void>((resolve) => httpServer.close(() => resolve()))
    await mcpServer.close()
  }

  return { httpServer, mcpServer, gameService, hub, close }
}

function parsePort(raw: string | undefined): number {
  const port = Number(raw ?? 3000)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`无效的 PORT：${raw}`)
  }
  return port
}

if (import.meta.main) {
  const persona = process.env.PERSONA?.trim() || 'wuziqi-default'
  const host = process.env.HOST?.trim() || '127.0.0.1'
  const port = parsePort(process.env.PORT)
  const app = createWuziqiApp({ persona })

  app.httpServer.on('error', (error) => {
    console.error('[wuziqi] HTTP server error:', error)
    process.exit(1)
  })

  app.httpServer.listen(port, host, () => {
    const displayHost = host === '0.0.0.0' || host === '::' ? 'localhost' : host
    console.log('连珠五子棋 · MCP 服务已启动')
    console.log(`  前端 UI    http://${displayHost}:${port}`)
    console.log(`  MCP 端点   http://${displayHost}:${port}/mcp`)
    console.log(`  协议版本   ${MCP_PROTOCOL_VERSION}（Streamable HTTP / SSE）`)
    console.log(`  PERSONA    ${persona}`)
    console.log(`  事件名称   ${GAME_EVENT_NAME}`)
  })

  let shuttingDown = false
  const shutdown = async (signal: string) => {
    if (shuttingDown) return
    shuttingDown = true
    console.log(`\n收到 ${signal}，正在关闭服务…`)
    await app.close()
    process.exit(0)
  }
  process.once('SIGINT', () => void shutdown('SIGINT'))
  process.once('SIGTERM', () => void shutdown('SIGTERM'))
}