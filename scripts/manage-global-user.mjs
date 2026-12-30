/**
 * 해외 현지 직원(GLOBAL_STAFF) 및 해외 거래처/바이어(PARTNER) 계정 관리 CLI (MSSQL 연동)
 *
 * 사용 예시:
 *   node scripts/manage-global-user.mjs list
 *   node scripts/manage-global-user.mjs upsert --id cn.zhang@duksan.kr --name "Zhang Wei (Shanghai)" --type GLOBAL_STAFF --country CN --countries CN,KR --portal 1 --bi 1 --wms 1 --password "ChangeMe123!"
 *   node scripts/manage-global-user.mjs upsert --id buyer.bkk@siamchem.co.th --name "Siam Chem Buyer" --type PARTNER --country TH --cust-seq 10452 --partner-name "Siam Chemical Co., Ltd." --countries TH,KR --portal 1 --wms 0 --password "ChangeMe123!"
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { getGlobalStore } from './lib/global-store.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
dotenv.config({ path: path.join(projectRoot, '.env') });

const store = getGlobalStore(process.env.GLOBAL_DATABASE_URL);
const [command, ...rest] = process.argv.slice(2);

function parseFlags(args) {
  const flags = {};
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = args[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = '1';
      } else {
        flags[key] = next;
        i += 1;
      }
    }
  }
  return flags;
}

async function main() {
  try {
    if (command === 'list') {
      const rows = await store.listGlobalUsers();
      console.log('=== [1] 글로벌 직원 · 해외 바이어 계정 (dbo.global_users) ===');
      console.table(rows);
      const erpRows = await store.listErpSecurityProfiles();
      if (erpRows.length > 0) {
        console.log('=== [2] 본사 ERP 보안 프로필 · Google 이메일 연동 (dbo.erp_security_profiles) ===');
        console.table(erpRows);
      }
      return;
    }

    if (command === 'link-erp-google') {
      const f = parseFlags(rest);
      if (!f.id) {
        console.error('오류: --id <ERP계정ID> 및 --email <Google이메일> 값이 필요합니다. (해제 시 --unlink)');
        process.exitCode = 1;
        return;
      }
      if (!f.email && !f.unlink) {
        console.error('오류: 연동할 --email <Google이메일> 값을 입력하거나 --unlink 옵션을 지정하세요.');
        process.exitCode = 1;
        return;
      }
      await store.linkErpGoogleEmail({
        userId: f.id,
        googleEmail: f.unlink ? null : f.email,
        userName: f.name || null,
        empSeq: f['emp-seq'] !== undefined ? Number(f['emp-seq']) : undefined,
        allowedCountries: f.countries || undefined,
      });
      console.log(
        f.unlink
          ? `[완료] ERP 계정(${f.id})의 Google 이메일 연동이 해제되었습니다.`
          : `[완료] ERP 계정(${f.id}) ⟷ Google 이메일(${String(f.email).toLowerCase()}) 연동 완료`
      );
      return;
    }

    if (command === 'upsert') {
      const f = parseFlags(rest);
      if (!f.id) {
        console.error('오류: --id <계정ID 또는 이메일> 값이 필요합니다.');
        process.exitCode = 1;
        return;
      }
      await store.upsertGlobalUser({
        userId: f.id,
        password: f.password,
        googleEmail: f['google-email'] !== undefined ? f['google-email'] : undefined,
        googleOnly: f['google-only'] === '1',
        userName: f.name || f.id,
        accountType: f.type === 'PARTNER' ? 'PARTNER' : 'GLOBAL_STAFF',
        countryCode: f.country || 'GLOBAL',
        partnerCustSeq: f['cust-seq'] ? Number(f['cust-seq']) : null,
        partnerName: f['partner-name'] || null,
        canAccessPortal: f.portal !== undefined ? f.portal === '1' : true,
        canAccessBi: f.bi === '1',
        canAccessWms: f.wms === '1',
        allowedCountries: f.countries || '*',
        remark: f.remark || null,
      });
      console.log(`[완료] 글로벌 계정 저장됨: ${f.id} (${f.type === 'PARTNER' ? 'PARTNER' : 'GLOBAL_STAFF'})`);
      return;
    }

    console.log(`사용법:
  node scripts/manage-global-user.mjs list
  node scripts/manage-global-user.mjs upsert --id <ID또는Google이메일> --name <이름> --type <GLOBAL_STAFF|PARTNER> --country <CN|TH|US...> [--google-email <Google이메일>] [--google-only] [--password <비밀번호>] [--cust-seq <ERP거래처코드>] [--partner-name <거래처명>] [--countries CN,TH,KR] [--portal 1] [--bi 0] [--wms 0]
  node scripts/manage-global-user.mjs link-erp-google --id <ERP사번/ID> --email <Google이메일> [--name <표시이름>] [--emp-seq <사번코드>] [--unlink]`);
  } finally {
    await store.close();
  }
}

main().catch((err) => {
  console.error('[오류]', err?.message || err);
  process.exit(1);
});
