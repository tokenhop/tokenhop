# プロバイダー規約と共有

tokenhopでサブスクリプションのログイン(Claude Pro/Max、ChatGPT/Codex、GitHub Copilot Individualなど)が個人用のままである理由、代わりに何を共有すべきか、そして管理者があえて共有した場合に何が起こるかを説明します。

> **これは法的助言ではありません。** 以下の規約は、各プロバイダーにおける**あなた自身のアカウント**に適用されます。tokenhopは、プロバイダーが与えていない権利をあなたに付与することはできず、あなたの契約で何が許されるかを判断することもありません。プロバイダーの規約は変わります。ここでの引用は **2026-10-20** に確認したものです。何かを共有する前に、ご自身のプランの最新の規約をお読みください。ここで使う用語(ワークスペース、接続、グラント)については[基本概念](/ja/users/concepts)を参照してください。

---

## 要点

- **サブスクリプションのログイン**(個人アカウントでサインインし、tokenhopがOAuthトークンを保存するもの)は、それを購入した本人が使うためのものです。
- **APIキー**、または1人につき1シートの**ビジネス/チームプラン**が、家庭やチームがプロバイダーの想定どおりにアクセスを共有する方法です。
- そのためtokenhopは、サブスクリプションの接続を所有者の個人ワークスペースに置き、**デフォルトでは共有できないようにしています**。共有は、警告が表示され監査される、管理者による意図的な操作です。

---

## プロバイダーの規定

引用は記載したページからそのまま転記したもので、**2026-10-20に確認**しています。引用以外の部分は私たちによる要約であり、プロバイダーの文言ではありません。

### Anthropic(Claude Pro、Max)

Consumer Terms of Service([anthropic.com/legal/consumer-terms](https://www.anthropic.com/legal/consumer-terms)、2026-10-20確認)、第2条:

> You may not share your Account login information, Anthropic API key, or Account credentials with anyone else. You also may not make your Account available to anyone else.

第3条でも、禁止事項の1つとして次のように記載されています:

> Except when you are accessing our Services via an Anthropic API Key or where we otherwise explicitly permit it, to access the Services through automated or non-human means, whether through a bot, script, or otherwise.

Claude Codeの法務・コンプライアンスページ([code.claude.com/docs/en/legal-and-compliance](https://code.claude.com/docs/en/legal-and-compliance)、2026-10-20確認)、"Authentication and credential use":

> Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, or Max plan credentials on behalf of their users.

同じページでは、製品や共有での利用にはAPIキーを使うべきこと、そして顧客が自社の認可済みユーザーのために自分のAPIキーをプロビジョニングすることは制限しないことが述べられています。ただし "provided the resulting usage is billed to the key owner under their agreement with Anthropic (or the applicable provider) and is not resold or intermediated as described above." とされています。

### OpenAI(ChatGPT、ChatGPTプランでのCodex)

Terms of Use([openai.com/policies/terms-of-use](https://openai.com/policies/terms-of-use/)、2026年1月1日発効、2026-10-20確認)、"Registration and access":

> You may not share your account credentials or make your account available to anyone else and are responsible for all activities that occur under your account.

同じページには "Our Business Terms govern use of ChatGPT Enterprise, our APIs, and our other services for businesses and developers." と記載されています。

Using Codex with your ChatGPT plan([help.openai.com](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan)、2026-10-20確認)、"Terms for using Codex":

> When you sign in to Codex using an existing ChatGPT account, the ChatGPT Terms of Use and Privacy Policy—or the corresponding online services agreement for OpenAI API and ChatGPT Enterprise, Education or Business Users—apply to data shared between Codex and ChatGPT.

### GitHub(Copilot Individual)

GitHub Terms of Service([docs.github.com](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service)、2026年4月27日発効、2026-10-20確認)、セクションB.3 "Account Requirements":

> Your login may only be used by one person — i.e., a single login may not be shared by multiple people. A paid Organization may only provide access to as many Personal Accounts as your subscription allows.

Plans for GitHub Copilot([docs.github.com](https://docs.github.com/en/copilot/concepts/billing/individual-plans)、2026-10-20確認)では、Copilot Free、Student、Pro、Pro+、Maxが個人向けプランとして挙げられており、Copilot Businessについては次のように記載されています:

> Made for organizations and enterprises, this plan offers centralized management and Copilot policy control for organization members.

### その他のプロバイダー

tokenhopは、その他のプロバイダー(Google、Cursor、Kiroなど)の規約を確認して**いません**。それらに対する警告ではその旨が明記され、先にプロバイダーの規約を読むよう求められます。

---

## 代わりに共有すべきもの

| 共有する代わりに...          | これを共有する                                                      | 理由                                                                           |
| ---------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Claude Pro/Maxのログイン     | Anthropicの**APIキー**接続、または各自に専用のプランを用意する      | APIキーは、他の人による利用のためにプロバイダーがサポートしている方法です。    |
| ChatGPT/Codexのログイン      | OpenAIの**APIキー**接続、または1人1シートのビジネスプラン           | ビジネスとAPIの利用には、個人のChatGPTアカウントとは異なる規約が適用されます。 |
| Copilot Individualのログイン | **Copilot Business** のシート: 各自が自分のシートでサインインします | 1つのログインは1人のもの。組織向けプランはシート単位です。                     |
| その他の個人ログイン         | APIキー接続、または1人1ログイン                                     | 同じシングルユーザーの考え方が適用されます。                                   |

tokenhopでは、**APIキー接続**は、下記のオーバーライドなしで共有ワークスペースや1人のメンバーに付与できます。tokenhopは `anthropic`、`openai`、その他ほとんどのAPIキープロバイダーを共有可能として扱います。グラントが共有するのは**tokenhopを通じたアクセス**であり、キーそのものではありません。プロバイダーのキーはサーバー上に留まり、メンバーは自分のtokenhopキーを使います。プロバイダーの生のキーをコピーしたり配布したりしないでください。また、アクセスを付与する相手がプロバイダーのプランで認められているか確認してください。

各自が自分のサブスクリプションを持ち込むなら、何も共有する必要はありません。各自が**自分のワークスペース**に自分のログインを追加し、自分のゲートウェイキーを使います。1人がClaude Maxを、もう1人がChatGPT Plusを持っている家庭は、この方法で利用できます。[基本概念](/ja/users/concepts)と[チームでの利用](/ja/users/teams)を参照してください。

---

## tokenhopにおけるサブスクリプション接続の扱い

### デフォルトでは付与不可

- tokenhopのすべてのプロバイダーは、**shareable**(共有可能)または **personal**(個人用)としてマークされています。`anthropic` や `openai` などのAPIキープロバイダーは共有可能です。`claude`、`codex`、`github`(Copilot)、`gemini-cli`、`cursor`、定額制の "coding plan" プロバイダーなどのサブスクリプションプロバイダーは個人用です。
- **OAuthで追加された接続は、常に個人用として扱われます**。そのプロバイダーが本来は共有可能であっても同様です。tokenhopが認識しないプロバイダーも個人用として扱われます。
- 個人用の接続は、インスタンスのオーナーまたは管理者がインスタンスのポリシーを変更し、共有のたびに警告に同意するまで**付与できません**。
- `github` プロバイダーは全体として個人用に分類されています。tokenhopはCopilot BusinessのログインとIndividualのログインを区別しないため、`github` 接続の共有はすべて下記のオーバーライドを経由します。

### オーバーライド: 明示的、警告付き、監査対象

個人用の接続を共有するには、次のすべてを満たす必要があります:

1. Users & teams がオンであること。
2. インスタンスの**オーナーまたは管理者**が **Settings → Security & access → Allow sharing subscription connections** をオンにしていること(デフォルトはオフ)。そこに表示される説明は次のとおりです: "Lets owners and admins share subscription connections after accepting the provider terms warning. Most provider terms forbid account sharing."
3. 共有する人がインスタンスのオーナーまたは管理者であること。ワークスペースのマネージャーはAPIキー接続を共有できますが、個人用の接続は共有できません。
4. 接続の **Share** ダイアログで、管理者が **Provider terms apply** の警告を読み、**I have read the warning above and accept the provider terms.** にチェックを入れること。ポリシーがオフの場合や管理者でない場合、チェックボックスは無効のままで、確認のないグラントはサーバーが拒否します(403)。

サーバーは確認した時刻をグラントに記録し、監査イベント `connectionGrant.create` を書き込みます。グラントを取り消すと `connectionGrant.revoke` が書き込まれます。イベントにはIDとメタデータのみが含まれ、認証情報は含まれません。管理者は **Watch → Audit log** で確認できます。

警告はプロバイダーのファミリー(Anthropic、OpenAI、GitHub、Google)ごとに用意されており、それ以外には汎用版があります。いずれも、オーバーライドがそのプロバイダーの規約に違反する可能性があるという文で締めくくられています。共有する場合、あなたは自分のアカウントについてそのリスクを受け入れることになります。tokenhopは確認を記録しますが、共有を規約に準拠したものにするわけではありません。

共有は、同じダイアログで特定のモデル、リクエストとトークンのレート、予算に制限できます。予算については[チームでの利用](/ja/users/teams)を、認証情報の保存方法については[セキュリティ](/ja/users/security)を参照してください。

---

## サブスクリプションを共有する前のチェックリスト

- [ ] このプランそのものの最新の規約を、要約ではなく原文で読んだ。
- [ ] APIキーやビジネスプランの接続ではこの用途を満たせない。
- [ ] 私の知る限り、利用者全員がアカウント保有者の契約の範囲内にある。不確かな場合は共有しない。
- [ ] プロバイダーがアカウントを停止する可能性があり、それに頼っている全員に影響することを理解している。

---

## 次のステップ

- [基本概念](/ja/users/concepts): ワークスペース、個人と共有、接続
- [チームでの利用](/ja/users/teams): グラント、予算、メンバー
- [セキュリティ](/ja/users/security): 暗号化とバックアップ
