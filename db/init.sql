-- ================================================================
-- Gantt Chart App - PostgreSQL 初期化スクリプト
-- ================================================================

CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  username      VARCHAR(50) UNIQUE NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  is_admin      BOOLEAN NOT NULL DEFAULT FALSE,
  user_type     VARCHAR(20) NOT NULL DEFAULT 'partner',
  data          JSONB NOT NULL DEFAULT '{"projects":[]}'::jsonb,
  created_at    TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at    TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- updated_at を自動更新するトリガー
CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_users_updated_at ON users;
CREATE TRIGGER trg_users_updated_at
  BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ================================================================
-- 全ユーザー共有のプロジェクトデータ（1行のみ）
-- ================================================================
CREATE TABLE IF NOT EXISTS app_data (
  id   INTEGER PRIMARY KEY DEFAULT 1,
  data JSONB NOT NULL DEFAULT '{"projects":[]}'::jsonb,
  CHECK (id = 1)
);
-- 初期行を挿入（存在しない場合のみ）
INSERT INTO app_data (id, data) VALUES (1, '{"projects":[]}') ON CONFLICT DO NOTHING;

-- タスクテーブル（parent_id で親子関係を管理、id SERIAL がチケット番号）
CREATE TABLE IF NOT EXISTS tasks (
  id          SERIAL PRIMARY KEY,
  project_id  TEXT NOT NULL,
  parent_id   INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  assignee    TEXT    NOT NULL DEFAULT '',
  start_date  TEXT    NOT NULL,
  end_date    TEXT    NOT NULL,
  progress    INTEGER NOT NULL DEFAULT 0,
  color       TEXT    NOT NULL DEFAULT '#6366F1',
  memo        TEXT    NOT NULL DEFAULT '',
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);

-- 初回登録ユーザーを自動的に管理者にするトリガー
CREATE OR REPLACE FUNCTION set_first_user_admin()
RETURNS TRIGGER AS $$
BEGIN
  -- テーブルにまだ誰もいなければ admin フラグを立てる
  IF (SELECT COUNT(*) FROM users) = 0 THEN
    NEW.is_admin   := TRUE;
    NEW.user_type  := 'employee';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_first_user_admin ON users;
CREATE TRIGGER trg_first_user_admin
  BEFORE INSERT ON users
  FOR EACH ROW EXECUTE FUNCTION set_first_user_admin();
