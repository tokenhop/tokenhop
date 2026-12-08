# 🏠 ローカルホストデプロイメント

開発と個人利用のため、ローカルマシンでtokenhopを実行。

---

## 📦 インストール

npm経由でtokenhopをグローバルインストール:

```bash
npm install -g tokenhop
```

**要件:**

- Node.js 20以上
- npm 9以上

---

## 🚀 サーバーの起動

一つのコマンドでtokenhopを起動:

```bash
tokenhop
```

ダッシュボードが自動的にブラウザで `http://localhost:3000` に開きます。

**デフォルト設定:**

- **ダッシュボード**: `http://localhost:3000`
- **APIエンドポイント**: `http://localhost:20128/v1`
- **データディレクトリ**: `~/.tokenhop`

---

## 🔧 設定

### カスタムデータディレクトリ

環境変数を使ってカスタムデータディレクトリを設定:

```bash
DATA_DIR=/path/to/data tokenhop
```

### カスタムポート

APIポート(20128)とダッシュボードポート(3000)はアプリケーションで設定されています。変更するにはソースコードを修正するか、サポートされている場合は環境変数を使用してください。

---

## 🛑 サーバーの停止

tokenhopが実行されているターミナルで `Ctrl+C` を押します。

```bash
# tokenhopを実行しているターミナル
^C  # Ctrl+Cを押す
```

サーバーはグレースフルにシャットダウンし、すべてのデータを保存します。

---

## 🔄 サーバーの再起動

起動コマンドを再度実行するだけです:

```bash
tokenhop
```

すべての設定、APIキー、コンボはデータディレクトリに保持されます。

---

## 📊 tokenhopの更新

最新バージョンに更新:

```bash
npm update -g tokenhop
```

現在のバージョンを確認:

```bash
npm list -g tokenhop
```

---

## 🔍 トラブルシューティング

### ポートがすでに使用されている

ポート20128または3000がすでに使用されている場合:

```bash
# ポートを使用しているプロセスを検索 (macOS/Linux)
lsof -i :20128
lsof -i :3000

# プロセスを終了
kill -9 <PID>
```

### 権限エラー

インストール中に権限エラーが発生した場合:

```bash
# sudoを使用 (非推奨)
sudo npm install -g tokenhop

# またはnpm権限を修正 (推奨)
mkdir ~/.npm-global
npm config set prefix '~/.npm-global'
echo 'export PATH=~/.npm-global/bin:$PATH' >> ~/.bashrc
source ~/.bashrc
```

### データディレクトリの問題

データディレクトリにアクセスできない場合:

```bash
# 権限を確認
ls -la ~/.tokenhop

# 権限を修正
chmod 755 ~/.tokenhop
```

---

## 📁 データディレクトリ構造

```
~/.tokenhop/
├── db/
│   ├── data.sqlite   # メインデータベース (プロバイダー、コンボ、設定、使用量、リクエストログ)
│   └── backups/      # 移行・インポート・キー変更の前に作成される自動バックアップ
├── keys/master       # 暗号化された認証情報のマスターキー (ユーザーとチーム有効時)
├── mitm/             # MITM ルート CA と証明書
└── logs/             # MITM ログ
```

**データのバックアップ:**

```bash
# 先に tokenhop を停止: SQLite は最近の書き込みを data.sqlite-wal に保持します
# バックアップ
cp -r ~/.tokenhop ~/.tokenhop.backup

# 復元
cp -r ~/.tokenhop.backup ~/.tokenhop
```

---

## 🔗 次のステップ

- [プロバイダーを接続](/providers/subscription.md)
- [コンボを作成](/features/combos.md)
- [CLIツールとの統合](/integration/other-tools.md)
