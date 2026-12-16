/**
 * 示例 AI 客户端：通过 @mastra/mcp 连接五子棋服务，订阅精简的 game.notification 事件，
 * 自动开局（start_game）并落子。支持在界面发言：说“再来一局”会重新开局，说“悔棋”会调用 request_undo。
 * 用法：另开终端运行 `bun run ai:demo`（需要五子棋服务已启动）。
 */
import { MCPClient, type MCPEventSubscription } from '@mastra/mcp'
import type { AiGameResult, AiGameView, WuziqiEventNotification } from '../src/game.ts'

const MCP_URL = process.env.MCP_URL?.trim() || 'http://127.0.0.1:3000/mcp'
const AI_NAME = process.env.AI_NAME?.trim() || '小弈'
const EVENT_NAME = 'game.notification'
const SERVER_NAME = 'wuziqi'
const BOARD_SIZE = 15

const mcp = new MCPClient({
  id: 'wuziqi-demo-ai',
  servers: {
    [SERVER_NAME]: {
      url: new URL(MCP_URL),
    },
  },
})

type ToolName = 'get_game_state' | 'start_game' | 'make_move' | 'request_undo'

let subscription: MCPEventSubscription | undefined
let processing = false
let needsKick = false
let stopping = false

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value)
      if (parsed !== value) return asRecord(parsed)
    } catch {
      return { message: value }
    }
    return { message: value }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>
    // Mastra 的 MCP 工具返回 CallToolResult 信封：{ content: [{ type: "text", text: "<json>" }], ... }
    if (!('game' in record) && Array.isArray(record.content)) {
      const textBlock = record.content.find(
        (block): block is { type: string; text: string } =>
          Boolean(block) && typeof block === 'object' && (block as { type?: unknown }).type === 'text' &&
          typeof (block as { text?: unknown }).text === 'string',
      )
      if (textBlock) return asRecord(textBlock.text)
    }
    return record
  }
  return {}
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function resolvePersona(): Promise<string> {
  if (process.env.PERSONA?.trim()) return process.env.PERSONA.trim()
  try {
    const url = new URL('/api/config', MCP_URL)
    const response = await fetch(url)
    if (response.ok) {
      const config = asRecord(await response.json())
      if (typeof config.persona === 'string') return config.persona
    }
  } catch {
    // ignore
  }
  return ''
}

function countDirection(board: number[][], row: number, col: number, dr: number, dc: number, stone: number): number {
  let count = 0
  let r = row + dr
  let c = col + dc
  while (r >= 0 && r < BOARD_SIZE && c >= 0 && c < BOARD_SIZE && board[r]![c] === stone) {
    count += 1
    r += dr
    c += dc
  }
  return count
}

function wouldWin(board: number[][], row: number, col: number, stone: number): boolean {
  const directions: Array<[number, number]> = [
    [1, 0],
    [0, 1],
    [1, 1],
    [1, -1],
  ]
  for (const [dr, dc] of directions) {
    const total = 1 + countDirection(board, row, col, dr, dc, stone) + countDirection(board, row, col, -dr, -dc, stone)
    if (total >= 5) return true
  }
  return false
}

function lineScore(board: number[][], row: number, col: number, stone: number): number {
  const directions: Array<[number, number]> = [
    [1, 0],
    [0, 1],
    [1, 1],
    [1, -1],
  ]
  let score = 0
  for (const [dr, dc] of directions) {
    const forward = countDirection(board, row, col, dr, dc, stone)
    const backward = countDirection(board, row, col, -dr, -dc, stone)
    const total = 1 + forward + backward
    const r1 = row + dr * (forward + 1)
    const c1 = col + dc * (forward + 1)
    const r2 = row - dr * (backward + 1)
    const c2 = col - dc * (backward + 1)
    const open1 = r1 >= 0 && r1 < BOARD_SIZE && c1 >= 0 && c1 < BOARD_SIZE && board[r1]![c1] === 0
    const open2 = r2 >= 0 && r2 < BOARD_SIZE && c2 >= 0 && c2 < BOARD_SIZE && board[r2]![c2] === 0
    const openEnds = Number(open1) + Number(open2)

    if (total >= 5) score += 1_000_000
    else if (total === 4) score += openEnds === 2 ? 120_000 : openEnds === 1 ? 12_000 : 0
    else if (total === 3) score += openEnds === 2 ? 10_000 : openEnds === 1 ? 900 : 0
    else if (total === 2) score += openEnds === 2 ? 700 : openEnds === 1 ? 90 : 0
    else if (total === 1) score += openEnds === 2 ? 30 : openEnds === 1 ? 8 : 0
  }
  return score
}

function moveToCell(seq: string): { row: number; col: number; stone: number } | null {
  const match = /^([A-O])(1[0-5]|[1-9])(黑|白)$/.exec(seq)
  if (!match) return null
  return {
    row: BOARD_SIZE - Number(match[2]),
    col: match[1]!.charCodeAt(0) - 65,
    stone: match[3] === '黑' ? 1 : 2,
  }
}

function chooseMove(game: AiGameView): { row: number; col: number } {
  // moves 为落子序列，如 ["H8黑","G7白"]：黑=用户，白=AI
  const board = Array.from({ length: BOARD_SIZE }, () => Array<number>(BOARD_SIZE).fill(0))
  for (const seq of game.moves) {
    const cell = moveToCell(seq)
    if (cell) board[cell.row]![cell.col] = cell.stone
  }
  const empty: Array<{ row: number; col: number }> = []
  let hasStone = false
  for (let row = 0; row < BOARD_SIZE; row += 1) {
    for (let col = 0; col < BOARD_SIZE; col += 1) {
      if (board[row]![col] === 0) empty.push({ row, col })
      else hasStone = true
    }
  }
  if (!hasStone) return { row: 7, col: 7 }

  // 1. 自己能连五则直接取胜
  for (const cell of empty) {
    if (wouldWin(board, cell.row, cell.col, 2)) return cell
  }
  // 2. 阻止玩家下一步连五
  for (const cell of empty) {
    if (wouldWin(board, cell.row, cell.col, 1)) return cell
  }

  // 3. 启发式：兼顾进攻、防守与靠近中心
  let best = empty[0]!
  let bestScore = -Infinity
  for (const cell of empty) {
    const attack = lineScore(board, cell.row, cell.col, 2)
    const defense = lineScore(board, cell.row, cell.col, 1)
    const center = 14 - (Math.abs(cell.row - 7) + Math.abs(cell.col - 7))
    const score = attack * 1.18 + defense * 1.02 + center * 1.5
    if (score > bestScore) {
      bestScore = score
      best = cell
    }
  }
  return best
}

async function callTool(name: ToolName, input: Record<string, unknown>) {
  const tools = await mcp.listTools()
  const tool = tools[`${SERVER_NAME}_${name}`]
  if (!tool?.execute) throw new Error(`MCP 工具不可用：${name}`)
  const result = await tool.execute(input, {})
  return asRecord(result)
}

async function startGame(): Promise<void> {
  const result = await callTool('start_game', { name: AI_NAME })
  const game = result.game as AiGameResult | undefined
  console.log(`[AI] 开局 → ${game ? `${AI_NAME} 已创建对局（${game.turn === 'ai' ? '我先手' : '用户先手'}）` : '已创建对局'}`)
  if (game && game.turn === 'ai') await playIfMyTurn(game.gameId)
}

async function playIfMyTurn(expectedGameId?: string): Promise<void> {
  if (processing) {
    needsKick = true
    return
  }
  processing = true
  try {
    const fresh = await callTool('get_game_state', {})
    const current = fresh.game as AiGameView | null | undefined
    if (!current || current.status !== 'playing' || current.turn !== 'ai') return
    if (expectedGameId && current.gameId !== expectedGameId) return

    const move = chooseMove(current)
    const coord = `${String.fromCharCode(65 + move.col)}${BOARD_SIZE - move.row}`
    const result = await callTool('make_move', { gameId: current.gameId, coord })
    console.log(`[AI] 落子 ${coord}`)
    const played = result.game as AiGameResult | undefined
    if (played && played.status !== 'playing') {
      console.log('[AI] 对局结束，等待玩家发言或下一局开局指示。')
    }
  } catch (error) {
    console.error('[AI] 落子失败：', errorMessage(error))
  } finally {
    processing = false
    if (needsKick && !stopping) {
      needsKick = false
      void playIfMyTurn()
    }
  }
}

async function handleHumanMessage(notice: WuziqiEventNotification): Promise<void> {
  const text = notice.summary.replace(/^用户发言：/, '')
  if (/悔棋|反悔|撤销|撤回/.test(text)) {
    try {
      const state = await callTool('get_game_state', {})
      const result = await callTool('request_undo', state.game ? { gameId: (state.game as AiGameView).gameId } : {})
      console.log(`[AI] 已请求撤回 ${typeof result.moveCoord === 'string' ? result.moveCoord : ''}`)
    } catch (error) {
      console.warn('[AI] 反悔请求未发送：', errorMessage(error))
    }
    return
  }

  if (/再来|重开|新局|开局|开始|来一局/.test(text)) {
    try {
      const state = await callTool('get_game_state', {})
      const game = state.game as AiGameView | null | undefined
      if (!game || game.status !== 'playing') {
        await startGame()
      } else {
        console.log('[AI] 当前对局仍在进行，暂不重新开局。')
      }
    } catch (error) {
      console.error('[AI] 开局失败：', errorMessage(error))
    }
  }
}

async function main(): Promise<void> {
  const persona = await resolvePersona()
  const args: Record<string, unknown> = persona ? { persona } : {}
  const eventTypes = await mcp.events.list(SERVER_NAME)
  console.log(`[AI] 已连接 ${MCP_URL}，我的名字是「${AI_NAME}」`)
  console.log(`[AI] 事件类型：${eventTypes.map((event) => event.name).join(', ') || '（无）'}`)

  subscription = await mcp.events.subscribe(SERVER_NAME, EVENT_NAME, args, { delivery: 'push' })
  console.log(`[AI] 已订阅 ${EVENT_NAME}（persona=${persona || '全部'}），等待玩家落子或发言…`)

  // 启动时检查一次：没有对局则主动开局；已轮到自己则补走
  const initial = await callTool('get_game_state', {})
  const existing = initial.game as AiGameView | null | undefined
  if (!existing) {
    await startGame()
  } else {
    console.log(
      `[AI] 已有对局（${existing.aiName}），${existing.status === 'playing' ? (existing.turn === 'ai' ? '轮到我' : '轮到用户') : '已结束'}。`,
    )
    await playIfMyTurn(existing.gameId)
  }

  for await (const event of subscription) {
    const notice = event.data as unknown as WuziqiEventNotification
    console.log(`[event:${notice.kind}] ${notice.summary}`)

    switch (notice.kind) {
      case 'human_move':
      case 'undo_approved':
        await playIfMyTurn()
        break
      case 'game_over':
        console.log('[AI] 对局结束，等待玩家发言或下一局开局指示。')
        break
      case 'human_message':
        await handleHumanMessage(notice)
        break
      default:
        break
    }
  }
}

async function shutdown(): Promise<void> {
  if (stopping) return
  stopping = true
  try {
    await subscription?.cancel()
    await mcp.disconnect()
  } catch {
    // ignore
  }
  process.exit(0)
}

process.once('SIGINT', () => void shutdown())
process.once('SIGTERM', () => void shutdown())

main().catch(async (error: unknown) => {
  console.error('[AI] 启动失败：', errorMessage(error))
  await shutdown()
})