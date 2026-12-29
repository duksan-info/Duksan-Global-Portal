import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

let dbInstance = null;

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

export function getGlobalStore(dbFilePath) {
  if (dbInstance) return dbInstance;

  fs.mkdirSync(path.dirname(dbFilePath), { recursive: true });
  const db = new DatabaseSync(dbFilePath);
  db.exec(`
    PRAGMA journal_mode = WAL;

    CREATE TABLE IF NOT EXISTS global_users (
      user_id            TEXT PRIMARY KEY COLLATE NOCASE,
      password_hash      TEXT NOT NULL,
      user_name          TEXT NOT NULL,
      account_type       TEXT NOT NULL CHECK (account_type IN ('GLOBAL_STAFF', 'PARTNER')),
      country_code       TEXT NOT NULL DEFAULT 'GLOBAL',
      partner_cust_seq   INTEGER NULL,
      partner_name       TEXT NULL,
      can_access_portal  INTEGER NOT NULL DEFAULT 1,
      can_access_bi      INTEGER NOT NULL DEFAULT 0,
      can_access_wms     INTEGER NOT NULL DEFAULT 0,
      allowed_countries  TEXT NOT NULL DEFAULT '*',
      mfa_enabled        INTEGER NOT NULL DEFAULT 0,
      totp_secret        TEXT NULL,
      is_active          INTEGER NOT NULL DEFAULT 1,
      remark             TEXT NULL,
      created_at         TEXT NOT NULL,
      updated_at         TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS erp_security_profiles (
      user_id            TEXT PRIMARY KEY COLLATE NOCASE,
      allowed_countries  TEXT NOT NULL DEFAULT '*',
      mfa_enabled        INTEGER NOT NULL DEFAULT 0,
      totp_secret        TEXT NULL,
      updated_at         TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS access_audit_logs (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at         TEXT NOT NULL,
      event_type         TEXT NOT NULL,
      user_id            TEXT NULL,
      account_type       TEXT NULL,
      client_ip          TEXT NULL,
      country_code       TEXT NULL,
      target_service     TEXT NULL,
      detail             TEXT NULL
    );
  `);

  // 기존 SQLite DB 호환 마이그레이션 (Google OAuth 이메일 매핑 컬럼 추가)
  const globalUserCols = new Set(
    db.prepare('PRAGMA table_info(global_users)').all().map((c) => c.name)
  );
  if (!globalUserCols.has('google_email')) {
    db.exec('ALTER TABLE global_users ADD COLUMN google_email TEXT NULL COLLATE NOCASE;');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_global_users_google_email ON global_users(google_email);');

  const erpSecCols = new Set(
    db.prepare('PRAGMA table_info(erp_security_profiles)').all().map((c) => c.name)
  );
  if (!erpSecCols.has('google_email')) {
    db.exec('ALTER TABLE erp_security_profiles ADD COLUMN google_email TEXT NULL COLLATE NOCASE;');
  }
  if (!erpSecCols.has('user_name')) {
    db.exec('ALTER TABLE erp_security_profiles ADD COLUMN user_name TEXT NULL;');
  }
  if (!erpSecCols.has('emp_seq')) {
    db.exec('ALTER TABLE erp_security_profiles ADD COLUMN emp_seq INTEGER NULL;');
  }
  if (!erpSecCols.has('is_admin')) {
    db.exec('ALTER TABLE erp_security_profiles ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0;');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_erp_sec_google_email ON erp_security_profiles(google_email);');

  function assertGoogleEmailAvailable(emailToCheck, { excludeGlobalId = null, excludeErpId = null } = {}) {
    const clean = String(emailToCheck || '').trim().toLowerCase();
    if (!clean || !clean.includes('@')) return;

    const conflictGlobal = db
      .prepare(`
        SELECT user_id FROM global_users
        WHERE (LOWER(user_id) = ? OR LOWER(COALESCE(google_email, '')) = ?)
          AND (? IS NULL OR LOWER(user_id) != LOWER(?))
        LIMIT 1
      `)
      .get(clean, clean, excludeGlobalId, excludeGlobalId);

    if (conflictGlobal) {
      const err = new Error(`이미 글로벌 계정(${conflictGlobal.user_id})에 등록된 Google 이메일입니다.`);
      err.code = 'DUPLICATE_GOOGLE_EMAIL';
      throw err;
    }

    const conflictErp = db
      .prepare(`
        SELECT user_id FROM erp_security_profiles
        WHERE LOWER(COALESCE(google_email, '')) = ?
          AND (? IS NULL OR LOWER(user_id) != LOWER(?))
        LIMIT 1
      `)
      .get(clean, excludeErpId, excludeErpId);

    if (conflictErp) {
      const err = new Error(`이미 본사 ERP 계정(${conflictErp.user_id})에 연동된 Google 이메일입니다.`);
      err.code = 'DUPLICATE_GOOGLE_EMAIL';
      throw err;
    }
  }

  dbInstance = {
    db,

    findGlobalUser(userId) {
      const stmt = db.prepare(`
        SELECT * FROM global_users
        WHERE user_id = ? AND is_active = 1
        LIMIT 1
      `);
      return stmt.get(String(userId || '').trim()) || null;
    },

    findGlobalUserByGoogleEmail(email) {
      const clean = String(email || '').trim().toLowerCase();
      if (!clean) return null;
      return (
        db
          .prepare(`
            SELECT * FROM global_users
            WHERE is_active = 1
              AND (LOWER(user_id) = ? OR LOWER(COALESCE(google_email, '')) = ?)
            LIMIT 1
          `)
          .get(clean, clean) || null
      );
    },

    listGlobalUsers() {
      const stmt = db.prepare(`
        SELECT user_id, google_email, user_name, account_type, country_code, partner_cust_seq, partner_name,
               can_access_portal, can_access_bi, can_access_wms, allowed_countries,
               mfa_enabled, is_active, remark, created_at, updated_at
        FROM global_users
        ORDER BY updated_at DESC
      `);
      return stmt.all();
    },

    upsertGlobalUser(input) {
      const now = new Date().toISOString();
      const existing = db
        .prepare('SELECT * FROM global_users WHERE user_id = ? LIMIT 1')
        .get(String(input.userId).trim());

      const pwdHash = input.password
        ? hashPassword(input.password)
        : existing?.password_hash ||
          (input.googleOnly || input.googleEmail
            ? hashPassword(randomBytes(32).toString('hex'))
            : null);

      if (!pwdHash) {
        throw new Error('신규 글로벌 계정 생성 시 비밀번호(--password) 또는 Google 전용(--google-only / --google-email) 옵션이 필요합니다.');
      }

      const googleEmail =
        input.googleEmail !== undefined
          ? input.googleEmail
            ? String(input.googleEmail).trim().toLowerCase()
            : null
          : existing?.google_email ?? null;

      const cleanUserId = String(input.userId).trim();
      if (cleanUserId.includes('@')) {
        assertGoogleEmailAvailable(cleanUserId, { excludeGlobalId: cleanUserId });
      }
      if (googleEmail) {
        assertGoogleEmailAvailable(googleEmail, { excludeGlobalId: cleanUserId });
      }

      const stmt = db.prepare(`
        INSERT INTO global_users (
          user_id, password_hash, user_name, account_type, country_code,
          partner_cust_seq, partner_name, can_access_portal, can_access_bi, can_access_wms,
          allowed_countries, mfa_enabled, totp_secret, is_active, remark, google_email, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          password_hash = excluded.password_hash,
          user_name = excluded.user_name,
          account_type = excluded.account_type,
          country_code = excluded.country_code,
          partner_cust_seq = excluded.partner_cust_seq,
          partner_name = excluded.partner_name,
          can_access_portal = excluded.can_access_portal,
          can_access_bi = excluded.can_access_bi,
          can_access_wms = excluded.can_access_wms,
          allowed_countries = excluded.allowed_countries,
          mfa_enabled = excluded.mfa_enabled,
          totp_secret = COALESCE(excluded.totp_secret, global_users.totp_secret),
          is_active = excluded.is_active,
          remark = excluded.remark,
          google_email = excluded.google_email,
          updated_at = excluded.updated_at
      `);

      stmt.run(
        String(input.userId).trim(),
        pwdHash,
        String(input.userName || input.userId).trim(),
        input.accountType === 'PARTNER' ? 'PARTNER' : 'GLOBAL_STAFF',
        String(input.countryCode || 'GLOBAL').toUpperCase(),
        input.partnerCustSeq ? Number(input.partnerCustSeq) : null,
        input.partnerName ? String(input.partnerName).trim() : null,
        input.canAccessPortal !== undefined ? (input.canAccessPortal ? 1 : 0) : 1,
        input.canAccessBi ? 1 : 0,
        input.canAccessWms ? 1 : 0,
        String(input.allowedCountries || '*').toUpperCase(),
        input.mfaEnabled !== undefined
          ? (input.mfaEnabled ? 1 : 0)
          : (existing?.mfa_enabled ?? 0),
        input.totpSecret ?? existing?.totp_secret ?? null,
        input.isActive !== undefined ? (input.isActive ? 1 : 0) : 1,
        input.remark ? String(input.remark).trim() : null,
        googleEmail,
        existing?.created_at || now,
        now
      );
    },

    getErpSecurityProfile(userId) {
      return (
        db
          .prepare('SELECT * FROM erp_security_profiles WHERE user_id = ? LIMIT 1')
          .get(String(userId || '').trim()) || null
      );
    },

    findErpProfileByGoogleEmail(email) {
      const clean = String(email || '').trim().toLowerCase();
      if (!clean) return null;
      return (
        db
          .prepare(`
            SELECT * FROM erp_security_profiles
            WHERE LOWER(COALESCE(google_email, '')) = ?
            LIMIT 1
          `)
          .get(clean) || null
      );
    },

    listErpSecurityProfiles() {
      return db
        .prepare(`
          SELECT user_id, google_email, user_name, emp_seq, is_admin, allowed_countries, mfa_enabled, updated_at
          FROM erp_security_profiles
          ORDER BY updated_at DESC
        `)
        .all();
    },

    linkErpGoogleEmail({ userId, googleEmail, userName, empSeq, allowedCountries, isAdmin }) {
      const cleanId = String(userId || '').trim();
      if (!cleanId) throw new Error('ERP 계정 ID(사번)가 필요합니다.');
      const existing = db
        .prepare('SELECT * FROM erp_security_profiles WHERE user_id = ? LIMIT 1')
        .get(cleanId);
      const cleanEmail =
        googleEmail !== undefined
          ? googleEmail
            ? String(googleEmail).trim().toLowerCase()
            : null
          : existing?.google_email ?? null;
      if (cleanEmail) {
        assertGoogleEmailAvailable(cleanEmail, { excludeErpId: cleanId });
      }
      const nextIsAdmin =
        isAdmin !== undefined ? (isAdmin ? 1 : 0) : (existing?.is_admin ?? 0);
      const now = new Date().toISOString();

      db.prepare(`
        INSERT INTO erp_security_profiles (
          user_id, allowed_countries, mfa_enabled, totp_secret, google_email, user_name, emp_seq, is_admin, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          allowed_countries = excluded.allowed_countries,
          google_email = excluded.google_email,
          user_name = COALESCE(excluded.user_name, erp_security_profiles.user_name),
          emp_seq = COALESCE(excluded.emp_seq, erp_security_profiles.emp_seq),
          is_admin = excluded.is_admin,
          updated_at = excluded.updated_at
      `).run(
        cleanId,
        allowedCountries
          ? String(allowedCountries).toUpperCase()
          : existing?.allowed_countries || '*',
        existing?.mfa_enabled ?? 0,
        existing?.totp_secret ?? null,
        cleanEmail,
        userName ? String(userName).trim() : existing?.user_name ?? null,
        empSeq !== undefined && empSeq !== null ? Number(empSeq) : existing?.emp_seq ?? null,
        nextIsAdmin,
        now
      );
    },

    saveUserTotp({ userId, accountType, totpSecret, mfaEnabled }) {
      const now = new Date().toISOString();
      if (accountType === 'ERP') {
        db.prepare(`
          INSERT INTO erp_security_profiles (user_id, allowed_countries, mfa_enabled, totp_secret, updated_at)
          VALUES (?, '*', ?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET
            mfa_enabled = excluded.mfa_enabled,
            totp_secret = excluded.totp_secret,
            updated_at = excluded.updated_at
        `).run(String(userId).trim(), mfaEnabled ? 1 : 0, totpSecret, now);
      } else {
        db.prepare(`
          UPDATE global_users
          SET totp_secret = ?, mfa_enabled = ?, updated_at = ?
          WHERE user_id = ?
        `).run(totpSecret, mfaEnabled ? 1 : 0, now, String(userId).trim());
      }
    },

    setGlobalUserActive(userId, isActive) {
      const cleanId = String(userId || '').trim();
      const info = db
        .prepare('UPDATE global_users SET is_active = ?, updated_at = ? WHERE user_id = ?')
        .run(isActive ? 1 : 0, new Date().toISOString(), cleanId);
      return info.changes > 0;
    },

    deleteGlobalUser(userId) {
      const cleanId = String(userId || '').trim();
      const info = db.prepare('DELETE FROM global_users WHERE user_id = ?').run(cleanId);
      return info.changes > 0;
    },

    listRecentAuditLogs(limit = 80) {
      const safeLimit = Math.min(Math.max(Number(limit) || 80, 1), 300);
      return db
        .prepare(`
          SELECT id, created_at, event_type, user_id, account_type, client_ip, country_code, target_service, detail
          FROM access_audit_logs
          ORDER BY id DESC
          LIMIT ?
        `)
        .all(safeLimit);
    },

    recordAudit({ eventType, userId, accountType, clientIp, countryCode, targetService, detail }) {
      try {
        db.prepare(`
          INSERT INTO access_audit_logs (
            created_at, event_type, user_id, account_type, client_ip, country_code, target_service, detail
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          new Date().toISOString(),
          String(eventType),
          userId ? String(userId) : null,
          accountType ? String(accountType) : null,
          clientIp ? String(clientIp) : null,
          countryCode ? String(countryCode) : null,
          targetService ? String(targetService) : null,
          detail ? String(detail) : null
        );
      } catch (err) {
        console.error('[AuditLog] Failed to record:', err?.message || err);
      }
    },
  };

  return dbInstance;
}
