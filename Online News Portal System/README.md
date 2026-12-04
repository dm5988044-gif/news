# Online News Portal System

**Submitted by:** Divyanshu Mishra (Roll Number: 13000124013)

A full-stack **Online News Portal System** built with **Node.js**, **SQLite (`node:sqlite`)**, and a responsive editorial web interface, implementing all functional requirements, DFD workflows (Level 0, Level 1, Level 2), and data dictionary tables from the project specification.

## Features Implemented

1. **User Management (`D1: users`)**
   - Registration (`user` or `reporter`), login, logout, profile & notification preferences.
   - Secure `scrypt` password hashing and session token authentication.
   - Validation for incomplete fields, duplicate email/username, and invalid credentials.
2. **News Management (`D2: news`)**
   - Reporters and administrators can submit news articles with headline, summary, content, category, breaking flag, and image upload (PNG/JPEG/WEBP/GIF) or URL.
   - Reporters can edit/resubmit or delete their own articles and track approval/rejection notes.
3. **News Publishing Workflow (Level 2 DFD)**
   - Submit → Validate → Admin Review (`pending` → `approved` / `rejected` → `published`).
   - Enforces role-based authorization (only Admins can approve, reject, or publish) and prevents publishing rejected articles directly.
4. **News Search & Display (`search_requests`)**
   - Browse by category, search by keyword, filter by publication date (`YYYY-MM-DD`), and view breaking news ticker.
   - Search queries are logged to `search_requests`.
5. **Comments & Feedback (`D3: comments`)**
   - Registered users can post comments and rated feedback (`1–5`) on published articles.
6. **Notifications (`D4: notifications`)**
   - Breaking news alerts, editorial review status notifications, unread badge, mark-as-read, and user preference toggle.
7. **Administration**
   - Admin Console for reviewing/publishing news, managing users & roles, managing categories, moderating comments, broadcasting alerts, and viewing portal analytics/reports.

## Running the Project

```bash
npm start
```

Then open `http://localhost:3000` in your browser.

### Demo Accounts

| Role | Username | Password |
| :--- | :--- | :--- |
| **Admin** | `admin` | `Admin@123` |
| **Reporter** | `reporter` | `Reporter@123` |
| **Reader** | `reader` | `Reader@123` |

## Running Tests

```bash
npm test
```
