/**
 * 사내 방화벽 내부 전용 ERP 인증 대리 커넥터 (192.168.200.63 실행용)
 * - Naver Cloud(DuksanGlobal)에 사내 ERP DATABASE_URL을 두지 않기 위한 격리 데몬입니다.
 * - NCP IPsec VPN 또는 사내 mTLS 터널 내부 대역에서만 호출을 허용하며,
 *   HMAC-SHA256 타임스탬프 서명(ERP_CONNECTOR_SECRET)이 일치하는 요청만 처리합니다.
 */
import { createServer } from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import sql from 'mssql';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

const CONNECTOR_HOST = process.env.CONNECTOR_HOST || '127.0.0.1';
const CONNECTOR_PORT = Number(process.env.CONNECTOR_PORT || 4180);
const CONNECTOR_SECRET = (process.env.ERP_CONNECTOR_SECRET || '').trim();

if (!CONNECTOR_SECRET || CONNECTOR_SECRET.length < 24) {
  console.error('FATAL: ERP_CONNECTOR_SECRET (24자 이상) 환경변수가 필요합니다.');
  process.exit(1);
}

function parseSqlServerUrl(urlStr) {
  if (!urlStr) throw new Error('사내 커넥터에는 DATABASE_URL 설정이 필요합니다.');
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
    options: { encrypt: true, trustServerCertificate: true },
    pool: { max: 10, min: 0, idleTimeoutMillis: 30000 },
    connectionTimeout: 10000,
    requestTimeout: 15000,
  };
}

let poolPromise = null;
async function getPool() {
  if (!poolPromise) {
    poolPromise = new sql.ConnectionPool(parseSqlServerUrl(process.env.DATABASE_URL))
      .connect()
      .catch((err) => {
        poolPromise = null;
        throw err;
      });
  }
  return poolPromise;
}

async function queryPermissions(pool, userId) {
  const cleanId = String(userId || '').trim();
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
    // 무시
  }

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
    // 무시
  }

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
  return {
    portal: true,
    bi: isErpAdminGroup,
    wms: isErpAdminGroup,
    configured: false,
    isErpAdminGroup,
    erpUserName,
    erpEmpSeq,
    remark: null,
    updatedAt: null,
  };
}

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (c) => {
      total += c.length;
      if (total > 16 * 1024) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function verifyConnectorSignature(req, rawBody) {
  const ts = String(req.headers['x-connector-timestamp'] || '');
  const sig = String(req.headers['x-connector-signature'] || '');
  if (!ts || !sig) return false;
  const ageMs = Math.abs(Date.now() - Number(ts));
  if (!Number.isFinite(ageMs) || ageMs > 60_000) return false;

  const expected = createHmac('sha256', CONNECTOR_SECRET).update(`${ts}.${rawBody}`).digest('hex');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

createServer(async (req, res) => {
  if (req.url === '/internal/health' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, service: 'duksan-onprem-erp-connector' });
  }

  if (req.method !== 'POST') {
    return sendJson(res, 404, { ok: false, error: 'Not found' });
  }

  let rawBody;
  try {
    rawBody = await readRawBody(req);
  } catch {
    return sendJson(res, 400, { ok: false, error: 'Invalid payload' });
  }

  if (!verifyConnectorSignature(req, rawBody)) {
    return sendJson(res, 403, { ok: false, error: 'Invalid connector signature' });
  }

  let body;
  try {
    body = rawBody ? JSON.parse(rawBody) : {};
  } catch {
    return sendJson(res, 400, { ok: false, error: 'Invalid JSON' });
  }

  try {
    const pool = await getPool();

    if (req.url === '/internal/erp-verify') {
      const userId = String(body.userId || '').trim();
      const password = String(body.password || '');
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
        return sendJson(res, 401, { ok: false });
      }

      const cleanId = String(row.UserId || userId).trim();
      const permissions = await queryPermissions(pool, cleanId);
      return sendJson(res, 200, {
        ok: true,
        user: {
          userId: cleanId,
          userName: String(row.UserName || cleanId).trim(),
          empSeq: Number(row.EmpSeq || 0),
        },
        permissions,
      });
    }

    if (req.url === '/internal/erp-permissions') {
      const permissions = await queryPermissions(pool, body.userId);
      return sendJson(res, 200, { ok: true, permissions });
    }

    return sendJson(res, 404, { ok: false, error: 'Unknown endpoint' });
  } catch (err) {
    console.error('[OnPremConnector] DB Error:', err?.message || err);
    return sendJson(res, 500, { ok: false, error: 'ERP DB error' });
  }
}).listen(CONNECTOR_PORT, CONNECTOR_HOST, () => {
  console.log(`Duksan On-Prem ERP Connector listening on http://${CONNECTOR_HOST}:${CONNECTOR_PORT}`);
});
