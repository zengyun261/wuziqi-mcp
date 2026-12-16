import { createTool } from '@mastra/core/tools'
import { MCPServer, defineEvent } from '@mastra/mcp'
import { z } from 'zod'
import {
  BOARD_SIZE,
  GAME_EVENT_NAME,
  GameError,
  GameService,
  eventNotificationSchema,
  eventSubscriptionSchema,
  parseCoord,
  toAiGame,
  toAiGameResult,
  type WuziqiNotification,
} from './game.ts'

export interface WuziqiMcpOptions {
  persona: string
  onNotification: (notification: WuziqiNotification) => void | Promise<void>
}

export function createWuziqiMcpServer({ persona, onNotification }: WuziqiMcpOptions) {
  const gameService = new GameService(persona)

  const requestSchema = z.object({
    gameId: z.string().optional().describe('对局 ID；省略时使用当前对局'),
  })

  const startGameInputSchema = z.object({
    name: z.string().describe('你的名字（AI 的名字，1-24 个字符），会显示在前端界面里'),
  })

  const moveInputSchema = z.object({
    gameId: z.string().optional().describe('对局 ID；省略时使用当前对局'),
    coord: z
      .string()
      .describe('落子坐标，如 "H8"；H8 是棋盘正中心。列 A-O 从左到右，行 15-1 从上到下（15 在最上面，1 在最下面）。'),
  })

  const getGameStateTool = createTool({
    id: 'get_game_state',
    description:
      '获取当前对局的精简状态，只为识别棋局和省 token 保留必要字段：' +
      'game.gameId、aiName、turn（"ai" 轮到你，"human" 轮到用户，结束为 null）、status（playing / human_won / ai_won / draw）、' +
      'boardRows（15 个字符串，从上到下对应行 15..1；"." 空，X 用户黑棋，O 你白棋）、' +
      'moves（按时间顺序的落子序列，例如 ["H8黑","G7白"]，黑=用户，白=你）、' +
      'lastMove（最后一步坐标，如 "H8"）、winLine（获胜连线坐标数组或 null）。' +
      '没有对局时返回 { game: null }，请调用 start_game 开局。' +
      '所有坐标统一用列字母+行号，如 "H8"（H8 是棋盘正中心）；列 A-O 从左到右，行 15-1 从上到下。',
    inputSchema: requestSchema,
    execute: async ({ gameId }) => {
      const game = gameService.getActiveGame()
      if (!game) {
        return { game: null }
      }
      if (gameId && gameId !== game.id) {
        throw new GameError('对局不存在或已更新，请省略 gameId 重新调用 get_game_state 获取最新对局。', 404)
      }
      return { game: toAiGame(game) }
    },
  })

  const startGameTool = createTool({
    id: 'start_game',
    description:
      '由你（AI）开局或重新开始一局 15×15 五子棋。name 是必填的你的名字，会显示在前端界面上。' +
      '你执白（O），用户执黑（X）；固定由你先手（执白先下）。旧对局与未处理的反悔请求会被清除。返回精简对局 { game }（turn 恒为 "ai"）：请立即调用 make_move 落子，空棋盘可先下中心 H8。',
    inputSchema: startGameInputSchema,
    execute: async ({ name }) => {
      const { game, notification } = gameService.createGame(name)
      await publish(notification, { emitEvent: false })
      return { game: toAiGameResult(game) }
    },
  })

  const makeMoveTool = createTool({
    id: 'make_move',
    description:
      '你以白棋（O）身份在当前对局落子。只有轮到你（game.turn 为 "ai"）时才能调用；' +
      '落子前检查清单（自己能否连五 → 对方能否连五 → 对方是否有活四 / 双三，优先堵双威胁）。' +
      'coord 是坐标字符串，如 "H8"（H8 是棋盘正中心）；列 A-O 从左到右，行 15-1 从上到下。' +
      '返回不含棋盘的极简结果 { game }（含最新 turn、status、lastMove，获胜时含 winLine），不发送 MCP 事件；需要查看完整棋盘请调用 get_game_state。',
    inputSchema: moveInputSchema,
    execute: async ({ gameId, coord }) => {
      const { row, col } = parseCoord(coord)
      const { game, notification } = gameService.playAi(gameId, row, col)
      await publish(notification, { emitEvent: false })
      return { game: toAiGameResult(game) }
    },
  })

  const requestUndoTool = createTool({
    id: 'request_undo',
    description:
      '请求撤回你的上一手棋。只有在最后一步是由你落子时才能调用。' +
      '返回 { status: "pending", moveCoord } 表示请求已发给用户（不发送 MCP 事件）；前端会弹窗让用户选择，' +
      '随后你会收到 undo_approved（已撤回并轮到你重新落子）或 undo_denied（用户拒绝）事件。',
    inputSchema: requestSchema,
    execute: async ({ gameId }) => {
      const { request, notification } = gameService.requestUndo(gameId)
      await publish(notification, { emitEvent: false })
      return { status: 'pending', moveCoord: request.moveCoord }
    },
  })

  const mcpServer = new MCPServer({
    id: 'wuziqi',
    name: '连珠五子棋',
    version: '1.1.0',
    description: '和用户（人类玩家）在 15×15 棋盘上下五子棋，AI 执白先手，用户执黑，使用 MCP 事件通知同步对局。',
    instructions: [
      '这是一个 15×15 五子棋对局服务（无禁手，横、竖、斜任意方向连成五子或以上即获胜）。',
      '通知和工具文本以你的视角书写：“你”指你（AI，执白 O），“用户”指人类玩家（执黑 X，在前端 UI 操作）。固定 AI（你）先手，执白先下，以 game.turn 为准。',
      '',
      `1. 订阅 MCP 事件 "${GAME_EVENT_NAME}"（订阅参数可留空；本服务进程只服务当前会话）。`,
      '   事件 data 格式：{ source, kind, persona, summary, payload: { items: [...] } }；items[0] 是通知文本（author 为「用户」或「系统」），有对局时 items[1]（author 为「系统」）携带当前棋局状态：text 是带行列标号的棋盘（X=用户黑棋，O=你白棋，.=空位），并带 turn、status、moveCount、lastMove、winLine、userMoves（用户黑棋落子坐标）、aiMoves（你白棋落子坐标）字段；human_message 通知例外，只含 items[0] 的发言文本，不带棋局数据，需要看棋盘时调用 get_game_state。未发 MCP 事件的开局/自己落子后需要看棋盘时也调用 get_game_state（可省略 gameId 操作当前对局）。',
      '2. 先调用 get_game_state；返回 { game: null } 时调用 start_game({ name: "你的名字" }) 开局，名字必填并会显示在前端。开局结果在返回值里（不含棋盘），不会发送 MCP 事件；开局固定你先手（game.turn 为 "ai"），请立即调用 make_move 落子（空棋盘可先下中心 H8）。',
      '3. MCP 事件只通知需要你反应的用户动作：human_move、human_message、undo_approved、undo_denied，以及用户落子直接获胜或平局时的 game_over。',
      '4. 收到 human_move 后直接看通知 payload.items 里的系统棋局条目（带行列标号的棋盘与 turn/lastMove 等字段）；若 turn 为 "ai"，据此选点并调用 make_move 落子，不必再调用 get_game_state（需要核对完整落子序列时可调用）。make_move 返回不含棋盘的结果（在返回值里），不会发送 MCP 事件，不要等待 ai_move 或自己落子产生的 game_over。',
      '5. 收到 game_over 后不要落子，等待用户发言或指示。',
      '6. 收到 human_message 是用户在前端的发言（summary 形如“用户发言：…”），通知里不带棋局数据，按发言内容回应或调整策略；需要棋盘时调用 get_game_state，用户说“再来一局”等时可调用 start_game 重新开局。',
      '7. 需要悔棋时调用 request_undo（只有最后一步是你落子时才允许）。返回值表示请求已发给用户，不会发送 MCP 事件；随后等待用户确认：',
      '   收到 undo_approved 表示已撤回到你上次落子前并轮到你，请 get_game_state 后重新落子；收到 undo_denied 则保持现状，不要重复请求。',
      '',
      '精简对局数据：get_game_state 同时返回 boardRows（15 行棋盘字符串，最上面是第 15 行，"." 空、X 用户黑棋、O 你白棋）和 moves（落子序列，如 ["H8黑","G7白"]，黑=用户，白=你）；lastMove 与 winLine 使用坐标字符串（列 A-O 从左到右，行 15-1 从上到下，如 H8 是棋盘正中心）。start_game / make_move 只返回无棋盘的极简结果。',
      '调用 make_move 时：coord 用坐标字符串，如 "H8"（H8 是棋盘正中心）；列 A-O 从左到右，行 15-1 从上到下。',
      '禁止编造落子结果，一切以工具返回和事件通知为准。',
    ].join('\n'),
    tools: {
      get_game_state: getGameStateTool,
      start_game: startGameTool,
      make_move: makeMoveTool,
      request_undo: requestUndoTool,
    },
    events: {
      [GAME_EVENT_NAME]: defineEvent({
        description:
          '五子棋极简事件通知，仅推送需要 AI 反应的用户动作（human_move、human_message、undo_approved、undo_denied、用户落子结束对局的 game_over）。' +
          'event.data 最外层为 source、kind、persona、summary、payload；payload.items[0] 是通知文本，有对局时 payload.items[1]（author=系统）含带行列标号的当前棋盘与 turn、status、moveCount、lastMove、winLine、userMoves、aiMoves 字段（以 AI 为“你”、人类为“用户”书写）；human_message 只含 payload.items[0] 的发言文本，不带棋局数据。',
        inputSchema: eventSubscriptionSchema,
        payloadSchema: eventNotificationSchema,
        // 每个服务进程只服务单个 persona 且只有一个活动对局，
        // 不做订阅参数过滤，避免客户端传入旧的 persona/gameId 时静默丢事件。
        match: () => true,
      }),
    },
    eventsOptions: {
      heartbeatIntervalMs: 15_000,
    },
  })

  async function publish(notification: WuziqiNotification, options: { emitEvent?: boolean } = {}): Promise<void> {
    const { emitEvent = true } = options
    // 通过 @mastra/mcp 的 MCP Events 扩展（SEP-3415）发送 notifications/events/event。
    // AI 自己工具调用产生的结果只同步给前端 SSE，不发 MCP 事件，结果直接放在工具返回值里。
    if (emitEvent) {
      await mcpServer.events.emit(GAME_EVENT_NAME, notification)
    }
    await onNotification(notification)
  }

  return {
    mcpServer,
    gameService,
    publish,
  }
}