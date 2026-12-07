import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHmac, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import sql from 'mssql';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

dotenv.config({ path: path.join(projectRoot, '.env') });

const publicRoot = new URL('../public/', import.meta.url);
const staticFiles = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/styles.css', 'styles.css'],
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

const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.HOST || '0.0.0.0';
const SESSION_COOKIE = 'duksan_global_session';
const SESSION_TTL_SECONDS = 60 * 60 * 8; // 8시간

// 브루트포스 방어 (5회 연속 실패 시 5분 잠금)
const loginAttempts = new Map();
const MAX_FAILS = 5;
const LOCK_MS = 5 * 60 * 1000;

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

function parseSqlServerUrl(urlStr) {
  if (!urlStr) throw new Error('DATABASE_URL 환경변수가 설정되어 있지 않습니다.');
  const hostMatch = urlStr.match(/sqlserver:\/\/([^:;]+)(?::(\d+))?/i);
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
  if (!tableEnsured) {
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
    tableEnsured = true;
  }
  return pool;
}

function getDbNameLabel() {
  const m = (process.env.DATABASE_URL || '').match(/database=([^;]+)/i);
  const dbName = m ? m[1] : 'UNKNOWN';
  const isDev = /TEST|DEV/i.test(dbName);
  return { dbName, isDev };
}

function getConfiguredUrls() {
  return {
    portal: (process.env.PORTAL_URL || 'http://127.0.0.1:3000').trim(),
    bi: (process.env.BI_URL || 'http://192.168.200.65:3000').trim(),
    wms: (process.env.WMS_URL || 'http://220.88.54.66:28080/').trim(),
  };
}

function sign(value) {
  return createHmac('sha256', getAuthSecret()).update(value).digest('base64url');
}

function createSessionToken(user) {
  const payload = {
    user,
    expiresAt: Date.now() + SESSION_TTL_SECONDS * 1000,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${encoded}.${sign(encoded)}`;
}

function verifySessionToken(token) {
  if (!token || !token.includes('.')) return null;
  const [encoded, signature] = token.split('.');
  if (!encoded || !signature) return null;
  const expected = sign(encoded);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!payload?.user?.userId || payload.expiresAt < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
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

async function loadUserPermissions(pool, userId) {
  const cleanId = String(userId || '').trim();
  const isSuperAdmin = cleanId.toLowerCase() === 'admin';

  const res = await pool
    .request()
    .input('userId', sql.NVarChar(100), cleanId)
    .query(`
      SELECT TOP 1 [userId], [canAccessPortal], [canAccessBi], [canAccessWms], [remark], [updatedAt]
      FROM dbo.DuksanBI_GlobalServiceAccess
      WHERE [userId] = @userId
    `);

  if (res.recordset.length > 0) {
    const row = res.recordset[0];
    return {
      portal: Boolean(row.canAccessPortal),
      bi: Boolean(row.canAccessBi),
      wms: Boolean(row.canAccessWms),
      configured: true,
      remark: row.remark || null,
      updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : null,
    };
  }

  // 테이블 미등록 계정 기본 정책: admin은 전체 허용, 일반 ERP 사용자는 Portal만 기본 허용
  return {
    portal: true,
    bi: isSuperAdmin,
    wms: isSuperAdmin,
    configured: false,
    remark: null,
    updatedAt: null,
  };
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

function buildSessionCookieHeader(req, token, maxAge) {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  if (isHttpsReq(req)) parts.push('Secure');
  return parts.join('; ');
}

createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = urlObj.pathname;

  // --- 1. API: 현재 세션 및 실시간 권한 조회 ---
  if (pathname === '/api/auth/me' && req.method === 'GET') {
    const cookies = parseCookies(req);
    const session = verifySessionToken(cookies[SESSION_COOKIE]);
    const dbMeta = getDbNameLabel();
    if (!session) {
      return sendJson(res, 200, {
        authenticated: false,
        dbName: dbMeta.dbName,
        isDevDb: dbMeta.isDev,
      });
    }

    try {
      const pool = await getDbPool();
      const permissions = await loadUserPermissions(pool, session.user.userId);
      const services = buildAuthorizedServices(permissions);
      return sendJson(res, 200, {
        authenticated: true,
        user: session.user,
        permissions,
        services,
        dbName: dbMeta.dbName,
        isDevDb: dbMeta.isDev,
      });
    } catch (err) {
      console.error('[/api/auth/me] DB error:', err?.message || err);
      return sendJson(res, 500, {
        authenticated: false,
        error: 'DB 권한 조회 중 오류가 발생했습니다.',
      });
    }
  }

  // --- 2. API: ERP 계정 로그인 (DuksanBI_USER SP 동일 인증) ---
  if (pathname === '/api/auth/login' && req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      return sendJson(res, 400, { ok: false, error: '잘못된 요청 형식입니다.' });
    }

    const userId = String(body.userId || '').trim();
    const password = String(body.password || '');
    if (!userId) {
      return sendJson(res, 400, { ok: false, error: 'ERP 사용자 ID를 입력해 주세요.' });
    }

    const lockKey = userId.toLowerCase();
    if (isLocked(lockKey)) {
      return sendJson(res, 429, {
        ok: false,
        error: '로그인 5회 연속 실패로 계정이 5분간 잠겼습니다. 잠시 후 다시 시도해 주세요.',
      });
    }

    try {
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
      if (!row || Number(row.LoginStatus) !== 1) {
        recordFail(lockKey);
        return sendJson(res, 401, {
          ok: false,
          error: 'ERP 아이디 또는 비밀번호가 일치하지 않습니다.',
        });
      }

      clearFail(lockKey);

      const authUser = {
        userId: String(row.UserId || userId).trim(),
        userName: String(row.UserName || row.UserId || userId).trim(),
        empSeq: Number(row.EmpSeq || 0),
      };

      const permissions = await loadUserPermissions(pool, authUser.userId);
      const services = buildAuthorizedServices(permissions);
      const token = createSessionToken(authUser);
      const dbMeta = getDbNameLabel();

      return sendJson(
        res,
        200,
        {
          ok: true,
          user: authUser,
          permissions,
          services,
          dbName: dbMeta.dbName,
          isDevDb: dbMeta.isDev,
        },
        { 'Set-Cookie': buildSessionCookieHeader(req, token, SESSION_TTL_SECONDS) }
      );
    } catch (err) {
      console.error('[/api/auth/login] Error:', err?.message || err);
      return sendJson(res, 500, {
        ok: false,
        error: 'ERP 인증 서버(DB)에 연결할 수 없습니다. 전산 담당자에게 문의하세요.',
      });
    }
  }

  // --- 3. API: 로그아웃 ---
  if (pathname === '/api/auth/logout' && req.method === 'POST') {
    return sendJson(
      res,
      200,
      { ok: true },
      { 'Set-Cookie': buildSessionCookieHeader(req, '', 0) }
    );
  }

  // --- 4. 정적 파일 서빙 ---
  const file = staticFiles.get(pathname);
  if (!file || !['GET', 'HEAD'].includes(req.method)) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }

  try {
    const body = await readFile(new URL(file, publicRoot));
    res.writeHead(200, {
      'Content-Type': mimeTypes[file.split('.').pop()],
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy':
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch {
    res.writeHead(500);
    res.end('Unable to load page');
  }
}).listen(PORT, HOST, () => {
  const { dbName } = getDbNameLabel();
  const urls = getConfiguredUrls();
  console.log(
    `Duksan Global Portal server listening: http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT} (DB=${dbName}, PORTAL=${urls.portal})`
  );
});
