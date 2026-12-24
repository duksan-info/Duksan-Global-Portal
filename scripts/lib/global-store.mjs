import { createRequire } from 'node:module';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);

function loadDatabaseSync() {
  try {
    return require('node:sqlite').DatabaseSync;
  } catch {
    // 다른 저장소로 조용히 넘어가면 등록된 OTP 와 접속 기록이 무시되므로 기동을 중단합니다.
    throw new Error(
      `Node.js ${process.version} 에서는 실행할 수 없습니다. Node.js 22.13 이상(권장: 24 LTS)을 설치해 주세요.`
    );
  }
}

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

  const DatabaseSync = loadDatabaseSync();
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

    listGlobalUsers() {
      const stmt = db.prepare(`
        SELECT user_id, user_name, account_type, country_code, partner_cust_seq, partner_name,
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
        : existing?.password_hash;

      if (!pwdHash) {
        throw new Error('신규 글로벌 계정 생성 시 비밀번호가 필요합니다.');
      }

      const stmt = db.prepare(`
        INSERT INTO global_users (
          user_id, password_hash, user_name, account_type, country_code,
          partner_cust_seq, partner_name, can_access_portal, can_access_bi, can_access_wms,
          allowed_countries, mfa_enabled, totp_secret, is_active, remark, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
