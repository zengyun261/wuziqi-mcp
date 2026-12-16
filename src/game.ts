import { z } from 'zod'

export const BOARD_SIZE = 15
export const WIN_LENGTH = 5
export const GAME_EVENT_NAME = 'game.notification'
export const NOTIFICATION_SOURCE = 'wuziqi' as const
export const MAX_AI_NAME_LENGTH = 24
export const MAX_MESSAGE_LENGTH = 300
export const NOTIFICATION_KINDS = [
  'game_created',
  'human_move',
  'ai_move',
  'game_over',
  'human_message',
  'undo_requested',
  'undo_approved',
  'undo_denied',
] as const

export type NotificationKind = (typeof NOTIFICATION_KINDS)[number]
export type Player = 'human' | 'ai'
export type Cell = 0 | 1 | 2 // 0 空，1 人类黑棋，2 AI 白棋
export type GameStatus = 'playing' | 'human_won' | 'ai_won' | 'draw'

export const gameStateSchema = z.object({
  id: z.string(),
  persona: z.string(),
  aiName: z.string(),
  size: z.literal(BOARD_SIZE),
  boardRows: z.array(z.string()),
  turn: z.enum(['human', 'ai']).nullable(),
  status: z.enum(['playing', 'human_won', 'ai_won', 'draw']),
  winner: z.enum(['human', 'ai']).nullable(),
  winLine: z.array(z.string()).nullable(),
  moveCount: z.number().int().nonnegative(),
  moveHistory: z.array(z.string()),
})

export const undoViewSchema = z.object({
  requestId: z.string(),
  status: z.enum(['pending', 'approved', 'denied']),
  aiName: z.string(),
  moveCoord: z.string(),
})

/**
 * 通知内容条目：author 是来源（人类玩家为「用户」、棋局状态/结果为「系统」），text 是给 AI 看的文本。
 * 状态条目额外携带标量字段（MCP 客户端会把它们收进 item.extra 拼给模型看）：
 * 每个标量键都会直观看成 key=value；客户端限制单条最多 8 个额外键、字符串值 ≤2000 字符。
 */
export const payloadItemSchema = z.object({
  author: z.string().min(1),
  text: z.string().min(1),
  turn: z.enum(['human', 'ai']).optional(),
  status: z.enum(['playing', 'human_won', 'ai_won', 'draw']).optional(),
  moveCount: z.number().int().nonnegative().optional(),
  lastMove: z.string().min(1).optional(),
  winLine: z.string().min(1).optional(),
  userMoves: z.string().min(1).optional(),
  aiMoves: z.string().min(1).optional(),
})

export const eventPayloadSchema = z.object({
  items: z.array(payloadItemSchema),
})

/**
 * 通知对象（MCP 事件 data、前端 SSE 与 HTTP 接口统一使用）：
 * 最外层固定为 source、kind、persona、summary、payload。
 * payload.items 里每项含 author 与 text：第一项是本次通知文本，有对局时第二项（author=系统）
 * 携带当前棋局状态（可读棋盘文本 + turn/status/moveCount/lastMove/winLine/userMoves/aiMoves 标量字段）；
 * human_message 例外，只含第一项发言文本，不带棋局数据。
 * 完整历史仍可调用 get_game_state 或 GET /api/state 获取。
 */
export const notificationSchema = z.object({
  source: z.literal(NOTIFICATION_SOURCE),
  kind: z.enum(NOTIFICATION_KINDS),
  persona: z.string().min(1),
  summary: z.string().min(1),
  payload: eventPayloadSchema,
})

/** MCP 事件载荷与通知对象同形，保留别名便于事件定义引用。 */
export const eventNotificationSchema = notificationSchema

/**
 * 面向 AI 的精简对局视图：只为识别棋局和省 token 保留必要字段。
 * moves 为落子序列，如 ["H8黑","G7白"]（黑=用户，白=你/AI）；winLine/lastMove 直接用坐标。
 */
export const aiGameSchema = z.object({
  gameId: z.string(),
  aiName: z.string(),
  turn: z.enum(['human', 'ai']).nullable(),
  status: z.enum(['playing', 'human_won', 'ai_won', 'draw']),
  boardRows: z.array(z.string()),
  moves: z.array(z.string()),
  lastMove: z.string().nullable(),
  winLine: z.array(z.string()).nullable(),
})

/** start_game / make_move 使用的无棋盘精简结果，进一步节省 token；完整棋盘请调用 get_game_state。 */
export const aiGameResultSchema = z.object({
  gameId: z.string(),
  aiName: z.string(),
  turn: z.enum(['human', 'ai']).nullable(),
  status: z.enum(['playing', 'human_won', 'ai_won', 'draw']),
  lastMove: z.string().optional(),
  winLine: z.array(z.string()).optional(),
})

export type GameState = z.infer<typeof gameStateSchema>
export type AiGameView = z.infer<typeof aiGameSchema>
export type AiGameResult = z.infer<typeof aiGameResultSchema>
export type UndoView = z.infer<typeof undoViewSchema>
export type WuziqiNotification = z.infer<typeof notificationSchema>
export type WuziqiEventNotification = WuziqiNotification

export const eventSubscriptionSchema = z.object({
  persona: z.string().optional().describe('只看该 persona 的会话通知；省略则接收全部会话'),
  gameId: z.string().optional().describe('只看指定对局的通知；省略则接收该 persona 的全部对局'),
})

export type EventSubscriptionArgs = z.infer<typeof eventSubscriptionSchema>

export function toAiGame(game: GameState): AiGameView {
  return {
    gameId: game.id,
    aiName: game.aiName,
    turn: game.turn,
    status: game.status,
    boardRows: [...game.boardRows],
    moves: [...game.moveHistory],
    lastMove: lastCoordOf(game.moveHistory),
    winLine: game.winLine ? [...game.winLine] : null,
  }
}

export function toAiGameResult(game: GameState): AiGameResult {
  const result: AiGameResult = {
    gameId: game.id,
    aiName: game.aiName,
    turn: game.turn,
    status: game.status,
  }
  const lastCoord = lastCoordOf(game.moveHistory)
  if (lastCoord) result.lastMove = lastCoord
  if (game.winLine) result.winLine = [...game.winLine]
  return result
}


const STATUS_TEXT: Record<GameStatus, string> = {
  playing: '进行中',
  human_won: '用户获胜',
  ai_won: '你获胜',
  draw: '平局',
}

/**
 * 棋局状态条目：text 是带行号与列标的棋盘，模型可直接照着选点；
 * 额外标量字段给客户端收进 item.extra，作为机器可读的快捷字段（最多 7 个键：status/turn/moveCount/lastMove/winLine/userMoves/aiMoves，无值项省略）。
 */
export function gameStateItem(game: GameState): WuziqiNotification['payload']['items'][number] {
  const lastMove = lastCoordOf(game.moveHistory)
  const turnText =
    game.turn === 'ai' ? '轮到你（AI，白棋 O）落子' : game.turn === 'human' ? '轮到用户（黑棋 X）落子' : '对局已结束'
  const lines: string[] = []
  lines.push(`当前棋局状态：${STATUS_TEXT[game.status]}，${turnText}，共 ${game.moveCount} 手`)
  if (lastMove) lines.push(`最后一手：${lastMove}`)
  if (game.winLine) lines.push(`获胜连线：${game.winLine.join(',')}`)
  // lines.push('棋盘：')
  // lines.push(`     ${'ABCDEFGHIJKLMNO'.split('').join(' ')}`)
  // for (let row = 0; row < game.boardRows.length; row += 1) {
  //   const label = String(BOARD_SIZE - row).padStart(2)
  //   lines.push(`${label}   ${game.boardRows[row]!.split('').join(' ')}`)
  // }
  const item: WuziqiNotification['payload']['items'][number] = {
    author: '系统',
    text: lines.join('\n'),
    status: game.status,
    moveCount: game.moveCount,
  }
  if (game.turn) item.turn = game.turn
  if (lastMove) item.lastMove = lastMove
  if (game.winLine) item.winLine = game.winLine.join(',')
  const userMoves = game.moveHistory.filter((seq) => seq.endsWith('黑')).map((seq) => seq.slice(0, -1))
  const aiMoves = game.moveHistory.filter((seq) => seq.endsWith('白')).map((seq) => seq.slice(0, -1))
  if (userMoves.length) item.userMoves = userMoves.join(',')
  if (aiMoves.length) item.aiMoves = aiMoves.join(',')
  return item
}

export class GameError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'GameError'
  }
}

interface UndoRequest {
  id: string
  gameId: string
  persona: string
  aiName: string
  moveSeq: string
  status: 'pending' | 'approved' | 'denied'
}

const DIRECTIONS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [0, 1],
  [1, 1],
  [1, -1],
]

export function coordOf(row: number, col: number): string {
  return `${String.fromCharCode(65 + col)}${BOARD_SIZE - row}`
}

export function parseCoord(coord: string): { row: number; col: number } {
  if (typeof coord !== 'string') {
    throw new GameError('坐标必须是字符串，如 "H8"（H8 是棋盘正中心）。', 400)
  }
  const match = /^([A-Oa-o])(1[0-5]|[1-9])$/.exec(coord.trim())
  if (!match) {
    throw new GameError(`坐标格式错误：${coord}。请使用列字母+行号，如 "H8"（H8 是棋盘正中心）；列 A-O 从左到右，行 15-1 从上到下。`, 400)
  }
  const col = match[1]!.toUpperCase().charCodeAt(0) - 65
  const row = BOARD_SIZE - Number(match[2])
  return { row, col }
}

function coordsOf(points: Array<{ row: number; col: number }>): string[] {
  return points.map((point) => coordOf(point.row, point.col))
}

interface ParsedMoveSeq {
  coord: string
  row: number
  col: number
  player: Player
}

function parseMoveSeq(seq: string): ParsedMoveSeq {
  const mark = seq.slice(-1)
  const coord = seq.slice(0, -1)
  const { row, col } = parseCoord(coord)
  return { coord, row, col, player: mark === '白' ? 'ai' : 'human' }
}

function lastCoordOf(moves: string[]): string | null {
  const last = moves.at(-1)
  return last ? last.slice(0, -1) : null
}

function emptyBoard(): Cell[][] {
  return Array.from({ length: BOARD_SIZE }, () => Array<Cell>(BOARD_SIZE).fill(0))
}

function boardFromMoves(moves: string[]): Cell[][] {
  const board = emptyBoard()
  for (const seq of moves) {
    const move = parseMoveSeq(seq)
    board[move.row]![move.col] = move.player === 'human' ? 1 : 2
  }
  return board
}

function rowsOfBoard(board: Cell[][]): string[] {
  const symbols: Record<Cell, string> = { 0: '.', 1: 'X', 2: 'O' }
  return board.map((row) => row.map((cell) => symbols[cell]).join(''))
}

/** 从落子记录推导 15 行棋盘字符串（仅用于本地调试/测试，不随对局数据下发）。 */
export function boardRowsOf(game: Pick<GameState, 'moveHistory'>): string[] {
  return rowsOfBoard(boardFromMoves(game.moveHistory))
}

export function cellAt(game: Pick<GameState, 'moveHistory'>, row: number, col: number): Cell {
  return boardFromMoves(game.moveHistory)[row]?.[col] ?? 0
}

export function findWinLine(board: Cell[][], row: number, col: number, stone: Cell): Array<{ row: number; col: number }> | null {
  for (const [dr, dc] of DIRECTIONS) {
    const line: Array<{ row: number; col: number }> = [{ row, col }]

    for (const sign of [-1, 1] as const) {
      let r = row + dr * sign
      let c = col + dc * sign
      while (r >= 0 && r < BOARD_SIZE && c >= 0 && c < BOARD_SIZE && board[r]![c] === stone) {
        if (sign === -1) line.unshift({ row: r, col: c })
        else line.push({ row: r, col: c })
        r += dr * sign
        c += dc * sign
      }
    }

    if (line.length >= WIN_LENGTH) return line
  }
  return null
}

function assertPosition(row: number, col: number): void {
  if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row >= BOARD_SIZE || col < 0 || col >= BOARD_SIZE) {
    throw new GameError(`坐标超出棋盘：row=${row}, col=${col}。row 与 col 都必须是 0-${BOARD_SIZE - 1} 的整数。`, 400)
  }
}

function normalizeAiName(aiName: string): string {
  if (typeof aiName !== 'string') {
    throw new GameError('AI 名字必须是字符串。', 400)
  }
  const name = aiName.trim()
  if (!name) {
    throw new GameError('AI 名字不能为空。', 400)
  }
  if (name.length > MAX_AI_NAME_LENGTH) {
    throw new GameError(`AI 名字不能超过 ${MAX_AI_NAME_LENGTH} 个字符。`, 400)
  }
  return name
}

function normalizeMessage(text: string): string {
  if (typeof text !== 'string') {
    throw new GameError('发言内容必须是字符串。', 400)
  }
  const clean = text.trim()
  if (!clean) {
    throw new GameError('发言内容不能为空。', 400)
  }
  if (clean.length > MAX_MESSAGE_LENGTH) {
    throw new GameError(`发言内容不能超过 ${MAX_MESSAGE_LENGTH} 个字符。`, 400)
  }
  return clean
}

export class GameService {
  private games = new Map<string, GameState>()
  private activeGameId: string | null = null
  private pendingUndo: UndoRequest | null = null

  constructor(readonly persona: string) {}

  getActiveGame(): GameState | null {
    const game = this.activeGame()
    return game ? structuredClone(game) : null
  }

  getPendingUndo(): UndoView | null {
    if (!this.pendingUndo) return null
    return this.undoView(this.pendingUndo)
  }

  createGame(aiName: string, firstPlayer?: 'human' | 'ai'): { game: GameState; notification: WuziqiNotification } {
    const name = normalizeAiName(aiName)
    const first = firstPlayer ?? 'ai'
    const game: GameState = {
      id: crypto.randomUUID(),
      persona: this.persona,
      aiName: name,
      size: BOARD_SIZE,
      boardRows: rowsOfBoard(emptyBoard()),
      turn: first,
      status: 'playing',
      winner: null,
      winLine: null,
      moveCount: 0,
      moveHistory: [],
    }

    this.games.set(game.id, game)
    this.activeGameId = game.id
    this.pendingUndo = null
    // 只保留当前对局，避免长时间运行时无限累积
    for (const id of this.games.keys()) {
      if (id !== game.id) this.games.delete(id)
    }

    const summary =
      first === 'ai'
        ? `新对局开始：你先手（白棋 O），用户后手（黑棋 X）。空棋盘，请立即调用 make_move 落子（例如中心 H8）。`
        : `新对局开始：用户执黑先手，你执白后手。`
    return { game: structuredClone(game), notification: this.createNotification(game, 'game_created', summary) }
  }

  playHuman(gameId: string | undefined, row: number, col: number): { game: GameState; notification: WuziqiNotification } {
    const game = this.requireActiveGame(gameId)
    assertPosition(row, col)

    if (this.pendingUndo) {
      throw new GameError('反悔请求正在等待确认，请先处理弹窗。', 409)
    }
    if (game.status !== 'playing') {
      throw new GameError('对局已经结束，请等待 AI 调用 start_game 开始新对局。', 409)
    }
    if (game.turn !== 'human') {
      throw new GameError('现在不是用户的回合，请等待 AI 落子。', 409)
    }
    if (cellAt(game, row, col) !== 0) {
      throw new GameError(`位置 ${coordOf(row, col)} 已经有棋子了。`, 409)
    }

    const move = this.placeStone(game, 'human', row, col)
    const winLine = findWinLine(boardFromMoves(game.moveHistory), row, col, 1)

    if (winLine) {
      game.status = 'human_won'
      game.winner = 'human'
      game.winLine = coordsOf(winLine)
      game.turn = null
      const summary = `用户在 ${move.coord} 落子，五子连珠，用户获胜。`
      return { game: structuredClone(game), notification: this.createNotification(game, 'game_over', summary) }
    }

    if (game.moveHistory.length === BOARD_SIZE * BOARD_SIZE) {
      game.status = 'draw'
      game.turn = null
      const summary = `用户在 ${move.coord} 落子，棋盘已满，平局。`
      return { game: structuredClone(game), notification: this.createNotification(game, 'game_over', summary) }
    }

    game.turn = 'ai'
    const summary = `用户在 ${move.coord} 落子，轮到你落子。`
    return { game: structuredClone(game), notification: this.createNotification(game, 'human_move', summary) }
  }

  playAi(gameId: string | undefined, row: number, col: number): { game: GameState; notification: WuziqiNotification } {
    const game = this.requireActiveGame(gameId)
    assertPosition(row, col)

    if (this.pendingUndo) {
      throw new GameError('反悔请求正在等待用户确认。', 409)
    }
    if (game.status !== 'playing') {
      throw new GameError('对局已经结束，请调用 start_game 开始新对局。', 409)
    }
    if (game.turn !== 'ai') {
      throw new GameError('现在不是你的回合，请等待用户落子后再调用 make_move。', 409)
    }
    if (cellAt(game, row, col) !== 0) {
      throw new GameError(`位置 ${coordOf(row, col)} 已经有棋子了，请选择空位。`, 409)
    }

    const move = this.placeStone(game, 'ai', row, col)
    const winLine = findWinLine(boardFromMoves(game.moveHistory), row, col, 2)

    if (winLine) {
      game.status = 'ai_won'
      game.winner = 'ai'
      game.winLine = coordsOf(winLine)
      game.turn = null
      const summary = `你在 ${move.coord} 落子，五子连珠，你获胜。`
      return { game: structuredClone(game), notification: this.createNotification(game, 'game_over', summary) }
    }

    if (game.moveHistory.length === BOARD_SIZE * BOARD_SIZE) {
      game.status = 'draw'
      game.turn = null
      const summary = `你在 ${move.coord} 落子，棋盘已满，平局。`
      return { game: structuredClone(game), notification: this.createNotification(game, 'game_over', summary) }
    }

    game.turn = 'human'
    const summary = `你在 ${move.coord} 落子，轮到用户。`
    return { game: structuredClone(game), notification: this.createNotification(game, 'ai_move', summary) }
  }

  sendMessage(text: string): { message: string; notification: WuziqiNotification } {
    const clean = normalizeMessage(text)
    const summary = `用户发言：${clean}`
    return {
      message: clean,
      // human_message 只传发言文本，不附带棋局数据；需要棋盘时由 AI 调用 get_game_state。
      notification: this.createNotification(null, 'human_message', summary),
    }
  }

  requestUndo(gameId?: string): { request: UndoView; notification: WuziqiNotification } {
    if (this.pendingUndo) {
      throw new GameError('已有待处理的反悔请求，请等待用户确认。', 409)
    }
    const game = this.requireActiveGame(gameId)
    const last = game.moveHistory.at(-1)
    if (!last || !last.endsWith('白')) {
      throw new GameError('只能撤回你（AI）的上一手；当前最后一步不是你落子，无法反悔。', 409)
    }

    const request: UndoRequest = {
      id: crypto.randomUUID(),
      gameId: game.id,
      persona: this.persona,
      aiName: game.aiName,
      moveSeq: last,
      status: 'pending',
    }
    this.pendingUndo = request
    const summary = `你请求撤回 ${last.slice(0, -1)} 的落子，等待用户确认。`
    return {
      request: this.undoView(request),
      notification: this.createNotification(game, 'undo_requested', summary),
    }
  }

  respondUndo(requestId: string, approve: boolean): { approved: boolean; game: GameState; notification: WuziqiNotification } {
    const request = this.pendingUndo
    if (!request || request.id !== requestId) {
      throw new GameError('反悔请求不存在或已处理。', 409)
    }
    const game = this.requireActiveGame(request.gameId)

    if (!approve) {
      request.status = 'denied'
      this.pendingUndo = null
      const summary = `用户拒绝了你的反悔请求。`
      return {
        approved: false,
        game: structuredClone(game),
        notification: this.createNotification(game, 'undo_denied', summary),
      }
    }

    const last = game.moveHistory.at(-1)
    if (!last || !last.endsWith('白') || last !== request.moveSeq) {
      this.pendingUndo = null
      throw new GameError('棋局已发生变化，无法撤回上一手。', 409)
    }

    // 撤回 AI 的最后一手，恢复棋盘与回合到该手之前
    const { row, col } = parseCoord(last.slice(0, -1))
    const rowChars = [...game.boardRows[row]!]
    rowChars[col] = '.'
    game.boardRows[row] = rowChars.join('')
    game.moveHistory.pop()
    game.moveCount = game.moveHistory.length
    game.status = 'playing'
    game.winner = null
    game.winLine = null
    game.turn = 'ai'

    request.status = 'approved'
    this.pendingUndo = null
    const summary = `用户同意反悔，已撤回你在 ${request.moveSeq.slice(0, -1)} 的落子，轮到你重新落子。`
    return {
      approved: true,
      game: structuredClone(game),
      notification: this.createNotification(game, 'undo_approved', summary),
    }
  }

  private undoView(request: UndoRequest): UndoView {
    return {
      requestId: request.id,
      status: request.status,
      aiName: request.aiName,
      moveCoord: request.moveSeq.slice(0, -1),
    }
  }

  private activeGame(): GameState | null {
    if (!this.activeGameId) return null
    return this.games.get(this.activeGameId) ?? null
  }

  private requireActiveGame(gameId?: string): GameState {
    const game = this.activeGame()
    if (!game) {
      throw new GameError('当前还没有对局，请等待 AI 调用 start_game 开局。', 404)
    }
    if (gameId && gameId !== game.id) {
      throw new GameError('对局不存在或已更新，请调用 get_game_state 获取最新的 gameId。', 404)
    }
    return game
  }

  private placeStone(game: GameState, player: Player, row: number, col: number): { coord: string; seq: string } {
    const coord = coordOf(row, col)
    const seq = `${coord}${player === 'human' ? '黑' : '白'}`
    const rowChars = [...game.boardRows[row]!]
    rowChars[col] = player === 'human' ? 'X' : 'O'
    game.boardRows[row] = rowChars.join('')
    game.moveHistory.push(seq)
    game.moveCount = game.moveHistory.length
    return { coord, seq }
  }

  private createNotification(
    game: GameState | null,
    kind: NotificationKind,
    summary: string,
  ): WuziqiNotification {
    const author = kind === 'game_over' || kind === 'game_created' ? '系统' : '用户'
    const items: WuziqiNotification['payload']['items'] = [{ author, text: summary }]
    if (game) items.push(gameStateItem(game))
    return {
      source: NOTIFICATION_SOURCE,
      kind,
      persona: this.persona,
      summary,
      payload: { items },
    }
  }
}