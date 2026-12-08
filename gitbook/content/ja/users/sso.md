# シングルサインオン(OIDCとSAML)

アイデンティティプロバイダー(IdP)でtokenhopにサインインできるようにし、IdPのグループをインスタンスロールとワークスペースにマッピングします。このページでは、まずauthentikを例に手順を説明し、その後に汎用のOIDCとSAMLの正確な設定を一覧にします。

> **グループとワークスペースのマッピングには users & teams のオンが必要です。** ここで説明するマッピング(許可グループ、管理者グループ、グループ → ワークスペース、承認待ち)は、users & teams スイッチがオンの場合にのみ動作します: Settings → Instance → Users & teams、または `TOKENHOP_MULTI_USER=on`(v1.1.0から利用でき、デフォルトではオフ)。スイッチがオフの場合、SSOは単一の管理者のための単純なサインインです。用語(インスタンスロール、ワークスペース、メンバーシップ)については[基本概念](/ja/users/concepts)を参照してください。

---

## SSOサインインの仕組み

1. ユーザーがログインページのSSOボタンをクリックします。tokenhopはその人をIdPに送ります。
2. IdPは検証済みのアイデンティティを返します。発行者とサブジェクト(OIDCの `sub`、またはSAMLのNameID)に加え、通常はメールアドレスとグループの一覧です。
3. tokenhopは、その `(issuer, subject)` の組に紐付いたアカウントを探します。**メールアドレスだけでアカウントを紐付けることは決してありません。**
4. 初めてのアイデンティティは新しいアカウントになります。デフォルトロールが **User** に設定されていない限り **Pending approval** の状態から始まり、管理者が承認します([承認待ち](#承認待ち)を参照)。
5. ログインのたびにグループが読み直され、ロールとワークスペースのメンバーシップが再同期されます。

---

## 実例: authentik(OIDC)

### 1. プロバイダーを作成する

authentikで、OAuth2/OpenIDプロバイダー(とそれを使うアプリケーション)を作成します:

- **Client type:** confidential。**Client ID** と **Client Secret** を控えておきます。
- **Redirect URI:** `https://tokenhop.example.com/api/auth/oidc/callback` に対する厳密一致(strict)。実際の公開URLを使ってください。
- **Signing Key: 証明書を選択します。** 利用可能な任意の証明書と鍵のペアを選びます(authentikには自己署名のものが付属しています)。v0.5.2より前のビルドはこれがないとサインインできず、現在のビルドでも強く推奨されます(下記参照)。

### 署名鍵が重要な理由

署名鍵が選択されていない場合、authentikはid_tokenを `HS256` とプロバイダーのクライアントシークレットで署名します。これらに対する公開鍵(JWKS)は公開されません。tokenhopでの動作はビルドによって異なります:

- **現在のビルド**は、`HS256`、`HS384`、`HS512` のid_tokenをクライアントシークレットで検証します。ただし、IdPのディスカバリードキュメントの `id_token_signing_alg_values_supported` にそのアルゴリズムが記載されている場合に限ります(ディスカバリーに使えるものが何も記載されていない場合は、非対称アルゴリズムのみが受け入れられます)。署名なし(`alg: none`)のトークンは常に拒否され、ログインのnonceは常にチェックされます。サインインは成功します。
- **古いビルド**(v0.5.2より前)は非対称署名のみを受け入れ、authentikのデフォルトの `HS256` トークンではログインに失敗していました。

現在のビルドでも、署名鍵を選択してください。Settings → Single sign-on → **Test sign-in** は、プロバイダーが `HS*` しか提供していない場合に警告し、`RS256` の鍵を推奨します。非対称鍵であれば、クライアントシークレットをローテーションしても動作し続けます。

### 2. groupsのスコープマッピングを追加する

authentikはデフォルトではgroupsクレームを送りません。スコープ名 `groups` と次の式で**スコープマッピング**を作成します:

```python
return {"groups": [group.name for group in request.user.all_groups()]}
```

`all_groups()` には親グループが含まれます。直接のメンバーシップだけを送るには、代わりに `user.groups.all()` を使います。その後:

- マッピングをプロバイダーの **Scopes** に追加します。
- tokenhopの **Scopes** 欄(次の手順)に `groups` を追加します。クライアントがそのスコープを要求しないと、authentikはクレームを返さないためです。

tokenhopは、まずid_tokenからクレームを読みます。クレームがない場合は、アクセストークンでUserInfoエンドポイントを呼び出し、そこから読みます。authentikでこれを機能させる方法は2つあります:

- プロバイダーで **Include claims in id_token** を有効にし、グループがid_tokenに含まれるようにします。そうしないと、authentikはスコープマッピングのクレームをUserInfoからのみ返します。
- または、これをオフのままにしてUserInfoエンドポイントに到達できるようにしておきます。UserInfoの応答には、id_tokenと同じ `sub`(および存在する場合は `iss`)が含まれている必要があり、タイムアウトは5秒です。

**グループを持たないユーザーであっても、常にクレームを送ってください。** どちらの場所でもクレームがないか不正な形式の場合、グループの制限が設定されていなくても、ログインは "Your sign-in provider did not send group information" で拒否されます。空のリストは問題ありません。

### 3. tokenhopを設定する

**Settings → Single sign-on** を開きます:

| 項目                      | 値                                                                        |
| ------------------------- | ------------------------------------------------------------------------- |
| Protocol                  | OIDC                                                                      |
| Issuer URL                | `https://auth.example.com/application/o/<slug>/`                          |
| Client ID / Client secret | authentikのプロバイダーから取得。シークレットは保存後は書き込み専用です。 |
| Scopes                    | `openid profile email groups`                                             |

**Save OIDC settings** をクリックし、次に **Test sign-in** をクリックします(保存し、ディスカバリードキュメントを読み込み、クライアントシークレットをチェックします)。

テスト中は **Sign-in method** を **Both** に設定し、パスワードでのログインも使えるようにしておきます。SSOが動作したら **SSO only** に切り替えます。ロックアウトされた場合は、[セキュリティ](/ja/users/security)の `tokenhop auth reset-mode password` を参照してください。

### 4. グループポリシーを設定する

**Admin → SSO provisioning** を開きます(users & teams のオンと、設定の権限、つまりオーナーまたは管理者が必要です):

- **OIDC groups claim:** クレームのパス。デフォルトは `groups`。ネストしたクレームはドットで区切り、最大5階層です。
- **Default role:** **Pending approval**(デフォルト)または **User**。
- **Allowed groups:** 1行に1つのグループ名。**空の場合、認証されたすべてのアイデンティティがサインインできます。** 設定した場合、ユーザーは少なくとも1つのグループに属している必要があります。
- **Admin groups:** メンバーはインスタンス管理者になります。
- **Workspace mapping:** グループ → 共有ワークスペース + ロール(Manager、Member、Viewer)。

**Preview draft** は、保存前の下書きを自分のアイデンティティに対してテストします。IdPが送ったグループ、サインインの判定、管理者への一致、新しいアカウントのロール、結果として得られるワークスペースのメンバーシップが表示されます。何も保存されず、自分のアカウントも変更されません。

グループ名は完全一致(大文字と小文字を区別)で照合されます。1回のログインで読み込まれるグループは最大100個で、それぞれ最大256文字です。スカラーの文字列は1つのグループとして扱われます。tokenhopはカンマ区切りの文字列を分割しません。

---

## グループがロールとメンバーシップになる仕組み

- **Allowed groups** はサインインを制限します。どの許可グループにも属さないユーザーには "Your account is not in a group that may sign in here." と表示されます。
- **Admin groups:** そのいずれかに属する `user` または `pending` のユーザーは `admin` になり、IdPによって付与されたものとしてマークされます。後でそのグループから外れると、IdPによって付与された管理者ロールは `user` に戻ります。手動で昇格された管理者がSSOによって降格されることはなく、**owner** がSSOによって変更されることもありません。
- **Workspace mapping:** 一致する各グループが、ユーザーを対象のワークスペースに追加します。複数のグループが1つのワークスペースを指している場合は、**最も高い**ロールが優先されます(Manager > Member > Viewer)。対象にできるのは**共有**ワークスペースだけです。削除されたワークスペースや個人ワークスペースへのマッピングがあると、マップを修正するまでログインは "Could not finish setting up your account" で失敗します。
- **同期されるのはIdP由来のメンバーシップのみです。** 手動や招待で追加されたメンバーシップに触れることはありません。ユーザーをグループから外すと、IdPが作成したメンバーシップだけが削除されます。
- ロールやメンバーシップが変わると、そのユーザーのセッションは取り消され(セッションバージョンが上がります)、新しいアクセス権で再度サインインすることになります。

### 承認待ち

**Default role = Pending approval** の場合、新しいSSOアカウントは **Waiting for approval** の画面に入り、サインインも何かへの参加もできません。管理者が **Admin → Users → 該当ユーザー** を開き、**Approve as user** をクリックします。その後、ユーザーは再度サインインします。有効な[招待](/ja/users/teams)があれば、アカウントは直接 `user` として承認されます。

---

## オーナーのSSOアカウントの紐付け

オーナーはSSOの設定前から存在します(パスワードログインから作成されます)。SSOのアイデンティティがオーナーに紐付けられるのは、2つの明示的な証明のいずれかを通した場合だけです。そのため、先にサインインした第三者がオーナーアカウントを乗っ取ることはできません。オーナーが紐付けるまで、オーナーのSSOログインは別の承認待ちアカウントを作成します。

### 方法1: `TOKENHOP_OWNER_EMAIL`

環境変数にオーナーのメールアドレスを設定します:

```bash
TOKENHOP_OWNER_EMAIL=owner@example.com
```

**検証済み**のメールアドレスが一致する(大文字と小文字を区別しない)最初のSSOログインがオーナーに紐付けられます。これが機能するのは**一度だけ**です。IdPはid_tokenで `email` **と** `email_verified: true` を送る必要があります。そうでない場合、そのログインは別の承認待ちユーザーとしてプロビジョニングされます。SAMLの場合、設定されたメール属性(または `email`、`mail` など)からのメールアドレス形式の値、または `emailAddress` 形式のNameIDが検証済みとみなされます。

### 方法2: セットアップトークン

SSOが設定されていて、`TOKENHOP_OWNER_EMAIL` もSSOの紐付けも存在しない場合、tokenhopは起動時に1回限りのオーナーセットアップトークンをサーバー出力に表示します。ホストからいつでも新しいトークンを発行できます:

```bash
tokenhop auth setup-token [--port <port>]
```

トークンは60分間有効で、1回だけ使えます。インスタンスで次のいずれかのURLを開き、オーナーのSSOアカウントでサインインします。リンクはプライベートウィンドウで開き、共有しないでください。トークンは1回限りで、60分で期限切れになります。

```text
/api/auth/oidc/start?setupToken=<token>
/api/auth/saml/start?setupToken=<token>
```

紐付けは永続的です。このコマンドはホストローカルで、users & teams のオンが必要です。

---

## バックアップのためのSSO再認証

インスタンスとワークスペースのエクスポートおよびインポートでは、本人であることを再度証明する必要があります。パスワードに加えて、バックアップのダイアログ(**Settings → Data & backup**)で **Verify with single sign-on** を使えます。このボタンは、アカウントにOIDCまたはSAMLのアイデンティティが紐付いている場合に表示されます(両方が紐付いている場合はプロバイダーを選びます)。

- IdPで**新たに**サインインするよう送られます。OIDCには再認証が要求され(`prompt=login`、`max_age=0`)、id_tokenには `auth_time` が含まれている必要があります。SAMLは `ForceAuthn` を要求します。`auth_time` を省略するプロバイダーはこの用途には使えません。
- **Verified with single sign-on** の状態で同じダイアログに戻ります。証明は**1回限り**で、有効期間は**5分**です。インポート1回またはダウンロード1回に使えます。
- 証明はその操作、ユーザー、そして(ワークスペースの操作の場合は)ワークスペースに厳密に紐付けられます。失敗した試行や再利用された試行で証明は消費され、その後は新しいSSOチェックだけが受け付けられ、パスワードは受け付けられません。
- **インポート:** ページはIdPで再読み込みされるため、戻ってきた後にダイアログで**バックアップファイルを選び直す**よう求められます。
- **誰が:** ワークスペースのバックアップにはワークスペースの **owner** が必要です。インスタンスのバックアップにはインスタンスの **owner または admin** が必要です。異なるユーザーを置き換えるインスタンス復元の強制は、オーナーのみが行えます。
- **CLIはSSOの証明を使えません。** 証明はブラウザーセッションに属するもので、CLIトークンやローカルのプリンシパルは拒否されます。パスワードを使う方法は[セキュリティ](/ja/users/security)を参照してください。

---

## 汎用OIDCリファレンス

tokenhopはPKCE(`S256`)とnonceを使った認可コードフローを使い、クライアントシークレットをトークンエンドポイントにPOSTします。

| 設定(Settings → Single sign-on)                  | キー               | デフォルト             |
| ------------------------------------------------ | ------------------ | ---------------------- |
| Sign-in method (Password only / SSO only / Both) | `authMode`         | `password`             |
| Protocol (OIDC / SAML 2.0)                       | `ssoType`          | `oidc`                 |
| Issuer URL                                       | `oidcIssuerUrl`    | 空                     |
| Client ID                                        | `oidcClientId`     | 空                     |
| Client secret(書き込み専用)                      | `oidcClientSecret` | 空                     |
| Scopes                                           | `oidcScopes`       | `openid profile email` |
| Button label                                     | `oidcLoginLabel`   | `Sign in with OIDC`    |
| OIDC groups claim (Admin → SSO provisioning)     | `ssoGroupsClaim`   | `groups`               |

- **IdPに登録するリダイレクトURI:** `<public origin>/api/auth/oidc/callback`。ログインは `/api/auth/oidc/start` から始まります。
- **公開オリジン:** tokenhopがプロキシの背後にある場合は、`BASE_URL` に正確な公開スキーム、ホスト、ポートを設定します。設定しない場合、tokenhopはリクエストヘッダーから導出します。
- **ディスカバリー:** `<issuer>/.well-known/openid-configuration` が読み込める必要があります。認可、トークン、JWKSの各エンドポイントに加え、groupsのフォールバックに頼る場合はUserInfoも含まれている必要があります。
- **トークンのチェック:** id_tokenの発行者、オーディエンス(クライアントID)、nonceが一致する必要があります。`RS*`、`PS*`、`ES*`、`EdDSA` はJWKSで、`HS*` はクライアントシークレットで検証されます(上記参照)。
- **使用されるクレーム:** `sub`(`iss` とともに必須)、`email` と `email_verified`(オーナーの紐付けと招待)、表示名には `preferred_username`、`email`、`name`。
- **コールバックのエラー**は、ログインページに短いメッセージとして表示されます。例: `oidc_invalid_state`(サインインの期限切れ、または別のタブで開始された)や `sso_groups_unavailable`。

---

## SAMLリファレンス

| 設定                                             | キー                  | デフォルト              |
| ------------------------------------------------ | --------------------- | ----------------------- |
| Single sign-on service URL                       | `samlEntryPoint`      | 空                      |
| SP entity ID / audience                          | `samlIssuer`          | `urn:tokenhop:sp`       |
| IdP X.509 certificate                            | `samlCert`            | 空                      |
| Login button label                               | `samlLoginLabel`      | `Sign in with SAML SSO` |
| Email claim attribute                            | `samlAttributeEmail`  | `email`                 |
| Display name claim                               | `samlAttributeName`   | `name`                  |
| SAML groups attribute (Admin → SSO provisioning) | `samlAttributeGroups` | `groups`                |

- **ACS(コールバック)URL:** `<public origin>/api/auth/saml/acs`。ログインは `/api/auth/saml/start` から始まります。
- **SPメタデータXML:** `<public origin>/api/auth/saml/metadata`(設定ページでコピーするか **Download XML**)。メタデータはリクエストしたオリジンから生成されるため、tokenhopがプロキシの背後にある場合は公開URL経由で開いてください。
- **インポート:** **Upload metadata XML** は、IdPのメタデータからSSO URLと証明書を入力します。**Test sign-in** は設定をチェックします。
- **署名:** レスポンス**と**アサーションの両方が、貼り付けた証明書で署名されている必要があります。署名なしや一部のみ署名されたレスポンスは拒否されます。許容される時刻のずれ: 60秒。
- **NameID:** NameIDはアカウントの安定したサブジェクトです。`EmailAddress` または `Unspecified` を使い、変わらない値にしてください。
- **グループ:** **SAML groups attribute** で指定した名前の複数値属性を送ります(キーは完全一致で、URI形式の名前もそのまま扱われます)。OIDCと同様に属性は必須で、空のリストは問題ありません。
- 既存のインストールで**エンティティIDを変更する**場合は、IdP側でも同じ変更を同時に行う必要があります([アップグレード](/ja/upgrading)を参照)。

---

## サインインのトラブルシューティング

| ログインページのメッセージ                               | 意味                                                                                                                   |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Your account is not in a group that may sign in here.    | **Allowed groups** が設定されていて、ユーザーがどれにも一致しません。                                                  |
| Your sign-in provider did not send group information.    | groupsのクレームまたは属性がありません。スコープマッピング、**Scopes** 欄、クレーム名を確認してください。              |
| This single sign-on account isn't linked to a user here. | 紐付いていないアイデンティティをプロビジョニングできませんでした。先にオーナーを紐付けるか、管理者に依頼してください。 |
| This account is waiting for an admin to approve it.      | 承認待ちです。                                                                                                         |
| Could not finish setting up your account.                | ワークスペースのマッピングが、存在しないワークスペースまたは個人ワークスペースを指しています。                         |

---

## 次のステップ

- [基本概念](/ja/users/concepts): インスタンスロール、ワークスペース、メンバーシップ
- [チームでの利用](/ja/users/teams): 招待、メンバー、ワークスペースの管理
- [セキュリティ](/ja/users/security): 暗号化、バックアップ、ロックアウトからの復旧
