import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import sql from 'mssql';

let defaultStoreInstance = null;

export function hashPassword(plainPassword) {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(String(plainPassword), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(plainPassword, storedHash) {
  const [salt, expectedHex] = String(storedHash || '').split(':');
  if (!salt || !expectedHex) return false;
  const derived = scryptSync(String(plainPassword), salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}

export function parseGlobalSqlServerUrl(urlStr, envName = 'GLOBAL_DATABASE_URL') {
  if (!urlStr) {
    throw new Error(`${envName} 환경변수가 설정되어 있지 않습니다. (.env 파일을 확인하세요)`);
  }
  const hostMatch = urlStr.match(/sqlserver:\/\/([^:;,]+)(?:[:,](\d+))?/i);
  const dbMatch = urlStr.match(/database=([^;]+)/i);
  const userMatch = urlStr.match(/user=([^;]+)/i);
  const pwdMatch = urlStr.match(/password=([^;]+)/i);
  if (!hostMatch || !dbMatch || !userMatch || !pwdMatch) {
    throw new Error(`${envName} 형식이 올바르지 않습니다.`);
  }
  const encryptMatch = urlStr.match(/encrypt=([^;]+)/i);
  const trustMatch = urlStr.match(/trustServerCertificate=([^;]+)/i);

  return {
    server: hostMatch[1].trim(),
    port: hostMatch[2] ? Number(hostMatch[2]) : 1433,
    database: dbMatch[1].trim(),
    user: userMatch[1].trim(),
    password: pwdMatch[1],
    options: {
      encrypt: encryptMatch ? encryptMatch[1].trim().toLowerCase() !== 'false' : true,
      trustServerCertificate: trustMatch ? trustMatch[1].trim().toLowerCase() !== 'false' : true,
    },
    pool: { max: 10, min: 0, idleTimeoutMillis: 30000 },
    connectionTimeout: 10000,
    requestTimeout: 15000,
  };
}

function normalizeRow(row) {
  if (!row) return null;
  const out = { ...row };
  if (out.created_at instanceof Date) out.created_at = out.created_at.toISOString();
  if (out.updated_at instanceof Date) out.updated_at = out.updated_at.toISOString();
  return out;
}

function normalizeRows(rows) {
  return Array.isArray(rows) ? rows.map(normalizeRow) : [];
}

function toDateValue(val, fallbackDate = new Date()) {
  if (val instanceof Date && !Number.isNaN(val.getTime())) return val;
  if (typeof val === 'string' && val.trim()) {
    const parsed = new Date(val);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return fallbackDate;
}

const SCHEMA_DDL_SQL = `
IF OBJECT_ID(N'dbo.global_users', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.global_users (
    [user_id]            NVARCHAR(200)  NOT NULL,
    [password_hash]      NVARCHAR(500)  NOT NULL,
    [user_name]          NVARCHAR(200)  NOT NULL,
    [account_type]       NVARCHAR(30)   NOT NULL,
    [country_code]       NVARCHAR(20)   NOT NULL CONSTRAINT DF_global_users_country_code DEFAULT (N'GLOBAL'),
    [partner_cust_seq]   INT            NULL,
    [partner_name]       NVARCHAR(300)  NULL,
    [can_access_portal]  BIT            NOT NULL CONSTRAINT DF_global_users_can_access_portal DEFAULT (1),
    [can_access_bi]      BIT            NOT NULL CONSTRAINT DF_global_users_can_access_bi DEFAULT (0),
    [can_access_wms]     BIT            NOT NULL CONSTRAINT DF_global_users_can_access_wms DEFAULT (0),
    [allowed_countries]  NVARCHAR(500)  NOT NULL CONSTRAINT DF_global_users_allowed_countries DEFAULT (N'*'),
    [mfa_enabled]        BIT            NOT NULL CONSTRAINT DF_global_users_mfa_enabled DEFAULT (0),
    [totp_secret]        NVARCHAR(200)  NULL,
    [is_active]          BIT            NOT NULL CONSTRAINT DF_global_users_is_active DEFAULT (1),
    [remark]             NVARCHAR(1000) NULL,
    [google_email]       NVARCHAR(200)  NULL,
    [created_at]         DATETIME2(3)   NOT NULL CONSTRAINT DF_global_users_created_at DEFAULT (SYSUTCDATETIME()),
    [updated_at]         DATETIME2(3)   NOT NULL CONSTRAINT DF_global_users_updated_at DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT PK_global_users PRIMARY KEY CLUSTERED ([user_id] ASC),
    CONSTRAINT CK_global_users_account_type CHECK ([account_type] IN (N'GLOBAL_STAFF', N'PARTNER'))
  );
END;

IF NOT EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE name = N'idx_global_users_google_email' AND object_id = OBJECT_ID(N'dbo.global_users')
)
BEGIN
  CREATE NONCLUSTERED INDEX idx_global_users_google_email
    ON dbo.global_users ([google_email])
    WHERE [google_email] IS NOT NULL;
END;

IF OBJECT_ID(N'dbo.erp_security_profiles', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.erp_security_profiles (
    [user_id]            NVARCHAR(100)  NOT NULL,
    [allowed_countries]  NVARCHAR(500)  NOT NULL CONSTRAINT DF_erp_sec_allowed_countries DEFAULT (N'*'),
    [mfa_enabled]        BIT            NOT NULL CONSTRAINT DF_erp_sec_mfa_enabled DEFAULT (0),
    [totp_secret]        NVARCHAR(200)  NULL,
    [google_email]       NVARCHAR(200)  NULL,
    [user_name]          NVARCHAR(200)  NULL,
    [emp_seq]            INT            NULL,
    [is_admin]           BIT            NOT NULL CONSTRAINT DF_erp_sec_is_admin DEFAULT (0),
    [updated_at]         DATETIME2(3)   NOT NULL CONSTRAINT DF_erp_sec_updated_at DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT PK_erp_security_profiles PRIMARY KEY CLUSTERED ([user_id] ASC)
  );
END;

IF NOT EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE name = N'idx_erp_sec_google_email' AND object_id = OBJECT_ID(N'dbo.erp_security_profiles')
)
BEGIN
  CREATE NONCLUSTERED INDEX idx_erp_sec_google_email
    ON dbo.erp_security_profiles ([google_email])
    WHERE [google_email] IS NOT NULL;
END;

IF OBJECT_ID(N'dbo.access_audit_logs', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.access_audit_logs (
    [id]                 INT IDENTITY(1, 1) NOT NULL,
    [created_at]         DATETIME2(3)   NOT NULL CONSTRAINT DF_access_audit_logs_created_at DEFAULT (SYSUTCDATETIME()),
    [event_type]         NVARCHAR(100)  NOT NULL,
    [user_id]            NVARCHAR(200)  NULL,
    [account_type]       NVARCHAR(50)   NULL,
    [client_ip]          NVARCHAR(100)  NULL,
    [country_code]       NVARCHAR(20)   NULL,
    [target_service]     NVARCHAR(50)   NULL,
    [detail]             NVARCHAR(1000) NULL,
    CONSTRAINT PK_access_audit_logs PRIMARY KEY CLUSTERED ([id] ASC)
  );
END;

IF NOT EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE name = N'idx_access_audit_logs_created_at' AND object_id = OBJECT_ID(N'dbo.access_audit_logs')
)
BEGIN
  CREATE NONCLUSTERED INDEX idx_access_audit_logs_created_at
    ON dbo.access_audit_logs ([created_at] DESC);
END;

IF OBJECT_ID(N'dbo.sso_signing_keys', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.sso_signing_keys (
    [kid]             NVARCHAR(100)  NOT NULL,
    [private_key_pem] NVARCHAR(MAX)  NOT NULL,
    [public_key_pem]  NVARCHAR(MAX)  NOT NULL,
    [is_active]       BIT            NOT NULL CONSTRAINT DF_sso_signing_keys_is_active DEFAULT (1),
    [created_at]      DATETIME2(3)   NOT NULL CONSTRAINT DF_sso_signing_keys_created_at DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT PK_sso_signing_keys PRIMARY KEY CLUSTERED ([kid] ASC)
  );
END;
`;

export function createGlobalStore(connectionUrl) {
  let poolPromise = null;
  let schemaEnsured = false;

  function resolveConfig() {
    return parseGlobalSqlServerUrl(connectionUrl || process.env.GLOBAL_DATABASE_URL);
  }

  async function getPool() {
    if (!poolPromise) {
      const cfg = resolveConfig();
      poolPromise = new sql.ConnectionPool(cfg).connect().catch((err) => {
        poolPromise = null;
        throw err;
      });
    }
    const pool = await poolPromise;

    if (!schemaEnsured) {
      try {
        await pool.request().query(SCHEMA_DDL_SQL);
        schemaEnsured = true;
      } catch (ddlErr) {
        // 최소권한(SELECT/INSERT/UPDATE/DELETE 전용) 계정이라도 테이블이 이미 존재하면 통과
        try {
          const checkRes = await pool.request().query(`
            SELECT
              CASE WHEN OBJECT_ID(N'dbo.global_users', N'U') IS NOT NULL
                    AND OBJECT_ID(N'dbo.erp_security_profiles', N'U') IS NOT NULL
                    AND OBJECT_ID(N'dbo.access_audit_logs', N'U') IS NOT NULL
                    AND OBJECT_ID(N'dbo.sso_signing_keys', N'U') IS NOT NULL
                   THEN 1 ELSE 0 END AS allExist;
          `);
          if (checkRes.recordset?.[0]?.allExist === 1) {
            schemaEnsured = true;
          } else {
            const cfg = resolveConfig();
            const wrapped = new Error(
              `MSSQL DB(${cfg.database})에 테이블 생성 권한이 없습니다 (${ddlErr?.message || ddlErr}). ` +
                `[${cfg.user}] 계정에 db_owner (또는 db_ddladmin + db_datareader + db_datawriter) 권한을 부여해 주세요.`
            );
            wrapped.code = 'DB_DDL_PERMISSION_DENIED';
            throw wrapped;
          }
        } catch (innerErr) {
          if (innerErr?.code === 'DB_DDL_PERMISSION_DENIED') throw innerErr;
          throw ddlErr;
        }
      }
    }

    return pool;
  }

  async function assertGoogleEmailAvailable(
    pool,
    emailToCheck,
    { excludeGlobalId = null, excludeErpId = null } = {}
  ) {
    const clean = String(emailToCheck || '').trim().toLowerCase();
    if (!clean || !clean.includes('@')) return;

    const globalRes = await pool
      .request()
      .input('email', sql.NVarChar(200), clean)
      .input('excludeGlobalId', sql.NVarChar(200), excludeGlobalId)
      .query(`
        SELECT TOP (1) [user_id]
        FROM dbo.global_users
        WHERE (LOWER([user_id]) = @email OR LOWER(ISNULL([google_email], N'')) = @email)
          AND (@excludeGlobalId IS NULL OR LOWER([user_id]) <> LOWER(@excludeGlobalId));
      `);

    const conflictGlobal = globalRes.recordset?.[0];
    if (conflictGlobal) {
      const err = new Error(`이미 글로벌 계정(${conflictGlobal.user_id})에 등록된 Google 이메일입니다.`);
      err.code = 'DUPLICATE_GOOGLE_EMAIL';
      throw err;
    }

    const erpRes = await pool
      .request()
      .input('email', sql.NVarChar(200), clean)
      .input('excludeErpId', sql.NVarChar(100), excludeErpId)
      .query(`
        SELECT TOP (1) [user_id]
        FROM dbo.erp_security_profiles
        WHERE LOWER(ISNULL([google_email], N'')) = @email
          AND (@excludeErpId IS NULL OR LOWER([user_id]) <> LOWER(@excludeErpId));
      `);

    const conflictErp = erpRes.recordset?.[0];
    if (conflictErp) {
      const err = new Error(`이미 본사 ERP 계정(${conflictErp.user_id})에 연동된 Google 이메일입니다.`);
      err.code = 'DUPLICATE_GOOGLE_EMAIL';
      throw err;
    }
  }

  return {
    getPool,

    async ensureSchema() {
      await getPool();
    },

    async close() {
      if (poolPromise) {
        const p = await poolPromise.catch(() => null);
        poolPromise = null;
        schemaEnsured = false;
        if (p) await p.close();
      }
    },

    async findGlobalUser(userId) {
      const cleanId = String(userId || '').trim();
      if (!cleanId) return null;
      const pool = await getPool();
      const res = await pool
        .request()
        .input('userId', sql.NVarChar(200), cleanId)
        .query(`
          SELECT TOP (1) *
          FROM dbo.global_users
          WHERE [user_id] = @userId AND [is_active] = 1;
        `);
      return normalizeRow(res.recordset?.[0]) || null;
    },

    async findGlobalUserByGoogleEmail(email) {
      const clean = String(email || '').trim().toLowerCase();
      if (!clean) return null;
      const pool = await getPool();
      const res = await pool
        .request()
        .input('email', sql.NVarChar(200), clean)
        .query(`
          SELECT TOP (1) *
          FROM dbo.global_users
          WHERE [is_active] = 1
            AND (LOWER([user_id]) = @email OR LOWER(ISNULL([google_email], N'')) = @email);
        `);
      return normalizeRow(res.recordset?.[0]) || null;
    },

    async listGlobalUsers() {
      const pool = await getPool();
      const res = await pool.request().query(`
        SELECT [user_id], [google_email], [user_name], [account_type], [country_code],
               [partner_cust_seq], [partner_name], [can_access_portal], [can_access_bi], [can_access_wms],
               [allowed_countries], [mfa_enabled], [is_active], [remark], [created_at], [updated_at]
        FROM dbo.global_users
        ORDER BY [updated_at] DESC;
      `);
      return normalizeRows(res.recordset);
    },

    async upsertGlobalUser(input) {
      const pool = await getPool();
      const cleanUserId = String(input.userId || '').trim();
      if (!cleanUserId) {
        throw new Error('글로벌 계정 ID가 필요합니다.');
      }

      const existingRes = await pool
        .request()
        .input('userId', sql.NVarChar(200), cleanUserId)
        .query('SELECT TOP (1) * FROM dbo.global_users WHERE [user_id] = @userId;');
      const existing = existingRes.recordset?.[0] || null;

      const pwdHash = input.passwordHash
        ? String(input.passwordHash)
        : input.password
          ? hashPassword(input.password)
          : existing?.password_hash ||
            (input.googleOnly || input.googleEmail
              ? hashPassword(randomBytes(32).toString('hex'))
              : null);

      if (!pwdHash) {
        throw new Error(
          '신규 글로벌 계정 생성 시 비밀번호(--password) 또는 Google 전용(--google-only / --google-email) 옵션이 필요합니다.'
        );
      }

      const googleEmail =
        input.googleEmail !== undefined
          ? input.googleEmail
            ? String(input.googleEmail).trim().toLowerCase()
            : null
          : existing?.google_email ?? null;

      if (cleanUserId.includes('@')) {
        await assertGoogleEmailAvailable(pool, cleanUserId, { excludeGlobalId: cleanUserId });
      }
      if (googleEmail) {
        await assertGoogleEmailAvailable(pool, googleEmail, { excludeGlobalId: cleanUserId });
      }

      const now = new Date();
      const createdAt = toDateValue(input.createdAt ?? existing?.created_at, now);
      const updatedAt = toDateValue(input.updatedAt, now);

      await pool
        .request()
        .input('userId', sql.NVarChar(200), cleanUserId)
        .input('passwordHash', sql.NVarChar(500), pwdHash)
        .input('userName', sql.NVarChar(200), String(input.userName || cleanUserId).trim())
        .input('accountType', sql.NVarChar(30), input.accountType === 'PARTNER' ? 'PARTNER' : 'GLOBAL_STAFF')
        .input('countryCode', sql.NVarChar(20), String(input.countryCode || 'GLOBAL').toUpperCase())
        .input(
          'partnerCustSeq',
          sql.Int,
          input.partnerCustSeq !== undefined && input.partnerCustSeq !== null && input.partnerCustSeq !== ''
            ? Number(input.partnerCustSeq)
            : null
        )
        .input('partnerName', sql.NVarChar(300), input.partnerName ? String(input.partnerName).trim() : null)
        .input(
          'canAccessPortal',
          sql.Bit,
          input.canAccessPortal !== undefined ? Boolean(input.canAccessPortal) : true
        )
        .input('canAccessBi', sql.Bit, Boolean(input.canAccessBi))
        .input('canAccessWms', sql.Bit, Boolean(input.canAccessWms))
        .input('allowedCountries', sql.NVarChar(500), String(input.allowedCountries || '*').toUpperCase())
        .input(
          'mfaEnabled',
          sql.Bit,
          input.mfaEnabled !== undefined ? Boolean(input.mfaEnabled) : Boolean(existing?.mfa_enabled)
        )
        .input('totpSecret', sql.NVarChar(200), input.totpSecret ?? existing?.totp_secret ?? null)
        .input('isActive', sql.Bit, input.isActive !== undefined ? Boolean(input.isActive) : true)
        .input('remark', sql.NVarChar(1000), input.remark ? String(input.remark).trim() : null)
        .input('googleEmail', sql.NVarChar(200), googleEmail)
        .input('createdAt', sql.DateTime2(3), createdAt)
        .input('updatedAt', sql.DateTime2(3), updatedAt)
        .query(`
          IF EXISTS (SELECT 1 FROM dbo.global_users WITH (UPDLOCK, HOLDLOCK) WHERE [user_id] = @userId)
          BEGIN
            UPDATE dbo.global_users
            SET [password_hash]     = @passwordHash,
                [user_name]         = @userName,
                [account_type]      = @accountType,
                [country_code]      = @countryCode,
                [partner_cust_seq]  = @partnerCustSeq,
                [partner_name]      = @partnerName,
                [can_access_portal] = @canAccessPortal,
                [can_access_bi]     = @canAccessBi,
                [can_access_wms]    = @canAccessWms,
                [allowed_countries] = @allowedCountries,
                [mfa_enabled]       = @mfaEnabled,
                [totp_secret]       = COALESCE(@totpSecret, [totp_secret]),
                [is_active]         = @isActive,
                [remark]            = @remark,
                [google_email]      = @googleEmail,
                [updated_at]        = @updatedAt
            WHERE [user_id] = @userId;
          END
          ELSE
          BEGIN
            INSERT INTO dbo.global_users (
              [user_id], [password_hash], [user_name], [account_type], [country_code],
              [partner_cust_seq], [partner_name], [can_access_portal], [can_access_bi], [can_access_wms],
              [allowed_countries], [mfa_enabled], [totp_secret], [is_active], [remark], [google_email],
              [created_at], [updated_at]
            ) VALUES (
              @userId, @passwordHash, @userName, @accountType, @countryCode,
              @partnerCustSeq, @partnerName, @canAccessPortal, @canAccessBi, @canAccessWms,
              @allowedCountries, @mfaEnabled, @totpSecret, @isActive, @remark, @googleEmail,
              @createdAt, @updatedAt
            );
          END
        `);
    },

    async getErpSecurityProfile(userId) {
      const cleanId = String(userId || '').trim();
      if (!cleanId) return null;
      const pool = await getPool();
      const res = await pool
        .request()
        .input('userId', sql.NVarChar(100), cleanId)
        .query('SELECT TOP (1) * FROM dbo.erp_security_profiles WHERE [user_id] = @userId;');
      return normalizeRow(res.recordset?.[0]) || null;
    },

    async findErpProfileByGoogleEmail(email) {
      const clean = String(email || '').trim().toLowerCase();
      if (!clean) return null;
      const pool = await getPool();
      const res = await pool
        .request()
        .input('email', sql.NVarChar(200), clean)
        .query(`
          SELECT TOP (1) *
          FROM dbo.erp_security_profiles
          WHERE LOWER(ISNULL([google_email], N'')) = @email;
        `);
      return normalizeRow(res.recordset?.[0]) || null;
    },

    async listErpSecurityProfiles() {
      const pool = await getPool();
      const res = await pool.request().query(`
        SELECT [user_id], [google_email], [user_name], [emp_seq], [is_admin],
               [allowed_countries], [mfa_enabled], [updated_at]
        FROM dbo.erp_security_profiles
        ORDER BY [updated_at] DESC;
      `);
      return normalizeRows(res.recordset);
    },

    async linkErpGoogleEmail({
      userId,
      googleEmail,
      userName,
      empSeq,
      allowedCountries,
      isAdmin,
      mfaEnabled,
      totpSecret,
      updatedAt,
    }) {
      const cleanId = String(userId || '').trim();
      if (!cleanId) throw new Error('ERP 계정 ID(사번)가 필요합니다.');
      const pool = await getPool();

      const existingRes = await pool
        .request()
        .input('userId', sql.NVarChar(100), cleanId)
        .query('SELECT TOP (1) * FROM dbo.erp_security_profiles WHERE [user_id] = @userId;');
      const existing = existingRes.recordset?.[0] || null;

      const cleanEmail =
        googleEmail !== undefined
          ? googleEmail
            ? String(googleEmail).trim().toLowerCase()
            : null
          : existing?.google_email ?? null;

      if (cleanEmail) {
        await assertGoogleEmailAvailable(pool, cleanEmail, { excludeErpId: cleanId });
      }

      const nextIsAdmin =
        isAdmin !== undefined ? Boolean(isAdmin) : Boolean(existing?.is_admin);
      const nextMfaEnabled =
        mfaEnabled !== undefined ? Boolean(mfaEnabled) : Boolean(existing?.mfa_enabled);
      const nextTotpSecret =
        totpSecret !== undefined ? totpSecret : (existing?.totp_secret ?? null);
      const nextUpdatedAt = toDateValue(updatedAt, new Date());

      await pool
        .request()
        .input('userId', sql.NVarChar(100), cleanId)
        .input(
          'allowedCountries',
          sql.NVarChar(500),
          allowedCountries
            ? String(allowedCountries).toUpperCase()
            : existing?.allowed_countries || '*'
        )
        .input('mfaEnabled', sql.Bit, nextMfaEnabled)
        .input('totpSecret', sql.NVarChar(200), nextTotpSecret)
        .input('googleEmail', sql.NVarChar(200), cleanEmail)
        .input(
          'userName',
          sql.NVarChar(200),
          userName ? String(userName).trim() : existing?.user_name ?? null
        )
        .input(
          'empSeq',
          sql.Int,
          empSeq !== undefined && empSeq !== null && empSeq !== ''
            ? Number(empSeq)
            : existing?.emp_seq ?? null
        )
        .input('isAdmin', sql.Bit, nextIsAdmin)
        .input('updatedAt', sql.DateTime2(3), nextUpdatedAt)
        .query(`
          IF EXISTS (SELECT 1 FROM dbo.erp_security_profiles WITH (UPDLOCK, HOLDLOCK) WHERE [user_id] = @userId)
          BEGIN
            UPDATE dbo.erp_security_profiles
            SET [allowed_countries] = @allowedCountries,
                [mfa_enabled]       = @mfaEnabled,
                [totp_secret]       = @totpSecret,
                [google_email]      = @googleEmail,
                [user_name]         = COALESCE(@userName, [user_name]),
                [emp_seq]           = COALESCE(@empSeq, [emp_seq]),
                [is_admin]          = @isAdmin,
                [updated_at]        = @updatedAt
            WHERE [user_id] = @userId;
          END
          ELSE
          BEGIN
            INSERT INTO dbo.erp_security_profiles (
              [user_id], [allowed_countries], [mfa_enabled], [totp_secret],
              [google_email], [user_name], [emp_seq], [is_admin], [updated_at]
            ) VALUES (
              @userId, @allowedCountries, @mfaEnabled, @totpSecret,
              @googleEmail, @userName, @empSeq, @isAdmin, @updatedAt
            );
          END
        `);
    },

    async saveUserTotp({ userId, accountType, totpSecret, mfaEnabled }) {
      const cleanId = String(userId || '').trim();
      if (!cleanId) return;
      const pool = await getPool();
      const now = new Date();

      if (accountType === 'ERP') {
        await pool
          .request()
          .input('userId', sql.NVarChar(100), cleanId)
          .input('mfaEnabled', sql.Bit, Boolean(mfaEnabled))
          .input('totpSecret', sql.NVarChar(200), totpSecret || null)
          .input('updatedAt', sql.DateTime2(3), now)
          .query(`
            IF EXISTS (SELECT 1 FROM dbo.erp_security_profiles WITH (UPDLOCK, HOLDLOCK) WHERE [user_id] = @userId)
            BEGIN
              UPDATE dbo.erp_security_profiles
              SET [mfa_enabled] = @mfaEnabled,
                  [totp_secret] = @totpSecret,
                  [updated_at]  = @updatedAt
              WHERE [user_id] = @userId;
            END
            ELSE
            BEGIN
              INSERT INTO dbo.erp_security_profiles (
                [user_id], [allowed_countries], [mfa_enabled], [totp_secret], [updated_at]
              ) VALUES (
                @userId, N'*', @mfaEnabled, @totpSecret, @updatedAt
              );
            END
          `);
      } else {
        await pool
          .request()
          .input('userId', sql.NVarChar(200), cleanId)
          .input('mfaEnabled', sql.Bit, Boolean(mfaEnabled))
          .input('totpSecret', sql.NVarChar(200), totpSecret || null)
          .input('updatedAt', sql.DateTime2(3), now)
          .query(`
            UPDATE dbo.global_users
            SET [totp_secret] = @totpSecret,
                [mfa_enabled] = @mfaEnabled,
                [updated_at]  = @updatedAt
            WHERE [user_id] = @userId;
          `);
      }
    },

    async setGlobalUserActive(userId, isActive) {
      const cleanId = String(userId || '').trim();
      const pool = await getPool();
      const res = await pool
        .request()
        .input('userId', sql.NVarChar(200), cleanId)
        .input('isActive', sql.Bit, Boolean(isActive))
        .input('updatedAt', sql.DateTime2(3), new Date())
        .query(`
          UPDATE dbo.global_users
          SET [is_active] = @isActive, [updated_at] = @updatedAt
          WHERE [user_id] = @userId;
        `);
      return (res.rowsAffected?.[0] || 0) > 0;
    },

    async deleteGlobalUser(userId) {
      const cleanId = String(userId || '').trim();
      const pool = await getPool();
      const res = await pool
        .request()
        .input('userId', sql.NVarChar(200), cleanId)
        .query('DELETE FROM dbo.global_users WHERE [user_id] = @userId;');
      return (res.rowsAffected?.[0] || 0) > 0;
    },

    async listRecentAuditLogs(limit = 80) {
      const safeLimit = Math.min(Math.max(Number(limit) || 80, 1), 300);
      const pool = await getPool();
      const res = await pool
        .request()
        .input('limit', sql.Int, safeLimit)
        .query(`
          SELECT TOP (@limit)
                 [id], [created_at], [event_type], [user_id], [account_type],
                 [client_ip], [country_code], [target_service], [detail]
          FROM dbo.access_audit_logs
          ORDER BY [id] DESC;
        `);
      return normalizeRows(res.recordset);
    },

    async getActiveSsoSigningKey() {
      const pool = await getPool();
      const res = await pool.request().query(`
        SELECT TOP (1) [kid], [private_key_pem], [public_key_pem], [created_at]
        FROM dbo.sso_signing_keys
        WHERE [is_active] = 1
        ORDER BY [created_at] ASC;
      `);
      return normalizeRow(res.recordset?.[0]) || null;
    },

    async saveSsoSigningKey({ kid, privateKeyPem, publicKeyPem, createdAt }) {
      const pool = await getPool();
      const created = toDateValue(createdAt, new Date());
      await pool
        .request()
        .input('kid', sql.NVarChar(100), String(kid).trim())
        .input('privateKeyPem', sql.NVarChar(sql.MAX), String(privateKeyPem))
        .input('publicKeyPem', sql.NVarChar(sql.MAX), String(publicKeyPem))
        .input('createdAt', sql.DateTime2(3), created)
        .query(`
          IF EXISTS (SELECT 1 FROM dbo.sso_signing_keys WITH (UPDLOCK, HOLDLOCK) WHERE [kid] = @kid)
          BEGIN
            UPDATE dbo.sso_signing_keys
            SET [private_key_pem] = @privateKeyPem,
                [public_key_pem]  = @publicKeyPem,
                [is_active]       = 1
            WHERE [kid] = @kid;
          END
          ELSE
          BEGIN
            INSERT INTO dbo.sso_signing_keys ([kid], [private_key_pem], [public_key_pem], [is_active], [created_at])
            VALUES (@kid, @privateKeyPem, @publicKeyPem, 1, @createdAt);
          END
        `);
      return this.getActiveSsoSigningKey();
    },

    async recordAudit({ eventType, userId, accountType, clientIp, countryCode, targetService, detail }) {
      try {
        const pool = await getPool();
        await pool
          .request()
          .input('createdAt', sql.DateTime2(3), new Date())
          .input('eventType', sql.NVarChar(100), String(eventType))
          .input('userId', sql.NVarChar(200), userId ? String(userId) : null)
          .input('accountType', sql.NVarChar(50), accountType ? String(accountType) : null)
          .input('clientIp', sql.NVarChar(100), clientIp ? String(clientIp) : null)
          .input('countryCode', sql.NVarChar(20), countryCode ? String(countryCode) : null)
          .input('targetService', sql.NVarChar(50), targetService ? String(targetService) : null)
          .input('detail', sql.NVarChar(1000), detail ? String(detail) : null)
          .query(`
            INSERT INTO dbo.access_audit_logs (
              [created_at], [event_type], [user_id], [account_type],
              [client_ip], [country_code], [target_service], [detail]
            ) VALUES (
              @createdAt, @eventType, @userId, @accountType,
              @clientIp, @countryCode, @targetService, @detail
            );
          `);
      } catch (err) {
        console.error('[AuditLog] Failed to record:', err?.message || err);
      }
    },
  };
}

export function getGlobalStore(connectionUrl) {
  if (!defaultStoreInstance) {
    defaultStoreInstance = createGlobalStore(connectionUrl);
  }
  return defaultStoreInstance;
}
