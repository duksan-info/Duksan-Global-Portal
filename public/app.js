const cards = [...document.querySelectorAll('[data-service]')];
const search = document.querySelector('#service-search');
const authLoading = document.querySelector('#auth-loading');
const authGate = document.querySelector('#auth-gate');
const portalContent = document.querySelector('#portal-content');
const headerNav = document.querySelector('#header-nav');
const headerUser = document.querySelector('#header-user');
const headerCaption = document.querySelector('#header-caption');
const userPill = document.querySelector('#user-pill');
const dbEnvBadge = document.querySelector('#db-env-badge');
const loginDbBanner = document.querySelector('#login-db-banner');
const welcomeText = document.querySelector('#welcome-text');
const loginForm = document.querySelector('#login-form');
const loginUserId = document.querySelector('#login-user-id');
const loginPassword = document.querySelector('#login-password');
const loginError = document.querySelector('#login-error');
const loginSubmit = document.querySelector('#login-submit');
const logoutBtn = document.querySelector('#logout-btn');
const refreshPermBtn = document.querySelector('#refresh-perm-btn');

function filterServices() {
  const query = search.value.trim().toLocaleLowerCase();
  let count = 0;
  for (const card of cards) {
    card.hidden = !card.dataset.keywords.toLocaleLowerCase().includes(query);
    if (!card.hidden) count++;
  }
  document.querySelector('#result-count').textContent = `${query ? '검색 결과' : '전체 서비스'} ${count}`;
  document.querySelector('#empty').hidden = count !== 0;
}

function updateDbIndicator(dbName, isDevDb) {
  if (isDevDb && dbName) {
    dbEnvBadge.textContent = `개발 DB · ${dbName}`;
    dbEnvBadge.hidden = false;
    loginDbBanner.textContent = `테스트 DB 연결 중 (${dbName}) — ERP 계정으로 로그인하세요.`;
    loginDbBanner.hidden = false;
  } else {
    dbEnvBadge.hidden = true;
    loginDbBanner.hidden = true;
  }
}

function applyAuthorizedServices(services = {}) {
  let allowedCount = 0;
  for (const card of cards) {
    const key = card.dataset.service;
    const defaultLabel = card.dataset.label || '서비스 접속';
    const link = card.querySelector('.launch');
    const dest = card.querySelector('.destination');
    const badge = card.querySelector('[data-access-badge]');
    const mapBadge = document.querySelector(`[data-map-status="${key}"]`);
    const svc = services[key] || { allowed: false, url: null };

    if (!svc.allowed) {
      card.classList.add('is-locked');
      link.removeAttribute('href');
      link.setAttribute('aria-disabled', 'true');
      link.textContent = '접근 권한 없음';
      dest.textContent = '접근 제한 — 관리자에게 서비스 권한을 요청하세요';
      if (badge) {
        badge.textContent = '권한 없음';
        badge.className = 'access-badge denied';
      }
      if (mapBadge) {
        mapBadge.textContent = '접근 제한';
        mapBadge.className = 'map-status denied';
      }
      continue;
    }

    try {
      const url = new URL(svc.url);
      if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) {
        throw new Error('Invalid destination');
      }
      allowedCount++;
      card.classList.remove('is-locked');
      link.href = url.href;
      link.removeAttribute('aria-disabled');
      link.rel = 'noreferrer';
      link.textContent = defaultLabel;
      dest.textContent = url.host;
      if (badge) {
        badge.textContent = '접근 가능';
        badge.className = 'access-badge allowed';
      }
      if (mapBadge) {
        mapBadge.textContent = '이용 가능';
        mapBadge.className = 'map-status allowed';
      }
    } catch {
      card.classList.add('is-locked');
      link.removeAttribute('href');
      link.setAttribute('aria-disabled', 'true');
      link.textContent = '서비스 주소 미설정';
      dest.textContent = svc.url ? '접속 주소 확인 필요' : '서비스 주소 설정 전';
      if (badge) {
        badge.textContent = '주소 미설정';
        badge.className = 'access-badge pending';
      }
      if (mapBadge) {
        mapBadge.textContent = '준비 중';
        mapBadge.className = 'map-status pending';
      }
    }
  }
  return allowedCount;
}

function showLoginScreen(dbName, isDevDb) {
  authLoading.hidden = true;
  portalContent.hidden = true;
  headerNav.hidden = true;
  headerUser.hidden = true;
  headerCaption.hidden = false;
  authGate.hidden = false;
  updateDbIndicator(dbName, isDevDb);
  loginUserId.focus();
}

function showPortalScreen(data) {
  authLoading.hidden = true;
  authGate.hidden = true;
  headerCaption.hidden = true;
  headerNav.hidden = false;
  headerUser.hidden = false;
  portalContent.hidden = false;

  const { user, services, dbName, isDevDb } = data;
  updateDbIndicator(dbName, isDevDb);
  const displayName = user.userName && user.userName !== user.userId
    ? `${user.userName} (${user.userId})`
    : user.userId;
  userPill.textContent = displayName;

  const allowedCount = applyAuthorizedServices(services);
  welcomeText.textContent = `${displayName}님, 현재 ${allowedCount}개의 업무 서비스에 접근 권한이 부여되어 있습니다.`;
  filterServices();
}

async function fetchSession() {
  try {
    const res = await fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' });
    const data = await res.json();
    if (res.ok && data.authenticated) {
      showPortalScreen(data);
    } else {
      showLoginScreen(data.dbName, data.isDevDb);
    }
  } catch {
    showLoginScreen(null, false);
    loginError.textContent = '인증 서버와 통신할 수 없습니다. 서버 실행 상태를 확인하세요.';
    loginError.hidden = false;
  }
}

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  loginError.hidden = true;
  const userId = loginUserId.value.trim();
  const password = loginPassword.value;
  if (!userId) {
    loginError.textContent = 'ERP 사용자 ID를 입력해 주세요.';
    loginError.hidden = false;
    loginUserId.focus();
    return;
  }

  loginSubmit.disabled = true;
  loginSubmit.textContent = 'ERP 인증 확인 중...';

  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ userId, password }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      loginError.textContent = data.error || '로그인에 실패했습니다.';
      loginError.hidden = false;
      loginPassword.select();
      return;
    }
    loginPassword.value = '';
    showPortalScreen(data);
  } catch {
    loginError.textContent = '서버 연결에 실패했습니다. 잠시 후 다시 시도해 주세요.';
    loginError.hidden = false;
  } finally {
    loginSubmit.disabled = false;
    loginSubmit.textContent = '로그인';
  }
});

logoutBtn.addEventListener('click', async () => {
  try {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
  } finally {
    loginError.hidden = true;
    loginPassword.value = '';
    fetchSession();
  }
});

refreshPermBtn.addEventListener('click', async () => {
  const prev = refreshPermBtn.textContent;
  refreshPermBtn.disabled = true;
  refreshPermBtn.textContent = '갱신 중...';
  try {
    await fetchSession();
  } finally {
    refreshPermBtn.disabled = false;
    refreshPermBtn.textContent = prev;
  }
});

search.addEventListener('input', filterServices);
document.querySelector('.search').addEventListener('submit', (event) => {
  event.preventDefault();
  filterServices();
  document.querySelector('#services').scrollIntoView({ behavior: 'smooth' });
});
document.querySelectorAll('[data-search]').forEach((button) =>
  button.addEventListener('click', () => {
    search.value = button.dataset.search;
    filterServices();
    search.focus();
  })
);
document.querySelector('#reset').addEventListener('click', () => {
  search.value = '';
  filterServices();
  search.focus();
});
document.querySelectorAll('[data-focus]').forEach((link) =>
  link.addEventListener('click', () => {
    search.value = '';
    filterServices();
    const card = cards.find((item) => item.dataset.service === link.dataset.focus);
    if (card) {
      card.tabIndex = -1;
      card.focus({ preventScroll: true });
    }
  })
);
document.querySelector('#year').textContent = new Date().getFullYear();

fetchSession();
