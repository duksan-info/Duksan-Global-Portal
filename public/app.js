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
let activeOAuthError = consumeOAuthRedirectParams();

function consumeOAuthRedirectParams() {
  try {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('oauth_error');
    if (!code) return null;
    const email = params.get('email') || '';
    params.delete('oauth_error');
    params.delete('email');
    const cleanQuery = params.toString();
    const cleanUrl = `${window.location.pathname}${cleanQuery ? `?${cleanQuery}` : ''}${window.location.hash}`;
    window.history.replaceState({}, '', cleanUrl);
    return { code, email };
  } catch {
    return null;
  }
}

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
const googleLoginBtn = document.querySelector('#google-login-btn');
const googleLoginLabel = document.querySelector('#google-login-label');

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
const mfaModalError = document.querySelector('#mfa-modal-error');
const mfaDisableBtn = document.querySelector('#mfa-disable-btn');
const mfaCloseBtn = document.querySelector('#mfa-close-btn');

const logoutBtn = document.querySelector('#logout-btn');
const refreshPermBtn = document.querySelector('#refresh-perm-btn');
const clockHq = document.querySelector('#clock-hq');
const clockLocal = document.querySelector('#clock-local');

const adminConsoleBtn = document.querySelector('#admin-console-btn');
const adminConsole = document.querySelector('#admin-console');
const adminRefreshBtn = document.querySelector('#admin-refresh-btn');
const adminBackBtn = document.querySelector('#admin-back-btn');
const adminOauthBadge = document.querySelector('#admin-oauth-badge');
const adminRedirectUri = document.querySelector('#admin-redirect-uri');
const adminCopyUriBtn = document.querySelector('#admin-copy-uri-btn');
const adminNotice = document.querySelector('#admin-notice');

const erpGoogleForm = document.querySelector('#erp-google-form');
const erpLinkId = document.querySelector('#erp-link-id');
const erpLinkEmail = document.querySelector('#erp-link-email');
const erpLinkName = document.querySelector('#erp-link-name');
const erpLinkCountries = document.querySelector('#erp-link-countries');
const erpLinkIsAdmin = document.querySelector('#erp-link-is-admin');
const erpLinkReset = document.querySelector('#erp-link-reset');
const erpSearchInput = document.querySelector('#erp-search-input');
const erpProfilesTbody = document.querySelector('#erp-profiles-tbody');

const globalUserForm = document.querySelector('#global-user-form');
const gAccountType = document.querySelector('#g-account-type');
const gUserId = document.querySelector('#g-user-id');
const gUserName = document.querySelector('#g-user-name');
const gGoogleEmail = document.querySelector('#g-google-email');
const gCountryCode = document.querySelector('#g-country-code');
const gAllowedCountries = document.querySelector('#g-allowed-countries');
const gPartnerFields = document.querySelector('#g-partner-fields');
const gCustSeq = document.querySelector('#g-cust-seq');
const gPartnerName = document.querySelector('#g-partner-name');
const gPassword = document.querySelector('#g-password');
const gRemark = document.querySelector('#g-remark');
const gGoogleOnly = document.querySelector('#g-google-only');
const gPermPortal = document.querySelector('#g-perm-portal');
const gPermBi = document.querySelector('#g-perm-bi');
const gPermWms = document.querySelector('#g-perm-wms');
const gIsActive = document.querySelector('#g-is-active');
const globalUserReset = document.querySelector('#global-user-reset');
const globalTypeFilter = document.querySelector('#global-type-filter');
const globalSearchInput = document.querySelector('#global-search-input');
const globalUsersTbody = document.querySelector('#global-users-tbody');

const auditFilterSelect = document.querySelector('#audit-filter-select');
const auditLogsTbody = document.querySelector('#audit-logs-tbody');

let adminViewOpen = false;
let activeAdminTab = 'erp';
let adminData = {
  googleOAuth: { enabled: false, redirectUri: '' },
  erpProfiles: [],
  globalUsers: [],
  auditLogs: [],
};

function t(key, vars = {}) {
  const dict = window.DUKSAN_I18N?.[currentLang] || window.DUKSAN_I18N?.ko || {};
  let str = dict[key] ?? window.DUKSAN_I18N?.ko?.[key] ?? key;
  for (const [k, v] of Object.entries(vars)) {
    str = str.replaceAll(`{${k}}`, String(v));
  }
  return str;
}

function mapApiError(errorCode, fallbackMsg, vars = {}) {
  const codeMap = {
    EMPTY_USER_ID: 'errEmptyId',
    INVALID_CREDENTIALS: 'errInvalidCred',
    ACCOUNT_LOCKED: 'errLocked',
    RATE_LIMITED: 'errLocked',
    COUNTRY_NOT_ALLOWED: 'errCountry',
    INVALID_OTP: 'errInvalidOtp',
    MFA_EXPIRED: 'errMfaExpired',
    AUTH_SERVER_ERROR: 'errServer',
    GOOGLE_NOT_CONFIGURED: 'errGoogleNotConfigured',
    GOOGLE_CANCELLED: 'errGoogleCancelled',
    GOOGLE_STATE_MISMATCH: 'errGoogleState',
    GOOGLE_ACCOUNT_NOT_REGISTERED: 'errGoogleUnregistered',
    GOOGLE_EMAIL_UNVERIFIED: 'errGoogleUnverified',
    GOOGLE_OAUTH_FAILED: 'errGoogleFailed',
  };
  if (errorCode && codeMap[errorCode]) {
    return t(codeMap[errorCode], vars);
  }
  return fallbackMsg || t('errServer');
}

function renderActiveOAuthError() {
  if (!activeOAuthError) return;
  loginError.textContent = mapApiError(activeOAuthError.code, null, {
    email: activeOAuthError.email || '-',
  });
  loginError.hidden = false;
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
    renderActiveOAuthError();
  } else {
    renderActiveOAuthError();
  }
  applyHealthBadges();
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
    card.hidden = !card.dataset.keywords.toLocaleLowerCase().includes(query);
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
      dest.textContent = `SSO → ${url.host}`;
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
  return allowedCount;
}

function showLoginScreen(dbName, isDevDb, googleAuthEnabled = true) {
  sessionState = { authenticated: false, dbName, isDevDb, googleAuthEnabled, isAdmin: false };
  pendingMfaToken = null;
  adminViewOpen = false;
  authLoading.hidden = true;
  portalContent.hidden = true;
  if (adminConsole) adminConsole.hidden = true;
  if (adminConsoleBtn) {
    adminConsoleBtn.hidden = true;
    adminConsoleBtn.classList.remove('is-active');
  }
  headerNav.hidden = true;
  headerUser.hidden = true;
  headerCaption.hidden = false;
  mfaStepCard.hidden = true;
  loginStepCard.hidden = false;
  authGate.hidden = false;
  if (googleLoginBtn) {
    googleLoginBtn.classList.remove('is-loading');
    if (googleLoginLabel) googleLoginLabel.textContent = t('googleLoginBtn');
  }
  updateDbIndicator(dbName, isDevDb);
  renderActiveOAuthError();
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
  const isAdmin = Boolean(data.isAdmin);
  if (!isAdmin) {
    adminViewOpen = false;
  }

  authLoading.hidden = true;
  authGate.hidden = true;
  headerCaption.hidden = true;
  headerNav.hidden = false;
  headerUser.hidden = false;
  portalContent.hidden = adminViewOpen;
  if (adminConsole) adminConsole.hidden = !adminViewOpen;

  if (adminConsoleBtn) {
    adminConsoleBtn.hidden = !isAdmin;
    adminConsoleBtn.classList.toggle('is-active', adminViewOpen);
  }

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
    if (res.ok && data.authenticated) {
      activeOAuthError = null;
      renderAuthenticatedView(data);
      fetchHealth();
    } else if (res.ok && data.mfaRequired && data.mfaToken) {
      activeOAuthError = null;
      showLoginScreen(data.dbName, data.isDevDb, data.googleAuthEnabled);
      showMfaChallengeScreen(data.mfaToken);
    } else {
      showLoginScreen(data.dbName, data.isDevDb, data.googleAuthEnabled);
    }
  } catch {
    showLoginScreen(null, false, false);
    loginError.textContent = t('errServer');
    loginError.hidden = false;
  }
}

// --- SSO 일회용 티켓 발급 후 하위 서비스 진입 ---
cards.forEach((card) => {
  const link = card.querySelector('.launch');
  link.addEventListener('click', async (event) => {
    if (link.getAttribute('aria-disabled') === 'true' || !link.href) {
      event.preventDefault();
      return;
    }
    event.preventDefault();
    const service = card.dataset.service;
    const originalText = link.textContent;
    link.textContent = t('launchingSso');

    try {
      const res = await fetch('/api/sso/ticket', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ service, lang: currentLang }),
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
    }
  });
});

// --- 1단계 로그인 ---
if (googleLoginBtn) {
  googleLoginBtn.addEventListener('click', (event) => {
    if (sessionState && sessionState.googleAuthEnabled === false) {
      event.preventDefault();
      activeOAuthError = { code: 'GOOGLE_NOT_CONFIGURED', email: '' };
      renderActiveOAuthError();
      return;
    }
    googleLoginBtn.classList.add('is-loading');
    if (googleLoginLabel) googleLoginLabel.textContent = t('googleRedirecting');
  });
}

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  activeOAuthError = null;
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

mfaBackBtn.addEventListener('click', async () => {
  try {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
  } catch {
    // 무시
  }
  showLoginScreen(sessionState?.dbName, sessionState?.isDevDb, sessionState?.googleAuthEnabled);
});

// --- TOTP 설정 모달 ---
mfaSetupBtn.addEventListener('click', async () => {
  mfaModalError.hidden = true;
  mfaEnableCode.value = '';
  mfaDisableBtn.hidden = !sessionState?.mfaEnabled;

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
    }
  } catch {
    // 무시
  }
});

mfaEnableForm.addEventListener('submit', async (event) => {
  event.preventDefault();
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
  try {
    const res = await fetch('/api/auth/mfa/enable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ disable: true }),
    });
    if (res.ok) {
      mfaModal.hidden = true;
      await fetchSession();
    }
  } catch {
    // 무시
  }
});

mfaCloseBtn.addEventListener('click', () => {
  mfaModal.hidden = true;
});

// --- 관리자 전용 통합 계정 · Google 로그인 관리 콘솔 ---
function escapeHtml(val) {
  return String(val ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatShortTime(isoStr) {
  if (!isoStr) return '-';
  try {
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return isoStr;
    return new Intl.DateTimeFormat('ko-KR', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(d);
  } catch {
    return isoStr;
  }
}

function showAdminNotice(msg, isError = false) {
  if (!adminNotice) return;
  adminNotice.textContent = msg;
  adminNotice.classList.toggle('is-error', isError);
  adminNotice.hidden = false;
}

function switchAdminTab(tabName) {
  activeAdminTab = tabName;
  document.querySelectorAll('[data-admin-tab]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.adminTab === tabName);
  });
  const panels = {
    erp: document.querySelector('#admin-panel-erp'),
    global: document.querySelector('#admin-panel-global'),
    audit: document.querySelector('#admin-panel-audit'),
  };
  for (const [k, el] of Object.entries(panels)) {
    if (el) el.hidden = k !== tabName;
  }
}

function toggleAdminConsole(open) {
  if (!sessionState?.isAdmin) return;
  adminViewOpen = open;
  portalContent.hidden = open;
  adminConsole.hidden = !open;
  adminConsoleBtn.classList.toggle('is-active', open);
  if (open) {
    adminNotice.hidden = true;
    loadAdminOverview();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
}

function renderAdminOAuthBanner() {
  const info = adminData.googleOAuth || { enabled: false, redirectUri: '' };
  if (adminRedirectUri && info.redirectUri) {
    adminRedirectUri.textContent = info.redirectUri;
  }
  if (adminOauthBadge) {
    if (info.enabled) {
      adminOauthBadge.textContent = '● Google OAuth 활성';
      adminOauthBadge.className = 'access-badge allowed';
    } else {
      adminOauthBadge.textContent = '● .env Google 키 미설정';
      adminOauthBadge.className = 'access-badge pending';
    }
  }
}

function renderErpProfilesTable() {
  if (!erpProfilesTbody) return;
  const q = (erpSearchInput?.value || '').trim().toLowerCase();
  const rows = (adminData.erpProfiles || []).filter((r) => {
    if (!q) return true;
    return (
      String(r.user_id || '').toLowerCase().includes(q) ||
      String(r.user_name || '').toLowerCase().includes(q) ||
      String(r.google_email || '').toLowerCase().includes(q)
    );
  });

  document.querySelector('#admin-count-erp').textContent = String((adminData.erpProfiles || []).length);

  if (rows.length === 0) {
    erpProfilesTbody.innerHTML =
      '<tr><td colspan="7" class="admin-empty-cell">연동된 본사 ERP 프로필이 없습니다. 상단 폼에서 ERP 사번(예: 000303)과 Google 이메일을 입력해 저장하세요.</td></tr>';
    return;
  }

  erpProfilesTbody.innerHTML = rows
    .map((r) => {
      const uid = escapeHtml(r.user_id);
      const uname = escapeHtml(r.user_name || '-');
      const gemail = r.google_email
        ? `<span class="admin-pill teal">${escapeHtml(r.google_email)}</span>`
        : '<span class="admin-subtext">미연동</span>';
      const countries = escapeHtml(r.allowed_countries || '*');
      const badges = [
        r.is_admin ? '<span class="admin-pill amber">관리자</span>' : '',
        r.mfa_enabled ? '<span class="admin-pill blue">OTP 활성</span>' : '',
      ]
        .filter(Boolean)
        .join('') || '<span class="admin-subtext">일반</span>';
      const updated = escapeHtml(formatShortTime(r.updated_at));

      return `<tr>
        <td><strong>${uid}</strong></td>
        <td>${uname}</td>
        <td>${gemail}</td>
        <td><code>${countries}</code></td>
        <td>${badges}</td>
        <td><span class="admin-subtext">${updated}</span></td>
        <td>
          <div class="admin-row-actions">
            <button type="button" class="btn-xs" data-erp-action="edit" data-user-id="${uid}">수정</button>
            ${r.mfa_enabled ? `<button type="button" class="btn-xs" data-erp-action="reset-mfa" data-user-id="${uid}">OTP 초기화</button>` : ''}
            ${r.google_email ? `<button type="button" class="btn-xs danger" data-erp-action="unlink" data-user-id="${uid}">Google 해제</button>` : ''}
          </div>
        </td>
      </tr>`;
    })
    .join('');
}

function renderGlobalUsersTable() {
  if (!globalUsersTbody) return;
  const q = (globalSearchInput?.value || '').trim().toLowerCase();
  const typeFilter = globalTypeFilter?.value || 'ALL';

  const rows = (adminData.globalUsers || []).filter((r) => {
    if (typeFilter !== 'ALL' && r.account_type !== typeFilter) return false;
    if (!q) return true;
    return (
      String(r.user_id || '').toLowerCase().includes(q) ||
      String(r.google_email || '').toLowerCase().includes(q) ||
      String(r.user_name || '').toLowerCase().includes(q) ||
      String(r.partner_name || '').toLowerCase().includes(q)
    );
  });

  document.querySelector('#admin-count-global').textContent = String((adminData.globalUsers || []).length);

  if (rows.length === 0) {
    globalUsersTbody.innerHTML =
      '<tr><td colspan="6" class="admin-empty-cell">조건에 해당하는 해외 직원 · 바이어 계정이 없습니다.</td></tr>';
    return;
  }

  globalUsersTbody.innerHTML = rows
    .map((r) => {
      const uid = escapeHtml(r.user_id);
      const googleSub = r.google_email
        ? `<span class="admin-subtext">Google: ${escapeHtml(r.google_email)}</span>`
        : r.user_id.includes('@')
          ? '<span class="admin-subtext">ID 이메일로 Google 매칭 가능</span>'
          : '';
      const partnerSub =
        r.account_type === 'PARTNER' && (r.partner_name || r.partner_cust_seq)
          ? `<span class="admin-subtext">${escapeHtml(r.partner_name || '')}${r.partner_cust_seq ? ` (#${escapeHtml(r.partner_cust_seq)})` : ''}</span>`
          : r.remark
            ? `<span class="admin-subtext">${escapeHtml(r.remark)}</span>`
            : '';

      const typePill =
        r.account_type === 'PARTNER'
          ? '<span class="admin-pill purple">PARTNER</span>'
          : '<span class="admin-pill teal">GLOBAL_STAFF</span>';
      const countryInfo = `<span class="admin-subtext">${escapeHtml(r.country_code)} · 허용: ${escapeHtml(r.allowed_countries)}</span>`;

      const perms = [
        r.can_access_portal ? '<span class="admin-pill teal">Portal</span>' : '',
        r.can_access_bi ? '<span class="admin-pill blue">BI</span>' : '',
        r.can_access_wms ? '<span class="admin-pill purple">WMS</span>' : '',
      ]
        .filter(Boolean)
        .join('') || '<span class="admin-pill rose">권한 없음</span>';

      const statusBadge = r.is_active
        ? '<span class="admin-pill teal">활성</span>'
        : '<span class="admin-pill rose">중지됨</span>';
      const otpBadge = r.mfa_enabled ? '<span class="admin-pill blue">OTP</span>' : '';

      return `<tr>
        <td><strong>${uid}</strong>${googleSub}</td>
        <td>${escapeHtml(r.user_name)}${partnerSub}</td>
        <td>${typePill}${countryInfo}</td>
        <td>${perms}</td>
        <td>${statusBadge}${otpBadge}</td>
        <td>
          <div class="admin-row-actions">
            <button type="button" class="btn-xs" data-g-action="edit" data-user-id="${uid}">수정</button>
            <button type="button" class="btn-xs" data-g-action="toggle" data-user-id="${uid}" data-active="${r.is_active ? '1' : '0'}">${r.is_active ? '중지' : '활성화'}</button>
            ${r.mfa_enabled ? `<button type="button" class="btn-xs" data-g-action="reset-mfa" data-user-id="${uid}">OTP 해제</button>` : ''}
            <button type="button" class="btn-xs danger" data-g-action="delete" data-user-id="${uid}">삭제</button>
          </div>
        </td>
      </tr>`;
    })
    .join('');
}

function renderAuditLogsTable() {
  if (!auditLogsTbody) return;
  const filter = auditFilterSelect?.value || 'ALL';
  const rows = (adminData.auditLogs || []).filter((r) => {
    const ev = String(r.event_type || '');
    if (filter === 'GOOGLE') return ev.includes('GOOGLE');
    if (filter === 'DENIED') return /FAIL|DENIED|BLOCKED/.test(ev);
    return true;
  });

  document.querySelector('#admin-count-audit').textContent = String((adminData.auditLogs || []).length);

  if (rows.length === 0) {
    auditLogsTbody.innerHTML =
      '<tr><td colspan="6" class="admin-empty-cell">표시할 감사 로그가 없습니다.</td></tr>';
    return;
  }

  auditLogsTbody.innerHTML = rows
    .map((r) => {
      const ev = String(r.event_type || '');
      let pillClass = '';
      if (/OK|LAUNCH|LINK|UPSERT/.test(ev)) pillClass = 'teal';
      else if (/FAIL|DENIED|BLOCKED|DELETE/.test(ev)) pillClass = 'rose';
      else if (/MFA|ADMIN/.test(ev)) pillClass = 'amber';

      const uidRaw = String(r.user_id || '');
      const uid = escapeHtml(uidRaw || '-');
      const isDeniedGoogleEmail = ev === 'GOOGLE_LOGIN_DENIED' && uidRaw.includes('@');
      const quickButtons = isDeniedGoogleEmail
        ? `<div class="admin-row-actions">
            <button type="button" class="btn-xs accent" data-audit-approve="erp" data-email="${uid}">ERP 계정에 연동</button>
            <button type="button" class="btn-xs accent" data-audit-approve="global" data-email="${uid}">글로벌 계정 발급</button>
           </div>`
        : '';

      return `<tr>
        <td><span class="admin-subtext">${escapeHtml(formatShortTime(r.created_at))}</span></td>
        <td><span class="admin-pill ${pillClass}">${escapeHtml(ev)}</span></td>
        <td><strong>${uid}</strong></td>
        <td>${escapeHtml(r.account_type || '-')}</td>
        <td><span class="admin-subtext">${escapeHtml(r.client_ip || '-')}${r.country_code ? ` (${escapeHtml(r.country_code)})` : ''}</span></td>
        <td>
          ${r.detail ? `<span class="admin-subtext">${escapeHtml(r.detail)}</span>` : ''}
          ${quickButtons}
        </td>
      </tr>`;
    })
    .join('');
}

function renderAllAdminPanels() {
  renderAdminOAuthBanner();
  renderErpProfilesTable();
  renderGlobalUsersTable();
  renderAuditLogsTable();
}

async function loadAdminOverview() {
  try {
    const res = await fetch('/api/admin/overview', { credentials: 'same-origin', cache: 'no-store' });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      showAdminNotice(data.error || '관리자 데이터를 불러올 수 없습니다.', true);
      return;
    }
    adminData = data;
    renderAllAdminPanels();
  } catch {
    showAdminNotice(t('errServer'), true);
  }
}

function resetErpForm() {
  erpGoogleForm.reset();
  erpLinkCountries.value = '*';
  if (erpLinkIsAdmin) erpLinkIsAdmin.checked = false;
}

function syncPartnerFieldsVisibility() {
  if (gPartnerFields) {
    gPartnerFields.hidden = gAccountType.value !== 'PARTNER';
  }
}

function syncGoogleOnlyPasswordState() {
  if (!gPassword || !gGoogleOnly) return;
  gPassword.disabled = gGoogleOnly.checked;
  if (gGoogleOnly.checked) gPassword.value = '';
}

function resetGlobalUserForm() {
  globalUserForm.reset();
  gAccountType.value = 'GLOBAL_STAFF';
  gCountryCode.value = 'GLOBAL';
  gAllowedCountries.value = '*';
  gPermPortal.checked = true;
  gPermBi.checked = false;
  gPermWms.checked = false;
  gIsActive.checked = true;
  gGoogleOnly.checked = false;
  syncPartnerFieldsVisibility();
  syncGoogleOnlyPasswordState();
}

if (adminConsoleBtn) {
  adminConsoleBtn.addEventListener('click', () => toggleAdminConsole(!adminViewOpen));
}
if (adminBackBtn) {
  adminBackBtn.addEventListener('click', () => toggleAdminConsole(false));
}
if (adminRefreshBtn) {
  adminRefreshBtn.addEventListener('click', () => loadAdminOverview());
}
if (adminCopyUriBtn) {
  adminCopyUriBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(adminRedirectUri.textContent.trim());
      const orig = adminCopyUriBtn.textContent;
      adminCopyUriBtn.textContent = t('adminCopied');
      setTimeout(() => {
        adminCopyUriBtn.textContent = orig;
      }, 1500);
    } catch {
      // 클립보드 미지원 환경 무시
    }
  });
}

document.querySelectorAll('[data-admin-tab]').forEach((btn) => {
  btn.addEventListener('click', () => switchAdminTab(btn.dataset.adminTab));
});

headerNav.querySelectorAll('a').forEach((navLink) => {
  navLink.addEventListener('click', () => {
    if (adminViewOpen) toggleAdminConsole(false);
  });
});

if (erpGoogleForm) {
  erpGoogleForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    adminNotice.hidden = true;
    try {
      const res = await fetch('/api/admin/erp-google', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          action: 'link',
          userId: erpLinkId.value.trim(),
          googleEmail: erpLinkEmail.value.trim(),
          userName: erpLinkName.value.trim(),
          allowedCountries: erpLinkCountries.value.trim() || '*',
          isAdmin: Boolean(erpLinkIsAdmin?.checked),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        showAdminNotice(data.error || '저장 실패', true);
        return;
      }
      adminData.erpProfiles = data.erpProfiles;
      adminData.auditLogs = data.auditLogs;
      renderAllAdminPanels();
      showAdminNotice(`본사 ERP 사번(${erpLinkId.value.trim()}) 보안 프로필이 저장되었습니다.`);
      resetErpForm();
    } catch {
      showAdminNotice(t('errServer'), true);
    }
  });
}

if (erpLinkReset) erpLinkReset.addEventListener('click', resetErpForm);
if (erpSearchInput) erpSearchInput.addEventListener('input', renderErpProfilesTable);

if (erpProfilesTbody) {
  erpProfilesTbody.addEventListener('click', async (event) => {
    const btn = event.target.closest('[data-erp-action]');
    if (!btn) return;
    const action = btn.dataset.erpAction;
    const uid = btn.dataset.userId;
    const row = (adminData.erpProfiles || []).find((r) => r.user_id === uid);
    if (!row) return;

    if (action === 'edit') {
      erpLinkId.value = row.user_id;
      erpLinkEmail.value = row.google_email || '';
      erpLinkName.value = row.user_name || '';
      erpLinkCountries.value = row.allowed_countries || '*';
      if (erpLinkIsAdmin) erpLinkIsAdmin.checked = Boolean(row.is_admin);
      erpLinkEmail.focus();
      return;
    }

    if (action === 'unlink') {
      if (!window.confirm(`ERP 계정 [${uid}]의 Google 이메일(${row.google_email}) 연동을 해제하시겠습니까?`)) return;
      const res = await fetch('/api/admin/erp-google', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ action: 'unlink', userId: uid }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        adminData.erpProfiles = data.erpProfiles;
        adminData.auditLogs = data.auditLogs;
        renderAllAdminPanels();
        showAdminNotice(`ERP 계정(${uid})의 Google 이메일 연동이 해제되었습니다.`);
      } else {
        showAdminNotice(data.error || '해제 실패', true);
      }
      return;
    }

    if (action === 'reset-mfa') {
      if (!window.confirm(`ERP 계정 [${uid}]의 2차 인증(OTP)을 초기화하시겠습니까?`)) return;
      const res = await fetch('/api/admin/reset-mfa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ userId: uid, accountType: 'ERP' }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        adminData.erpProfiles = data.erpProfiles;
        adminData.globalUsers = data.globalUsers;
        adminData.auditLogs = data.auditLogs;
        renderAllAdminPanels();
        showAdminNotice(`ERP 계정(${uid})의 OTP가 초기화되었습니다.`);
      }
    }
  });
}

if (gAccountType) gAccountType.addEventListener('change', syncPartnerFieldsVisibility);
if (gGoogleOnly) gGoogleOnly.addEventListener('change', syncGoogleOnlyPasswordState);
if (globalUserReset) globalUserReset.addEventListener('click', resetGlobalUserForm);
if (globalSearchInput) globalSearchInput.addEventListener('input', renderGlobalUsersTable);
if (globalTypeFilter) globalTypeFilter.addEventListener('change', renderGlobalUsersTable);
if (auditFilterSelect) auditFilterSelect.addEventListener('change', renderAuditLogsTable);

if (globalUserForm) {
  globalUserForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    adminNotice.hidden = true;
    try {
      const payload = {
        action: 'upsert',
        accountType: gAccountType.value,
        userId: gUserId.value.trim(),
        userName: gUserName.value.trim(),
        googleEmail: gGoogleEmail.value.trim(),
        countryCode: gCountryCode.value.trim() || 'GLOBAL',
        allowedCountries: gAllowedCountries.value.trim() || '*',
        partnerCustSeq: gCustSeq.value.trim(),
        partnerName: gPartnerName.value.trim(),
        password: gPassword.value,
        googleOnly: gGoogleOnly.checked,
        canAccessPortal: gPermPortal.checked,
        canAccessBi: gPermBi.checked,
        canAccessWms: gPermWms.checked,
        isActive: gIsActive.checked,
        remark: gRemark.value.trim(),
      };
      const res = await fetch('/api/admin/global-users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        showAdminNotice(data.error || '계정 저장 실패', true);
        return;
      }
      adminData.globalUsers = data.globalUsers;
      adminData.auditLogs = data.auditLogs;
      renderAllAdminPanels();
      showAdminNotice(`글로벌 계정(${payload.userId})이 저장되었습니다.`);
      resetGlobalUserForm();
    } catch {
      showAdminNotice(t('errServer'), true);
    }
  });
}

if (globalUsersTbody) {
  globalUsersTbody.addEventListener('click', async (event) => {
    const btn = event.target.closest('[data-g-action]');
    if (!btn) return;
    const action = btn.dataset.gAction;
    const uid = btn.dataset.userId;
    const row = (adminData.globalUsers || []).find((r) => r.user_id === uid);
    if (!row) return;

    if (action === 'edit') {
      gAccountType.value = row.account_type || 'GLOBAL_STAFF';
      gUserId.value = row.user_id;
      gUserName.value = row.user_name || '';
      gGoogleEmail.value = row.google_email || '';
      gCountryCode.value = row.country_code || 'GLOBAL';
      gAllowedCountries.value = row.allowed_countries || '*';
      gCustSeq.value = row.partner_cust_seq || '';
      gPartnerName.value = row.partner_name || '';
      gPassword.value = '';
      gGoogleOnly.checked = false;
      gPermPortal.checked = Boolean(row.can_access_portal);
      gPermBi.checked = Boolean(row.can_access_bi);
      gPermWms.checked = Boolean(row.can_access_wms);
      gIsActive.checked = Boolean(row.is_active);
      gRemark.value = row.remark || '';
      syncPartnerFieldsVisibility();
      syncGoogleOnlyPasswordState();
      gUserName.focus();
      window.scrollTo({ top: adminConsole.offsetTop - 20, behavior: 'smooth' });
      return;
    }

    if (action === 'toggle') {
      const nextActive = btn.dataset.active !== '1';
      const res = await fetch('/api/admin/global-users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ action: 'toggle_active', userId: uid, isActive: nextActive }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        adminData.globalUsers = data.globalUsers;
        adminData.auditLogs = data.auditLogs;
        renderAllAdminPanels();
        showAdminNotice(`계정(${uid}) 상태가 ${nextActive ? '활성' : '중지'}으로 변경되었습니다.`);
      }
      return;
    }

    if (action === 'reset-mfa') {
      if (!window.confirm(`계정 [${uid}]의 2차 인증(OTP)을 초기화하시겠습니까?`)) return;
      const res = await fetch('/api/admin/reset-mfa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ userId: uid, accountType: row.account_type }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        adminData.globalUsers = data.globalUsers;
        adminData.auditLogs = data.auditLogs;
        renderAllAdminPanels();
        showAdminNotice(`계정(${uid})의 OTP가 초기화되었습니다.`);
      }
      return;
    }

    if (action === 'delete') {
      if (!window.confirm(`글로벌 계정 [${uid}]을(를) 영구 삭제하시겠습니까?`)) return;
      const res = await fetch('/api/admin/global-users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ action: 'delete', userId: uid }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        adminData.globalUsers = data.globalUsers;
        adminData.auditLogs = data.auditLogs;
        renderAllAdminPanels();
        showAdminNotice(`계정(${uid})이 삭제되었습니다.`);
      }
    }
  });
}

if (auditLogsTbody) {
  auditLogsTbody.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-audit-approve]');
    if (!btn) return;
    const mode = btn.dataset.auditApprove;
    const email = btn.dataset.email || '';
    if (mode === 'erp') {
      switchAdminTab('erp');
      resetErpForm();
      erpLinkEmail.value = email;
      erpLinkId.focus();
      showAdminNotice(`차단된 Google 이메일(${email})을 입력란에 채웠습니다. 연결할 ERP 계정 ID를 입력 후 저장하세요.`);
    } else {
      switchAdminTab('global');
      resetGlobalUserForm();
      gUserId.value = email;
      gGoogleOnly.checked = true;
      syncGoogleOnlyPasswordState();
      gUserName.focus();
      showAdminNotice(`차단된 Google 이메일(${email})을 Google 전용 글로벌 계정 폼에 채웠습니다. 이름과 권한을 확인 후 저장하세요.`);
    }
  });
}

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
