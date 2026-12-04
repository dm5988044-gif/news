const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { hashPassword, slugify } = require('./security');

const DEFAULT_DB_PATH = path.join(__dirname, '..', 'data', 'news_portal.db');

/**
 * Initialize and return a SQLite database connection with schema and seed data.
 * @param {string} [dbPath]
 * @returns {DatabaseSync}
 */
function initDatabase(dbPath = DEFAULT_DB_PATH) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    -- D1: User Master Table (Member database)
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'reporter', 'admin')),
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
      notify_breaking INTEGER NOT NULL DEFAULT 1,
      notify_categories TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Auth sessions
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      expires_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    -- News Categories
    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      slug TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- D2: News Master Table (News database & News Submission)
    CREATE TABLE IF NOT EXISTS news (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL,
      author_id INTEGER NOT NULL,
      author_name TEXT NOT NULL,
      category_id INTEGER NOT NULL,
      category_name TEXT NOT NULL,
      image_url TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'published')),
      review_note TEXT NOT NULL DEFAULT '',
      is_breaking INTEGER NOT NULL DEFAULT 0,
      views INTEGER NOT NULL DEFAULT 0,
      published_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE RESTRICT
    );

    -- News Search Request log
    CREATE TABLE IF NOT EXISTS search_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      keyword TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT '',
      search_date TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    );

    -- D3: Comment and Feedback
    CREATE TABLE IF NOT EXISTS comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      news_id INTEGER NOT NULL,
      comment TEXT NOT NULL,
      feedback_type TEXT NOT NULL DEFAULT 'comment' CHECK (feedback_type IN ('comment', 'feedback')),
      rating INTEGER CHECK (rating IS NULL OR (rating >= 1 AND rating <= 5)),
      status TEXT NOT NULL DEFAULT 'visible' CHECK (status IN ('visible', 'hidden')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (news_id) REFERENCES news(id) ON DELETE CASCADE
    );

    -- D4: Notification Database
    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      news_id INTEGER,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'breaking' CHECK (type IN ('breaking', 'review_status', 'system')),
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (news_id) REFERENCES news(id) ON DELETE SET NULL
    );
  `);

  seedDatabase(db);
  return db;
}

/**
 * Seed initial users, categories, news articles, comments, and notifications.
 * @param {DatabaseSync} db
 */
function seedDatabase(db) {
  const userCount = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
  if (userCount > 0) return;

  const insertUser = db.prepare(`
    INSERT INTO users (name, email, username, password_hash, role, status, notify_breaking, notify_categories)
    VALUES (?, ?, ?, ?, ?, 'active', 1, ?)
  `);

  const adminId = insertUser.run(
    'Divyanshu Mishra',
    'admin@newsportal.local',
    'admin',
    hashPassword('Admin@123'),
    'admin',
    '["World","Technology","Business","Science","Sports","Culture"]'
  ).lastInsertRowid;

  const reporterId = insertUser.run(
    'Aarav Sharma',
    'reporter@newsportal.local',
    'reporter',
    hashPassword('Reporter@123'),
    'reporter',
    '["Technology","Science","World"]'
  ).lastInsertRowid;

  const readerId = insertUser.run(
    'Priya Nair',
    'reader@newsportal.local',
    'reader',
    hashPassword('Reader@123'),
    'user',
    '["World","Technology","Culture"]'
  ).lastInsertRowid;

  const categoriesData = [
    ['World', 'Global affairs, diplomacy, and international headlines.'],
    ['Technology', 'Software, AI, hardware breakthroughs, and digital policy.'],
    ['Business', 'Markets, startups, economy, and corporate strategy.'],
    ['Science', 'Space exploration, climate, medicine, and research.'],
    ['Sports', 'Tournaments, scores, athlete profiles, and analysis.'],
    ['Culture', 'Arts, cinema, literature, and lifestyle features.'],
  ];

  const insertCategory = db.prepare(
    'INSERT INTO categories (name, slug, description) VALUES (?, ?, ?)'
  );
  const categoryMap = {};
  for (const [name, description] of categoriesData) {
    const res = insertCategory.run(name, slugify(name), description);
    categoryMap[name] = Number(res.lastInsertRowid);
  }

  const insertNews = db.prepare(`
    INSERT INTO news (
      title, summary, content, author_id, author_name,
      category_id, category_name, image_url, status, review_note,
      is_breaking, views, published_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);

  const n1 = insertNews.run(
    'Global Summit Reaches Landmark Agreement on Clean Grid Infrastructure',
    'Forty-two nations commit to cross-border renewable transmission corridors and shared grid-storage standards by 2030.',
    'Delegates at the International Energy Forum concluded three days of negotiations with a binding framework to modernize continental power grids.\n\nThe agreement establishes common technical protocols for high-voltage direct-current interconnectors, allowing solar and wind surpluses to flow across time zones. Energy ministers emphasized that grid resilience is now the decisive bottleneck in decarbonization.\n\nIndependent analysts welcomed the timeline, noting that joint procurement for grid-scale batteries could cut regional balancing costs by nearly a third over the next five years.',
    adminId,
    'Divyanshu Mishra',
    categoryMap['World'],
    'World',
    'https://images.unsplash.com/photo-1473341304170-971dccb5ac1e?auto=format&fit=crop&w=1200&q=80',
    'published',
    'Approved for front-page lead.',
    1,
    342,
    `${today} 08:30:00`,
    `${today} 07:45:00`,
    `${today} 08:30:00`
  ).lastInsertRowid;

  const n2 = insertNews.run(
    'Open-Weight Reasoning Models Shrink Latency for Edge Devices',
    'New quantization techniques allow compact language models to run offline on laptops and mobile workstations without cloud round-trips.',
    'Engineers have demonstrated a new wave of 4-bit quantized reasoning models capable of executing complex code analysis and document synthesis directly on consumer hardware.\n\nBy combining speculative decoding with hardware-aware memory layouts, local inference speeds have more than doubled compared to last year’s baselines. Enterprise security teams are particularly interested in keeping sensitive source code and medical records entirely on-premise.\n\nBenchmark suites show minimal accuracy loss on structured tasks, signaling a broader shift toward hybrid edge-cloud architectures.',
    reporterId,
    'Aarav Sharma',
    categoryMap['Technology'],
    'Technology',
    'https://images.unsplash.com/photo-1518770660439-4636190af475?auto=format&fit=crop&w=1200&q=80',
    'published',
    'Verified technical benchmarks.',
    1,
    289,
    `${today} 09:15:00`,
    `${today} 08:50:00`,
    `${today} 09:15:00`
  ).lastInsertRowid;

  insertNews.run(
    'Semiconductor Supply Chains Pivot Toward Regional Packaging Hubs',
    'Major chipmakers announce multi-billion-dollar investments in advanced packaging facilities across South and Southeast Asia.',
    'As transistor scaling grows more expensive, advanced packaging has become the primary lever for boosting compute density. Industry leaders announced three new assembly and test campuses slated to open over the next 24 months.\n\nSupply-chain economists point out that diversifying back-end manufacturing reduces single-region bottlenecks while creating thousands of specialized engineering roles.',
    reporterId,
    'Aarav Sharma',
    categoryMap['Business'],
    'Business',
    'https://images.unsplash.com/photo-1526304640581-d334cdbbf45e?auto=format&fit=crop&w=1200&q=80',
    'published',
    'Ready for Business section.',
    0,
    176,
    `${yesterday} 16:00:00`,
    `${yesterday} 14:20:00`,
    `${yesterday} 16:00:00`
  );

  insertNews.run(
    'Deep-Ocean Observatory Captures Rare Bioluminescent Ecosystem',
    'Autonomous submersibles mapped a previously undocumented hydrothermal vent community 3,200 meters below the surface.',
    'Marine biologists aboard the research vessel Horizon released high-resolution imagery of thriving deep-sea ecosystems powered entirely by chemosynthesis.\n\nThe expedition deployed untethered optical sensors that operated continuously for 18 days without disturbing the delicate mineral chimneys. Researchers cataloged at least twelve potentially new crustacean and polychaete species.',
    reporterId,
    'Aarav Sharma',
    categoryMap['Science'],
    'Science',
    'https://images.unsplash.com/photo-1518837695005-2083093ee35b?auto=format&fit=crop&w=1200&q=80',
    'published',
    'Approved with photography credit.',
    0,
    214,
    `${yesterday} 11:40:00`,
    `${yesterday} 10:15:00`,
    `${yesterday} 11:40:00`
  );

  insertNews.run(
    'National Athletics Trials Set Three Meet Records in Sprint Finals',
    'Younger contenders dominated the track this weekend as photo-finish margins decided qualification spots.',
    'Spectators witnessed an electrifying evening of track and field as three longstanding meet records fell under ideal stadium conditions.\n\nCoaches credited improved biomechanics tracking and recovery protocols for the surge in late-race top speeds.',
    adminId,
    'Divyanshu Mishra',
    categoryMap['Sports'],
    'Sports',
    'https://images.unsplash.com/photo-1461896836934-ffe607ba8211?auto=format&fit=crop&w=1200&q=80',
    'published',
    'Published to Sports desk.',
    0,
    145,
    `${yesterday} 19:00:00`,
    `${yesterday} 18:10:00`,
    `${yesterday} 19:00:00`
  );

  insertNews.run(
    'Independent Bookstores See Revival Driven by Neighborhood Reading Clubs',
    'Curated community events and handwritten staff picks are drawing younger readers back to physical print.',
    'Across major cities, independent bookshops are reporting steady foot-traffic growth as evening author salons and genre-based reading clubs turn retail spaces into cultural hubs.\n\nStore owners say readers increasingly value human curation over algorithmic recommendation feeds.',
    reporterId,
    'Aarav Sharma',
    categoryMap['Culture'],
    'Culture',
    'https://images.unsplash.com/photo-1507842217343-583bb7270b66?auto=format&fit=crop&w=1200&q=80',
    'published',
    'Approved for Culture.',
    0,
    198,
    `${today} 10:00:00`,
    `${today} 09:30:00`,
    `${today} 10:00:00`
  );

  // Pending article for Admin review workflow (DFD Level 2: 0.2.3 Review news)
  insertNews.run(
    'Municipal Transit Authority Tests Autonomous Night-Shuttle Corridors',
    'Six-month pilot program will evaluate electric shuttles connecting university campuses and rail hubs.',
    'City planners have unveiled a dedicated late-night transit loop using low-speed electric shuttles equipped with lidar and redundant safety operators.\n\nEarly ridership projections suggest the corridor could reduce wait times for night-shift hospital staff and students by 40 percent.',
    reporterId,
    'Aarav Sharma',
    categoryMap['Technology'],
    'Technology',
    'https://images.unsplash.com/photo-1544620347-c4fd4a3d5957?auto=format&fit=crop&w=1200&q=80',
    'pending',
    '',
    0,
    0,
    null,
    `${today} 11:20:00`,
    `${today} 11:20:00`
  );

  // Rejected article example for Reporter status visibility
  insertNews.run(
    'Unverified Rumor on Tech Merger Sparks Speculation',
    'Brief note on unconfirmed social media chatter regarding a regional telecom acquisition.',
    'Social media posts suggested a merger may be announced soon, though neither company has issued a statement.',
    reporterId,
    'Aarav Sharma',
    categoryMap['Business'],
    'Business',
    '',
    'rejected',
    'Rejected: Please provide at least two primary sources or official filings before resubmitting.',
    0,
    0,
    null,
    `${yesterday} 09:00:00`,
    `${yesterday} 09:45:00`
  );

  const insertComment = db.prepare(`
    INSERT INTO comments (user_id, news_id, comment, feedback_type, rating, status)
    VALUES (?, ?, ?, ?, ?, 'visible')
  `);

  insertComment.run(
    readerId,
    n1,
    'Cross-border interconnectors are long overdue. Great breakdown of how battery balancing costs drop.',
    'comment',
    5
  );
  insertComment.run(
    readerId,
    n2,
    'Very clear explanation of local quantization benefits for privacy-sensitive teams.',
    'feedback',
    5
  );

  const insertNotification = db.prepare(`
    INSERT INTO notifications (user_id, news_id, title, message, type, is_read)
    VALUES (?, ?, ?, ?, ?, 0)
  `);

  insertNotification.run(
    null,
    n1,
    'Breaking News: Global Clean Grid Agreement',
    '42 nations commit to cross-border renewable transmission corridors by 2030.',
    'breaking'
  );
  insertNotification.run(
    null,
    n2,
    'Breaking News: Edge Reasoning Models',
    'New 4-bit quantized models bring offline AI reasoning to consumer laptops.',
    'breaking'
  );
  insertNotification.run(
    reporterId,
    n2,
    'Article Published',
    'Your article "Open-Weight Reasoning Models Shrink Latency for Edge Devices" was approved and published.',
    'review_status'
  );
}

module.exports = { initDatabase, DEFAULT_DB_PATH };
