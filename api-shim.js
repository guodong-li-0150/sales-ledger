/* 静态版数据层：用浏览器本地存储（localStorage）+ 简单 PBKDF2 口令哈希，模拟原来的 /api 接口。
   数据只存在本设备的浏览器里；换设备/清缓存会丢失，可随时「导出 CSV」备份。 */
(function () {
  'use strict';
  const enc = new TextEncoder();
  const STORE = 'salesLedger.v1';
  const ACCESS_PW = 'mairuzhang2026';

  function load() {
    try { return JSON.parse(localStorage.getItem(STORE)) || { users: {}, sessions: {}, products: [], deals: [] }; }
    catch { return { users: {}, sessions: {}, products: [], deals: [] }; }
  }
  function save(db) { try { localStorage.setItem(STORE, JSON.stringify(db)); } catch {} }
  function uid() { return [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join(''); }
  async function pbkdf2(password, saltB64, iterations = 60000) {
    const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
    const salt = Uint8Array.from(atob(saltB64), c => c.charCodeAt(0));
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, key, 256);
    return btoa(String.fromCharCode(...new Uint8Array(bits)));
  }
  function round2(n) { return Math.round((Number(n) + Number.EPSILON) * 100) / 100; }
  function round3(n) { return Math.round((Number(n) + Number.EPSILON) * 1000) / 1000; }

  const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });

  let token = null; // 当前会话（内存+localStorage），由 app.js 通过 Authorization 传入

  async function handle(url, options) {
    const method = (options && options.method) || 'GET';
    const headers = (options && options.headers) || {};
    const auth = (headers['authorization'] || headers['Authorization'] || '').replace(/^Bearer\s+/i, '');
    const body = options && options.body ? JSON.parse(options.body) : {};
    const db = load();
    const path = url.pathname;
    const q = url.searchParams;

    async function userByToken() {
      const s = db.sessions[auth];
      if (!s || s.expires < Date.now()) return null;
      return db.users[s.userId] ? { ...db.users[s.userId], id: s.userId } : null;
    }
    function issueToken(userId) {
      const t = uid() + uid();
      db.sessions[t] = { userId, expires: Date.now() + 30 * 864e5 };
      return t;
    }

    // 必填的访问密码（与线上服务器版一致）
    const access = (headers['x-access'] || '').trim();
    if (path === '/api/access') {
      return json(body.password === ACCESS_PW ? 200 : 403, body.password === ACCESS_PW ? { ok: true } : { error: '访问密码不对' });
    }
    if (access !== ACCESS_PW) return json(403, { error: '需要访问密码' });

    if (path === '/api/register' && method === 'POST') {
      const nick = String(body.nick || '').trim().slice(0, 32);
      const pwd = String(body.password || '');
      if (nick.length < 2) return json(400, { error: '昵称至少 2 个字符' });
      if (pwd.length < 4) return json(400, { error: '密码至少 4 位' });
      if (Object.values(db.users).some(u => u.nick === nick)) return json(409, { error: '这个昵称已被注册，换一个吧' });
      const salt = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
      const hash = await pbkdf2(pwd, salt);
      const id = uid();
      db.users[id] = { id, nick, salt, hash, created: Date.now() };
      const t = issueToken(id);
      save(db);
      return json(200, { user: { id, nick }, token: t });
    }
    if (path === '/api/login' && method === 'POST') {
      const user = Object.values(db.users).find(u => u.nick === String(body.nick || '').trim());
      if (!user) return json(401, { error: '昵称或密码不对' });
      const h = await pbkdf2(String(body.password || ''), user.salt);
      if (h !== user.hash) return json(401, { error: '昵称或密码不对' });
      const t = issueToken(user.id); save(db);
      return json(200, { user: { id: user.id, nick: user.nick }, token: t });
    }
    const me = await userByToken();
    if (!me) return json(401, { error: '未登录或登录已过期' });
    if (path === '/api/me') return json(200, { user: { id: me.id, nick: me.nick } });
    if (path === '/api/logout') { delete db.sessions[auth]; save(db); return json(200, { ok: true }); }

    // 产品
    if (path === '/api/products' && method === 'GET') {
      return json(200, { products: db.products.filter(p => p.user_id === me.id) });
    }
    if (path === '/api/products' && method === 'POST') {
      const name = String(body.name || '').trim().slice(0, 40);
      if (!name) return json(400, { error: '品名不能为空' });
      if (db.products.filter(p => p.user_id === me.id).length >= 200) return json(400, { error: '品名最多 200 个' });
      const p = { id: uid(), user_id: me.id, name, unit: body.unit || null, note: body.note || null, sort: body.sort ?? 0, created: Date.now() };
      db.products.push(p); save(db);
      return json(200, { product: strip(p) });
    }
    if (path.startsWith('/api/products/') && method === 'PUT') {
      const id = decodeURIComponent(path.split('/').pop());
      const p = db.products.find(x => x.id === id && x.user_id === me.id);
      if (!p) return json(404, { error: '品名不存在' });
      if (body.name !== undefined) { const n = String(body.name).trim().slice(0, 40); if (!n) return json(400, { error: '品名不能为空' }); p.name = n; }
      if (body.unit !== undefined) p.unit = body.unit;
      if (body.note !== undefined) p.note = body.note;
      if (body.sort !== undefined) p.sort = body.sort;
      save(db);
      return json(200, { product: strip(p) });
    }
    if (path.startsWith('/api/products/') && method === 'DELETE') {
      const id = decodeURIComponent(path.split('/').pop());
      db.products = db.products.filter(p => !(p.id === id && p.user_id === me.id));
      save(db);
      return json(200, { ok: true });
    }

    // 记录
    function mapDealFor(d) { return { ...d, profit: round2((d.sell_price - d.buy_price) * d.qty) }; }
    function strip(p) { return { id: p.id, name: p.name, unit: p.unit, note: p.note, sort: p.sort, created: p.created }; }
    function stripDeal(d) { const { user_id, ...rest } = mapDealFor(d); return rest; }

    function validate(b) {
      const date = String(b.deal_date || '').match(/^\d{4}-\d{2}-\d{2}$/) ? b.deal_date : new Date().toISOString().slice(0, 10);
      const pn = String(b.product_name || '').trim().slice(0, 40);
      if (!pn) return { error: '请选择或填写产品' };
      const buy = Number(b.buy_price), sell = Number(b.sell_price);
      if (!Number.isFinite(buy) || buy < 0) return { error: '进货价要是不小于 0 的数字' };
      if (!Number.isFinite(sell) || sell < 0) return { error: '卖出价要是不小于 0 的数字' };
      const qty = Number(b.qty === undefined || b.qty === '' ? 1 : b.qty);
      if (!Number.isFinite(qty) || qty <= 0) return { error: '数量要大于 0' };
      return { deal: { deal_date: date, product_id: b.product_id || 'custom', product_name: pn, buy_price: round2(buy), sell_price: round2(sell), qty: round3(qty), note: b.note || null } };
    }

    if (path === '/api/deals' && method === 'GET') {
      let list = db.deals.filter(d => d.user_id === me.id);
      const from = q.get('from'), to = q.get('to'), kw = q.get('q'), pid = q.get('productId');
      if (from) list = list.filter(d => d.deal_date >= from);
      if (to) list = list.filter(d => d.deal_date <= to);
      if (pid) list = list.filter(d => d.product_id === pid);
      if (kw) list = list.filter(d => (d.product_name || '').includes(kw) || (d.note || '').includes(kw));
      list.sort((a, b) => (b.deal_date + b.created).localeCompare(a.deal_date + a.created));
      const limit = Math.min(Number(q.get('limit') || 500), 2000);
      const offset = Math.max(Number(q.get('offset') || 0), 0);
      return json(200, { deals: list.slice(offset, offset + limit).map(stripDeal) });
    }
    if (path === '/api/deals' && method === 'POST') {
      const checked = validate(body); if (checked.error) return json(400, { error: checked.error });
      const now = Date.now();
      const d = { id: uid(), user_id: me.id, ...checked.deal, created: now, updated: now };
      db.deals.push(d); save(db);
      return json(200, { deal: stripDeal(d) });
    }
    if (path.startsWith('/api/deals/') && method === 'PUT') {
      const id = decodeURIComponent(path.split('/').pop());
      const i = db.deals.findIndex(d => d.id === id && d.user_id === me.id);
      if (i < 0) return json(404, { error: '记录不存在' });
      const merged = { ...db.deals[i], ...body };
      const checked = validate(merged); if (checked.error) return json(400, { error: checked.error });
      db.deals[i] = { ...db.deals[i], ...checked.deal, updated: Date.now() };
      save(db);
      return json(200, { deal: stripDeal(db.deals[i]) });
    }
    if (path.startsWith('/api/deals/') && method === 'DELETE') {
      const id = decodeURIComponent(path.split('/').pop());
      db.deals = db.deals.filter(d => !(d.id === id && d.user_id === me.id));
      save(db);
      return json(200, { ok: true });
    }
    if (path === '/api/summary' && method === 'GET') {
      const from = q.get('from'), to = q.get('to');
      let list = db.deals.filter(d => d.user_id === me.id);
      if (from) list = list.filter(d => d.deal_date >= from);
      if (to) list = list.filter(d => d.deal_date <= to);
      const sum = list.reduce((a, d) => { const p = (d.sell_price - d.buy_price) * d.qty; a.profit += p; a.revenue += d.sell_price * d.qty; a.cost += d.buy_price * d.qty; return a; }, { profit: 0, revenue: 0, cost: 0 });
      const byP = {}, byD = {};
      list.forEach(d => {
        (byP[d.product_id + '|' + d.product_name] ||= { product_id: d.product_id, product_name: d.product_name, count: 0, profit: 0, revenue: 0, cost: 0 });
        byP[d.product_id + '|' + d.product_name].count++; byP[d.product_id + '|' + d.product_name].profit += (d.sell_price - d.buy_price) * d.qty; byP[d.product_id + '|' + d.product_name].revenue += d.sell_price * d.qty; byP[d.product_id + '|' + d.product_name].cost += d.buy_price * d.qty;
        (byD[d.deal_date] ||= { deal_date: d.deal_date, count: 0, profit: 0, revenue: 0 });
        byD[d.deal_date].count++; byD[d.deal_date].profit += (d.sell_price - d.buy_price) * d.qty; byD[d.deal_date].revenue += d.sell_price * d.qty;
      });
      return json(200, {
        summary: { count: list.length, profit: round2(sum.profit), revenue: round2(sum.revenue), cost: round2(sum.cost) },
        byProduct: Object.values(byP).map(x => ({ ...x, profit: round2(x.profit), revenue: round2(x.revenue), cost: round2(x.cost) })),
        byDay: Object.values(byD).sort((a, b) => b.deal_date.localeCompare(a.deal_date)).slice(0, 60),
      });
    }
    if (path === '/api/import' && method === 'POST') {
      const list = Array.isArray(body.deals) ? body.deals : [];
      if (!list.length) return json(400, { error: '没有可导入的记录' });
      let n = 0;
      for (const raw of list.slice(0, 5000)) {
        const checked = validate(raw); if (checked.error) continue;
        db.deals.push({ id: uid(), user_id: me.id, ...checked.deal, created: Date.now() + n, updated: Date.now() + n });
        n++;
      }
      save(db);
      return json(200, { imported: n });
    }
    return json(404, { error: '接口不存在：' + path });
  }

  // 拦截 fetch('/api/...')，全部走本地存储
  const orig = window.fetch;
  window.fetch = function (input, options) {
    const urlStr = typeof input === 'string' ? input : (input && input.url) || '';
    if (urlStr.startsWith('/api/') || urlStr.includes('/api/')) {
      let u;
      try { u = new URL(urlStr, location.origin); } catch { return orig(input, options); }
      if (u.pathname.startsWith('/api/')) {
        return handle(u, options).catch(err => json(500, { error: '本地存储错误：' + (err && err.message ? err.message : err) }));
      }
    }
    return orig(input, options);
  };
})();
