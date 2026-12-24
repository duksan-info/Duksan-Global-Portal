/**
 * 글로벌 포털 계정 관리 CLI
 *
 * - reset-mfa: 휴대폰 분실 등으로 OTP 를 쓸 수 없는 사용자의 2차 인증을 초기화합니다. (ERP 계정 포함)
 * - upsert / list: 해외 현지 직원(GLOBAL_STAFF), 해외 거래처/바이어(PARTNER) 계정.
 *   .env 의 CLOUD_GATEWAY_ENABLED=true 일 때만 로그인할 수 있으며, 65번 사내 서버에서는 사용하지 않습니다.
 *
 * 사용 예시:
 *   node scripts/manage-global-user.mjs reset-mfa --id hong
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

const dbPath =
  process.env.GLOBAL_AUTH_DB_PATH ||
  path.resolve(projectRoot, process.env.GLOBAL_DATA_DIR || 'data', 'global-auth.sqlite');

const store = getGlobalStore(dbPath);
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

if (command === 'list') {
  const rows = store.listGlobalUsers();
  console.table(rows);
  process.exit(0);
}

if (command === 'upsert') {
  const f = parseFlags(rest);
  if (!/^[^\s@]+@[^\s@]+$/.test(f.id || '')) {
    console.error('오류: --id 는 이메일 형식이어야 합니다. ERP 사용자 ID(admin 등)와 겹치는 것을 막기 위해서입니다.');
    process.exit(1);
  }
  if (process.env.CLOUD_GATEWAY_ENABLED !== 'true') {
    console.warn('[주의] CLOUD_GATEWAY_ENABLED 가 꺼져 있어 이 계정은 아직 로그인할 수 없습니다.');
  }
  store.upsertGlobalUser({
    userId: f.id,
    password: f.password,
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
  process.exit(0);
}

if (command === 'reset-mfa') {
  const f = parseFlags(rest);
  if (!f.id) {
    console.error('오류: --id <사용자 ID> 값이 필요합니다.');
    process.exit(1);
  }
  const accountType = f.id.includes('@') && store.findGlobalUser(f.id) ? 'GLOBAL' : 'ERP';
  store.saveUserTotp({ userId: f.id, accountType, totpSecret: null, mfaEnabled: false });
  store.recordAudit({ eventType: 'MFA_RESET_BY_ADMIN', userId: f.id, accountType });
  console.log(`[완료] ${f.id} 계정의 OTP 를 초기화했습니다. 다음 로그인부터 OTP 를 묻지 않습니다.`);
  process.exit(0);
}

console.log(`사용법:
  node scripts/manage-global-user.mjs reset-mfa --id <사용자 ID>
  node scripts/manage-global-user.mjs list
  node scripts/manage-global-user.mjs upsert --id <ID> --name <이름> --type <GLOBAL_STAFF|PARTNER> --country <CN|TH|US...> [--cust-seq <ERP거래처코드>] [--partner-name <거래처명>] [--countries CN,TH,KR] [--portal 1] [--bi 0] [--wms 0] --password <비밀번호>`);
