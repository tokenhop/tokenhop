# 团队

团队通过**共享工作区**共用一台 tokenhop 服务器:共享的提供商连接、每个人的角色、按成员设置的预算,以及审计记录。本页介绍日常设置,以及有人离开时会发生什么。

请先开启 users & teams 并备份你的主密钥:参见[启用用户与团队](/zh-CN/users/concepts#启用用户与团队)和[安全、密钥与备份](/zh-CN/users/security)。术语参见[概念](/zh-CN/users/concepts)。小型家庭请参阅[家庭](/zh-CN/users/households)。

---

## 共享工作区

首次激活 users & teams 时,tokenhop 会创建一个名为 **Default** 的共享工作区,归实例所有者所有。你现有的连接、组合和别名已经在其中,你的旧 API 密钥在那里成为服务密钥。大多数团队直接使用 Default 即可。

日常工作中,实例所有者或管理员在 **Admin → Workspaces** 下管理人员。选择一个工作区即可查看其 **Members** 和 **Invitations**。

- **添加现有用户:** 在 **Members** 中选择用户和角色,然后选择 **Add member**。
- **邀请新成员:** 在 **Invitations** 中选择一个 **Role**(`Manager`、`Member` 或 `Viewer`),可选填写 **Email**,选择 **Create invitation** 和 **Copy link**。链接只显示一次,七天后过期,且只能使用一次。tokenhop 不会发送电子邮件,请自行发送链接。如果你设置了邮箱,对方必须使用该地址。
- **更改角色或移除成员:** 使用成员行上的角色选择器和移除按钮。工作区始终至少保留一名活跃的 manager。
- **映射身份提供商中的组:** 参见 [SSO](/zh-CN/users/sso)。以这种方式创建的成员资格归身份提供商所有,不能手动编辑。

在主机的终端中,所有者可以使用 `tokenhop workspaces list`、`tokenhop workspaces members <workspaceId>`、`tokenhop workspaces add-member <workspaceId> <userId> --role manager|member|viewer` 和 `tokenhop workspaces remove-member <workspaceId> <userId>` 完成同样的操作。这些命令需要开启 users & teams 且服务器正在运行。

角色说明见[概念](/zh-CN/users/concepts#成员资格与工作区角色)。简而言之:manager 负责运营工作区,member 使用工作区并创建自己的密钥,viewer 只能查看用量。

---

## 共享凭据

团队按照提供商期望的方式共享访问权限:使用 **API 密钥**或**企业版套餐**凭据,在套餐要求时每人一个席位。

1. 通过侧边栏的 **Workspace** 菜单切换到共享工作区。
2. 打开 **Providers**,选择提供商并粘贴组织的 API 密钥(或使用企业账户登录)。
3. 在连接对话框中,确认 **Connect to workspace** 显示的是该共享工作区。只有工作区 manager 可以添加连接。

之后,工作区中的每个人(viewer 除外)都可以使用该连接,但受其各自的角色和预算约束。

### 将连接共享给另一个工作区或某一个人

如果某个连接需要在其所属工作区之外使用,请使用**授权(grant)**:

1. 在 **Providers** 中,选择该连接上的 **Share** 图标。你必须是该连接所属工作区的管理者。
2. 选择 **Share with**:**A workspace** 或 **One member**。
3. 可选择限制模型、设置每分钟请求数和每分钟 token 数,并添加带时间窗口的 **Budget limit**。
4. 选择 **Share**。

接收方会在 **Shared with you** 下看到该连接。订阅登录(例如个人的 Claude 或 ChatGPT 登录)不可共享,除非所有者或管理员在 **Settings → Security & access** 中开启 **Allow sharing subscription connections** 并接受提供商条款警告。优先使用 API 密钥或企业版套餐连接。请先阅读[提供商条款](/zh-CN/users/provider-terms)。

### 用于自动化的密钥

manager 可以为 CI、机器人和共享工具创建**服务密钥**:在 **Endpoint & keys** 中选择 **Create key**,并在 **Key owner** 下选择 **Service key**。服务密钥属于工作区,因此在人员来去时仍可继续使用。member 创建自己的用户密钥。

---

## 按成员设置预算

预算让共享凭据可以按配额分配。在工作区中打开 **Usage → Budgets**。

- **工作区预算:** 工作区内一切用量的上限。
- **按成员:** 选择 **Add budget**,将 **Scope** 设为 `membership`,选择 **Member**,并设置 **Cost limit (USD)**、**Token limit** 和/或 **Request limit** 以及 **Window**。
- **按密钥和按授权:** 同一对话框也可用于单个 API 密钥或某个共享连接授权。
- **按用户跨工作区:** 所有者或管理员可以在 **Budgets for** 中选择 **User**,为某个人在所有地方设置上限。

请求必须符合每一个级别(密钥、用户、成员、工作区、授权)。在请求发往上游之前,tokenhop 会在每个级别预留其估算费用;如果任何级别已满,客户端会收到 HTTP `429` 和指明该级别的 `budget_exceeded`。估算值之后会按实际费用结算,因此超出量很小但不为零。预算是一道防护栏,而不是计费保证;如需硬性上限,还应在提供商处设置支出限额。详情和重置规则见[概念](/zh-CN/users/concepts#预算)。

manager 可以添加和降低预算。提高或移除限额需要实例所有者或管理员。同一窗口下,密钥的预算不能大于工作区预算。

---

## 审计日志

**Audit log** 页面(位于 **Watch** 下)记录谁更改了什么:用户和成员变更、邀请、API 密钥、授权、预算及类似事件。工作区 manager 以及实例所有者和管理员可以查看它,它显示你当前所在的工作区。

- 列:**Time**、**Actor**、**Action**、**Target**。选择一行可查看变更前后的详情。
- 筛选条件:**Action prefix**、**Actor user ID**、**Target type**、**From** 和 **To**。

审计条目永远不包含密钥等机密信息。只存储一组固定的安全字段,类似 token 的文本会被脱敏。日志只追加;仪表盘不会编辑或清除条目。

预算 Webhook 的变更记录为 `budget.webhook.create`、`budget.webhook.update`、`budget.webhook.rotate` 和 `budget.webhook.delete`。它们存储目标主机以及 Webhook 是否启用,从不存储 URL 或签名密钥。参见[预算 Webhook](/zh-CN/users/concepts#预算-webhook)。

---

## 离职处理

打开 **Admin → Users**,选择该人员,然后选择合适的操作。

| 操作                                             | 会话             | 其用户 API 密钥                    | 其连接和数据                                         |
| ------------------------------------------------ | ---------------- | ---------------------------------- | ---------------------------------------------------- |
| **Disable**                                      | 立即结束         | 被撤销。**重新启用不会恢复它们。** | 不删除任何内容。该账户只是无法登录或使用密钥。       |
| **Remove member**(在工作区的 **Members** 列表中) | 不变             | **仅在该工作区中**被撤销           | 其共享的内容保留在工作区中                           |
| **Delete user**                                  | 结束             | 随账户一起删除                     | 其**个人工作区及其中的连接会被删除**。共享数据保留。 |
| **Sign out everywhere**                          | 在所有设备上结束 | **继续可用**                       | 不变                                                 |

注意事项:

- **服务密钥会保留。** 属于工作区而非个人的密钥会继续工作。如果该人员知道某个服务密钥,请轮换它:新建一个,更新你的工具,然后删除旧密钥。
- **共享连接会保留。** 某人添加到共享工作区的连接属于该工作区。该人员被删除后,"created by" 关联会被清除,但连接继续工作。个人连接永远不会自行离开其个人工作区,因此团队仍需要的任何内容都必须在删除该人员之前[移出](#在工作区之间移动连接和密钥)。
- **用量历史会保留**,但不再归属于被移除的账户。
- **所有者不能被停用或删除。** 请先转移所有权(**Admin → Users → Transfer ownership**,或 `tokenhop users transfer-owner <id>`)。
- **最后一名 manager 规则:** 你不能停用、删除或移除共享工作区唯一的 manager。请先提升其他人。
- **SSO 用户:** 除了在身份提供商中,也要在 **Admin → Users** 中停用或删除该账户,以便明确处理 tokenhop 账户及其密钥。
- **临时密码:** 如需移交或找回账户,请使用 **Set temporary password**。它只显示一次,对方必须在下次登录时修改。

在终端中,所有者可以运行 `tokenhop users disable <id>`、`tokenhop users enable <id>`、`tokenhop keys list` 和 `tokenhop keys revoke <id>`。

---

## 在工作区之间移动连接和密钥

你可以将项目从一个工作区移动到另一个工作区,而无需重新创建。典型用途:将某人个人工作区中的连接提升到团队工作区,或将某个密钥移交给另一个工作区。

你可以移动提供商连接、提供商节点、组合、别名、自定义模型、已禁用模型条目和 API 密钥。在项目上(连接或密钥所在行,或组合上)查找 **Move to workspace**。

1. 选择 **Move to workspace**,然后在 **Move to** 中选择目标。
2. tokenhop 会显示预览。冲突(同名组合、目标中已有的账户等)会**阻止**移动:重命名某些项目或减少移动的项目,然后再次预览。
3. 警告需要你确认(**I understand these changes**),然后选择 **Move**(或 **Move and apply changes**)。

规则与影响:

- **你必须是两个工作区的活跃成员**,并在两个工作区中都拥有该类项目的管理权限:连接和节点需要连接管理权限,组合和别名需要组合管理权限,API 密钥需要密钥管理权限。实例管理员身份不能绕过此要求。团队工作区的 manager 要移动某人的个人连接,必须由该人员自己执行移动。
- **全有或全无。** 只要有任何失败,就不会移动任何内容。
- **凭据会为目标工作区重新加密**,并且永远不会显示。
- **被移动连接上的生效授权会被撤销。** 如有需要,请从新工作区重新共享。
- **移入共享工作区的订阅登录**会显示提供商条款警告。参见[提供商条款](/zh-CN/users/provider-terms)。
- **提供商节点**只能与使用它的所有连接一起移动。只要其中任何一方被留下,移动就会被阻止;请在同一次移动中选择该节点及其所有连接。
- 指向被留下项目的**组合**会产生警告。如果被引用的项目也应随之移动,请一并移动。
- **API 密钥保持其身份。** 密钥值不变,密钥预算随之移动。目标工作区的预算上限仍然适用。
- **用量历史保留**在其发生时所在的工作区中。

---

## 另请参阅

- [概念](/zh-CN/users/concepts)
- [家庭](/zh-CN/users/households)
- [安全、密钥与备份](/zh-CN/users/security)
- [SSO](/zh-CN/users/sso)
- [提供商条款](/zh-CN/users/provider-terms)
