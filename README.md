# 📊 チームガントチャート

小規模チーム（2〜5名）向けのシンプルなガントチャートアプリです。
Docker でのオンプレミス展開と、サーバー不要のスタンドアロン版の両方に対応しています。

---

## ✨ 機能一覧

| 機能 | 説明 |
|------|------|
| 👤 ユーザーログイン | ユーザー名 + パスワードで個人データを管理（Docker版） |
| 📋 プロジェクト管理 | プロジェクトの作成・編集・アーカイブ |
| ✅ タスク管理 | タスクの追加・編集・削除・子タスク（階層構造） |
| 👥 担当者割り当て | 複数担当者対応（カンマ区切り） |
| 📊 ガントチャート | ドラッグ＆ドロップでバー移動・リサイズ・行並び替え |
| 📋 リストビュー | テーブル形式でタスクを確認 |
| 🗂️ 全体概要 | 全プロジェクトの進捗を一覧表示（プロジェクト別／メンバー別） |
| 📦 アーカイブ | 完了プロジェクトをアーカイブ→復元・コピーして再利用 |
| 🎨 カラーラベル | プロジェクト・タスクごとにカラー設定 |

---

## 🚀 クイックスタート（スタンドアロン版）

**サーバー不要・ブラウザだけで動かしたい場合はこちら。**
データはブラウザの localStorage に保存されます。

1. `standalone/index.html` をダウンロード
2. ブラウザで開く
3. ユーザー名を入力してすぐに使える

> ⚠️ スタンドアロン版はデータが各自のブラウザに保存されるため、チームメンバー間でのデータ共有はできません。

---

## 🐳 Docker デプロイ（チーム共有版）

PostgreSQL にデータを保存し、チーム全員が同じサーバーを利用できます。

### 前提条件

- Docker Engine 24.0 以上
- Docker Compose v2.0 以上

### セットアップ

```bash
# 1. リポジトリをクローン
git clone https://github.com/your-username/team-gantt-chart.git
cd team-gantt-chart

# 2. 環境変数ファイルを作成
cp .env.example .env

# 3. .env を編集（必ずパスワードを変更してください）
nano .env
```

**.env の設定例：**

```env
# DBパスワード（必ず変更）
DB_PASSWORD=MyStr0ngPassw0rd!

# JWTシークレット（必ず変更 / openssl rand -base64 32 で生成推奨）
JWT_SECRET=ランダムな長い文字列をここに

# 公開ポート（デフォルト: 3000）
APP_PORT=3000
```

### 起動

```bash
docker compose up -d --build
```

ブラウザで `http://サーバーIP:3000` を開いて利用開始。

### 動作確認

```bash
curl http://localhost:3000/api/health
# → {"status":"ok","db":"connected"}
```

---

## 📁 ディレクトリ構成

```
team-gantt-chart/
├── README.md               # このファイル
├── .gitignore
├── .env.example            # 環境変数テンプレート
├── docker-compose.yml      # Docker Compose 設定
├── Dockerfile              # Node.js アプリのコンテナ定義
├── package.json
├── server.js               # Express API サーバー
├── db/
│   └── init.sql            # PostgreSQL 初期化 SQL
├── public/
│   └── index.html          # Docker版フロントエンド（API連携）
└── standalone/
    └── index.html          # スタンドアロン版（ブラウザ単体）
```

---

## 🔧 運用コマンド

```bash
# 停止
docker compose down

# 再起動
docker compose restart app

# ログ確認
docker compose logs app -f

# データを残したまま停止
docker compose stop
```

---

## 💾 データバックアップ

```bash
# バックアップ
docker exec gantt-db pg_dump -U gantt ganttdb > backup_$(date +%Y%m%d).sql

# リストア
cat backup_20240101.sql | docker exec -i gantt-db psql -U gantt ganttdb
```

---

## 🔐 API エンドポイント

| メソッド | パス | 説明 |
|----------|------|------|
| POST | `/api/auth/register` | 新規ユーザー登録 |
| POST | `/api/auth/login` | ログイン（JWT返却） |
| POST | `/api/auth/change-password` | パスワード変更 |
| GET | `/api/data` | プロジェクトデータ取得 |
| PUT | `/api/data` | プロジェクトデータ保存 |
| GET | `/api/health` | サーバー・DB 疎通確認 |

---

## 🛠️ 技術スタック

- **フロントエンド:** Vanilla JavaScript / HTML / CSS（フレームワーク不使用）
- **バックエンド:** Node.js + Express
- **データベース:** PostgreSQL（JSONB でプロジェクトデータを保存）
- **認証:** bcryptjs + JWT
- **インフラ:** Docker / Docker Compose

---

## 📝 ライセンス

MIT License
