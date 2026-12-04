const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { URL } = require('node:url');
const { initDatabase } = require('./db');
const { hashPassword, verifyPassword, generateToken, isValidEmail, slugify } = require('./security');

const MAX_BODY_BYTES = 5 * 1024 * 1024; // 5MB to support base64 image uploads
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const IMAGE_EXT_MAP = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendError(res, statusCode, error, details) {
  sendJson(res, statusCode, details ? { error, details } : { error });
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Request payload too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('Invalid JSON payload'), { statusCode: 400 }));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

function sanitizeUser(row) {
  if (!row) return null;
  let notifyCategories = [];
  try {
    notifyCategories = JSON.parse(row.notify_categories || '[]');
  } catch {
    notifyCategories = [];
  }
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    username: row.username,
    role: row.role,
    status: row.status,
    notify_breaking: Boolean(row.notify_breaking),
    notify_categories: notifyCategories,
    created_at: row.created_at,
  };
}

function saveBase64Image(dataUrl, uploadsDir) {
  const match = /^data:(image\/[a-zA-Z0-9+.-]+);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  if (!match) {
    throw Object.assign(new Error('Invalid image upload format. Expected base64 image data URL.'), { statusCode: 400 });
  }
  const mime = match[1].toLowerCase();
  const ext = IMAGE_EXT_MAP[mime];
  if (!ext) {
    throw Object.assign(new Error('Unsupported image type. Allowed: PNG, JPEG, WEBP, GIF.'), { statusCode: 400 });
  }
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length === 0 || buffer.length > 3 * 1024 * 1024) {
    throw Object.assign(new Error('Image size must be between 1 byte and 3 MB.'), { statusCode: 400 });
  }
  fs.mkdirSync(uploadsDir, { recursive: true });
  const filename = `news-${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext}`;
  fs.writeFileSync(path.join(uploadsDir, filename), buffer);
  return `/uploads/${filename}`;
}

/**
 * Create the HTTP server and database instance for the Online News Portal.
 * @param {{ dbPath?: string, publicDir?: string, uploadsDir?: string }} [options]
 */
function createApp(options = {}) {
  const publicDir = options.publicDir || path.join(__dirname, '..', 'public');
  const uploadsDir = options.uploadsDir || path.join(publicDir, 'uploads');
  const db = initDatabase(options.dbPath);

  function getAuthUser(req) {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) return null;
    const row = db
      .prepare(
        `SELECT u.* FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token = ? AND s.expires_at > datetime('now')`
      )
      .get(token);
    if (!row || row.status !== 'active') return null;
    return { ...sanitizeUser(row), token };
  }

  function requireAuth(req, res, roles) {
    const user = getAuthUser(req);
    if (!user) {
      sendError(res, 401, 'Authentication required. Please log in.');
      return null;
    }
    if (roles && !roles.includes(user.role)) {
      sendError(res, 403, 'Unauthorized access for your account role.');
      return null;
    }
    return user;
  }

  function serveStatic(req, res, pathname) {
    const safePath = pathname === '/' ? '/index.html' : pathname;
    const resolved = path.normalize(path.join(publicDir, safePath));
    if (!resolved.startsWith(path.normalize(publicDir))) {
      sendError(res, 403, 'Forbidden');
      return;
    }
    if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
      const indexFile = path.join(publicDir, 'index.html');
      if (fs.existsSync(indexFile) && !pathname.startsWith('/api/')) {
        const html = fs.readFileSync(indexFile);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }
      sendError(res, 404, 'Not found');
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const data = fs.readFileSync(resolved);
    res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': data.length });
    res.end(data);
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;
    const method = req.method.toUpperCase();

    try {
      if (!pathname.startsWith('/api/')) {
        return serveStatic(req, res, pathname);
      }

      // 1. HEALTH CHECK
      if (method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, { status: 'ok', service: 'Online News Portal System' });
      }

      // 2. USER MANAGEMENT (FR1)
      if (method === 'POST' && pathname === '/api/auth/register') {
        const body = await readJsonBody(req);
        const name = String(body.name || '').trim();
        const email = String(body.email || '').trim().toLowerCase();
        const username = String(body.username || '').trim().toLowerCase();
        const password = String(body.password || '');
        const requestedRole = String(body.role || 'user').toLowerCase();
        const role = requestedRole === 'reporter' ? 'reporter' : 'user';

        if (!name || !email || !username || !password) {
          return sendError(res, 400, 'Incomplete information: name, email, username, and password are required.');
        }
        if (!isValidEmail(email)) {
          return sendError(res, 400, 'Invalid email address format.');
        }
        if (username.length < 3) {
          return sendError(res, 400, 'Username must be at least 3 characters.');
        }
        if (password.length < 6) {
          return sendError(res, 400, 'Password must be at least 6 characters.');
        }

        const existing = db
          .prepare('SELECT id FROM users WHERE email = ? OR username = ?')
          .get(email, username);
        if (existing) {
          return sendError(res, 409, 'Duplicate account: email or username is already registered.');
        }

        const result = db
          .prepare(
            `INSERT INTO users (name, email, username, password_hash, role, status)
             VALUES (?, ?, ?, ?, ?, 'active')`
          )
          .run(name, email, username, hashPassword(password), role);

        const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(result.lastInsertRowid);
        const token = generateToken();
        db.prepare(
          `INSERT INTO sessions (token, user_id, expires_at)
           VALUES (?, ?, datetime('now', '+7 days'))`
        ).run(token, userRow.id);

        return sendJson(res, 201, {
          message: 'Registration successful.',
          user: sanitizeUser(userRow),
          token,
        });
      }

      if (method === 'POST' && pathname === '/api/auth/login') {
        const body = await readJsonBody(req);
        const identifier = String(body.identifier || body.username || body.email || '').trim().toLowerCase();
        const password = String(body.password || '');

        if (!identifier || !password) {
          return sendError(res, 400, 'Incomplete information: username/email and password are required.');
        }

        const userRow = db
          .prepare('SELECT * FROM users WHERE lower(username) = ? OR lower(email) = ?')
          .get(identifier, identifier);

        if (!userRow || !verifyPassword(password, userRow.password_hash)) {
          return sendError(res, 401, 'Invalid credentials.');
        }
        if (userRow.status !== 'active') {
          return sendError(res, 403, 'Account is suspended. Contact administrator.');
        }

        const token = generateToken();
        db.prepare(
          `INSERT INTO sessions (token, user_id, expires_at)
           VALUES (?, ?, datetime('now', '+7 days'))`
        ).run(token, userRow.id);

        return sendJson(res, 200, {
          message: 'Login successful.',
          user: sanitizeUser(userRow),
          token,
        });
      }

      if (method === 'POST' && pathname === '/api/auth/logout') {
        const user = getAuthUser(req);
        if (user) {
          db.prepare('DELETE FROM sessions WHERE token = ?').run(user.token);
        }
        return sendJson(res, 200, { message: 'Logged out.' });
      }

      if (method === 'GET' && pathname === '/api/auth/me') {
        const user = requireAuth(req, res);
        if (!user) return;
        return sendJson(res, 200, { user });
      }

      if (method === 'PATCH' && pathname === '/api/profile') {
        const user = requireAuth(req, res);
        if (!user) return;
        const body = await readJsonBody(req);
        const name = body.name !== undefined ? String(body.name).trim() : user.name;
        if (!name) return sendError(res, 400, 'Name cannot be empty.');
        const notifyBreaking =
          body.notify_breaking !== undefined ? (body.notify_breaking ? 1 : 0) : user.notify_breaking ? 1 : 0;
        const notifyCategories = Array.isArray(body.notify_categories)
          ? JSON.stringify(body.notify_categories)
          : JSON.stringify(user.notify_categories);

        db.prepare(
          'UPDATE users SET name = ?, notify_breaking = ?, notify_categories = ? WHERE id = ?'
        ).run(name, notifyBreaking, notifyCategories, user.id);

        const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
        return sendJson(res, 200, { message: 'Profile updated.', user: sanitizeUser(updated) });
      }

      // 3. CATEGORIES (Public list)
      if (method === 'GET' && pathname === '/api/categories') {
        const rows = db
          .prepare(
            `SELECT c.*,
              (SELECT COUNT(*) FROM news n WHERE n.category_id = c.id AND n.status = 'published') AS published_count
             FROM categories c
             ORDER BY c.name ASC`
          )
          .all();
        return sendJson(res, 200, { categories: rows });
      }

      // 4. NEWS SEARCH & DISPLAY (FR4)
      if (method === 'GET' && pathname === '/api/news') {
        const keyword = String(url.searchParams.get('keyword') || '').trim();
        const category = String(url.searchParams.get('category') || '').trim();
        const date = String(url.searchParams.get('date') || '').trim();
        const breaking = url.searchParams.get('breaking');
        const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '30', 10) || 30, 1), 100);
        const offset = Math.max(parseInt(url.searchParams.get('offset') || '0', 10) || 0, 0);

        if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
          return sendError(res, 400, 'Invalid search date format. Use YYYY-MM-DD.');
        }

        const conditions = ["n.status = 'published'"];
        const params = [];

        if (keyword) {
          conditions.push('(n.title LIKE ? OR n.summary LIKE ? OR n.content LIKE ? OR n.author_name LIKE ?)');
          const like = `%${keyword}%`;
          params.push(like, like, like, like);
        }
        if (category && category.toLowerCase() !== 'all') {
          conditions.push('(lower(n.category_name) = ? OR CAST(n.category_id AS TEXT) = ?)');
          params.push(category.toLowerCase(), category);
        }
        if (date) {
          conditions.push("date(COALESCE(n.published_at, n.created_at)) = ?");
          params.push(date);
        }
        if (breaking === '1' || breaking === 'true') {
          conditions.push('n.is_breaking = 1');
        }

        const whereClause = conditions.join(' AND ');

        if (keyword || (category && category.toLowerCase() !== 'all') || date) {
          const authUser = getAuthUser(req);
          db.prepare(
            'INSERT INTO search_requests (user_id, keyword, category, search_date) VALUES (?, ?, ?, ?)'
          ).run(authUser ? authUser.id : null, keyword, category, date);
        }

        const total = db
          .prepare(`SELECT COUNT(*) AS count FROM news n WHERE ${whereClause}`)
          .get(...params).count;

        const articles = db
          .prepare(
            `SELECT n.*,
              (SELECT COUNT(*) FROM comments c WHERE c.news_id = n.id AND c.status = 'visible') AS comment_count
             FROM news n
             WHERE ${whereClause}
             ORDER BY n.is_breaking DESC, COALESCE(n.published_at, n.created_at) DESC, n.id DESC
             LIMIT ? OFFSET ?`
          )
          .all(...params, limit, offset);

        return sendJson(res, 200, { articles, total });
      }

      // REPORTER'S OWN SUBMISSIONS (FR2)
      if (method === 'GET' && pathname === '/api/reporter/news') {
        const user = requireAuth(req, res, ['reporter', 'admin']);
        if (!user) return;
        const articles = db
          .prepare(
            `SELECT n.*,
              (SELECT COUNT(*) FROM comments c WHERE c.news_id = n.id AND c.status = 'visible') AS comment_count
             FROM news n
             WHERE n.author_id = ?
             ORDER BY n.updated_at DESC, n.id DESC`
          )
          .all(user.id);
        return sendJson(res, 200, { articles });
      }

      // CREATE NEWS ARTICLE (FR2)
      if (method === 'POST' && pathname === '/api/news') {
        const user = requireAuth(req, res, ['reporter', 'admin']);
        if (!user) return;
        const body = await readJsonBody(req);
        const title = String(body.title || '').trim();
        const summary = String(body.summary || '').trim();
        const content = String(body.content || '').trim();
        const categoryId = Number(body.category_id);
        const isBreaking = body.is_breaking ? 1 : 0;
        const publishNow = Boolean(body.publish_now);

        if (!title || !content || !categoryId) {
          return sendError(res, 400, 'Missing information: title, content, and category are required.');
        }
        if (title.length < 5 || content.length < 20) {
          return sendError(res, 400, 'Invalid content: title must be at least 5 chars and content at least 20 chars.');
        }

        const cat = db.prepare('SELECT * FROM categories WHERE id = ?').get(categoryId);
        if (!cat) {
          return sendError(res, 400, 'Invalid category selected.');
        }

        let imageUrl = String(body.image_url || '').trim();
        if (body.image_data) {
          imageUrl = saveBase64Image(body.image_data, uploadsDir);
        }

        if (publishNow && user.role !== 'admin') {
          return sendError(res, 403, 'Unauthorized publishing: only administrators can publish directly.');
        }

        const status = user.role === 'admin' && publishNow ? 'published' : 'pending';
        const publishedAt = status === 'published' ? new Date().toISOString().slice(0, 19).replace('T', ' ') : null;
        const autoSummary = summary || content.slice(0, 160) + (content.length > 160 ? '...' : '');

        const result = db
          .prepare(
            `INSERT INTO news (
              title, summary, content, author_id, author_name,
              category_id, category_name, image_url, status, is_breaking, published_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            title,
            autoSummary,
            content,
            user.id,
            user.name,
            cat.id,
            cat.name,
            imageUrl,
            status,
            isBreaking,
            publishedAt
          );

        const created = db.prepare('SELECT * FROM news WHERE id = ?').get(result.lastInsertRowid);

        if (status === 'published' && isBreaking) {
          db.prepare(
            `INSERT INTO notifications (user_id, news_id, title, message, type)
             VALUES (NULL, ?, ?, ?, 'breaking')`
          ).run(created.id, `Breaking News: ${created.title}`, created.summary);
        } else if (status === 'pending') {
          const admins = db.prepare("SELECT id FROM users WHERE role = 'admin'").all();
          const notifyAdmin = db.prepare(
            `INSERT INTO notifications (user_id, news_id, title, message, type)
             VALUES (?, ?, ?, ?, 'review_status')`
          );
          for (const admin of admins) {
            notifyAdmin.run(
              admin.id,
              created.id,
              'New Article Pending Review',
              `${user.name} submitted "${created.title}" for editorial review.`
            );
          }
        }

        return sendJson(res, 201, {
          message: status === 'published' ? 'Article published.' : 'Article submitted for editorial review.',
          article: created,
        });
      }

      // SINGLE ARTICLE ROUTES: /api/news/:id
      const newsIdMatch = /^\/api\/news\/(\d+)$/.exec(pathname);
      if (newsIdMatch) {
        const newsId = Number(newsIdMatch[1]);
        const article = db.prepare('SELECT * FROM news WHERE id = ?').get(newsId);
        if (!article) {
          return sendError(res, 404, 'News article not found.');
        }

        if (method === 'GET') {
          if (article.status !== 'published') {
            const authUser = getAuthUser(req);
            if (!authUser || (authUser.role !== 'admin' && authUser.id !== article.author_id)) {
              return sendError(res, 404, 'News article not found.');
            }
          } else {
            db.prepare('UPDATE news SET views = views + 1 WHERE id = ?').run(newsId);
            article.views += 1;
          }
          return sendJson(res, 200, { article });
        }

        if (method === 'PATCH') {
          const user = requireAuth(req, res, ['reporter', 'admin']);
          if (!user) return;
          if (user.role !== 'admin' && article.author_id !== user.id) {
            return sendError(res, 403, 'You can only edit your own articles.');
          }

          const body = await readJsonBody(req);
          const title = body.title !== undefined ? String(body.title).trim() : article.title;
          const summary = body.summary !== undefined ? String(body.summary).trim() : article.summary;
          const content = body.content !== undefined ? String(body.content).trim() : article.content;
          const categoryId = body.category_id !== undefined ? Number(body.category_id) : article.category_id;
          const isBreaking = body.is_breaking !== undefined ? (body.is_breaking ? 1 : 0) : article.is_breaking;

          if (!title || !content || title.length < 5 || content.length < 20) {
            return sendError(res, 400, 'Invalid content: title (>=5 chars) and content (>=20 chars) are required.');
          }
          const cat = db.prepare('SELECT * FROM categories WHERE id = ?').get(categoryId);
          if (!cat) return sendError(res, 400, 'Invalid category.');

          let imageUrl = body.image_url !== undefined ? String(body.image_url).trim() : article.image_url;
          if (body.image_data) {
            imageUrl = saveBase64Image(body.image_data, uploadsDir);
          }

          const nextStatus =
            user.role === 'reporter' && (article.status === 'rejected' || article.status === 'pending')
              ? 'pending'
              : article.status;

          db.prepare(
            `UPDATE news
             SET title = ?, summary = ?, content = ?, category_id = ?, category_name = ?,
                 image_url = ?, is_breaking = ?, status = ?, updated_at = datetime('now')
             WHERE id = ?`
          ).run(title, summary, content, cat.id, cat.name, imageUrl, isBreaking, nextStatus, newsId);

          const updated = db.prepare('SELECT * FROM news WHERE id = ?').get(newsId);
          return sendJson(res, 200, { message: 'Article updated.', article: updated });
        }

        if (method === 'DELETE') {
          const user = requireAuth(req, res, ['reporter', 'admin']);
          if (!user) return;
          if (user.role !== 'admin' && article.author_id !== user.id) {
            return sendError(res, 403, 'You can only delete your own articles.');
          }
          db.prepare('DELETE FROM news WHERE id = ?').run(newsId);
          return sendJson(res, 200, { message: 'Article deleted.' });
        }
      }

      // 5. COMMENTS & FEEDBACK (FR5)
      const commentsRouteMatch = /^\/api\/news\/(\d+)\/comments$/.exec(pathname);
      if (commentsRouteMatch) {
        const newsId = Number(commentsRouteMatch[1]);
        const article = db.prepare('SELECT id, status FROM news WHERE id = ?').get(newsId);
        if (!article || article.status !== 'published') {
          return sendError(res, 404, 'Published news article not found.');
        }

        if (method === 'GET') {
          const comments = db
            .prepare(
              `SELECT c.*, u.name AS user_name, u.username AS username, u.role AS user_role
               FROM comments c
               JOIN users u ON u.id = c.user_id
               WHERE c.news_id = ? AND c.status = 'visible'
               ORDER BY c.created_at DESC, c.id DESC`
            )
            .all(newsId);
          return sendJson(res, 200, { comments });
        }

        if (method === 'POST') {
          const user = requireAuth(req, res);
          if (!user) return;
          const body = await readJsonBody(req);
          const commentText = String(body.comment || '').trim();
          const feedbackType = body.feedback_type === 'feedback' ? 'feedback' : 'comment';
          const rating =
            body.rating !== undefined && body.rating !== null && body.rating !== ''
              ? Number(body.rating)
              : null;

          if (!commentText) {
            return sendError(res, 400, 'Empty comment: please write a comment or feedback.');
          }
          if (rating !== null && (!Number.isInteger(rating) || rating < 1 || rating > 5)) {
            return sendError(res, 400, 'Rating must be an integer between 1 and 5.');
          }

          const result = db
            .prepare(
              `INSERT INTO comments (user_id, news_id, comment, feedback_type, rating, status)
               VALUES (?, ?, ?, ?, ?, 'visible')`
            )
            .run(user.id, newsId, commentText, feedbackType, rating);

          const created = db
            .prepare(
              `SELECT c.*, u.name AS user_name, u.username AS username, u.role AS user_role
               FROM comments c
               JOIN users u ON u.id = c.user_id
               WHERE c.id = ?`
            )
            .get(result.lastInsertRowid);

          return sendJson(res, 201, { message: 'Comment posted.', comment: created });
        }
      }

      // 6. NOTIFICATIONS (FR6)
      if (method === 'GET' && pathname === '/api/notifications') {
        const user = getAuthUser(req);
        let notifications = [];
        if (user) {
          if (user.notify_breaking) {
            notifications = db
              .prepare(
                `SELECT * FROM notifications
                 WHERE user_id = ? OR user_id IS NULL
                 ORDER BY created_at DESC, id DESC
                 LIMIT 30`
              )
              .all(user.id);
          } else {
            notifications = db
              .prepare(
                `SELECT * FROM notifications
                 WHERE user_id = ?
                 ORDER BY created_at DESC, id DESC
                 LIMIT 30`
              )
              .all(user.id);
          }
        } else {
          notifications = db
            .prepare(
              `SELECT * FROM notifications
               WHERE user_id IS NULL AND type = 'breaking'
               ORDER BY created_at DESC, id DESC
               LIMIT 10`
            )
            .all();
        }
        const unreadCount = notifications.filter((n) => !n.is_read).length;
        return sendJson(res, 200, { notifications, unread_count: unreadCount });
      }

      const notifReadMatch = /^\/api\/notifications\/(\d+)\/read$/.exec(pathname);
      if (method === 'PATCH' && notifReadMatch) {
        const user = requireAuth(req, res);
        if (!user) return;
        const notifId = Number(notifReadMatch[1]);
        const notif = db.prepare('SELECT * FROM notifications WHERE id = ?').get(notifId);
        if (!notif) return sendError(res, 404, 'Notification not found.');
        if (notif.user_id !== null && notif.user_id !== user.id && user.role !== 'admin') {
          return sendError(res, 403, 'Unauthorized.');
        }
        db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ?').run(notifId);
        return sendJson(res, 200, { message: 'Notification marked as read.' });
      }

      if (method === 'POST' && pathname === '/api/notifications/read-all') {
        const user = requireAuth(req, res);
        if (!user) return;
        db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ? OR user_id IS NULL').run(user.id);
        return sendJson(res, 200, { message: 'All notifications marked as read.' });
      }

      // 7. NEWS PUBLISHING & ADMINISTRATION (FR3 & FR7)
      if (pathname.startsWith('/api/admin/')) {
        const admin = requireAuth(req, res, ['admin']);
        if (!admin) return;

        // Admin: list all news across statuses
        if (method === 'GET' && pathname === '/api/admin/news') {
          const statusFilter = String(url.searchParams.get('status') || '').trim();
          const articles = statusFilter
            ? db
                .prepare('SELECT * FROM news WHERE status = ? ORDER BY updated_at DESC, id DESC')
                .all(statusFilter)
            : db.prepare('SELECT * FROM news ORDER BY updated_at DESC, id DESC').all();
          return sendJson(res, 200, { articles });
        }

        // Admin: review / approve / reject / publish news (FR3 - Level 2 DFD)
        const reviewMatch = /^\/api\/admin\/news\/(\d+)\/review$/.exec(pathname);
        if (method === 'PATCH' && reviewMatch) {
          const newsId = Number(reviewMatch[1]);
          const article = db.prepare('SELECT * FROM news WHERE id = ?').get(newsId);
          if (!article) return sendError(res, 404, 'News article not found.');

          const body = await readJsonBody(req);
          const action = String(body.action || '').toLowerCase();
          const reviewNote = String(body.review_note || '').trim();
          const isBreaking =
            body.is_breaking !== undefined ? (body.is_breaking ? 1 : 0) : article.is_breaking;

          if (!['approve', 'reject', 'publish'].includes(action)) {
            return sendError(res, 400, 'Invalid review action. Use approve, reject, or publish.');
          }

          if (action === 'publish' && article.status === 'rejected') {
            return sendError(res, 400, 'Rejected article cannot be published directly. Approve or revise it first.');
          }

          if (action === 'reject' && !reviewNote) {
            return sendError(res, 400, 'Please provide a review note explaining the rejection.');
          }

          const nextStatus = action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'published';
          const publishedAt =
            nextStatus === 'published'
              ? article.published_at || new Date().toISOString().slice(0, 19).replace('T', ' ')
              : article.published_at;

          db.prepare(
            `UPDATE news
             SET status = ?, review_note = ?, is_breaking = ?, published_at = ?, updated_at = datetime('now')
             WHERE id = ?`
          ).run(nextStatus, reviewNote, isBreaking, publishedAt, newsId);

          const updated = db.prepare('SELECT * FROM news WHERE id = ?').get(newsId);

          // Notify author of review outcome
          db.prepare(
            `INSERT INTO notifications (user_id, news_id, title, message, type)
             VALUES (?, ?, ?, ?, 'review_status')`
          ).run(
            article.author_id,
            article.id,
            `Article ${nextStatus.charAt(0).toUpperCase() + nextStatus.slice(1)}`,
            `Your article "${article.title}" was ${nextStatus}.${reviewNote ? ` Note: ${reviewNote}` : ''}`
          );

          // If published as breaking news, broadcast breaking alert
          if (nextStatus === 'published' && isBreaking) {
            db.prepare(
              `INSERT INTO notifications (user_id, news_id, title, message, type)
               VALUES (NULL, ?, ?, ?, 'breaking')`
            ).run(article.id, `Breaking News: ${article.title}`, updated.summary);
          }

          return sendJson(res, 200, {
            message: `Article ${nextStatus} successfully.`,
            article: updated,
          });
        }

        // Admin: manage users
        if (method === 'GET' && pathname === '/api/admin/users') {
          const users = db.prepare('SELECT * FROM users ORDER BY created_at DESC, id DESC').all().map(sanitizeUser);
          return sendJson(res, 200, { users });
        }

        const adminUserMatch = /^\/api\/admin\/users\/(\d+)$/.exec(pathname);
        if (method === 'PATCH' && adminUserMatch) {
          const targetId = Number(adminUserMatch[1]);
          const target = db.prepare('SELECT * FROM users WHERE id = ?').get(targetId);
          if (!target) return sendError(res, 404, 'User not found.');

          const body = await readJsonBody(req);
          const role = body.role ? String(body.role).toLowerCase() : target.role;
          const status = body.status ? String(body.status).toLowerCase() : target.status;

          if (!['user', 'reporter', 'admin'].includes(role)) {
            return sendError(res, 400, 'Invalid role.');
          }
          if (!['active', 'suspended'].includes(status)) {
            return sendError(res, 400, 'Invalid status.');
          }
          if (targetId === admin.id && status === 'suspended') {
            return sendError(res, 400, 'Cannot suspend your own admin account.');
          }

          db.prepare('UPDATE users SET role = ?, status = ? WHERE id = ?').run(role, status, targetId);
          const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(targetId);
          return sendJson(res, 200, { message: 'User updated.', user: sanitizeUser(updated) });
        }

        // Admin: manage categories
        if (method === 'POST' && pathname === '/api/admin/categories') {
          const body = await readJsonBody(req);
          const name = String(body.name || '').trim();
          const description = String(body.description || '').trim();
          if (!name) return sendError(res, 400, 'Category name is required.');
          const slug = slugify(name);
          const exists = db.prepare('SELECT id FROM categories WHERE lower(name) = ? OR slug = ?').get(name.toLowerCase(), slug);
          if (exists) return sendError(res, 409, 'Category already exists.');

          const resInsert = db
            .prepare('INSERT INTO categories (name, slug, description) VALUES (?, ?, ?)')
            .run(name, slug, description);
          const created = db.prepare('SELECT * FROM categories WHERE id = ?').get(resInsert.lastInsertRowid);
          return sendJson(res, 201, { message: 'Category created.', category: created });
        }

        const adminCatMatch = /^\/api\/admin\/categories\/(\d+)$/.exec(pathname);
        if (adminCatMatch) {
          const catId = Number(adminCatMatch[1]);
          const cat = db.prepare('SELECT * FROM categories WHERE id = ?').get(catId);
          if (!cat) return sendError(res, 404, 'Category not found.');

          if (method === 'DELETE') {
            const linked = db.prepare('SELECT COUNT(*) AS count FROM news WHERE category_id = ?').get(catId).count;
            if (linked > 0) {
              return sendError(res, 400, 'Cannot delete category with existing news articles.');
            }
            db.prepare('DELETE FROM categories WHERE id = ?').run(catId);
            return sendJson(res, 200, { message: 'Category deleted.' });
          }
        }

        // Admin: manage comments
        if (method === 'GET' && pathname === '/api/admin/comments') {
          const comments = db
            .prepare(
              `SELECT c.*, u.name AS user_name, u.username, n.title AS news_title
               FROM comments c
               JOIN users u ON u.id = c.user_id
               JOIN news n ON n.id = c.news_id
               ORDER BY c.created_at DESC, c.id DESC`
            )
            .all();
          return sendJson(res, 200, { comments });
        }

        const adminCommentMatch = /^\/api\/admin\/comments\/(\d+)$/.exec(pathname);
        if (adminCommentMatch) {
          const commentId = Number(adminCommentMatch[1]);
          const existing = db.prepare('SELECT * FROM comments WHERE id = ?').get(commentId);
          if (!existing) return sendError(res, 404, 'Comment not found.');

          if (method === 'PATCH') {
            const body = await readJsonBody(req);
            const status = body.status === 'hidden' ? 'hidden' : 'visible';
            db.prepare('UPDATE comments SET status = ? WHERE id = ?').run(status, commentId);
            return sendJson(res, 200, { message: `Comment marked as ${status}.` });
          }

          if (method === 'DELETE') {
            db.prepare('DELETE FROM comments WHERE id = ?').run(commentId);
            return sendJson(res, 200, { message: 'Comment deleted.' });
          }
        }

        // Admin: send custom notification
        if (method === 'POST' && pathname === '/api/admin/notifications') {
          const body = await readJsonBody(req);
          const title = String(body.title || '').trim();
          const message = String(body.message || '').trim();
          const type = ['breaking', 'system'].includes(body.type) ? body.type : 'breaking';
          if (!title || !message) {
            return sendError(res, 400, 'Invalid notification data: title and message are required.');
          }
          const result = db
            .prepare('INSERT INTO notifications (user_id, title, message, type) VALUES (NULL, ?, ?, ?)')
            .run(title, message, type);
          const created = db.prepare('SELECT * FROM notifications WHERE id = ?').get(result.lastInsertRowid);
          return sendJson(res, 201, { message: 'Notification broadcast sent.', notification: created });
        }

        // Admin: reports & analytics (DFD Level 0)
        if (method === 'GET' && pathname === '/api/admin/reports') {
          const totalUsers = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
          const totalReporters = db.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'reporter'").get().count;
          const totalComments = db.prepare('SELECT COUNT(*) AS count FROM comments').get().count;
          const totalViews = db.prepare('SELECT COALESCE(SUM(views), 0) AS total FROM news').get().total;
          const newsByStatus = db
            .prepare('SELECT status, COUNT(*) AS count FROM news GROUP BY status')
            .all();
          const recentSearches = db
            .prepare('SELECT keyword, category, search_date, created_at FROM search_requests ORDER BY id DESC LIMIT 10')
            .all();

          return sendJson(res, 200, {
            reports: {
              totalUsers,
              totalReporters,
              totalComments,
              totalViews,
              newsByStatus,
              recentSearches,
            },
          });
        }
      }

      return sendError(res, 404, 'API endpoint not found.');
    } catch (err) {
      const status = err.statusCode || 500;
      return sendError(res, status, err.message || 'Internal server error.');
    }
  });

  return { server, db };
}

module.exports = { createApp };
