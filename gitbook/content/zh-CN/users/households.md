# 家庭

家庭设置让家里每个人都能使用同一台 tokenhop 服务器,同时每个人各自保留自己的提供商登录、自己的 API 密钥和自己的限额。

你需要先开启 users & teams。参见[启用用户与团队](/zh-CN/users/concepts#启用用户与团队),并按照[安全、密钥与备份](/zh-CN/users/security)中的说明备份你的主密钥。下文使用的术语在[概念](/zh-CN/users/concepts)中有解释。

---

## 整体结构

```text
Parent (owner)                Kid (user)
 ├─ personal workspace         ├─ personal workspace
 │   └─ own subscription       │   └─ own subscription
 └─ Default (shared)  ◄────────┘  member of Default
```

- **每个人使用自己的订阅。** 已登录的订阅(Claude、ChatGPT/Codex、Copilot 等)连接在该人员的**个人工作区**中,并对其保持私有。
- **每个人都有自己的 API 密钥**,因此用量和限额按人统计。
- **由一个人负责管理。** 所有者(或管理员)批准账户、邀请成员并设置限额。

不要把一个人的订阅登录粘贴到另一个人的账户中,也不要通过 tokenhop 共享订阅来避免购买第二个席位。大多数提供商禁止这样做。参见[提供商条款](/zh-CN/users/provider-terms)。

---

## 1. 邀请每个人

所有者将成员邀请到共享的 **Default** 工作区。

1. 打开 **Admin → Workspaces** 并选择 **Default**。
2. 在 **Invitations** 中选择一个 **Role**(大多数人选 `Member` 即可),并可选填写该人员的 **Email**。
3. 选择 **Create invitation**,然后选择 **Copy link**。链接只显示一次且无法找回,请立即发送。tokenhop 不会发送电子邮件。
4. 对方打开链接,选择 **Create your account**(如果你已配置 SSO,也可以用 SSO 登录,参见 [SSO](/zh-CN/users/sso)),之后正常登录即可。

邀请链接只能使用一次,七天后过期。如果邀请绑定了某个邮箱地址,对方必须使用该地址。可以在同一面板中撤销未使用的链接。

每个新账户都会自动获得自己的个人工作区。

如果有人未经邀请就通过 SSO 登录,该账户会以 **Pending approval** 状态开始。在 **Admin → Users** 中批准它(**Approve as user**)。

---

## 2. 连接你自己的订阅

每个人登录自己的账户后,自行完成此步骤。

1. 使用侧边栏的 **Workspace** 菜单,选择你的个人工作区(它会显示 `(personal)`)。
2. 打开 **Providers**,选择一个提供商并登录,或粘贴 API 密钥。
3. 如果你能管理多个工作区,连接对话框会显示 **Connect to workspace**。确认其中显示的是你的个人工作区。

默认情况下,订阅(OAuth)登录会连接到个人工作区,API 密钥连接会连接到 **Default**。对话框总会写明目标工作区,保存前请先确认。

其他任何人,包括所有者和管理员,都不能使用你个人工作区中的连接。

---

## 3. 获取你自己的 API 密钥

每个人创建自己的密钥。

1. 打开 **Endpoint & keys** 并选择 **Create key**。
2. 为它命名。可选择限制它可以使用的模型或组合,设置 **Spend limit (USD, optional)** 及 **Spend window**,并选择有效期。
3. 选择 **Create**,然后从横幅中复制密钥。它只显示一次。

成员创建的是**用户密钥**。当该人员的账户被停用或删除时,这些密钥会停止工作;**Remove member** 只会撤销其在该工作区中的密钥(参见[离职处理](/zh-CN/users/teams#离职处理))。参见 [API 密钥](/zh-CN/users/concepts#api-密钥)。

---

## 4. 使用 "Copy Config" 配置你的工具

Claude Code、Codex 或 Cline 等工具运行在你自己的电脑上,而不是 tokenhop 服务器上。**CLI tools** 会提供需要粘贴到那里的设置。

1. 打开 **CLI tools** 并选择你的工具。
2. 选择或输入一个模型。
3. 提供密钥:粘贴你已有的密钥,或选择 **Create my key** 在你的工作区中创建一个个人密钥。
4. 选择 **Copy config**,并将结果粘贴到你本机该工具的配置中。

用 **Create my key** 创建的密钥只在该页面显示,不会被保存。离开或刷新页面前请先复制配置。配置中包含你的密钥,请像对待密码一样对待它。

如果你作为所有者或管理员直接在 tokenhop 主机上使用,你看到的会是 **Apply on this machine**。没有主机访问权限的成员只会看到 **Copy config**。各工具的具体步骤见 Integration 下的页面,例如 [Claude Code](/zh-CN/integration/claude-code)。

---

## 5. 为孩子的密钥设置限额

限额称为预算。提高或移除限额需要实例所有者或管理员,因此孩子无法解除父母设置的上限。

**限制一个人的全部用量。** 按人设置限额是让孩子保持在额度内的最简单方式,因为即使他们新建密钥,限额依然适用:

1. 打开 **Usage → Budgets**。只有所有者或管理员能看到下面的 **User** 目标。
2. 在 **Budgets for** 中选择 **User**,然后选择该孩子。
3. 选择 **Add budget**,设置 **Cost limit (USD)**、**Token limit** 或 **Request limit**,选择一个 **Window**(每日、每周、每月或总计),然后保存。**Soft limit (%)** 字段是可选的,只发出警告。

该限额覆盖此人的所有密钥。计量条显示当前窗口还剩多少额度。

**限制单个密钥。** 创建密钥时,你可以直接在 **Create API key** 对话框中输入 **Spend limit** 和窗口。对交给某个应用或设备使用的密钥,请使用这种方式。

**孩子会看到什么。** 达到限额时,请求会以 HTTP `429` 失败,并带有类似 `Budget exceeded at user level: …` 的消息。每日、每周和每月窗口按 UTC 边界重置,因此重置时间可能与当地午夜不一致。

每个请求发往上游之前都会检查预算,使用估算费用(输入加 `max_tokens`),之后再按实际费用结算。超出量很小但不为零,因此预算是一道防护栏,而不是计费保证。如需硬性上限,还应在提供商处设置支出限额。参见[预算](/zh-CN/users/concepts#预算)。

提示:在 Default 中给孩子分配 **Member** 角色,而不是 **Manager**。Manager 可以更改该工作区中的成员、密钥和连接。

---

## 当有人离开家庭时

打开 **Admin → Users**,选择该人员,然后选择 **Disable**。其会话会立即结束,其 API 密钥会立即被撤销。之后重新启用该账户**不会**恢复旧密钥,因此需要创建新密钥。**Delete user** 会删除该账户及其个人工作区。详情见[团队:离职处理](/zh-CN/users/teams#离职处理)。

---

## 另请参阅

- [概念](/zh-CN/users/concepts)
- [团队](/zh-CN/users/teams)
- [安全、密钥与备份](/zh-CN/users/security)
- [SSO](/zh-CN/users/sso)
- [提供商条款](/zh-CN/users/provider-terms)
