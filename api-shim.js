/* 云端数据层：数据存在 GitHub 仓库的 data/store.json（不在浏览器，也不在本机）。
   读：公开读取（需 token 但只读也行，这里统一用 token）
   写：用用户的 GitHub 令牌（存在浏览器 localStorage，只在本机保存）
   GitHub API 支持跨域（Access-Control-Allow-Origin: *），浏览器可直接调用。 */
(function () {
  'use strict';
  const enc = new TextEncoder();
  const ACCESS_PW = '070510';
  const REPO = 'guodong-li-0150/sales-ledger';
  const FILE = 'data/store.json';
  const BRANCH = 'main';
  const API = 'https://api.github.com';
  const LS_TOKEN = 'sl_gh_token';
  const LOCAL_KEY = 'salesLedger.v1';

  function getToken() {
    try { return localStorage.getItem(LS_TOKEN) || ''; } catch { return ''; }
  }
  function setToken(t) { try { if (t) localStorage.setItem(LS_TOKEN, t); else localStorage.removeItem(LS_TOKEN); } catch {} }

  const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });

  function ghHeaders() {
    const h = { 'accept': 'application/vnd.github+json', 'content-type': 'application/json' };
    const t = getToken();
    if (t) h['authorization'] = 'Bearer ' + t;
    return h;
  }

  // 读取整个 store（带 sha 以便写回）
  async function loadStore() {
    const r = await fetch(`${API}/repos/${REPO}/contents/${FILE}?ref=${BRANCH}`, { headers: ghHeaders(), cache: 'no-store' });
    if (r.status === 404) return { sha: null, data: emptyStore() };
    if (r.status === 401) {
      throw new Error('令牌无效或已过期（401）——请在「品名 → 云端同步」里点「更换令牌」重新粘贴有效的 GitHub 令牌');
    }
    if (!r.ok) {
      const t = await r.text().catch(() => '');
      throw new Error('读取云端失败(' + r.status + ')' + (t ? '：' + t.slice(0, 120) : ''));
    }
    const j = await r.json();
    const b64 = (j.content || '').replace(/\n/g, '');
    const data = JSON.parse(decodeURIComponent(escape(atob(b64))));
    return { sha: j.sha, data };
  }
  async function saveStore(store, sha) {
    const body = {
      message: 'update data store ' + new Date().toISOString(),
      content: encryptB64(JSON.stringify(store)),
      branch: BRANCH,
    };
    if (sha) body.sha = sha;
    const r = await fetch(`${API}/repos/${REPO}/contents/${FILE}`, { method: 'PUT', headers: ghHeaders(), body: JSON.stringify(body), cache: 'no-store' });
    if (r.status === 401) {
      throw new Error('令牌无效或已过期（401）——请在「品名 → 云端同步」里点「更换令牌」重新粘贴有效的 GitHub 令牌');
    }
    if (!r.ok) {
      const t = await r.text().catch(() => '');
      let msg = t.slice(0, 160);
      try { msg = JSON.parse(t).message || msg; } catch {}
      throw new Error('写入云端失败(' + r.status + ')：' + msg + '（如冲突请重试）');
    }
    return (await r.json()).content.sha;
  }
  function encryptB64(s) {
    return btoa(unescape(encodeURIComponent(s)));
  }
  function emptyStore() { return { users: {}, products: [], deals: [] }; }

  // 串行化所有写操作，避免并发冲突
  let opQueue = Promise.resolve();
  function serial(fn) {
    const p = opQueue.then(fn, fn);
    opQueue = p.catch(() => {});
    return p;
  }

  function uid() { return [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join(''); }
  function round2(n) { return Math.round((Number(n) + Number.EPSILON) * 100) / 100; }
  function round3(n) { return Math.round((Number(n) + Number.EPSILON) * 1000) / 1000; }
  function b64(bytes) { return btoa(String.fromCharCode(...bytes)); }
  async function pbkdf2hex(password, saltB64, iterations = 60000) {
    const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
    const salt = Uint8Array.from(atob(saltB64), c => c.charCodeAt(0));
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, key, 256);
    return b64(new Uint8Array(bits));
  }

  // 每个请求基于最新 store 执行 mutator，并写回
  async function withStore(mutator, opts) {
    return serial(async () => {
      const { sha, data } = await loadStore();
      const user = authenticate(data, currentAuth);
      const out = await mutator(data, user, currentAuth);
      if (out && out.__noWrite) return out.response;
      const newSha = await saveStore(data, sha);
      return out && out.response ? out.response : json(200, out || { ok: true });
    }).catch((e) => json(500, { error: e && e.message ? e.message : String(e) }));
  }

  let currentAuth = '';
  function authenticate(store, token) {
    if (!token) return null;
    const s = store.sessions && store.sessions[token];
    if (!s || s.expires < Date.now()) return null;
    return store.users[s.userId] || null;
  }

  async function handle(url, options) {
    const method = (options && options.method) || 'GET';
    const headers = (options && options.headers) || {};
    currentAuth = (headers['authorization'] || headers['Authorization'] || '').replace(/^Bearer\s+/i, '');
    const body = options && options.body ? JSON.parse(options.body) : {};
    const path = url.pathname;
    const q = url.searchParams;

    // 访问密码
    if (path === '/api/access') {
      return json(body.password === ACCESS_PW ? 200 : 403, body.password === ACCESS_PW ? { ok: true } : { error: '访问密码不对' });
    }
    const access = (headers['x-access'] || '').trim();
    if (access !== ACCESS_PW) return json(403, { error: '需要访问密码' });

    if (!getToken()) return json(401, { error: '需要 GitHub 令牌（云端存储）：请在设置页填写' });

    // 注册
    if (path === '/api/register' && method === 'POST') {
      return withStore(async (store) => {
        const nick = String(body.nick || '').trim().slice(0, 32);
        const pwd = String(body.password || '');
        if (nick.length < 2) return { __noWrite: true, response: json(400, { error: '昵称至少 2 个字符' }) };
        if (pwd.length < 4) return { __noWrite: true, response: json(400, { error: '密码至少 4 位' }) };
        if (Object.values(store.users).some(u => u.nick === nick)) return { __noWrite: true, response: json(409, { error: '这个昵称已被注册，换一个吧' }) };
        const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
        const hash = await pbkdf2hex(pwd, salt);
        const id = uid();
        store.users[id] = { id, nick, salt, hash, created: Date.now() };
        const t = issueToken(store, id);
        return { user: { id, nick }, token: t };
      });
    }
    // 登录
    if (path === '/api/login' && method === 'POST') {
      return withStore(async (store) => {
        const u = Object.values(store.users).find(x => x.nick === String(body.nick || '').trim());
        if (!u) return { __noWrite: true, response: json(401, { error: '昵称或密码不对' }) };
        const h2 = await pbkdf2hex(String(body.password || ''), u.salt);
        if (h2 !== u.hash) return { __noWrite: true, response: json(401, { error: '昵称或密码不对' }) };
        const t = issueToken(store, u.id);
        return { user: { id: u.id, nick: u.nick }, token: t };
      });
    }
    // 需要登录的接口
    if (path === '/api/me' && method === 'GET') {
      return withStore(async (store, user) => {
        if (!user) return { __noWrite: true, response: json(401, { error: '未登录或登录已过期' }) };
        return { __noWrite: true, response: json(200, { user: { id: user.id, nick: user.nick } }) };
      });
    }
    if (path === '/api/logout' && method === 'POST') {
      return withStore(async (store) => { delete store.sessions[currentAuth]; return null; });
    }
    if (path === '/api/products' && method === 'GET') {
      return withStore(async (store, user) => {
        if (!user) return { __noWrite: true, response: json(401, { error: '未登录或登录已过期' }) };
        const products = (store.products || []).filter(p => p.user_id === user.id).map(stripProduct);
        return { __noWrite: true, response: json(200, { products }) };
      });
    }
    if (path === '/api/deals' && method === 'GET') {
      return withStore(async (store, user) => {
        if (!user) return { __noWrite: true, response: json(401, { error: '未登录或登录已过期' }) };
        let list = (store.deals || []).filter(d => d.user_id === user.id);
        const from = q.get('from'), to = q.get('to'), kw = q.get('q'), pid = q.get('productId');
        if (from) list = list.filter(d => d.deal_date >= from);
        if (to) list = list.filter(d => d.deal_date <= to);
        if (pid) list = list.filter(d => d.product_id === pid);
        if (kw) list = list.filter(d => (d.product_name || '').includes(kw) || (d.note || '').includes(kw));
        list.sort((a, b) => (b.deal_date + b.created).localeCompare(a.deal_date + a.created));
        const limit = Math.min(Number(q.get('limit') || 500), 2000);
        const offset = Math.max(Number(q.get('offset') || 0), 0);
        return { __noWrite: true, response: json(200, { deals: list.slice(offset, offset + limit).map(stripDeal) }) };
      });
    }
    if (path === '/api/summary' && method === 'GET') {
      return withStore(async (store, user) => {
        if (!user) return { __noWrite: true, response: json(401, { error: '未登录或登录已过期' }) };
        const from = q.get('from'), to = q.get('to');
        let list = (store.deals || []).filter(d => d.user_id === user.id);
        if (from) list = list.filter(d => d.deal_date >= from);
        if (to) list = list.filter(d => d.deal_date <= to);
        const sum = list.reduce((a, d) => { const p = (d.sell_price - d.buy_price) * d.qty; a.profit += p; a.revenue += d.sell_price * d.qty; a.cost += d.buy_price * d.qty; return a; }, { profit: 0, revenue: 0, cost: 0 });
        const byP = {}, byD = {};
        list.forEach(d => {
          const kp = d.product_id + '|' + d.product_name;
          (byP[kp] ||= { product_id: d.product_id, product_name: d.product_name, count: 0, profit: 0, revenue: 0, cost: 0 });
          byP[kp].count++; byP[kp].profit += (d.sell_price - d.buy_price) * d.qty; byP[kp].revenue += d.sell_price * d.qty; byP[kp].cost += d.buy_price * d.qty;
          (byD[d.deal_date] ||= { deal_date: d.deal_date, count: 0, profit: 0, revenue: 0 });
          byD[d.deal_date].count++; byD[d.deal_date].profit += (d.sell_price - d.buy_price) * d.qty; byD[d.deal_date].revenue += d.sell_price * d.qty;
        });
        return { __noWrite: true, response: json(200, { summary: { count: list.length, profit: round2(sum.profit), revenue: round2(sum.revenue), cost: round2(sum.cost) }, byProduct: Object.values(byP).map(x => ({ ...x, profit: round2(x.profit), revenue: round2(x.revenue), cost: round2(x.cost) })), byDay: Object.values(byD).sort((a, b) => b.deal_date.localeCompare(a.deal_date)).slice(0, 60) }) };
      });
    }

    // 写操作
    if (path === '/api/products' && method === 'POST') {
      return withStore(async (store, user) => {
        if (!user) return { __noWrite: true, response: json(401, { error: '未登录或登录已过期' }) };
        const name = String(body.name || '').trim().slice(0, 40);
        if (!name) return { __noWrite: true, response: json(400, { error: '品名不能为空' }) };
        if ((store.products || []).filter(p => p.user_id === user.id).length >= 200) return { __noWrite: true, response: json(400, { error: '品名最多 200 个' }) };
        const p = { id: uid(), user_id: user.id, name, unit: body.unit || null, note: body.note || null, sort: 0, created: Date.now() };
        (store.products ||= []).push(p);
        return { product: stripProduct(p) };
      });
    }
    if (path.startsWith('/api/products/') && method === 'PUT') {
      return withStore(async (store, user) => {
        if (!user) return { __noWrite: true, response: json(401, { error: '未登录或登录已过期' }) };
        const id = decodeURIComponent(path.split('/').pop());
        const p = (store.products || []).find(x => x.id === id && x.user_id === user.id);
        if (!p) return { __noWrite: true, response: json(404, { error: '品名不存在' }) };
        if (body.name !== undefined) { const n = String(body.name).trim().slice(0, 40); if (!n) return { __noWrite: true, response: json(400, { error: '品名不能为空' }) }; p.name = n; }
        if (body.unit !== undefined) p.unit = body.unit;
        if (body.note !== undefined) p.note = body.note;
        return { product: stripProduct(p) };
      });
    }
    if (path.startsWith('/api/products/') && method === 'DELETE') {
      return withStore(async (store, user) => {
        if (!user) return { __noWrite: true, response: json(401, { error: '未登录或登录已过期' }) };
        const id = decodeURIComponent(path.split('/').pop());
        store.products = (store.products || []).filter(p => !(p.id === id && p.user_id === user.id));
        return null;
      });
    }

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

    if (path === '/api/deals' && method === 'POST') {
      return withStore(async (store, user) => {
        if (!user) return { __noWrite: true, response: json(401, { error: '未登录或登录已过期' }) };
        const checked = validate(body); if (checked.error) return { __noWrite: true, response: json(400, { error: checked.error }) };
        const now = Date.now();
        const d = { id: uid(), user_id: user.id, ...checked.deal, created: now, updated: now };
        (store.deals ||= []).push(d);
        return { deal: stripDeal(d) };
      });
    }
    if (path.startsWith('/api/deals/') && method === 'PUT') {
      return withStore(async (store, user) => {
        if (!user) return { __noWrite: true, response: json(401, { error: '未登录或登录已过期' }) };
        const id = decodeURIComponent(path.split('/').pop());
        const i = (store.deals || []).findIndex(d => d.id === id && d.user_id === user.id);
        if (i < 0) return { __noWrite: true, response: json(404, { error: '记录不存在' }) };
        const merged = { ...store.deals[i], ...body };
        const checked = validate(merged); if (checked.error) return { __noWrite: true, response: json(400, { error: checked.error }) };
        store.deals[i] = { ...store.deals[i], ...checked.deal, updated: Date.now() };
        return { deal: stripDeal(store.deals[i]) };
      });
    }
    if (path.startsWith('/api/deals/') && method === 'DELETE') {
      return withStore(async (store, user) => {
        if (!user) return { __noWrite: true, response: json(401, { error: '未登录或登录已过期' }) };
        const id = decodeURIComponent(path.split('/').pop());
        store.deals = (store.deals || []).filter(d => !(d.id === id && d.user_id === user.id));
        return null;
      });
    }
    if (path === '/api/import' && method === 'POST') {
      return withStore(async (store, user) => {
        if (!user) return { __noWrite: true, response: json(401, { error: '未登录或登录已过期' }) };
        const list = Array.isArray(body.deals) ? body.deals : [];
        if (!list.length) return { __noWrite: true, response: json(400, { error: '没有可导入的记录' }) };
        let n = 0;
        for (const raw of list.slice(0, 5000)) {
          const checked = validate(raw); if (checked.error) continue;
          (store.deals ||= []).push({ id: uid(), user_id: user.id, ...checked.deal, created: Date.now() + n, updated: Date.now() + n });
          n++;
        }
        return { imported: n };
      });
    }
    return json(404, { error: '接口不存在：' + path });
  }

  function issueToken(store, userId) {
    const t = uid() + uid();
    (store.sessions ||= {})[t] = { userId, expires: Date.now() + 90 * 864e5 };
    return t;
  }
  function stripProduct(p) { return { id: p.id, name: p.name, unit: p.unit, note: p.note, sort: p.sort, created: p.created }; }
  function stripDeal(d) { const { user_id, ...r } = d; return { ...r, profit: round2((d.sell_price - d.buy_price) * d.qty) }; }

  // 拦截 fetch('/api/...')
  const orig = window.fetch.bind(window);
  window.fetch = function (input, options) {
    const urlStr = typeof input === 'string' ? input : (input && input.url) || '';
    let u;
    try { u = new URL(urlStr, location.origin); } catch { return orig(input, options); }
    if (u.pathname.startsWith('/api/')) {
      return handle(u, options || {}).catch(err => json(500, { error: '云存储错误：' + (err && err.message ? err.message : err) }));
    }
    return orig(input, options);
  };
})();
