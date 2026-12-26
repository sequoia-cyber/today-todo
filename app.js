/* =========================================================================
   Today · 今日待办 — app logic
   WorkBuddy Cloud SDK: Email OTP auth + owner-scoped todo storage
   ========================================================================= */
'use strict';

const PUBLIC_CONFIG = {
  endpoint: "https://today-todo-09750.app.workbuddy.host",
  oauthRelayBaseUrl: "https://www.workbuddy.cn/v2/as/genie-baas/oauth",
  publishableKey: "wbpk_1PRBL6H3Of3SGvbqM7sGAV_wWIa6N3A8bjlM2HzDygkkY3jyjN5kYZ5",
};

let cloud = null;

/* ----------------------------- state ----------------------------- */
let todos = [];                 // {id, title, done, created_at, completed_at}
let currentFilter = 'all';
let currentEmail = '';
const pendingDeletes = new Map();
const UNDO_MS = 4500;
const RING_CIRC = 2 * Math.PI * 33; // ≈ 207.34

/* ----------------------------- dom ----------------------------- */
const $ = (id) => document.getElementById(id);
let loginView, appView, emailForm, codeForm, emailInput, codeInput, sendBtn, verifyBtn,
    resendBtn, countdownEl, loginError, avatar, heroDate, remainingEl, completedEl,
    ringFg, ringPct, addForm, addInput, addBtn, addBar, filtersEl, pill, listEl, emptyEl,
    emptyTitle, emptySub, toastEl;

function cacheDom() {
  loginView = $('login-view'); appView = $('app-view');
  emailForm = $('email-form'); codeForm = $('code-form');
  emailInput = $('email'); codeInput = $('code');
  sendBtn = $('send-code'); verifyBtn = $('verify');
  resendBtn = $('resend'); countdownEl = $('countdown');
  loginError = $('login-error');
  avatar = $('avatar'); heroDate = $('hero-date');
  remainingEl = $('remaining'); completedEl = $('completed');
  ringFg = $('ring-fg'); ringPct = $('ring-pct');
  addForm = $('add-form'); addInput = $('new-task'); addBtn = $('add-btn'); addBar = addForm;
  filtersEl = $('filters'); pill = $('filter-pill');
  listEl = $('list'); emptyEl = $('empty'); emptyTitle = $('empty-title'); emptySub = $('empty-sub');
  toastEl = $('toast');
}

/* ----------------------------- helpers ----------------------------- */
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}
function showLoginError(msg) {
  loginError.textContent = msg || '';
  loginError.classList.toggle('show', !!msg);
}
function toast(msg, undoCb) {
  clearTimeout(toastEl._t);
  toastEl.innerHTML = '';
  const span = document.createElement('span');
  span.textContent = msg;
  toastEl.appendChild(span);
  if (undoCb) {
    const b = document.createElement('button');
    b.className = 'toast-undo';
    b.type = 'button';
    b.textContent = '撤销';
    b.addEventListener('click', () => { hideToast(); undoCb(); });
    toastEl.appendChild(b);
  }
  toastEl.classList.add('show');
  toastEl._t = setTimeout(hideToast, undoCb ? UNDO_MS : 2400);
}
function hideToast() { toastEl.classList.remove('show'); }

function animateNumber(el, to) {
  const from = parseInt(el.dataset.val || '0', 10) || 0;
  el.dataset.val = String(to);
  if (from === to) { el.textContent = to; return; }
  const dur = 480, start = performance.now();
  function step(now) {
    const t = Math.min(1, (now - start) / dur);
    const e = 1 - Math.pow(1 - t, 3);
    el.textContent = Math.round(from + (to - from) * e);
    if (t < 1) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}

/* ----------------------------- auth ----------------------------- */
let pendingOtp = null;

async function sendCode() {
  const email = emailInput.value.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    showLoginError('请输入有效的邮箱地址');
    return;
  }
  showLoginError('');
  sendBtn.disabled = true;
  sendBtn.textContent = '发送中…';
  try {
    const { data, error } = await cloud.auth.sendOtp({ email });
    if (error) {
      showLoginError(error.message || '验证码发送失败，请稍后重试');
      return;
    }
    const verificationId = data && data.verificationId;
    if (!verificationId) {
      console.error('[Today] sendOtp 返回异常:', { data, error });
      showLoginError('未获取到验证码会话，请重试');
      return;
    }
    pendingOtp = { email, verificationId, isExistingUser: !!(data && data.isExistingUser) };
    currentEmail = email;
    emailForm.classList.add('hidden');
    codeForm.classList.remove('hidden');
    codeInput.focus();
    startCountdown(60);
  } catch (err) {
    console.error('[Today] sendOtp 失败:', err);
    showLoginError('网络或系统错误，请稍后重试（详见控制台）');
  } finally {
    sendBtn.disabled = false;
    sendBtn.textContent = '获取验证码';
  }
}

async function verifyCode() {
  const code = codeInput.value.trim();
  if (!/^\d{4,8}$/.test(code)) { showLoginError('请输入收到的验证码'); return; }
  if (!pendingOtp) { showLoginError('请先获取验证码'); return; }
  if (pendingOtp.email !== emailInput.value.trim()) {
    pendingOtp = null; showLoginError('邮箱已变更，请重新获取验证码'); return;
  }
  showLoginError('');
  verifyBtn.disabled = true;
  verifyBtn.textContent = '验证中…';
  try {
    const { data, error } = await cloud.auth.verifyOtp({
      email: pendingOtp.email,
      verificationId: pendingOtp.verificationId,
      isExistingUser: pendingOtp.isExistingUser,
      token: code,
    });
    if (error) { showLoginError(error.message || '验证码有误，请重试'); return; }
    const user = data && data.user;
    if (!user) {
      console.error('[Today] verifyOtp 返回异常:', { data, error });
      showLoginError('登录成功但用户信息缺失，请重试');
      return;
    }
    pendingOtp = null;
    startApp(user);
  } catch (err) {
    console.error('[Today] verifyOtp 失败:', err);
    showLoginError('网络或系统错误，请稍后重试（详见控制台）');
  } finally {
    verifyBtn.disabled = false;
    verifyBtn.textContent = '进入';
  }
}

let countdownTimer = null;
function startCountdown(sec) {
  clearInterval(countdownTimer);
  let left = sec;
  resendBtn.disabled = true;
  countdownEl.textContent = `(${left}s)`;
  countdownTimer = setInterval(() => {
    left -= 1;
    if (left <= 0) {
      clearInterval(countdownTimer);
      resendBtn.disabled = false;
      countdownEl.textContent = '';
    } else {
      countdownEl.textContent = `(${left}s)`;
    }
  }, 1000);
}

async function logout() {
  await cloud.auth.signOut();
  resetAppState();
  showLogin();
}
function resetAppState() {
  todos = [];
  currentFilter = 'all';
  if (listEl) listEl.innerHTML = '';
  pendingOtp = null;
}

/* ----------------------------- app boot ----------------------------- */
function showLogin() {
  appView.classList.add('hidden');
  loginView.classList.remove('hidden');
  emailForm.classList.remove('hidden');
  codeForm.classList.add('hidden');
  showLoginError('');
}
function startApp(user) {
  loginView.classList.add('hidden');
  appView.classList.remove('hidden');
  const email = (user && user.email) || currentEmail;
  if (email) avatar.textContent = email.charAt(0).toUpperCase();
  renderDate();
  requestAnimationFrame(movePill);
  loadTodos().then(() => {
    renderList(true);
    renderStats();
    updateEmpty();
    addInput.focus();
  });
}

function renderDate() {
  heroDate.textContent = new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: 'long', day: 'numeric', weekday: 'long',
  }).format(new Date());
}

/* ----------------------------- data ----------------------------- */
async function loadTodos() {
  const { data, error } = await cloud.database
    .from('todos').select('*').order('created_at', { ascending: false });
  if (error) { toast('加载失败，请刷新'); todos = []; return; }
  todos = data || [];
}

async function addTodo(rawTitle) {
  const title = rawTitle.trim();
  if (!title) { shake(); return; }
  const tempId = 'tmp_' + Date.now();
  const item = {
    id: tempId, title, done: false,
    created_at: new Date().toISOString(), completed_at: null, _enter: true, _temp: true,
  };
  todos.unshift(item);
  if (currentFilter !== 'all') setFilter('all');
  renderList(false);
  renderStats();
  updateEmpty();
  addInput.value = '';
  addInput.focus();
  const { data, error } = await cloud.database.from('todos').insert({ title }).select();
  if (error) {
    todos = todos.filter((t) => t.id !== tempId);
    renderList(false); renderStats(); updateEmpty();
    toast('添加失败，请重试');
    return;
  }
  const real = data && data[0];
  if (real) {
    const i = todos.findIndex((t) => t.id === tempId);
    if (i >= 0) todos[i] = real;
  }
}

async function toggleTodo(id) {
  const item = todos.find((t) => t.id === id);
  if (!item || item._temp) return;
  const li = listEl.querySelector(`.item[data-id="${id}"]`);
  const newDone = !item.done;
  item.done = newDone;
  item.completed_at = newDone ? new Date().toISOString() : null;
  if (li) {
    li.classList.toggle('done', newDone);
    const chk = li.querySelector('.check');
    if (chk) chk.setAttribute('aria-pressed', String(newDone));
  }
  renderStats();
  const { error } = await cloud.database
    .from('todos').update({ done: newDone, completed_at: item.completed_at }).eq('id', id);
  if (error) {
    item.done = !newDone;
    item.completed_at = item.done ? new Date().toISOString() : null;
    if (li) {
      li.classList.toggle('done', item.done);
      const chk = li.querySelector('.check');
      if (chk) chk.setAttribute('aria-pressed', String(item.done));
    }
    renderStats();
    toast('更新失败，请重试');
  } else if (currentFilter !== 'all') {
    renderList(false);
    updateEmpty();
  }
}

function deleteTodo(id) {
  const li = listEl.querySelector(`.item[data-id="${id}"]`);
  const item = todos.find((t) => t.id === id);
  if (!item || item._temp) return;
  if (li) li.classList.add('leaving');
  const commitTimer = setTimeout(async () => {
    pendingDeletes.delete(id);
    const { error } = await cloud.database.from('todos').delete().eq('id', id);
    if (error) {
      todos.unshift(item);
      renderList(false); renderStats(); updateEmpty();
      toast('删除失败，已恢复');
    }
  }, UNDO_MS);
  pendingDeletes.set(id, { item, li, commitTimer });
  setTimeout(() => {
    if (pendingDeletes.has(id)) {
      todos = todos.filter((t) => t.id !== id);
      renderList(false); renderStats(); updateEmpty();
    }
  }, 320);
  toast('已删除', () => undoDelete(id));
}

function undoDelete(id) {
  const pend = pendingDeletes.get(id);
  if (!pend) return;
  clearTimeout(pend.commitTimer);
  pendingDeletes.delete(id);
  if (!todos.some((t) => t.id === id)) todos.unshift(pend.item);
  if (pend.li && pend.li.isConnected) pend.li.classList.remove('leaving');
  renderList(false); renderStats(); updateEmpty();
}

function shake() {
  addBar.classList.remove('shake');
  void addBar.offsetWidth;
  addBar.classList.add('shake');
  setTimeout(() => addBar.classList.remove('shake'), 450);
}

/* ----------------------------- render ----------------------------- */
function filteredTodos() {
  let arr = todos.slice().sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  if (currentFilter === 'active') arr = arr.filter((t) => !t.done);
  else if (currentFilter === 'done') arr = arr.filter((t) => t.done);
  return arr;
}

function renderList(animate) {
  const items = filteredTodos();
  listEl.innerHTML = items.map((t, i) => {
    const enter = (animate || t._enter) ? ' enter' : '';
    const delay = (animate) ? ` style="animation-delay:${(i * 0.045).toFixed(3)}s"` : '';
    return `<li class="item${t.done ? ' done' : ''}${enter}" data-id="${t.id}"${delay}>
      <button class="check" type="button" aria-label="标记完成" aria-pressed="${t.done}">
        <svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 5L19 6.5"/></svg>
      </button>
      <span class="item-text">${escapeHtml(t.title)}</span>
      <button class="del" type="button" aria-label="删除">
        <svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V5h4v2M6 7l1 13h10l1-13"/></svg>
      </button>
    </li>`;
  }).join('');
  items.forEach((t) => { if (t._enter) t._enter = false; });
}

function renderStats() {
  const total = todos.length;
  const done = todos.filter((t) => t.done).length;
  const remaining = total - done;
  animateNumber(remainingEl, remaining);
  completedEl.textContent = done;
  const pct = total ? done / total : 0;
  ringFg.style.strokeDashoffset = (RING_CIRC * (1 - pct)).toFixed(2);
  ringPct.textContent = Math.round(pct * 100) + '%';
}

function updateEmpty() {
  const filtered = filteredTodos();
  const total = todos.length;
  if (filtered.length > 0) { emptyEl.classList.add('hidden'); return; }
  emptyEl.classList.remove('hidden');
  if (total === 0) {
    emptyTitle.textContent = '清单是空的';
    emptySub.textContent = '在上方写下你的第一项待办，开始今天。';
  } else if (currentFilter === 'active') {
    emptyTitle.textContent = '进行中没有待办';
    emptySub.textContent = '已完成的事项已归档到「已完成」。';
  } else if (currentFilter === 'done') {
    emptyTitle.textContent = '还没有已完成';
    emptySub.textContent = '勾选任意任务，它就会来到这里。';
  } else {
    emptyTitle.textContent = '清单是空的';
    emptySub.textContent = '在上方写下你的第一项待办，开始今天。';
  }
}

function setFilter(f) {
  currentFilter = f;
  filtersEl.querySelectorAll('.filter').forEach((b) => {
    const on = b.dataset.filter === f;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });
  movePill();
}

function movePill() {
  const active = filtersEl.querySelector('.filter.active');
  if (!active) return;
  pill.style.width = active.offsetWidth + 'px';
  pill.style.transform = `translateX(${active.offsetLeft - 5}px)`;
}

/* ----------------------------- events ----------------------------- */
function bindEvents() {
  emailForm.addEventListener('submit', (e) => { e.preventDefault(); sendCode(); });
  codeForm.addEventListener('submit', (e) => { e.preventDefault(); verifyCode(); });
  resendBtn.addEventListener('click', () => { if (!resendBtn.disabled) sendCode(); });
  codeInput.addEventListener('input', () => {
    codeInput.value = codeInput.value.replace(/\D/g, '');
    if (codeInput.value.length === 6 && pendingOtp) verifyCode();
  });

  addForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!addInput.value.trim()) { shake(); return; }
    addTodo(addInput.value);
  });
  addInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); if (!addInput.value.trim()) { shake(); return; } addTodo(addInput.value); }
  });

  listEl.addEventListener('click', (e) => {
    const itemEl = e.target.closest('.item');
    if (!itemEl) return;
    const id = itemEl.dataset.id;
    if (e.target.closest('.check')) toggleTodo(id);
    else if (e.target.closest('.del')) deleteTodo(id);
  });

  filtersEl.addEventListener('click', (e) => {
    const btn = e.target.closest('.filter');
    if (!btn) return;
    const f = btn.dataset.filter;
    if (f === currentFilter) return;
    setFilter(f);
    renderList(false);
    updateEmpty();
  });

  $('logout').addEventListener('click', logout);
  window.addEventListener('resize', movePill);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(movePill);
}

/* ----------------------------- init ----------------------------- */
window.addEventListener('DOMContentLoaded', async () => {
  if (typeof WorkBuddyCloud === 'undefined') {
    showLoginError('云服务加载失败，请检查网络连接后刷新。');
    return;
  }
  cloud = WorkBuddyCloud.createWorkBuddyCloud({
    endpoint: PUBLIC_CONFIG.endpoint,
    oauthRelayBaseUrl: PUBLIC_CONFIG.oauthRelayBaseUrl,
    publishableKey: PUBLIC_CONFIG.publishableKey,
  });
  cacheDom();
  bindEvents();

  const { data: session, error } = await cloud.auth.getSession();
  if (session && session.user) {
    if (session.user.email) currentEmail = session.user.email;
    startApp(session.user);
  } else {
    showLogin();
  }

  if (cloud.auth.onAuthStateChange) {
    cloud.auth.onAuthStateChange((event) => {
      // Only bounce to login on a genuine sign-out while the app is actually open.
      // During the OTP flow (login view visible) the SDK may emit SIGNED_OUT as it
      // clears a stale session — ignore it so we don't snap back to the email page.
      if (event === 'SIGNED_OUT' && appView && !appView.classList.contains('hidden')) {
        resetAppState();
        showLogin();
      }
    });
  }
});
