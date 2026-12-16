require("dotenv").config();
const path = require("path");
const express = require("express");
const cookieSession = require("cookie-session");
const db = require("./db");
const config = require("./config");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const nowSec = () => Math.floor(Date.now() / 1000);

app.set("trust proxy", 1);
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
app.use(express.static(path.join(__dirname, "public")));
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

app.use(
  cookieSession({
    name: "lspd_session",
    keys: [process.env.SESSION_SECRET || "watch_commander_dev_secret"],
    maxAge: 7 * 24 * 60 * 60 * 1000,
    sameSite: "lax"
  })
);

let dbReadyPromise = null;
function ensureDb() {
  if (!dbReadyPromise) {
    dbReadyPromise = db.init().catch((err) => {
      dbReadyPromise = null;
      throw err;
    });
  }
  return dbReadyPromise;
}

app.use(async (req, res, next) => {
  try {
    await ensureDb();
    next();
  } catch (err) {
    next(err);
  }
});

const rankMap = Object.fromEntries(config.ranks.map((r, idx) => [r.key, { ...r, level: idx }]));
const ownerSet = new Set(
  (process.env.OWNER_IDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
);

function avatarUrl(user) {
  if (!user) return "/assets/logo.jpg";
  if (user.avatar && user.avatar.startsWith("http")) return user.avatar;
  if (user.avatar) return `https://cdn.discordapp.com/avatars/${user.user_id}/${user.avatar}.png?size=128`;
  return "/assets/logo.jpg";
}

function fmtDuration(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return `${h}h ${m}m`;
}

function fmtDate(ts) {
  if (!ts) return "—";
  return new Date(Number(ts) * 1000).toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric"
  });
}

function fmtDateTime(ts) {
  if (!ts) return "—";
  return new Date(Number(ts) * 1000).toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit"
  });
}

// Attach live officer/badge context for logged-in user + template helpers
app.use(async (req, res, next) => {
  res.locals.config = config;
  res.locals.rankMap = rankMap;
  res.locals.avatarUrl = avatarUrl;
  res.locals.fmtDuration = fmtDuration;
  res.locals.fmtDate = fmtDate;
  res.locals.fmtDateTime = fmtDateTime;
  res.locals.path = req.path;
  res.locals.user = null;

  if (req.session.userId) {
    try {
      const now = nowSec();
      const siteUser = await db.get("SELECT * FROM site_users WHERE user_id = ?", [req.session.userId]);
      if (siteUser) {
        const officer = await db.get("SELECT * FROM officers WHERE user_id = ?", [siteUser.user_id]);
        const duty = await db.get("SELECT * FROM duty WHERE user_id = ?", [siteUser.user_id]);
        const loa = await db.get(
          "SELECT * FROM loa_requests WHERE user_id = ? AND status = 'approved' AND start_at <= ? AND end_at >= ? LIMIT 1",
          [siteUser.user_id, now, now]
        );
        const warnRow = await db.get(
          "SELECT COUNT(*) AS n FROM warnings WHERE user_id = ? AND active = 1",
          [siteUser.user_id]
        );
        const rank = officer ? rankMap[officer.rank_key] || null : null;
        const isOwner = ownerSet.has(siteUser.user_id);
        const isOfficer = !!officer || isOwner;
        const isSupervisor = isOwner || (officer && config.supervisorRanks.includes(officer.rank_key));

        res.locals.user = {
          ...siteUser,
          displayName: officer?.username || siteUser.global_name || siteUser.username,
          avatarSrc: avatarUrl(siteUser),
          officer,
          rank,
          onDuty: !!duty,
          dutyStartedAt: duty?.started_at || null,
          onLoa: !!loa,
          loaUntil: loa?.end_at || null,
          activeWarnings: warnRow?.n || 0,
          isOfficer,
          isSupervisor,
          isOwner
        };
      }
    } catch (err) {
      console.error("AUTH CONTEXT ERROR:", err.message);
    }
  }
  next();
});

function requireLogin(req, res, next) {
  if (!res.locals.user) return res.redirect("/login");
  next();
}

function requireSupervisor(req, res, next) {
  if (!res.locals.user) return res.redirect("/login");
  if (!res.locals.user.isSupervisor) {
    return res.status(403).render("error", {
      title: "Command Staff Only",
      message: "This section is restricted to LSPD Supervisors and Portal Administrators."
    });
  }
  next();
}

// Helper: fetch full roster with Rank, Duty, LOA, and Warning badges
async function getEnrichedRoster() {
  const now = nowSec();
  const rows = await db.all(
    `SELECT o.user_id, o.username, o.rank_key, o.avatar, o.updated_at,
            d.started_at AS duty_started_at,
            r.unit_number, r.callsign, r.assignment, r.category,
            (SELECT COUNT(*) FROM warnings w WHERE w.user_id = o.user_id AND w.active = 1) AS active_warnings,
            (SELECT MAX(l.end_at) FROM loa_requests l WHERE l.user_id = o.user_id AND l.status = 'approved' AND l.start_at <= ? AND l.end_at >= ?) AS loa_end_at
     FROM officers o
     LEFT JOIN duty d ON d.user_id = o.user_id
     LEFT JOIN radio_units r ON r.user_id = o.user_id`,
    [now, now]
  );

  return rows
    .map((o) => ({
      ...o,
      rank: rankMap[o.rank_key] || null,
      onDuty: !!o.duty_started_at,
      onLoa: !!o.loa_end_at,
      warningsCount: Number(o.active_warnings || 0)
    }))
    .sort((a, b) => (b.rank?.level ?? -1) - (a.rank?.level ?? -1) || a.username.localeCompare(b.username));
}

// Helper: map of user_id -> badges for forum posts/threads
async function getUserBadgesMap(userIds) {
  if (!userIds.length) return {};
  const unique = [...new Set(userIds)];
  const placeholders = unique.map(() => "?").join(",");
  const now = nowSec();

  const officers = await db.all(`SELECT user_id, username, rank_key, avatar FROM officers WHERE user_id IN (${placeholders})`, unique);
  const warns = await db.all(`SELECT user_id, COUNT(*) AS n FROM warnings WHERE active = 1 AND user_id IN (${placeholders}) GROUP BY user_id`, unique);
  const loas = await db.all(
    `SELECT user_id, MAX(end_at) AS end_at FROM loa_requests WHERE status = 'approved' AND start_at <= ? AND end_at >= ? AND user_id IN (${placeholders}) GROUP BY user_id`,
    [now, now, ...unique]
  );
  const siteUsers = await db.all(`SELECT user_id, avatar, global_name, username FROM site_users WHERE user_id IN (${placeholders})`, unique);

  const map = {};
  for (const id of unique) {
    const o = officers.find((x) => x.user_id === id);
    const su = siteUsers.find((x) => x.user_id === id);
    const w = warns.find((x) => x.user_id === id);
    const l = loas.find((x) => x.user_id === id);
    map[id] = {
      rank: o ? rankMap[o.rank_key] || null : null,
      avatar: o?.avatar || (su ? avatarUrl(su) : "/assets/logo.jpg"),
      warnings: Number(w?.n || 0),
      onLoa: !!l
    };
  }
  return map;
}

function requireOfficer(req, res, next) {
  if (!res.locals.user) return res.redirect("/login");
  if (!res.locals.user.isOfficer) {
    return res.status(403).render("error", {
      title: "Officers Only",
      message: "This section is restricted to sworn LSPD Officers on the department roster."
    });
  }
  next();
}

// ================================================================ AUTH ROUTES
app.get("/login", (req, res) => {
  if (res.locals.user) return res.redirect("/");
  res.render("login", {
    title: "Login — Law Enforcement Portal",
    oauthConfigured: !!(process.env.DISCORD_CLIENT_ID?.trim() && process.env.DISCORD_CLIENT_SECRET?.trim())
  });
});

app.get("/auth/discord", (req, res) => {
  const clientId = (process.env.DISCORD_CLIENT_ID || "").trim();
  const clientSecret = (process.env.DISCORD_CLIENT_SECRET || "").trim();
  const redirectUri = (process.env.DISCORD_REDIRECT_URI || `${(process.env.BASE_URL || "http://localhost:" + PORT).trim()}/auth/discord/callback`).trim();
  if (!clientId || !clientSecret) {
    return res.status(500).render("error", {
      title: "Discord OAuth Not Configured",
      message: "Set DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET in .env to enable Discord Login & Signup."
    });
  }
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "identify"
  });
  res.redirect(`https://discord.com/api/oauth2/authorize?${params.toString()}`);
});

app.get("/auth/discord/callback", async (req, res) => {
  if (req.query.error) {
    return res.status(400).render("error", {
      title: "Discord Login Cancelled / Error",
      message: `${req.query.error}: ${req.query.error_description || "Authorization was denied."}`
    });
  }
  const code = req.query.code;
  if (!code) return res.redirect("/login");

  const clientId = (process.env.DISCORD_CLIENT_ID || "").trim();
  const clientSecret = (process.env.DISCORD_CLIENT_SECRET || "").trim();
  const redirectUri = (process.env.DISCORD_REDIRECT_URI || `${(process.env.BASE_URL || "http://localhost:" + PORT).trim()}/auth/discord/callback`).trim();
  try {
    const tokenRes = await fetch("https://discord.com/api/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "authorization_code",
        code: String(code),
        redirect_uri: redirectUri
      })
    });
    const tokenData = await tokenRes.json();
    if (!tokenData.access_token) {
      throw new Error(`${tokenData.error || "oauth_error"}: ${tokenData.error_description || "Failed to exchange Discord OAuth token"} (redirect_uri: ${redirectUri})`);
    }

    const userRes = await fetch("https://discord.com/api/users/@me", {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });
    const dUser = await userRes.json();
    if (!dUser.id) throw new Error("Failed to fetch Discord user profile");

    const now = nowSec();
    const avatar = dUser.avatar ? `https://cdn.discordapp.com/avatars/${dUser.id}/${dUser.avatar}.png?size=128` : null;

    await db.run(
      `INSERT INTO site_users (user_id, username, global_name, avatar, role, last_login, created_at)
       VALUES (?, ?, ?, ?, 'citizen', ?, ?)
       ON DUPLICATE KEY UPDATE username = VALUES(username), global_name = VALUES(global_name), avatar = VALUES(avatar), last_login = VALUES(last_login)`,
      [dUser.id, dUser.username, dUser.global_name || null, avatar, now, now]
    );

    if (avatar) {
      await db.run("UPDATE officers SET avatar = ? WHERE user_id = ?", [avatar, dUser.id]);
    }

    req.session.userId = dUser.id;
    res.redirect("/");
  } catch (err) {
    console.error("DISCORD OAUTH ERROR:", err.message);
    res.status(500).render("error", { title: "Discord Login Failed", message: err.message });
  }
});

app.get("/logout", (req, res) => {
  req.session = null;
  res.redirect("/");
});

// ================================================================ HOME / DASHBOARD
app.get("/", async (req, res) => {
  const now = nowSec();
  const [dutyCount, officerCount, loaCount, reportCount, threadCount] = await Promise.all([
    db.get("SELECT COUNT(*) AS n FROM duty"),
    db.get("SELECT COUNT(*) AS n FROM officers"),
    db.get("SELECT COUNT(*) AS n FROM loa_requests WHERE status = 'approved' AND start_at <= ? AND end_at >= ?", [now, now]),
    db.get("SELECT COUNT(*) AS n FROM reports"),
    db.get("SELECT COUNT(*) AS n FROM forum_threads")
  ]);

  const onDuty = await db.all(
    `SELECT d.user_id, d.username, d.started_at, r.unit_number, r.assignment, o.rank_key
     FROM duty d
     LEFT JOIN radio_units r ON r.user_id = d.user_id
     LEFT JOIN officers o ON o.user_id = d.user_id
     ORDER BY d.started_at ASC LIMIT 10`
  );

  const recentAnnouncements = await db.all(
    `SELECT t.*, c.name AS category_name, c.slug AS category_slug
     FROM forum_threads t
     JOIN forum_categories c ON c.id = t.category_id
     ORDER BY t.pinned DESC, t.updated_at DESC LIMIT 5`
  );

  const appSetting = await db.get("SELECT value FROM settings WHERE `key` = 'applications_open'");
  const appsOpen = appSetting?.value !== "0";

  res.render("index", {
    title: "Law Enforcement — LSPD Portal",
    stats: {
      onDuty: dutyCount?.n || 0,
      officers: officerCount?.n || 0,
      onLoa: loaCount?.n || 0,
      reports: reportCount?.n || 0,
      threads: threadCount?.n || 0
    },
    onDuty,
    recentAnnouncements,
    appsOpen
  });
});

// ================================================================ DUTY TOGGLE (PORTAL SYNC)
app.post("/duty/toggle", requireOfficer, async (req, res) => {
  const u = res.locals.user;
  const now = nowSec();
  if (u.onDuty) {
    const existing = await db.get("SELECT * FROM duty WHERE user_id = ?", [u.user_id]);
    if (existing) {
      const duration = now - existing.started_at;
      await db.run(
        "INSERT INTO duty_logs (user_id, username, started_at, ended_at, duration) VALUES (?, ?, ?, ?, ?)",
        [u.user_id, existing.username, existing.started_at, now, duration]
      );
      await db.run("DELETE FROM duty WHERE user_id = ?", [u.user_id]);
      await db.run("DELETE FROM radio_units WHERE user_id = ?", [u.user_id]);
    }
  } else {
    if (u.onLoa) {
      return res.redirect("/roster?err=loa");
    }
    await db.run(
      "INSERT IGNORE INTO duty (user_id, username, started_at) VALUES (?, ?, ?)",
      [u.user_id, u.displayName, now]
    );
  }
  res.redirect(req.get("Referer") || "/roster");
});

// ================================================================ ROSTER & TACTICAL RADIO
app.get("/roster", async (req, res) => {
  const officers = await getEnrichedRoster();
  const onDuty = officers.filter((o) => o.onDuty);
  res.render("roster", {
    title: "Roster & Tactical Radio — LSPD",
    officers,
    onDuty,
    err: req.query.err || null
  });
});

// ================================================================ REPORTS (DAILY vs INCIDENT)
app.get("/reports", requireOfficer, async (req, res) => {
  const activeType = req.query.type === "incident" ? "incident" : "daily";
  const reports = await db.all(
    "SELECT * FROM reports WHERE report_type = ? ORDER BY id DESC LIMIT 40",
    [activeType]
  );
  const dailyCount = (await db.get("SELECT COUNT(*) AS n FROM reports WHERE report_type = 'daily'"))?.n || 0;
  const incidentCount = (await db.get("SELECT COUNT(*) AS n FROM reports WHERE report_type = 'incident'"))?.n || 0;

  res.render("reports", {
    title: "Reports — LSPD Portal",
    activeType,
    reports,
    dailyCount,
    incidentCount,
    submitted: req.query.submitted || null
  });
});

app.post("/reports", requireOfficer, async (req, res) => {
  const u = res.locals.user;
  const reportType = req.body.report_type === "incident" ? "incident" : "daily";
  const activity = String(req.body.activity || "General Patrol").slice(0, 100);
  const status = String(req.body.status || "Completed").slice(0, 64);
  const callsign = String(req.body.callsign || "").trim().slice(0, 64) || null;
  const zone = String(req.body.zone || "Los Santos").trim().slice(0, 128);
  const incidentTime = String(req.body.incident_time || new Date().toISOString().slice(0, 16).replace("T", " ")).trim().slice(0, 64);
  const description = String(req.body.description || "").trim();

  if (description.length < 15) {
    return res.redirect(`/reports?type=${reportType}`);
  }

  const info = await db.run(
    `INSERT INTO reports (report_type, user_id, officer_name, rank_name, callsign, activity, zone, incident_time, status, description, posted_to_discord, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    [reportType, u.user_id, u.displayName, u.rank?.name || null, callsign, activity, zone, incidentTime, status, description, nowSec()]
  );

  const prefix = reportType === "incident" ? "INC" : "DAY";
  const number = `${prefix}-${String(info.insertId).padStart(6, "0")}`;
  res.redirect(`/reports?type=${reportType}&submitted=${encodeURIComponent(number)}`);
});

// ================================================================ RECRUITMENT / APPLY
app.get("/apply", async (req, res) => {
  const appSetting = await db.get("SELECT value FROM settings WHERE `key` = 'applications_open'");
  const appsOpen = appSetting?.value !== "0";

  let existing = null;
  if (res.locals.user) {
    existing = await db.get(
      "SELECT * FROM applications WHERE user_id = ? ORDER BY id DESC LIMIT 1",
      [res.locals.user.user_id]
    );
  }

  res.render("apply", {
    title: "LSPD Recruitment — Apply",
    appsOpen,
    existing,
    submitted: req.query.submitted === "1"
  });
});

app.post("/apply", requireLogin, async (req, res) => {
  const u = res.locals.user;
  const appSetting = await db.get("SELECT value FROM settings WHERE `key` = 'applications_open'");
  if (appSetting?.value === "0") return res.redirect("/apply");

  const pending = await db.get("SELECT id FROM applications WHERE user_id = ? AND status = 'pending'", [u.user_id]);
  if (pending) return res.redirect("/apply");

  const answers = config.applicationQuestions.map((q) => ({
    q: q.label,
    a: String(req.body[q.id] || "").trim().slice(0, 1000)
  }));

  await db.run(
    "INSERT INTO applications (user_id, username, answers, info, status, posted_to_discord, created_at) VALUES (?, ?, ?, ?, 'pending', 0, ?)",
    [u.user_id, u.displayName, JSON.stringify(answers), "Submitted via LSPD Web Portal", nowSec()]
  );

  res.redirect("/apply?submitted=1");
});

// ================================================================ FORUMS
app.get("/forums", async (req, res) => {
  const categories = await db.all(
    `SELECT c.*,
            (SELECT COUNT(*) FROM forum_threads t WHERE t.category_id = c.id) AS thread_count,
            (SELECT COUNT(*) FROM forum_posts p JOIN forum_threads t2 ON t2.id = p.thread_id WHERE t2.category_id = c.id) AS post_count
     FROM forum_categories c
     ORDER BY c.sort_order ASC, c.id ASC`
  );

  const recentThreads = await db.all(
    `SELECT t.*, c.name AS category_name, c.slug AS category_slug,
            (SELECT COUNT(*) FROM forum_posts p WHERE p.thread_id = t.id) AS reply_count
     FROM forum_threads t
     JOIN forum_categories c ON c.id = t.category_id
     ORDER BY t.pinned DESC, t.updated_at DESC LIMIT 10`
  );

  const badges = await getUserBadgesMap(recentThreads.map((t) => t.author_id));
  res.render("forums", {
    title: "LSPD Forums — Law Enforcement",
    categories,
    recentThreads,
    badges
  });
});

app.get("/forums/c/:slug", async (req, res) => {
  const category = await db.get("SELECT * FROM forum_categories WHERE slug = ?", [req.params.slug]);
  if (!category) return res.status(404).render("error", { title: "Category Not Found", message: "Forum category does not exist." });

  const threads = await db.all(
    `SELECT t.*, (SELECT COUNT(*) FROM forum_posts p WHERE p.thread_id = t.id) AS reply_count
     FROM forum_threads t
     WHERE t.category_id = ?
     ORDER BY t.pinned DESC, t.updated_at DESC`,
    [category.id]
  );

  const badges = await getUserBadgesMap(threads.map((t) => t.author_id));
  res.render("forum_category", {
    title: `${category.name} — LSPD Forums`,
    category,
    threads,
    badges
  });
});

app.post("/forums/c/:slug/new", requireLogin, async (req, res) => {
  const u = res.locals.user;
  const category = await db.get("SELECT * FROM forum_categories WHERE slug = ?", [req.params.slug]);
  if (!category) return res.redirect("/forums");
  if (category.staff_only && !u.isSupervisor) {
    return res.status(403).render("error", { title: "Command Staff Only", message: "Only LSPD Supervisors / Command Staff can post in this category." });
  }

  const title = String(req.body.title || "").trim().slice(0, 200);
  const content = String(req.body.content || "").trim();
  if (title.length < 3 || content.length < 5) {
    return res.redirect(`/forums/c/${category.slug}`);
  }

  const now = nowSec();
  const tInfo = await db.run(
    "INSERT INTO forum_threads (category_id, author_id, author_name, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    [category.id, u.user_id, u.displayName, title, now, now]
  );
  await db.run(
    "INSERT INTO forum_posts (thread_id, author_id, author_name, content, created_at) VALUES (?, ?, ?, ?, ?)",
    [tInfo.insertId, u.user_id, u.displayName, content, now]
  );

  res.redirect(`/forums/t/${tInfo.insertId}`);
});

app.get("/forums/t/:id", async (req, res) => {
  const thread = await db.get(
    `SELECT t.*, c.name AS category_name, c.slug AS category_slug
     FROM forum_threads t
     JOIN forum_categories c ON c.id = t.category_id
     WHERE t.id = ?`,
    [Number(req.params.id)]
  );
  if (!thread) return res.status(404).render("error", { title: "Thread Not Found", message: "This forum thread does not exist." });

  await db.run("UPDATE forum_threads SET views = views + 1 WHERE id = ?", [thread.id]);
  const posts = await db.all("SELECT * FROM forum_posts WHERE thread_id = ? ORDER BY id ASC", [thread.id]);
  const badges = await getUserBadgesMap([thread.author_id, ...posts.map((p) => p.author_id)]);

  res.render("forum_thread", {
    title: `${thread.title} — LSPD Forums`,
    thread,
    posts,
    badges
  });
});

app.post("/forums/t/:id/reply", requireLogin, async (req, res) => {
  const u = res.locals.user;
  const thread = await db.get("SELECT * FROM forum_threads WHERE id = ?", [Number(req.params.id)]);
  if (!thread) return res.redirect("/forums");
  if (thread.locked && !u.isSupervisor) return res.redirect(`/forums/t/${thread.id}`);

  const content = String(req.body.content || "").trim();
  if (content.length < 2) return res.redirect(`/forums/t/${thread.id}`);

  const now = nowSec();
  await db.run(
    "INSERT INTO forum_posts (thread_id, author_id, author_name, content, created_at) VALUES (?, ?, ?, ?, ?)",
    [thread.id, u.user_id, u.displayName, content, now]
  );
  await db.run("UPDATE forum_threads SET updated_at = ? WHERE id = ?", [now, thread.id]);
  res.redirect(`/forums/t/${thread.id}`);
});

app.post("/forums/t/:id/pin", requireLogin, async (req, res) => {
  if (!res.locals.user.isSupervisor) return res.redirect(`/forums/t/${req.params.id}`);
  await db.run("UPDATE forum_threads SET pinned = 1 - pinned WHERE id = ?", [Number(req.params.id)]);
  res.redirect(`/forums/t/${req.params.id}`);
});

app.post("/forums/t/:id/lock", requireLogin, async (req, res) => {
  if (!res.locals.user.isSupervisor) return res.redirect(`/forums/t/${req.params.id}`);
  await db.run("UPDATE forum_threads SET locked = 1 - locked WHERE id = ?", [Number(req.params.id)]);
  res.redirect(`/forums/t/${req.params.id}`);
});

app.post("/forums/t/:id/delete", requireLogin, async (req, res) => {
  const thread = await db.get(
    "SELECT t.*, c.slug FROM forum_threads t JOIN forum_categories c ON c.id = t.category_id WHERE t.id = ?",
    [Number(req.params.id)]
  );
  if (!thread) return res.redirect("/forums");
  if (!res.locals.user.isSupervisor && res.locals.user.user_id !== thread.author_id) {
    return res.redirect(`/forums/t/${thread.id}`);
  }
  await db.run("DELETE FROM forum_posts WHERE thread_id = ?", [thread.id]);
  await db.run("DELETE FROM forum_threads WHERE id = ?", [thread.id]);
  res.redirect(`/forums/c/${thread.slug}`);
});

// ================================================================ ADMIN PORTAL
app.get("/admin", requireSupervisor, async (req, res) => {
  const [officers, warnings, reports, categories, appSetting] = await Promise.all([
    getEnrichedRoster(),
    db.all("SELECT * FROM warnings WHERE active = 1 ORDER BY id DESC LIMIT 50"),
    db.all("SELECT * FROM reports ORDER BY id DESC LIMIT 30"),
    db.all("SELECT * FROM forum_categories ORDER BY sort_order ASC, id ASC"),
    db.get("SELECT value FROM settings WHERE `key` = 'applications_open'")
  ]);

  res.render("admin", {
    title: "Admin Portal — Law Enforcement",
    officers,
    warnings,
    reports,
    categories,
    appsOpen: appSetting?.value !== "0",
    msg: req.query.msg || null
  });
});

app.post("/admin/officer/rank", requireSupervisor, async (req, res) => {
  const userId = String(req.body.user_id || "").trim();
  const username = String(req.body.username || "").trim() || "Officer";
  const rankKey = String(req.body.rank_key || "").trim();
  if (!userId || !rankMap[rankKey]) return res.redirect("/admin");

  await db.run(
    `INSERT INTO officers (user_id, username, rank_key, updated_at) VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE username = VALUES(username), rank_key = VALUES(rank_key), updated_at = VALUES(updated_at)`,
    [userId, username, rankKey, nowSec()]
  );
  res.redirect("/admin?msg=Officer+rank+updated");
});

app.post("/admin/officer/remove", requireSupervisor, async (req, res) => {
  const userId = String(req.body.user_id || "").trim();
  if (userId) {
    await db.run("DELETE FROM officers WHERE user_id = ?", [userId]);
    await db.run("DELETE FROM duty WHERE user_id = ?", [userId]);
    await db.run("DELETE FROM radio_units WHERE user_id = ?", [userId]);
  }
  res.redirect("/admin?msg=Officer+removed+from+roster");
});

app.post("/admin/officer/offduty", requireSupervisor, async (req, res) => {
  const userId = String(req.body.user_id || "").trim();
  if (userId) {
    await db.run("DELETE FROM duty WHERE user_id = ?", [userId]);
    await db.run("DELETE FROM radio_units WHERE user_id = ?", [userId]);
  }
  res.redirect("/admin?msg=Officer+set+off+duty");
});

app.post("/admin/warning/remove", requireSupervisor, async (req, res) => {
  const id = Number(req.body.id);
  if (id) await db.run("UPDATE warnings SET active = 0 WHERE id = ?", [id]);
  res.redirect("/admin?msg=Warning+cleared");
});

app.post("/admin/applications/toggle", requireSupervisor, async (req, res) => {
  const cur = await db.get("SELECT value FROM settings WHERE `key` = 'applications_open'");
  const nextVal = cur?.value === "0" ? "1" : "0";
  await db.run(
    "INSERT INTO settings (`key`, value) VALUES ('applications_open', ?) ON DUPLICATE KEY UPDATE value = VALUES(value)",
    [nextVal]
  );
  res.redirect("/admin?msg=Recruitment+status+updated");
});

app.post("/admin/report/delete", requireSupervisor, async (req, res) => {
  const id = Number(req.body.id);
  if (id) await db.run("DELETE FROM reports WHERE id = ?", [id]);
  res.redirect("/admin?msg=Report+deleted");
});

app.post("/admin/forum/category", requireSupervisor, async (req, res) => {
  const name = String(req.body.name || "").trim().slice(0, 100);
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 64);
  const description = String(req.body.description || "").trim().slice(0, 255);
  const icon = String(req.body.icon || "💬").trim().slice(0, 16) || "💬";
  const staffOnly = req.body.staff_only === "1" ? 1 : 0;
  if (name && slug) {
    await db.run(
      "INSERT IGNORE INTO forum_categories (slug, name, description, icon, staff_only, sort_order) VALUES (?, ?, ?, ?, ?, 10)",
      [slug, name, description || "LSPD Forum Category", icon, staffOnly]
    );
  }
  res.redirect("/admin?msg=Forum+category+created");
});

app.post("/admin/reset", requireSupervisor, async (req, res) => {
  const target = String(req.body.target || "");
  if (target === "duty") {
    await db.run("DELETE FROM duty");
    await db.run("DELETE FROM radio_units");
    return res.redirect("/admin?msg=All+on-duty+officers+cleared");
  }
  if (target === "reports") {
    await db.run("DELETE FROM reports");
    return res.redirect("/admin?msg=All+reports+reset");
  }
  if (target === "warnings") {
    await db.run("DELETE FROM warnings");
    return res.redirect("/admin?msg=All+warnings+reset");
  }
  if (target === "roster") {
    await db.run("DELETE FROM officers");
    await db.run("DELETE FROM duty");
    await db.run("DELETE FROM radio_units");
    return res.redirect("/admin?msg=Full+roster+reset");
  }
  if (target === "forums") {
    await db.run("DELETE FROM forum_posts");
    await db.run("DELETE FROM forum_threads");
    return res.redirect("/admin?msg=All+forum+threads+reset");
  }
  res.redirect("/admin");
});

// ================================================================ STARTUP
if (require.main === module) {
  ensureDb()
    .then(() => {
      app.listen(PORT, () => {
        console.log(`LAW ENFORCEMENT PORTAL ONLINE: http://localhost:${PORT}`);
      });
    })
    .catch((err) => {
      console.error("PORTAL STARTUP ERROR:", err);
      process.exit(1);
    });
}

module.exports = app;
