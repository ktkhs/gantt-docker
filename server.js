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

    // app_data 内の assignee を一括置換
    const appDataResult = await pool.query('SELECT data FROM app_data WHERE id = 1');
    if (appDataResult.rows.length > 0) {
      const appData = appDataResult.rows[0].data;
      function renameAssigneeInTasks(tasks) {
        if (!Array.isArray(tasks)) return tasks;
        return tasks.map(task => {
          const updated = { ...task };
          if (updated.assignee === oldUsername) updated.assignee = newUsername;
          if (Array.isArray(updated.children)) updated.children = renameAssigneeInTasks(updated.children);
          return updated;
        });
      }
      const updatedData = {
        ...appData,
        projects: (appData.projects || []).map(proj => ({ ...proj, tasks: renameAssigneeInTasks(proj.tasks) }))
      };
      await pool.query('UPDATE app_data SET data = $1 WHERE id = 1', [JSON.stringify(updatedData)]);
    }

    res.json({ ok: true, oldUsername, newUsername });
  } catch (e) {
    console.error('[change-username]', e);
    res.status(500).json({ error: 'Server error' });
  }
});

// ================================================================
// データ API
// ================================================================

// GET /api/data  共有プロジェクトデータ取得
app.get('/api/data', authMiddleware, async (req, res) => {
  try {
    const result = await pool.query('SELECT data FROM app_data WHERE id = 1');
    let data = result.rows[0]?.data || { projects: [] };
    // パートナーには社員専用プロジェクトを返さない
    if (req.user.userType === 'partner') {
      data = {
        ...data,
        projects: (data.projects || []).filter(p => p.visibility !== 'employee_only')
      };
    }
    res.json(data);
  } catch (e) {
    console.error('[get-data]', e);
    res.status(500).json({ error: 'サーバーエラー' });
  }
});

// PUT /api/data  共有プロジェクトデータ保存
app.put('/api/data', authMiddleware, async (req, res) => {
  const data = req.body;
  if (!data || !Array.isArray(data.projects)) return res.status(400).json({ error: '不正なデータ形式です' });

  try {
    await pool.query(
      'INSERT INTO app_data (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = $1',
      [JSON.stringify(data)]
    );
    res.json({ ok: true });
  } catch (e) {
    console.error('[put-data]', e);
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

    // app_data 内の assignee を一括置換（再帰的に子タスクも含む）
    const appDataResult = await pool.query('SELECT data FROM app_data WHERE id = 1');
    if (appDataResult.rows.length > 0) {
      const appData = appDataResult.rows[0].data;

      function renameAssigneeInTasks(tasks) {
        if (!Array.isArray(tasks)) return tasks;
        return tasks.map(task => {
          const updated = { ...task };
          if (updated.assignee === oldUsername) updated.assignee = newUsername;
          if (Array.isArray(updated.children)) {
            updated.children = renameAssigneeInTasks(updated.children);
          }
          return updated;
        });
      }

      const updatedProjects = (appData.projects || []).map(proj => ({
        ...proj,
        tasks: renameAssigneeInTasks(proj.tasks)
      }));
      const updatedData = { ...appData, projects: updatedProjects };

      await pool.query(
        'UPDATE app_data SET data = $1 WHERE id = 1',
        [JSON.stringify(updatedData)]
      );
    }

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
waitForDB().then(() => {
  app.listen(PORT, () => {
    console.log(`[Server] http://localhost:${PORT} で起動しました`);
  });
});
