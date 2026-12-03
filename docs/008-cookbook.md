# 008 开发手册

*最后核对：2026-12-02*

*本篇按本仓库实际实现核对；与上游官方文档的差异见文末「本仓库的实现差异」。*

这本手册讲怎么扩展 dsh-superagent。它用 [001 领域模型](001-domain.md) 和 [002 授权](002-authorization.md) 里的术语，以及 [007 架构](007-architecture.md) 里的组件。

## 新增一个来源

这个例子实现一个叫 `webhook` 的来源种类：用一个虚构的命令行 `hookq` 读一个想象出来的消息队列，再把消息转成触发。其他接口都是 dsh-superagent 的一部分。

实现有四件事：翻译事件、定义接收与授权规则、提供回复和上下文、维护轮询循环。下面按顺序搭这些部件。

例子假定这个 CLI 契约：

- `hookq pull --after <n> --json` 打印位置 `n` 之后的消息，旧的在前：`{"me": "<agent 在队列里的 id>", "items": […], "next": <位置>}`。一条 item 有 `id`、`conversation`、`thread`（开启该线程的消息 id，在那条消息上缺省）、`sender`（含 `id` 和 `bot`）、`mentions_me`、`text`、`at`、`url`。
- `hookq reply --conversation <id> --to <消息 id> --key <key> --text <文本>` 在某条消息下回复，每个 key 只回一次。对话已删除时在标准错误返回 `{"error": {"code": 410, "message": "…"}}`。
- `hookq thread --conversation <id> --root <消息 id> --json`，可带 `--after <cursor>` 翻页，打印线程的一页，旧的在前：`{"items": […], "next": "<cursor>"}`，最后一页没有 `next`。

把种类和它的插件条目放进 `src/sources/webhook.ts`，照着 `src/sources/github.ts` 写。来源变大时，把翻译、渠道和轮询代码拆成独立模块，像 `src/sources/github.ts` 那样。

### 1. 把事件映射到领域

写代码前先把映射定下来。触发 id、线程 id 和渠道地址都会持久化，以后改就可能和已有记录断开。

| 概念 | webhook 队列里 |
| --- | --- |
| 触发 | 一条消息 |
| 线程 | 一条消息加同一对话里对它的回复：`<conversation>:<第一条消息 id>` |
| 操作者 | 发送者在队列里的 id，白名单也这么写 |
| 渠道地址 | 回复落在哪个对话、哪条消息下 |
| 接收范围 | 一个对话，在准入表里有自己一行 |

### 2. 配置：schema、字段、事实与健康

模块先导入后面要用的东西：

```ts
import type { Context } from '@deepseek-ai/cordis'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { key, threadKey, type OutboundMessage, type Trigger } from '../core/index.ts'
import { CliError } from '../infra/commands.ts'
import { KV } from '../kv.ts'
import { health, sourceContext, type SourceContext } from './host.ts'
import type { SourceKind } from './kind.ts'
```

```ts
const ConfigSchema = z.object({
  conversations: z.array(z.object({
    id: z.string().regex(/^[a-z0-9-]+$/),
    listen: z.enum(['mentions', 'all']),
  }).strict()).default([]),
  pollSeconds: z.number().int().min(10).max(3600).default(30),
}).strict()
export type WebhookConfig = z.infer<typeof ConfigSchema>

export const webhookKind: SourceKind<WebhookConfig> = {
  kind: 'webhook',
  title: { zh: 'Webhook 队列', en: 'Webhook queue' },
  description: { zh: '接收 webhook 队列里下列对话的消息。', en: 'Receives the messages of these conversations from the webhook queue.' },
  schema: ConfigSchema,
  fields: [
    { key: 'conversations', type: 'rows', label: { zh: '接收的对话', en: 'Conversations' }, columns: [
      { key: 'id', type: 'text', label: { zh: '对话', en: 'Conversation' }, pattern: '[a-z0-9-]+' },
      { key: 'listen', type: 'select', label: { zh: '接收', en: 'Receive' }, options: [
        { value: 'mentions', label: { zh: '仅 @', en: '@ only' } }, { value: 'all', label: { zh: '全部消息', en: 'All' } }] },
    ] },
    { key: 'pollSeconds', type: 'number', advanced: true, min: 10, max: 3600,
      label: { zh: '轮询间隔 / 秒', en: 'Polling interval / seconds' } },
  ],
  health: ['webhook'],
  // find、scope、channel、threadContext、policy、environment 在后续步骤补。
}
```

- `kind` 是稳定的来源 id。它出现在触发的 `source`、线程键前缀、`source:webhook` 设置块和来源策略里。
- `schema` 校验已存配置并给默认值。操作者保存实例之前，注册表会按这些默认值建一个启用的实例。默认值要什么都收不到；这个例子的默认是空对话列表。
- `fields` 生成来源设置表单，不用写面板代码。`rows` 字段按第一列作键编辑条目；`advanced` 收起不常用设置。来源能把 id 解析成显示名时实现 `refreshLabels`，把名字存进 `KV.sources.labels(kind)`；带 `choose` 和 `refresh` 的列就能提供这些名字。
- 可选的 `facts(deployment)` 显示设置推导出来的值，比如某个 CLI 背后的账号。目前 setup 只检查 `SETUP_FIELDS` 里的 GitHub 字段，所以这个例子不给 facts。
- `health` 声明该来源的健康条目，初始是 `starting`。注册会占用每个名字，并拒绝与 `runtime`、`reply`、`worker` 或效果种类冲突。用种类名，`sync:<id>` 留给策略同步。`error` 会让状态脚本退出 2、每小时巡检通知操作者，所以只在可能需要人处理时才报。

### 3. 把消息翻译成触发

转换之前先校验 CLI 响应：

```ts
/** 一条消息，按 `hookq pull` 和 `hookq thread` 打印的样子。 */
const MessageSchema = z.looseObject({
  id: z.string().min(1), conversation: z.string().min(1), thread: z.string().optional(),
  sender: z.looseObject({ id: z.string(), bot: z.boolean().default(false) }), mentions_me: z.boolean().default(false),
  text: z.string(), at: z.string(), url: z.string().optional(),
})
type QueueMessage = z.infer<typeof MessageSchema>
/** `hookq pull` 的应答（items 逐条读）和 `hookq thread` 的应答。 */
const PageSchema = z.looseObject({ me: z.string(), items: z.array(z.unknown()), next: z.number().int() })
const ThreadPageSchema = z.looseObject({ items: z.array(MessageSchema), next: z.string().optional() })
```

```ts
/** 一条队列消息的触发；agent 自己的消息不产生触发。 */
export function webhookTrigger(message: QueueMessage, me: string): Trigger | undefined {
  if (message.sender.id === me) return undefined
  const thread = `${message.conversation}:${message.thread ?? message.id}`
  return {
    id: key('webhook', message.id),
    source: 'webhook',
    threads: [{ source: 'webhook', id: thread }],
    actor: { source: 'webhook', id: message.sender.id },
    human: !message.sender.bot,
    ...(message.mentions_me ? { addressed: 'mention' as const } : {}),
    at: message.at,
    text: message.text,
    channel: { source: 'webhook', thread: `webhook:${thread}`,
      address: { conversation: message.conversation, message: message.id, ...(message.url ? { url: message.url } : {}) } },
    ...(message.url ? { url: message.url } : {}),
    meta: { conversation: message.conversation, messageId: message.id, root: message.thread ?? message.id },
  }
}
```

- **稳定 id。** 用 `key` 从队列 id 推出触发 id。`Engine.receive` 对已存 id 返回 `duplicate`，重复接单只建一张工单，所以重读消息是安全的。要把编辑当成新事件，就在 id 里带上编辑版本，GitHub 用评论的 `updated_at` 这么做。
- **线程。** 第一个线程是主线程，拥有评估。附加线程加关联上下文。id 由来源决定，完整键是 `webhook:<id>`。
- **发送者。** `actor` 用来源原生 id。机器人、CI 设 `human: false`。名单上的机器人只能成为推断候选。空操作者 id（比如 CI）走“不在名单、未指向”的准入格。只有消息真的指向 agent 时才设 `addressed` 为 `mention` 或 `direct`，这样白名单上的人才能拿到明确强度。agent 自己的消息永不产生触发。
- **回复目的地与元数据。** `channel` 说明回复去哪；`url` 链到源消息。`channel.thread` 给消息分组以有序投递：同一工单后面的消息要等前面的，直到前面连续失败三次；别的工单不用等。来源相关字段放 `meta`，比如接收对话和线程根。`meta` 和 `text` 都是不可信数据，不是授权。

agent 可以通过 `orchestrator_read trigger/<id>` 和 `thread/<key>` 读新种类，看到消息文本、去向和邻近触发。新种类不会自动获得内置技能、原服务记录的资源或 PR 绑定。

文本搜索不用额外代码。只有人们会用来源特有引用（消息 id、URL、`#12`）时才实现 `find(query)`，返回这些引用指向的线程键和搜索词：

```ts
  find: query => ({ threads: [], terms: [...new Set(query.match(/\bm[0-9]+\b/g) ?? [])] }),
```

这里查询里的队列消息 id（比如 `m42`）会拿去搜触发。

### 4. 来源接收什么：范围

```ts
  scope({ meta }, config) {
    const conversation = config.conversations.find(item => item.id === meta.conversation)
    if (!conversation) return { listened: false, reason: 'conversation_not_listed' }
    return { listened: true, observed: conversation.listen === 'all', row: conversation.id }
  },
```

每条进来的触发，Engine 都通过 `SourceRegistry` 调 `scope`。范围外的消息按过滤保存并带原因，不建线程。别在轮询循环里悄悄丢掉，要交给 `receive`，面板才能解释为什么被过滤。

`observed: true` 表示来源在该范围接收未指向消息，允许为它们做准入表判断。`row` 对应准入行。

重新校验会用授权里存的元数据调 `scope`。让它只依赖 `meta` 和配置。恢复要求 `listened`，不要求 `observed`。没有 `scope` 的种类，产生的每条触发都接收，但什么都不观察。

### 5. 回复：渠道

```ts
  channel: {
    allowed: (address, config) => config.conversations.some(item => item.id === address.conversation),
    send: sendWebhook,
    link: address => ({ url: address.url ?? '',
      label: { zh: `Webhook 对话 ${address.conversation}`, en: `Webhook conversation ${address.conversation}` } }),
  },
```

```ts
export async function sendWebhook(host: Pick<SourceContext, 'commands'>, message: OutboundMessage): Promise<'sent' | 'gone'> {
  const { conversation, message: to } = message.channel.address
  if (!conversation || !to) throw new Error('Missing webhook reply target')
  try {
    await host.commands.run('hookq', ['reply', '--conversation', conversation, '--to', to, '--key', message.id,
      '--text', message.text])
    return 'sent'
  } catch (error) {
    if (error instanceof CliError && error.code === 410) return 'gone'
    throw error
  }
}
```

- **幂等发送。** Outbox 调 `SourceRegistry.send`，后者调 `channel.send`。来源插件卸载期间消息等待。远端收到后发送才失败的情况是可能的，所以重试不能重复消息。用 `message.id` 当幂等键：`hookq` 支持 `--key`；GitHub 存隐藏评论标记。
- **永久失败与可重试失败。** 成功返回 `sent`；只有投递永久不可能时才返回 `gone`，比如例子里的 410。gone 消息按丢弃保留，不再排队，会出现在 `GET sources` 和来源页。其他失败直接抛，Outbox 5 秒后重试，翻倍到 300 秒。`CliError.code` 是 CLI 输出里报的码。
- **允许的目的地。** `allowed(address, config)` 只查已存地址和当前配置。需要的事实都放进地址里，比如记录该群是不是私聊。不再监听的会话被丢弃；来源关闭时消息等待。没有 `allowed` 时，来源启用期间所有地址都允许。
- **链接。** `link(address, links)` 返回面板通过 `SourceRegistry.link` 显示的 URL 和标签。

### 6. 研判用的线程上下文

```ts
  threadContext: {
    messageId: trigger => String(trigger.meta.messageId ?? ''),
    // 队列线程是平的：根消息和它回复的那条消息都在第一页，GitHub 也是这样。
    read: async (commands, trigger, _part, cursor) => {
      const page = ThreadPageSchema.parse(JSON.parse(await commands.run('hookq', ['thread', '--conversation',
        String(trigger.meta.conversation), '--root', String(trigger.meta.root), '--json', ...(cursor ? ['--after', cursor] : [])])))
      const messages = page.items.map(item => ({ id: item.id, from: item.sender.id, at: item.at, text: item.text,
        ...(item.sender.bot ? { bot: true as const } : {}), ...(item.url ? { url: item.url } : {}) }))
      return { messages, ...(page.next ? { next: page.next } : {}), body: { messages } }
    },
  },
```

主动研判需要触发周围的对话。`orchestrator_eval` 读初始窗口，`orchestrator_eval_read` 翻页、读根或父消息。实现可选的 `threadContext` 接口来提供：

- `read(commands, trigger, part, cursor, config)` 返回 `ContextPart`。`messages` 用 `ContextMessage`：`{id, from, at, text}`，加适用的 `bot`、`deleted`、`reply_to`、`url`、`path`、`line`。最后一页省略 `next`。`body` 是展示给研判 Session 的内容，这里就是同一批消息。可选 `status` 描述特殊结果。`part` 是 `thread`、`root` 或 `parent`。
- `messageId(trigger)` 在其中找到触发自己的那条消息。
- `images(text)` 和 `image(…)` 给消息带图的种类用，本例略去。

没有 `threadContext` 的种类，研判拿不到线程上下文；触发自己的文本仍可读。

消息会回复更早的消息时，加 `repliesTo(trigger)`，返回对应触发 id，让跟进通知和 worker 输入能显示被回复的消息（如果存了）。比如 `hookq` 提供 `reply_to`、翻译时存进 `meta.replyTo`：

```ts
  repliesTo: trigger => typeof trigger.meta.replyTo === 'string' ? key('webhook', trigger.meta.replyTo) : undefined,
```

### 7. 谁可以提需求：来源在策略里的部分

```ts
  policy: {
    schema: z.object({ allowed: z.array(z.object({ id: z.string().min(1), name: z.string().trim().max(100).optional() }).strict())
      .default([]) }).strict(),
    fields: [{ key: 'allowed', type: 'rows', label: { zh: '能发起工作的发送者', en: 'Senders who may originate work' }, columns: [
      { key: 'id', type: 'text', label: { zh: '发送者', en: 'Sender' } },
      { key: 'name', type: 'text', label: { zh: '名字', en: 'Name' }, optional: true }] }],
    explicit: { zh: '名单里的人在消息里 @ 智能体。', en: 'Someone on the list mentions the agent in a message.' },
    rows: stored => ConfigSchema.parse(stored).conversations.map(conversation => {
      const all = conversation.listen === 'all'
      return { id: conversation.id, label: conversation.id, note: all ? { zh: '全部消息', en: 'All' } : { zh: '仅 @', en: '@ only' },
        cells: { listedUnaddressed: all, unlistedAddressed: true, unlistedUnaddressed: all } }
    }),
  },
```

- `schema` 校验来源策略，含 `allowed` 发送者 id。id 比较不区分大小写。准入表另做校验，跨种类共用。这部分存在 `policy.sources.webhook`，计入策略版本。
- `fields` 在 **评估 → 各来源** 下生成表单，以 `allowed` 开头。`explicit` 解释怎么指向 agent。可选 `unnamed: {person, bot}` 给不透明 id 提供显示标签；本例省掉，因为队列 id 本来可读。
- `rows(config)` 列准入范围和可用格。每行 id 必须和 `scope` 返回的 `row` 一致。只有来源观察未指向消息时，那些格才可用。没有 `rows` 的种类用默认格。
- 可选 `bots` 列可成推断候选的机器人，条目形状同 `allowed`；不写就一个机器人都不准入。
- 可选 `sync: {label, ready(part), run(host, part, signal)}` 在启动和 **立即同步** 时刷新成员。QQ 用群成员。失败显示在 `sync:<id>`，一分钟后重试，翻倍到一小时直到成功。

### 8. 给执行器的变量

```ts
  environment: {
    variables: [{ key: 'DSH_SUPERAGENT_WEBHOOK_CONVERSATION', description: {
      zh: '接下工单的 webhook 对话；工单不是从这个来源来的时为空',
      en: 'The webhook conversation that started the ticket; empty when the ticket did not start on this Source' } }],
    values: ({ trigger }) => ({
      DSH_SUPERAGENT_WEBHOOK_CONVERSATION: trigger?.source === 'webhook' ? String(trigger.meta.conversation ?? '') : '' }),
  },
```

即使来源禁用，执行设置也会在准备命令旁显示声明的 `variables`。启用期间，`values` 按部署、配置和起始触发给工单专属值。

准备命令读环境变量；worker 在指令里读它们的值。用 `DSH_SUPERAGENT_<KIND>_…` 前缀，别的来源来的工单返回空值，绝不带凭据。

### 9. 插件条目与循环

```ts
export const name = 'dsh-superagent-webhook'
export const inject = ['orchestrator']
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.orchestrator.sources.register(webhookKind), 'webhook: source kind')
  ctx.effect(() => {
    const source = sourceContext(ctx.orchestrator, webhookKind)
    const controller = new AbortController()
    // DSH 遇到未处理的 rejection 会结束进程，所以逃出循环的失败要变成来源健康。
    const running = watch(source, controller.signal)
      .catch((error: unknown) => { source.report('webhook', { state: 'error', detail: String(error) }) })
    return async () => { controller.abort(); await running }
  })
}
```

插件注入 `orchestrator`。第一个 effect 注册种类，销毁时注销。第二个用 `SourceContext` 跑轮询循环；销毁时中止并等待结束，应用停止或重启时也一样。

```ts
async function watch(ctx: SourceContext, signal: AbortSignal): Promise<void> {
  await ctx.ready
  // 设置把账号解析完会重启 dsh-superagent；在此之前来源什么都不读。
  if (!ctx.configured()) { ctx.report('webhook', health('paused', 'setupPending')); return }
  let failures = 0
  while (!signal.aborted) {
    const config = ctx.config<WebhookConfig>('webhook')
    if (!config) ctx.report('webhook', health('paused', 'sourceOff'))
    else {
      const at = new Date().toISOString()
      try {
        const { read, unreadable } = await pollQueue(ctx, signal)
        failures = 0
        ctx.report('webhook', { state: 'ready', detail: `${read} messages, ${unreadable} unreadable`, at })
      } catch (error) {
        failures += 1
        // 一次网络失败下一轮重试；连续三次才需要人。
        if (!signal.aborted && failures >= 3) {
          ctx.report('webhook', health('error', 'pollFailures', { count: String(failures), error: String(error) }))
        }
      }
    }
    await delay((config?.pollSeconds ?? 30) * 1000, undefined, { signal }).catch(() => {})
  }
}

/** 读完游标之后的队列，逐条收进来，再把游标挪过去。 */
export async function pollQueue(ctx: SourceContext, signal: AbortSignal): Promise<{ read: number; unreadable: number }> {
  const after = ctx.state.get(KV.webhook.cursor) ?? 0
  const output = await ctx.commands.withSignal(signal).run('hookq', ['pull', '--after', String(after), '--json'])
  const page = PageSchema.parse(JSON.parse(output))
  let unreadable = 0
  for (const item of page.items) {
    if (signal.aborted) throw new Error('The webhook Source stopped during the read')
    const message = MessageSchema.safeParse(item)
    if (!message.success) { unreadable++; continue }
    const trigger = webhookTrigger(message.data, page.me)
    if (!trigger) continue
    await ctx.receive(trigger)
    const conversation = { label: { zh: '对话', en: 'Conversation' }, value: message.data.conversation }
    for (const ref of trigger.threads) ctx.threads.describe(threadKey(ref), { facts: { conversation } })
  }
  ctx.state.set(KV.webhook.cursor, page.next)
  return { read: page.items.length, unreadable }
}
```

- **设置与开关。** 等 `ctx.ready`；`ctx.configured()` 为 false 时什么都不读。每轮重读 `ctx.config(kind)`：来源关闭时它是 undefined。
- **游标。** 读取位置存在 `ctx.state`，键在 `KV`（`src/kv.ts`）里用类型化条目声明，比如 `webhook: {cursor: record<number>('webhook-cursor')}`。`tests/store.spec.ts` 要求键字面量只出现在那个注册表里。外部包可以用导出的 `record` 和 `family` 定义键。设 `undefined` 删除记录；`ctx.atomic` 把写入放进一个事务。

  只在覆盖到的触发全部存储之后才推进游标。中途打断的轮次游标不动；稳定 id 让重放安全。时间戳游标用 `src/sources/poll.ts` 的 `cursorAt(started)`，它减五秒给远端迟写留余量。
- **线程元数据。** 收到触发后调 `ctx.threads.describe(key, {label, url, facts})` 填显示信息。`ctx.threads.patch(key, meta)` 转给 `threads.patchMeta`，设置来源拥有的键，值为 `undefined` 时删除。两者都忽略不存在的线程，包括被过滤触发的线程。
- **逐条错误。** 统计畸形条目后继续，不要整批失败。`src/infra/commands.ts` 的 `validItems(item, list, tally)` 支持这种模式。独立轮询的线程用 `src/sources/poll.ts` 的 `pollThreads`，它把每次失败记成 `pollError`。它的 `polled` 谓词保留在订线程，以及最后一次触发和工单结束这两者较晚者之后两周。
- **健康。** 只通过 `ctx.report` 写已声明条目。`health(state, code, values)` 提供固定文案，如 `setupPending`、`sourceOff`、`pollFailures`。先数连续失败，再报 `error`。
- **中止。** 把 signal 传给 `ctx.commands.withSignal(signal)` 和 `delay`，并在条目之间检查，停止或重启能立刻结束循环。

这个例子不发来源主动通知；需要的话调 `ctx.notify`，Outbox 会像其他回复一样投递。

它也不把线程绑到工单完成。只有来源的线程生命周期决定工作是否完成时才用 `ctx.tickets.bindThread` 和 `threadClosed`（GitHub PR 就是这样）。工单何时结束仍由 Engine 决定。

### 10. 注册插件

在 `tsdown.config.ts` 里把模块建独立入口：

```ts
entry: { index: 'src/index.ts', 'github-watch': 'src/sources/github.ts',
  'webhook-watch': 'src/sources/webhook.ts' },
```

然后在 `package.json` 的 `exports` 里加 `"./webhook-watch": "./lib/webhook-watch.js"` 导出构建产物，把插件加进 bundle 的 `cordis.patch.yml` 的 `insert` 列表。聊天来源按本仓惯例默认开：

```yaml
    - id: dsh-superagent-webhook
      name: dsh-superagent/webhook-watch
```

默认开的前提是空配置不把宿主拖下水：像 `src/sources/qq.ts` 那样用 `waitForConfig` 把循环停泊在缺凭据状态（来源页显示 `setupPending` 并点名缺哪个字段），凭据填好再连，全程不连网。要关掉就在某个 profile 的 `cordis.patch.yml` 里写 `id: dsh-superagent-webhook` 加 `disabled: true`，构建并重启。新来源会出现在来源设置和 **评估 → 各来源** 下。

把它的模块和测试加进 [007 架构](007-architecture.md) 的模块表和测试表；`tests/docs.spec.ts` 检查两张索引是否完整。

### 11. 测试

照 `tests/sources.spec.ts` 的写法建 `tests/webhook.spec.ts`：临时目录里的真 Store、带 `HealthBoard` 的 `SourceRegistry`、用替身端口搭的 Engine，以及 `sourceContextOf` 出来的 `SourceContext`。

通过 spy `Commands.run` 来模拟 CLI 调用；也要 spy `withSignal`，因为它通常返回新的 `Commands` 实例。

```ts
function host(overrides: Partial<SourceContextDeps> = {}) {
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'webhook-')), 'db.sqlite'))
  store.saveSettings(SettingsSchema.parse({
    sources: { webhook: { enabled: true, config: { conversations: [{ id: 'ops', listen: 'mentions' }] } } },
    policy: { sources: { webhook: { allowed: [{ id: 'alice' }] } } },
  }))
  // 注册表把种类的健康条目占用在 board 上，测试从那里读。
  const board = new HealthBoard()
  const sources = new SourceRegistry(() => store.settings(), board)
  sources.register(webhookKind)
  const engine = new Engine({ repo: store, scope: sources, policy: () => settingsPolicy(store.settings(), sources),
    assessor: { request: vi.fn() }, executor: { start: vi.fn(), deliver: vi.fn(), stop: vi.fn() },
    outbox: { send: vi.fn(), status: () => undefined, withdraw: vi.fn() } })
  const commands = new Commands(() => testDeployment(), {}, new AbortController().signal)
  const receive = vi.fn((trigger: Trigger) => { const result = engine.receive(trigger); engine.evaluateDue(); return result })
  // 来源自己的通知进 outbox，这里只保留回执，不发任何东西。
  const deps: SourceContextDeps = { store, engine, outbox: { send: message => { store.receipts.add(message) } }, commands, sources,
    deployment: testDeployment(), ready: Promise.resolve(), configured: () => true, receive, ...overrides }
  return { ...deps, store, engine, commands, receive, health: board.all, ctx: sourceContextOf(deps, webhookKind) }
}
/** `hookq` 应答的队列。 */
function queue(h: ReturnType<typeof host>, answer: () => unknown) {
  vi.spyOn(h.commands, 'withSignal').mockReturnValue(h.commands)
  return vi.spyOn(h.commands, 'run').mockImplementation(async () => JSON.stringify(answer()))
}

it('takes in what the queue holds after the cursor, once, and moves the cursor after it', async () => {
  const h = host()
  queue(h, () => ({ me: 'agent', items: [message('m1'), { id: 'broken' }, message('m2', { conversation: 'elsewhere' })], next: 3 }))
  expect(await pollQueue(h.ctx, new AbortController().signal)).toEqual({ read: 3, unreadable: 1 })
  expect(await h.receive.mock.results[0]!.value).toBe('stored')
  expect(await h.receive.mock.results[1]!.value).toBe('filtered')
  expect(h.store.get(KV.webhook.cursor)).toBe(3)
  // 白名单上的人 @ 了 agent，构成明确请求。
  expect(h.engine.candidate(key('webhook', 'm1'))?.strength).toBe('explicit')
  await pollQueue(h.ctx, new AbortController().signal)
  expect(await h.receive.mock.results[2]!.value).toBe('duplicate')
  h.store.close()
})
```

`message(id, fields)` 造一条队列项。至少覆盖：

- 翻译：稳定 id、线程、操作者、`human` 和 `addressed`，agent 自己的消息不产生触发；
- 一轮：触发只存一次，范围外一条 `filtered`，游标挪到它们之后，白名单发送者的 @ 研判为 `explicit`；
- 被打断的一轮保持游标不动；
- `send`：`sent`、只有 410 才 `gone`、其他失败抛错，CLI 错误用 `commandError` 构造；
- 线程上下文：一页消息和下一页游标，按 `tests/registry.spec.ts` 通过 `SourceRegistry.threadContext` 读种类线程的方式；
- 插件：`apply` 注册种类，setup 等待时报 `setupPending`，销毁函数注销种类，逃出循环的失败变成来源健康而不是未处理 rejection；
- 来源在策略里的部分和准入行，按 `tests/registry.spec.ts` 和 `tests/policy.spec.ts` 检查 GitHub 来源的方式。

### 检查清单

1. 映射触发、线程、操作者、渠道地址和接收范围。
2. 写种类：`schema`、`fields`、`health`，setup 能推导出事实的话再加 `facts`。
3. 用稳定 id 把事件翻译成触发，丢掉 agent 自己的消息。
4. 在 `scope` 里只凭 `meta` 决定来源接收什么。
5. 给渠道：`send` 每条消息只发一次，只有会话永远收不到时才答 `gone`。
6. 能读线程就给研判提供线程上下文。
7. 给策略写 `allowed` 和准入行。
8. 注册执行环境变量。
9. 写插件入口和循环：等 setup、跟随开关、在 `receive` 之后挪游标、逐条保留错误、报健康、可中止；游标键写进 `KV`。
10. 加构建入口、导出和 `cordis.patch.yml` 插入项，并把模块和测试列进 007 的表。
11. 照 `tests/sources.spec.ts` 测其他来源的方式测它。

## 本仓库的实现差异

官方 008 给的是跑通和调试的通用做法。本仓的验证入口具体是这些：

- **三步验证。** `pnpm typecheck`、`pnpm test`、`pnpm build`（`package.json` scripts），CI 跑同一套。
- **文档一致性。** `tests/docs.spec.ts` 校验编号连续、只链更早编号、本地链接可解析、无冲突标记、007 模块表覆盖 `src`、测试表覆盖 `tests`。
- **补丁顺序。** `tests/bundle-patch.spec.ts` 校验 `cordis.patch.yml` 里插件 id 的顺序。
- **审批卡。** `tests/approval-card.spec.ts` 校验各渠道的卡片 JSON、按钮 payload 和批复取用。
- **岗位评测。** `pnpm role:baseline`、`pnpm role:live`、`pnpm role:live:replay`、`pnpm role:observe`（`scripts/role-eval.ts`、`role-live-eval.ts`、`role-live-replay.ts`、`worker-observe.ts`）。
