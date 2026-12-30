/* 卖出记录 · 个人独立记账 前端（原生 JS，无构建） */
(function () {
  'use strict';

  // ---------- 基础工具 ----------
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtMoney = (n) => {
    const v = Number(n) || 0;
    return (v < 0 ? '-' : '') + '¥' + Math.abs(v).toFixed(2);
  };
  const fmtQty = (n) => {
    const v = Number(n) || 0;
    return Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000);
  };
  const todayStr = () => {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  };
  const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

  // ---------- 存储 ----------
  const LS = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  };
  // 云端同步令牌（GitHub token，仅存本机 localStorage）
  function getCloudToken() { try { return localStorage.getItem('sl_gh_token') || ''; } catch { return ''; } }
  function setCloudToken(t) { try { if (t) localStorage.setItem('sl_gh_token', t); else localStorage.removeItem('sl_gh_token'); } catch {} }

  const state = {
    access: LS.get('sl_access', null),
    token: LS.get('sl_token', null),
    user: LS.get('sl_user', null),
    products: LS.get('sl_products', []),
    deals: LS.get('sl_deals', []),
    tab: 'home',
    filter: { q: '', from: '', to: '' },
    editingProduct: null,
    productsCache: null,
  };

  function saveCache() {
    LS.set('sl_products', state.products);
    LS.set('sl_deals', state.deals);
    LS.set('sl_user', state.user);
    LS.set('sl_token', state.token);
  }

  // ---------- API ----------
  let apiWait = Promise.resolve();
  function api(method, path, body) {
    // 串行化，避免并发覆盖；离线时抛错由调用方处理
    const run = async () => {
      const headers = { 'content-type': 'application/json' };
      if (state.access) headers['x-access'] = state.access;
      if (state.token) headers.authorization = 'Bearer ' + state.token;
      const res = await fetch('/api' + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      let data = null;
      try { data = await res.json(); } catch {}
      if (res.status === 401) {
        state.token = null; state.user = null; LS.set('sl_token', null); LS.set('sl_user', null);
        renderAuth();
        throw new Error('登录已过期，请重新登录');
      }
      if (!res.ok) throw new Error((data && data.error) || ('请求失败（' + res.status + '）'));
      return data;
    };
    const p = apiWait.then(run, run);
    apiWait = p.catch(() => {});
    return p;
  }

  const online = () => navigator.onLine !== false;

  // ---------- 提示 ----------
  function toast(msg) {
    let el = $('#toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'toast';
      el.className = 'toast';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove('show'), 2200);
  }

  // ---------- 登录/注册 ----------
  function renderAuth() {
    const app = $('#app');
    app.innerHTML = `
    <div class="auth-wrap">
      <div class="auth-card card">
        <div class="logo">
          <svg viewBox="0 0 64 64"><rect width="64" height="64" rx="15" fill="#0071e3"/><rect x="15" y="19" width="34" height="28" rx="6" fill="#fff"/><path d="M15 27h34" stroke="#0071e3" stroke-width="3"/><path d="M23 36l5 4 5-7 5 6 4-5" fill="none" stroke="#0071e3" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>
          <span>卖出记录</span>
        </div>
        <p class="auth-sub">你自己的账本，手机、电脑都能记</p>
        <div class="tabs" id="authTabs">
          <button data-tab="login" class="${state.authTab !== 'register' ? 'on' : ''}">登录</button>
          <button data-tab="register" class="${state.authTab === 'register' ? 'on' : ''}">注册</button>
        </div>
        <div class="msg" id="authMsg"></div>
        <form id="authForm" autocomplete="on">
          <div class="field">
            <label for="nick">昵称</label>
            <input class="input" id="nick" name="username" autocomplete="username" placeholder="2~32 个字符，用作登录名" required>
          </div>
          <div class="field">
            <label for="pwd">密码</label>
            <input class="input" id="pwd" name="password" type="password" autocomplete="current-password" placeholder="至少 4 位" required>
          </div>
          <div class="field hidden" id="pwd2Wrap">
            <label for="pwd2">确认密码</label>
            <input class="input" id="pwd2" type="password" autocomplete="new-password" placeholder="再输一遍">
          </div>
          <div class="field" id="cloudTokenWrap">
            <label for="ghToken">云端同步令牌（GitHub）<span style="color:var(--sub);font-weight:400"> · 只存本机，仅首次需要</span></label>
            <input class="input" id="ghToken" type="password" autocomplete="off" placeholder="ghp_ 或 github_pat_ 开头的令牌，数据存云端">
            <div class="hint" id="ghTokenHint"></div>
            <div style="display:flex;gap:8px;align-items:center;margin-top:4px">
              <button type="button" class="btn ghost sm" id="btnTestToken">检测令牌</button>
              <span class="hint" id="tokenTestMsg"></span>
            </div>
          </div>
          <button class="btn block" id="authSubmit" type="submit">登录</button>
        </form>
        <p class="auth-foot">数据保存在你的账号下，每人各记各的，互不可见 · <a href="./?token=1">令牌过期？更换令牌</a></p>
      </div>
    </div>`;
    const tabs = $('#authTabs');
    state.authTab = state.authTab || 'login';
    updateAuthTab();
    tabs.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-tab]');
      if (!b) return;
      state.authTab = b.dataset.tab;
      updateAuthTab();
    });
    $('#authForm').addEventListener('submit', onAuthSubmit);
    const bt = $('#btnTestToken');
    if (bt) bt.addEventListener('click', testCloudToken);
    // 云端令牌状态
    const tok = getCloudToken();
    const wrap = $('#cloudTokenWrap');
    const hint = $('#ghTokenHint');
    // 令牌输入框始终显示（方便更换）；如已保存则提示已连接
    if (wrap) wrap.classList.remove('hidden');
    if (hint) {
      if (tok) {
        const tail = tok.length > 8 ? tok.slice(-4) : '';
        hint.textContent = '已保存令牌（尾号 ' + tail + '）· 如需更换请粘贴新令牌（留空则沿用已保存的）';
      } else {
        hint.textContent = '数据存到云端（GitHub 仓库），换手机也能看到';
      }
    }
  }
  function updateAuthTab() {
    const isReg = state.authTab === 'register';
    $$('#authTabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === state.authTab));
    $('#pwd2Wrap').classList.toggle('hidden', !isReg);
    $('#authSubmit').textContent = isReg ? '注册并进入' : '登录';
    $('#authMsg').className = 'msg';
    $('#pwd').setAttribute('autocomplete', isReg ? 'new-password' : 'current-password');
  }
  async function onAuthSubmit(e) {
    e.preventDefault();
    const nick = $('#nick').value.trim();
    const pwd = $('#pwd').value;
    const msg = $('#authMsg');
    const isReg = state.authTab === 'register';
    if (nick.length < 2) return showAuthMsg('昵称至少 2 个字符', 'err');
    if (pwd.length < 4) return showAuthMsg('密码至少 4 位', 'err');
    if (isReg && pwd !== $('#pwd2').value) return showAuthMsg('两次输入的密码不一样', 'err');
    const ghTok = ($('#ghToken') && $('#ghToken').value || '').trim();
    if (!getCloudToken() && !ghTok) return showAuthMsg('请先填写云端同步令牌（GitHub token），数据才能保存到云端', 'err');
    if (ghTok) setCloudToken(ghTok);
    $('#authSubmit').disabled = true;
    try {
      const data = await api('POST', isReg ? '/register' : '/login', { nick, password: pwd });
      state.token = data.token;
      state.user = data.user;
      LS.set('sl_token', data.token);
      LS.set('sl_user', data.user);
      state.deals = []; state.products = [];
      await loadAll();
      renderApp();
      toast(isReg ? '注册成功，开始记账吧' : '欢迎回来');
    } catch (err) {
      const m = String(err && err.message || '');
      const isTokenErr = /401|令牌无效|Bad credentials/i.test(m);
      if (isTokenErr) {
        const wrap = $('#cloudTokenWrap'); if (wrap) wrap.classList.remove('hidden');
        const hint = $('#ghTokenHint'); if (hint) hint.textContent = '令牌无效或已过期，请重新粘贴有效的 GitHub 令牌后重试';
        const f = $('#ghToken'); if (f) { f.value = ''; try { f.focus(); } catch {} }
      }
      showAuthMsg(m || '网络错误，请重试', 'err');
    } finally {
      const btn = $('#authSubmit');
      if (btn) btn.disabled = false;
    }
  }
  async function testCloudToken() {
    const msg = $('#tokenTestMsg');
    const t = (($('#ghToken') && $('#ghToken').value || '').trim()) || getCloudToken();
    if (msg) { msg.textContent = '检测中…'; msg.style.color = 'var(--sub)'; }
    if (!t) { if (msg) { msg.textContent = '请先粘贴令牌'; msg.style.color = 'var(--bad)'; } return; }
    try {
      const r = await fetch('https://api.github.com/repos/guodong-li-0150/sales-ledger/contents/data/store.json?ref=main', {
        headers: { authorization: 'Bearer ' + t, accept: 'application/vnd.github+json' },
      });
      if (r.ok) {
        if (msg) { msg.textContent = '✓ 令牌有效，可读写云端'; msg.style.color = 'var(--good)'; }
        if ($('#ghToken') && $('#ghToken').value.trim()) { setCloudToken(t); }
      } else if (r.status === 401) {
        if (msg) { msg.textContent = '✗ 令牌无效（401）'; msg.style.color = 'var(--bad)'; }
      } else if (r.status === 404) {
        if (msg) { msg.textContent = '令牌有效但看不到该仓库（权限不足）'; msg.style.color = 'var(--bad)'; }
      } else {
        if (msg) { msg.textContent = '✗ 检测失败（' + r.status + '）'; msg.style.color = 'var(--bad)'; }
      }
    } catch (e) {
      if (msg) { msg.textContent = '网络错误：' + (e.message || ''); msg.style.color = 'var(--bad)'; }
    }
  }
  function showAuthMsg(text, cls) {
    const el = $('#authMsg');
    if (!el) return;
    el.textContent = text;
    el.className = 'msg ' + (cls || '');
  }

  // ---------- 加载数据 ----------
  async function loadAll() {
    const [pr, dr] = await Promise.all([api('GET', '/products'), api('GET', '/deals?limit=2000')]);
    state.products = pr.products || [];
    state.deals = dr.deals || [];
    saveCache();
  }
  async function refreshData() {
    if (!state.token) return;
    try {
      await loadAll();
    } catch (err) {
      if (state.token) toast('离线中，显示的是上次的数据');
    }
  }

  // ---------- 主界面 ----------
  function renderApp() {
    const app = $('#app');
    const nick = esc((state.user && state.user.nick) || '');
    app.innerHTML = `
    <header class="top">
      <div class="top-row">
        <div class="logo">
          <svg viewBox="0 0 64 64"><rect width="64" height="64" rx="15" fill="#0071e3"/><rect x="15" y="19" width="34" height="28" rx="6" fill="#fff"/><path d="M15 27h34" stroke="#0071e3" stroke-width="3"/><path d="M23 36l5 4 5-7 5 6 4-5" fill="none" stroke="#0071e3" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>
          <span>卖出记录</span>
        </div>
        <div class="spacer"></div>
        <span class="chip ${online() ? 'on' : 'off'}" id="netChip"><span class="dot"></span><span id="netText">${online() ? '在线' : '离线'}</span></span>
        <span class="chip"><span class="usern">${nick}</span></span>
        <button class="btn ghost sm" id="btnLogout">退出</button>
      </div>
    </header>
    <div class="save-tip"><div class="save-tip-inner">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 11-3-6.7"/><path d="M21 4v5h-5"/></svg>
      <span>记录保存在云端 · 页面每天 0 点刷新</span>
    </div></div>
    <div class="wrap">
      <section id="tab-home" class="tabpane"></section>
      <section id="tab-deals" class="tabpane hidden"></section>
      <section id="tab-products" class="tabpane hidden"></section>
      <section id="tab-calc" class="tabpane hidden"></section>
    </div>
    <nav class="bottom"><div class="inner">
      <button data-tab="home" class="${state.tab === 'home' ? 'on' : ''}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/></svg><span>记一笔</span></button>
      <button data-tab="deals" class="${state.tab === 'deals' ? 'on' : ''}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h16M4 18h10"/></svg><span>明细</span></button>
      <button data-tab="products" class="${state.tab === 'products' ? 'on' : ''}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8l9-5 9 5-9 5z"/><path d="M3 8v8l9 5 9-5V8"/></svg><span>品名</span></button>
      <button data-tab="calc" class="${state.tab === 'calc' ? 'on' : ''}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="3" width="16" height="18" rx="3"/><path d="M8 7h8M8 11h.01M12 11h.01M16 11h.01M8 15h.01M12 15h.01M16 15h.01M8 19h8"/></svg><span>计算</span></button>
    </div></nav>`;
    $('#btnLogout').addEventListener('click', doLogout);
    $$('nav.bottom button').forEach((b) => b.addEventListener('click', () => { state.tab = b.dataset.tab; switchTab(); }));
    switchTab();
    renderHome();
    renderDeals();
    renderProducts();
    renderCalc();
    updateNet();
  }
  function switchTab() {
    $$('.tabpane').forEach((el) => el.classList.toggle('hidden', el.id !== 'tab-' + state.tab));
    $$('nav.bottom button').forEach((b) => b.classList.toggle('on', b.dataset.tab === state.tab));
  }
  function updateNet() {
    const chip = $('#netChip');
    if (!chip) return;
    chip.className = 'chip ' + (online() ? 'on' : 'off');
    const t = $('#netText'); if (t) t.textContent = online() ? '在线' : '离线';
  }
  async function doLogout() {
    try { await api('POST', '/logout'); } catch {}
    state.token = null; state.user = null; state.deals = []; state.products = [];
    try { localStorage.removeItem('sl_token'); localStorage.removeItem('sl_user'); localStorage.removeItem('sl_deals'); localStorage.removeItem('sl_products'); } catch {}
    // 云端令牌保留（下次登录免重输）
    renderAuth();
  }

  // ---------- 记一笔（首页） ----------
  function renderHome() {
    const el = $('#tab-home');
    if (!el) return;
    const deals = state.deals;
    const t = todayStr();
    const todayDeals = deals.filter((d) => d.deal_date === t);
    const totalProfit = deals.reduce((s, d) => s + d.profit, 0);
    const todayProfit = todayDeals.reduce((s, d) => s + d.profit, 0);
    const month = t.slice(0, 7);
    const monthProfit = deals.filter((d) => d.deal_date.startsWith(month)).reduce((s, d) => s + d.profit, 0);
    const totalRev = deals.reduce((s, d) => s + d.sell_price * d.qty, 0);

    const prodOptions = state.products.map((p) => `<option value="${esc(p.name)}" data-id="${esc(p.id)}">${esc(p.name)}${p.unit ? '（' + esc(p.unit) + '）' : ''}</option>`).join('');

    el.innerHTML = `
      <div class="section-title" style="margin-top:14px">汇总</div>
      <div class="grid2">
        <div class="card stat big clickable" id="cardTotalProfit" role="button" tabindex="0" title="点击查看每一笔订单">
          <div class="k">总净利润 <span class="go"> › </span></div>
          <div class="v ${totalProfit >= 0 ? 'good' : 'bad'}" id="homeTotalProfit">${fmtMoney(totalProfit)}</div>
          <div class="s">共 ${deals.length} 笔 · 销售额 ${fmtMoney(totalRev)} · 点击查看明细</div>
        </div>
        <div class="card stat big clickable" id="cardTodayProfit" role="button" tabindex="0" title="点击查看今天的订单">
          <div class="k">今天（${t}） <span class="go"> › </span></div>
          <div class="v ${todayProfit >= 0 ? 'good' : 'bad'}">${fmtMoney(todayProfit)}</div>
          <div class="s">${todayDeals.length} 笔 · 本月 ${fmtMoney(monthProfit)} · 点击查看今天明细</div>
        </div>
      </div>

      <div class="section-title">记一笔 <span class="spacer"></span><span class="hint" id="offlineHint"></span></div>
      <div class="form">
        <div class="h">卖出记录 <span class="tag">自动算利润</span></div>
        <form id="dealForm" autocomplete="off">
          <div class="form-grid">
            <div class="field"><label for="fProduct">产品名称 <span class="lbl-hint">（可手动输入）</span></label>
              <input class="input" id="fProduct" list="productList" placeholder="输入或选择产品名称" maxlength="40" required>
              <datalist id="productList">${prodOptions}</datalist>
            </div>
            <div class="field"><label for="fDate">日期</label><input class="input" id="fDate" type="date" value="${todayStr()}"></div>
            <div class="field"><label for="fQty">数量</label><input class="input" id="fQty" type="number" min="0" step="any" value="1" inputmode="decimal"></div>
            <div class="field"><label for="fBuy">进货价（单价）</label><input class="input" id="fBuy" type="number" min="0" step="0.01" inputmode="decimal" placeholder="0.00" required></div>
            <div class="field"><label for="fSell">卖出价（单价）</label><input class="input" id="fSell" type="number" min="0" step="0.01" inputmode="decimal" placeholder="0.00" required></div>
            <div class="field full"><label for="fNote">备注（可选）</label><input class="input" id="fNote" maxlength="200" placeholder="比如：老客户、现金"></div>
          </div>
          <div class="profit-hint">
            <span>这一笔净利润：</span><span class="pv" id="profitPreview">¥0.00</span>
            <span class="hint" id="profitDetail">公式：（卖出价 − 进货价）× 数量</span>
          </div>
          <div class="form-actions">
            <button type="button" class="btn ghost" id="btnResetDeal">清空</button>
            <button type="submit" class="btn" id="btnSaveDeal">保存记录</button>
          </div>
        </form>
      </div>

      <div class="section-title">最近记录 <span class="spacer"></span><button class="btn ghost sm" id="goDeals">全部 ›</button></div>
      <div class="deal-list" id="recentDeals"></div>
    `;

    // 产品名可自由输入
    ['#fBuy', '#fSell', '#fQty'].forEach((s) => $(s).addEventListener('input', updateProfitPreview));
    updateProfitPreview();
    $('#dealForm').addEventListener('submit', onSaveDeal);
    $('#btnResetDeal').addEventListener('click', () => { $('#dealForm').reset(); $('#fDate').value = todayStr(); $('#fQty').value = '1'; updateProfitPreview(); });
    $('#goDeals').addEventListener('click', () => { state.tab = 'deals'; switchTab(); });

    // 最近 6 条
    const recent = deals.slice(0, 6);
    $('#recentDeals').innerHTML = recent.length ? recent.map(dealRowHtml).join('') : '<div class="empty">还没有记录，记下第一笔吧</div>';
    bindDealOps($('#recentDeals'));

    // 点汇总卡片 -> 看每一笔订单（明细页）
    const openDeals = () => { state.filter = { q: '', from: '', to: '' }; state.tab = 'deals'; switchTab(); renderDeals(); };
    const ct = $('#cardTotalProfit');
    if (ct) { ct.addEventListener('click', openDeals); ct.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDeals(); } }); }
    const cd = $('#cardTodayProfit');
    if (cd) { cd.addEventListener('click', () => { state.filter = { q: '', from: todayStr(), to: todayStr() }; state.tab = 'deals'; switchTab(); renderDeals(); }); cd.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); cd.click(); } }); }

    {
      const hint = $('#offlineHint');
      if (hint) hint.textContent = online() ? '' : '当前离线：可查看历史，联网后再保存新记录';
    }
    if (state.products.length === 0) {
      // 首次使用引导
      // （不强制弹窗，提示即可）
    }
  }

  function updateProfitPreview() {
    const buy = Number($('#fBuy').value), sell = Number($('#fSell').value), qty = Number($('#fQty').value || 1);
    const pv = $('#profitPreview');
    if (!pv) return;
    const ok = $('#fBuy').value !== '' && $('#fSell').value !== '' && Number.isFinite(buy) && Number.isFinite(sell) && Number.isFinite(qty) && qty > 0;
    const profit = ok ? (sell - buy) * qty : 0;
    pv.textContent = fmtMoney(profit);
    pv.className = 'pv ' + (profit >= 0 ? 'good' : 'bad');
  }

  async function onSaveDeal(e) {
    e.preventDefault();
    const product_name = String($('#fProduct').value || '').trim();
    if (!product_name) return toast('请填写产品名称');
    const matched = state.products.find((p) => p.name === product_name);
    const product_id = matched ? matched.id : 'custom';
    const body = {
      deal_date: $('#fDate').value || todayStr(),
      product_id,
      product_name,
      buy_price: Number($('#fBuy').value),
      sell_price: Number($('#fSell').value),
      qty: Number($('#fQty').value || 1),
      note: $('#fNote').value.trim() || null,
    };
    if (!Number.isFinite(body.buy_price) || body.buy_price < 0) return toast('进货价不对');
    if (!Number.isFinite(body.sell_price) || body.sell_price < 0) return toast('卖出价不对');
    if (!Number.isFinite(body.qty) || body.qty <= 0) return toast('数量要大于 0');
    const btn = $('#btnSaveDeal');
    btn.disabled = true;
    try {
      const data = await api('POST', '/deals', body);
      state.deals.unshift(data.deal);
      state.deals.sort((a, b) => (b.deal_date + String(b.created_at)).localeCompare(a.deal_date + String(a.created_at)));
      saveCache();
      toast('已保存，净利润 ' + fmtMoney(data.deal.profit));
      renderHome();
      renderDeals();
    } catch (err) {
      toast(err.message || '保存失败');
    } finally {
      btn.disabled = false;
    }
  }

  // ---------- 明细 ----------
  function dealRowHtml(d) {
    return `<div class="deal" data-id="${esc(d.id)}">
      <div class="d">${esc(d.deal_date.slice(5))}<br><span style="font-size:11px">${esc(d.deal_date.slice(0, 4))}</span></div>
      <div class="main">
        <div class="name">${esc(d.product_name)}${Number(d.qty) !== 1 ? ' <span style="font-weight:400;color:var(--sub)">×' + fmtQty(d.qty) + '</span>' : ''}</div>
        <div class="meta">进 ${fmtMoney(d.buy_price)} · 卖 ${fmtMoney(d.sell_price)}${d.note ? ' · ' + esc(d.note) : ''}</div>
      </div>
      <div class="right">
        <div class="profit ${d.profit >= 0 ? 'good' : 'bad'}">${fmtMoney(d.profit)}</div>
        <div class="ops"><button data-op="edit">编辑</button><button data-op="del" class="del">删除</button></div>
      </div>
    </div>`;
  }
  function bindDealOps(root) {
    if (!root) return;
    root.querySelectorAll('.deal').forEach((row) => {
      const id = row.dataset.id;
      row.querySelectorAll('button[data-op]').forEach((b) => {
        b.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (b.dataset.op === 'edit') openEditDeal(id);
          if (b.dataset.op === 'del') deleteDeal(id);
        });
      });
    });
  }
  function renderDeals() {
    const el = $('#tab-deals');
    if (!el) return;
    const f = state.filter;
    const q = f.q.trim().toLowerCase();
    let list = state.deals.slice();
    if (q) list = list.filter((d) => (d.product_name || '').toLowerCase().includes(q) || (d.note || '').toLowerCase().includes(q));
    if (f.from) list = list.filter((d) => d.deal_date >= f.from);
    if (f.to) list = list.filter((d) => d.deal_date <= f.to);
    const profit = list.reduce((s, d) => s + d.profit, 0);
    const rev = list.reduce((s, d) => s + d.sell_price * d.qty, 0);
    el.innerHTML = `
      <div class="section-title" style="margin-top:14px">筛选</div>
      <div class="card" style="padding:12px">
        <div class="searchbar">
          <input class="input" id="fq" placeholder="搜产品名 / 备注" value="${esc(f.q)}">
          <div class="date-range">从<input class="input" id="ffrom" type="date" value="${esc(f.from)}" style="width:auto;min-width:0"> 到<input class="input" id="fto" type="date" value="${esc(f.to)}" style="width:auto;min-width:0"></div>
          <button class="btn ghost sm" id="btnClearFilter">清除</button>
        </div>
        <div class="grid3" style="margin-top:4px">
          <div class="stat"><div class="k">笔数</div><div class="v">${list.length}</div></div>
          <div class="stat"><div class="k">销售额</div><div class="v">${fmtMoney(rev)}</div></div>
          <div class="stat"><div class="k">净利润</div><div class="v ${profit >= 0 ? 'good' : 'bad'}">${fmtMoney(profit)}</div></div>
        </div>
      </div>
      <div class="section-title">记录 <span class="spacer"></span><button class="btn ghost sm" id="btnExport">导出 CSV</button></div>
      <div class="deal-list" id="dealList">${list.length ? list.map(dealRowHtml).join('') : '<div class="empty">没有符合条件的记录</div>'}</div>
    `;
    const upd = () => {
      state.filter.q = $('#fq').value;
      state.filter.from = $('#ffrom').value;
      state.filter.to = $('#fto').value;
      renderDeals();
    };
    let timer;
    $('#fq').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(upd, 250); });
    $('#ffrom').addEventListener('change', upd);
    $('#fto').addEventListener('change', upd);
    $('#btnClearFilter').addEventListener('click', () => { state.filter = { q: '', from: '', to: '' }; renderDeals(); });
    $('#btnExport').addEventListener('click', () => exportCsv(list));
    bindDealOps($('#dealList'));
  }
  function exportCsv(list) {
    const rows = [['日期', '产品', '进货价', '卖出价', '数量', '净利润', '备注']];
    list.forEach((d) => rows.push([d.deal_date, d.product_name, d.buy_price, d.sell_price, d.qty, d.profit, d.note || '']));
    const csv = '\ufeff' + rows.map((r) => r.map((c) => '"' + String(c == null ? '' : c).replace(/"/g, '""') + '"').join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = '卖出记录_' + todayStr() + '.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  async function deleteDeal(id) {
    const d = state.deals.find((x) => x.id === id);
    if (!d) return;
    if (!confirm('删除这笔记录？\n' + d.deal_date + ' · ' + d.product_name + ' · ' + fmtMoney(d.profit))) return;
    try {
      await api('DELETE', '/deals/' + encodeURIComponent(id));
      state.deals = state.deals.filter((x) => x.id !== id);
      saveCache();
      toast('已删除');
      renderApp();
    } catch (err) { toast(err.message || '删除失败'); }
  }

  function openEditDeal(id) {
    const d = state.deals.find((x) => x.id === id);
    if (!d) return;
    openModal(`
      <h3>编辑记录</h3>
      <div class="field"><label>产品</label><input class="input" id="mName" value="${esc(d.product_name)}" maxlength="40"></div>
      <div class="grid2">
        <div class="field"><label>日期</label><input class="input" id="mDate" type="date" value="${esc(d.deal_date)}"></div>
        <div class="field"><label>数量</label><input class="input" id="mQty" type="number" min="0" step="any" value="${fmtQty(d.qty)}" inputmode="decimal"></div>
        <div class="field"><label>进货价</label><input class="input" id="mBuy" type="number" min="0" step="0.01" value="${d.buy_price}" inputmode="decimal"></div>
        <div class="field"><label>卖出价</label><input class="input" id="mSell" type="number" min="0" step="0.01" value="${d.sell_price}" inputmode="decimal"></div>
      </div>
      <div class="field"><label>备注</label><input class="input" id="mNote" value="${esc(d.note || '')}" maxlength="200"></div>
      <div class="form-actions">
        <button class="btn ghost" id="mCancel">取消</button>
        <button class="btn" id="mSave">保存</button>
      </div>`, (modal) => {
      $('#mCancel', modal).addEventListener('click', closeModal);
      $('#mSave', modal).addEventListener('click', async () => {
        const body = {
          deal_date: $('#mDate', modal).value || d.deal_date,
          product_name: $('#mName', modal).value.trim() || d.product_name,
          product_id: d.product_id,
          buy_price: Number($('#mBuy', modal).value),
          sell_price: Number($('#mSell', modal).value),
          qty: Number($('#mQty', modal).value || 1),
          note: $('#mNote', modal).value.trim() || null,
        };
        try {
          const data = await api('PUT', '/deals/' + encodeURIComponent(id), body);
          const i = state.deals.findIndex((x) => x.id === id);
          if (i >= 0) state.deals[i] = data.deal;
          state.deals.sort((a, b) => (b.deal_date + String(b.created_at)).localeCompare(a.deal_date + String(a.created_at)));
          saveCache();
          closeModal();
          toast('已更新');
          renderApp();
        } catch (err) { toast(err.message || '保存失败'); }
      });
    });
  }

  // ---------- 品名管理 ----------
  function renderProducts() {
    const el = $('#tab-products');
    if (!el) return;
    el.innerHTML = `
      <div class="section-title" style="margin-top:14px">我的产品 <span class="spacer"></span><span class="hint">${state.products.length} 个</span></div>
      <div class="card" style="padding:12px 16px">
        <form id="prodForm" style="display:flex;gap:8px;flex-wrap:wrap">
          <input class="input" id="pNewName" placeholder="新增产品名" maxlength="40" style="flex:1;min-width:120px">
          <input class="input" id="pNewUnit" placeholder="单位（可空，如 个/斤）" maxlength="10" style="width:130px">
          <button class="btn sm" type="submit">添加</button>
        </form>
      </div>
      <div class="section-title">产品列表 <span class="spacer"></span><button class="btn ghost sm" id="btnProdExport">导出</button></div>
      <div class="card" style="padding:8px 16px" id="prodList"></div>
      <div class="section-title">数据</div>
      <div class="card" style="padding:12px 16px;display:flex;gap:8px;flex-wrap:wrap;align-items:center">
        <button class="btn ghost sm" id="btnProdImport">导入记录 CSV</button>
        <button class="btn ghost sm" id="btnRefresh">刷新数据</button>
        <span class="hint" style="align-self:center">离线时显示上次数据</span>
      </div>
      <div class="section-title">云端同步</div>
      <div class="card" style="padding:14px 16px">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <span class="hint" id="tokenState">—</span>
          <span class="spacer"></span>
          <button class="btn ghost sm" id="btnChangeToken">更换令牌</button>
        </div>
        <div class="hint" style="margin-top:6px">数据存在 GitHub 仓库（云端），换设备登录同一账号即可看到；令牌只存本机。</div>
      </div>
    `;
    renderProductList();
    $('#prodForm').addEventListener('submit', onAddProduct);
    $('#btnProdImport').addEventListener('click', importCsv);
    $('#btnRefresh').addEventListener('click', async () => { await refreshData(); renderApp(); toast('已刷新'); });
    const ts = $('#tokenState');
    if (ts) ts.textContent = getCloudToken() ? '已连接云端 ✓' : '尚未设置令牌（无法读写云端）';
    const bt = $('#btnChangeToken');
    if (bt) bt.addEventListener('click', () => {
      const v = prompt('粘贴新的 GitHub 令牌（留空则清除）', '');
      if (v === null) return;
      setCloudToken(v.trim());
      toast(v.trim() ? '已保存新令牌' : '已清除令牌');
      renderProducts();
    });
  }
  function renderProductList() {
    const box = $('#prodList');
    if (!box) return;
    if (!state.products.length) { box.innerHTML = '<div class="empty">还没有产品，上面添加一个吧</div>'; return; }
    box.innerHTML = state.products.map((p, i) => `
      <div class="prod-row" data-id="${esc(p.id)}">
        <div class="pd-name">${esc(p.name)} ${p.unit ? '<span class="pd-note">（' + esc(p.unit) + '）</span>' : ''}</div>
        <button class="btn ghost sm" data-op="ren">改名</button>
        <button class="btn ghost sm" data-op="del" style="color:var(--bad)">删除</button>
      </div>`).join('');
    box.querySelectorAll('.prod-row').forEach((row) => {
      const id = row.dataset.id;
      row.querySelector('[data-op="ren"]').addEventListener('click', () => renameProduct(id));
      row.querySelector('[data-op="del"]').addEventListener('click', () => delProduct(id));
    });
  }
  async function onAddProduct(e) {
    e.preventDefault();
    const name = $('#pNewName').value.trim();
    if (!name) return toast('请填写产品名');
    if (state.products.some((p) => p.name === name)) return toast('已有同名产品');
    try {
      const data = await api('POST', '/products', { name, unit: $('#pNewUnit').value.trim() || null });
      state.products.push(data.product);
      saveCache();
      renderProducts();
      renderHome();
      toast('已添加');
    } catch (err) { toast(err.message || '添加失败'); }
  }
  function renameProduct(id) {
    const p = state.products.find((x) => x.id === id);
    if (!p) return;
    openModal(`
      <h3>修改产品</h3>
      <div class="field"><label>名称</label><input class="input" id="prName" value="${esc(p.name)}" maxlength="40"></div>
      <div class="field"><label>单位</label><input class="input" id="prUnit" value="${esc(p.unit || '')}" maxlength="10"></div>
      <div class="form-actions"><button class="btn ghost" id="prCancel">取消</button><button class="btn" id="prSave">保存</button></div>`, (modal) => {
      $('#prCancel', modal).addEventListener('click', closeModal);
      $('#prSave', modal).addEventListener('click', async () => {
        const name = $('#prName', modal).value.trim();
        if (!name) return toast('名称不能为空');
        try {
          const data = await api('PUT', '/products/' + encodeURIComponent(id), { name, unit: $('#prUnit', modal).value.trim() || null });
          const i = state.products.findIndex((x) => x.id === id);
          if (i >= 0) state.products[i] = data.product;
          saveCache(); closeModal(); renderProducts(); renderHome(); toast('已保存');
        } catch (err) { toast(err.message || '保存失败'); }
      });
    });
  }
  async function delProduct(id) {
    const p = state.products.find((x) => x.id === id);
    if (!p) return;
    if (!confirm('删除产品「' + p.name + '」？\n（已有记录会保留，只是以后不能在下拉里选到它）')) return;
    try {
      await api('DELETE', '/products/' + encodeURIComponent(id));
      state.products = state.products.filter((x) => x.id !== id);
      saveCache(); renderProducts(); renderHome(); toast('已删除');
    } catch (err) { toast(err.message || '删除失败'); }
  }

  // ---------- 导入 CSV ----------
  function importCsv() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.csv,text/csv';
    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      if (!file) return;
      const text = await file.text();
      const rows = parseCsv(text);
      if (rows.length < 2) return toast('CSV 内容为空');
      const header = rows[0].map((h) => h.replace(/^\ufeff/, '').trim());
      const idx = (name) => header.findIndex((h) => h.includes(name));
      const iDate = idx('日期'), iProd = idx('产品'), iBuy = idx('进货'), iSell = idx('卖出'), iQty = idx('数量'), iNote = idx('备注');
      if (iDate < 0 || iProd < 0 || iBuy < 0 || iSell < 0) return toast('CSV 表头要包含：日期、产品、进货价、卖出价');
      const deals = [];
      for (let r = 1; r < rows.length; r++) {
        const row = rows[r];
        if (!row || !row[iDate]) continue;
        deals.push({
          deal_date: row[iDate].trim(),
          product_name: (row[iProd] || '').trim(),
          buy_price: Number(row[iBuy]),
          sell_price: Number(row[iSell]),
          qty: iQty >= 0 ? Number(row[iQty] || 1) : 1,
          note: iNote >= 0 ? (row[iNote] || '').trim() || null : null,
          product_id: 'import',
        });
      }
      if (!deals.length) return toast('没读到有效记录');
      try {
        const data = await api('POST', '/import', { deals });
        await loadAll();
        renderApp();
        toast('已导入 ' + data.imported + ' 条记录');
      } catch (err) { toast(err.message || '导入失败'); }
    });
    input.click();
  }
  function parseCsv(text) {
    const rows = [];
    let row = [], cur = '', inQ = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQ) {
        if (ch === '"') {
          if (text[i + 1] === '"') { cur += '"'; i++; } else inQ = false;
        } else cur += ch;
      } else if (ch === '"') inQ = true;
      else if (ch === ',') { row.push(cur); cur = ''; }
      else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
      else if (ch === '\r') { /* skip */ }
      else cur += ch;
    }
    if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
    return rows;
  }

  // ---------- 计算器 ----------
  const calc = { expr: '', last: 0 };
  function renderCalc() {
    const el = $('#tab-calc');
    if (!el) return;
    el.innerHTML = `
      <div class="section-title" style="margin-top:14px">计算器 <span class="spacer"></span><span class="hint">支持 + − × ÷ 和括号</span></div>
      <div class="calc">
        <div class="calc-screen">
          <div class="calc-expr" id="calcExpr">0</div>
          <div class="calc-res" id="calcRes"></div>
        </div>
        <div class="calc-keys" id="calcKeys">
          <button data-k="C" class="fun">C</button>
          <button data-k="⌫" class="fun">⌫</button>
          <button data-k="(">（</button>
          <button data-k=")">）</button>
          <button data-k="÷" class="op">÷</button>
          <button data-k="7">7</button><button data-k="8">8</button><button data-k="9">9</button>
          <button data-k="×" class="op">×</button>
          <button data-k="4">4</button><button data-k="5">5</button><button data-k="6">6</button>
          <button data-k="−" class="op">−</button>
          <button data-k="1">1</button><button data-k="2">2</button><button data-k="3">3</button>
          <button data-k="+" class="op">+</button>
          <button data-k="0" class="zero">0</button>
          <button data-k="." class="dot">.</button>
          <button data-k="=" class="eq">=</button>
        </div>
      </div>
    `;
    const exprEl = $('#calcExpr'), resEl = $('#calcRes');
    const show = () => {
      exprEl.textContent = calc.expr || '0';
      exprEl.className = 'calc-expr' + (calc.expr.length > 12 ? ' small' : '');
      resEl.textContent = calc.last ? '上次结果 ' + calc.last : '';
    };
    const press = (k) => {
      if (k === 'C') { calc.expr = ''; calc.last = 0; show(); return; }
      if (k === '⌫') { calc.expr = calc.expr.slice(0, -1); show(); return; }
      if (k === '=') {
        const v = safeEval(calc.expr);
        if (v !== null) { calc.last = v; calc.expr = String(v); }
        show(); return;
      }
      calc.expr += k; show();
    };
    $('#calcKeys').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-k]');
      if (!b) return;
      press(b.dataset.k);
    });
    show();
  }
  function safeEval(expr) {
    if (!expr) return 0;
    let s = expr.replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-');
    if (!/^[0-9+\-*/().%\s]*$/.test(s)) return null;
    try {
      // 只允许数字和运算符的简单运算
      const fn = new Function('"use strict"; return (' + s + ')');
      const v = fn();
      if (typeof v !== 'number' || !isFinite(v)) return null;
      const rounded = Math.round((v + Number.EPSILON) * 1e10) / 1e10;
      return rounded;
    } catch { return null; }
  }

  // ---------- Modal ----------
  function openModal(html, onMount) {
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = '<div class="modal">' + html + '</div>';
    back.addEventListener('click', (e) => { if (e.target === back) closeModal(); });
    document.body.appendChild(back);
    if (onMount) onMount(back);
    document.addEventListener('keydown', escClose);
  }
  function closeModal() {
    const back = $('.modal-back');
    if (back) back.remove();
    document.removeEventListener('keydown', escClose);
  }
  function escClose(e) { if (e.key === 'Escape') closeModal(); }

  // ---------- 访问密码 ----------
  function renderGate() {
    const app = $('#app');
    app.innerHTML = `
    <div class="auth-wrap">
      <div class="auth-card card">
        <div class="logo">
          <svg viewBox="0 0 64 64"><rect width="64" height="64" rx="15" fill="#0071e3"/><rect x="18" y="28" width="28" height="22" rx="5" fill="#fff"/><path d="M24 28v-5a8 8 0 0116 0v5" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round"/><circle cx="32" cy="39" r="3" fill="#0071e3"/></svg>
          <span>卖出记录</span>
        </div>
        <p class="auth-sub">请输入访问密码后进入</p>
        <div class="msg" id="gateMsg"></div>
        <form id="gateForm" autocomplete="off">
          <div class="field">
            <label for="gatePwd">访问密码</label>
            <input class="input" id="gatePwd" type="password" placeholder="输入访问密码" required autofocus>
          </div>
          <button class="btn block" id="gateSubmit" type="submit">进入</button>
        </form>
        <p class="auth-foot">进入后各自注册自己的账号，各记各的账 · <a href="./?token=1">更换令牌</a></p>
      </div>
    </div>`;
    $('#gateForm').addEventListener('submit', onGateSubmit);
  }
  async function onGateSubmit(e) {
    e.preventDefault();
    const pwd = $('#gatePwd').value;
    const msg = $('#gateMsg');
    if (!pwd) return;
    $('#gateSubmit').disabled = true;
    try {
      const res = await fetch('/api/access', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: pwd }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // 可能是旧缓存里的旧密码校验逻辑：提示强制刷新
        throw new Error((data.error || '访问密码不对') + '（如果刚改过密码，请强制刷新页面 Ctrl+F5 / 清除缓存后重试）');
      }
      state.access = pwd;
      LS.set('sl_access', pwd);
      if (state.token) {
        state.deals = LS.get('sl_deals', []);
        state.products = LS.get('sl_products', []);
        renderApp();
        try { await loadAll(); renderApp(); } catch (err) {}
      } else {
        renderAuth();
      }
    } catch (err) {
      msg.textContent = err.message || '访问密码不对';
      msg.className = 'msg err';
      const b = $('#gateSubmit'); if (b) b.disabled = false;
    }
  }

  // ---------- 自动版本检测：改了功能/密码后刷新同一网址就能拿到最新 ----------
  async function checkVersion() {
    try {
      const res = await fetch('./version.json?t=' + Date.now(), { cache: 'no-store' });
      if (!res.ok) return;
      const v = (await res.json()).version;
      const seen = localStorage.getItem('sl_version');
      if (v && v !== seen) {
        localStorage.setItem('sl_version', v);
        if ('serviceWorker' in navigator) {
          try {
            const regs = await navigator.serviceWorker.getRegistrations();
            await Promise.all(regs.map((r) => r.update()));
          } catch {}
        }
        const authSh = 'api-shim.js?v=' + v;
        if (!document.querySelector('script[src*="api-shim.js?v=' + v + '"]')) {
          location.reload(); // 让浏览器重新拉取带新版本号的脚本
        }
      }
    } catch {}
  }

  // ---------- 每天 0 点自动刷新（到点后页面重载，数据已保存在本地不会丢） ----------
  function scheduleMidnightRefresh() {
    const now = new Date();
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 5, 0); // 次日 00:00:05
    const delay = Math.max(1000, next.getTime() - now.getTime());
    setTimeout(() => {
      // 只有页面可见时才刷新，避免后台反复加载
      if (document.visibilityState === 'visible') location.reload();
      else setTimeout(scheduleMidnightRefresh, 60 * 1000);
    }, delay);
  }

  // ---------- 快捷改令牌页（?token=1，无需先登录） ----------
  function renderQuickTokenPage() {
    const app = $('#app');
    const cur = getCloudToken();
    app.innerHTML = `
    <div class="auth-wrap">
      <div class="auth-card card">
        <div class="logo">
          <svg viewBox="0 0 64 64"><rect width="64" height="64" rx="15" fill="#0071e3"/><rect x="18" y="28" width="28" height="22" rx="5" fill="#fff"/><path d="M24 28v-5a8 8 0 0116 0v5" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round"/><circle cx="32" cy="39" r="3" fill="#0071e3"/></svg>
          <span>卖出记录</span>
        </div>
        <p class="auth-sub">设置云端同步令牌（GitHub）</p>
        <div class="field">
          <label for="qtToken">粘贴新的 GitHub 令牌（ghp_ 或 github_pat_ 开头）</label>
          <input class="input" id="qtToken" type="password" autocomplete="off" placeholder="粘贴令牌，这里不会显示">
        </div>
        <div class="hint" id="qtHint" style="margin:-6px 0 12px">${
          cur ? '当前已保存令牌（尾号 ' + (cur.length > 4 ? cur.slice(-4) : '') + '）' : '尚未保存令牌'
        }</div>
        <div class="msg" id="qtMsg"></div>
        <div style="display:flex;gap:10px;flex-wrap:wrap">
          <button class="btn" id="qtTest" type="button" style="flex:1">检测令牌</button>
          <button class="btn ghost" id="qtSave" type="button" style="flex:1">保存并返回</button>
        </div>
        <button class="btn ghost block" id="qtClear" type="button" style="margin-top:10px">清除已保存令牌</button>
        <p class="auth-foot">令牌只保存在这台设备上；数据存在 GitHub 仓库（云端）</p>
        <p class="auth-foot"><a href="./">返回记账页</a></p>
      </div>
    </div>`;
    const msg = $('#qtMsg');
    const show = (text, cls) => { msg.textContent = text; msg.className = 'msg ' + (cls || ''); };
    const getT = () => ($('#qtToken').value || '').trim() || getCloudToken();
    async function checkToken(t) {
      const r = await fetch('https://api.github.com/repos/guodong-li-0150/sales-ledger/contents/data/store.json?ref=main', {
        headers: { authorization: 'Bearer ' + t, accept: 'application/vnd.github+json' },
      });
      if (r.ok) return { ok: true };
      if (r.status === 401) return { ok: false, why: '令牌无效（401）' };
      if (r.status === 404) return { ok: false, why: '令牌有效但无权访问该仓库' };
      return { ok: false, why: '检测失败（' + r.status + '）' };
    }
    $('#qtTest').addEventListener('click', async () => {
      const t = getT();
      if (!t) return show('请先粘贴令牌', 'err');
      show('检测中…', '');
      try {
        const res = await checkToken(t);
        if (res.ok) show('✓ 令牌有效，可以读写云端', 'ok');
        else show('✗ ' + res.why, 'err');
      } catch (e) { show('网络错误：' + (e && e.message ? e.message : ''), 'err'); }
    });
    $('#qtSave').addEventListener('click', async () => {
      const t = ($('#qtToken').value || '').trim();
      if (!t) return show('请先粘贴新令牌，或点“清除已保存令牌”', 'err');
      show('检测中…', '');
      try {
        const res = await checkToken(t);
        if (!res.ok) return show('✗ ' + res.why + '，未保存', 'err');
        setCloudToken(t);
        show('✓ 已保存，正在返回…', 'ok');
        setTimeout(() => { location.href = './'; }, 600);
      } catch (e) { show('网络错误：' + (e && e.message ? e.message : ''), 'err'); }
    });
    $('#qtClear').addEventListener('click', () => {
      setCloudToken('');
      $('#qtHint').textContent = '已清除令牌';
      $('#qtToken').value = '';
      show('已清除，请粘贴新令牌', 'ok');
    });
  }

  // ---------- 启动 ----------
  async function boot() {
    scheduleMidnightRefresh();
    checkVersion();
    window.addEventListener('online', () => { updateNet(); if (state.token) refreshData().then(() => toast('已恢复在线')); });
    window.addEventListener('offline', updateNet);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkVersion(); });
    setInterval(checkVersion, 5 * 60 * 1000);
    if ('serviceWorker' in navigator) {
      try { navigator.serviceWorker.register('./sw.js'); } catch {}
    }
    // 直接打开「改令牌」入口：网址加 ?token=1（不需要先登录）
    try {
      const qs = new URLSearchParams(location.search);
      if (qs.get('token') === '1') { renderQuickTokenPage(); return; }
    } catch {}
    if (!state.access) { renderGate(); return; }
    if (state.token) {
      state.deals = LS.get('sl_deals', []);
      state.products = LS.get('sl_products', []);
      renderApp();
      // 后台刷新，失败就用缓存
      try { await loadAll(); renderApp(); } catch (err) {
        // 401 时渲染已切到登录
      }
    } else {
      renderAuth();
    }
  }
  boot();
})();
