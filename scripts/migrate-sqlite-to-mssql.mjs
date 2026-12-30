/**
 * 기존 SQLite(data/global-auth.sqlite) -> MSSQL(DuksanGlobalDev / DuksanGlobal) 일회성·멱등 데이터 이관 스크립트
 *
 * 사용 예시:
 *   npm run db:migrate-sqlite                     # .env의 GLOBAL_DATABASE_URL 기준 (기본: DuksanGlobalDev + DuksanGlobal 동시 이관)
 *   node scripts/migrate-sqlite-to-mssql.mjs --dev-only
 *   node scripts/migrate-sqlite-to-mssql.mjs --prod-only
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import sql from 'mssql';
import { createGlobalStore, parseGlobalSqlServerUrl } from './lib/global-store.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
dotenv.config({ path: path.join(projectRoot, '.env') });

const args = new Set(process.argv.slice(2));
const devOnly = args.has('--dev-only');
const prodOnly = args.has('--prod-only');

const sqlitePath =
  process.env.GLOBAL_AUTH_SQLITE_PATH ||
  path.resolve(projectRoot, process.env.GLOBAL_DATA_DIR || 'data', 'global-auth.sqlite');

function replaceDatabaseInUrl(urlStr, targetDbName) {
  return urlStr.replace(/database=[^;]+/i, `database=${targetDbName}`);
}

async function readSqliteData(filePath) {
  if (!fs.existsSync(filePath)) {
    console.log(`[알림] SQLite 파일이 존재하지 않아 스키마 생성만 수행합니다: ${filePath}`);
    return { globalUsers: [], erpProfiles: [], auditLogs: [] };
  }
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(filePath, { open: true });
  try {
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((r) => r.name)
    );
    const globalUsers = tables.has('global_users')
      ? db.prepare('SELECT * FROM global_users ORDER BY created_at ASC').all()
      : [];
    const erpProfiles = tables.has('erp_security_profiles')
      ? db.prepare('SELECT * FROM erp_security_profiles ORDER BY updated_at ASC').all()
      : [];
    const auditLogs = tables.has('access_audit_logs')
      ? db.prepare('SELECT * FROM access_audit_logs ORDER BY id ASC').all()
      : [];
    return { globalUsers, erpProfiles, auditLogs };
  } finally {
    db.close();
  }
}

async function migrateTargetDb(targetUrl, data) {
  const cfg = parseGlobalSqlServerUrl(targetUrl);
  const store = createGlobalStore(targetUrl);
  console.log(`\n▶ [${cfg.database}] (${cfg.server}:${cfg.port}, user=${cfg.user}) 스키마 확인 및 데이터 이관 시작...`);

  try {
    const pool = await store.getPool();

    for (const u of data.globalUsers) {
      await store.upsertGlobalUser({
        userId: u.user_id,
        passwordHash: u.password_hash,
        userName: u.user_name,
        accountType: u.account_type,
        countryCode: u.country_code,
        partnerCustSeq: u.partner_cust_seq,
        partnerName: u.partner_name,
        canAccessPortal: Boolean(u.can_access_portal),
        canAccessBi: Boolean(u.can_access_bi),
        canAccessWms: Boolean(u.can_access_wms),
        allowedCountries: u.allowed_countries,
        mfaEnabled: Boolean(u.mfa_enabled),
        totpSecret: u.totp_secret,
        isActive: Boolean(u.is_active),
        remark: u.remark,
        googleEmail: u.google_email ?? null,
        createdAt: u.created_at,
        updatedAt: u.updated_at,
      });
    }
    console.log(`  - dbo.global_users: ${data.globalUsers.length}건 동기화 완료`);

    for (const p of data.erpProfiles) {
      await store.linkErpGoogleEmail({
        userId: p.user_id,
        googleEmail: p.google_email ?? null,
        userName: p.user_name ?? null,
        empSeq: p.emp_seq ?? null,
        allowedCountries: p.allowed_countries || '*',
        isAdmin: Boolean(p.is_admin),
        mfaEnabled: Boolean(p.mfa_enabled),
        totpSecret: p.totp_secret ?? null,
        updatedAt: p.updated_at,
      });
    }
    console.log(`  - dbo.erp_security_profiles: ${data.erpProfiles.length}건 동기화 완료`);

    let insertedLogs = 0;
    for (const log of data.auditLogs) {
      const createdAt = log.created_at ? new Date(log.created_at) : new Date();
      const res = await pool
        .request()
        .input('id', sql.Int, Number(log.id))
        .input('createdAt', sql.DateTime2(3), Number.isNaN(createdAt.getTime()) ? new Date() : createdAt)
        .input('eventType', sql.NVarChar(100), String(log.event_type))
        .input('userId', sql.NVarChar(200), log.user_id ? String(log.user_id) : null)
        .input('accountType', sql.NVarChar(50), log.account_type ? String(log.account_type) : null)
        .input('clientIp', sql.NVarChar(100), log.client_ip ? String(log.client_ip) : null)
        .input('countryCode', sql.NVarChar(20), log.country_code ? String(log.country_code) : null)
        .input('targetService', sql.NVarChar(50), log.target_service ? String(log.target_service) : null)
        .input('detail', sql.NVarChar(1000), log.detail ? String(log.detail) : null)
        .query(`
          IF NOT EXISTS (SELECT 1 FROM dbo.access_audit_logs WHERE [id] = @id)
          BEGIN
            SET IDENTITY_INSERT dbo.access_audit_logs ON;
            INSERT INTO dbo.access_audit_logs (
              [id], [created_at], [event_type], [user_id], [account_type],
              [client_ip], [country_code], [target_service], [detail]
            ) VALUES (
              @id, @createdAt, @eventType, @userId, @accountType,
              @clientIp, @countryCode, @targetService, @detail
            );
            SET IDENTITY_INSERT dbo.access_audit_logs OFF;
            SELECT 1 AS inserted;
          END
          ELSE
          BEGIN
            SELECT 0 AS inserted;
          END
        `);
      if (res.recordset?.[0]?.inserted === 1) insertedLogs += 1;
    }
    console.log(
      `  - dbo.access_audit_logs: 신규 ${insertedLogs}건 이관 (총 원본 ${data.auditLogs.length}건)`
    );
  } finally {
    await store.close();
  }
}

async function main() {
  const baseGlobalUrl = process.env.GLOBAL_DATABASE_URL;
  if (!baseGlobalUrl) {
    console.error('오류: .env에 GLOBAL_DATABASE_URL 설정이 필요합니다.');
    process.exit(1);
  }

  const data = await readSqliteData(sqlitePath);
  console.log(
    `[원본 SQLite 로드 완료] global_users=${data.globalUsers.length}건, erp_security_profiles=${data.erpProfiles.length}건, access_audit_logs=${data.auditLogs.length}건`
  );

  const targets = [];
  if (!prodOnly) {
    targets.push(replaceDatabaseInUrl(baseGlobalUrl, 'DuksanGlobalDev'));
  }
  if (!devOnly) {
    targets.push(
      process.env.PROD_GLOBAL_DATABASE_URL || replaceDatabaseInUrl(baseGlobalUrl, 'DuksanGlobal')
    );
  }

  // 동일 URL 중복 제거
  const uniqueTargets = [...new Set(targets)];
  for (const url of uniqueTargets) {
    await migrateTargetDb(url, data);
  }

  console.log('\n✅ SQLite -> MSSQL 스키마 생성 및 데이터 이관이 모두 완료되었습니다.');
}

main().catch((err) => {
  console.error('\n❌ 이관 실패:', err?.message || err);
  if (err?.code === 'DB_DDL_PERMISSION_DENIED') {
    console.error(`
[해결 방법] SSMS에서 관리자(sa 등) 계정으로 아래 SQL을 실행하여 DuksanGlobalPass 계정에 권한을 부여한 뒤 다시 실행해 주세요:

USE [DuksanGlobalDev];
ALTER ROLE [db_owner] ADD MEMBER [DuksanGlobalPass];
GO
USE [DuksanGlobal];
ALTER ROLE [db_owner] ADD MEMBER [DuksanGlobalPass];
GO`);
  }
  process.exit(1);
});
