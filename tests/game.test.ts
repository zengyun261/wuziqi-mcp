import { describe, expect, test } from 'bun:test'
import { BOARD_SIZE, GameError, GameService, boardRowsOf, coordOf, findWinLine, parseCoord, toAiGame, toAiGameResult, type Cell } from '../src/game.ts'

function expectGameError(fn: () => unknown, status: number, message?: string): void {
  try {
    fn()
  } catch (error) {
    expect(error).toBeInstanceOf(GameError)
    expect((error as GameError).status).toBe(status)
    if (message) expect((error as GameError).message).toContain(message)
    return
  }
  throw new Error('Expected GameError to be thrown')
}

describe('GameService', () => {
  test('starts a game with an AI name and exposes a slim MCP event payload', () => {
    const service = new GameService('session-a')
    const { game, notification } = service.createGame('  小弈  ', 'human')

    expect(game.persona).toBe('session-a')
    expect(game.aiName).toBe('小弈')
    expect(game.status).toBe('playing')
    expect(game.turn).toBe('human')
    expect(game.size).toBe(15)
    expect(boardRowsOf(game)).toHaveLength(15)
    expect(game.moveCount).toBe(0)
    expect(notification.source).toBe('wuziqi')
    expect(notification.kind).toBe('game_created')
    expect(notification.persona).toBe('session-a')
    expect(notification.summary).toContain('用户执黑先手')
    expect(notification.summary).toContain('你执白后手')

    expect(Object.keys(notification)).toEqual(['source', 'kind', 'persona', 'summary', 'payload'])
    expect(notification.source).toBe('wuziqi')
    expect(notification.persona).toBe('session-a')
    expect(notification.kind).toBe('game_created')
    expect(notification.payload.items).toHaveLength(2)
    expect(notification.payload.items[0]).toEqual({ author: '系统', text: notification.summary })
    const stateItem = notification.payload.items[1]!
    expect(stateItem.author).toBe('系统')
    expect(stateItem.turn).toBe('human')
    expect(stateItem.status).toBe('playing')
    expect(stateItem.moveCount).toBe(0)
    expect(stateItem.userMoves).toBeUndefined()
    expect(stateItem.aiMoves).toBeUndefined()
    expect(stateItem.text).toContain('棋盘')
    expect(stateItem.text).toContain('15   . . . . . . . . . . . . . . .')
    expect(stateItem.text).toContain(' 1   . . . . . . . . . . . . . . .')
    expect('game' in notification).toBe(false)
    expect('gameId' in notification).toBe(false)
    expect('undo' in notification).toBe(false)

    expectGameError(() => service.createGame('   '), 400, '名字')
    expectGameError(() => service.createGame('a'.repeat(25)), 400, '24')
  })

  test('randomly assigns first turn and supports AI opening', () => {
    const service = new GameService('p')
    const aiFirst = service.createGame('小弈', 'ai')
    expect(aiFirst.game.turn).toBe('ai')
    expect(aiFirst.notification.summary).toContain('你先手')
    expectGameError(() => service.playHuman(undefined, 7, 7), 409, '不是用户的回合')

    const aiMove = service.playAi(undefined, 7, 7)
    expect(aiMove.game.turn).toBe('human')
    expect(aiMove.notification.kind).toBe('ai_move')
    expect(aiMove.notification.summary).toContain('你在 H8 落子')
    expect(aiMove.notification.summary).toContain('轮到用户')
    expect(service.playHuman(undefined, 7, 8).notification.kind).toBe('human_move')

    // 默认固定 AI 先手
    for (let i = 0; i < 10; i += 1) {
      const { game } = service.createGame('小弈')
      expect(game.turn).toBe('ai')
    }
  })

  test('enforces turns and occupancy', () => {
    const service = new GameService('p')
    const { game } = service.createGame('小弈', 'human')

    expectGameError(() => service.playAi(undefined, 7, 7), 409, '不是你的回合')
    const human = service.playHuman(game.id, 7, 7)
    expect(human.game.turn).toBe('ai')
    expect(human.notification.kind).toBe('human_move')
    expect(human.notification.summary).toContain('用户在 H8 落子')
    expect(human.notification.summary).toContain('轮到你落子')
    const humanState = human.notification.payload.items[1]!
    expect(humanState.turn).toBe('ai')
    expect(humanState.lastMove).toBe('H8')
    expect(humanState.userMoves).toBe('H8')
    expect(humanState.aiMoves).toBeUndefined()
    expect(humanState.text).toContain('8   . . . . . . . X . . . . . . .')

    expectGameError(() => service.playHuman(undefined, 7, 8), 409, '不是用户的回合')
    expectGameError(() => service.playAi(undefined, 7, 7), 409, '已经有棋子')
    expectGameError(() => service.playAi(undefined, -1, 0), 400)
    expectGameError(() => service.playAi(undefined, 15, 0), 400)
    expectGameError(() => service.playAi(game.id, 1.5, 0), 400)

    const ai = service.playAi(undefined, 7, 8)
    expect(ai.game.turn).toBe('human')
    expect(ai.game.moveHistory).toEqual(['H8黑', 'I8白'])
    expect(ai.notification.kind).toBe('ai_move')
    expect(ai.notification.source).toBe('wuziqi')
    expect(ai.notification.summary).toContain('你在 I8 落子')
    expect(ai.notification.summary).toContain('轮到用户')
  })

  test('rejects stale game ids', () => {
    const service = new GameService('p')
    const first = service.createGame('小弈', 'human').game
    expectGameError(() => service.playHuman('missing-game', 7, 7), 404, 'gameId')
    const second = service.createGame('Alpha', 'human').game
    expect(second.id).not.toBe(first.id)
    expect(second.aiName).toBe('Alpha')
    expectGameError(() => service.playHuman(first.id, 7, 7), 404, 'gameId')
    expect(service.getActiveGame()?.id).toBe(second.id)
  })

  test('sends player messages before and during a game', () => {
    const service = new GameService('p')
    const before = service.sendMessage('  你好，开始吧  ')
    expect(before.message).toBe('你好，开始吧')
    expect(before.notification.kind).toBe('human_message')
    expect(before.notification.summary).toBe('用户发言：你好，开始吧')
    expect(before.notification.payload.items).toEqual([{ author: '用户', text: '用户发言：你好，开始吧' }])
    expect(Object.keys(before.notification)).toEqual(['source', 'kind', 'persona', 'summary', 'payload'])

    const { game } = service.createGame('小弈', 'human')
    const during = service.sendMessage('再来一局')
    expect(during.notification.kind).toBe('human_message')
    expect(during.notification.payload.items).toEqual([{ author: '用户', text: '用户发言：再来一局' }])
    expect(service.getActiveGame()?.id).toBe(game.id)

    expectGameError(() => service.sendMessage('   '), 400, '不能为空')
    expectGameError(() => service.sendMessage('字'.repeat(301)), 400, '300')
  })

  test('undo only reverts the last AI move after the player approves', () => {
    const service = new GameService('p')
    expectGameError(() => service.requestUndo(), 404, '还没有对局')
    const { game } = service.createGame('小弈', 'human')

    // 还没有 AI 落子，不能反悔
    expectGameError(() => service.requestUndo(), 409, '最后一步不是你')
    service.playHuman(game.id, 7, 7)
    // 最后一手是玩家，也不能撤回
    expectGameError(() => service.requestUndo(), 409, '最后一步不是你')
    service.playAi(game.id, 7, 8)

    const firstRequest = service.requestUndo()
    expect(firstRequest.request.status).toBe('pending')
    expect(firstRequest.request.aiName).toBe('小弈')
    expect(firstRequest.request.moveCoord).toBe('I8')
    expect(firstRequest.notification.kind).toBe('undo_requested')
    expect(firstRequest.notification.payload.items[0]).toEqual({ author: '用户', text: firstRequest.notification.summary })
    expect(service.getPendingUndo()).toEqual(firstRequest.request)

    expectGameError(() => service.requestUndo(), 409, '已有待处理')
    expectGameError(() => service.playHuman(game.id, 7, 9), 409, '反悔请求')
    expectGameError(() => service.playAi(game.id, 7, 9), 409, '反悔请求')
    expectGameError(() => service.respondUndo('wrong-request', true), 409, '不存在')

    // 拒绝：棋盘保持原样
    const denied = service.respondUndo(firstRequest.request.requestId, false)
    expect(denied.approved).toBe(false)
    expect(denied.notification.kind).toBe('undo_denied')
    expect(denied.game.moveCount).toBe(2)
    expect(denied.game.turn).toBe('human')
    expect(boardRowsOf(denied.game)[7]![8]).toBe('O')
    expect(service.getPendingUndo()).toBeNull()

    // 同意：回到 AI 落子之前，轮到 AI 重新落子
    const secondRequest = service.requestUndo()
    const approved = service.respondUndo(secondRequest.request.requestId, true)
    expect(approved.approved).toBe(true)
    expect(approved.notification.kind).toBe('undo_approved')
    expect(approved.game.status).toBe('playing')
    expect(approved.game.turn).toBe('ai')
    expect(approved.game.moveCount).toBe(1)
    expect(boardRowsOf(approved.game)[7]![8]).toBe('.')
    expect(boardRowsOf(approved.game)[7]![7]).toBe('X')
    expect(approved.game.moveHistory.at(-1)).toBe('H8黑')
    expect(service.getPendingUndo()).toBeNull()

    // AI 可以在新的位置重新落子
    const again = service.playAi(game.id, 6, 8)
    expect(again.game.moveCount).toBe(2)
    expect(again.game.turn).toBe('human')
  })

  test('undoing a winning AI move restores a playable game', () => {
    const service = new GameService('p')
    const { game } = service.createGame('小弈', 'human')
    const humanNoise: Array<[number, number]> = [
      [0, 0],
      [0, 1],
      [0, 2],
      [14, 0],
      [14, 1],
    ]
    const aiDiagonal: Array<[number, number]> = [
      [7, 8],
      [6, 9],
      [5, 10],
      [4, 11],
      [3, 12],
    ]

    for (let i = 0; i < aiDiagonal.length; i += 1) {
      service.playHuman(game.id, humanNoise[i]![0], humanNoise[i]![1])
      service.playAi(game.id, aiDiagonal[i]![0], aiDiagonal[i]![1])
    }
    expect(service.getActiveGame()?.status).toBe('ai_won')

    const request = service.requestUndo()
    expect(request.request.moveCoord).toBe('M12')
    const approved = service.respondUndo(request.request.requestId, true)
    expect(approved.game.status).toBe('playing')
    expect(approved.game.winner).toBeNull()
    expect(approved.game.winLine).toBeNull()
    expect(approved.game.turn).toBe('ai')
    expect(approved.game.moveCount).toBe(9)
    expect(boardRowsOf(approved.game)[3]![12]).toBe('.')
    expect(approved.game.moveHistory.at(-1)?.endsWith('黑')).toBe(true)
  })

  test('starting a new game cancels a pending undo request', () => {
    const service = new GameService('p')
    const { game } = service.createGame('小弈', 'human')
    service.playHuman(game.id, 7, 7)
    service.playAi(game.id, 7, 8)
    const pending = service.requestUndo()
    const next = service.createGame('Beta', 'human')

    expect(next.game.aiName).toBe('Beta')
    expect(service.getPendingUndo()).toBeNull()
    expectGameError(() => service.respondUndo(pending.request.requestId, true), 409, '不存在')
  })

  test('detects horizontal, vertical and diagonal wins', () => {
    const service = new GameService('p')
    const { game } = service.createGame('小弈', 'human')

    // 人类横向连五：H8 I8 J8 K8 L8
    const humanMoves: Array<[number, number]> = [
      [7, 7],
      [7, 8],
      [7, 9],
      [7, 10],
      [7, 11],
    ]
    const aiMoves: Array<[number, number]> = [
      [0, 0],
      [0, 1],
      [0, 2],
      [0, 3],
    ]

    let lastResult: ReturnType<GameService['playHuman']> | undefined
    for (let i = 0; i < humanMoves.length; i += 1) {
      lastResult = service.playHuman(game.id, humanMoves[i]![0], humanMoves[i]![1])
      if (i < aiMoves.length) service.playAi(game.id, aiMoves[i]![0], aiMoves[i]![1])
    }

    expect(lastResult?.game.status).toBe('human_won')
    expect(lastResult?.game.winner).toBe('human')
    expect(lastResult?.game.turn).toBeNull()
    expect(lastResult?.game.winLine).toHaveLength(5)
    expect(lastResult?.notification.kind).toBe('game_over')
    expect(lastResult?.notification.summary).toContain('用户获胜')
    expect(lastResult?.notification.payload.items[0]?.author).toBe('系统')
    const winState = lastResult!.notification.payload.items[1]!
    expect(winState.status).toBe('human_won')
    expect(winState.winLine).toBe('H8,I8,J8,K8,L8')
    expect(winState.turn).toBeUndefined()

    expectGameError(() => service.playHuman(game.id, 5, 5), 409, '已经结束')
  })

  test('AI can win and in-memory snapshots are isolated', () => {
    const service = new GameService('p')
    const { game } = service.createGame('小弈', 'human')
    const snapshot = service.getActiveGame()!

    // 人类走无关位置，AI 斜向连五：I8 J7 K6 L5 M4
    const aiDiagonal: Array<[number, number]> = [
      [7, 8],
      [6, 9],
      [5, 10],
      [4, 11],
      [3, 12],
    ]
    const humanNoise: Array<[number, number]> = [
      [0, 0],
      [0, 1],
      [0, 2],
      [14, 0],
      [14, 1],
    ]

    let lastResult: ReturnType<GameService['playAi']> | undefined
    for (let i = 0; i < aiDiagonal.length; i += 1) {
      service.playHuman(game.id, humanNoise[i]![0], humanNoise[i]![1])
      lastResult = service.playAi(game.id, aiDiagonal[i]![0], aiDiagonal[i]![1])
    }

    expect(lastResult?.game.status).toBe('ai_won')
    expect(lastResult?.game.winner).toBe('ai')
    expect(lastResult?.game.winLine).toHaveLength(5)
    expect(lastResult?.notification.kind).toBe('game_over')
    expect(lastResult?.notification.summary).toContain('你获胜')
    expect(lastResult?.notification.payload.items[0]?.author).toBe('系统')

    // 之前获取的快照不应被后续落子修改
    expect(snapshot.moveCount).toBe(0)
    expect(boardRowsOf(snapshot)[0]![0]).toBe('.')
    // 对局快照不再携带重复的数值棋盘与任何时间戳
    expect('board' in snapshot).toBe(false)
    expect('boardRows' in snapshot).toBe(true)
    expect(snapshot.boardRows).toHaveLength(15)
    expect('lastMove' in snapshot).toBe(false)
    expect('createdAt' in snapshot).toBe(false)
    expect('updatedAt' in snapshot).toBe(false)
    expect('at' in snapshot).toBe(false)
    expect('at' in (lastResult!.notification as Record<string, unknown>)).toBe(false)
    expect(Object.keys(lastResult!.notification).sort()).toEqual(['kind', 'payload', 'persona', 'source', 'summary'])
    expect(typeof lastResult!.game.moveHistory[0]).toBe('string')
    expect('lastMove' in lastResult!.game).toBe(false)
  })

  test('builds a compact AI-facing game view', () => {
    const service = new GameService('p')
    const { game } = service.createGame('小弈', 'human')
    service.playHuman(game.id, 7, 7)
    service.playAi(game.id, 7, 8)
    const view = toAiGame(service.getActiveGame()!)

    expect(view.gameId).toBe(game.id)
    expect(view.aiName).toBe('小弈')
    expect(view.turn).toBe('human')
    expect(view.status).toBe('playing')
    expect(view.moves).toEqual(['H8黑', 'I8白'])
    expect(view.boardRows[7]![7]).toBe('X')
    expect(view.boardRows[7]![8]).toBe('O')
    expect('board' in view).toBe(false)
    expect(view.lastMove).toBe('I8')
    expect(view.winLine).toBeNull()
    expect(Object.keys(view).sort()).toEqual(['aiName', 'boardRows', 'gameId', 'lastMove', 'moves', 'status', 'turn', 'winLine'])

    const result = toAiGameResult(service.getActiveGame()!)
    expect('board' in result).toBe(false)
    expect(result).toEqual({ gameId: game.id, aiName: '小弈', turn: 'human', status: 'playing', lastMove: 'I8' })
  })


  test('parses coordinate strings such as H8 (center)', () => {
    expect(parseCoord('H8')).toEqual({ row: 7, col: 7 })
    expect(coordOf(7, 7)).toBe('H8')
    expect(parseCoord('A15')).toEqual({ row: 0, col: 0 })
    expect(parseCoord('O1')).toEqual({ row: 14, col: 14 })
    expect(parseCoord('h8')).toEqual({ row: 7, col: 7 })
    expectGameError(() => parseCoord('Z9'), 400, 'H8')
    expectGameError(() => parseCoord('H16'), 400, 'H8')
  })

  test('findWinLine handles overlines', () => {
    const board = Array.from({ length: BOARD_SIZE }, () => Array<number>(BOARD_SIZE).fill(0)) as Cell[][]
    for (let col = 3; col <= 8; col += 1) board[5]![col] = 1
    const line = findWinLine(board, 5, 5, 1)
    expect(line).not.toBeNull()
    expect(line!.length).toBe(6)
  })
})