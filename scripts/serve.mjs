import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import sql from 'mssql';

import { getGlobalStore, verifyPassword } from './lib/global-store.mjs';
import { buildOtpAuthUri, generateTotpSecret, verifyTotp } from './lib/totp.mjs';
import { getSsoKeyPair, issueSsoTicket, verifyAndConsumeSsoTicket } from './lib/sso-jwt.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

dotenv.config({ path: path.join(projectRoot, '.env') });

const globalStore = getGlobalStore(process.env.GLOBAL_DATABASE_URL);
// 서버 기동 시 MSSQL 저장소 기반 RS256 SSO 키페어 캐시 워밍 (로컬 data/ 폴더 불필요)
getSsoKeyPair(globalStore).catch((err) => {
  console.warn('[SSO Key] Startup preload deferred:', err?.message || err);
});

const publicRoot = new URL('../public/', import.meta.url);
const staticFiles = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/styles.css', 'styles.css'],
  ['/i18n.js', 'i18n.js'],
  ['/app.js', 'app.js'],
  ['/config.js', 'config.js'],
  ['/favicon.svg', 'favicon.svg'],
]);
const mimeTypes = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  svg: 'image/svg+xml',
};

const PORT = Number(process.env.PORT || 4000);
const HOST = process.env.HOST || '0.0.0.0';
const SESSION_COOKIE = 'duksan_global_session';
const GOOGLE_OAUTH_COOKIE = 'duksan_google_oauth';
const OAUTH_MFA_COOKIE = 'duksan_oauth_mfa';
const SESSION_TTL_SECONDS = 60 * 60 * 8; // 임직원 8시간
const PARTNER_SESSION_TTL_SECONDS = 60 * 60 * 2; // 해외 바이어 단기 세션 (2시간)
const MFA_CHALLENGE_TTL_MS = 5 * 60 * 1000; // MFA 입력 유효시간 5분
const GOOGLE_OAUTH_TTL_SECONDS = 300; // OAuth 인가 플로우 유효시간 5분
const SSO_ISSUER = (process.env.SSO_ISSUER || 'https://global.duksan.kr').trim();

// IP + userId 복합 브루트포스 방어 (계정 잠금 DoS 방지) 및 IP 단위 레이트리밋
const loginAttempts = new Map();
const ipRateWindow = new Map();
const MAX_FAILS = 5;
const LOCK_MS = 5 * 60 * 1000;
const MAX_IP_ATTEMPTS_PER_MIN = 25;

// 서비스 헬스체크 15초 캐시
let healthCache = { expiresAt: 0, payload: null };

function getAuthSecret() {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 16) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('FATAL: AUTH_SECRET must be set (>= 16 chars) in production.');
    }
    return 'duksan-global-portal-local-dev-secret-key';
  }
  return secret;
}

function getClientIp(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const realIp = String(req.headers['x-real-ip'] || '').trim();
  return forwarded || realIp || req.socket?.remoteAddress || 'unknown';
}

function getClientCountry(req) {
  const raw =
    req.headers['x-ncp-geo-country'] ||
    req.headers['x-country-code'] ||
    req.headers['cf-ipcountry'] ||
    '';
  return String(raw).trim().toUpperCase() || null;
}

function isCountryAllowed(allowedCountriesStr, detectedCountry) {
  const policy = String(allowedCountriesStr || '*').trim().toUpperCase();
  if (!policy || policy === '*') return true;
  // 로컬/사내망 테스트 시 국가 헤더가 없으면 허용 (운영 ALB/WAF Geo 헤더 연동 시 적용)
  if (!detectedCountry || detectedCountry === 'XX' || detectedCountry === 'PRIVATE') return true;
  const allowedSet = new Set(policy.split(',').map((c) => c.trim()).filter(Boolean));
  return allowedSet.has(detectedCountry);
}

function checkIpBurstBlocked(ip) {
  const now = Date.now();
  const rec = ipRateWindow.get(ip);
  if (!rec || rec.resetAt <= now) {
    ipRateWindow.set(ip, { count: 1, resetAt: now + 60_000 });
    return false;
  }
  rec.count += 1;
  return rec.count > MAX_IP_ATTEMPTS_PER_MIN;
}

function parseSqlServerUrl(urlStr) {
  if (!urlStr) throw new Error('DATABASE_URL 환경변수가 설정되어 있지 않습니다.');
  const hostMatch = urlStr.match(/sqlserver:\/\/([^:;,]+)(?:[:,](\d+))?/i);
  const dbMatch = urlStr.match(/database=([^;]+)/i);
  const userMatch = urlStr.match(/user=([^;]+)/i);
  const pwdMatch = urlStr.match(/password=([^;]+)/i);
  if (!hostMatch || !dbMatch || !userMatch || !pwdMatch) {
    throw new Error('DATABASE_URL 형식이 올바르지 않습니다.');
  }
  return {
    server: hostMatch[1],
    port: hostMatch[2] ? Number(hostMatch[2]) : 1433,
    database: dbMatch[1],
    user: userMatch[1],
    password: pwdMatch[1],
    options: {
      encrypt: true,
      trustServerCertificate: true,
    },
    pool: { max: 10, min: 0, idleTimeoutMillis: 30000 },
    connectionTimeout: 10000,
    requestTimeout: 15000,
  };
}

let poolPromise = null;
let tableEnsured = false;

async function getDbPool() {
  if (!poolPromise) {
    const cfg = parseSqlServerUrl(process.env.DATABASE_URL);
    poolPromise = new sql.ConnectionPool(cfg).connect().catch((err) => {
      poolPromise = null;
      throw err;
    });
  }
  const pool = await poolPromise;
  // 운영 최소권한 원칙: 개발 환경 또는 AUTO_ENSURE_TABLE=true 일 때만 테이블 자동 생성
  const shouldEnsure =
    process.env.AUTO_ENSURE_TABLE === 'true' || process.env.NODE_ENV !== 'production';
  if (!tableEnsured && shouldEnsure) {
    try {
      await pool.request().query(`
        IF OBJECT_ID(N'dbo.DuksanBI_GlobalServiceAccess', N'U') IS NULL
        BEGIN
          CREATE TABLE dbo.DuksanBI_GlobalServiceAccess (
            [userId]          NVARCHAR(100)  NOT NULL,
            [canAccessPortal] BIT            NOT NULL CONSTRAINT DF_DuksanBI_GlobalServiceAccess_Portal DEFAULT (1),
            [canAccessBi]     BIT            NOT NULL CONSTRAINT DF_DuksanBI_GlobalServiceAccess_Bi     DEFAULT (0),
            [canAccessWms]    BIT            NOT NULL CONSTRAINT DF_DuksanBI_GlobalServiceAccess_Wms    DEFAULT (0),
            [remark]          NVARCHAR(500)  NULL,
            [updatedBy]       NVARCHAR(100)  NULL,
            [createdAt]       DATETIME2(7)   NOT NULL CONSTRAINT DF_DuksanBI_GlobalServiceAccess_CreatedAt DEFAULT (GETDATE()),
            [updatedAt]       DATETIME2(7)   NOT NULL CONSTRAINT DF_DuksanBI_GlobalServiceAccess_UpdatedAt DEFAULT (GETDATE()),
            CONSTRAINT PK_DuksanBI_GlobalServiceAccess PRIMARY KEY CLUSTERED ([userId] ASC)
          );
        END
      `);
    } catch {
      // 최소권한 SELECT 전용 계정인 경우 DDL 생략
    }
    tableEnsured = true;
  }
  return pool;
}

function getErpModeInfo() {
  const connectorUrl = (process.env.ERP_CONNECTOR_URL || '').trim();
  const gm = (process.env.GLOBAL_DATABASE_URL || '').match(/database=([^;]+)/i);
  const globalDbName = gm ? gm[1].trim() : null;
  const isGlobalDev = globalDbName ? /TEST|DEV/i.test(globalDbName) : false;
  if (connectorUrl) {
    return {
      mode: 'connector',
      dbName: 'NCP-CLOUD-GATEWAY',
      globalDbName,
      isDev: isGlobalDev,
      connectorUrl,
    };
  }
  const m = (process.env.DATABASE_URL || '').match(/database=([^;]+)/i);
  const dbName = m ? m[1].trim() : globalDbName || 'CLOUD-AUTH';
  const isDev = /TEST|DEV/i.test(dbName) || isGlobalDev;
  return { mode: process.env.DATABASE_URL ? 'direct' : 'cloud-only', dbName, globalDbName, isDev };
}

function getConfiguredUrls() {
  return {
    portal: (process.env.PORTAL_URL || 'http://192.168.200.65:3000/').trim(),
    bi: (process.env.BI_URL || 'http://192.168.200.65:3000').trim(),
    wms: (process.env.WMS_URL || 'http://220.88.54.66:28080/').trim(),
  };
}

function signHmac(value) {
  return createHmac('sha256', getAuthSecret()).update(value).digest('base64url');
}

function createSignedPayload(payloadObj) {
  const encoded = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  return `${encoded}.${signHmac(encoded)}`;
}

function verifySignedPayload(token) {
  if (!token || !token.includes('.')) return null;
  const [encoded, signature] = token.split('.');
  if (!encoded || !signature) return null;
  const expected = signHmac(encoded);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!payload?.expiresAt || payload.expiresAt < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

function createSessionToken(user) {
  const ttl = user.accountType === 'PARTNER' ? PARTNER_SESSION_TTL_SECONDS : SESSION_TTL_SECONDS;
  return {
    ttl,
    token: createSignedPayload({
      type: 'session',
      user,
      expiresAt: Date.now() + ttl * 1000,
    }),
  };
}

function verifySessionToken(token) {
  const payload = verifySignedPayload(token);
  if (!payload || payload.type !== 'session' || !payload?.user?.userId) return null;
  return payload;
}

function createMfaChallengeToken(user) {
  return createSignedPayload({
    type: 'mfa_challenge',
    user,
    expiresAt: Date.now() + MFA_CHALLENGE_TTL_MS,
  });
}

function verifyMfaChallengeToken(token) {
  const payload = verifySignedPayload(token);
  if (!payload || payload.type !== 'mfa_challenge' || !payload?.user?.userId) return null;
  return payload;
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const map = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      map[k] = decodeURIComponent(v);
    } catch {
      map[k] = v;
    }
  }
  return map;
}

function isLocked(key) {
  const rec = loginAttempts.get(key);
  if (!rec) return false;
  if (rec.lockedUntil && rec.lockedUntil > Date.now()) return true;
  if (rec.lockedUntil && rec.lockedUntil <= Date.now()) {
    loginAttempts.delete(key);
  }
  return false;
}

function recordFail(key) {
  const rec = loginAttempts.get(key) || { count: 0, lockedUntil: 0 };
  rec.count += 1;
  if (rec.count >= MAX_FAILS) {
    rec.lockedUntil = Date.now() + LOCK_MS;
  }
  loginAttempts.set(key, rec);
}

function clearFail(key) {
  loginAttempts.delete(key);
}

// --- 사내 방화벽 커넥터(NCP IPsec / mTLS 터널 경유) 호출 ---
async function callOnPremConnector(endpointPath, bodyObj) {
  const baseUrl = (process.env.ERP_CONNECTOR_URL || '').trim().replace(/\/+$/, '');
  const secret = (process.env.ERP_CONNECTOR_SECRET || '').trim();
  if (!baseUrl || !secret) {
    throw new Error('ERP_CONNECTOR_URL 또는 ERP_CONNECTOR_SECRET이 설정되지 않았습니다.');
  }
  const timestamp = String(Date.now());
  const rawBody = JSON.stringify(bodyObj || {});
  const signature = createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`${baseUrl}${endpointPath}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Connector-Timestamp': timestamp,
        'X-Connector-Signature': signature,
      },
      body: rawBody,
      signal: controller.signal,
    });
    const data = await res.json();
    return { status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

async function authenticateErpAccount(userId, password) {
  const erpInfo = getErpModeInfo();
  if (erpInfo.mode === 'connector') {
    const { status, data } = await callOnPremConnector('/internal/erp-verify', { userId, password });
    if (status === 401 || !data?.ok) return null;
    if (status !== 200) throw new Error(data?.error || 'Connector error');
    return {
      user: {
        userId: data.user.userId,
        userName: data.user.userName,
        empSeq: Number(data.user.empSeq || 0),
        accountType: 'ERP',
        countryCode: 'KR',
        partnerCustSeq: null,
        partnerName: null,
      },
      permissions: data.permissions,
    };
  }

  if (erpInfo.mode === 'direct') {
    const pool = await getDbPool();
    const spRes = await pool
      .request()
      .input('InputUserid', sql.NVarChar(100), userId)
      .input('InputPWD', sql.NVarChar(200), password)
      .input('UserName', sql.NVarChar(100), '')
      .input('IsReturn', sql.Int, 1)
      .query(`
        EXEC [dbo].[DuksanBI_USER]
          @InputUserid = @InputUserid,
          @InputPWD = @InputPWD,
          @UserName = @UserName,
          @IsReturn = @IsReturn
      `);

    const row = spRes.recordset?.[0];
    if (!row || Number(row.LoginStatus) !== 1) return null;

    const cleanId = String(row.UserId || userId).trim();
    const permissions = await loadErpPermissionsDirect(pool, cleanId);
    return {
      user: {
        userId: cleanId,
        userName: String(row.UserName || row.UserId || userId).trim(),
        empSeq: Number(row.EmpSeq || 0),
        accountType: 'ERP',
        countryCode: 'KR',
        partnerCustSeq: null,
        partnerName: null,
      },
      permissions,
    };
  }

  return null;
}

async function loadErpPermissionsDirect(pool, userId) {
  const cleanId = String(userId || '').trim();

  // 0) ERP _TCAUser 기본 성명·사번코드 조회 (Google OAuth 연동 로그인 시 실명 자동 매핑)
  let erpUserName = null;
  let erpEmpSeq = 0;
  try {
    const uRes = await pool
      .request()
      .input('userId', sql.NVarChar(100), cleanId)
      .query(`
        IF OBJECT_ID(N'dbo._TCAUser', N'U') IS NOT NULL
        BEGIN
          SELECT TOP 1 [UserId], [UserName], [EmpSeq]
          FROM dbo._TCAUser
          WHERE [UserId] = @userId;
        END
      `);
    const uRow = uRes.recordset?.[0];
    if (uRow) {
      erpUserName = uRow.UserName ? String(uRow.UserName).trim() : null;
      erpEmpSeq = Number(uRow.EmpSeq || 0);
    }
  } catch {
    // _TCAUser 직접 SELECT 권한이 없는 경우 생략
  }

  // 1) DUKSAN-Portal의 IT팀(GRP_IT) / 시스템운영(GRP_SYSTEM) 그룹 소속 여부 확인
  let isErpAdminGroup = false;
  try {
    const grpRes = await pool
      .request()
      .input('userId', sql.NVarChar(100), cleanId)
      .query(`
        IF OBJECT_ID(N'dbo.DuksanPortal_UserGroupAssignment', N'U') IS NOT NULL
           AND OBJECT_ID(N'dbo.DuksanPortal_PermissionGroup', N'U') IS NOT NULL
        BEGIN
          SELECT TOP 1 pg.code AS groupCode
          FROM dbo.DuksanPortal_UserGroupAssignment uga
          INNER JOIN dbo.DuksanPortal_PermissionGroup pg ON pg.id = uga.groupId
          WHERE uga.userId = @userId AND pg.code IN (N'GRP_IT', N'GRP_SYSTEM');
        END
        ELSE IF OBJECT_ID(N'dbo.DuksanBI_UserGroupAssignment', N'U') IS NOT NULL
           AND OBJECT_ID(N'dbo.DuksanBI_PermissionGroup', N'U') IS NOT NULL
        BEGIN
          SELECT TOP 1 pg.code AS groupCode
          FROM dbo.DuksanBI_UserGroupAssignment uga
          INNER JOIN dbo.DuksanBI_PermissionGroup pg ON pg.id = uga.groupId
          WHERE uga.userId = @userId AND pg.code IN (N'GRP_IT', N'GRP_SYSTEM');
        END
      `);
    isErpAdminGroup = Boolean(grpRes.recordset?.length > 0);
  } catch {
    // 그룹 테이블 접근 권한이 없는 최소권한 DB 계정인 경우 무시
  }

  // 2) DuksanPortal_GlobalServiceAccess 우선 조회 후 DuksanBI_GlobalServiceAccess 폴백
  const res = await pool
    .request()
    .input('userId', sql.NVarChar(100), cleanId)
    .query(`
      IF OBJECT_ID(N'dbo.DuksanPortal_GlobalServiceAccess', N'U') IS NOT NULL
      BEGIN
        SELECT TOP 1 [userId], [canAccessPortal], [canAccessBi], [canAccessWms], [remark], [updatedAt]
        FROM dbo.DuksanPortal_GlobalServiceAccess
        WHERE [userId] = @userId;
      END
      IF @@ROWCOUNT = 0 AND OBJECT_ID(N'dbo.DuksanBI_GlobalServiceAccess', N'U') IS NOT NULL
      BEGIN
        SELECT TOP 1 [userId], [canAccessPortal], [canAccessBi], [canAccessWms], [remark], [updatedAt]
        FROM dbo.DuksanBI_GlobalServiceAccess
        WHERE [userId] = @userId;
      END
    `);

  const rows = (res.recordsets || []).find((rs) => rs && rs.length > 0) || res.recordset || [];
  if (rows.length > 0) {
    const row = rows[0];
    return {
      portal: Boolean(row.canAccessPortal),
      bi: Boolean(row.canAccessBi),
      wms: Boolean(row.canAccessWms),
      configured: true,
      isErpAdminGroup,
      erpUserName,
      erpEmpSeq,
      remark: row.remark || null,
      updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : null,
    };
  }

  const isPrivilegedDefault = isErpAdminGroup || isConfiguredAdminId(cleanId);
  return {
    portal: true,
    bi: isPrivilegedDefault,
    wms: isPrivilegedDefault,
    configured: false,
    isErpAdminGroup,
    erpUserName,
    erpEmpSeq,
    remark: null,
    updatedAt: null,
  };
}

async function loadLivePermissionsForUser(sessionUser) {
  if (sessionUser.accountType === 'GLOBAL_STAFF' || sessionUser.accountType === 'PARTNER') {
    const gUser = await globalStore.findGlobalUser(sessionUser.userId);
    if (!gUser) {
      return { portal: false, bi: false, wms: false, configured: true, mfaEnabled: false };
    }
    return {
      portal: Boolean(gUser.can_access_portal),
      bi: Boolean(gUser.can_access_bi),
      wms: Boolean(gUser.can_access_wms),
      configured: true,
      remark: gUser.remark || null,
      updatedAt: gUser.updated_at,
      mfaEnabled: Boolean(gUser.mfa_enabled),
    };
  }

  // ERP 계정 실시간 권한 조회
  const erpProfile = await globalStore.getErpSecurityProfile(sessionUser.userId);
  const mfaEnabled = Boolean(erpProfile?.mfa_enabled);
  const erpInfo = getErpModeInfo();

  if (erpInfo.mode === 'connector') {
    const { status, data } = await callOnPremConnector('/internal/erp-permissions', {
      userId: sessionUser.userId,
    });
    if (status === 200 && data?.ok) {
      return { ...data.permissions, mfaEnabled };
    }
    throw new Error('ERP 권한 커넥터 응답 오류');
  }

  if (erpInfo.mode === 'direct') {
    const pool = await getDbPool();
    const perms = await loadErpPermissionsDirect(pool, sessionUser.userId);
    return { ...perms, mfaEnabled };
  }

  return { portal: false, bi: false, wms: false, configured: false, mfaEnabled };
}

function buildAuthorizedServices(permissions) {
  const urls = getConfiguredUrls();
  return {
    portal: {
      allowed: Boolean(permissions.portal),
      url: permissions.portal ? urls.portal : null,
    },
    bi: {
      allowed: Boolean(permissions.bi),
      url: permissions.bi ? urls.bi : null,
    },
    wms: {
      allowed: Boolean(permissions.wms),
      url: permissions.wms ? urls.wms : null,
    },
  };
}

function probeTcpPort(targetUrlStr, timeoutMs = 2200) {
  return new Promise((resolve) => {
    try {
      const parsed = new URL(targetUrlStr);
      const port = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
      const host = parsed.hostname;
      const start = Date.now();
      const socket = net.createConnection({ host, port });

      const finish = (online) => {
        socket.destroy();
        resolve({ online, latencyMs: online ? Date.now() - start : null });
      };

      socket.setTimeout(timeoutMs);
      socket.once('connect', () => finish(true));
      socket.once('timeout', () => finish(false));
      socket.once('error', () => finish(false));
    } catch {
      resolve({ online: false, latencyMs: null });
    }
  });
}

async function getServicesHealth() {
  if (healthCache.payload && healthCache.expiresAt > Date.now()) {
    return { ...healthCache.payload, serverTimeUtc: new Date().toISOString() };
  }
  const urls = getConfiguredUrls();
  const [portal, bi, wms] = await Promise.all([
    probeTcpPort(urls.portal),
    probeTcpPort(urls.bi),
    probeTcpPort(urls.wms),
  ]);
  const payload = { services: { portal, bi, wms } };
  healthCache = { expiresAt: Date.now() + 15_000, payload };
  return { ...payload, serverTimeUtc: new Date().toISOString() };
}

async function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > 16 * 1024) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, payload, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

function isHttpsReq(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

function buildCookieHeader(req, name, value, maxAge, includeDomain = false) {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  const cookieDomain = (process.env.COOKIE_DOMAIN || '').trim();
  if (includeDomain && cookieDomain) parts.push(`Domain=${cookieDomain}`);
  if (isHttpsReq(req)) parts.push('Secure');
  return parts.join('; ');
}

function buildSessionCookieHeader(req, token, maxAge) {
  return buildCookieHeader(req, SESSION_COOKIE, token, maxAge, true);
}

function sendRedirect(res, location, setCookies = []) {
  const headers = {
    Location: location,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  if (setCookies.length > 0) {
    headers['Set-Cookie'] = setCookies;
  }
  res.writeHead(302, headers);
  res.end();
}

function isPlaceholderEnv(val) {
  if (!val) return true;
  return /^<.*>$|^YOUR_|^CHANGE_THIS|발급받은-/i.test(val);
}

function isConfiguredAdminId(userId) {
  const cleanId = String(userId || '').trim().toLowerCase();
  if (!cleanId) return false;
  const configured = String(process.env.ADMIN_USER_IDS || '')
    .split(',')
    .map((id) => id.trim().toLowerCase())
    .filter(Boolean);
  return configured.includes(cleanId);
}

async function isAdminSessionUser(user, permissions = null) {
  if (!user || !user.userId) return false;
  const cleanId = String(user.userId).trim().toLowerCase();

  // 1) .env의 ADMIN_USER_IDS에 명시된 사번/계정 (예: ADMIN_USER_IDS="000000")
  if (isConfiguredAdminId(cleanId)) {
    if (!cleanId.includes('@') && user.accountType !== 'ERP') return false;
    return true;
  }

  // 2) 본사 ERP 계정인 경우: 글로벌 인증 DB 관리자 지정 여부 또는 DUKSAN-Portal의 GRP_IT / GRP_SYSTEM 소속 여부
  if (user.accountType === 'ERP') {
    const erpProf = await globalStore.getErpSecurityProfile(user.userId);
    if (erpProf?.is_admin) return true;
    if (permissions?.isErpAdminGroup || user.isErpAdminGroup) return true;
  }

  return false;
}

async function requireAdminSession(req, res) {
  const cookies = parseCookies(req);
  const session = verifySessionToken(cookies[SESSION_COOKIE]);
  if (!session) {
    sendJson(res, 401, { ok: false, errorCode: 'UNAUTHENTICATED', error: '로그인이 필요합니다.' });
    return null;
  }
  if (await isAdminSessionUser(session.user)) {
    return session;
  }
  if (session.user.accountType === 'ERP') {
    try {
      const perms = await loadLivePermissionsForUser(session.user);
      if (await isAdminSessionUser(session.user, perms)) {
        return session;
      }
    } catch {
      // DB 오류 시 false 처리
    }
  }
  sendJson(res, 403, {
    ok: false,
    errorCode: 'ADMIN_FORBIDDEN',
    error: '관리자 권한이 필요합니다. (IT/시스템 관리 그룹 또는 .env ADMIN_USER_IDS 등록 필요)',
  });
  return null;
}

function isValidEmailFormat(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || '').trim());
}

function getGoogleOAuthConfig(req) {
  const clientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = (process.env.GOOGLE_CLIENT_SECRET || '').trim();
  const configuredRedirect = (process.env.GOOGLE_REDIRECT_URI || '').trim();
  const proto = isHttpsReq(req) ? 'https' : 'http';
  const host = req.headers.host || `localhost:${PORT}`;
  const redirectUri = configuredRedirect || `${proto}://${host}/api/auth/google/callback`;
  const enabled =
    !isPlaceholderEnv(clientId) &&
    !isPlaceholderEnv(clientSecret) &&
    clientId.length > 10 &&
    clientSecret.length > 8;
  return { enabled, clientId, clientSecret, redirectUri };
}

createServer(async (req, res) => {
  try {
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = urlObj.pathname;

  // --- 0. OIDC / SSO JWKS 공개키 엔드포인트 (하위 시스템 Portal · BI · WMS 검증용) ---
  if (pathname === '/.well-known/jwks.json' && req.method === 'GET') {
    const { publicJwk } = await getSsoKeyPair(globalStore);
    return sendJson(res, 200, { keys: [publicJwk] });
  }

  // --- 1. 실시간 하위 서비스 헬스체크 & 한국 본사 기준 시각 ---
  if (pathname === '/api/services/health' && req.method === 'GET') {
    const health = await getServicesHealth();
    return sendJson(res, 200, { ok: true, ...health });
  }

  // --- 2. Forward Auth 게이트키퍼 (Nginx auth_request / Caddy forward_auth 연동) ---
  if (pathname === '/api/auth/verify' && req.method === 'GET') {
    const targetService = String(urlObj.searchParams.get('service') || 'portal').toLowerCase();
    if (!['portal', 'bi', 'wms'].includes(targetService)) {
      return sendJson(res, 400, { ok: false, error: 'INVALID_SERVICE' });
    }
    const cookies = parseCookies(req);
    const session = verifySessionToken(cookies[SESSION_COOKIE]);
    if (!session) {
      return sendJson(res, 401, { ok: false, error: 'UNAUTHENTICATED' });
    }
    try {
      const permissions = await loadLivePermissionsForUser(session.user);
      if (!permissions[targetService]) {
        return sendJson(res, 403, { ok: false, error: 'FORBIDDEN_SERVICE' });
      }
      return sendJson(
        res,
        200,
        { ok: true, user: session.user },
        {
          'X-Duksan-User-Id': encodeURIComponent(session.user.userId),
          'X-Duksan-Account-Type': session.user.accountType || 'ERP',
          'X-Duksan-Emp-Seq': String(session.user.empSeq || 0),
          'X-Duksan-Cust-Seq': String(session.user.partnerCustSeq || ''),
        }
      );
    } catch {
      return sendJson(res, 503, { ok: false, error: 'AUTH_BACKEND_UNAVAILABLE' });
    }
  }

  // --- 3. API: 현재 세션 및 실시간 권한 조회 ---
  if (pathname === '/api/auth/me' && req.method === 'GET') {
    const cookies = parseCookies(req);
    const session = verifySessionToken(cookies[SESSION_COOKIE]);
    const erpMeta = getErpModeInfo();
    const googleCfg = getGoogleOAuthConfig(req);
    if (!session) {
      const pendingOauthMfa = cookies[OAUTH_MFA_COOKIE]
        ? verifyMfaChallengeToken(cookies[OAUTH_MFA_COOKIE])
        : null;
      return sendJson(res, 200, {
        authenticated: false,
        googleAuthEnabled: googleCfg.enabled,
        mfaRequired: Boolean(pendingOauthMfa),
        mfaToken: pendingOauthMfa ? cookies[OAUTH_MFA_COOKIE] : null,
        dbName: erpMeta.dbName,
        globalDbName: erpMeta.globalDbName,
        isDevDb: erpMeta.isDev,
        serverTimeUtc: new Date().toISOString(),
      });
    }

    try {
      const permissions = await loadLivePermissionsForUser(session.user);
      const services = buildAuthorizedServices(permissions);
      return sendJson(res, 200, {
        authenticated: true,
        isAdmin: await isAdminSessionUser(session.user, permissions),
        googleAuthEnabled: googleCfg.enabled,
        user: session.user,
        permissions,
        services,
        mfaEnabled: Boolean(permissions.mfaEnabled),
        dbName: erpMeta.dbName,
        globalDbName: erpMeta.globalDbName,
        isDevDb: erpMeta.isDev,
        serverTimeUtc: new Date().toISOString(),
      });
    } catch (err) {
      console.error('[/api/auth/me] Error:', err?.message || err);
      return sendJson(res, 500, {
        authenticated: false,
        errorCode: 'PERM_QUERY_ERROR',
        error: '권한 조회 중 오류가 발생했습니다.',
      });
    }
  }

  // --- 3-B. API: 표준 Google OAuth 2.0 + PKCE 로그인 시작 (외부 JS SDK 0개 — 중국 GFW 영향 없음) ---
  if (pathname === '/api/auth/google' && req.method === 'GET') {
    const clientIp = getClientIp(req);
    if (checkIpBurstBlocked(clientIp)) {
      return sendRedirect(res, '/?oauth_error=RATE_LIMITED');
    }

    const cfg = getGoogleOAuthConfig(req);
    if (!cfg.enabled) {
      return sendRedirect(res, '/?oauth_error=GOOGLE_NOT_CONFIGURED');
    }

    // 로컬 테스트 시 127.0.0.1 <-> localhost 쿠키 도메인 불일치(state mismatch) 자동 보정
    try {
      const redirectTarget = new URL(cfg.redirectUri);
      const reqHost = String(req.headers.host || '').toLowerCase();
      const targetHost = redirectTarget.host.toLowerCase();
      const isLoopbackPair =
        (reqHost.startsWith('127.0.0.1:') && targetHost.startsWith('localhost:')) ||
        (reqHost.startsWith('localhost:') && targetHost.startsWith('127.0.0.1:'));
      if (isLoopbackPair && reqHost.split(':')[1] === targetHost.split(':')[1]) {
        return sendRedirect(res, `${redirectTarget.protocol}//${redirectTarget.host}/api/auth/google`);
      }
    } catch {
      // redirectUri 파싱 실패 시 기본 진행
    }

    const state = randomBytes(24).toString('base64url');
    const codeVerifier = randomBytes(32).toString('base64url');
    const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');

    const oauthCookieToken = createSignedPayload({
      type: 'google_oauth',
      state,
      codeVerifier,
      redirectUri: cfg.redirectUri,
      expiresAt: Date.now() + GOOGLE_OAUTH_TTL_SECONDS * 1000,
    });

    const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authUrl.searchParams.set('client_id', cfg.clientId);
    authUrl.searchParams.set('redirect_uri', cfg.redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', 'openid email profile');
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('code_challenge', codeChallenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('prompt', 'select_account');

    return sendRedirect(res, authUrl.toString(), [
      buildCookieHeader(req, GOOGLE_OAUTH_COOKIE, oauthCookieToken, GOOGLE_OAUTH_TTL_SECONDS),
    ]);
  }

  // --- 3-C. API: 표준 Google OAuth 2.0 콜백 검증 및 사전 등록 계정 세션 발급 ---
  if (pathname === '/api/auth/google/callback' && req.method === 'GET') {
    const clientIp = getClientIp(req);
    const clientCountry = getClientCountry(req);
    const clearOauthCookie = buildCookieHeader(req, GOOGLE_OAUTH_COOKIE, '', 0);

    const oauthErr = urlObj.searchParams.get('error');
    if (oauthErr) {
      const code = oauthErr === 'access_denied' ? 'GOOGLE_CANCELLED' : 'GOOGLE_OAUTH_FAILED';
      return sendRedirect(res, `/?oauth_error=${code}`, [clearOauthCookie]);
    }

    const code = String(urlObj.searchParams.get('code') || '').trim();
    const state = String(urlObj.searchParams.get('state') || '').trim();
    const cookies = parseCookies(req);
    const savedOauth = verifySignedPayload(cookies[GOOGLE_OAUTH_COOKIE]);

    if (
      !code ||
      !state ||
      !savedOauth ||
      savedOauth.type !== 'google_oauth' ||
      savedOauth.state !== state
    ) {
      return sendRedirect(res, '/?oauth_error=GOOGLE_STATE_MISMATCH', [clearOauthCookie]);
    }

    const cfg = getGoogleOAuthConfig(req);
    if (!cfg.enabled) {
      return sendRedirect(res, '/?oauth_error=GOOGLE_NOT_CONFIGURED', [clearOauthCookie]);
    }

    try {
      // 1) Authorization Code + PKCE -> Access Token 교환
      const tokenController = new AbortController();
      const tokenTimer = setTimeout(() => tokenController.abort(), 8000);
      let tokenData;
      try {
        const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code,
            client_id: cfg.clientId,
            client_secret: cfg.clientSecret,
            redirect_uri: savedOauth.redirectUri || cfg.redirectUri,
            grant_type: 'authorization_code',
            code_verifier: savedOauth.codeVerifier,
          }).toString(),
          signal: tokenController.signal,
        });
        tokenData = await tokenRes.json();
        if (!tokenRes.ok || !tokenData?.access_token) {
          throw new Error(tokenData?.error_description || tokenData?.error || 'Token exchange failed');
        }
      } finally {
        clearTimeout(tokenTimer);
      }

      // 2) OIDC UserInfo 엔드포인트로 검증된 Google 이메일 조회
      const infoController = new AbortController();
      const infoTimer = setTimeout(() => infoController.abort(), 8000);
      let userInfo;
      try {
        const infoRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
          headers: { Authorization: `Bearer ${tokenData.access_token}` },
          signal: infoController.signal,
        });
        userInfo = await infoRes.json();
        if (!infoRes.ok || !userInfo?.email) {
          throw new Error('Failed to fetch Google userinfo');
        }
      } finally {
        clearTimeout(infoTimer);
      }

      if (userInfo.email_verified !== true) {
        await globalStore.recordAudit({
          eventType: 'GOOGLE_LOGIN_FAIL',
          userId: String(userInfo.email || ''),
          accountType: 'GOOGLE',
          clientIp,
          countryCode: clientCountry,
          detail: 'Email not verified by Google',
        });
        return sendRedirect(res, '/?oauth_error=GOOGLE_EMAIL_UNVERIFIED', [clearOauthCookie]);
      }

      const verifiedEmail = String(userInfo.email).trim().toLowerCase();
      let authUser = null;
      let allowedCountries = '*';
      let mfaEnabled = false;
      let totpSecret = null;

      // 3-A) 글로벌 계정(GLOBAL_STAFF / PARTNER) 이메일 또는 google_email 매칭 확인
      const globalAccount = await globalStore.findGlobalUserByGoogleEmail(verifiedEmail);
      if (globalAccount) {
        authUser = {
          userId: globalAccount.user_id,
          userName: globalAccount.user_name || userInfo.name || globalAccount.user_id,
          email: verifiedEmail,
          empSeq: 0,
          accountType: globalAccount.account_type,
          countryCode: globalAccount.country_code,
          partnerCustSeq: globalAccount.partner_cust_seq || null,
          partnerName: globalAccount.partner_name || null,
        };
        allowedCountries = globalAccount.allowed_countries || '*';
        mfaEnabled = Boolean(globalAccount.mfa_enabled);
        totpSecret = globalAccount.totp_secret;
      } else {
        // 3-B) 본사 ERP 보안 프로필에 사전 연동된 Google 이메일 확인
        const erpProfile = await globalStore.findErpProfileByGoogleEmail(verifiedEmail);
        if (erpProfile) {
          authUser = {
            userId: erpProfile.user_id,
            userName: erpProfile.user_name || userInfo.name || erpProfile.user_id,
            email: verifiedEmail,
            empSeq: Number(erpProfile.emp_seq || 0),
            accountType: 'ERP',
            countryCode: 'KR',
            partnerCustSeq: null,
            partnerName: null,
          };
          // ERP DB/커넥터 연결 및 권한·실명 유효성 확인
          const erpPerms = await loadLivePermissionsForUser(authUser);
          if (!erpProfile.user_name && erpPerms.erpUserName) {
            authUser.userName = erpPerms.erpUserName;
          }
          if (!authUser.empSeq && erpPerms.erpEmpSeq) {
            authUser.empSeq = erpPerms.erpEmpSeq;
          }
          allowedCountries = erpProfile.allowed_countries || '*';
          mfaEnabled = Boolean(erpProfile.mfa_enabled);
          totpSecret = erpProfile.totp_secret;
        }
      }

      if (!authUser) {
        await globalStore.recordAudit({
          eventType: 'GOOGLE_LOGIN_DENIED',
          userId: verifiedEmail,
          accountType: 'GOOGLE',
          clientIp,
          countryCode: clientCountry,
          detail: 'Unregistered Google email',
        });
        return sendRedirect(
          res,
          `/?oauth_error=GOOGLE_ACCOUNT_NOT_REGISTERED&email=${encodeURIComponent(verifiedEmail)}`,
          [clearOauthCookie]
        );
      }

      // 4) 국가별 접속 허용 정책 검증
      if (!isCountryAllowed(allowedCountries, clientCountry)) {
        await globalStore.recordAudit({
          eventType: 'COUNTRY_BLOCKED',
          userId: authUser.userId,
          accountType: authUser.accountType,
          clientIp,
          countryCode: clientCountry,
          detail: `Google OAuth (${verifiedEmail}), Allowed=${allowedCountries}`,
        });
        return sendRedirect(res, '/?oauth_error=COUNTRY_NOT_ALLOWED', [clearOauthCookie]);
      }

      // 5) TOTP 2차 인증(MFA) 활성화 계정이면 OTP 입력 단계로 연결
      if (mfaEnabled && totpSecret) {
        const mfaToken = createMfaChallengeToken(authUser);
        await globalStore.recordAudit({
          eventType: 'MFA_REQUIRED',
          userId: authUser.userId,
          accountType: authUser.accountType,
          clientIp,
          countryCode: clientCountry,
          detail: `Google OAuth (${verifiedEmail})`,
        });
        return sendRedirect(res, '/', [
          clearOauthCookie,
          buildCookieHeader(req, OAUTH_MFA_COOKIE, mfaToken, GOOGLE_OAUTH_TTL_SECONDS),
        ]);
      }

      // 6) 통합 세션 쿠키 발급 완료
      const { token, ttl } = createSessionToken(authUser);
      await globalStore.recordAudit({
        eventType: 'GOOGLE_LOGIN_OK',
        userId: authUser.userId,
        accountType: authUser.accountType,
        clientIp,
        countryCode: clientCountry,
        detail: verifiedEmail,
      });

      return sendRedirect(res, '/', [
        clearOauthCookie,
        buildCookieHeader(req, OAUTH_MFA_COOKIE, '', 0),
        buildSessionCookieHeader(req, token, ttl),
      ]);
    } catch (err) {
      console.error('[/api/auth/google/callback] Error:', err?.message || err);
      return sendRedirect(res, '/?oauth_error=GOOGLE_OAUTH_FAILED', [clearOauthCookie]);
    }
  }

  // --- 4. API: 통합 로그인 (ERP 임직원 + 비ERP 해외 현지 직원 · 바이어) ---
  if (pathname === '/api/auth/login' && req.method === 'POST') {
    const clientIp = getClientIp(req);
    const clientCountry = getClientCountry(req);

    if (checkIpBurstBlocked(clientIp)) {
      return sendJson(res, 429, {
        ok: false,
        errorCode: 'RATE_LIMITED',
        error: '요청이 너무 많습니다. 1분 후 다시 시도해 주세요.',
      });
    }

    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      return sendJson(res, 400, { ok: false, errorCode: 'INVALID_REQUEST', error: '잘못된 요청 형식입니다.' });
    }

    const userId = String(body.userId || '').trim();
    const password = String(body.password || '');
    if (!userId) {
      return sendJson(res, 400, { ok: false, errorCode: 'EMPTY_USER_ID', error: '사용자 ID를 입력해 주세요.' });
    }

    const compositeLockKey = `${clientIp}:${userId.toLowerCase()}`;
    if (isLocked(compositeLockKey)) {
      return sendJson(res, 429, {
        ok: false,
        errorCode: 'ACCOUNT_LOCKED',
        error: '로그인 5회 연속 실패로 현재 접속 환경에서 5분간 잠겼습니다.',
      });
    }

    try {
      let authUser = null;
      let permissions = null;
      let allowedCountries = '*';
      let mfaEnabled = false;
      let totpSecret = null;

      // 4-1) 클라우드 비ERP 글로벌 계정(해외 현지 직원 · 해외 바이어) 우선 확인
      const globalAccount = await globalStore.findGlobalUser(userId);
      if (globalAccount) {
        if (!verifyPassword(password, globalAccount.password_hash)) {
          recordFail(compositeLockKey);
          await globalStore.recordAudit({
            eventType: 'LOGIN_FAIL',
            userId,
            accountType: globalAccount.account_type,
            clientIp,
            countryCode: clientCountry,
            detail: 'Password mismatch (global account)',
          });
          return sendJson(res, 401, {
            ok: false,
            errorCode: 'INVALID_CREDENTIALS',
            error: '아이디 또는 비밀번호가 일치하지 않습니다.',
          });
        }

        authUser = {
          userId: globalAccount.user_id,
          userName: globalAccount.user_name,
          empSeq: 0,
          accountType: globalAccount.account_type,
          countryCode: globalAccount.country_code,
          partnerCustSeq: globalAccount.partner_cust_seq || null,
          partnerName: globalAccount.partner_name || null,
        };
        permissions = {
          portal: Boolean(globalAccount.can_access_portal),
          bi: Boolean(globalAccount.can_access_bi),
          wms: Boolean(globalAccount.can_access_wms),
          configured: true,
        };
        allowedCountries = globalAccount.allowed_countries || '*';
        mfaEnabled = Boolean(globalAccount.mfa_enabled);
        totpSecret = globalAccount.totp_secret;
      } else {
        // 4-2) 본사 영림원 ERP 계정 검증 (사내 커넥터 터널 또는 직접 DB)
        const erpResult = await authenticateErpAccount(userId, password);
        if (!erpResult) {
          recordFail(compositeLockKey);
          await globalStore.recordAudit({
            eventType: 'LOGIN_FAIL',
            userId,
            accountType: 'ERP',
            clientIp,
            countryCode: clientCountry,
            detail: 'Invalid credentials',
          });
          return sendJson(res, 401, {
            ok: false,
            errorCode: 'INVALID_CREDENTIALS',
            error: '아이디 또는 비밀번호가 일치하지 않습니다.',
          });
        }
        authUser = erpResult.user;
        permissions = erpResult.permissions;

        const erpSec = await globalStore.getErpSecurityProfile(authUser.userId);
        if (erpSec) {
          allowedCountries = erpSec.allowed_countries || '*';
          mfaEnabled = Boolean(erpSec.mfa_enabled);
          totpSecret = erpSec.totp_secret;
        }
      }

      // 4-3) 국가별 접속 허용 정책 검증
      if (!isCountryAllowed(allowedCountries, clientCountry)) {
        await globalStore.recordAudit({
          eventType: 'COUNTRY_BLOCKED',
          userId: authUser.userId,
          accountType: authUser.accountType,
          clientIp,
          countryCode: clientCountry,
          detail: `Allowed=${allowedCountries}`,
        });
        return sendJson(res, 403, {
          ok: false,
          errorCode: 'COUNTRY_NOT_ALLOWED',
          error: '현재 국가에서는 해당 계정의 접속이 허용되지 않습니다. 관리자에게 해외 접속 승인을 요청하세요.',
        });
      }

      clearFail(compositeLockKey);

      // 4-4) TOTP 2차 인증(MFA) 활성화 계정이면 2단계 OTP 챌린지 반환
      if (mfaEnabled && totpSecret) {
        const mfaToken = createMfaChallengeToken(authUser);
        await globalStore.recordAudit({
          eventType: 'MFA_REQUIRED',
          userId: authUser.userId,
          accountType: authUser.accountType,
          clientIp,
          countryCode: clientCountry,
        });
        return sendJson(res, 200, {
          ok: true,
          mfaRequired: true,
          mfaToken,
          user: { userId: authUser.userId, userName: authUser.userName, accountType: authUser.accountType },
        });
      }

      const services = buildAuthorizedServices(permissions);
      const { token, ttl } = createSessionToken(authUser);
      const erpMeta = getErpModeInfo();

      await globalStore.recordAudit({
        eventType: 'LOGIN_OK',
        userId: authUser.userId,
        accountType: authUser.accountType,
        clientIp,
        countryCode: clientCountry,
      });

      return sendJson(
        res,
        200,
        {
          ok: true,
          mfaRequired: false,
          isAdmin: await isAdminSessionUser(authUser, permissions),
          googleAuthEnabled: getGoogleOAuthConfig(req).enabled,
          user: authUser,
          permissions,
          services,
          mfaEnabled: false,
          dbName: erpMeta.dbName,
          globalDbName: erpMeta.globalDbName,
          isDevDb: erpMeta.isDev,
          serverTimeUtc: new Date().toISOString(),
        },
        { 'Set-Cookie': buildSessionCookieHeader(req, token, ttl) }
      );
    } catch (err) {
      console.error('[/api/auth/login] Error:', err?.message || err);
      return sendJson(res, 500, {
        ok: false,
        errorCode: 'AUTH_SERVER_ERROR',
        error: '인증 서버에 연결할 수 없습니다. 전산 담당자에게 문의하세요.',
      });
    }
  }

  // --- 5. API: TOTP 2차 인증(MFA) 검증 완료 및 세션 발급 ---
  if (pathname === '/api/auth/mfa/verify' && req.method === 'POST') {
    const clientIp = getClientIp(req);
    const clientCountry = getClientCountry(req);
    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      return sendJson(res, 400, { ok: false, errorCode: 'INVALID_REQUEST', error: '잘못된 요청입니다.' });
    }

    const challenge = verifyMfaChallengeToken(String(body.mfaToken || ''));
    if (!challenge) {
      return sendJson(res, 401, {
        ok: false,
        errorCode: 'MFA_EXPIRED',
        error: '2차 인증 유효 시간이 만료되었습니다. 다시 로그인해 주세요.',
      });
    }

    const authUser = challenge.user;
    const lockKey = `mfa:${clientIp}:${authUser.userId.toLowerCase()}`;
    if (isLocked(lockKey)) {
      return sendJson(res, 429, {
        ok: false,
        errorCode: 'ACCOUNT_LOCKED',
        error: '인증 코드 5회 오류로 5분간 잠겼습니다.',
      });
    }

    const totpSecret =
      authUser.accountType === 'ERP'
        ? (await globalStore.getErpSecurityProfile(authUser.userId))?.totp_secret
        : (await globalStore.findGlobalUser(authUser.userId))?.totp_secret;

    if (!verifyTotp(totpSecret, body.otpCode)) {
      recordFail(lockKey);
      await globalStore.recordAudit({
        eventType: 'MFA_FAIL',
        userId: authUser.userId,
        accountType: authUser.accountType,
        clientIp,
        countryCode: clientCountry,
      });
      return sendJson(res, 401, {
        ok: false,
        errorCode: 'INVALID_OTP',
        error: '6자리 인증 코드가 올바르지 않습니다.',
      });
    }

    clearFail(lockKey);
    const permissions = await loadLivePermissionsForUser(authUser);
    const services = buildAuthorizedServices(permissions);
    const { token, ttl } = createSessionToken(authUser);
    const erpMeta = getErpModeInfo();

    await globalStore.recordAudit({
      eventType: 'MFA_OK',
      userId: authUser.userId,
      accountType: authUser.accountType,
      clientIp,
      countryCode: clientCountry,
    });

    return sendJson(
      res,
      200,
      {
        ok: true,
        isAdmin: await isAdminSessionUser(authUser, permissions),
        googleAuthEnabled: getGoogleOAuthConfig(req).enabled,
        user: authUser,
        permissions,
        services,
        mfaEnabled: true,
        dbName: erpMeta.dbName,
        globalDbName: erpMeta.globalDbName,
        isDevDb: erpMeta.isDev,
        serverTimeUtc: new Date().toISOString(),
      },
      {
        'Set-Cookie': [
          buildCookieHeader(req, OAUTH_MFA_COOKIE, '', 0),
          buildSessionCookieHeader(req, token, ttl),
        ],
      }
    );
  }

  // --- 6. API: 로그인 사용자의 TOTP 2차 인증 등록/해제 ---
  if (pathname === '/api/auth/mfa/setup' && req.method === 'POST') {
    const session = verifySessionToken(parseCookies(req)[SESSION_COOKIE]);
    if (!session) return sendJson(res, 401, { ok: false, error: '로그인이 필요합니다.' });

    const secret = generateTotpSecret();
    const otpauthUri = buildOtpAuthUri({
      secret,
      accountName: session.user.userId,
      issuer: 'DUKSAN Global',
    });
    const setupToken = createSignedPayload({
      type: 'mfa_setup',
      userId: session.user.userId,
      secret,
      expiresAt: Date.now() + 10 * 60 * 1000,
    });

    return sendJson(res, 200, { ok: true, secret, otpauthUri, setupToken });
  }

  if (pathname === '/api/auth/mfa/enable' && req.method === 'POST') {
    const session = verifySessionToken(parseCookies(req)[SESSION_COOKIE]);
    if (!session) return sendJson(res, 401, { ok: false, error: '로그인이 필요합니다.' });

    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      return sendJson(res, 400, { ok: false, error: '잘못된 요청입니다.' });
    }

    if (body.disable === true) {
      await globalStore.saveUserTotp({
        userId: session.user.userId,
        accountType: session.user.accountType || 'ERP',
        totpSecret: null,
        mfaEnabled: false,
      });
      return sendJson(res, 200, { ok: true, mfaEnabled: false });
    }

    const setupPayload = verifySignedPayload(String(body.setupToken || ''));
    if (!setupPayload || setupPayload.type !== 'mfa_setup' || setupPayload.userId !== session.user.userId) {
      return sendJson(res, 400, { ok: false, errorCode: 'MFA_SETUP_EXPIRED', error: '설정 세션이 만료되었습니다.' });
    }
    if (!verifyTotp(setupPayload.secret, body.otpCode)) {
      return sendJson(res, 400, { ok: false, errorCode: 'INVALID_OTP', error: '인증 코드가 일치하지 않습니다.' });
    }

    await globalStore.saveUserTotp({
      userId: session.user.userId,
      accountType: session.user.accountType || 'ERP',
      totpSecret: setupPayload.secret,
      mfaEnabled: true,
    });
    return sendJson(res, 200, { ok: true, mfaEnabled: true });
  }

  // --- 7. API: 하위 시스템 무로그인 진입용 RS256 SSO 일회용 티켓 발급 및 교환 ---
  if (pathname === '/api/sso/ticket' && req.method === 'POST') {
    const session = verifySessionToken(parseCookies(req)[SESSION_COOKIE]);
    if (!session) {
      return sendJson(res, 401, { ok: false, errorCode: 'UNAUTHENTICATED', error: '로그인이 필요합니다.' });
    }

    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      return sendJson(res, 400, { ok: false, error: '잘못된 요청입니다.' });
    }

    const serviceKey = String(body.service || '').toLowerCase();
    const lang = ['ko', 'en', 'zh', 'th'].includes(body.lang) ? body.lang : 'ko';
    if (!['portal', 'bi', 'wms'].includes(serviceKey)) {
      return sendJson(res, 400, { ok: false, error: '유효하지 않은 서비스입니다.' });
    }

    const permissions = await loadLivePermissionsForUser(session.user);
    if (!permissions[serviceKey]) {
      return sendJson(res, 403, { ok: false, errorCode: 'FORBIDDEN_SERVICE', error: '접근 권한이 없습니다.' });
    }

    const urls = getConfiguredUrls();
    const erpMeta = getErpModeInfo();
    const baseTarget = new URL(urls[serviceKey]);
    const sso = await issueSsoTicket({
      globalStore,
      issuer: SSO_ISSUER,
      audience: serviceKey,
      user: session.user,
      permissions,
      dbName: erpMeta.dbName,
      lang,
      ttlSeconds: 60,
    });

    const ssoCallbackPath = process.env[`${serviceKey.toUpperCase()}_SSO_PATH`];
    if (ssoCallbackPath) {
      baseTarget.pathname = ssoCallbackPath;
    }
    baseTarget.searchParams.set('sso_ticket', sso.ticket);
    baseTarget.searchParams.set('lang', lang);

    await globalStore.recordAudit({
      eventType: 'SSO_LAUNCH',
      userId: session.user.userId,
      accountType: session.user.accountType,
      clientIp: getClientIp(req),
      countryCode: getClientCountry(req),
      targetService: serviceKey,
    });

    return sendJson(res, 200, {
      ok: true,
      service: serviceKey,
      ticket: sso.ticket,
      expiresIn: sso.ttlSeconds,
      launchUrl: baseTarget.toString(),
    });
  }

  if (pathname === '/api/sso/exchange' && req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      return sendJson(res, 400, { ok: false, error: 'Invalid JSON' });
    }
    const result = await verifyAndConsumeSsoTicket({
      globalStore,
      ticket: body.ticket,
      expectedAudience: body.service ? String(body.service).toLowerCase() : undefined,
      consume: true,
    });
    if (!result.valid) {
      return sendJson(res, 401, { ok: false, reason: result.reason });
    }
    return sendJson(res, 200, { ok: true, claims: result.claims });
  }

  // --- 8. API: 관리자 전용 통합 계정 · Google 이메일 연동 · 감사 로그 콘솔 ---
  if (pathname === '/api/admin/overview' && req.method === 'GET') {
    const adminSession = await requireAdminSession(req, res);
    if (!adminSession) return;
    const googleCfg = getGoogleOAuthConfig(req);
    const [erpProfiles, globalUsers, auditLogs] = await Promise.all([
      globalStore.listErpSecurityProfiles(),
      globalStore.listGlobalUsers(),
      globalStore.listRecentAuditLogs(80),
    ]);
    return sendJson(res, 200, {
      ok: true,
      googleOAuth: {
        enabled: googleCfg.enabled,
        redirectUri: googleCfg.redirectUri,
      },
      erpProfiles,
      globalUsers,
      auditLogs,
    });
  }

  if (pathname === '/api/admin/erp-google' && req.method === 'POST') {
    const adminSession = await requireAdminSession(req, res);
    if (!adminSession) return;

    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      return sendJson(res, 400, { ok: false, errorCode: 'INVALID_REQUEST', error: '잘못된 요청 형식입니다.' });
    }

    const action = body.action === 'unlink' ? 'unlink' : 'link';
    const userId = String(body.userId || '').trim();
    const googleEmail = String(body.googleEmail || '').trim().toLowerCase();

    if (!userId) {
      return sendJson(res, 400, { ok: false, errorCode: 'EMPTY_USER_ID', error: '본사 ERP 사번(ID)을 입력해 주세요.' });
    }
    if (action === 'link' && googleEmail && !isValidEmailFormat(googleEmail)) {
      return sendJson(res, 400, {
        ok: false,
        errorCode: 'INVALID_EMAIL',
        error: '유효한 Google 이메일 주소를 입력해 주세요.',
      });
    }

    try {
      await globalStore.linkErpGoogleEmail({
        userId,
        googleEmail: action === 'unlink' ? null : googleEmail || null,
        userName: body.userName ? String(body.userName).trim() : undefined,
        empSeq:
          body.empSeq !== undefined && body.empSeq !== '' && body.empSeq !== null
            ? Number(body.empSeq)
            : undefined,
        allowedCountries: body.allowedCountries ? String(body.allowedCountries).trim() : undefined,
        isAdmin: body.isAdmin !== undefined ? Boolean(body.isAdmin) : undefined,
      });

      await globalStore.recordAudit({
        eventType: action === 'unlink' ? 'ADMIN_ERP_GOOGLE_UNLINK' : 'ADMIN_ERP_PROFILE_SAVE',
        userId,
        accountType: 'ERP',
        clientIp: getClientIp(req),
        countryCode: getClientCountry(req),
        detail:
          action === 'unlink'
            ? `by=${adminSession.user.userId}`
            : `email=${googleEmail || '-'}, isAdmin=${body.isAdmin ? 1 : 0}, by=${adminSession.user.userId}`,
      });

      const [erpProfiles, auditLogs] = await Promise.all([
        globalStore.listErpSecurityProfiles(),
        globalStore.listRecentAuditLogs(80),
      ]);
      return sendJson(res, 200, {
        ok: true,
        erpProfiles,
        auditLogs,
      });
    } catch (err) {
      return sendJson(res, 400, {
        ok: false,
        errorCode: err?.code || 'ADMIN_SAVE_ERROR',
        error: err?.message || 'ERP 프로필 저장 중 오류가 발생했습니다.',
      });
    }
  }

  if (pathname === '/api/admin/global-users' && req.method === 'POST') {
    const adminSession = await requireAdminSession(req, res);
    if (!adminSession) return;

    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      return sendJson(res, 400, { ok: false, errorCode: 'INVALID_REQUEST', error: '잘못된 요청 형식입니다.' });
    }

    const action = String(body.action || 'upsert');
    const userId = String(body.userId || '').trim();
    if (!userId) {
      return sendJson(res, 400, { ok: false, errorCode: 'EMPTY_USER_ID', error: '계정 ID를 입력해 주세요.' });
    }

    try {
      if (action === 'toggle_active') {
        const nextActive = Boolean(body.isActive);
        await globalStore.setGlobalUserActive(userId, nextActive);
        await globalStore.recordAudit({
          eventType: 'ADMIN_GLOBAL_USER_STATUS',
          userId,
          accountType: 'GLOBAL',
          clientIp: getClientIp(req),
          countryCode: getClientCountry(req),
          detail: `isActive=${nextActive ? 1 : 0}, by=${adminSession.user.userId}`,
        });
      } else if (action === 'delete') {
        await globalStore.deleteGlobalUser(userId);
        await globalStore.recordAudit({
          eventType: 'ADMIN_GLOBAL_USER_DELETE',
          userId,
          accountType: 'GLOBAL',
          clientIp: getClientIp(req),
          countryCode: getClientCountry(req),
          detail: `by=${adminSession.user.userId}`,
        });
      } else {
        const googleEmailRaw = String(body.googleEmail || '').trim().toLowerCase();
        if (googleEmailRaw && !isValidEmailFormat(googleEmailRaw)) {
          return sendJson(res, 400, {
            ok: false,
            errorCode: 'INVALID_EMAIL',
            error: '별도 Google 이메일 형식이 올바르지 않습니다.',
          });
        }
        const googleOnly = Boolean(body.googleOnly);
        if (googleOnly && !isValidEmailFormat(userId) && !isValidEmailFormat(googleEmailRaw)) {
          return sendJson(res, 400, {
            ok: false,
            errorCode: 'GOOGLE_EMAIL_REQUIRED',
            error: 'Google 전용 계정은 로그인 ID가 이메일이거나 연동 Google 이메일을 입력해야 합니다.',
          });
        }

        await globalStore.upsertGlobalUser({
          userId,
          password: body.password ? String(body.password) : undefined,
          googleEmail: googleEmailRaw || null,
          googleOnly,
          userName: body.userName ? String(body.userName).trim() : userId,
          accountType: body.accountType === 'PARTNER' ? 'PARTNER' : 'GLOBAL_STAFF',
          countryCode: body.countryCode ? String(body.countryCode).trim().toUpperCase() : 'GLOBAL',
          partnerCustSeq:
            body.accountType === 'PARTNER' && body.partnerCustSeq ? Number(body.partnerCustSeq) : null,
          partnerName:
            body.accountType === 'PARTNER' && body.partnerName ? String(body.partnerName).trim() : null,
          canAccessPortal: body.canAccessPortal !== undefined ? Boolean(body.canAccessPortal) : true,
          canAccessBi: Boolean(body.canAccessBi),
          canAccessWms: Boolean(body.canAccessWms),
          allowedCountries: body.allowedCountries ? String(body.allowedCountries).trim().toUpperCase() : '*',
          isActive: body.isActive !== undefined ? Boolean(body.isActive) : true,
          remark: body.remark ? String(body.remark).trim() : null,
        });

        await globalStore.recordAudit({
          eventType: 'ADMIN_GLOBAL_USER_UPSERT',
          userId,
          accountType: body.accountType === 'PARTNER' ? 'PARTNER' : 'GLOBAL_STAFF',
          clientIp: getClientIp(req),
          countryCode: getClientCountry(req),
          detail: `by=${adminSession.user.userId}`,
        });
      }

      const [globalUsers, auditLogs] = await Promise.all([
        globalStore.listGlobalUsers(),
        globalStore.listRecentAuditLogs(80),
      ]);
      return sendJson(res, 200, {
        ok: true,
        globalUsers,
        auditLogs,
      });
    } catch (err) {
      return sendJson(res, 400, {
        ok: false,
        errorCode: err?.code || 'ADMIN_SAVE_ERROR',
        error: err?.message || '글로벌 계정 저장 중 오류가 발생했습니다.',
      });
    }
  }

  if (pathname === '/api/admin/reset-mfa' && req.method === 'POST') {
    const adminSession = await requireAdminSession(req, res);
    if (!adminSession) return;

    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      return sendJson(res, 400, { ok: false, errorCode: 'INVALID_REQUEST', error: '잘못된 요청입니다.' });
    }

    const userId = String(body.userId || '').trim();
    const accountType = body.accountType === 'ERP' ? 'ERP' : 'GLOBAL_STAFF';
    if (!userId) {
      return sendJson(res, 400, { ok: false, error: '계정 ID가 필요합니다.' });
    }

    await globalStore.saveUserTotp({
      userId,
      accountType,
      totpSecret: null,
      mfaEnabled: false,
    });
    await globalStore.recordAudit({
      eventType: 'ADMIN_MFA_RESET',
      userId,
      accountType,
      clientIp: getClientIp(req),
      countryCode: getClientCountry(req),
      detail: `by=${adminSession.user.userId}`,
    });

    const [erpProfiles, globalUsers, auditLogs] = await Promise.all([
      globalStore.listErpSecurityProfiles(),
      globalStore.listGlobalUsers(),
      globalStore.listRecentAuditLogs(80),
    ]);
    return sendJson(res, 200, {
      ok: true,
      erpProfiles,
      globalUsers,
      auditLogs,
    });
  }

  // --- 9. API: 로그아웃 ---
  if (pathname === '/api/auth/logout' && req.method === 'POST') {
    return sendJson(
      res,
      200,
      { ok: true },
      {
        'Set-Cookie': [
          buildCookieHeader(req, OAUTH_MFA_COOKIE, '', 0),
          buildCookieHeader(req, GOOGLE_OAUTH_COOKIE, '', 0),
          buildSessionCookieHeader(req, '', 0),
        ],
      }
    );
  }

  // --- 9. 정적 파일 서빙 (외부 CDN·폰트 0개 유지 — 중국 GFW 100% 호환) ---
  const file = staticFiles.get(pathname);
  if (!file || !['GET', 'HEAD'].includes(req.method)) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }

  try {
    const body = await readFile(new URL(file, publicRoot));
    const headers = {
      'Content-Type': mimeTypes[file.split('.').pop()],
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy':
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    };
    if (isHttpsReq(req)) {
      headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
    }
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch {
    res.writeHead(500);
    res.end('Unable to load page');
  }
  } catch (unhandledErr) {
    console.error('[HTTP Server] Unhandled error:', unhandledErr?.message || unhandledErr);
    if (!res.headersSent) {
      sendJson(res, 500, {
        ok: false,
        errorCode: unhandledErr?.code || 'INTERNAL_SERVER_ERROR',
        error: '서버 처리 중 오류가 발생했습니다.',
      });
    }
  }
}).listen(PORT, HOST, () => {
  const erpMeta = getErpModeInfo();
  const urls = getConfiguredUrls();
  console.log(
    `Duksan Global Portal v2 listening: http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT} (MODE=${erpMeta.mode}, ERP_DB=${erpMeta.dbName}, AUTH_DB=${erpMeta.globalDbName || 'UNSET'}, PORTAL=${urls.portal})`
  );
});
