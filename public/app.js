const BOARD_SIZE = 15
const LETTERS = 'ABCDEFGHIJKLMNO'
const STAR_POINTS = [
  [3, 3],
  [3, 11],
  [7, 7],
  [11, 3],
  [11, 11],
]
const MAX_NOTICES = 30
const MAX_SPEECH_LENGTH = 300
const AI_ANIM = {
  travelMs: 560,
  clickMs: 130,
  dropDelayMs: 50,
  dropMs: 270,
  settleMs: 150,
  returnMs: 380,
}
const HUMAN_STONE_MS = 190

const $ = (id) => document.getElementById(id)

const els = {
  canvas: $('board'),
  cursorLayer: $('cursorLayer'),
  personaLabel: $('personaLabel'),
  sseDot: $('sseDot'),
  sseState: $('sseState'),
  statusBadge: $('statusBadge'),
  humanCard: $('humanCard'),
  aiCard: $('aiCard'),
  humanTurnFlag: $('humanTurnFlag'),
  aiTurnFlag: $('aiTurnFlag'),
  aiNameLabel: $('aiNameLabel'),
  statusText: $('statusText'),
  thinkingPill: $('thinkingPill'),
  thinkingLabel: $('thinkingLabel'),
  overlay: $('overlay'),
  startCard: $('startCard'),
  resultBanner: $('resultBanner'),
  resultSeal: $('resultSeal'),
  resultKicker: $('resultKicker'),
  resultTitle: $('resultTitle'),
  resultMeta: $('resultMeta'),
  resultWait: $('resultWait'),
  noticeList: $('noticeList'),
  noticeEmpty: $('noticeEmpty'),
  noticeCount: $('noticeCount'),
  moveCounter: $('moveCounter'),
  moveList: $('moveList'),
  moveEmpty: $('moveEmpty'),
  mcpUrl: $('mcpUrl'),
  copyMcpBtn: $('copyMcpBtn'),
  protocolPill: $('protocolPill'),
  speakBtn: $('speakBtn'),
  speechModal: $('speechModal'),
  speechCard: $('speechCard'),
  speechSub: $('speechSub'),
  speechInput: $('speechInput'),
  speechCount: $('speechCount'),
  speechSendBtn: $('speechSendBtn'),
  speechCancelBtn: $('speechCancelBtn'),
  speechCloseBtn: $('speechCloseBtn'),
  undoModal: $('undoModal'),
  undoCard: $('undoCard'),
  undoAiName: $('undoAiName'),
  undoAiNameDesc: $('undoAiNameDesc'),
  undoMoveCoord: $('undoMoveCoord'),
  undoApproveBtn: $('undoApproveBtn'),
  undoDenyBtn: $('undoDenyBtn'),
  toast: $('toast'),
}

const tabs = Array.from(document.querySelectorAll('.panel-tab'))
const tabPanels = Array.from(document.querySelectorAll('.tab-panel'))

const state = {
  config: null,
  game: null,
  pendingMove: false,
  undoRequest: null,
  undoBusy: false,
  speechBusy: false,
  connected: false,
  hover: null,
  metrics: null,
  animFrame: 0,
  winPulse: 0.5,
  aiAnim: null,
  recentStone: null,
  sse: null,
  activeTab: 'events',
}

const ctx = els.canvas.getContext('2d')
const cursorCtx = els.cursorLayer?.getContext('2d') ?? null
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches

/* ── Helpers ───────────────────────────────────────────── */

function coordOf(row, col) {
  return `${LETTERS[col]}${BOARD_SIZE - row}`
}

function parseCoord(coord) {
  const match = /^([A-O])(1[0-5]|[1-9])$/.exec(String(coord ?? '').trim().toUpperCase())
  if (!match) return null
  return { row: BOARD_SIZE - Number(match[2]), col: match[1].charCodeAt(0) - 65 }
}

function parseMoveSeq(seq) {
  const text = String(seq ?? '').trim()
  const cell = parseCoord(text.slice(0, -1))
  if (!cell || !/[黑白]$/.test(text)) return null
  return {
    coord: text.slice(0, -1),
    row: cell.row,
    col: cell.col,
    player: text.endsWith('白') ? 'ai' : 'human',
  }
}

let boardCache = { game: null, moveCount: -1, cells: null }

function boardOf(game) {
  if (!game) return null
  if (boardCache.game === game && boardCache.moveCount === game.moveCount) return boardCache.cells
  const cells = Array.from({ length: BOARD_SIZE }, () => Array(BOARD_SIZE).fill(0))
  for (const seq of game.moveHistory ?? []) {
    const move = parseMoveSeq(seq)
    if (!move) continue
    cells[move.row][move.col] = move.player === 'human' ? 1 : 2
  }
  boardCache = { game, moveCount: game.moveCount, cells }
  return cells
}

function cellOf(game, row, col) {
  const board = boardOf(game)
  return board?.[row]?.[col] ?? 0
}

function errorMessage(error, fallback) {
  return error instanceof Error && error.message ? error.message : fallback
}

function aiName() {
  return state.game?.aiName || 'AI'
}

function isPlaying() {
  return Boolean(state.game && state.game.status === 'playing')
}

function isHumanTurn() {
  return isPlaying() && state.game.turn === 'human' && !state.pendingMove && !state.undoRequest && !state.aiAnim
}

function canPlace(row, col) {
  return isHumanTurn() && cellOf(state.game, row, col) === 0
}

let toastTimer = 0
function showToast(message, duration = 2600) {
  window.clearTimeout(toastTimer)
  els.toast.textContent = message
  els.toast.classList.add('visible')
  toastTimer = window.setTimeout(() => els.toast.classList.remove('visible'), duration)
}

/* ── Tabs ──────────────────────────────────────────────── */

function switchTab(tab, focus = false) {
  state.activeTab = tab
  for (const button of tabs) {
    const active = button.dataset.tab === tab
    button.classList.toggle('is-active', active)
    button.setAttribute('aria-selected', String(active))
    if (active && focus) button.focus()
  }
  for (const panel of tabPanels) {
    panel.hidden = panel.dataset.panel !== tab
  }
  if (tab === 'events') {
    requestAnimationFrame(() => {
      els.noticeList.scrollTop = els.noticeList.scrollHeight
    })
  }
  if (tab === 'moves') {
    requestAnimationFrame(() => {
      els.moveList.scrollTop = els.moveList.scrollHeight
    })
  }
}

/* ── Canvas metrics & drawing ──────────────────────────── */

function computeMetrics() {
  const rect = els.canvas.getBoundingClientRect()
  const size = Math.max(1, rect.width)
  const padding = Math.max(19, size * 0.064)
  const boardSize = size - padding * 2
  const step = boardSize / (BOARD_SIZE - 1)
  return { size, padding, step, radius: step * 0.42 }
}

function resizeCanvas() {
  const rect = els.canvas.getBoundingClientRect()
  if (rect.width < 2) return
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5)
  const pixelSize = Math.max(1, Math.round(rect.width * dpr))
  if (els.canvas.width !== pixelSize || els.canvas.height !== pixelSize) {
    els.canvas.width = pixelSize
    els.canvas.height = pixelSize
  }
  state.metrics = computeMetrics()
  drawBoard()
  if (needsAnimation()) ensureAnimLoop()
}

function pointOf(row, col) {
  const { padding, step } = state.metrics
  return { x: padding + col * step, y: padding + row * step }
}

function drawCoordinates(m) {
  const { size, padding, step } = m
  const fontSize = Math.max(8, Math.min(11.5, step * 0.29))
  ctx.save()
  ctx.font = `700 ${fontSize}px "Yuanti SC", "Arial Rounded MT Bold", "PingFang SC", sans-serif`
  ctx.fillStyle = 'rgba(126, 86, 58, 0.8)'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'

  for (let col = 0; col < BOARD_SIZE; col += 1) {
    ctx.fillText(LETTERS[col], padding + col * step, padding * 0.46)
  }
  for (let row = 0; row < BOARD_SIZE; row += 1) {
    ctx.fillText(String(BOARD_SIZE - row), padding * 0.46, padding + row * step)
  }
  if (size > 280) {
    ctx.fillStyle = 'rgba(126, 86, 58, 0.4)'
    ctx.font = `700 ${Math.max(8, fontSize * 0.85)}px "Yuanti SC", "Arial Rounded MT Bold", "PingFang SC", sans-serif`
    ctx.fillText('十五路', size - padding * 0.42, size - padding * 0.42)
  }
  ctx.restore()
}

function drawGrid(m) {
  const { size, padding, step, radius } = m
  const start = padding
  const end = size - padding

  ctx.save()
  ctx.lineCap = 'butt'

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.42)'
  ctx.lineWidth = 1
  for (let i = 0; i < BOARD_SIZE; i += 1) {
    const p = padding + i * step + 0.7
    ctx.beginPath()
    ctx.moveTo(start, p)
    ctx.lineTo(end, p)
    ctx.moveTo(p, start)
    ctx.lineTo(p, end)
    ctx.stroke()
  }

  ctx.strokeStyle = 'rgba(196, 138, 94, 0.62)'
  ctx.lineWidth = 1.1
  for (let i = 0; i < BOARD_SIZE; i += 1) {
    const p = padding + i * step
    ctx.beginPath()
    ctx.moveTo(start, p)
    ctx.lineTo(end, p)
    ctx.moveTo(p, start)
    ctx.lineTo(p, end)
    ctx.stroke()
  }

  ctx.strokeStyle = 'rgba(107, 79, 58, 0.86)'
  ctx.lineWidth = 2.2
  ctx.lineJoin = 'round'
  ctx.strokeRect(start, start, end - start, end - start)

  const starRadius = Math.max(2, radius * 0.26)
  for (const [row, col] of STAR_POINTS) {
    const { x, y } = pointOf(row, col)
    ctx.beginPath()
    ctx.arc(x, y, starRadius, 0, Math.PI * 2)
    ctx.fillStyle = '#e8962e'
    ctx.fill()
    ctx.lineWidth = Math.max(0.8, starRadius * 0.34)
    ctx.strokeStyle = 'rgba(107, 79, 58, 0.55)'
    ctx.stroke()
  }
  ctx.restore()
}

function drawStone(x, y, r, cell, alpha = 1) {
  ctx.save()
  ctx.globalAlpha = alpha

  ctx.save()
  ctx.shadowColor = cell === 1 ? 'rgba(12, 8, 4, 0.5)' : 'rgba(48, 31, 12, 0.34)'
  ctx.shadowBlur = r * 0.55
  ctx.shadowOffsetY = r * 0.18
  const base = ctx.createRadialGradient(x - r * 0.32, y - r * 0.36, r * 0.05, x + r * 0.1, y + r * 0.16, r * 1.08)
  if (cell === 1) {
    base.addColorStop(0, '#a09186')
    base.addColorStop(0.28, '#55463d')
    base.addColorStop(0.68, '#342a25')
    base.addColorStop(1, '#241c18')
  } else {
    base.addColorStop(0, '#ffffff')
    base.addColorStop(0.56, '#fff9f0')
    base.addColorStop(0.84, '#fff0dc')
    base.addColorStop(1, '#f0d9c0')
  }
  ctx.fillStyle = base
  ctx.beginPath()
  ctx.arc(x, y, r, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()

  // 卡通粗描边
  ctx.lineWidth = Math.max(1.1, r * 0.13)
  ctx.strokeStyle = cell === 1 ? '#3a2c24' : '#7a5a45'
  ctx.beginPath()
  ctx.arc(x, y, r - ctx.lineWidth * 0.5, 0, Math.PI * 2)
  ctx.stroke()

  // 果冻高光
  ctx.save()
  ctx.translate(x - r * 0.3, y - r * 0.34)
  ctx.rotate(-0.52)
  ctx.scale(1, 0.55)
  ctx.fillStyle = cell === 1 ? 'rgba(255, 245, 230, 0.34)' : 'rgba(255, 255, 255, 0.92)'
  ctx.beginPath()
  ctx.arc(0, 0, r * 0.38, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()

  ctx.beginPath()
  ctx.arc(x + r * 0.12, y + r * 0.14, r * 0.58, Math.PI * 0.2, Math.PI * 0.8)
  ctx.strokeStyle = cell === 1 ? 'rgba(255, 230, 210, 0.16)' : 'rgba(255, 255, 255, 0.55)'
  ctx.lineWidth = Math.max(0.8, r * 0.1)
  ctx.stroke()

  ctx.restore()
}

function drawStoneTransformed(x, y, r, cell, { scale = 1, offsetY = 0, alpha = 1 } = {}) {
  ctx.save()
  ctx.translate(x, y + offsetY)
  ctx.scale(scale, scale)
  drawStone(0, 0, r, cell, alpha)
  ctx.restore()
}

function clamp01(v) {
  return Math.max(0, Math.min(1, v))
}

function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3)
}

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
}

function drawBoardSurface(m) {
  const { size } = m
  ctx.save()
  // 奶油布丁色棋盘底
  ctx.fillStyle = '#fff6dd'
  ctx.fillRect(0, 0, size, size)
  const sheen = ctx.createRadialGradient(size * 0.26, size * 0.16, size * 0.04, size * 0.5, size * 0.56, size * 0.86)
  sheen.addColorStop(0, 'rgba(255, 255, 255, 0.5)')
  sheen.addColorStop(0.48, 'rgba(255, 248, 230, 0.2)')
  sheen.addColorStop(1, 'rgba(255, 214, 130, 0.28)')
  ctx.fillStyle = sheen
  ctx.fillRect(0, 0, size, size)

  // 软乎乎的圆点糖果肌理
  ctx.fillStyle = 'rgba(255, 255, 255, 0.2)'
  for (let i = 0; i < 44; i += 1) {
    const px = ((i * 97) % 101) / 101 * size
    const py = ((i * 53 + 17) % 97) / 97 * size
    const pr = 1 + ((i * 7) % 3) * 0.7
    ctx.beginPath()
    ctx.arc(px, py, pr, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.restore()
}

function drawWinGlow(winLine, now = performance.now()) {
  if (!winLine || winLine.length < 2) return
  const firstCell = parseCoord(winLine[0])
  const lastCell = parseCoord(winLine[winLine.length - 1])
  if (!firstCell || !lastCell) return
  const first = pointOf(firstCell.row, firstCell.col)
  const last = pointOf(lastCell.row, lastCell.col)
  const { radius } = state.metrics
  const pulse = reduceMotion ? 0.55 : state.winPulse

  ctx.save()
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.moveTo(first.x, first.y)
  ctx.lineTo(last.x, last.y)
  ctx.strokeStyle = `rgba(255, 198, 86, ${0.34 + pulse * 0.22})`
  ctx.lineWidth = radius * 0.9
  ctx.shadowColor = 'rgba(255, 184, 62, 0.85)'
  ctx.shadowBlur = radius * (0.9 + pulse * 0.9)
  ctx.stroke()

  if (!reduceMotion) {
    const phase = (now / 1500) % 1
    const bx = first.x + (last.x - first.x) * phase
    const by = first.y + (last.y - first.y) * phase
    const bead = ctx.createRadialGradient(bx, by, 0, bx, by, radius * 1.15)
    bead.addColorStop(0, 'rgba(255, 250, 226, 0.95)')
    bead.addColorStop(0.4, 'rgba(255, 205, 104, 0.5)')
    bead.addColorStop(1, 'rgba(255, 190, 70, 0)')
    ctx.shadowColor = 'transparent'
    ctx.fillStyle = bead
    ctx.beginPath()
    ctx.arc(bx, by, radius * 1.15, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.restore()
}

function drawWinningRings(winLine) {
  if (!winLine || winLine.length === 0) return
  const { radius } = state.metrics
  const pulse = reduceMotion ? 0.55 : state.winPulse
  ctx.save()
  for (const coord of winLine) {
    const cell = parseCoord(coord)
    if (!cell) continue
    const { x, y } = pointOf(cell.row, cell.col)
    ctx.beginPath()
    ctx.arc(x, y, radius + 2 + pulse * 1.3, 0, Math.PI * 2)
    ctx.strokeStyle = `rgba(255, 204, 96, ${0.72 + pulse * 0.28})`
    ctx.lineWidth = Math.max(1.5, radius * 0.15)
    ctx.shadowColor = 'rgba(255, 180, 52, 0.95)'
    ctx.shadowBlur = 7 + pulse * 6
    ctx.stroke()
  }
  ctx.restore()
}

function roundRectPath(c, x, y, w, h, r) {
  c.moveTo(x + r, y)
  c.arcTo(x + w, y, x + w, y + h, r)
  c.arcTo(x + w, y + h, x, y + h, r)
  c.arcTo(x, y + h, x, y, r)
  c.arcTo(x, y, x + w, y, r)
  c.closePath()
}

function aiCursorHome() {
  // 指针常驻在 AI 名字右下方（指针层坐标，可超出棋盘范围而不被裁剪）
  const layerRect = els.cursorLayer.getBoundingClientRect()
  const nameRect = els.aiNameLabel.getBoundingClientRect()
  const offset = Math.max(4, (state.metrics?.padding ?? 14) * 0.3)
  return {
    x: nameRect.right - layerRect.left + offset,
    y: nameRect.bottom - layerRect.top + offset,
  }
}

function boardPointInLayer(point) {
  const layerRect = els.cursorLayer.getBoundingClientRect()
  const canvasRect = els.canvas.getBoundingClientRect()
  return {
    x: canvasRect.left - layerRect.left + point.x,
    y: canvasRect.top - layerRect.top + point.y,
  }
}

function drawAiCursor(c, x, y, { scale = 1, alpha = 1 } = {}) {
  const { radius } = state.metrics
  const s = Math.max(0.95, radius / 8.8)
  c.save()
  c.globalAlpha = alpha

  // 落点光晕与指示环，让最后落点一眼可见
  const halo = c.createRadialGradient(x, y, radius * 0.2, x, y, radius * 1.75)
  halo.addColorStop(0, 'rgba(226, 143, 43, 0.28)')
  halo.addColorStop(1, 'rgba(226, 143, 43, 0)')
  c.fillStyle = halo
  c.beginPath()
  c.arc(x, y, radius * 1.75, 0, Math.PI * 2)
  c.fill()

  c.strokeStyle = 'rgba(226, 143, 43, 0.82)'
  c.lineWidth = Math.max(1, radius * 0.1)
  c.beginPath()
  c.arc(x, y, radius * 1.18, 0, Math.PI * 2)
  c.stroke()

  c.translate(x, y)
  c.scale(s * scale, s * scale)

  const arrow = new Path2D('M0 0 L0 18.6 L4.9 14.3 L8.4 21.8 L11.4 20.4 L8 13.2 L14.4 13 Z')
  c.shadowColor = 'rgba(26, 15, 6, 0.55)'
  c.shadowBlur = 5
  c.shadowOffsetY = 2
  c.fillStyle = '#fffaf0'
  c.fill(arrow)
  c.shadowColor = 'transparent'
  c.shadowBlur = 0
  c.shadowOffsetY = 0
  c.lineJoin = 'round'
  c.lineWidth = 1.35
  c.strokeStyle = '#5b4434'
  c.stroke(arrow)

  c.beginPath()
  roundRectPath(c, 13.5, 12.5, 13.5, 8.2, 2.4)
  c.fillStyle = '#e8962e'
  c.fill()
  c.fillStyle = '#fff8ec'
  c.font = '700 6.4px "Avenir Next", "PingFang SC", sans-serif'
  c.textAlign = 'center'
  c.textBaseline = 'middle'
  c.fillText('AI', 20.25, 16.8)
  c.restore()
}

function drawCursorLayer(now = performance.now()) {
  if (!cursorCtx || !els.cursorLayer) return
  const layerRect = els.cursorLayer.getBoundingClientRect()
  const width = Math.max(1, layerRect.width)
  const height = Math.max(1, layerRect.height)
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5)
  const pixelWidth = Math.max(1, Math.round(width * dpr))
  const pixelHeight = Math.max(1, Math.round(height * dpr))
  if (els.cursorLayer.width !== pixelWidth || els.cursorLayer.height !== pixelHeight) {
    els.cursorLayer.width = pixelWidth
    els.cursorLayer.height = pixelHeight
  }
  cursorCtx.setTransform(dpr, 0, 0, dpr, 0, 0)
  cursorCtx.clearRect(0, 0, width, height)
  if (!state.game || !state.metrics) return

  // AI 鼠标指针：常驻显示在 AI 名字右下方，AI 落子时滑向落点、点击并落子，随后移回原位
  const home = aiCursorHome()
  const anim = state.aiAnim
  if (!anim) {
    drawAiCursor(cursorCtx, home.x, home.y)
    return
  }

  const animElapsed = Math.max(0, now - anim.start)
  const target = boardPointInLayer(pointOf(anim.row, anim.col))
  const travelP = clamp01(animElapsed / anim.travelMs)
  const clickStart = anim.travelMs
  const clickT = animElapsed - clickStart
  const dropEnd = clickStart + anim.dropDelayMs + anim.dropMs
  const returnStart = dropEnd + anim.settleMs
  const returnP = clamp01((animElapsed - returnStart) / anim.returnMs)

  let x = home.x
  let y = home.y
  let scale = 1

  if (returnP > 0) {
    const eased = easeInOutCubic(returnP)
    x = target.x + (home.x - target.x) * eased
    y = target.y + (home.y - target.y) * eased
  } else if (travelP > 0) {
    const eased = easeInOutCubic(travelP)
    x = home.x + (target.x - home.x) * eased
    y = home.y + (target.y - home.y) * eased
    scale += Math.sin(travelP * Math.PI) * 0.06
  }

  if (clickT >= 0) {
    const pressP = clamp01(clickT / anim.clickMs)
    scale -= 0.17 * Math.sin(pressP * Math.PI)
    drawClickRipples(target.x, target.y, clickT)
  }
  drawAiCursor(cursorCtx, x, y, { scale })
}

function drawClickRipples(x, y, t) {
  if (t < 0) return
  const { radius } = state.metrics
  ctx.save()
  for (let i = 0; i < 2; i += 1) {
    const p = clamp01((t - i * 110) / 460)
    if (p <= 0 || p >= 1) continue
    const r = radius * (0.55 + easeOutCubic(p) * 1.85)
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.strokeStyle = `rgba(226, 143, 43, ${(1 - p) * 0.82})`
    ctx.lineWidth = Math.max(1, radius * 0.16 * (1 - p))
    ctx.stroke()
  }
  if (t < 170) {
    const f = 1 - t / 170
    const flash = ctx.createRadialGradient(x, y, 0, x, y, radius * 1.25)
    flash.addColorStop(0, `rgba(255, 214, 160, ${0.5 * f})`)
    flash.addColorStop(1, 'rgba(255, 214, 160, 0)')
    ctx.fillStyle = flash
    ctx.beginPath()
    ctx.arc(x, y, radius * 1.25, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.restore()
}

function drawBoard(now = performance.now()) {
  if (!ctx || !state.metrics) return
  const m = state.metrics
  const { size, radius } = m
  const scale = els.canvas.width / size

  ctx.setTransform(scale, 0, 0, scale, 0, 0)
  ctx.clearRect(0, 0, size, size)
  drawBoardSurface(m)
  drawCoordinates(m)
  drawGrid(m)

  const game = state.game
  if (!game) {
    drawCursorLayer(now)
    return
  }

  const anim = state.aiAnim
  let animElapsed = 0
  let aiDropP = 0
  let dropStart = 0
  if (anim) {
    animElapsed = Math.max(0, now - anim.start)
    dropStart = anim.travelMs + anim.clickMs + anim.dropDelayMs
    aiDropP = clamp01((animElapsed - dropStart) / anim.dropMs)
  }

  if (game.winLine) drawWinGlow(game.winLine, now)

  for (let row = 0; row < BOARD_SIZE; row += 1) {
    for (let col = 0; col < BOARD_SIZE; col += 1) {
      const cell = cellOf(game, row, col)
      if (cell === 0) continue
      const { x, y } = pointOf(row, col)

      if (anim && anim.row === row && anim.col === col && aiDropP <= 0) continue

      if (state.recentStone && state.recentStone.row === row && state.recentStone.col === col) {
        const p = clamp01((now - state.recentStone.start) / HUMAN_STONE_MS)
        const eased = easeOutCubic(p)
        drawStoneTransformed(x, y, radius, cell, {
          scale: 0.72 + 0.28 * eased,
          offsetY: -m.step * 0.45 * (1 - eased),
          alpha: clamp01(p * 2.2),
        })
        continue
      }

      if (anim && anim.row === row && anim.col === col) {
        const settleP = clamp01((animElapsed - dropStart - anim.dropMs) / anim.settleMs)
        const bounce = Math.sin(settleP * Math.PI) * 0.055
        drawStoneTransformed(x, y, radius, cell, {
          scale: 1.1 - 0.1 * easeOutCubic(aiDropP) + bounce,
          offsetY: -m.step * 1.15 * (1 - easeOutCubic(aiDropP)),
          alpha: clamp01(aiDropP * 2.4),
        })
        continue
      }

      drawStone(x, y, radius, cell)
    }
  }

  // 最后一手标记（AI 落子动画期间先隐藏，动画结束后再亮起）
  const lastSeq = game.moveHistory?.at(-1)
  const lastMove = lastSeq ? parseMoveSeq(lastSeq) : null
  if (lastMove && !anim) {
    const { x, y } = pointOf(lastMove.row, lastMove.col)
    const dotRadius = Math.max(2, radius * 0.22)
    ctx.save()
    ctx.beginPath()
    ctx.arc(x, y, dotRadius, 0, Math.PI * 2)
    ctx.fillStyle = lastMove.player === 'human' ? '#fff6df' : '#d9812a'
    ctx.shadowColor = 'rgba(0, 0, 0, 0.28)'
    ctx.shadowBlur = 3
    ctx.fill()
    ctx.lineWidth = 1.1
    ctx.strokeStyle = 'rgba(255, 248, 232, 0.55)'
    ctx.stroke()
    ctx.restore()
  }

  if (game.winLine) drawWinningRings(game.winLine)

  // 悬停虚影
  if (state.hover && canPlace(state.hover.row, state.hover.col)) {
    const { x, y } = pointOf(state.hover.row, state.hover.col)
    drawStone(x, y, radius, 1, 0.34)
  }

  drawCursorLayer(now)
}

function needsAnimation() {
  if (state.aiAnim) return true
  if (state.recentStone) return true
  const winLine = state.game?.winLine
  return Boolean(winLine && winLine.length > 0 && !reduceMotion)
}

function ensureAnimLoop() {
  if (state.animFrame) return
  const frame = (now) => {
    state.animFrame = 0
    if (!reduceMotion) state.winPulse = 0.5 + 0.5 * Math.sin(now / 360)

    const anim = state.aiAnim
    if (anim) {
      const total =
        anim.travelMs +
        anim.clickMs +
        anim.dropDelayMs +
        anim.dropMs +
        anim.settleMs +
        anim.returnMs
      if (now - anim.start >= total) {
        state.aiAnim = null
        renderStatus()
        renderOverlay()
        syncActions()
      }
    }
    if (state.recentStone && now - state.recentStone.start >= HUMAN_STONE_MS) {
      state.recentStone = null
    }
    drawBoard(now)
    if (needsAnimation()) state.animFrame = requestAnimationFrame(frame)
  }
  state.animFrame = requestAnimationFrame(frame)
}

function startAiMoveAnimation(move) {
  if (!state.metrics) return
  const m = state.metrics
  const cell = parseCoord(move.coord)
  if (!cell) return
  state.aiAnim = {
    row: cell.row,
    col: cell.col,
    start: performance.now(),
    ...AI_ANIM,
  }
  state.recentStone = null
}

function syncWinAnimation() {
  if (state.animFrame) cancelAnimationFrame(state.animFrame)
  state.animFrame = 0
  state.winPulse = 0.5
  if (needsAnimation()) ensureAnimLoop()
}

/* ── Game state rendering ──────────────────────────────── */

function setPlayerState(card, { active, winner, dim, flag, flagText }) {
  card.classList.toggle('is-active', active)
  card.classList.toggle('is-winner', winner)
  card.classList.toggle('is-dim', dim)
  flag.textContent = flagText
}

function renderStatus() {
  const game = state.game
  const badge = els.statusBadge
  const name = game?.aiName ?? 'AI'
  els.aiNameLabel.textContent = game ? name : 'AI 未入座'

  if (!game) {
    badge.textContent = '等待 AI 开局'
    badge.dataset.tone = 'idle'
    setPlayerState(els.humanCard, { active: false, winner: false, dim: false, flag: els.humanTurnFlag, flagText: '落子' })
    setPlayerState(els.aiCard, { active: false, winner: false, dim: false, flag: els.aiTurnFlag, flagText: '思考' })
    els.statusText.textContent = '等待 AI 客户端调用 start_game 开局；开局后由 AI 执白先手。'
    els.thinkingPill.hidden = true
    return
  }

  const playing = game.status === 'playing'
  const humanActive = playing && game.turn === 'human'
  const aiActive = playing && game.turn === 'ai'
  const humanWon = game.winner === 'human'
  const aiWon = game.winner === 'ai'

  if (state.aiAnim) {
    badge.textContent = `${name} 落子中`
    badge.dataset.tone = 'ai'
    setPlayerState(els.humanCard, { active: false, winner: false, dim: true, flag: els.humanTurnFlag, flagText: '落子' })
    setPlayerState(els.aiCard, { active: true, winner: false, dim: false, flag: els.aiTurnFlag, flagText: '落子' })
    els.statusText.textContent = `${name} 正在落子…`
    els.thinkingPill.hidden = true
    return
  }

  if (playing && humanActive) {
    badge.textContent = state.pendingMove ? '落子中…' : '轮到你落子'
    badge.dataset.tone = 'human'
  } else if (playing && aiActive) {
    badge.textContent = `${name} 思考中`
    badge.dataset.tone = 'ai'
  } else if (humanWon) {
    badge.textContent = '人类胜'
    badge.dataset.tone = 'over'
  } else if (aiWon) {
    badge.textContent = 'AI 胜'
    badge.dataset.tone = 'over'
  } else {
    badge.textContent = '平局'
    badge.dataset.tone = 'over'
  }

  setPlayerState(els.humanCard, {
    active: humanActive,
    winner: humanWon,
    dim: playing ? !humanActive : Boolean(aiWon),
    flag: els.humanTurnFlag,
    flagText: humanActive ? (state.pendingMove ? '落子中' : '落子') : humanWon ? '胜' : '落子',
  })
  setPlayerState(els.aiCard, {
    active: aiActive,
    winner: aiWon,
    dim: playing ? !aiActive : Boolean(humanWon),
    flag: els.aiTurnFlag,
    flagText: aiActive ? '思考' : aiWon ? '胜' : '思考',
  })

  if (humanActive) {
    els.statusText.textContent = state.pendingMove
      ? '正在提交落子…'
      : `轮到你落子。点击棋盘空交叉点，落子后会通过 MCP 事件通知 ${name}。`
  } else if (aiActive) {
    els.statusText.textContent = `${name} 正在思考。等待它通过 MCP 调用 make_move 落子。`
  } else if (humanWon) {
    els.statusText.textContent = `五子连珠！你执黑战胜了 ${name}，共 ${game.moveCount} 手。`
  } else if (aiWon) {
    els.statusText.textContent = `${name} 执白连成五子，本局共 ${game.moveCount} 手。`
  } else {
    els.statusText.textContent = `棋盘已满，双方战平，共 ${game.moveCount} 手。`
  }

  els.thinkingPill.hidden = !aiActive
  if (aiActive) els.thinkingLabel.textContent = `等待 ${name} 落子`
}

function renderMoves() {
  const history = state.game?.moveHistory ?? []
  const name = aiName()
  els.moveCounter.textContent = `${history.length} 手`
  els.moveEmpty.hidden = history.length > 0
  els.moveList.hidden = history.length === 0
  els.moveEmpty.textContent = state.game ? '还没有落子。' : '还没有落子。等待 AI 调用 start_game 开局。'

  const fragment = document.createDocumentFragment()
  history.forEach((seq, i) => {
    const move = parseMoveSeq(seq)
    if (!move) return
    const li = document.createElement('li')
    li.className = 'move-item'

    const no = document.createElement('span')
    no.className = 'move-no'
    no.textContent = String(i + 1).padStart(2, '0')

    const stone = document.createElement('span')
    stone.className = `mini-stone ${move.player === 'human' ? 'black' : 'white'}`

    const actor = document.createElement('span')
    actor.className = 'move-actor'
    actor.textContent = move.player === 'human' ? '你 · 黑棋' : `${name} · 白棋`

    const coord = document.createElement('span')
    coord.className = 'move-coord'
    coord.textContent = move.coord

    li.append(no, stone, actor, coord)
    fragment.append(li)
  })
  els.moveList.replaceChildren(fragment)
  if (history.length > 0 && state.activeTab === 'moves') {
    requestAnimationFrame(() => {
      els.moveList.scrollTop = els.moveList.scrollHeight
    })
  }
}

function renderOverlay() {
  const game = state.game
  if (!game) {
    els.overlay.hidden = false
    els.startCard.hidden = false
    els.resultBanner.hidden = true
    return
  }
  if (state.aiAnim || game.status === 'playing') {
    els.overlay.hidden = true
    els.resultBanner.hidden = true
    return
  }

  const name = game.aiName
  // 对局结束后不再用弹窗盖住棋盘，结果展示在棋盘下方
  els.overlay.hidden = true
  els.resultBanner.hidden = false
  const lastMoveCoord = game.moveHistory?.length ? parseMoveSeq(game.moveHistory.at(-1))?.coord : ''
  els.resultMeta.textContent = `共 ${game.moveCount} 手${lastMoveCoord ? ` · 最后一手 ${lastMoveCoord}` : ''}`
  els.resultWait.textContent = `想再来一局？点击「发言」告诉 ${name}，让它调用 start_game 重新开局。`

  if (game.status === 'human_won') {
    els.resultSeal.textContent = '胜'
    els.resultKicker.textContent = '人类胜'
    els.resultTitle.textContent = '漂亮的一局'
  } else if (game.status === 'ai_won') {
    els.resultSeal.textContent = '负'
    els.resultKicker.textContent = 'AI 胜'
    els.resultTitle.textContent = 'AI 更胜一筹'
  } else {
    els.resultSeal.textContent = '和'
    els.resultKicker.textContent = '平局'
    els.resultTitle.textContent = '势均力敌'
  }
}

function syncActions() {
  els.speakBtn.disabled = state.speechBusy
  if (!state.metrics) return
  els.canvas.style.cursor = state.aiAnim ? 'progress' : isHumanTurn() ? 'pointer' : 'default'
}

function renderAll() {
  renderStatus()
  renderMoves()
  renderOverlay()
  syncActions()
  drawBoard()
}

function applyGame(game) {
  const prev = state.game
  const next = game ?? null
  const newGame = !next || !prev || prev.id !== next.id
  if (newGame) {
    state.hover = null
    state.aiAnim = null
    state.recentStone = null
  }

  let animMove = null
  if (next && !newGame) {
    const delta = next.moveCount - prev.moveCount
    const lastSeq = next.moveHistory?.at(-1)
    if (delta === 1 && lastSeq) {
      const move = parseMoveSeq(lastSeq)
      if (move?.player === 'ai') animMove = move
      else if (move) state.recentStone = { row: move.row, col: move.col, start: performance.now() }
    } else if (delta < 0) {
      state.aiAnim = null
      state.recentStone = null
    }
  }

  state.game = next
  if (animMove && !reduceMotion && state.metrics) {
    startAiMoveAnimation(animMove)
  } else {
    state.aiAnim = null
  }

  syncWinAnimation()
  renderAll()
  if (needsAnimation()) ensureAnimLoop()
}

/* ── Actions ───────────────────────────────────────────── */

async function refreshState() {
  try {
    const res = await fetch('/api/state', { cache: 'no-store' })
    if (!res.ok) return
    const data = await res.json()
    const next = data.game ?? null
    const nextKey = next ? JSON.stringify(next) : ''
    const currentKey = state.game ? JSON.stringify(state.game) : ''
    if (nextKey !== currentKey) {
      applyGame(next)
    }
    syncPendingUndo(data.pendingUndo ?? null)
  } catch (error) {
    console.warn('[wuziqi] refresh state failed', error)
  }
}

async function attemptHumanMove(row, col) {
  if (!canPlace(row, col)) return
  const gameId = state.game.id
  state.pendingMove = true
  state.hover = null
  renderStatus()
  syncActions()
  drawBoard()

  try {
    const res = await fetch('/api/game/move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gameId, coord: coordOf(row, col) }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || '落子失败')
    if (state.game?.id === gameId) applyGame(data.game)
  } catch (error) {
    showToast(errorMessage(error, '落子失败'))
    await refreshState()
  } finally {
    state.pendingMove = false
    renderStatus()
    syncActions()
    drawBoard()
  }
}

/* ── Speech modal ──────────────────────────────────────── */

function updateSpeechControls() {
  const length = els.speechInput.value.length
  els.speechCount.textContent = `${length} / ${MAX_SPEECH_LENGTH}`
  const busy = state.speechBusy
  els.speechSendBtn.disabled = busy || !els.speechInput.value.trim()
  els.speechCancelBtn.disabled = busy
  els.speechCloseBtn.disabled = busy
  els.speakBtn.disabled = busy
}

function openSpeechModal() {
  if (!els.speechModal.hidden) return
  els.speechSub.textContent = state.game
    ? `确认后通过 MCP 事件通知给 ${aiName()}。`
    : '确认后通过 MCP 事件通知给 AI；AI 也可以据此调用 start_game 开局。'
  els.speechModal.hidden = false
  els.speechInput.value = ''
  updateSpeechControls()
  requestAnimationFrame(() => els.speechInput.focus())
}

function closeSpeechModal() {
  if (els.speechModal.hidden || state.speechBusy) return
  els.speechModal.hidden = true
  els.speakBtn.focus()
}

async function submitSpeech() {
  const text = els.speechInput.value.trim()
  if (!text || state.speechBusy) return
  state.speechBusy = true
  updateSpeechControls()
  try {
    const res = await fetch('/api/message', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || '发送失败')
    els.speechModal.hidden = true
    els.speechInput.value = ''
    showToast('发言已通知给 AI')
  } catch (error) {
    showToast(errorMessage(error, '发送失败'))
  } finally {
    state.speechBusy = false
    updateSpeechControls()
    if (els.speechModal.hidden) els.speakBtn.focus()
  }
}

/* ── Undo request modal ────────────────────────────────── */

function setUndoBusy(busy) {
  state.undoBusy = busy
  els.undoApproveBtn.disabled = busy
  els.undoDenyBtn.disabled = busy
  els.undoApproveBtn.textContent = busy ? '处理中…' : '同意反悔'
  els.undoDenyBtn.textContent = busy ? '处理中…' : '不同意'
}

function openUndoModal(undo) {
  if (!undo || undo.status !== 'pending') return
  if (state.undoRequest?.requestId === undo.requestId && !els.undoModal.hidden) return
  if (!els.speechModal.hidden) closeSpeechModal()
  state.undoRequest = { ...undo }
  els.undoAiName.textContent = undo.aiName
  els.undoAiNameDesc.textContent = undo.aiName
  els.undoMoveCoord.textContent = undo.moveCoord
  els.undoModal.hidden = false
  setUndoBusy(false)
  els.undoApproveBtn.focus()
}

function closeUndoModal() {
  state.undoRequest = null
  state.undoBusy = false
  els.undoModal.hidden = true
  setUndoBusy(false)
}

function syncPendingUndo(pending) {
  if (pending && pending.status === 'pending') {
    if (!state.undoRequest || state.undoRequest.requestId !== pending.requestId) {
      openUndoModal(pending)
    }
    return
  }
  if (!pending && state.undoRequest && !state.undoBusy) {
    closeUndoModal()
  }
}

async function respondUndo(approve) {
  const request = state.undoRequest
  if (!request || state.undoBusy) return
  state.undoRequest = { ...request }
  setUndoBusy(true)
  try {
    const res = await fetch('/api/undo/respond', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: request.requestId, approve }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || '处理反悔请求失败')
    if (data.game) applyGame(data.game)
    const stillOpen = state.undoRequest?.requestId === request.requestId
    closeUndoModal()
    if (stillOpen) {
      showToast(approve ? '已同意反悔，撤回 AI 的上一手' : '已拒绝反悔请求')
    }
  } catch (error) {
    showToast(errorMessage(error, '处理反悔请求失败'))
    closeUndoModal()
    await refreshState()
  } finally {
    setUndoBusy(false)
  }
}

/* ── Notifications ─────────────────────────────────────── */

function appendNotice(payload) {
  const list = els.noticeList
  const stickToBottom = list.scrollTop + list.clientHeight >= list.scrollHeight - 36

  const item = document.createElement('li')
  item.className = 'notice-item'

  const head = document.createElement('div')
  head.className = 'notice-head'

  const kind = document.createElement('span')
  kind.className = 'kind-chip'
  kind.dataset.kind = payload.kind
  kind.textContent = payload.kind

  const persona = document.createElement('span')
  persona.className = 'persona-chip'
  persona.title = `persona: ${payload.persona}`
  persona.textContent = payload.persona

  head.append(kind, persona)

  const summary = document.createElement('p')
  summary.className = 'notice-summary'
  summary.textContent = payload.summary

  const pre = document.createElement('pre')
  pre.hidden = true
  pre.textContent = JSON.stringify(payload, null, 2)

  const toggle = document.createElement('button')
  toggle.className = 'notice-toggle'
  toggle.type = 'button'
  toggle.title = '查看通知对象'
  toggle.setAttribute('aria-label', '查看通知对象')
  toggle.setAttribute('aria-expanded', 'false')
  toggle.textContent = '{}'
  toggle.addEventListener('click', () => {
    const open = pre.hidden
    pre.hidden = !open
    toggle.setAttribute('aria-expanded', String(open))
    toggle.classList.toggle('is-open', open)
    item.classList.toggle('is-open', open)
  })
  head.append(toggle)

  item.append(head, summary, pre)
  els.noticeEmpty.hidden = true
  els.noticeList.hidden = false
  list.append(item)

  while (list.children.length > MAX_NOTICES) {
    list.firstElementChild?.remove()
  }
  els.noticeCount.textContent = String(list.children.length)
  if (stickToBottom) list.scrollTop = list.scrollHeight
}

async function handleNotification(payload) {
  if (!payload || payload.source !== 'wuziqi') return

  appendNotice(payload)

  // 多会话场景下，前端只把当前 persona 的事件应用到界面；其他会话仍可在通知流中区分显示
  if (state.config && payload.persona !== state.config.persona) return

  // 通知对象只含 source/kind/persona/summary/payload；棋盘与反悔状态从 /api/state 同步
  if (payload.kind === 'human_message') return
  await refreshState()

  if (payload.kind === 'game_created') {
    if (!els.undoModal.hidden) closeUndoModal()
    const name = state.game?.aiName
    const aiFirst = state.game?.turn === 'ai'
    showToast(name ? `${name} 已开局 · ${aiFirst ? `${name} 先手` : '你先手'}` : 'AI 已开局')
  }
}

function setConnectionState(connected) {
  state.connected = connected
  els.sseDot.classList.toggle('is-online', connected)
  els.sseDot.classList.toggle('is-offline', !connected)
  els.sseState.classList.toggle('is-online', connected)
  els.sseState.classList.toggle('is-offline', !connected)
  const label = els.sseState.querySelector('span')
  if (label) label.textContent = connected ? '实时连接' : '重新连接中'
}

function connectEvents() {
  if (!state.config) return
  if (state.sse) state.sse.close()

  const source = new EventSource(`/api/events?persona=${encodeURIComponent(state.config.persona)}`)
  state.sse = source

  source.onopen = () => {
    setConnectionState(true)
    void refreshState()
  }
  source.onerror = () => {
    setConnectionState(false)
  }
  source.addEventListener('wuziqi', (event) => {
    try {
      handleNotification(JSON.parse(event.data))
    } catch (error) {
      console.warn('[wuziqi] invalid notification payload', error)
    }
  })
}

/* ── Canvas input ──────────────────────────────────────── */

function eventToCell(event) {
  if (!state.metrics) return null
  const rect = els.canvas.getBoundingClientRect()
  const x = event.clientX - rect.left
  const y = event.clientY - rect.top
  const { padding, step } = state.metrics

  const col = Math.round((x - padding) / step)
  const row = Math.round((y - padding) / step)
  if (row < 0 || row >= BOARD_SIZE || col < 0 || col >= BOARD_SIZE) return null

  const center = pointOf(row, col)
  if (Math.hypot(x - center.x, y - center.y) > step * 0.52) return null
  return { row, col }
}

function bindCanvasEvents() {
  els.canvas.addEventListener('pointermove', (event) => {
    if (event.pointerType === 'touch') return
    if (state.undoRequest) return
    if (state.aiAnim) {
      els.canvas.style.cursor = 'progress'
      return
    }
    const cell = eventToCell(event)
    if (!cell) {
      if (state.hover) {
        state.hover = null
        drawBoard()
      }
      els.canvas.style.cursor = 'default'
      return
    }

    if (canPlace(cell.row, cell.col)) {
      els.canvas.style.cursor = 'pointer'
      if (!state.hover || state.hover.row !== cell.row || state.hover.col !== cell.col) {
        state.hover = cell
        drawBoard()
      }
    } else {
      els.canvas.style.cursor = state.game && isPlaying() ? 'not-allowed' : 'default'
      if (state.hover) {
        state.hover = null
        drawBoard()
      }
    }
  })

  els.canvas.addEventListener('pointerleave', () => {
    if (state.hover) {
      state.hover = null
      drawBoard()
    }
    syncActions()
  })

  els.canvas.addEventListener('click', (event) => {
    const cell = eventToCell(event)
    if (!cell) return

    if (!state.game) {
      showToast('等待 AI 调用 start_game 开局')
      return
    }
    if (state.undoRequest) return
    if (state.game.status !== 'playing') return
    if (state.pendingMove || state.aiAnim) return

    if (cellOf(state.game, cell.row, cell.col) !== 0) {
      showToast('这里已经有棋子了')
      return
    }
    if (state.game.turn === 'ai') {
      showToast(`轮到 ${aiName()} 落子，等它一手`)
      return
    }
    void attemptHumanMove(cell.row, cell.col)
  })
}

/* ── Config & clipboard ────────────────────────────────── */

function renderConfig() {
  if (!state.config) return
  els.personaLabel.textContent = state.config.persona
  els.mcpUrl.textContent = state.config.mcpUrl
  els.mcpUrl.title = state.config.mcpUrl
  els.protocolPill.textContent = state.config.protocolVersion
}

async function copyMcpUrl() {
  const url = state.config?.mcpUrl ?? ''
  if (!url) return
  try {
    await navigator.clipboard.writeText(url)
    showToast('MCP 地址已复制')
  } catch {
    const input = document.createElement('textarea')
    input.value = url
    input.setAttribute('readonly', '')
    input.style.position = 'fixed'
    input.style.opacity = '0'
    document.body.append(input)
    input.select()
    try {
      document.execCommand('copy')
      showToast('MCP 地址已复制')
    } catch {
      showToast('复制失败，请手动选择地址复制')
    }
    input.remove()
  }
}

/* ── Bootstrap ─────────────────────────────────────────── */

function bindUiEvents() {
  for (const button of tabs) {
    button.addEventListener('click', () => switchTab(button.dataset.tab, false))
  }

  els.speakBtn.addEventListener('click', openSpeechModal)
  els.speechCancelBtn.addEventListener('click', closeSpeechModal)
  els.speechCloseBtn.addEventListener('click', closeSpeechModal)
  els.speechInput.addEventListener('input', updateSpeechControls)
  els.speechInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      closeSpeechModal()
      return
    }
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault()
      void submitSpeech()
    }
  })
  els.speechModal.addEventListener('click', (event) => {
    if (event.target === els.speechModal) closeSpeechModal()
  })
  els.speechSendBtn.addEventListener('click', () => void submitSpeech())

  els.undoApproveBtn.addEventListener('click', () => void respondUndo(true))
  els.undoDenyBtn.addEventListener('click', () => void respondUndo(false))

  els.copyMcpBtn.addEventListener('click', () => void copyMcpUrl())

  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !els.speechModal.hidden) {
      closeSpeechModal()
    }
  })
  window.addEventListener('resize', () => resizeCanvas())
  window.addEventListener('beforeunload', () => {
    if (state.animFrame) cancelAnimationFrame(state.animFrame)
    state.sse?.close()
  })
  if ('ResizeObserver' in window) {
    const observer = new ResizeObserver(() => resizeCanvas())
    observer.observe(els.canvas)
  }
}

async function init() {
  bindUiEvents()
  bindCanvasEvents()
  setConnectionState(false)

  try {
    const [configRes, stateRes] = await Promise.all([fetch('/api/config'), fetch('/api/state', { cache: 'no-store' })])
    if (!configRes.ok || !stateRes.ok) throw new Error('服务暂时不可用')
    state.config = await configRes.json()
    const initial = await stateRes.json()
    state.game = initial.game ?? null

    renderConfig()
    syncWinAnimation()
    renderAll()
    resizeCanvas()
    if (initial.pendingUndo) syncPendingUndo(initial.pendingUndo)

    if (document.fonts?.ready) void document.fonts.ready.then(() => resizeCanvas())
    connectEvents()
  } catch (error) {
    console.error('[wuziqi] init failed', error)
    setConnectionState(false)
    const label = els.sseState.querySelector('span')
    if (label) label.textContent = '连接失败'
    els.statusText.textContent = '无法连接到五子棋服务，请确认服务已启动后刷新页面。'
    showToast('初始化失败，请刷新重试', 3200)
    resizeCanvas()
  }
}

void init()