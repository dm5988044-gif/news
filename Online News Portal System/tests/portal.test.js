const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/app');

let server;
let db;
let baseUrl;
let tmpUploadsDir;

async function request(pathname, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body && typeof options.body === 'object') {
    headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(options.body);
  }
  const res = await fetch(`${baseUrl}${pathname}`, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

describe('Online News Portal System API', () => {
  before(async () => {
    tmpUploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'news-portal-uploads-'));
    const app = createApp({ dbPath: ':memory:', uploadsDir: tmpUploadsDir });
    server = app.server;
    db = app.db;
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    fs.rmSync(tmpUploadsDir, { recursive: true, force: true });
  });

  it('FR1: User registration, duplicate check, and login validation', async () => {
    const incomplete = await request('/api/auth/register', {
      method: 'POST',
      body: { name: 'Test' },
    });
    assert.equal(incomplete.status, 400);

    const reg = await request('/api/auth/register', {
      method: 'POST',
      body: {
        name: 'Test Reader',
        email: 'testreader@example.com',
        username: 'testreader',
        password: 'Password123',
        role: 'user',
      },
    });
    assert.equal(reg.status, 201);
    assert.equal(reg.data.user.role, 'user');
    assert.ok(reg.data.token);

    const dup = await request('/api/auth/register', {
      method: 'POST',
      body: {
        name: 'Test Reader 2',
        email: 'testreader@example.com',
        username: 'testreader2',
        password: 'Password123',
      },
    });
    assert.equal(dup.status, 409);

    const badLogin = await request('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'testreader', password: 'WrongPassword' },
    });
    assert.equal(badLogin.status, 401);

    const goodLogin = await request('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'testreader', password: 'Password123' },
    });
    assert.equal(goodLogin.status, 200);
    assert.equal(goodLogin.data.user.username, 'testreader');
  });

  it('FR2 & FR3: Reporter submission, image upload, admin review/reject/publish workflow', async () => {
    const repLogin = await request('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'reporter', password: 'Reporter@123' },
    });
    const repToken = repLogin.data.token;

    const admLogin = await request('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin', password: 'Admin@123' },
    });
    const admToken = admLogin.data.token;

    // Reporter cannot publish directly
    const unauthPub = await request('/api/news', {
      method: 'POST',
      token: repToken,
      body: {
        title: 'Direct Publish Attempt',
        content: 'This content is long enough to pass validation checks.',
        category_id: 1,
        publish_now: true,
      },
    });
    assert.equal(unauthPub.status, 403);

    // Tiny 1x1 PNG base64
    const tinyPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

    const created = await request('/api/news', {
      method: 'POST',
      token: repToken,
      body: {
        title: 'Metro Rail Expands Solar Canopy Network',
        content:
          'City transit officials announced solar canopies across twelve elevated stations to offset daytime traction power.',
        category_id: 2,
        image_data: tinyPng,
        is_breaking: true,
      },
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.article.status, 'pending');
    assert.ok(created.data.article.image_url.startsWith('/uploads/'));

    const newsId = created.data.article.id;

    // Reporter cannot review their own article
    const repReview = await request(`/api/admin/news/${newsId}/review`, {
      method: 'PATCH',
      token: repToken,
      body: { action: 'publish' },
    });
    assert.equal(repReview.status, 403);

    // Admin rejects first
    const rejected = await request(`/api/admin/news/${newsId}/review`, {
      method: 'PATCH',
      token: admToken,
      body: { action: 'reject', review_note: 'Add projected megawatt output.' },
    });
    assert.equal(rejected.status, 200);
    assert.equal(rejected.data.article.status, 'rejected');

    // Cannot publish rejected article directly
    const pubRejected = await request(`/api/admin/news/${newsId}/review`, {
      method: 'PATCH',
      token: admToken,
      body: { action: 'publish' },
    });
    assert.equal(pubRejected.status, 400);

    // Reporter edits & resubmits -> status resets to pending
    const revised = await request(`/api/news/${newsId}`, {
      method: 'PATCH',
      token: repToken,
      body: {
        content:
          'City transit officials announced 18 MW of solar canopies across twelve elevated stations to offset daytime traction power.',
      },
    });
    assert.equal(revised.status, 200);
    assert.equal(revised.data.article.status, 'pending');

    // Admin publishes
    const published = await request(`/api/admin/news/${newsId}/review`, {
      method: 'PATCH',
      token: admToken,
      body: { action: 'publish', review_note: 'Verified 18 MW figure.' },
    });
    assert.equal(published.status, 200);
    assert.equal(published.data.article.status, 'published');
  });

  it('FR4: News search by keyword, category, and date validation', async () => {
    const badDate = await request('/api/news?date=12-03-2026');
    assert.equal(badDate.status, 400);

    const byKeyword = await request('/api/news?keyword=Clean%20Grid');
    assert.equal(byKeyword.status, 200);
    assert.ok(byKeyword.data.articles.length >= 1);

    const byCat = await request('/api/news?category=Technology');
    assert.equal(byCat.status, 200);
    assert.ok(byCat.data.articles.every((a) => a.category_name === 'Technology'));

    const noMatch = await request('/api/news?keyword=zzzznonexistentkeywordzzzz');
    assert.equal(noMatch.status, 200);
    assert.equal(noMatch.data.articles.length, 0);
  });

  it('FR5 & FR7: Comments, feedback, and admin moderation', async () => {
    const readerLogin = await request('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'reader', password: 'Reader@123' },
    });
    const readerToken = readerLogin.data.token;

    const admLogin = await request('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin', password: 'Admin@123' },
    });
    const admToken = admLogin.data.token;

    const listRes = await request('/api/news');
    const articleId = listRes.data.articles[0].id;

    // Guest cannot comment
    const unauth = await request(`/api/news/${articleId}/comments`, {
      method: 'POST',
      body: { comment: 'Hello' },
    });
    assert.equal(unauth.status, 401);

    // Empty comment rejected
    const empty = await request(`/api/news/${articleId}/comments`, {
      method: 'POST',
      token: readerToken,
      body: { comment: '   ' },
    });
    assert.equal(empty.status, 400);

    // Valid comment + feedback
    const posted = await request(`/api/news/${articleId}/comments`, {
      method: 'POST',
      token: readerToken,
      body: { comment: 'Insightful reporting!', feedback_type: 'feedback', rating: 5 },
    });
    assert.equal(posted.status, 201);
    const commentId = posted.data.comment.id;

    // Admin hides comment
    const hidden = await request(`/api/admin/comments/${commentId}`, {
      method: 'PATCH',
      token: admToken,
      body: { status: 'hidden' },
    });
    assert.equal(hidden.status, 200);

    const publicComments = await request(`/api/news/${articleId}/comments`);
    assert.ok(!publicComments.data.comments.some((c) => c.id === commentId));
  });

  it('FR6 & FR7: Notifications, preferences, categories, and admin reports', async () => {
    const readerLogin = await request('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'reader', password: 'Reader@123' },
    });
    const readerToken = readerLogin.data.token;

    const admLogin = await request('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin', password: 'Admin@123' },
    });
    const admToken = admLogin.data.token;

    const notifs = await request('/api/notifications', { token: readerToken });
    assert.equal(notifs.status, 200);
    assert.ok(notifs.data.notifications.length >= 1);

    // Disable breaking news preference
    const prefRes = await request('/api/profile', {
      method: 'PATCH',
      token: readerToken,
      body: { notify_breaking: false },
    });
    assert.equal(prefRes.status, 200);
    assert.equal(prefRes.data.user.notify_breaking, false);

    // Admin creates and deletes a category
    const catCreate = await request('/api/admin/categories', {
      method: 'POST',
      token: admToken,
      body: { name: 'Health', description: 'Public health and wellness' },
    });
    assert.equal(catCreate.status, 201);

    const catDel = await request(`/api/admin/categories/${catCreate.data.category.id}`, {
      method: 'DELETE',
      token: admToken,
    });
    assert.equal(catDel.status, 200);

    // Admin reports
    const reports = await request('/api/admin/reports', { token: admToken });
    assert.equal(reports.status, 200);
    assert.ok(reports.data.reports.totalUsers >= 3);
    assert.ok(Array.isArray(reports.data.reports.newsByStatus));
  });
});
