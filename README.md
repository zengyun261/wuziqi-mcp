# 连珠 · MCP 五子棋

一个用 [`@mastra/mcp`](https://mastra.ai/reference/tools/mcp-server) 构建的 15×15 五子棋服务：你在 3:4 竖屏浏览器 UI 里执黑落子，AI / MCP 客户端执白；对局由 AI 调用 `start_game` 开局，固定由 AI（执白）先手，每一步通过 **MCP 事件通知** 实时同步。界面里还可以点击「发言」给 AI 发消息，AI 也可以调用工具请求悔棋，由你在弹窗里确认。

## 特性

- **只提供最新 MCP 协议**：`2026-07-28`，传输方式为 Streamable HTTP / SSE（`/mcp`），不提供 stdio；2025 版 `initialize` 会收到 `-32022 Unsupported protocol version`。
- **四个 MCP 工具**：`get_game_state`、`start_game`、`make_move`、`request_undo`。
- **带棋局状态的事件通知**：事件名 `game.notification`，只推送需要 AI 反应的用户动作；AI 自己工具调用（开局、落子、请求反悔）的结果直接放在返回值里。发给 AI 的 `event.data` 以及前端 SSE / HTTP 接口返回的通知对象最外层统一为 `source`、`kind`、`persona`、`summary`、`payload`：`payload.items[0]` 是本次通知文本 `{ author, text }`，有对局时 `payload.items[1]`（`author` 为「系统」）额外携带带行列标号的当前棋盘 `text` 与 `turn / status / moveCount / lastMove / winLine / userMoves / aiMoves` 标量字段（`human_message` 例外，只含 `payload.items[0]` 的发言文本，不带棋局数据）；`summary` 与 `text` 以 AI 为“你”、人类为“用户”书写。AI 收到 `human_move` 可直接依据通知里的棋盘选点落子，需要核对完整对局时再调用 `get_game_state`（工具参数可省略 `gameId` 操作当前对局）。界面收到 SSE 通知后从 `GET /api/state` 同步棋盘快照（`boardRows` 为 15 行棋盘字符串，`moveHistory` 为 `["H8黑","G7白"]` 形式的字符串序列）与反悔状态。
- **为 AI 省 token 的对局数据**：`get_game_state` 返回精简对局视图（`gameId`、`aiName`、`turn`、`status`、`boardRows`、`moves`、`lastMove`、`winLine`），`boardRows` 是 15 行 `./X/O` 棋盘字符串，`moves` 是落子序列（如 `["H8黑","G7白"]`，黑=用户、白=AI）；`start_game` / `make_move` 只返回不含棋盘的极简结果；全链路不再下发棋盘矩阵、落子时间、创建/更新时间戳。
- **会话区分**：`.env` 中的 `PERSONA` 写入前端通知与界面标识；订阅事件时可传 `persona` 过滤，由服务端匹配。
- **AI 开局与发言**：没有「新对局」按钮。对局由 AI 调用 `start_game({ name })` 开始，`name` 是 AI 的名字，会显示在界面上；点击「发言」弹窗输入文字，确认后以 `human_message` 事件通知 AI（最多 300 字，没有对局时也可以发言）。
- **反悔确认**：AI 调用 `request_undo` 后前端弹窗询问玩家；同意后撤回到 AI 上一手之前（该手被移除，重新轮到 AI），拒绝则保持原状。
- **3:4 竖屏 UI**：Canvas 木纹棋盘、落子预览、最后一手标记、胜利连线流光、实时事件流（可展开通知 JSON）、落子记录、MCP 地址一键复制；AI 鼠标指针常驻在 AI 名字右下方，AI 落子时会滑向落点、触发点击涟漪和落子动画，落子结束后指针移回名字右下方原位继续显示。
- **示例 AI 客户端**：`scripts/ai-player.ts`，无需 LLM 密钥，用启发式策略通过 MCP 事件自动开局、应手、根据玩家发言请求悔棋或重新开局。

## 快速开始

```bash
bun install
bun run start
```

打开 <http://127.0.0.1:3000>。此时没有对局，棋盘上会提示等待 AI 开局；在另一个终端启动示例 AI 客户端：

```bash
bun run ai:demo
```

示例 AI 连接后会订阅事件、发现没有对局，并用 `start_game` 自动开局（默认名字「小弈」，可用 `AI_NAME` 覆盖）：

```bash
AI_NAME=小白 bun run ai:demo
```

之后在 UI 棋盘上点击交叉点即可落子。接真实 MCP 客户端时，同样由客户端调用 `start_game` 开局。

`.env`（参考 `.env.example`）：

```dotenv
# 当前服务实例的会话标识，会写入每条 MCP 事件的 persona 字段
PERSONA=wuziqi-main

HOST=127.0.0.1
PORT=3000
```

需要局域网或容器访问时把 `HOST` 改为 `0.0.0.0`。服务默认无鉴权，只建议在本机或可信网络内使用。

## MCP 接入

- 端点：`http://127.0.0.1:3000/mcp`
- 协议：`2026-07-28`（Streamable HTTP；事件订阅使用 `events/stream` 的 SSE 长连接）
- 不支持：stdio、旧版 HTTP+SSE 传输、2025 协议握手

真实 AI 客户端连接到 `/mcp` 后，服务端 `instructions` 会告诉模型完整流程：订阅 `game.notification` → 先 `get_game_state`（返回 `{ game: null }` 表示还没有对局）就调用 `start_game({ name: "AI 名字" })`（开局结果在返回值里，不另发 MCP 事件）→ `start_game` 固定由 AI 先手（`turn === "ai"`），立即 `make_move`（空棋盘可先下中心 H8）；之后收到 `human_move` 与 `ai_move` 交替推进；收到 `human_move` 后直接看通知 `payload.items` 里的系统棋局条目（带行列标号的棋盘和 `turn` 等字段），若 `turn === "ai"` 据此选点调用 `make_move`（落子结果在返回值里，不另发 MCP 事件；需要核对落子序列时可调用 `get_game_state`）→ 收到 `human_message` 按用户发言回应 → 需要悔棋时调用 `request_undo`（返回值表示请求已发送），等待 `undo_approved` 或 `undo_denied`。通知文本中的“你”指 AI，“用户”指人类玩家。

### 工具

| 工具 | 输入 | 说明 |
| --- | --- | --- |
| `get_game_state` | `{ gameId?: string }` | 返回 `{ game }` 精简对局：`gameId`、`aiName`、`turn`、`status`、`boardRows`（15 行 `./X/O` 棋盘字符串）、`moves`（落子序列，如 `["H8黑","G7白"]`）、`lastMove`、`winLine`；没有对局时 `{ game: null }`。省略 `gameId` 时取当前对局。事件通知已附带当前棋盘，此工具用于核对状态或开局后查看棋盘。 |
| `start_game` | `{ name: string }` | AI 开局或重新开局；`name` 必填，trim 后 1–24 个字符，会显示在前端。固定由 AI（执白）先手；旧对局和未处理的反悔请求会被清除。返回不含棋盘的极简 `{ game }`（`turn` 恒为 `"ai"`，需立即落子；需要棋盘用 `get_game_state`），不发送 MCP 事件（只同步前端 SSE）。 |
| `make_move` | `{ gameId?: string, coord: string }` | AI 以白棋（O）落子，`coord` 如 `"H8"`（H8 是棋盘正中心）。仅当 `turn === "ai"` 且没有待处理反悔请求时允许；返回不含棋盘的极简 `{ game }`（含 `turn`、`status`、`lastMove`，获胜时含 `winLine`），不发送 MCP 事件（只同步前端 SSE）。 |
| `request_undo` | `{ gameId?: string }` | AI 请求撤回自己的上一手。仅当最后一步是 AI 落子且没有待处理请求时允许。返回 `{ status: "pending", moveCoord }`，不发送 MCP 事件；前端通过 SSE 弹窗询问用户，待处理期间不能落子。 |

对局规则：15×15，无禁手，横 / 竖 / 斜任意方向连成五子或以上获胜；人类执黑（`X`），AI 执白（`O`）；每局固定由 AI（执白）先手，人类执黑后手。

坐标：所有工具参数、返回值和通知统一使用坐标字符串，如 `"H8"`（**H8 是棋盘正中心**）；列 `A–O` 从左到右，行 `15–1` 从上到下（15 在最上面，1 在最下面）。

### 订阅事件

```ts
import { MCPClient } from '@mastra/mcp'

const mcp = new MCPClient({
  servers: { wuziqi: { url: new URL('http://127.0.0.1:3000/mcp') } },
})

const sub = await mcp.events.subscribe(
  'wuziqi',
  'game.notification',
  { persona: 'wuziqi-main' }, // 可省略；也可加 gameId 只订阅某一局
  { delivery: 'push' },
)

for await (const event of sub) {
  const notice = event.data // { source, kind, persona, summary, payload: { items: [...] } }
  console.log(notice.kind, notice.summary)
}
```

`events.list('wuziqi')` 可查看事件定义与 schema。MCP Events（SEP-3415）在 `@mastra/mcp` 中仍标记为实验性扩展；如果某个客户端不支持该扩展，可以退化为调用 `get_game_state` 轮询，但主要联动方式是事件通知。

## 事件通知对象

通知对象（MCP 事件、前端 SSE 与 HTTP 接口同形），最外层固定为 `source`、`kind`、`persona`、`summary`、`payload`，示例（“你”指 AI，“用户”指人类玩家）：

```json
{
  "source": "wuziqi",
  "kind": "human_move",
  "persona": "wuziqi-main",
  "summary": "用户在 H8 落子，轮到你落子。",
  "payload": {
    "items": [
      { "author": "用户", "text": "用户在 H8 落子，轮到你落子。" },
      {
        "author": "系统",
        "text": "当前棋局状态：进行中，轮到你（AI，白棋 O）落子，共 1 手\n最后一手：H8\n棋盘：\n     A B C D E F G H I J K L M N O\n15   . . . . . . . . . . . . . . .\n…\n 8   . . . . . . . X . . . . . . .\n…\n 1   . . . . . . . . . . . . . . .",
        "turn": "ai",
        "status": "playing",
        "moveCount": 1,
        "lastMove": "H8",
        "userMoves": "H8"
      }
    ]
  }
}
```

说明：`payload.items[0]` 是本次通知文本；有对局时会附加 `payload.items[1]`（`author` 为「系统」）作为棋局状态条目——`text` 是带行号与列标、AI 可直接照着选点的棋盘，同时带 `turn`、`status`、`moveCount`、`lastMove`、`winLine`（获胜时）、`userMoves`（用户黑棋坐标）、`aiMoves`（你白棋坐标）这些标量字段，不含 `gameId`（工具参数省略 `gameId` 时操作当前对局）。`human_message` 通知不带棋局数据，`payload.items` 只有发言文本一项，AI 需要棋盘时调用 `get_game_state`。兼容该格式的 MCP 客户端会把标量字段收进 `item.extra` 拼给模型看，因此 AI 收到 `human_move` 且 `turn=ai` 时可直接选点调用 `make_move`；`get_game_state` 保留用于核对完整状态或开局后查看棋盘。

MCP 线协议中，`@mastra/mcp` 会把该对象放在 `notifications/events/event` 的 `params.data` 中：

```json
{
  "method": "notifications/events/event",
  "params": {
    "eventId": "事件 id",
    "name": "game.notification",
    "timestamp": "ISO 时间戳",
    "data": {
      "source": "wuziqi",
      "kind": "human_move",
      "persona": "wuziqi-main",
      "summary": "用户在 H8 落子，轮到你落子。",
      "payload": {
        "items": [
          { "author": "用户", "text": "用户在 H8 落子，轮到你落子。" },
          { "author": "系统", "text": "当前棋局状态：…（带行列标号的棋盘）", "turn": "ai", "status": "playing", "moveCount": 1, "lastMove": "H8", "userMoves": "H8" }
        ]
      }
    }
  }
}
```

MCP 事件只推送给 AI 需要反应的**玩家动作**：`human_move`、`human_message`、`undo_approved`、`undo_denied`，以及玩家落子直接获胜或平局时的 `game_over`。AI 自己调用工具产生的结果（`start_game` → `game_created`、`make_move` → `ai_move` / `game_over`、`request_undo` → `undo_requested`）直接放在工具返回值里，**不发送 MCP 事件**，只推送给前端 SSE 让界面更新。前端 SSE 与 MCP 事件使用同一套 `kind` 名称。

| `kind` | 触发时机 | 是否发 MCP 事件给 AI |
| --- | --- | --- |
| `game_created` | AI 调用 `start_game` 创建新对局 | 否，结果在 `start_game` 返回值；仅前端 SSE |
| `human_move` | 人类落子且对局继续，轮到 AI；人类直接获胜或平局时发送 `game_over` | 是 |
| `ai_move` | AI 调用 `make_move` 落子且对局继续，轮到人类 | 否，结果在 `make_move` 返回值；仅前端 SSE |
| `game_over` | 任一方连五获胜或棋盘下满平局 | 仅玩家落子直接结束时发；AI 落子结束时只在 `make_move` 返回值与前端 SSE |
| `human_message` | 玩家在 UI 点击「发言」发送文字；调用 `POST /api/message` 触发，没有对局时也可以发送 | 是（只含发言文本，不带棋局数据） |
| `undo_requested` | AI 调用 `request_undo`，等待玩家在弹窗确认 | 否，结果在 `request_undo` 返回值；仅前端 SSE |
| `undo_approved` | 玩家同意反悔，AI 最后一手被撤回，重新轮到 AI | 是 |
| `undo_denied` | 玩家拒绝反悔，棋盘与回合保持不变 | 是 |

前端事件桥 `GET /api/events` 发给浏览器的 SSE 事件（`event: wuziqi`）与 MCP 事件使用同一个通知对象，只含顶层 `source`、`kind`、`persona`、`summary`、`payload`；`POST /api/message` 返回的 `notification` 也是这一结构。界面按 `kind` 触发动画和提示，并通过 `GET /api/state` 获取当前对局快照（`game`）与待处理反悔请求（`pendingUndo`）。

```json
{
  "source": "wuziqi",
  "kind": "human_move",
  "persona": "wuziqi-main",
  "summary": "用户在 H8 落子，轮到你落子。",
  "payload": {
    "items": [
      { "author": "用户", "text": "用户在 H8 落子，轮到你落子。" },
      {
        "author": "系统",
        "text": "当前棋局状态：…（带行列标号的棋盘）",
        "status": "playing",
        "turn": "ai",
        "moveCount": 1,
        "lastMove": "H8",
        "userMoves": "H8"
      }
    ]
  }
}
```

## 前端与 HTTP 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/` | 五子棋前端 UI（3:4 竖屏） |
| `POST` | `/mcp` | MCP Streamable HTTP 端点 |
| `GET` | `/api/config` | `{ persona, source, eventName, protocolVersion, mcpUrl }` |
| `GET` | `/api/state` | `{ persona, game, pendingUndo }`：当前对局与待处理反悔请求；刷新页面后据此恢复反悔弹窗 |
| `POST` | `/api/message` | 玩家发言：`{ text }`（trim 后 1–300 字），推送 `human_message`，返回 `{ ok, persona, notification }` |
| `POST` | `/api/game/move` | 人类落子：`{ gameId?, coord }`（如 `"H8"`，H8 是中心）；有对局时省略 `gameId` 用当前对局 |
| `POST` | `/api/undo/respond` | 玩家回应反悔请求：`{ requestId, approve: boolean }`，返回 `{ ok, persona, approved, game }` |
| `GET` | `/api/events` | 前端 SSE 实时流；可传 `?persona=xxx`，与当前 `PERSONA` 不一致返回 400 |

前端连接 `/api/events?persona=<PERSONA>`，只把当前 `persona` 的通知应用到界面，并在每条通知上显示 `persona` 标签。若要并行运行多个会话，用不同 `PORT` 和 `PERSONA` 启动多个实例即可，通知对象里的 `persona` 可直接用于聚合端区分来源。

### 交互说明

- **开局**：界面没有「新对局」按钮。无对局时棋盘遮罩提示等待 AI 调用 `start_game` 开局；AI 名字显示在对手栏、状态文案、落子记录和结算文案里。
- **发言**：「发言」按钮打开输入弹窗（最多 300 字，`Ctrl/⌘ + Enter` 发送），确认后通知 AI。示例 AI 会把包含「悔棋 / 反悔 / 撤销 / 撤回」的发言转成 `request_undo`；在没有进行中对局时，把「再来 / 重开 / 新局 / 开局 / 开始 / 来一局」转成新的 `start_game`。
- **反悔**：`request_undo` 后弹窗不可用背景点击或 Esc 关闭，只能选择「同意反悔」或「不同意」。同意会移除 AI 最后一手并重算胜负与回合（即使 AI 刚靠这手获胜，也会恢复到可下状态）；拒绝不改棋盘。待处理期间人类和 AI 的落子请求都会返回 409。
- **AI 落子动画**：AI 鼠标指针通过独立的指针层常驻在 AI 名字右下方（不淡入淡出，也不会被棋盘裁剪）。AI 落子时，指针从名字右下方滑向目标交叉点，按下并触发点击涟漪，随后白棋落子；落子稳定后指针移回原位并继续显示。用户落子有轻微弹出动画，胜利连线带流动光点。

示例 AI 收到 `undo_approved` 后会重新获取棋盘并重新落子；收到 `undo_denied` 则等待下一次事件。

## 目录

```text
src/game.ts           棋盘规则、对局状态机、通知对象 schema
src/mcp.ts            MCPServer、工具与事件定义（@mastra/mcp）
src/server.ts         HTTP 服务、/mcp 挂载、前端 API 与 SSE 事件桥
public/               前端 UI（index.html / styles.css / app.js）
scripts/ai-player.ts  通过 MCP 事件自动开局/落子/悔棋的示例 AI 客户端
tests/game.test.ts    规则与状态机测试
```

对局和待处理反悔请求都在内存中，进程重启后会清空。

## 检查

```bash
bun test       # 规则与状态机单元测试
bun check      # 类型检查
```