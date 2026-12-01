# SIA 1 – Laboratory Activity #4

**Full-Stack Integration with Database, Pub/Sub, and Admin User Management**

A role-based access control (RBAC) system built with Node.js/Express, MySQL, Redis Publish-Subscribe and Socket.IO. It has JWT + bcrypt authentication, an admin dashboard with live login tracking and broadcasts, admin user management (CRUD) and a self-service profile page.

## Submission contents

| Item | Location |
|---|---|
| Source code | `server.js`, `package.json`, `public/` |
| Environment config | `.env.example`. The real `.env` is not committed (copy the example, see below) |
| SQL script | `database.sql` |
| API test collection | `talend-collection.json` (Talend API Tester, used in place of Postman) |
| Pre-Lab and Reflection answers, checklist, required screenshots (filled lab sheet) | `SIA-Laboratory-Activity4.docx` |
| Screenshots | `screenshots/` |
| Extra credit | Option A, Delete Announcement (`DELETE /api/announcements/:id` + admin "Manage Announcements" card) |

## How to run

1. Start MySQL (XAMPP) and run `database.sql` in phpMyAdmin.
2. Start Redis (on Windows, [Memurai](https://www.memurai.com/) was used, port 6379).
3. Install and configure:
   ```bash
   npm install
   cp .env.example .env   # then set JWT_SECRET (and DB_PASSWORD if your MySQL root has one)
   node server.js
   ```
4. Open http://localhost:3000/login.html

## API endpoints

| Method | Route | Access |
|---|---|---|
| POST | `/api/register` | public (role is always saved as `user`) |
| POST | `/api/login` | public (returns a JWT, logs into `login_logs`, publishes `user_login_events`) |
| PUT | `/api/profile` | logged in (`currentPassword` required to change the password) |
| GET | `/api/users` | admin |
| PUT | `/api/users/:id` | admin |
| DELETE | `/api/users/:id` | admin (403 when deleting your own account) |
| POST | `/api/broadcast` | admin (publishes `admin_broadcast`) |
| GET | `/api/announcements` | logged in (extra credit) |
| DELETE | `/api/announcements/:id` | admin (extra credit, publishes `announcement_deleted`) |

## Tech stack

Node.js, Express 5, MySQL (`mysql2`), Redis (`redis`), Socket.IO, `jsonwebtoken`, `bcryptjs`, `dotenv`, `cors`.
