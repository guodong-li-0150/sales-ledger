// 卖出记录 · 个人独立记账 —— Node.js 服务（Render 部署版）
// 运行环境：Node >= 22.5（使用内置 node:sqlite，无需编译原生模块）

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'sales-ledger.db');
const ACCESS_PASSWORD = process.env.ACCESS_PASSWORD || 'mairuzhang2026';

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, nick TEXT NOT NULL, password_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL, last_login_at INTEGER
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_users_nick ON users(nick);
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  CREATE TABLE IF NOT EXISTS products (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, unit TEXT, note TEXT,
    sort INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_products_user ON products(user_id);
  CREATE TABLE IF NOT EXISTS deals (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, deal_date TEXT NOT NULL,
    product_id TEXT NOT NULL, product_name TEXT NOT NULL,
    buy_price REAL NOT NULL, sell_price REAL NOT NULL, qty REAL NOT NULL DEFAULT 1,
    note TEXT, created_at INTEGER NOT NULL, updated_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_deals_user_date ON deals(user_id, deal_date);
  CREATE INDEX IF NOT EXISTS idx_deals_user_product ON deals(user_id, product_id);
`);

// ---------- 工具 ----------
function uid() { return crypto.randomBytes(16).toString('hex'); }
function sha256hex(s) { return crypto.createHash('sha256').update(s).digest('hex'); }
function hashPassword(password, saltB64) {
  const salt = Buffer.from(saltB64, 'base64');
  const hash = crypto.scryptSync(password, salt, 32).toString('base64');
  return saltB64 + '$' + hash;
}
function verifyPassword(password, stored) {
  const [saltB64, hash] = stored.split('$');
  return crypto.timingSafeEqual(Buffer.from(hashPassword(password, saltB64).split('$')[1], 'base64'), Buffer.from(hash, 'base64'));
}
function round2(n) { return Math.round((Number(n) + Number.EPSILON) * 100) / 100; }
function round3(n) { return Math.round((Number(n) + Number.EPSILON) * 1000) / 1000; }

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
}
const bad = (res, msg, status = 400) => sendJson(res, status, { error: msg });

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size > 2 * 1024 * 1024) { req.destroy(); return; } raw += c; });
    req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}

function mapProduct(p) { return { id: p.id, name: p.name, unit: p.unit, note: p.note, sort: p.sort, created_at: p.created_at }; }
function mapDeal(d) {
  return {
    id: d.id, deal_date: d.deal_date, product_id: d.product_id, product_name: d.product_name,
    buy_price: d.buy_price, sell_price: d.sell_price, qty: d.qty,
    profit: round2((d.sell_price - d.buy_price) * d.qty), note: d.note,
    created_at: d.created_at, updated_at: d.updated_at,
  };
}
function validateDeal(b) {
  const deal_date = String(b.deal_date || '').match(/^\d{4}-\d{2}-\d{2}$/) ? b.deal_date : new Date().toISOString().slice(0, 10);
  const product_name = String(b.product_name || '').trim().slice(0, 40);
  if (!product_name) return { error: '请选择或填写产品' };
  const product_id = String(b.product_id || '').trim().slice(0, 64) || 'custom';
  const buy_price = Number(b.buy_price);
  const sell_price = Number(b.sell_price);
  if (!Number.isFinite(buy_price) || buy_price < 0) return { error: '进货价要是不小于 0 的数字' };
  if (!Number.isFinite(sell_price) || sell_price < 0) return { error: '卖出价要是不小于 0 的数字' };
  const qty = Number(b.qty === undefined || b.qty === '' ? 1 : b.qty);
  if (!Number.isFinite(qty) || qty <= 0) return { error: '数量要大于 0' };
  return { deal: { deal_date, product_id, product_name, buy_price: round2(buy_price), sell_price: round2(sell_price), qty: round3(qty), note: b.note ? String(b.note).slice(0, 200) : null } };
}

const q = (sql) => db.prepare(sql);
function authUser(req) {
  const h = req.headers['authorization'] || '';
  const t = h.replace(/^Bearer\s+/i, '');
  if (!t) return null;
  const hash = sha256hex(t);
  const s = q('SELECT * FROM sessions WHERE token_hash = ?').get(hash);
  if (!s) return null;
  if (Number(s.expires_at) < Date.now()) { q('DELETE FROM sessions WHERE token_hash = ?').run(hash); return null; }
  return q('SELECT * FROM users WHERE id = ?').get(s.user_id);
}
function createSession(userId) {
  const token = uid() + uid();
  const now = Date.now();
  q('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?,?,?,?)').run(sha256hex(token), userId, now, now + 30 * 864e5);
  return token;
}

// ---------- 静态文件 ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon' };
function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); res.end('forbidden'); return; }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); res.end('Not found'); return; }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=300' });
    fs.createReadStream(file).pipe(res);
  });
}

// ---------- 路由 ----------
async function handleApi(req, res, url) {
  const method = req.method;
  const pathname = url.pathname;
  const body = method === 'GET' ? {} : await readBody(req);

  // 访问密码
  if (pathname === '/api/access' && method === 'POST') {
    if (String(body.password || '') === ACCESS_PASSWORD) return sendJson(res, 200, { ok: true });
    return bad(res, '访问密码不对', 403);
  }
  const access = String(req.headers['x-access'] || req.headers['x-access-password'] || '').trim();
  if (access !== ACCESS_PASSWORD) return bad(res, '需要访问密码', 403);

  if (pathname === '/api/register' && method === 'POST') {
    const nick = String(body.nick || '').trim().slice(0, 32);
    const password = String(body.password || '');
    if (nick.length < 2) return bad(res, '昵称至少 2 个字符');
    if (password.length < 4) return bad(res, '密码至少 4 位');
    if (q('SELECT id FROM users WHERE nick = ?').get(nick)) return bad(res, '这个昵称已被注册，换一个吧', 409);
    const id = uid();
    const salt = crypto.randomBytes(16).toString('base64');
    q('INSERT INTO users (id, nick, password_hash, created_at) VALUES (?,?,?,?)').run(id, nick, hashPassword(password, salt), Date.now());
    const token = createSession(id);
    return sendJson(res, 200, { user: { id, nick }, token });
  }
  if (pathname === '/api/login' && method === 'POST') {
    const nick = String(body.nick || '').trim();
    const password = String(body.password || '');
    const u = q('SELECT * FROM users WHERE nick = ?').get(nick);
    if (!u || !verifyPassword(password, u.password_hash)) return bad(res, '昵称或密码不对', 401);
    q('UPDATE users SET last_login_at = ? WHERE id = ?').run(Date.now(), u.id);
    return sendJson(res, 200, { user: { id: u.id, nick: u.nick }, token: createSession(u.id) });
  }

  const user = authUser(req);
  if (!user) return bad(res, '未登录或登录已过期', 401);

  if (pathname === '/api/me' && method === 'GET') return sendJson(res, 200, { user: { id: user.id, nick: user.nick }, loggedIn: true });
  if (pathname === '/api/logout' && method === 'POST') {
    const t = (req.headers['authorization'] || '').replace(/^Bearer\s+/i, '');
    if (t) q('DELETE FROM sessions WHERE token_hash = ?').run(sha256hex(t));
    return sendJson(res, 200, { ok: true });
  }

  // 产品
  if (pathname === '/api/products' && method === 'GET') {
    return sendJson(res, 200, { products: q('SELECT * FROM products WHERE user_id = ? ORDER BY sort, created_at').all(user.id).map(mapProduct) });
  }
  if (pathname === '/api/products' && method === 'POST') {
    const name = String(body.name || '').trim().slice(0, 40);
    if (!name) return bad(res, '品名不能为空');
    const cnt = q('SELECT COUNT(*) AS n FROM products WHERE user_id = ?').get(user.id).n;
    if (Number(cnt) >= 200) return bad(res, '品名最多 200 个');
    const id = uid();
    q('INSERT INTO products (id, user_id, name, unit, note, sort, created_at) VALUES (?,?,?,?,?,?,?)').run(id, user.id, name, body.unit ? String(body.unit).slice(0, 10) : null, body.note ? String(body.note).slice(0, 100) : null, body.sort ?? Number(cnt), Date.now());
    return sendJson(res, 200, { product: mapProduct(q('SELECT * FROM products WHERE id = ?').get(id)) });
  }
  if (pathname.startsWith('/api/products/') && method === 'PUT') {
    const id = pathname.split('/').pop();
    const p = q('SELECT * FROM products WHERE id = ? AND user_id = ?').get(id, user.id);
    if (!p) return bad(res, '品名不存在', 404);
    const name = body.name !== undefined ? String(body.name).trim().slice(0, 40) : p.name;
    if (!name) return bad(res, '品名不能为空');
    q('UPDATE products SET name = ?, unit = ?, note = ?, sort = ? WHERE id = ? AND user_id = ?').run(name, body.unit !== undefined ? String(body.unit).slice(0, 10) : p.unit, body.note !== undefined ? String(body.note).slice(0, 100) : p.note, body.sort ?? p.sort, id, user.id);
    return sendJson(res, 200, { product: mapProduct(q('SELECT * FROM products WHERE id = ?').get(id)) });
  }
  if (pathname.startsWith('/api/products/') && method === 'DELETE') {
    const id = pathname.split('/').pop();
    q('DELETE FROM products WHERE id = ? AND user_id = ?').run(id, user.id);
    return sendJson(res, 200, { ok: true });
  }

  // 记录
  if (pathname === '/api/deals' && method === 'GET') {
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    const keyword = url.searchParams.get('q');
    const productId = url.searchParams.get('productId');
    const limit = Math.min(Number(url.searchParams.get('limit') || 500), 2000);
    const offset = Math.max(Number(url.searchParams.get('offset') || 0), 0);
    let sql = 'SELECT * FROM deals WHERE user_id = ?';
    const args = [user.id];
    if (from) { sql += ' AND deal_date >= ?'; args.push(from); }
    if (to) { sql += ' AND deal_date <= ?'; args.push(to); }
    if (productId) { sql += ' AND product_id = ?'; args.push(productId); }
    if (keyword) { sql += ' AND (product_name LIKE ? OR note LIKE ?)'; args.push('%' + keyword + '%', '%' + keyword + '%'); }
    sql += ' ORDER BY deal_date DESC, created_at DESC LIMIT ? OFFSET ?';
    args.push(limit, offset);
    const deals = q(sql).all(...args).map(mapDeal);
    return sendJson(res, 200, { deals, limit, offset });
  }
  if (pathname === '/api/deals' && method === 'POST') {
    const checked = validateDeal(body);
    if (checked.error) return bad(res, checked.error);
    const id = uid();
    const now = Date.now();
    const d = checked.deal;
    q('INSERT INTO deals (id, user_id, deal_date, product_id, product_name, buy_price, sell_price, qty, note, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(id, user.id, d.deal_date, d.product_id, d.product_name, d.buy_price, d.sell_price, d.qty, d.note, now, now);
    return sendJson(res, 200, { deal: mapDeal(q('SELECT * FROM deals WHERE id = ?').get(id)) });
  }
  if (pathname.startsWith('/api/deals/') && method === 'PUT') {
    const id = pathname.split('/').pop();
    const d = q('SELECT * FROM deals WHERE id = ? AND user_id = ?').get(id, user.id);
    if (!d) return bad(res, '记录不存在', 404);
    const checked = validateDeal({ ...mapDeal(d), ...body });
    if (checked.error) return bad(res, checked.error);
    const x = checked.deal;
    q('UPDATE deals SET deal_date = ?, product_id = ?, product_name = ?, buy_price = ?, sell_price = ?, qty = ?, note = ?, updated_at = ? WHERE id = ? AND user_id = ?').run(x.deal_date, x.product_id, x.product_name, x.buy_price, x.sell_price, x.qty, x.note, Date.now(), id, user.id);
    return sendJson(res, 200, { deal: mapDeal(q('SELECT * FROM deals WHERE id = ?').get(id)) });
  }
  if (pathname.startsWith('/api/deals/') && method === 'DELETE') {
    const id = pathname.split('/').pop();
    q('DELETE FROM deals WHERE id = ? AND user_id = ?').run(id, user.id);
    return sendJson(res, 200, { ok: true });
  }

  // 汇总
  if (pathname === '/api/summary' && method === 'GET') {
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    let where = 'WHERE user_id = ?';
    const args = [user.id];
    if (from) { where += ' AND deal_date >= ?'; args.push(from); }
    if (to) { where += ' AND deal_date <= ?'; args.push(to); }
    const r = q('SELECT COUNT(*) AS count, COALESCE(SUM((sell_price - buy_price) * qty),0) AS profit, COALESCE(SUM(sell_price * qty),0) AS revenue, COALESCE(SUM(buy_price * qty),0) AS cost FROM deals ' + where).get(...args);
    const byProduct = q('SELECT product_id, product_name, COUNT(*) AS count, COALESCE(SUM((sell_price - buy_price) * qty),0) AS profit, COALESCE(SUM(sell_price * qty),0) AS revenue, COALESCE(SUM(buy_price * qty),0) AS cost FROM deals ' + where + ' GROUP BY product_id, product_name ORDER BY profit DESC').all(...args);
    const byDay = q('SELECT deal_date, COUNT(*) AS count, COALESCE(SUM((sell_price - buy_price) * qty),0) AS profit, COALESCE(SUM(sell_price * qty),0) AS revenue FROM deals ' + where + ' GROUP BY deal_date ORDER BY deal_date DESC LIMIT 60').all(...args);
    return sendJson(res, 200, {
      summary: { count: Number(r.count) || 0, profit: round2(r.profit || 0), revenue: round2(r.revenue || 0), cost: round2(r.cost || 0) },
      byProduct: byProduct.map((x) => ({ ...x, profit: round2(x.profit || 0), revenue: round2(x.revenue || 0), cost: round2(x.cost || 0) })),
      byDay: byDay.map((x) => ({ ...x, profit: round2(x.profit || 0), revenue: round2(x.revenue || 0) })),
    });
  }

  // 批量导入
  if (pathname === '/api/import' && method === 'POST') {
    const list = Array.isArray(body.deals) ? body.deals : [];
    if (!list.length) return bad(res, '没有可导入的记录');
    let n = 0;
    const now = Date.now();
    const ins = q('INSERT INTO deals (id, user_id, deal_date, product_id, product_name, buy_price, sell_price, qty, note, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
    for (const raw of list.slice(0, 5000)) {
      const checked = validateDeal(raw);
      if (checked.error) continue;
      const d = checked.deal;
      ins.run(uid(), user.id, d.deal_date, d.product_id, d.product_name, d.buy_price, d.sell_price, d.qty, d.note, now + n, now + n);
      n++;
    }
    return sendJson(res, 200, { imported: n });
  }

  return bad(res, '接口不存在：' + pathname, 404);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  // CORS（便于本地调试）
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-headers', 'authorization, content-type, x-access, x-access-password');
  res.setHeader('access-control-allow-methods', 'GET, POST, PUT, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    serveStatic(req, res, url.pathname);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) sendJson(res, 500, { error: '服务器内部错误：' + (err && err.message ? err.message : err) });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`✅ 卖出记录服务已启动: http://localhost:${PORT}  (DB: ${DB_PATH})`);
});
