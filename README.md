# 📊 Team Gantt Chart

A simple Gantt chart application for small teams (2–10 members).
All data is stored in a shared PostgreSQL database, allowing every team member to view and edit the same projects in real time.

---

## ✨ Features

### Project & Task Management
| Feature | Description |
|---|---|
| 📋 Project management | Create, edit, and archive projects |
| ✅ Task management | Add, edit, and delete tasks with subtask (parent/child) support |
| 👥 Assignee selection | Assign tasks to registered users via dropdown (defaults to yourself) |
| 📊 Gantt view | Drag & drop to move/resize bars; drag rows to reorder |
| 📋 List view | Table-style task view with status badges and inline subtask management |
| 🗂️ Overview | View all projects at a glance — switch between project view and member view |
| 📦 Archive | Archive completed projects; restore or copy them for reuse |
| 🎨 Color labels | Auto-assigned color per task; project color is user-selectable |

### Filtering & Navigation
| Feature | Description |
|---|---|
| 🔍 Per-project member filter | Filter Gantt/List view by assignee within each project |
| 🔍 Overview member filter | Filter the overview by a specific member via dropdown |
| 📅 2-month schedule window | Overview always shows at least 2 months ahead |
| 📌 Summary cards | Collapsible cards showing task counts, progress, and completion per project |

### User Accounts
| Feature | Description |
|---|---|
| 🔐 Login / Register | Username + password authentication with JWT (7-day session) |
| 💾 Session persistence | Session is restored automatically on page reload or browser back |
| 🔑 Change password | Users can change their own password from the header menu |
| 🏷️ Change username | Users can rename themselves; all task assignees update automatically |
| 👤 User types | Two types: **Employee** (full access) and **Partner** (limited visibility) |

### Admin Panel
| Feature | Description |
|---|---|
| 👑 First-user admin | The first registered user is automatically granted admin privileges |
| 🗂️ User list | View all registered users with type and join date |
| ✏️ Rename user | Admin can rename any user; all assignee references update across all tasks |
| 🔄 Change user type | Toggle between Employee and Partner |
| 🛡️ Toggle admin | Grant or revoke admin privileges for any user |
| 🔑 Reset password | Generate a temporary password for any user |
| 🗑️ Delete user | Remove non-admin users from the system |

---

## 🐳 Quick Start (Docker)

### Prerequisites

- Docker Engine 24.0+
- Docker Compose v2.0+

### Setup

```bash
# 1. Clone the repository
git clone https://github.com/your-username/team-gantt-chart.git
cd team-gantt-chart

# 2. Create environment file
cp .env.example .env

# 3. Edit .env — make sure to change all secrets
nano .env
```

**.env example:**

```env
# Database password (change this)
DB_PASSWORD=MyStr0ngPassw0rd!

# JWT secret (change this — generate with: openssl rand -base64 32)
JWT_SECRET=your-random-long-secret-here

# Public port (default: 3000)
APP_PORT=3000
```

### Start

```bash
docker compose up -d --build
```

Open `http://<server-ip>:3000` in your browser.

The first user to register becomes the admin automatically.

### Health Check

```bash
curl http://localhost:3000/api/health
# → {"status":"ok","db":"connected"}
```

---

## 📁 Directory Structure

```
team-gantt-chart/
├── README.md               # This file
├── .gitignore
├── .env.example            # Environment variable template
├── docker-compose.yml      # Docker Compose configuration
├── Dockerfile              # Node.js app container definition
├── package.json
├── server.js               # Express API server
├── db/
│   └── init.sql            # PostgreSQL initialization SQL
└── public/
    └── index.html          # Frontend (single-file SPA)
```

---

## 🔧 Operations

```bash
# Stop containers (data is preserved)
docker compose stop

# Stop and remove containers
docker compose down

# Restart the app server only
docker compose restart app

# View live logs
docker compose logs app -f

# Rebuild after code changes
docker compose up -d --build
```

---

## 💾 Backup & Restore

```bash
# Backup
docker exec gantt-db pg_dump -U gantt ganttdb > backup_$(date +%Y%m%d).sql

# Restore
cat backup_20240101.sql | docker exec -i gantt-db psql -U gantt ganttdb
```

> ⚠️ To reset all data (wipe the database volume), run `docker compose down -v` then `docker compose up -d --build`.

---

## 🔐 API Endpoints

### Auth

| Method | Path | Description |
|---|---|---|
| POST | `/api/auth/register` | Register a new user |
| POST | `/api/auth/login` | Login and receive a JWT token |
| POST | `/api/auth/change-password` | Change your own password |
| POST | `/api/auth/change-username` | Change your own username (updates all assignee references) |

### Data

| Method | Path | Description |
|---|---|---|
| GET | `/api/data` | Fetch shared project data |
| PUT | `/api/data` | Save shared project data |
| GET | `/api/users` | List all registered users (for assignee dropdown) |

### Admin (admin token required)

| Method | Path | Description |
|---|---|---|
| GET | `/api/admin/users` | List all users |
| DELETE | `/api/admin/users/:id` | Delete a user |
| POST | `/api/admin/users/:id/reset-password` | Reset a user's password |
| POST | `/api/admin/users/:id/toggle-admin` | Grant or revoke admin |
| POST | `/api/admin/users/:id/set-type` | Change user type (employee / partner) |
| POST | `/api/admin/users/:id/rename` | Rename a user and update all assignee references |

### Utility

| Method | Path | Description |
|---|---|---|
| GET | `/api/health` | Server and database health check |

---

## 🗄️ Database Schema

### `users`
| Column | Type | Description |
|---|---|---|
| id | SERIAL | Primary key |
| username | VARCHAR(50) | Unique username |
| password_hash | VARCHAR(255) | bcrypt hash |
| is_admin | BOOLEAN | Admin flag (first user only, by trigger) |
| user_type | VARCHAR(20) | `partner` (default) or `employee` |
| created_at | TIMESTAMPTZ | Registration date |

### `app_data`
| Column | Type | Description |
|---|---|---|
| id | INTEGER | Always 1 (single shared row) |
| data | JSONB | All project and task data (shared across all users) |

---

## 🛠️ Tech Stack

- **Frontend:** Vanilla JavaScript / HTML / CSS (no framework, single file)
- **Backend:** Node.js + Express
- **Database:** PostgreSQL (project data stored as JSONB)
- **Auth:** bcryptjs + JWT
- **Infrastructure:** Docker / Docker Compose

---

## 📝 License

MIT License
