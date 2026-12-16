const mysql = require("mysql2/promise");

let pool = null;

function getPool() {
  if (pool) return pool;
  if (process.env.MYSQL_URL) {
    pool = mysql.createPool(process.env.MYSQL_URL);
  } else {
    const host = process.env.MYSQL_HOST || "127.0.0.1";
    const useSsl = process.env.MYSQL_SSL === "true" || host.includes("tidbcloud.com");
    pool = mysql.createPool({
      host,
      port: Number(process.env.MYSQL_PORT || 3306),
      user: process.env.MYSQL_USER || "root",
      password: process.env.MYSQL_PASSWORD || "",
      database: process.env.MYSQL_DATABASE || "test",
      waitForConnections: true,
      connectionLimit: 10,
      queueLimit: 0,
      charset: "utf8mb4",
      ...(useSsl ? { ssl: { minVersion: "TLSv1.2", rejectUnauthorized: true } } : {})
    });
  }
  return pool;
}

async function get(sql, params = []) {
  const [rows] = await getPool().execute(sql, params);
  return rows[0] || null;
}

async function all(sql, params = []) {
  const [rows] = await getPool().execute(sql, params);
  return rows;
}

async function run(sql, params = []) {
  const [result] = await getPool().execute(sql, params);
  return {
    insertId: result.insertId,
    affectedRows: result.affectedRows
  };
}

async function init() {
  const p = getPool();
  const statements = [
    `CREATE TABLE IF NOT EXISTS site_users (
      user_id VARCHAR(32) PRIMARY KEY,
      username VARCHAR(100) NOT NULL,
      global_name VARCHAR(100) NULL,
      avatar VARCHAR(255) NULL,
      role VARCHAR(24) NOT NULL DEFAULT 'citizen',
      last_login BIGINT NOT NULL,
      created_at BIGINT NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

    `CREATE TABLE IF NOT EXISTS forum_categories (
      id INT AUTO_INCREMENT PRIMARY KEY,
      slug VARCHAR(64) NOT NULL UNIQUE,
      name VARCHAR(100) NOT NULL,
      description VARCHAR(255) NOT NULL,
      icon VARCHAR(32) NOT NULL DEFAULT '📢',
      staff_only TINYINT(1) NOT NULL DEFAULT 0,
      sort_order INT NOT NULL DEFAULT 0
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

    `CREATE TABLE IF NOT EXISTS forum_threads (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      category_id INT NOT NULL,
      author_id VARCHAR(32) NOT NULL,
      author_name VARCHAR(100) NOT NULL,
      title VARCHAR(200) NOT NULL,
      pinned TINYINT(1) NOT NULL DEFAULT 0,
      locked TINYINT(1) NOT NULL DEFAULT 0,
      views INT NOT NULL DEFAULT 0,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

    `CREATE TABLE IF NOT EXISTS forum_posts (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      thread_id BIGINT NOT NULL,
      author_id VARCHAR(32) NOT NULL,
      author_name VARCHAR(100) NOT NULL,
      content TEXT NOT NULL,
      created_at BIGINT NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
  ];

  for (const sql of statements) {
    await p.execute(sql);
  }

  // Seed default LSPD forum categories if empty
  const countRow = await get("SELECT COUNT(*) AS n FROM forum_categories");
  if ((countRow?.n || 0) === 0) {
    const defaults = [
      ["announcements", "Department Announcements", "Official bulletins, policy changes, and command directives from High Command.", "📣", 1, 1],
      ["general", "Officer Lounge & General", "Open discussion for LSPD officers, patrol stories, and community chat.", "💬", 0, 2],
      ["sops-training", "SOPs, Training & Penal Code", "Standard Operating Procedures, Academy guides, and Los Santos Penal Code.", "📘", 0, 3],
      ["divisions", "Divisions & Operations", "SWAT, Detective Bureau, Gang & Narcotics, and Air Support coordination.", "🛡️", 0, 4],
      ["suggestions", "Internal Affairs & Suggestions", "Submit policy proposals, portal feedback, and department improvements.", "💡", 0, 5]
    ];
    for (const d of defaults) {
      await run(
        "INSERT IGNORE INTO forum_categories (slug, name, description, icon, staff_only, sort_order) VALUES (?, ?, ?, ?, ?, ?)",
        d
      );
    }
  }
}

module.exports = { getPool, get, all, run, init };
