'use strict';

const express   = require('express');
const bcrypt    = require('bcryptjs');
const jwt       = require('jsonwebtoken');
const { Pool }  = require('pg');
const path      = require('path');

const app  = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'change-this-in-production-please';

// ================================================================
// DB接続
// ================================================================
const pool = new Pool({
  host:     process.env.DB_HOST     || 'localhost',
  port:     parseInt(process.env.DB_PORT || '5432'),
  database: process.env.DB_NAME     || 'ganttdb',
  user:     process.env.DB_USER     || 'gantt',
  password: process.env.DB_PASSWORD || 'ganttpass',
});

// DB接続確認（起動時リトライ）
async function waitForDB(retries = 10, delay = 3000) {
  for (let i = 0; i < retries; i++) {
    try {
      await pool.query('SELECT 1');
      console.log('[DB] PostgreSQL に接続しました');
      return;
    } catch (e) {
      console.log(`[DB] 接続待機中... (${i + 1}/${retries})`);
      await new Promise(r => setTimeout(r, delay));
    }
  }
  console.error('[DB] PostgreSQL への接続に失敗しました。');
  process.exit(1);
}

// tasks テーブル作成 + JSONB からのデータ移行
async function initSchema() {
  // tasks テーブルを作成（既存の場合はスキップ）
  await pool.query(`
    CREATE TABLE IF NOT EXISTS tasks (
      id          SERIAL PRIMARY KEY,
      project_id  TEXT    NOT NULL,
      parent_id   INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
      name        TEXT    NOT NULL,
      assignee    TEXT    NOT NULL DEFAULT '',
      start_date  TEXT    NOT NULL,
      end_date    TEXT    NOT NULL,
      progress    INTEGER NOT NULL DEFAULT 0,
      color       TEXT    NOT NULL DEFAULT '#6366F1',
      memo        TEXT    NOT NULL DEFAULT '',
      sort_order  INTEGER NOT NULL DEFAULT 0,
      created_at  TIMESTAMPTZ DEFAULT NOW(),
      updated_at  TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  // created_by カラムが存在しない場合は追加（既存テーブルへの対応）
  await pool.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS created_by TEXT NOT NULL DEFAULT ''`);
  console.log('[DB] tasks テーブルを確認しました');

  // JSONB にタスクが残っていれば tasks テーブルへ移行（一度だけ）
  const taskCount = await pool.query('SELECT COUNT(*) FROM tasks');
  if (parseInt(taskCount.rows[0].count, 10) > 0) {
    console.log('[Migration] tasks テーブルにデータが存在します。移行をスキップします');
    return;
  }
  const dataResult = await pool.query('SELECT data FROM app_data WHERE id = 1');
  if (!dataResult.rows.length) return;

  const appData = dataResult.rows[0].data;
  let migrated = 0;

  async function insertTask(task, projectId, parentDbId, sortOrder) {
    const r = await pool.query(
      `INSERT INTO tasks (project_id, parent_id, name, assignee, start_date, end_date, progress, color, memo, sort_order, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [projectId, parentDbId || null,
       task.name || '', task.assignee || '',
       task.startDate || task.start_date || '',
       task.endDate   || task.end_date   || '',
       task.progress  || 0,
       task.color     || '#6366F1',
       task.memo      || '',
       sortOrder,
       task.createdAt ? new Date(task.createdAt) : new Date()]
    );
    migrated++;
    const newId = r.rows[0].id;
    for (let i = 0; i < (task.children || []).length; i++) {
      await insertTask(task.children[i], projectId, newId, i);
    }
  }

  for (const proj of (appData.projects || [])) {
    for (let i = 0; i < (proj.tasks || []).length; i++) {
      await insertTask(proj.tasks[i], proj.id, null, i);
    }
  }
  if (migrated > 0) console.log(`[Migration] ${migrated} タスクを tasks テーブルへ移行しました`);
}

// tasks テーブルからプロジェクト別タスクツリーを組み立てる
function buildTaskTree(allTasks, projectId, parentId) {
  return allTasks
    .filter(t => t.project_id === projectId && t.parent_id == parentId)
    .sort((a, b) => a.sort_order - b.sort_order)
    .map(t => ({
      id:        String(t.id),
      name:      t.name,
      assignee:  t.assignee || '',
      startDate: t.start_date,
      endDate:   t.end_date,
      progress:  t.progress,
      color:     t.color,
      memo:      t.memo || '',
      children:   buildTaskTree(allTasks, projectId, t.id),
      createdAt:  t.created_at,
      createdBy:  t.created_by || ''
    }));
}

// ================================================================
// ミドルウェア
// ================================================================
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ================================================================
// JWT 認証ミドルウェア
// ================================================================
function authMiddleware(req, res, next) {
  const header = req.headers['authorization'] || '';
  const token  = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: '認証が必要です' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch (e) {
    return res.status(401).json({ error: 'トークンが無効または期限切れです' });
  }
}

// 管理者専用ミドルウェア
function adminMiddleware(req, res, next) {
  if (!req.user.isAdmin) return res.status(403).json({ error: '管理者権限が必要です' });
  next();
}

// ================================================================
// 認証 API
// ================================================================

// POST /api/auth/register  新規ユーザー登録
app.post('/api/auth/register', async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) return res.status(400).json({ error: 'ユーザー名とパスワードを入力してください' });
  if (username.length < 2) return res.status(400).json({ error: 'ユーザー名は2文字以上にしてください' });
  if (password.length < 6) return res.status(400).json({ error: 'パスワードは6文字以上にしてください' });

  try {
    const exists = await pool.query('SELECT id FROM users WHERE username = $1', [username]);
    if (exists.rows.length > 0) return res.status(409).json({ error: 'このユーザー名は既に使われています' });

    const hash = await bcrypt.hash(password, 10);
    // is_admin・user_type はトリガーが自動設定（初回ユーザーは admin=TRUE, user_type='employee'、以降は partner）
    const result = await pool.query(
      'INSERT INTO users (username, password_hash, user_type) VALUES ($1, $2, $3) RETURNING id, username, is_admin, user_type, data',
      [username, hash, 'partner']
    );
    const user  = result.rows[0];
    const token = jwt.sign(
      { id: user.id, username: user.username, isAdmin: user.is_admin, userType: user.user_type },
      JWT_SECRET,
      { expiresIn: '7d' }
    );
    // 共有プロジェクトデータを返す
    const sharedResult = await pool.query('SELECT data FROM app_data WHERE id = 1');
    let sharedData = sharedResult.rows[0]?.data || { projects: [] };
    if (user.user_type === 'partner') {
      sharedData = { ...sharedData, projects: (sharedData.projects || []).filter(p => p.visibility !== 'employee_only') };
    }
    res.json({ token, username: user.username, isAdmin: user.is_admin, userType: user.user_type, data: sharedData });
  } catch (e) {
    console.error('[register]', e);
    res.status(500).json({ error: 'サーバーエラー' });
  }
});

// POST /api/auth/login  ログイン
app.post('/api/auth/login', async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) return res.status(400).json({ error: 'ユーザー名とパスワードを入力してください' });

  try {
    const result = await pool.query('SELECT * FROM users WHERE username = $1', [username]);
    if (result.rows.length === 0) return res.status(401).json({ error: 'ユーザー名またはパスワードが違います' });

    const user = result.rows[0];
    const ok   = await bcrypt.compare(password, user.password_hash);
    if (!ok) return res.status(401).json({ error: 'ユーザー名またはパスワードが違います' });

    const token = jwt.sign(
      { id: user.id, username: user.username, isAdmin: user.is_admin, userType: user.user_type },
      JWT_SECRET,
      { expiresIn: '7d' }
    );
    // 共有プロジェクトデータを返す
    const sharedResult = await pool.query('SELECT data FROM app_data WHERE id = 1');
    let sharedData = sharedResult.rows[0]?.data || { projects: [] };
    if (user.user_type === 'partner') {
      sharedData = { ...sharedData, projects: (sharedData.projects || []).filter(p => p.visibility !== 'employee_only') };
    }
    res.json({ token, username: user.username, isAdmin: user.is_admin, userType: user.user_type, data: sharedData });
  } catch (e) {
    console.error('[login]', e);
    res.status(500).json({ error: 'サーバーエラー' });
  }
});

// POST /api/auth/change-password  パスワード変更（自分）
app.post('/api/auth/change-password', authMiddleware, async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  if (!currentPassword || !newPassword) return res.status(400).json({ error: 'Please enter your password' });
  if (newPassword.length < 6) return res.status(400).json({ error: 'New password must be at least 6 characters' });

  try {
    const result = await pool.query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
    const ok = await bcrypt.compare(currentPassword, result.rows[0].password_hash);
    if (!ok) return res.status(401).json({ error: 'Current password is incorrect' });

    const hash = await bcrypt.hash(newPassword, 10);
    await pool.query('UPDATE users SET password_hash = $1 WHERE id = $2', [hash, req.user.id]);
    res.json({ message: 'Password changed successfully' });
  } catch (e) {
    console.error('[change-password]', e);
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/auth/change-username  ユーザー名変更（自分）
app.post('/api/auth/change-username', authMiddleware, async (req, res) => {
  const { newUsername } = req.body;
  if (!newUsername || newUsername.length < 2) return res.status(400).json({ error: 'Username must be at least 2 characters' });

  try {
    const dup = await pool.query('SELECT id FROM users WHERE username = $1 AND id <> $2', [newUsername, req.user.id]);
    if (dup.rows.length > 0) return res.status(409).json({ error: 'This username is already taken' });

    const oldUsername = req.user.username;
    await pool.query('UPDATE users SET username = $1 WHERE id = $2', [newUsername, req.user.id]);

    // tasks テーブルの assignee を一括置換
    await pool.query('UPDATE tasks SET assignee=$1 WHERE assignee=$2', [newUsername, oldUsername]);

    res.json({ ok: true, oldUsername, newUsername });
  } catch (e) {
    console.error('[change-username]', e);
    res.status(500).json({ error: 'Server error' });
  }
});

// ================================================================
// データ API
// ================================================================

// GET /api/data  プロジェクトメタデータ + タスク件数を返す（タスクツリーは含まない）
app.get('/api/data', authMiddleware, async (req, res) => {
  try {
    const [dataResult, countResult] = await Promise.all([
      pool.query('SELECT data FROM app_data WHERE id = 1'),
      pool.query('SELECT project_id, COUNT(*) AS count FROM tasks GROUP BY project_id')
    ]);
    const meta = dataResult.rows[0]?.data || { projects: [] };
    const taskCounts = {};
    countResult.rows.forEach(r => { taskCounts[r.project_id] = parseInt(r.count, 10); });

    let projects = (meta.projects || []).map(proj => ({
      ...proj,
      taskCount: taskCounts[proj.id] || 0
    }));

    if (req.user.userType === 'partner') {
      projects = projects.filter(p => p.visibility !== 'employee_only');
    }
    res.json({ ...meta, projects });
  } catch (e) {
    console.error('[get-data]', e);
    res.status(500).json({ error: 'サーバーエラー' });
  }
});

// GET /api/projects/:projectId/tasks  プロジェクトのタスクツリーをオンデマンドで取得
app.get('/api/projects/:projectId/tasks', authMiddleware, async (req, res) => {
  const { projectId } = req.params;
  try {
    const dataResult = await pool.query('SELECT data FROM app_data WHERE id = 1');
    const meta = dataResult.rows[0]?.data || { projects: [] };
    const proj = (meta.projects || []).find(p => p.id === projectId);
    if (!proj) return res.status(404).json({ error: 'プロジェクトが見つかりません' });
    if (req.user.userType === 'partner' && proj.visibility === 'employee_only') {
      return res.status(403).json({ error: 'アクセス権限がありません' });
    }
    const tasksResult = await pool.query(
      'SELECT * FROM tasks WHERE project_id = $1 ORDER BY sort_order ASC',
      [projectId]
    );
    res.json({ tasks: buildTaskTree(tasksResult.rows, projectId, null) });
  } catch (e) {
    console.error('[get-project-tasks]', e);
    res.status(500).json({ error: 'サーバーエラー' });
  }
});

// GET /api/overview  Overview専用エンドポイント（全アクティブプロジェクト + タスクツリー）
app.get('/api/overview', authMiddleware, async (req, res) => {
  try {
    const [dataResult, tasksResult] = await Promise.all([
      pool.query('SELECT data FROM app_data WHERE id = 1'),
      pool.query('SELECT * FROM tasks ORDER BY project_id, sort_order ASC')
    ]);
    const meta = dataResult.rows[0]?.data || { projects: [] };
    const allTasks = tasksResult.rows;

    let projects = (meta.projects || [])
      .filter(p => !p.archived)
      .map(proj => ({ ...proj, tasks: buildTaskTree(allTasks, proj.id, null) }));

    if (req.user.userType === 'partner') {
      projects = projects.filter(p => p.visibility !== 'employee_only');
    }
    res.json({ projects });
  } catch (e) {
    console.error('[get-overview]', e);
    res.status(500).json({ error: 'サーバーエラー' });
  }
});

// PUT /api/data  プロジェクトメタデータ保存（tasks は tasks テーブルで管理するため除外）
app.put('/api/data', authMiddleware, async (req, res) => {
  const data = req.body;
  if (!data || !Array.isArray(data.projects)) return res.status(400).json({ error: '不正なデータ形式です' });

  // tasks フィールドを除いたメタデータのみ JSONB へ保存
  const dataToSave = {
    ...data,
    projects: data.projects.map(({ tasks, ...proj }) => proj)
  };

  try {
    await pool.query(
      'INSERT INTO app_data (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = $1',
      [JSON.stringify(dataToSave)]
    );
    res.json({ ok: true });
  } catch (e) {
    console.error('[put-data]', e);
    res.status(500).json({ error: 'サーバーエラー' });
  }
});

// POST /api/projects  プロジェクト作成（対象プロジェクトのみ追記）
app.post('/api/projects', authMiddleware, async (req, res) => {
  const { id, name, color, memo, visibility, createdAt } = req.body;
  if (!id || !name) return res.status(400).json({ error: '不正なデータ形式です' });

  const newProj = {
    id,
    name,
    color: color || '#6366F1',
    memo: memo || '',
    visibility: visibility || 'all',
    createdAt: createdAt || new Date().toISOString()
  };

  try {
    await pool.query(
      `UPDATE app_data SET data = jsonb_set(data, '{projects}', (data->'projects') || $1::jsonb) WHERE id = 1`,
      [JSON.stringify(newProj)]
    );
    res.json({ ok: true });
  } catch (e) {
    console.error('[post-project]', e);
    res.status(500).json({ error: 'サーバーエラー' });
  }
});

// PUT /api/projects/:id  プロジェクト更新（対象プロジェクトのみ変更）
app.put('/api/projects/:id', authMiddleware, async (req, res) => {
  const { id } = req.params;
  const { name, color, memo, visibility, archived } = req.body;

  const updates = {};
  if (name      !== undefined) updates.name       = name;
  if (color     !== undefined) updates.color      = color;
  if (memo      !== undefined) updates.memo       = memo;
  if (visibility !== undefined) updates.visibility = visibility;
  if (archived  !== undefined) updates.archived   = archived;

  try {
    await pool.query(
      `UPDATE app_data
       SET data = jsonb_set(
         data,
         '{projects}',
         (SELECT jsonb_agg(
           CASE WHEN p->>'id' = $1
             THEN p || $2::jsonb
             ELSE p
           END
         ) FROM jsonb_array_elements(data->'projects') p)
       )
       WHERE id = 1`,
      [id, JSON.stringify(updates)]
    );
    res.json({ ok: true });
  } catch (e) {
    console.error('[put-project]', e);
    res.status(500).json({ error: 'サーバーエラー' });
  }
});

// DELETE /api/projects/:id  プロジェクト削除（対象プロジェクトのみ除去）
app.delete('/api/projects/:id', authMiddleware, async (req, res) => {
  const { id } = req.params;
  try {
    await pool.query(
      `UPDATE app_data
       SET data = jsonb_set(
         data,
         '{projects}',
         COALESCE(
           (SELECT jsonb_agg(p)
            FROM jsonb_array_elements(data->'projects') p
            WHERE p->>'id' != $1),
           '[]'::jsonb
         )
       )
       WHERE id = 1`,
      [id]
    );
    await pool.query('DELETE FROM tasks WHERE project_id = $1', [id]);
    res.json({ ok: true });
  } catch (e) {
    console.error('[delete-project]', e);
    res.status(500).json({ error: 'サーバーエラー' });
  }
});

// ================================================================
// 一般ユーザー向け API
// ================================================================

// GET /api/users  ユーザー名一覧取得（認証済みユーザー全員がアクセス可能）
app.get('/api/users', authMiddleware, async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT id, username, user_type FROM users ORDER BY username ASC'
    );
    res.json(result.rows);
  } catch (e) {
    console.error('[/api/users]', e);
    res.status(500).json({ error: 'サーバーエラー' });
  }
});

// ================================================================
// 管理者 API
// ================================================================

// GET /api/admin/users  ユーザー一覧取得
app.get('/api/admin/users', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT id, username, is_admin, user_type, created_at FROM users ORDER BY id ASC'
    );
    res.json(result.rows);
  } catch (e) {
    console.error('[admin/users]', e);
    res.status(500).json({ error: 'サーバーエラー' });
  }
});

// DELETE /api/admin/users/:id  ユーザー削除
app.delete('/api/admin/users/:id', authMiddleware, adminMiddleware, async (req, res) => {
  const targetId = parseInt(req.params.id, 10);
  if (isNaN(targetId)) return res.status(400).json({ error: '無効なユーザーIDです' });
  if (targetId === req.user.id) return res.status(400).json({ error: '自分自身は削除できません' });

  try {
    const target = await pool.query('SELECT id, is_admin FROM users WHERE id = $1', [targetId]);
    if (!target.rows.length) return res.status(404).json({ error: 'ユーザーが見つかりません' });
    if (target.rows[0].is_admin) return res.status(400).json({ error: '管理者ユーザーは削除できません' });

    await pool.query('DELETE FROM users WHERE id = $1', [targetId]);
    res.json({ ok: true });
  } catch (e) {
    console.error('[admin/delete-user]', e);
    res.status(500).json({ error: 'サーバーエラー' });
  }
});

// POST /api/admin/users/:id/reset-password  パスワードリセット
app.post('/api/admin/users/:id/reset-password', authMiddleware, adminMiddleware, async (req, res) => {
  const targetId = parseInt(req.params.id, 10);
  if (isNaN(targetId)) return res.status(400).json({ error: '無効なユーザーIDです' });

  try {
    const target = await pool.query('SELECT id, username FROM users WHERE id = $1', [targetId]);
    if (!target.rows.length) return res.status(404).json({ error: 'ユーザーが見つかりません' });

    // ランダムな仮パスワードを生成（英数字8文字）
    const chars = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let tempPassword = '';
    for (let i = 0; i < 10; i++) tempPassword += chars[Math.floor(Math.random() * chars.length)];

    const hash = await bcrypt.hash(tempPassword, 10);
    await pool.query('UPDATE users SET password_hash = $1 WHERE id = $2', [hash, targetId]);

    res.json({ tempPassword });
  } catch (e) {
    console.error('[admin/reset-password]', e);
    res.status(500).json({ error: 'サーバーエラー' });
  }
});

// POST /api/admin/users/:id/toggle-admin  管理者権限の付与・剥奪
app.post('/api/admin/users/:id/toggle-admin', authMiddleware, adminMiddleware, async (req, res) => {
  const targetId = parseInt(req.params.id, 10);
  if (isNaN(targetId)) return res.status(400).json({ error: '無効なユーザーIDです' });
  if (targetId === req.user.id) return res.status(400).json({ error: '自分自身の権限は変更できません' });

  try {
    const target = await pool.query('SELECT id, is_admin FROM users WHERE id = $1', [targetId]);
    if (!target.rows.length) return res.status(404).json({ error: 'ユーザーが見つかりません' });

    const newFlag = !target.rows[0].is_admin;
    await pool.query('UPDATE users SET is_admin = $1 WHERE id = $2', [newFlag, targetId]);
    res.json({ isAdmin: newFlag });
  } catch (e) {
    console.error('[admin/toggle-admin]', e);
    res.status(500).json({ error: 'サーバーエラー' });
  }
});

// POST /api/admin/users/:id/rename  ユーザー名変更（担当者データも一括更新）
app.post('/api/admin/users/:id/rename', authMiddleware, adminMiddleware, async (req, res) => {
  const targetId = parseInt(req.params.id, 10);
  if (isNaN(targetId)) return res.status(400).json({ error: '無効なユーザーIDです' });

  const { newUsername } = req.body;
  if (!newUsername || newUsername.length < 2) return res.status(400).json({ error: 'Username must be at least 2 characters' });

  try {
    // 現在のユーザー名を取得
    const target = await pool.query('SELECT id, username FROM users WHERE id = $1', [targetId]);
    if (!target.rows.length) return res.status(404).json({ error: 'User not found' });
    const oldUsername = target.rows[0].username;

    if (oldUsername === newUsername) return res.json({ ok: true, username: newUsername });

    // 重複チェック
    const dup = await pool.query('SELECT id FROM users WHERE username = $1 AND id <> $2', [newUsername, targetId]);
    if (dup.rows.length > 0) return res.status(409).json({ error: 'This username is already taken' });

    // usersテーブルを更新
    await pool.query('UPDATE users SET username = $1 WHERE id = $2', [newUsername, targetId]);

    // tasks テーブルの assignee を一括置換
    await pool.query('UPDATE tasks SET assignee=$1 WHERE assignee=$2', [newUsername, oldUsername]);

    res.json({ ok: true, oldUsername, newUsername });
  } catch (e) {
    console.error('[admin/rename-user]', e);
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/admin/users/:id/set-type  ユーザー種別（社員/パートナー）変更
app.post('/api/admin/users/:id/set-type', authMiddleware, adminMiddleware, async (req, res) => {
  const targetId = parseInt(req.params.id, 10);
  if (isNaN(targetId)) return res.status(400).json({ error: '無効なユーザーIDです' });

  const { userType } = req.body;
  if (!['employee', 'partner'].includes(userType)) return res.status(400).json({ error: '無効なユーザー種別です' });

  try {
    const target = await pool.query('SELECT id FROM users WHERE id = $1', [targetId]);
    if (!target.rows.length) return res.status(404).json({ error: 'ユーザーが見つかりません' });

    await pool.query('UPDATE users SET user_type = $1 WHERE id = $2', [userType, targetId]);
    res.json({ userType });
  } catch (e) {
    console.error('[admin/set-type]', e);
    res.status(500).json({ error: 'サーバーエラー' });
  }
});

// ================================================================
// タスク CRUD API（tasks テーブルで管理）
// ================================================================

// POST /api/tasks  タスク新規作成
app.post('/api/tasks', authMiddleware, async (req, res) => {
  const { projectId, parentId, name, assignee, startDate, endDate, progress, color, memo } = req.body;
  if (!projectId || !name || !startDate || !endDate)
    return res.status(400).json({ error: '必須フィールドが不足しています' });
  try {
    const sortRes = await pool.query(
      `SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order
       FROM tasks WHERE project_id=$1 AND parent_id IS NOT DISTINCT FROM $2`,
      [projectId, parentId ? parseInt(parentId, 10) : null]
    );
    const r = await pool.query(
      `INSERT INTO tasks (project_id, parent_id, name, assignee, start_date, end_date, progress, color, memo, sort_order, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [projectId, parentId ? parseInt(parentId, 10) : null,
       name, assignee || '', startDate, endDate,
       progress || 0, color || '#6366F1', memo || '',
       sortRes.rows[0].next_order, req.user.username]
    );
    res.json({ id: r.rows[0].id });
  } catch (e) {
    console.error('[post-tasks]', e);
    res.status(500).json({ error: 'サーバーエラー' });
  }
});

// PUT /api/tasks/:id  タスク更新
app.put('/api/tasks/:id', authMiddleware, async (req, res) => {
  const taskId = parseInt(req.params.id, 10);
  if (isNaN(taskId)) return res.status(400).json({ error: '無効なタスクIDです' });
  const { name, assignee, startDate, endDate, progress, color, memo } = req.body;
  try {
    await pool.query(
      `UPDATE tasks SET name=$1, assignee=$2, start_date=$3, end_date=$4,
       progress=$5, color=$6, memo=$7, updated_at=NOW() WHERE id=$8`,
      [name, assignee || '', startDate, endDate, progress || 0, color, memo || '', taskId]
    );
    res.json({ ok: true });
  } catch (e) {
    console.error('[put-task]', e);
    res.status(500).json({ error: 'サーバーエラー' });
  }
});

// PUT /api/tasks/:id/parent  親タスク変更（parent_id=null でトップレベルへ）
app.put('/api/tasks/:id/parent', authMiddleware, async (req, res) => {
  const taskId  = parseInt(req.params.id, 10);
  if (isNaN(taskId)) return res.status(400).json({ error: '無効なタスクIDです' });
  const newParentId = req.body.parentId ? parseInt(req.body.parentId, 10) : null;

  if (newParentId === taskId) return res.status(400).json({ error: '自分自身を親タスクに設定できません' });

  if (newParentId) {
    // 循環参照チェック（taskId の子孫に newParentId が含まれないか）
    const desc = await pool.query(`
      WITH RECURSIVE d AS (
        SELECT id FROM tasks WHERE id=$1
        UNION ALL SELECT t.id FROM tasks t JOIN d ON t.parent_id=d.id
      ) SELECT id FROM d WHERE id=$2`, [taskId, newParentId]);
    if (desc.rows.length > 0)
      return res.status(400).json({ error: '循環参照が発生するため設定できません' });
  }

  try {
    await pool.query(
      'UPDATE tasks SET parent_id=$1, updated_at=NOW() WHERE id=$2',
      [newParentId, taskId]
    );
    res.json({ ok: true });
  } catch (e) {
    console.error('[put-task-parent]', e);
    res.status(500).json({ error: 'サーバーエラー' });
  }
});

// DELETE /api/tasks/:id  タスク削除（子タスクも CASCADE）
app.delete('/api/tasks/:id', authMiddleware, async (req, res) => {
  const taskId = parseInt(req.params.id, 10);
  if (isNaN(taskId)) return res.status(400).json({ error: '無効なタスクIDです' });
  try {
    await pool.query('DELETE FROM tasks WHERE id=$1', [taskId]);
    res.json({ ok: true });
  } catch (e) {
    console.error('[delete-task]', e);
    res.status(500).json({ error: 'サーバーエラー' });
  }
});

// PUT /api/projects/:projectId/tasks/reorder  ドラッグ並び替え
app.put('/api/projects/:projectId/tasks/reorder', authMiddleware, async (req, res) => {
  const { projectId } = req.params;
  const { orderedIds } = req.body;
  if (!Array.isArray(orderedIds)) return res.status(400).json({ error: '不正なデータ形式です' });
  try {
    for (let i = 0; i < orderedIds.length; i++) {
      await pool.query(
        'UPDATE tasks SET sort_order=$1 WHERE id=$2 AND project_id=$3',
        [i, parseInt(orderedIds[i], 10), projectId]
      );
    }
    res.json({ ok: true });
  } catch (e) {
    console.error('[reorder-tasks]', e);
    res.status(500).json({ error: 'サーバーエラー' });
  }
});

// ================================================================
// ヘルスチェック
// ================================================================
app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', db: 'connected' });
  } catch (e) {
    res.status(503).json({ status: 'error', db: 'disconnected' });
  }
});

// SPA フォールバック（全ルートを index.html に）
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ================================================================
// 起動
// ================================================================
waitForDB().then(initSchema).then(() => {
  app.listen(PORT, () => {
    console.log(`[Server] http://localhost:${PORT} で起動しました`);
  });
});
