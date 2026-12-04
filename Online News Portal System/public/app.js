const state = {
  user: null,
  token: localStorage.getItem('news_portal_token') || '',
  categories: [],
  articles: [],
  activeCategory: 'all',
  activeView: 'home',
  adminStatusFilter: '',
  notifications: [],
  unreadCount: 0,
};

const FALLBACK_IMG =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450" viewBox="0 0 800 450"><rect fill="#e8e4dc" width="800" height="450"/><text x="50%" y="50%" dominant-baseline="middle" text-anchor="middle" fill="#6b675f" font-family="Georgia, serif" font-size="28">The Daily Chronicle</text></svg>'
  );

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDate(dt) {
  if (!dt) return '';
  const d = new Date(dt.replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return dt;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function showToast(msg, type = 'info') {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = `toast ${type}`;
  el.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.add('hidden'), 4000);
}

async function api(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  if (options.body && typeof options.body === 'object') {
    headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(options.body);
  }
  const res = await fetch(url, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

/* ---------------- INIT ---------------- */
async function init() {
  document.getElementById('current-date').textContent = new Date().toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });

  bindEvents();

  if (state.token) {
    try {
      const { user } = await api('/api/auth/me');
      state.user = user;
    } catch {
      state.token = '';
      localStorage.removeItem('news_portal_token');
    }
  }

  renderAuthControls();
  await loadCategories();
  await loadNews();
  await loadNotifications();
}

function bindEvents() {
  document.getElementById('search-form').addEventListener('submit', (e) => {
    e.preventDefault();
    loadNews();
  });

  document.getElementById('search-reset-btn').addEventListener('click', () => {
    document.getElementById('search-keyword').value = '';
    document.getElementById('search-category').value = 'all';
    document.getElementById('search-date').value = '';
    state.activeCategory = 'all';
    renderCategoryTabs();
    loadNews();
  });

  document.getElementById('notif-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    document.getElementById('notif-dropdown').classList.toggle('hidden');
  });

  document.addEventListener('click', (e) => {
    const dd = document.getElementById('notif-dropdown');
    if (!dd.contains(e.target) && e.target.id !== 'notif-btn') {
      dd.classList.add('hidden');
    }
  });

  document.getElementById('mark-all-read-btn').addEventListener('click', async () => {
    if (!state.user) return showToast('Sign in to manage notification read status.', 'error');
    await api('/api/notifications/read-all', { method: 'POST' });
    await loadNotifications();
  });

  document.getElementById('pref-breaking-toggle').addEventListener('change', async (e) => {
    if (!state.user) return;
    try {
      const { user } = await api('/api/profile', {
        method: 'PATCH',
        body: { notify_breaking: e.target.checked },
      });
      state.user = user;
      await loadNotifications();
      showToast('Notification preferences updated.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Auth forms
  document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const identifier = document.getElementById('login-identifier').value.trim();
      const password = document.getElementById('login-password').value;
      const data = await api('/api/auth/login', {
        method: 'POST',
        body: { identifier, password },
      });
      setSession(data.user, data.token);
      closeAuthModal();
      showToast(`Welcome back, ${data.user.name}!`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('register-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const body = {
        name: document.getElementById('reg-name').value.trim(),
        email: document.getElementById('reg-email').value.trim(),
        username: document.getElementById('reg-username').value.trim(),
        password: document.getElementById('reg-password').value,
        role: document.getElementById('reg-role').value,
      };
      const data = await api('/api/auth/register', { method: 'POST', body });
      setSession(data.user, data.token);
      closeAuthModal();
      showToast(`Account created! Signed in as ${data.user.name}.`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Reporter article form
  document.getElementById('article-form').addEventListener('submit', handleArticleSubmit);
  document.getElementById('art-cancel-edit-btn').addEventListener('click', resetArticleForm);

  // Admin subtabs & status pills
  document.querySelectorAll('.subtab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.subtab').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const tab = btn.dataset.admintab;
      document.querySelectorAll('.admin-panel').forEach((p) => p.classList.add('hidden'));
      document.getElementById(`admin-tab-${tab}`).classList.remove('hidden');
      if (tab === 'users') loadAdminUsers();
      if (tab === 'categories') loadAdminCategories();
      if (tab === 'comments') loadAdminComments();
    });
  });

  document.querySelectorAll('.filter-pills .pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.filter-pills .pill').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.adminStatusFilter = btn.dataset.status;
      loadAdminNews();
    });
  });

  document.getElementById('category-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/admin/categories', {
        method: 'POST',
        body: {
          name: document.getElementById('cat-name').value.trim(),
          description: document.getElementById('cat-desc').value.trim(),
        },
      });
      document.getElementById('category-form').reset();
      await loadCategories();
      await loadAdminCategories();
      showToast('Category added.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('alert-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/admin/notifications', {
        method: 'POST',
        body: {
          title: document.getElementById('alert-title').value.trim(),
          message: document.getElementById('alert-message').value.trim(),
          type: document.getElementById('alert-type').value,
        },
      });
      document.getElementById('alert-form').reset();
      await loadNotifications();
      showToast('Broadcast notification sent to portal users.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

function setSession(user, token) {
  state.user = user;
  state.token = token;
  localStorage.setItem('news_portal_token', token);
  renderAuthControls();
  loadNotifications();
  if (state.activeView === 'reporter') loadReporterNews();
  if (state.activeView === 'admin') loadAdminDashboard();
}

async function logout() {
  try {
    await api('/api/auth/logout', { method: 'POST' });
  } catch {}
  state.user = null;
  state.token = '';
  localStorage.removeItem('news_portal_token');
  renderAuthControls();
  navigateTo('home');
  loadNotifications();
  showToast('You have signed out.');
}

/* ---------------- NAVIGATION & AUTH UI ---------------- */
function renderAuthControls() {
  const container = document.getElementById('auth-controls');
  const roleTabs = document.getElementById('role-tabs');

  if (!state.user) {
    container.innerHTML = `<button class="btn btn-primary" onclick="openAuthModal('login')">Sign In / Register</button>`;
    roleTabs.innerHTML = '';
    document.getElementById('notif-prefs-bar').classList.add('hidden');
    return;
  }

  container.innerHTML = `
    <span class="muted"><strong>${escapeHtml(state.user.name)}</strong> (${escapeHtml(state.user.role)})</span>
    <button class="btn btn-ghost btn-xs" onclick="logout()">Sign Out</button>
  `;

  let pills = `<button class="nav-tab role-pill ${state.activeView === 'home' ? 'active' : ''}" onclick="navigateTo('home')">Portal</button>`;
  if (state.user.role === 'reporter' || state.user.role === 'admin') {
    pills += `<button class="nav-tab role-pill ${state.activeView === 'reporter' ? 'active' : ''}" onclick="navigateTo('reporter')">Reporter Studio</button>`;
  }
  if (state.user.role === 'admin') {
    pills += `<button class="nav-tab role-pill ${state.activeView === 'admin' ? 'active' : ''}" onclick="navigateTo('admin')">Admin Console</button>`;
  }
  roleTabs.innerHTML = pills;

  const prefsBar = document.getElementById('notif-prefs-bar');
  prefsBar.classList.remove('hidden');
  document.getElementById('pref-breaking-toggle').checked = Boolean(state.user.notify_breaking);
}

function navigateTo(view) {
  state.activeView = view;
  document.querySelectorAll('.view-section').forEach((s) => s.classList.add('hidden'));
  document.getElementById(`view-${view}`).classList.remove('hidden');
  renderAuthControls();

  if (view === 'home') loadNews();
  if (view === 'reporter') {
    document.getElementById('admin-publish-now-wrap').classList.toggle(
      'hidden',
      !(state.user && state.user.role === 'admin')
    );
    loadReporterNews();
  }
  if (view === 'admin') loadAdminDashboard();
}

/* ---------------- CATEGORIES & NEWS ---------------- */
async function loadCategories() {
  const { categories } = await api('/api/categories');
  state.categories = categories;
  renderCategoryTabs();

  const searchSel = document.getElementById('search-category');
  const artSel = document.getElementById('art-category');
  searchSel.innerHTML = `<option value="all">All Categories</option>`;
  artSel.innerHTML = '';

  for (const cat of categories) {
    searchSel.innerHTML += `<option value="${escapeHtml(cat.name)}">${escapeHtml(cat.name)}</option>`;
    artSel.innerHTML += `<option value="${cat.id}">${escapeHtml(cat.name)}</option>`;
  }
}

function renderCategoryTabs() {
  const wrap = document.getElementById('category-tabs');
  let html = `<button class="nav-tab ${state.activeCategory === 'all' ? 'active' : ''}" onclick="selectCategory('all')">All News</button>`;
  for (const cat of state.categories) {
    const active = state.activeCategory.toLowerCase() === cat.name.toLowerCase() ? 'active' : '';
    html += `<button class="nav-tab ${active}" onclick="selectCategory('${escapeHtml(cat.name)}')">${escapeHtml(cat.name)}</button>`;
  }
  wrap.innerHTML = html;
}

function selectCategory(catName) {
  state.activeCategory = catName;
  document.getElementById('search-category').value = catName;
  renderCategoryTabs();
  if (state.activeView !== 'home') navigateTo('home');
  else loadNews();
}

async function loadNews() {
  const keyword = document.getElementById('search-keyword').value.trim();
  const category = document.getElementById('search-category').value || state.activeCategory;
  const date = document.getElementById('search-date').value;

  const params = new URLSearchParams();
  if (keyword) params.set('keyword', keyword);
  if (category && category !== 'all') params.set('category', category);
  if (date) params.set('date', date);

  try {
    const { articles, total } = await api(`/api/news?${params.toString()}`);
    state.articles = articles;

    const statusEl = document.getElementById('search-status');
    if (keyword || (category && category !== 'all') || date) {
      statusEl.textContent = `Showing ${articles.length} of ${total} matching articles`;
      statusEl.classList.remove('hidden');
    } else {
      statusEl.classList.add('hidden');
    }

    renderBreakingBar(articles.filter((a) => a.is_breaking));
    renderNewsFeed(articles);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function renderBreakingBar(breakingList) {
  const bar = document.getElementById('breaking-bar');
  const ticker = document.getElementById('breaking-ticker');
  if (!breakingList.length) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  ticker.innerHTML = breakingList
    .map((a) => `<button onclick="openArticle(${a.id})">${escapeHtml(a.title)}</button>`)
    .join('');
}

function renderNewsFeed(articles) {
  const heroSlot = document.getElementById('hero-slot');
  const grid = document.getElementById('news-grid');

  if (!articles.length) {
    heroSlot.innerHTML = '';
    grid.innerHTML = `
      <div class="card" style="grid-column: 1 / -1; text-align:center; padding: 40px;">
        <h3>No matching news articles found</h3>
        <p class="muted">Try adjusting your search keywords, category, or publication date.</p>
      </div>
    `;
    return;
  }

  const [lead, ...rest] = articles;
  heroSlot.innerHTML = `
    <article class="hero-card" onclick="openArticle(${lead.id})">
      <img class="hero-img" src="${escapeHtml(lead.image_url || FALLBACK_IMG)}" alt="${escapeHtml(lead.title)}" onerror="this.src='${FALLBACK_IMG}'" />
      <div class="hero-body">
        <div>
          <span class="tag">${escapeHtml(lead.category_name)}</span>
          ${lead.is_breaking ? '<span class="tag tag-breaking">Breaking</span>' : ''}
        </div>
        <h2>${escapeHtml(lead.title)}</h2>
        <p class="muted">${escapeHtml(lead.summary)}</p>
        <div class="card-meta" style="margin-top:16px;">
          <span>By <strong>${escapeHtml(lead.author_name)}</strong> • ${formatDate(lead.published_at || lead.created_at)}</span>
          <span>${lead.views} views • ${lead.comment_count || 0} comments</span>
        </div>
      </div>
    </article>
  `;

  grid.innerHTML = rest
    .map(
      (a) => `
      <article class="news-card" onclick="openArticle(${a.id})">
        <img class="news-card-img" src="${escapeHtml(a.image_url || FALLBACK_IMG)}" alt="${escapeHtml(a.title)}" onerror="this.src='${FALLBACK_IMG}'" />
        <div class="news-card-body">
          <div>
            <span class="tag">${escapeHtml(a.category_name)}</span>
            ${a.is_breaking ? '<span class="tag tag-breaking">Breaking</span>' : ''}
          </div>
          <h3>${escapeHtml(a.title)}</h3>
          <p>${escapeHtml(a.summary)}</p>
          <div class="card-meta">
            <span>${escapeHtml(a.author_name)} • ${formatDate(a.published_at || a.created_at)}</span>
            <span>${a.comment_count || 0} comments</span>
          </div>
        </div>
      </article>
    `
    )
    .join('');
}

/* ---------------- ARTICLE READER & COMMENTS ---------------- */
async function openArticle(newsId) {
  try {
    const [{ article }, { comments }] = await Promise.all([
      api(`/api/news/${newsId}`),
      api(`/api/news/${newsId}/comments`),
    ]);

    const body = document.getElementById('article-modal-body');
    body.innerHTML = `
      <div>
        <span class="tag">${escapeHtml(article.category_name)}</span>
        ${article.is_breaking ? '<span class="tag tag-breaking">Breaking</span>' : ''}
      </div>
      <h2 class="article-detail-title">${escapeHtml(article.title)}</h2>
      <p class="muted">By <strong>${escapeHtml(article.author_name)}</strong> • Published ${formatDate(article.published_at || article.created_at)} • ${article.views} views</p>
      ${article.image_url ? `<img class="article-detail-img" src="${escapeHtml(article.image_url)}" alt="${escapeHtml(article.title)}" onerror="this.style.display='none'" />` : ''}
      <div class="article-detail-content">${escapeHtml(article.content)}</div>

      <section class="comments-section">
        <h3>Comments &amp; Reader Feedback (${comments.length})</h3>
        ${
          state.user
            ? `
            <form id="comment-form" class="form-card" style="margin-bottom:18px;">
              <div class="field-row">
                <label class="field">
                  <span>Type</span>
                  <select id="comment-type">
                    <option value="comment">Comment</option>
                    <option value="feedback">Editorial Feedback</option>
                  </select>
                </label>
                <label class="field">
                  <span>Rating (Optional)</span>
                  <select id="comment-rating">
                    <option value="">No rating</option>
                    <option value="5">5 — Excellent</option>
                    <option value="4">4 — Good</option>
                    <option value="3">3 — Fair</option>
                    <option value="2">2 — Needs work</option>
                    <option value="1">1 — Poor</option>
                  </select>
                </label>
              </div>
              <label class="field">
                <span>Your Comment or Feedback</span>
                <textarea id="comment-text" rows="3" required placeholder="Share your thoughts on this report..."></textarea>
              </label>
              <div>
                <button type="submit" class="btn btn-primary">Post Comment</button>
              </div>
            </form>
          `
            : `<p class="muted">Please <button class="link-btn" onclick="closeArticleModal(); openAuthModal('login')">sign in</button> to post a comment or feedback.</p>`
        }
        <div id="comments-list">
          ${
            comments.length
              ? comments
                  .map(
                    (c) => `
                  <div class="comment-item">
                    <div style="display:flex; justify-content:space-between; align-items:center;">
                      <strong>${escapeHtml(c.user_name)} <span class="tag">${escapeHtml(c.feedback_type)}</span></strong>
                      <small class="muted">${formatDate(c.created_at)}${c.rating ? ` • ★ ${c.rating}/5` : ''}</small>
                    </div>
                    <p style="margin:6px 0 0;">${escapeHtml(c.comment)}</p>
                  </div>
                `
                  )
                  .join('')
              : '<p class="muted">No comments yet. Be the first to respond.</p>'
          }
        </div>
      </section>
    `;

    const commentForm = document.getElementById('comment-form');
    if (commentForm) {
      commentForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await api(`/api/news/${newsId}/comments`, {
            method: 'POST',
            body: {
              comment: document.getElementById('comment-text').value.trim(),
              feedback_type: document.getElementById('comment-type').value,
              rating: document.getElementById('comment-rating').value || null,
            },
          });
          showToast('Comment posted.', 'success');
          openArticle(newsId);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    }

    document.getElementById('article-modal').classList.remove('hidden');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function closeArticleModal() {
  document.getElementById('article-modal').classList.add('hidden');
}

/* ---------------- NOTIFICATIONS ---------------- */
async function loadNotifications() {
  try {
    const { notifications, unread_count } = await api('/api/notifications');
    state.notifications = notifications;
    state.unreadCount = unread_count;

    const badge = document.getElementById('notif-badge');
    if (unread_count > 0) {
      badge.textContent = unread_count > 99 ? '99+' : String(unread_count);
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }

    const list = document.getElementById('notif-list');
    if (!notifications.length) {
      list.innerHTML = '<div class="notif-item"><p>No notifications yet.</p></div>';
      return;
    }

    list.innerHTML = notifications
      .map(
        (n) => `
        <div class="notif-item ${n.is_read ? '' : 'unread'}" onclick="handleNotificationClick(${n.id}, ${n.news_id || 'null'})">
          <h4>${escapeHtml(n.title)}</h4>
          <p>${escapeHtml(n.message)}</p>
          <small>${formatDate(n.created_at)}</small>
        </div>
      `
      )
      .join('');
  } catch {}
}

async function handleNotificationClick(notifId, newsId) {
  if (state.user) {
    await api(`/api/notifications/${notifId}/read`, { method: 'PATCH' }).catch(() => {});
    await loadNotifications();
  }
  document.getElementById('notif-dropdown').classList.add('hidden');
  if (newsId) openArticle(newsId);
}

/* ---------------- REPORTER STUDIO ---------------- */
function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(file);
  });
}

async function handleArticleSubmit(e) {
  e.preventDefault();
  try {
    const editId = document.getElementById('edit-article-id').value;
    const fileInput = document.getElementById('art-image-file');
    let imageData = null;
    if (fileInput.files && fileInput.files[0]) {
      imageData = await readFileAsDataUrl(fileInput.files[0]);
    }

    const payload = {
      title: document.getElementById('art-title').value.trim(),
      summary: document.getElementById('art-summary').value.trim(),
      content: document.getElementById('art-content').value.trim(),
      category_id: Number(document.getElementById('art-category').value),
      image_url: document.getElementById('art-image-url').value.trim(),
      is_breaking: document.getElementById('art-breaking').checked,
    };
    if (imageData) payload.image_data = imageData;

    if (editId) {
      await api(`/api/news/${editId}`, { method: 'PATCH', body: payload });
      showToast('Article updated and queued for review.', 'success');
    } else {
      if (state.user && state.user.role === 'admin') {
        payload.publish_now = document.getElementById('art-publish-now').checked;
      }
      const res = await api('/api/news', { method: 'POST', body: payload });
      showToast(res.message, 'success');
    }

    resetArticleForm();
    await loadReporterNews();
    await loadNotifications();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function resetArticleForm() {
  document.getElementById('article-form').reset();
  document.getElementById('edit-article-id').value = '';
  document.getElementById('article-form-title').textContent = 'Submit News Article';
  document.getElementById('art-submit-btn').textContent = 'Submit Article';
  document.getElementById('art-cancel-edit-btn').classList.add('hidden');
}

async function loadReporterNews() {
  try {
    const { articles } = await api('/api/reporter/news');
    const wrap = document.getElementById('reporter-articles-list');
    if (!articles.length) {
      wrap.innerHTML = '<p class="muted">You have not submitted any articles yet.</p>';
      return;
    }
    wrap.innerHTML = articles
      .map(
        (a) => `
        <div class="list-row">
          <div>
            <span class="tag tag-${escapeHtml(a.status)}">${escapeHtml(a.status)}</span>
            <span class="tag">${escapeHtml(a.category_name)}</span>
            <h4>${escapeHtml(a.title)}</h4>
            <p class="muted" style="margin:0;">Updated ${formatDate(a.updated_at)}</p>
            ${a.review_note ? `<p style="margin:6px 0 0; font-size:0.84rem;"><strong>Editor Note:</strong> ${escapeHtml(a.review_note)}</p>` : ''}
          </div>
          <div class="row-actions">
            <button class="btn btn-ghost btn-xs" onclick='startEditArticle(${JSON.stringify(a).replace(/'/g, "&#39;")})'>Edit</button>
            <button class="btn btn-danger btn-xs" onclick="deleteArticle(${a.id})">Delete</button>
          </div>
        </div>
      `
      )
      .join('');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function startEditArticle(article) {
  document.getElementById('edit-article-id').value = article.id;
  document.getElementById('art-title').value = article.title;
  document.getElementById('art-summary').value = article.summary;
  document.getElementById('art-content').value = article.content;
  document.getElementById('art-category').value = article.category_id;
  document.getElementById('art-image-url').value = article.image_url || '';
  document.getElementById('art-breaking').checked = Boolean(article.is_breaking);
  document.getElementById('article-form-title').textContent = `Edit Article #${article.id}`;
  document.getElementById('art-submit-btn').textContent = 'Save Changes';
  document.getElementById('art-cancel-edit-btn').classList.remove('hidden');
}

async function deleteArticle(id) {
  try {
    await api(`/api/news/${id}`, { method: 'DELETE' });
    showToast('Article deleted.', 'success');
    loadReporterNews();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

/* ---------------- ADMIN DASHBOARD ---------------- */
async function loadAdminDashboard() {
  await Promise.all([loadAdminReports(), loadAdminNews()]);
}

async function loadAdminReports() {
  try {
    const { reports } = await api('/api/admin/reports');
    const statusMap = Object.fromEntries(reports.newsByStatus.map((s) => [s.status, s.count]));
    document.getElementById('admin-stats').innerHTML = `
      <div class="stat-card"><div class="stat-val">${reports.totalUsers}</div><div class="stat-label">Total Users</div></div>
      <div class="stat-card"><div class="stat-val">${reports.totalReporters}</div><div class="stat-label">Reporters</div></div>
      <div class="stat-card"><div class="stat-val">${statusMap.pending || 0}</div><div class="stat-label">Pending Review</div></div>
      <div class="stat-card"><div class="stat-val">${statusMap.published || 0}</div><div class="stat-label">Published News</div></div>
      <div class="stat-card"><div class="stat-val">${reports.totalViews}</div><div class="stat-label">Article Views</div></div>
      <div class="stat-card"><div class="stat-val">${reports.totalComments}</div><div class="stat-label">Comments</div></div>
    `;
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function loadAdminNews() {
  try {
    const q = state.adminStatusFilter ? `?status=${encodeURIComponent(state.adminStatusFilter)}` : '';
    const { articles } = await api(`/api/admin/news${q}`);
    const wrap = document.getElementById('admin-news-list');
    if (!articles.length) {
      wrap.innerHTML = '<p class="muted">No articles in this queue.</p>';
      return;
    }
    wrap.innerHTML = articles
      .map(
        (a) => `
        <div class="list-row">
          <div style="flex:1;">
            <span class="tag tag-${escapeHtml(a.status)}">${escapeHtml(a.status)}</span>
            <span class="tag">${escapeHtml(a.category_name)}</span>
            ${a.is_breaking ? '<span class="tag tag-breaking">Breaking</span>' : ''}
            <h4>${escapeHtml(a.title)}</h4>
            <p class="muted" style="margin:0;">By ${escapeHtml(a.author_name)} • ${formatDate(a.created_at)}</p>
            ${a.review_note ? `<p style="margin:4px 0 0; font-size:0.84rem;"><strong>Note:</strong> ${escapeHtml(a.review_note)}</p>` : ''}
          </div>
          <div class="row-actions">
            ${a.status !== 'approved' && a.status !== 'published' ? `<button class="btn btn-ghost btn-xs" onclick="reviewArticle(${a.id}, 'approve')">Approve</button>` : ''}
            ${a.status !== 'published' && a.status !== 'rejected' ? `<button class="btn btn-success btn-xs" onclick="reviewArticle(${a.id}, 'publish')">Publish</button>` : ''}
            ${a.status !== 'rejected' ? `<button class="btn btn-danger btn-xs" onclick="reviewArticle(${a.id}, 'reject')">Reject</button>` : ''}
          </div>
        </div>
      `
      )
      .join('');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function reviewArticle(id, action) {
  let review_note = '';
  if (action === 'reject') {
    review_note = prompt('Enter rejection reason for the reporter:');
    if (!review_note) return;
  } else {
    review_note = prompt(`Optional editorial note for ${action}:`, '') || '';
  }

  try {
    await api(`/api/admin/news/${id}/review`, {
      method: 'PATCH',
      body: { action, review_note },
    });
    showToast(`Article ${action}ed.`, 'success');
    loadAdminDashboard();
    loadNotifications();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function loadAdminUsers() {
  const { users } = await api('/api/admin/users');
  document.getElementById('admin-users-list').innerHTML = `
    <table>
      <thead>
        <tr><th>Name</th><th>Username</th><th>Email</th><th>Role</th><th>Status</th><th>Actions</th></tr>
      </thead>
      <tbody>
        ${users
          .map(
            (u) => `
          <tr>
            <td>${escapeHtml(u.name)}</td>
            <td>${escapeHtml(u.username)}</td>
            <td>${escapeHtml(u.email)}</td>
            <td>
              <select onchange="updateUser(${u.id}, this.value, '${u.status}')">
                <option value="user" ${u.role === 'user' ? 'selected' : ''}>user</option>
                <option value="reporter" ${u.role === 'reporter' ? 'selected' : ''}>reporter</option>
                <option value="admin" ${u.role === 'admin' ? 'selected' : ''}>admin</option>
              </select>
            </td>
            <td><span class="tag">${escapeHtml(u.status)}</span></td>
            <td>
              <button class="btn btn-ghost btn-xs" onclick="updateUser(${u.id}, '${u.role}', '${u.status === 'active' ? 'suspended' : 'active'}')">
                ${u.status === 'active' ? 'Suspend' : 'Activate'}
              </button>
            </td>
          </tr>
        `
          )
          .join('')}
      </tbody>
    </table>
  `;
}

async function updateUser(id, role, status) {
  try {
    await api(`/api/admin/users/${id}`, { method: 'PATCH', body: { role, status } });
    showToast('User updated.', 'success');
    loadAdminUsers();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function loadAdminCategories() {
  const { categories } = await api('/api/categories');
  document.getElementById('admin-categories-list').innerHTML = categories
    .map(
      (c) => `
      <div class="list-row">
        <div>
          <h4>${escapeHtml(c.name)} <span class="muted">(${c.published_count} published)</span></h4>
          <p class="muted" style="margin:0;">${escapeHtml(c.description || 'No description')}</p>
        </div>
        <button class="btn btn-danger btn-xs" onclick="deleteCategory(${c.id})">Delete</button>
      </div>
    `
    )
    .join('');
}

async function deleteCategory(id) {
  try {
    await api(`/api/admin/categories/${id}`, { method: 'DELETE' });
    await loadCategories();
    await loadAdminCategories();
    showToast('Category deleted.', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function loadAdminComments() {
  const { comments } = await api('/api/admin/comments');
  const wrap = document.getElementById('admin-comments-list');
  if (!comments.length) {
    wrap.innerHTML = '<p class="muted">No comments to moderate.</p>';
    return;
  }
  wrap.innerHTML = comments
    .map(
      (c) => `
      <div class="list-row">
        <div>
          <span class="tag">${escapeHtml(c.status)}</span>
          <span class="tag">${escapeHtml(c.feedback_type)}</span>
          <h4>${escapeHtml(c.user_name)} on "${escapeHtml(c.news_title)}"</h4>
          <p style="margin:4px 0 0;">${escapeHtml(c.comment)}</p>
        </div>
        <div class="row-actions">
          <button class="btn btn-ghost btn-xs" onclick="toggleCommentStatus(${c.id}, '${c.status === 'visible' ? 'hidden' : 'visible'}')">
            ${c.status === 'visible' ? 'Hide' : 'Show'}
          </button>
          <button class="btn btn-danger btn-xs" onclick="deleteComment(${c.id})">Delete</button>
        </div>
      </div>
    `
    )
    .join('');
}

async function toggleCommentStatus(id, status) {
  await api(`/api/admin/comments/${id}`, { method: 'PATCH', body: { status } });
  loadAdminComments();
}

async function deleteComment(id) {
  await api(`/api/admin/comments/${id}`, { method: 'DELETE' });
  loadAdminComments();
}

/* ---------------- AUTH MODAL ---------------- */
function openAuthModal(tab = 'login') {
  switchAuthTab(tab);
  document.getElementById('auth-modal').classList.remove('hidden');
}

function closeAuthModal() {
  document.getElementById('auth-modal').classList.add('hidden');
}

function switchAuthTab(tab) {
  document.getElementById('tab-login').classList.toggle('active', tab === 'login');
  document.getElementById('tab-register').classList.toggle('active', tab === 'register');
  document.getElementById('login-form').classList.toggle('hidden', tab !== 'login');
  document.getElementById('register-form').classList.toggle('hidden', tab !== 'register');
}

init();
