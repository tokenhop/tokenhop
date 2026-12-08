# 提供商条款与共享

为什么订阅登录(Claude Pro/Max、ChatGPT/Codex、GitHub Copilot Individual 等)在 tokenhop 中保持个人专用,应当改为共享什么,以及管理员仍然共享订阅登录时会发生什么。

> **本文不构成法律建议。** 下文所述条款适用于你在各提供商处**自己的账户**。tokenhop 无法授予你提供商未给予你的权利,也不会判断你的协议允许什么。提供商条款会变化;此处引用的内容核对于 **2026-10-20**。在共享任何内容之前,请阅读你所用套餐的最新条款。本文使用的术语(工作区、连接、授权)参见[概念](/zh-CN/users/concepts)。

---

## 简要说明

- **订阅登录**(你使用个人账户登录,tokenhop 保存 OAuth 令牌)是供购买者本人使用的。
- **API 密钥**,或每人一个席位的**企业/团队套餐**,才是家庭或团队以提供商认可的方式共享访问的途径。
- 因此,tokenhop 将订阅连接保留在所有者的个人工作区中,并且**默认不允许共享**。共享订阅连接是一项需要刻意执行、会有警告并被审计的管理员操作。

---

## 提供商怎么说

引用内容复制自所列页面,**核对于 2026-10-20**。未加引用的内容是我们的总结,而非提供商的原文。

### Anthropic(Claude Pro、Max)

Consumer Terms of Service([anthropic.com/legal/consumer-terms](https://www.anthropic.com/legal/consumer-terms),核对于 2026-10-20),第 2 节:

> You may not share your Account login information, Anthropic API key, or Account credentials with anyone else. You also may not make your Account available to anyone else.

第 3 节在禁止事项中还列出:

> Except when you are accessing our Services via an Anthropic API Key or where we otherwise explicitly permit it, to access the Services through automated or non-human means, whether through a bot, script, or otherwise.

Claude Code 法律与合规页面([code.claude.com/docs/en/legal-and-compliance](https://code.claude.com/docs/en/legal-and-compliance),核对于 2026-10-20),"Authentication and credential use":

> Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, or Max plan credentials on behalf of their users.

同一页面指出,API 密钥是用于产品和共享使用的途径,并且它不限制客户为其自己的授权用户配置自己的 API 密钥,"provided the resulting usage is billed to the key owner under their agreement with Anthropic (or the applicable provider) and is not resold or intermediated as described above."

### OpenAI(ChatGPT、使用 ChatGPT 套餐的 Codex)

Terms of Use([openai.com/policies/terms-of-use](https://openai.com/policies/terms-of-use/),2026 年 1 月 1 日生效,核对于 2026-10-20),"Registration and access":

> You may not share your account credentials or make your account available to anyone else and are responsible for all activities that occur under your account.

同一页面写道:"Our Business Terms govern use of ChatGPT Enterprise, our APIs, and our other services for businesses and developers."

Using Codex with your ChatGPT plan([help.openai.com](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan),核对于 2026-10-20),"Terms for using Codex":

> When you sign in to Codex using an existing ChatGPT account, the ChatGPT Terms of Use and Privacy Policy—or the corresponding online services agreement for OpenAI API and ChatGPT Enterprise, Education or Business Users—apply to data shared between Codex and ChatGPT.

### GitHub(Copilot Individual)

GitHub Terms of Service([docs.github.com](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service),2026 年 4 月 27 日生效,核对于 2026-10-20),B.3 节 "Account Requirements":

> Your login may only be used by one person — i.e., a single login may not be shared by multiple people. A paid Organization may only provide access to as many Personal Accounts as your subscription allows.

Plans for GitHub Copilot([docs.github.com](https://docs.github.com/en/copilot/concepts/billing/individual-plans),核对于 2026-10-20)将 Copilot Free、Student、Pro、Pro+ 和 Max 列为个人套餐,并这样描述 Copilot Business:

> Made for organizations and enterprises, this plan offers centralized management and Copilot policy control for organization members.

### 其他提供商

tokenhop **尚未**审阅其他提供商(Google、Cursor、Kiro 等)的条款。针对这些提供商的警告会说明这一点,并要求你先阅读该提供商的条款。

---

## 应当改为共享什么

| 不要共享...             | 改为共享                                            | 原因                                               |
| ----------------------- | --------------------------------------------------- | -------------------------------------------------- |
| Claude Pro/Max 登录     | Anthropic **API 密钥**连接,或让每个人使用自己的套餐 | API 密钥是提供商支持的、供他人使用的途径。         |
| ChatGPT/Codex 登录      | OpenAI **API 密钥**连接,或每人一个席位的企业套餐    | 企业和 API 使用适用的条款与个人 ChatGPT 账户不同。 |
| Copilot Individual 登录 | **Copilot Business** 席位:每个人使用自己的席位登录  | 一个登录对应一个人。组织套餐按席位计费。           |
| 其他任何个人登录        | API 密钥连接,或每人一个登录                         | 同样适用单用户原则。                               |

在 tokenhop 中,**API 密钥连接**可以授权给共享工作区或某一名成员,而无需下文所述的覆盖操作。tokenhop 将 `anthropic`、`openai` 以及大多数其他 API 密钥提供商视为可共享。授权共享的是**通过 tokenhop 的访问权限**,而不是密钥本身:提供商密钥保留在服务器上,成员使用他们自己的 tokenhop 密钥。永远不要复制或分发原始的提供商密钥,并确认你的提供商套餐允许你授予访问权限的那些人使用。

如果每个人都使用自己的订阅,就无需共享任何东西:每个人将自己的登录添加到**自己的工作区**,并使用自己的网关密钥。一个家庭中一人拥有 Claude Max、另一人拥有 ChatGPT Plus,就是这样运作的。参见[概念](/zh-CN/users/concepts)和[团队](/zh-CN/users/teams)。

---

## tokenhop 如何处理订阅连接

### 默认不可授权

- tokenhop 中的每个提供商都被标记为 **shareable**(可共享)或 **personal**(个人)。`anthropic` 和 `openai` 等 API 密钥提供商是可共享的。`claude`、`codex`、`github`(Copilot)、`gemini-cli`、`cursor` 等订阅提供商以及包月的 "coding plan" 提供商是个人的。
- 通过 **OAuth 添加的连接始终被视为个人连接**,即使其提供商在其他情况下是可共享的。tokenhop 无法识别的提供商也被视为个人的。
- 在实例所有者或管理员更改实例策略并在每次共享时接受警告之前,个人连接**不能被授权**。
- `github` 提供商整体被归类为个人。tokenhop 不区分 Copilot Business 登录和 Individual 登录,因此任何 `github` 连接的共享都要经过下文的覆盖操作。

### 覆盖操作:明确、有警告、受审计

要共享个人连接,必须同时满足以下所有条件:

1. Users & teams 已开启。
2. 实例**所有者或管理员**已开启 **Settings → Security & access → Allow sharing subscription connections**(默认关闭)。该处的说明为:"Lets owners and admins share subscription connections after accepting the provider terms warning. Most provider terms forbid account sharing."
3. 执行共享的人是实例所有者或管理员。工作区 manager 可以共享 API 密钥连接,但不能共享个人连接。
4. 在连接的 **Share** 对话框中,管理员阅读 **Provider terms apply** 警告,并勾选 **I have read the warning above and accept the provider terms.**。当策略关闭或该人员不是管理员时,该复选框保持禁用状态;服务器会拒绝没有确认的授权(403)。

服务器会在授权上记录确认的时间,并写入审计事件 `connectionGrant.create`;撤销授权会写入 `connectionGrant.revoke`。事件只保存 ID 和元数据,从不包含凭据。管理员可以在 **Watch → Audit log** 中查看它们。

警告内容因提供商系列(Anthropic、OpenAI、GitHub、Google)而异,其他所有提供商使用通用版本。每条警告最后都会说明,执行覆盖可能违反该提供商的条款。当你共享时,你就为自己的账户承担了这一风险:tokenhop 会记录确认,但不会让共享变得合规。

在同一对话框中,可以将共享限制为特定模型、请求和 token 速率以及预算。预算参见[团队](/zh-CN/users/teams),凭据的存储方式参见[安全](/zh-CN/users/security)。

---

## 共享订阅前的检查清单

- [ ] 我阅读了这个具体套餐的最新条款,而不是条款摘要。
- [ ] 没有任何 API 密钥或企业套餐连接能完成这项工作。
- [ ] 据我所知,每个使用者都在账户持有人的协议覆盖范围内。如果不确定,我就不共享。
- [ ] 我了解提供商可能会暂停该账户,这会影响所有依赖它的人。

---

## 下一步

- [概念](/zh-CN/users/concepts):工作区、个人与共享、连接
- [团队](/zh-CN/users/teams):授权、预算和成员
- [安全](/zh-CN/users/security):加密和备份
