const SUPPORTED_LANGS = ['ko', 'en', 'zh', 'th'];

function detectInitialLang() {
  const saved = localStorage.getItem('duksan_lang');
  if (saved && SUPPORTED_LANGS.includes(saved)) return saved;
  const nav = (navigator.language || 'ko').toLowerCase();
  if (nav.startsWith('th')) return 'th';
  if (nav.startsWith('zh')) return 'zh';
  if (nav.startsWith('ko')) return 'ko';
  return 'en';
}

let currentLang = detectInitialLang();
let sessionState = null;
let healthState = null;
let pendingMfaToken = null;
let pendingMfaSetupToken = null;
// 해외 직원·바이어 계정(클라우드 관문 기능) 사용 여부. 서버 설정(CLOUD_GATEWAY_ENABLED)을 따릅니다.
let globalAccountsEnabled = false;
let launching = false;

const cards = [...document.querySelectorAll('[data-service]')];
const search = document.querySelector('#service-search');
const authLoading = document.querySelector('#auth-loading');
const authGate = document.querySelector('#auth-gate');
const loginStepCard = document.querySelector('#login-step-card');
const mfaStepCard = document.querySelector('#mfa-step-card');
const portalContent = document.querySelector('#portal-content');
const headerNav = document.querySelector('#header-nav');
const headerUser = document.querySelector('#header-user');
const headerCaption = document.querySelector('#header-caption');
const userPill = document.querySelector('#user-pill');
const roleBadge = document.querySelector('#role-badge');
const dbEnvBadge = document.querySelector('#db-env-badge');
const loginDbBanner = document.querySelector('#login-db-banner');
const welcomeText = document.querySelector('#welcome-text');

const loginForm = document.querySelector('#login-form');
const loginUserId = document.querySelector('#login-user-id');
const loginPassword = document.querySelector('#login-password');
const loginError = document.querySelector('#login-error');
const loginSubmit = document.querySelector('#login-submit');

const mfaForm = document.querySelector('#mfa-form');
const mfaOtpInput = document.querySelector('#mfa-otp-input');
const mfaError = document.querySelector('#mfa-error');
const mfaSubmit = document.querySelector('#mfa-submit');
const mfaBackBtn = document.querySelector('#mfa-back-btn');

const mfaSetupBtn = document.querySelector('#mfa-setup-btn');
const mfaModal = document.querySelector('#mfa-modal');
const mfaSecretBox = document.querySelector('#mfa-secret-box');
const mfaEnableForm = document.querySelector('#mfa-enable-form');
const mfaEnableCode = document.querySelector('#mfa-enable-code');
const mfaEnableSubmit = document.querySelector('#mfa-enable-submit');
const mfaModalGuide = document.querySelector('#mfa-modal-guide');
const mfaModalError = document.querySelector('#mfa-modal-error');
const mfaDisableBtn = document.querySelector('#mfa-disable-btn');
const mfaCloseBtn = document.querySelector('#mfa-close-btn');

const logoutBtn = document.querySelector('#logout-btn');
const refreshPermBtn = document.querySelector('#refresh-perm-btn');
const clockHq = document.querySelector('#clock-hq');
const clockLocal = document.querySelector('#clock-local');

function t(key, vars = {}) {
  const dict = window.DUKSAN_I18N?.[currentLang] || window.DUKSAN_I18N?.ko || {};
  const intranet = globalAccountsEnabled ? {} : window.DUKSAN_I18N_INTRANET?.[currentLang] || {};
  let str = intranet[key] ?? dict[key] ?? window.DUKSAN_I18N?.ko?.[key] ?? key;
  for (const [k, v] of Object.entries(vars)) {
    str = str.replaceAll(`{${k}}`, String(v));
  }
  return str;
}

function mapApiError(errorCode, fallbackMsg) {
  const codeMap = {
    EMPTY_USER_ID: 'errEmptyId',
    INVALID_CREDENTIALS: 'errInvalidCred',
    ACCOUNT_LOCKED: 'errLocked',
    RATE_LIMITED: 'errLocked',
    COUNTRY_NOT_ALLOWED: 'errCountry',
    INVALID_OTP: 'errInvalidOtp',
    MFA_EXPIRED: 'errMfaExpired',
    AUTH_SERVER_ERROR: 'errServer',
  };
  if (errorCode && codeMap[errorCode]) {
    return t(codeMap[errorCode]);
  }
  return fallbackMsg || t('errServer');
}

function updateDualClock() {
  const now = new Date();
  const localeMap = { ko: 'ko-KR', en: 'en-US', zh: 'zh-CN', th: 'th-TH' };
  const locale = localeMap[currentLang] || 'en-US';
  const kstStr = new Intl.DateTimeFormat(locale, {
    timeZone: 'Asia/Seoul',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(now);
  const localStr = new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(now);
  clockHq.textContent = `${t('clockHq')} ${kstStr}`;
  clockLocal.textContent = `${t('clockLocal')} ${localStr}`;
}

function applyLanguage(lang) {
  if (!SUPPORTED_LANGS.includes(lang)) return;
  currentLang = lang;
  localStorage.setItem('duksan_lang', lang);
  document.documentElement.lang = lang;

  document.querySelectorAll('.lang-btn').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.lang === lang);
  });

  document.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  document.querySelectorAll('[data-i18n-html]').forEach((el) => {
    el.innerHTML = t(el.dataset.i18nHtml);
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    el.placeholder = t(el.dataset.i18nPlaceholder);
  });

  updateDualClock();

  if (sessionState?.authenticated) {
    renderAuthenticatedView(sessionState);
  } else if (sessionState) {
    updateDbIndicator(sessionState.dbName, sessionState.isDevDb);
  }
  applyHealthBadges();
}

function applyFeatures(features) {
  const next = Boolean(features?.globalAccounts);
  if (next === globalAccountsEnabled) return;
  globalAccountsEnabled = next;
  applyLanguage(currentLang);
}

function getRoleLabel(user) {
  if (user.accountType === 'PARTNER') {
    return user.partnerName ? `${t('rolePartner')} · ${user.partnerName}` : t('rolePartner');
  }
  if (user.accountType === 'GLOBAL_STAFF') {
    return user.countryCode ? `${t('roleStaff')} · ${user.countryCode}` : t('roleStaff');
  }
  return t('roleErp');
}

function filterServices() {
  const query = search.value.trim().toLocaleLowerCase();
  let count = 0;
  for (const card of cards) {
    const retired = card.dataset.retired === 'true';
    card.hidden = retired || !card.dataset.keywords.toLocaleLowerCase().includes(query);
    if (!card.hidden) count++;
  }
  document.querySelector('#result-count').textContent = query
    ? t('countResult', { n: count })
    : t('countAll', { n: count });
  document.querySelector('#empty').hidden = count !== 0;
}

function updateDbIndicator(dbName, isDevDb) {
  if (isDevDb && dbName) {
    dbEnvBadge.textContent = `${t('devDbBadge')} · ${dbName}`;
    dbEnvBadge.hidden = false;
    loginDbBanner.textContent = t('devDbBanner', { db: dbName });
    loginDbBanner.hidden = false;
  } else {
    dbEnvBadge.hidden = true;
    loginDbBanner.hidden = true;
  }
}

function applyHealthBadges() {
  if (!healthState?.services) return;
  for (const key of ['portal', 'bi', 'wms']) {
    const pill = document.querySelector(`[data-health-badge="${key}"]`);
    if (!pill) continue;
    const info = healthState.services[key];
    if (info?.online) {
      pill.textContent = `● ${t('healthOnline')}`;
      pill.className = 'health-pill online';
    } else {
      pill.textContent = `● ${t('healthStandby')}`;
      pill.className = 'health-pill standby';
    }
  }
}

async function fetchHealth() {
  try {
    const res = await fetch('/api/services/health', { cache: 'no-store' });
    if (res.ok) {
      healthState = await res.json();
      applyHealthBadges();
    }
  } catch {
    // 네트워크 오프라인 시 생략
  }
}

function applyAuthorizedServices(services = {}) {
  let allowedCount = 0;
  for (const card of cards) {
    const key = card.dataset.service;
    const launchKey = card.dataset.launchKey;
    const link = card.querySelector('.launch');
    const dest = card.querySelector('.destination');
    const badge = card.querySelector('[data-access-badge]');
    const mapBadge = document.querySelector(`[data-map-status="${key}"]`);
    const svc = services[key] || { allowed: false, url: null };

    // 운영하지 않는 서비스(예: BI_URL 미설정)는 카드·사이트맵·빠른선택에서 숨깁니다.
    const retired = svc.available === false;
    card.dataset.retired = String(retired);
    const mapLink = document.querySelector(`[data-focus="${key}"]`);
    if (mapLink) mapLink.hidden = retired;
    const quickBtn = document.querySelector(`[data-search="${key}"]`);
    if (quickBtn) quickBtn.hidden = retired;
    if (retired) {
      link.removeAttribute('href');
      continue;
    }

    if (!svc.allowed) {
      card.classList.add('is-locked');
      link.removeAttribute('href');
      link.setAttribute('aria-disabled', 'true');
      link.textContent = t('deniedBtn');
      dest.textContent = t('deniedDest');
      if (badge) {
        badge.textContent = t('badgeDenied');
        badge.className = 'access-badge denied';
      }
      if (mapBadge) {
        mapBadge.textContent = t('badgeDenied');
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
      link.textContent = t(launchKey);
      dest.textContent = svc.sso ? `${t('ssoDest')} → ${url.host}` : url.host;
      if (badge) {
        badge.textContent = t('badgeAllowed');
        badge.className = 'access-badge allowed';
      }
      if (mapBadge) {
        mapBadge.textContent = t('badgeAllowed');
        mapBadge.className = 'map-status allowed';
      }
    } catch {
      card.classList.add('is-locked');
      link.removeAttribute('href');
      link.setAttribute('aria-disabled', 'true');
      link.textContent = t('badgePending');
      dest.textContent = t('badgePending');
      if (badge) {
        badge.textContent = t('badgePending');
        badge.className = 'access-badge pending';
      }
      if (mapBadge) {
        mapBadge.textContent = t('badgePending');
        mapBadge.className = 'map-status pending';
      }
    }
  }
  const operating = cards.filter((card) => card.dataset.retired !== 'true').length;
  for (const box of document.querySelectorAll('.cards, .map-branches')) {
    box.classList.toggle('two-up', operating === 2);
  }
  return allowedCount;
}

function showLoginScreen(dbName, isDevDb) {
  sessionState = { authenticated: false, dbName, isDevDb };
  pendingMfaToken = null;
  authLoading.hidden = true;
  portalContent.hidden = true;
  headerNav.hidden = true;
  headerUser.hidden = true;
  headerCaption.hidden = false;
  mfaStepCard.hidden = true;
  loginStepCard.hidden = false;
  authGate.hidden = false;
  updateDbIndicator(dbName, isDevDb);
  loginUserId.focus();
}

function showMfaChallengeScreen(mfaToken) {
  pendingMfaToken = mfaToken;
  loginStepCard.hidden = true;
  mfaError.hidden = true;
  mfaOtpInput.value = '';
  mfaStepCard.hidden = false;
  mfaOtpInput.focus();
}

function renderAuthenticatedView(data) {
  sessionState = { ...data, authenticated: true };
  authLoading.hidden = true;
  authGate.hidden = true;
  headerCaption.hidden = true;
  headerNav.hidden = false;
  headerUser.hidden = false;
  portalContent.hidden = false;

  const { user, services, dbName, isDevDb, mfaEnabled } = data;
  updateDbIndicator(dbName, isDevDb);

  const displayName =
    user.userName && user.userName !== user.userId
      ? `${user.userName} (${user.userId})`
      : user.userId;
  const roleText = getRoleLabel(user);

  userPill.textContent = displayName;
  roleBadge.textContent = roleText;
  roleBadge.className = `role-badge role-${(user.accountType || 'ERP').toLowerCase()}`;

  mfaSetupBtn.textContent = mfaEnabled ? t('mfaBtnOn') : t('mfaBtnOff');
  mfaSetupBtn.classList.toggle('is-mfa-on', Boolean(mfaEnabled));

  const allowedCount = applyAuthorizedServices(services);
  welcomeText.textContent = t('welcomeFormat', {
    name: displayName,
    role: roleText,
    count: allowedCount,
  });
  filterServices();
}

async function fetchSession() {
  try {
    const res = await fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' });
    const data = await res.json();
    applyFeatures(data.features);
    if (res.ok && data.authenticated) {
      renderAuthenticatedView(data);
      fetchHealth();
    } else {
      showLoginScreen(data.dbName, data.isDevDb);
    }
  } catch {
    showLoginScreen(null, false);
    loginError.textContent = t('errServer');
    loginError.hidden = false;
  }
}

// --- 서비스 이동: 서버가 정해 준 주소로 이동합니다 (덕산 포탈은 일회용 코드로 자동 로그인) ---
cards.forEach((card) => {
  const link = card.querySelector('.launch');
  link.addEventListener('click', async (event) => {
    event.preventDefault();
    if (launching || link.getAttribute('aria-disabled') === 'true' || !link.href) return;
    launching = true;
    const originalText = link.textContent;
    link.textContent = t('launchingSso');

    try {
      const res = await fetch('/api/sso/ticket', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ service: card.dataset.service, lang: currentLang }),
      });
      const data = await res.json();
      if (res.ok && data.ok && data.launchUrl) {
        window.location.assign(data.launchUrl);
        return;
      }
      await fetchSession();
    } catch {
      window.location.assign(link.href);
    } finally {
      link.textContent = originalText;
      // 연속 클릭으로 코드가 두 번 발급되면 앞의 코드가 무효가 되므로 잠시 막습니다.
      setTimeout(() => {
        launching = false;
      }, 1500);
    }
  });
});

// --- 1단계 로그인 ---
loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  loginError.hidden = true;
  const userId = loginUserId.value.trim();
  const password = loginPassword.value;
  if (!userId) {
    loginError.textContent = t('errEmptyId');
    loginError.hidden = false;
    loginUserId.focus();
    return;
  }

  loginSubmit.disabled = true;
  loginSubmit.textContent = t('loginChecking');

  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ userId, password }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      loginError.textContent = mapApiError(data.errorCode, data.error);
      loginError.hidden = false;
      loginPassword.select();
      return;
    }
    loginPassword.value = '';
    if (data.mfaRequired && data.mfaToken) {
      showMfaChallengeScreen(data.mfaToken);
      return;
    }
    renderAuthenticatedView(data);
    fetchHealth();
  } catch {
    loginError.textContent = t('errServer');
    loginError.hidden = false;
  } finally {
    loginSubmit.disabled = false;
    loginSubmit.textContent = t('loginBtn');
  }
});

// --- 2단계 TOTP 검증 ---
mfaForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  mfaError.hidden = true;
  const otpCode = mfaOtpInput.value.trim();
  mfaSubmit.disabled = true;
  try {
    const res = await fetch('/api/auth/mfa/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ mfaToken: pendingMfaToken, otpCode }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      mfaError.textContent = mapApiError(data.errorCode, data.error);
      mfaError.hidden = false;
      mfaOtpInput.select();
      return;
    }
    pendingMfaToken = null;
    renderAuthenticatedView(data);
    fetchHealth();
  } catch {
    mfaError.textContent = t('errServer');
    mfaError.hidden = false;
  } finally {
    mfaSubmit.disabled = false;
  }
});

mfaBackBtn.addEventListener('click', () => {
  showLoginScreen(sessionState?.dbName, sessionState?.isDevDb);
});

// --- TOTP 설정 모달 (켜져 있으면 해제, 꺼져 있으면 등록) ---
mfaSetupBtn.addEventListener('click', async () => {
  const enabled = Boolean(sessionState?.mfaEnabled);
  mfaModalError.hidden = true;
  mfaEnableCode.value = '';
  pendingMfaSetupToken = null;
  mfaDisableBtn.hidden = !enabled;
  mfaEnableSubmit.hidden = enabled;
  mfaSecretBox.hidden = enabled;
  mfaModalGuide.textContent = t(enabled ? 'mfaModalDisableGuide' : 'mfaModalGuide');

  if (enabled) {
    mfaModal.hidden = false;
    mfaEnableCode.focus();
    return;
  }

  try {
    const res = await fetch('/api/auth/mfa/setup', {
      method: 'POST',
      credentials: 'same-origin',
    });
    const data = await res.json();
    if (res.ok && data.ok) {
      pendingMfaSetupToken = data.setupToken;
      mfaSecretBox.textContent = `Secret Key: ${data.secret}`;
      mfaModal.hidden = false;
      mfaEnableCode.focus();
    } else {
      await fetchSession();
    }
  } catch {
    // 무시
  }
});

mfaEnableForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (sessionState?.mfaEnabled) {
    mfaDisableBtn.click();
    return;
  }
  mfaModalError.hidden = true;
  try {
    const res = await fetch('/api/auth/mfa/enable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        setupToken: pendingMfaSetupToken,
        otpCode: mfaEnableCode.value.trim(),
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      mfaModalError.textContent = mapApiError(data.errorCode, data.error);
      mfaModalError.hidden = false;
      return;
    }
    mfaModal.hidden = true;
    await fetchSession();
  } catch {
    mfaModalError.textContent = t('errServer');
    mfaModalError.hidden = false;
  }
});

mfaDisableBtn.addEventListener('click', async () => {
  mfaModalError.hidden = true;
  try {
    const res = await fetch('/api/auth/mfa/enable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ disable: true, otpCode: mfaEnableCode.value.trim() }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      mfaModalError.textContent = mapApiError(data.errorCode, data.error);
      mfaModalError.hidden = false;
      mfaEnableCode.select();
      return;
    }
    mfaModal.hidden = true;
    await fetchSession();
  } catch {
    mfaModalError.textContent = t('errServer');
    mfaModalError.hidden = false;
  }
});

mfaCloseBtn.addEventListener('click', () => {
  mfaModal.hidden = true;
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
  refreshPermBtn.disabled = true;
  refreshPermBtn.textContent = t('refreshing');
  try {
    await fetchSession();
  } finally {
    refreshPermBtn.disabled = false;
    refreshPermBtn.textContent = t('refreshPerm');
  }
});

document.querySelectorAll('.lang-btn').forEach((btn) => {
  btn.addEventListener('click', () => applyLanguage(btn.dataset.lang));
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

applyLanguage(currentLang);
setInterval(updateDualClock, 15_000);
fetchSession();
