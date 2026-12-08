# 单点登录(OIDC 和 SAML)

让用户使用你的身份提供商(IdP)登录 tokenhop,并将 IdP 组映射到实例角色和工作区。本页先以 authentik 为完整示例进行讲解,然后列出通用 OIDC 和 SAML 的确切设置。

> **组和工作区映射需要开启 users & teams。** 这里描述的映射(允许的组、管理员组、组 → 工作区、待批准)只有在 users & teams 开关开启时才会运行:Settings → Instance → Users & teams,或 `TOKENHOP_MULTI_USER=on`(从 v1.1.0 起可用,默认关闭)。开关关闭时,SSO 只是单一管理员的普通登录方式。相关术语(实例角色、工作区、成员资格)参见[概念](/zh-CN/users/concepts)。

---

## SSO 登录的工作方式

1. 用户在登录页面点击 SSO 按钮。tokenhop 将其跳转到你的 IdP。
2. IdP 返回一个经过验证的身份:issuer 加 subject(OIDC 的 `sub`,或 SAML 的 NameID),通常还包括邮箱和组列表。
3. tokenhop 查找与该 `(issuer, subject)` 对关联的账户。**它从不仅凭邮箱关联账户。**
4. 首次出现的身份会成为一个新账户。除非默认角色设为 **User**,否则它以 **Pending approval** 状态开始,并由管理员批准(参见[待批准](#待批准))。
5. 每次登录时都会重新读取组,并重新同步角色和工作区成员资格。

---

## 完整示例:authentik(OIDC)

### 1. 创建提供程序

在 authentik 中,创建一个 OAuth2/OpenID 提供程序(以及一个使用它的应用程序):

- **Client type:** confidential。记下 **Client ID** 和 **Client Secret**。
- **Redirect URI:** 严格匹配 `https://tokenhop.example.com/api/auth/oidc/callback`。请使用你真实的公网 URL。
- **Signing Key:选择一个证书。** 选择任意可用的证书-密钥对(authentik 自带一个自签名证书)。v0.5.2 之前的版本没有它就无法登录,当前版本也强烈建议设置(见下文)。

### 为什么签名密钥很重要

未选择签名密钥时,authentik 会使用 `HS256` 和提供程序的 client secret 对 id_token 签名。它不会为这些令牌发布公钥(JWKS)。tokenhop 中的行为取决于版本:

- **当前版本**会使用 client secret 验证 `HS256`、`HS384` 和 `HS512` id_token,但前提是 IdP 的发现文档在 `id_token_signing_alg_values_supported` 中列出了该算法(当发现文档没有列出任何可用算法时,只接受非对称算法)。未签名(`alg: none`)的令牌始终会被拒绝,登录 nonce 也始终会被检查。登录可以正常进行。
- **旧版本**(v0.5.2 之前)只接受非对称签名,使用 authentik 默认的 `HS256` 令牌时无法登录。

即使使用当前版本,也请选择签名密钥。当提供程序只提供 `HS*` 时,Settings → Single sign-on → **Test sign-in** 会发出警告并建议使用 `RS256` 密钥。非对称密钥在 client secret 轮换后也能继续工作。

### 2. 添加 groups 作用域映射

authentik 默认不发送 groups 声明。创建一个作用域名称为 `groups` 的 **scope mapping**,使用以下表达式:

```python
return {"groups": [group.name for group in request.user.all_groups()]}
```

`all_groups()` 包含父组。如果只想发送直接成员关系,请改用 `user.groups.all()`。然后:

- 将该映射添加到提供程序的 **Scopes** 中。
- 将 `groups` 添加到 tokenhop 的 **Scopes** 字段(下一步),因为客户端必须请求该作用域,否则 authentik 不会返回该声明。

tokenhop 首先从 id_token 中读取该声明。如果声明不存在,它会使用 access token 调用 UserInfo 端点并从那里读取。在 authentik 中有两种方式让它生效:

- 在提供程序上启用 **Include claims in id_token**,这样组会随 id_token 一起到达。否则 authentik 只会从 UserInfo 返回作用域映射的声明。
- 或者保持关闭,并确保 UserInfo 端点可访问。UserInfo 响应必须携带与 id_token 相同的 `sub`(以及 `iss`,如果存在),超时时间为 5 秒。

**始终发送该声明,即使对没有任何组的用户也是如此。** 如果两处的声明都缺失或格式错误,登录会被拒绝并提示 "Your sign-in provider did not send group information",即使没有配置任何组限制也是如此。空列表是可以的。

### 3. 配置 tokenhop

打开 **Settings → Single sign-on**:

| 字段                      | 值                                               |
| ------------------------- | ------------------------------------------------ |
| Protocol                  | OIDC                                             |
| Issuer URL                | `https://auth.example.com/application/o/<slug>/` |
| Client ID / Client secret | 来自 authentik 提供程序。保存后 secret 为只写。  |
| Scopes                    | `openid profile email groups`                    |

点击 **Save OIDC settings**,然后点击 **Test sign-in**(它会保存设置、加载发现文档并检查 client secret)。

测试期间请将 **Sign-in method** 设为 **Both**,以便密码登录仍然可用。SSO 正常工作后再切换到 **SSO only**。如果你把自己锁在外面,请参阅[安全](/zh-CN/users/security)中的 `tokenhop auth reset-mode password`。

### 4. 设置组策略

打开 **Admin → SSO provisioning**(需要开启 users & teams 并具备设置权限:owner 或 admin):

- **OIDC groups claim:** 声明路径,默认为 `groups`。嵌套声明使用点号分隔,最多 5 层。
- **Default role:** **Pending approval**(默认)或 **User**。
- **Allowed groups:** 每行一个组名。**留空表示每个通过认证的身份都可以登录。** 如果设置了,用户必须至少属于其中一个组。
- **Admin groups:** 其成员会成为实例管理员。
- **Workspace mapping:** 组 → 共享工作区 + 角色(Manager、Member 或 Viewer)。

**Preview draft** 会用你自己的身份测试未保存的草稿。它显示 IdP 发送的组、登录判定、管理员匹配、新账户角色以及最终的工作区成员资格。不会保存任何内容,你的账户也不会被更改。

组名精确匹配(区分大小写)。每次登录最多读取 100 个组,每个最长 256 个字符。单个标量字符串算作一个组;tokenhop 不会拆分逗号分隔的字符串。

---

## 组如何变成角色和成员资格

- **Allowed groups** 控制登录准入。不属于任何允许组的用户会看到 "Your account is not in a group that may sign in here."
- **Admin groups:** 属于其中某个组、角色为 `user` 或 `pending` 的用户会成为 `admin`,并标记为由 IdP 授予。如果之后离开该组,这个由 IdP 授予的管理员角色会降回 `user`。手动提升的管理员不会被 SSO 降级,**owner** 也永远不会被 SSO 更改。
- **Workspace mapping:** 每个匹配的组都会将用户添加到目标工作区。如果多个组指向同一个工作区,则**最高**的角色生效(Manager > Member > Viewer)。只有**共享**工作区可以作为目标;映射到已删除或个人工作区会导致登录失败并提示 "Could not finish setting up your account",直到你修正映射。
- **只同步来自 IdP 的成员资格。** 手动添加或通过邀请添加的成员资格永远不会被改动。将用户从某个组中移除,只会移除由 IdP 创建的那个成员资格。
- 角色或成员资格的变更会撤销该用户的会话(会话版本号递增),因此用户需要重新登录以获得新的访问权限。

### 待批准

当 **Default role = Pending approval** 时,新的 SSO 账户会进入 **Waiting for approval** 页面,无法登录或加入任何内容。管理员打开 **Admin → Users → 该用户**,点击 **Approve as user**。之后用户重新登录即可。有效的[邀请](/zh-CN/users/teams)会直接以 `user` 身份批准该账户。

---

## 关联所有者的 SSO 账户

所有者在配置 SSO 之前就已存在(来自密码登录)。SSO 身份只有通过以下两种明确证明之一才会关联到所有者,因此先登录的陌生人无法夺取所有者账户。在所有者完成关联之前,其 SSO 登录会创建一个单独的、待批准的账户。

### 方式 1:`TOKENHOP_OWNER_EMAIL`

在环境变量中设置所有者的邮箱:

```bash
TOKENHOP_OWNER_EMAIL=owner@example.com
```

第一个**已验证**邮箱与之匹配(不区分大小写)的 SSO 登录会被关联到所有者。这只生效**一次**。IdP 必须在 id_token 中发送 `email` **和** `email_verified: true`。否则该登录会被创建为一个单独的待批准用户。对于 SAML,来自所配置邮箱属性(或 `email`、`mail` 等)的邮箱格式值,或 `emailAddress` 格式的 NameID,均视为已验证。

### 方式 2:设置令牌

当已配置 SSO,且既没有 `TOKENHOP_OWNER_EMAIL` 也没有 SSO 关联时,tokenhop 会在启动时将一个一次性的所有者设置令牌打印到服务器输出中。你可以随时在主机上生成新的令牌:

```bash
tokenhop auth setup-token [--port <port>]
```

该令牌有效期为 60 分钟,只能使用一次。在你的实例上打开以下 URL 之一,并使用所有者的 SSO 账户登录。请在隐私窗口中打开链接,不要分享它;该令牌只能使用一次,60 分钟后过期。

```text
/api/auth/oidc/start?setupToken=<token>
/api/auth/saml/start?setupToken=<token>
```

关联是永久性的。该命令只能在主机本地运行,并需要开启 users & teams。

---

## 用于备份的 SSO 重新认证

实例和工作区的导出与导入会要求你再次证明身份。除了密码之外,你还可以在备份对话框(**Settings → Data & backup**)中使用 **Verify with single sign-on**。当你的账户关联了 OIDC 或 SAML 身份时会出现该按钮(两者都已关联时,请选择提供方)。

- 它会将你跳转到 IdP 进行一次**全新**的登录。OIDC 会被要求重新认证(`prompt=login`、`max_age=0`),且 id_token 必须携带 `auth_time`;SAML 会请求 `ForceAuthn`。省略 `auth_time` 的提供方不能用于此目的。
- 你会回到同一个对话框,并显示 **Verified with single sign-on**。该证明是**一次性**的,有效期 **5 分钟**:可用于一次导入或一次下载。
- 它绑定到该具体操作、你的用户,以及(对于工作区操作)该工作区。失败或重复使用的尝试会消耗掉它,之后只接受新的 SSO 验证,不接受密码。
- **导入:** 页面会在跳转 IdP 时重新加载,因此回来后对话框会要求你**重新选择备份文件**。
- **谁可以操作:** 工作区备份需要工作区 **owner**。实例备份需要实例 **owner 或 admin**。强制执行会替换不同用户的实例恢复仅限 owner。
- **CLI 无法使用 SSO 证明。** 它们属于浏览器会话;CLI 令牌和本地主体会被拒绝。密码方式参见[安全](/zh-CN/users/security)。

---

## 通用 OIDC 参考

tokenhop 使用带 PKCE(`S256`)和 nonce 的授权码流程,并将 client secret 以 POST 方式发送到令牌端点。

| 设置(Settings → Single sign-on)                  | 键                 | 默认值                 |
| ------------------------------------------------ | ------------------ | ---------------------- |
| Sign-in method (Password only / SSO only / Both) | `authMode`         | `password`             |
| Protocol (OIDC / SAML 2.0)                       | `ssoType`          | `oidc`                 |
| Issuer URL                                       | `oidcIssuerUrl`    | 空                     |
| Client ID                                        | `oidcClientId`     | 空                     |
| Client secret(只写)                              | `oidcClientSecret` | 空                     |
| Scopes                                           | `oidcScopes`       | `openid profile email` |
| Button label                                     | `oidcLoginLabel`   | `Sign in with OIDC`    |
| OIDC groups claim(Admin → SSO provisioning)      | `ssoGroupsClaim`   | `groups`               |

- **需要在 IdP 注册的重定向 URI:** `<public origin>/api/auth/oidc/callback`。登录从 `/api/auth/oidc/start` 开始。
- **公网源:** 当 tokenhop 位于代理之后时,请将 `BASE_URL` 设置为确切的公网协议、主机和端口。否则 tokenhop 会从请求头推断。
- **发现:** `<issuer>/.well-known/openid-configuration` 必须能够加载。它必须包含授权、令牌和 JWKS 端点,如果你依赖组的回退读取,还需包含 UserInfo。
- **令牌检查:** id_token 的 issuer、audience(client ID)和 nonce 必须匹配。`RS*`、`PS*`、`ES*` 和 `EdDSA` 使用 JWKS 验证;`HS*` 使用 client secret 验证(见上文)。
- **使用的声明:** `sub`(必需,与 `iss` 一起)、`email` 和 `email_verified`(用于所有者关联和邀请),以及用于显示名称的 `preferred_username`、`email` 或 `name`。
- **回调错误**会以简短消息显示在登录页面上,例如 `oidc_invalid_state`(登录已过期或在另一个标签页中发起)和 `sso_groups_unavailable`。

---

## SAML 参考

| 设置                                            | 键                    | 默认值                  |
| ----------------------------------------------- | --------------------- | ----------------------- |
| Single sign-on service URL                      | `samlEntryPoint`      | 空                      |
| SP entity ID / audience                         | `samlIssuer`          | `urn:tokenhop:sp`       |
| IdP X.509 certificate                           | `samlCert`            | 空                      |
| Login button label                              | `samlLoginLabel`      | `Sign in with SAML SSO` |
| Email claim attribute                           | `samlAttributeEmail`  | `email`                 |
| Display name claim                              | `samlAttributeName`   | `name`                  |
| SAML groups attribute(Admin → SSO provisioning) | `samlAttributeGroups` | `groups`                |

- **ACS(回调)URL:** `<public origin>/api/auth/saml/acs`。登录从 `/api/auth/saml/start` 开始。
- **SP 元数据 XML:** `<public origin>/api/auth/saml/metadata`(在设置页面复制或点击 **Download XML**)。元数据根据你请求时使用的源生成,因此当 tokenhop 位于代理之后时,请通过公网 URL 打开它。
- **导入:** **Upload metadata XML** 会从你的 IdP 元数据中填入 SSO URL 和证书。**Test sign-in** 会检查配置。
- **签名:** 响应**和**断言都必须使用你粘贴的证书签名。未签名或部分签名的响应会被拒绝。允许的时钟偏差:60 秒。
- **NameID:** NameID 是账户的稳定 subject。请使用 `EmailAddress` 或 `Unspecified`,并使用不会改变的值。
- **组:** 发送一个多值属性,其名称与 **SAML groups attribute** 中设置的一致(精确键名,URI 风格的名称按字面保留)。与 OIDC 一样,该属性必须存在,空列表是可以的。
- 在现有安装上**更改 entity ID** 时,需要在 IdP 上同步完成相同的更改(参见[升级](/zh-CN/upgrading))。

---

## 登录故障排查

| 登录页面上的消息                                         | 含义                                                            |
| -------------------------------------------------------- | --------------------------------------------------------------- |
| Your account is not in a group that may sign in here.    | 已设置 **Allowed groups**,且该用户不匹配其中任何一个。          |
| Your sign-in provider did not send group information.    | 缺少组声明或属性。请检查作用域映射、**Scopes** 字段和声明名称。 |
| This single sign-on account isn't linked to a user here. | 无法为未关联的身份创建账户。请先关联所有者,或联系管理员。       |
| This account is waiting for an admin to approve it.      | 待批准。                                                        |
| Could not finish setting up your account.                | 某个工作区映射指向不存在的工作区或个人工作区。                  |

---

## 下一步

- [概念](/zh-CN/users/concepts):实例角色、工作区和成员资格
- [团队](/zh-CN/users/teams):邀请、成员和工作区管理
- [安全](/zh-CN/users/security):加密、备份和被锁定后的恢复
