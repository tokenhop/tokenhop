# 用户与团队:概念

tokenhop 可以作为单用户网关运行(这是它的初始状态),也可以作为面向家庭或小型团队的多用户网关运行。本页解释相关术语:用户、角色、工作区、成员资格、API 密钥、授权(grant)和预算。

下一步:[家庭](/zh-CN/users/households)、[团队](/zh-CN/users/teams)、[安全、密钥与备份](/zh-CN/users/security)、[SSO](/zh-CN/users/sso)、[提供商条款](/zh-CN/users/provider-terms)。

---

## 启用用户与团队

**users & teams** 开关从 v1.1.0 起可用,且**默认关闭**。关闭时,tokenhop 的行为与单用户安装相同,本节介绍的页面和 API 都不存在(返回 404)。例外:**Usage → Budgets** 在开关关闭时也可用,用于工作区预算和 API 密钥预算(参见[预算](#预算))。

开启方法:

1. **先备份你的主密钥。** 打开开关会启用凭据加密和 API 密钥哈希存储。请阅读[安全、密钥与备份](/zh-CN/users/security)。
2. 通过以下两种方式之一开启:
   - **仪表盘:** 以所有者或实例管理员身份打开 **Settings → Instance**,开启 **Users & teams**。tokenhop 会要求你确认,并列出将发生的变化。
   - **环境变量:** 设置 `TOKENHOP_MULTI_USER=on`。该变量优先于仪表盘设置。设置该变量期间,仪表盘开关会被锁定,并显示 "Set by TOKENHOP_MULTI_USER"。
3. **首次开启需重启 tokenhop。** 首次激活会备份你的数据、对 API 密钥做哈希并加密凭据,这些操作只在启动时进行。在重启之前,开关会显示等待重启,tokenhop 仍保持单用户模式。

该变量的有效值为 `on` 和 `off`。任何其他值都会让 tokenhop 在启动时停止。

首次激活之后,仪表盘开关立即生效,无需重启。**关闭** users & teams 永远不会删除任何数据。用户、工作区和成员资格都会保留,再次开启时会恢复。关闭期间,只有所有者和实例管理员可以使用仪表盘。其他用户的会话会失效,因此当存在多个用户或共享工作区时,仪表盘会发出警告。API 密钥保持哈希存储,凭据保持加密。

配置导出/导入和备份恢复永远不会改变这个开关。它只能通过仪表盘开关或环境变量改变。

首次激活时,tokenhop 会创建:

- 一个基于你现有管理员密码的**所有者**账户(用户名 `owner`),
- 一个属于所有者的个人工作区,以及
- 一个名为 **Default** 的共享工作区,归所有者所有。现有的提供商连接、组合和别名会移入其中。现有 API 密钥会成为 Default 中的**服务密钥**,因此你的客户端无需任何改动即可继续使用。

之后,登录页面会要求输入 **Email or username**(邮箱或用户名)和密码。完整的升级说明请参阅[升级](/zh-CN/upgrading)。

---

## 模型概览

```text
instance (one tokenhop server)
 ├─ users ............ owner | admin | user | pending
 │   └─ personal workspace (one per user, only that user is a member)
 └─ shared workspaces  (for example "Default")
     ├─ memberships ... owner | manager | member | viewer
     ├─ connections ... provider accounts and API keys
     ├─ combos, aliases, custom models
     ├─ API keys ...... user keys and service keys
     └─ budgets ....... workspace, member, key, grant (and user)

request:  API key ─► workspace ─► that workspace's connections (+ grants)
                       │
                       └─ budget check at key → user → member → workspace → grant
```

每个提供商连接、组合和 API 密钥都恰好属于一个工作区。一个密钥只能使用其所属工作区的连接,以及通过授权明确共享给它的连接。

---

## 用户与实例角色

**用户**是拥有账户的人。用户可以使用密码登录、使用 SSO 登录,或两者皆可。实例角色决定该用户在整个实例范围内能做什么。

| 角色                 | 权限                                                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------- |
| **Owner**            | 管理员能做的一切,外加转移所有权和轮换主密钥。所有者有且只有一个。                                                   |
| **Admin**            | 管理用户、共享工作区、SSO 和实例设置,执行主机操作,提高预算并查看审计日志。管理员负责管理;他们不使用他人的个人连接。 |
| **User**             | 在自己的工作区中工作。这是普通角色。                                                                                |
| **Pending approval** | 已登录,但在所有者或管理员批准该账户之前什么都不能做。新的 SSO 登录默认进入此状态。                                  |

只有所有者可以将某人提升为管理员或将管理员降级。所有者账户不能被停用或删除;请先移交所有权。用户在 **Admin → Users** 中管理。

实例角色和工作区角色相互独立。成为管理员并不会让你成为任何人工作区的成员。

---

## 工作区

工作区是连接、组合、密钥和预算的容器。

| 类型         | 成员                         | 典型用途                                       |
| ------------ | ---------------------------- | ---------------------------------------------- |
| **Personal** | 只有其所有者。每个用户一个。 | 你自己的订阅和你自己的密钥。                   |
| **Shared**   | 你添加或邀请的人。           | 家庭或团队。第一个共享工作区名为 **Default**。 |

系统会为每个用户自动创建个人工作区,并以该用户的名字命名。你可以通过侧边栏的 **Workspace** 菜单在工作区之间切换。个人工作区条目会在名称后显示 `(personal)`。

管理员不能使用他人个人工作区中的连接,也不能读取其中的密钥信息。在那里连接的订阅登录对其所有者保持私有,除非所有者或管理员有意共享某个连接(参见[提供商条款](/zh-CN/users/provider-terms))。

---

## 成员资格与工作区角色

**成员资格**将用户以某个角色加入共享工作区。

| 角色        | 在该工作区中的权限                                                                               |
| ----------- | ------------------------------------------------------------------------------------------------ |
| **Owner**   | 与 manager 权限相同。manager 不能更改或移除 owner。                                              |
| **Manager** | 管理成员、连接、授权、API 密钥、组合和偏好设置。查看审计日志。添加或降低预算。使用工作区的连接。 |
| **Member**  | 使用工作区的连接,创建自己的 API 密钥,查看用量和预算。                                            |
| **Viewer**  | 只能查看用量和预算。不能使用连接或创建密钥。                                                     |

邀请可以授予 `manager`、`member` 或 `viewer`。授予 `manager` 需要工作区所有者或实例管理员。共享工作区始终至少保留一名活跃的 manager:会移除最后一名 manager 的更改将被拒绝。

如果成员资格是由 SSO 组映射创建的,则它归身份提供商所有,仪表盘不允许手动编辑。参见 [SSO](/zh-CN/users/sso)。

---

## API 密钥

网关 API 密钥是你的工具作为 bearer token 发送的内容。在 **Endpoint & keys** 中管理它们。

- **格式:** 新密钥的形式为 `th_` 后跟 32 个随机字符。
- **仅显示一次:** 创建密钥时,tokenhop 会在横幅中显示一次("Copy it now, it won't be shown again"),并提供 **Copy key** 按钮。之后只保存并显示**前缀**,例如 `th_AbCdEfG…WxYz`。tokenhop 无法再次显示完整密钥,如果丢失请新建一个。
- **哈希存储:** 服务器保存的是带密钥的哈希值,而不是密钥本身。丢失主密钥会导致无法验证密钥,这就是你应该备份主密钥的原因。参见[安全](/zh-CN/users/security)。
- **旧版密钥:** 启用 users & teams 之前的密钥仍然可用。它们带有 **Legacy** 标签和轮换提醒:新建一个密钥并删除旧密钥。

### 用户密钥与服务密钥

| 类型        | 所有者                | 当该人员被移除时                                |
| ----------- | --------------------- | ----------------------------------------------- |
| **User**    | 某一个人              | **随之失效**(见下文)                            |
| **Service** | 工作区,不属于任何用户 | 成员变动后**依然有效**。只有 manager 可以创建。 |

在 **Create API key** 对话框中,只有当你是 manager 时才会出现 **Key owner** 选项(`Me (user key)` 或 `Service key`)。member 始终创建用户密钥。

当所有者被停用、被移出工作区或被删除时,其用户密钥即停止工作。撤销是永久的:重新启用该人员不会恢复其旧密钥。服务密钥不与任何人绑定。将它们用于 CI 任务、共享机器人以及任何需要比团队成员存续更久的场景。

密钥还可以限定为特定模型或组合,设置有效期(7、30 或 90 天,或自定义日期),以及设置支出上限。列表将密钥分为 **My keys**、**Workspace service keys** 和 **Other users' keys** 三组。manager 可以看到最后一组。

---

## 授权

**授权(grant)** 允许一个连接在其所属工作区之外使用。用它可以将一个连接共享给另一个工作区或某一名成员,而无需移动该连接。

- 在连接上(**Providers**)通过 **Share** 操作创建授权。选择 **A workspace** 或 **One member**。
- 可选择限制模型、设置每分钟请求数和每分钟 token 数,并附加带时间窗口的预算。
- 对于标记为可共享的提供商,其 API 密钥连接(例如 Anthropic 和 OpenAI API 密钥)可由工作区 manager 共享。
- **订阅登录默认不可共享。** OAuth 登录始终视为与订阅绑定。所有者或管理员必须在 **Settings → Security & access** 下开启 **Allow sharing subscription connections**,然后在每次共享时接受提供商条款警告。在此之前请阅读[提供商条款](/zh-CN/users/provider-terms)。
- 接收方会在 Providers 页面的 **Shared with you** 中看到共享的连接。
- 将连接移动到另一个工作区会撤销其所有生效中的授权。参见[团队](/zh-CN/users/teams)。

---

## 预算

**预算**在一个时间窗口内限制费用、token 数或请求数。你在 **Usage → Budgets** 中管理预算。

| 级别          | 适用范围                   |
| ------------- | -------------------------- |
| **API key**   | 一个密钥                   |
| **User**      | 一个人的所有密钥(仅管理员) |
| **Member**    | 一个人在某一个工作区内     |
| **Workspace** | 工作区内的一切             |
| **Grant**     | 经由某个共享连接路由的流量 |

- **时间窗口:** 按 UTC 日历边界的每日、每周或每月,或总计(永不重置)。
- **限额:** 美元费用、token 数、请求数。预算至少需要设置其中一项。可选的**软限额**百分比只发出警告。
- **通知:** 当支出超过软限额时,tokenhop 为每个预算在每个窗口内发送一次通知;当预算首次拒绝请求时再发送一次。拒绝可能在限额完全用尽之前发生,因为检查会计入该请求的估算值以及仍在进行中的请求,所以较小的请求在窗口重置前仍可能通过。能看到该预算的人在 Usage 页面打开时会收到弹出提示,**Usage → Budgets** 会将该预算标记为 **Soft limit reached** 或 **Limit hit**,直到窗口重置。每条通知也会记录在审计日志中。重启或备份恢复不会在同一窗口内重复发送通知,除非恢复改变了预算的限额:与任何限额更改一样,这会重新启用其通知。在窗口期间更改预算的限额或软限额百分比会重新启用其通知,使其可以针对新限额再次触发。
- **Webhook:** 每个工作区还可以将通知发送到你自己的一个 URL。参见下文的[预算 Webhook](#预算-webhook)。
- **每个级别都计入。** 请求必须通过密钥、用户、成员和工作区预算,经由授权路由时还须通过授权预算。任何一级超限,请求都会被拒绝。
- **调用前预留。** 在向上游发送任何内容之前,tokenhop 会估算请求的费用,并在每个级别预留该费用。如果预留放不下,客户端会收到 HTTP `429` 和 OpenAI 风格的错误:`code: "budget_exceeded"`,以及触发限制的 `level` 和 `window`。响应完成后,预留会被替换为实际记录的用量;如果请求结束时没有记录用量,则释放预留。估算使用输入加 `max_tokens`,对于没有定价的模型和非 token 请求则使用一个较小的固定值,因此实际支出可能超过限额。预算是 tokenhop 自己的记账,是一道防护栏,而不是计费保证:如需硬性上限,还应在提供商处设置支出限额。
- **谁能改什么:** manager 可以添加预算和降低预算。**提高或移除**限额需要实例所有者或管理员。同一窗口下,密钥预算不能超过工作区预算。
- **未启用 Users & teams 时:** 仪表盘管理员可以在 Default 工作区上设置 **Workspace** 和 **API key** 预算。执行方式和 429 响应相同。用户、成员和授权预算需要 Users & teams。之后开启它会保留这些预算。账户存在后,所有者或管理员需要拥有 Default 的成员资格才能管理它们。这也包括关闭登录的情况:API 密钥选择器在那里同样列出 Default 工作区的密钥。
- **迁移预算:** 配置导出(**Settings → Data & backup**)包含 Default 工作区的预算:工作区、API 密钥、成员和授权预算;Users & teams 关闭时只包含工作区和 API 密钥预算。工作区导出只包含该工作区自身的预算。两者都只包含限额,从不包含支出或通知。导入时,如果预算对应的密钥、成员或授权在本实例上不存在,该预算会被跳过并在导入预览中列出;它永远不会被关联到其他对象上。在配置导入中,与现有预算匹配(相同级别、目标和窗口)的预算会被原地更新;某个窗口下高于工作区预算的 API 密钥预算会被跳过,除非它是在提高一个已有的密钥预算(与 **Usage → Budgets** 的规则相同)。工作区导入从不合并:如果目标位置已有该窗口的工作区预算,整个导入会被拒绝(`TRANSFER_CONFLICT`)。无效的限额会导致整个导入失败;预算条目中的未知字段会被忽略并给出警告。来自旧版本、不含预算的文件照常导入。完整的实例备份在 Users & teams 开启时包含所有预算,关闭时包含 Default 工作区的工作区和 API 密钥预算(只包含限额,从不包含支出或通知)。恢复不含预算的旧备份时:Users & teams 开启或使用普通(旧版)密钥存储时会保留当前预算;Users & teams 关闭且使用哈希密钥时会移除它们。预算 Webhook 永远不包含在配置、工作区或实例导出中。
- **删除密钥:** 未启用 Users & teams(旧版密钥存储)时删除 API 密钥,也会删除其预算,每次移除都会记录在审计日志中。一旦密钥使用哈希存储(Users & teams),删除密钥会将其撤销并保留其预算。
- **删除用户:** 删除用户也会删除与其相关对象上的预算:其用户预算、其成员预算、其 API 密钥上的预算(哈希密钥存储;旧版密钥没有所有者,会保留其预算)以及授予给他们的授权上的预算,还有其个人工作区中的所有预算(包括其连接授权给其他人的授权上的预算)。每次移除都会记录在审计日志中。
- **恢复:** 恢复备份会移除那些目标已被恢复操作替换的预算:其密钥、授权、成员资格或用户已不存在的 API 密钥、授权、成员和用户预算。每次此类移除都会记录在审计日志中。在 Users & teams 关闭期间创建的备份还会替换 Default 工作区的工作区和 API 密钥预算:备份中没有的会被移除,每次移除都会记录在审计日志中。在 Users & teams 关闭且使用哈希密钥时恢复不含预算的旧备份,会通过工作区替换移除预算,不会为每个预算写入审计条目(见上文)。恢复携带 users & teams 数据(格式 v2 或 v3)的实例快照会移除所有预算 Webhook;之后需要重新添加。旧版(v1)快照恢复会保留它们。
- 订阅流量没有按 token 计费的账单。其支出显示为估算值("Notional spend … estimate, not billing")。

### 预算 Webhook

一个工作区可以有一个可选的 Webhook,在 **Usage → Budgets** 的预算列表下方设置。tokenhop 会为与上述通知相同的两个事件向它发送签名的 `POST`:超过软限额和首次拒绝,每个预算每个窗口各一次。重启不会重新发送。在窗口内更改限额或软限额百分比会重新启用通知,下一次超限会以新的 `id` 发送。

- **谁来管理:** Users & teams 开启时,由工作区的 owner 和 manager 管理(实例所有者或管理员需要拥有该工作区的成员资格)。Users & teams 关闭时,由仪表盘管理员为 Default 工作区管理。每次更改都会记录在审计日志中。
- **签名密钥:** 添加 Webhook 时,tokenhop 会创建一个密钥(`whsec_…`)并且**只显示一次**。请在那时复制。**Rotate secret** 会立即替换它;旧密钥随即失效。一旦凭据加密生效(随 Users & teams 一起开启;参见[安全](/zh-CN/users/security)),该密钥会加密存储;在此之前,它与其他提供商凭据的存储方式相同。它永远不会出现在 API 响应、日志、审计条目或导出中。
- **Enabled:** 关闭 Webhook 可暂停发送,而不会丢失 URL 或密钥。

请求体为 JSON:

```json
{
  "type": "budget.soft_limit",
  "id": "<budgetId>:soft:<windowStart>:<12 hex>",
  "budgetId": "…",
  "workspaceId": "…",
  "scope": { "type": "workspace", "id": "…" },
  "window": "day",
  "windowStart": "2026-11-05T00:00:00.000Z",
  "resetAt": "2026-11-06T00:00:00.000Z",
  "limits": { "usd": 10, "tokens": null, "requests": null },
  "spent": { "usd": 8.1, "tokens": 0, "requests": 12 },
  "threshold": { "percent": 80 },
  "timestamp": "2026-11-05T14:02:11.000Z"
}
```

`type` 为 `budget.soft_limit` 或 `budget.hard_limit`(首次拒绝)。对于软通知,`threshold.percent` 是预算的软限额百分比;对于硬通知则为 `100`。对于总计预算,`resetAt` 为 `null`。

请求头:

- `x-tokenhop-signature: t=<unix seconds>,v1=<hex>`,其中 `v1` 是以签名密钥为密钥、对 `<t>.<raw body>` 计算的 HMAC-SHA256。
- `x-tokenhop-webhook-id`:与请求体中的 `id` 值相同。同一通知的多次重试中它保持不变,因此可用它去重。因限额或软限额百分比更改而重新启用的通知会获得新的 `id`。

在 Node 中验证请求时,请使用收到的原始请求体,不做任何改动:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

function verify(rawBody, signatureHeader, secret, toleranceSeconds = 300) {
  const parts = Object.fromEntries(signatureHeader.split(",").map((p) => p.split("=", 2)));
  const t = Number(parts.t);
  if (!Number.isInteger(t) || Math.abs(Date.now() / 1000 - t) > toleranceSeconds) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex");
  const given = Buffer.from(parts.v1 ?? "", "hex");
  const want = Buffer.from(expected, "hex");
  return given.length === want.length && timingSafeEqual(given, want);
}
```

投递:

- 发送永远不会拖慢或阻塞网关请求:它在通知记录后于后台运行。
- 最多尝试 3 次:第一次立即发送,第一次失败 2 秒后发送第二次,再过 10 秒发送第三次。每次尝试(DNS 查询、连接和响应)的期限为 5 秒。任何 `2xx` 都视为成功。DNS 失败、网络错误、超时、`5xx`、`408` 和 `429` 会重试;`3xx` 和其他 `4xx` 不会重试。从不跟随重定向。
- tokenhop 停止时仍在等待的投递会被丢弃。
- 失败只记录目标主机,从不记录完整 URL 或密钥。

允许的目标:

- 默认只允许公网上的 `https` URL。包含用户名、密码或 `#fragment` 的 URL 会被拒绝。保存时会检查 URL 本身:协议、字面 IP 或被屏蔽的主机名,以及 userinfo。每次尝试前,tokenhop 会解析主机名并检查返回的每个地址;只要有一个地址被屏蔽,本次尝试即被拒绝。
- 实例所有者或管理员可以开启 **Settings → Security & access → Budget webhooks: allow private networks**,以额外允许私有地址(`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`100.64.0.0/10`)、回环地址和 `localhost`、IPv6 唯一本地地址以及普通 `http`。开启此设置后,当公共 DNS 无法识别某个名称时(例如 `host.docker.internal`),tokenhop 还会询问系统解析器(hosts 文件和 DNS 搜索域);它返回的每个地址都以同样方式检查。未开启此设置时,只使用公共 DNS 的应答。
- 链路本地地址(`169.254.0.0/16`、`fe80::/10`)和云元数据端点(`169.254.169.254`、`100.100.100.200`、`168.63.129.16`(Azure WireServer)、`fd00:ec2::254`、`fd20:ce::254`、`fd00:c1::a9fe:a9fe`、`metadata.google.internal`、`metadata.goog`、`metadata`、`instance-data`)始终被屏蔽,即使开启了该设置也是如此。

Webhook 不属于任何导出。恢复携带 users & teams 数据(格式 v2 或 v3)的实例快照会移除它们;旧版(v1)恢复会保留它们。

---

## 登录与会话

- **Sign out**(账户菜单)只结束当前浏览器会话。你的其他设备保持登录。
- **Sign out everywhere** 结束所有浏览器和设备上的全部会话。它也位于 **Settings → My account** 下,该页面列出你已登录的设备。
- 管理员可以在 **Admin → Users** 中某个用户的页面上使用 **Sign out everywhere**。这只会结束其浏览器会话;其 API 密钥仍可继续使用。
- 停用用户、更改其角色或修改其密码也会结束其会话。

---

## 下一步

- 家庭设置:[家庭](/zh-CN/users/households)
- 共享团队设置、审计日志和离职处理:[团队](/zh-CN/users/teams)
- 加密、主密钥备份、导出和导入:[安全、密钥与备份](/zh-CN/users/security)
- 使用身份提供商登录:[SSO](/zh-CN/users/sso)
- 你可以共享哪些登录:[提供商条款](/zh-CN/users/provider-terms)
