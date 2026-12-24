/**
 * 글로벌 포털 ↔ 덕산 포탈 SSO 연결 설정 (scripts/link-sso.mjs)
 *
 * 두 프로젝트의 .env 에 같은 SSO_EXCHANGE_SECRET 을 넣고, 덕산 포탈에 글로벌 포털의 내부 주소를 적습니다.
 * 이미 맞게 설정돼 있으면 아무것도 바꾸지 않습니다. 비밀키 값은 화면에 출력하지 않습니다.
 *
 *   node scripts/link-sso.mjs            설정 (필요할 때만 변경)
 *   node scripts/link-sso.mjs --renew    비밀키를 새로 발급
 *   PORTAL_DIR=<경로> 환경변수로 덕산 포탈 폴더를 직접 지정할 수 있습니다.
 *
 * 변경된 .env 는 각 서비스를 재시작해야 적용됩니다.
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const portalDir = [process.env.PORTAL_DIR, path.resolve(root, '..', 'DUKSAN-Portal'), 'C:\\DUKSAN-Portal']
  .filter(Boolean)
  .find((dir) => fs.existsSync(path.join(dir, '.env')));
const globalEnvFile = path.join(root, '.env');

function fail(message) {
  console.log(`[오류] ${message}`);
  process.exit(1);
}

if (!fs.existsSync(globalEnvFile)) fail('글로벌 포털의 .env 가 없습니다. 먼저 .env 를 작성하세요.');
if (!portalDir) fail('덕산 포탈의 .env 를 찾을 수 없습니다. 덕산 포탈을 먼저 설치하거나 PORTAL_DIR 로 폴더를 지정하세요.');
const portalEnvFile = path.join(portalDir, '.env');

/** 해당 항목만 바꾸고 나머지 줄, 주석, 줄바꿈 형식은 그대로 둡니다. */
function setEnvValues(file, values) {
  const original = fs.readFileSync(file, 'utf8');
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  let text = original;
  for (const [key, value] of Object.entries(values)) {
    const line = `${key}="${value}"`;
    const pattern = new RegExp(`^[ \\t]*${key}[ \\t]*=.*$`, 'm');
    if (pattern.test(text)) {
      text = text.replace(pattern, () => line + (eol === '\r\n' ? '\r' : ''));
      text = text.replace(/\r\r\n/g, '\r\n');
    } else {
      text = `${text}${text === '' || text.endsWith('\n') ? '' : eol}${line}${eol}`;
    }
  }
  if (text === original) return false;
  const tmp = `${file}.sso-tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
  return true;
}

const globalEnv = dotenv.parse(fs.readFileSync(globalEnvFile));
const portalEnv = dotenv.parse(fs.readFileSync(portalEnvFile));
const authSecrets = [globalEnv.AUTH_SECRET, portalEnv.AUTH_SECRET];
const isUsable = (value) => Boolean(value) && value.length >= 32 && !authSecrets.includes(value);

let secret = [globalEnv.SSO_EXCHANGE_SECRET, portalEnv.SSO_EXCHANGE_SECRET].find(isUsable);
if (!secret || process.argv.includes('--renew')) secret = randomBytes(48).toString('base64url');

const port = Number(globalEnv.PORT || 4173);
const globalChanged = setEnvValues(globalEnvFile, { SSO_EXCHANGE_SECRET: secret });
const portalChanged = setEnvValues(portalEnvFile, {
  SSO_EXCHANGE_SECRET: secret,
  GLOBAL_PORTAL_INTERNAL_URL: `http://127.0.0.1:${port}`,
});

console.log(`  ✓ SSO 연결 설정 완료 (덕산 포탈: ${portalDir})`);
if (globalChanged) console.log('  - 글로벌 포털 .env 를 변경했습니다. 글로벌 포털을 재시작하세요.');
if (portalChanged) {
  console.log('  - 덕산 포탈 .env 를 변경했습니다. 덕산 포탈에도 적용해야 합니다.');
  console.log('    개발 PC: 개발 서버 재시작 / 운영서버: C:\\DUKSAN-Portal 에서 .\\deploy\\02_deploy_prod_update.ps1 실행');
}
if (!globalChanged && !portalChanged) console.log('  - 이미 올바르게 설정돼 있어 변경하지 않았습니다.');
