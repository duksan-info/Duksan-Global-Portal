/**
 * 운영 기동 전 점검 (scripts/preflight.mjs)
 *
 * 65번 통합 서버에서 글로벌 포털을 띄우기 전에 .env 와 포트를 검사합니다.
 * 비밀번호·AUTH_SECRET 값은 절대 출력하지 않습니다.
 *
 *   node scripts/preflight.mjs                 점검 (문제가 있으면 종료 코드 1)
 *   node scripts/preflight.mjs --print-port    사용할 포트 번호만 출력
 *   PORTAL_DIR=D:\경로 node scripts/preflight.mjs   덕산 포탈 폴더가 기본 위치가 아닐 때
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RESERVED_PORTS = [3000, 3001, 3100, 3101, 3200, 3201];

function readEnv(file) {
  return fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : null;
}

const env = readEnv(path.join(root, '.env'));
const port = Number(env?.PORT || 4173);

if (process.argv.includes('--print-port')) {
  process.stdout.write(String(port));
  process.exit(0);
}

const errors = [];
const warnings = [];

function parseUrl(name, { required }) {
  const value = (env[name] || '').trim();
  if (!value) {
    if (required) errors.push(`${name} 이 비어 있습니다.`);
    return null;
  }
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('protocol');
    if (['127.0.0.1', 'localhost', '[::1]', '0.0.0.0'].includes(url.hostname)) {
      errors.push(`${name} 이 ${url.hostname} 입니다. 사용자 PC 자신을 가리키므로 서버 IP(192.168.200.65)로 바꾸세요.`);
    }
    return url;
  } catch {
    errors.push(`${name} 주소 형식이 올바르지 않습니다.`);
    return null;
  }
}

function canListen(portNumber) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', (err) => resolve(err.code || 'ERROR'));
    server.listen(portNumber, '0.0.0.0', () => server.close(() => resolve(null)));
  });
}

async function isOurServer(portNumber) {
  try {
    const res = await fetch(`http://127.0.0.1:${portNumber}/api/auth/me`, { signal: AbortSignal.timeout(3000) });
    const body = await res.json();
    return typeof body.authenticated === 'boolean' && 'dbName' in body;
  } catch {
    return false;
  }
}

const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number);
if (nodeMajor < 22 || (nodeMajor === 22 && nodeMinor < 13)) {
  errors.push(`Node.js ${process.version} 는 지원하지 않습니다. 22.13 이상(권장: 24 LTS)을 설치하세요.`);
}

if (!env) {
  errors.push('.env 파일이 없습니다. .env.example 을 복사해 작성하세요.');
} else {
  // 1. 포트
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    errors.push('PORT 값이 올바르지 않습니다.');
  } else if (RESERVED_PORTS.includes(port)) {
    errors.push(`PORT=${port} 는 DUKSAN Portal 전용 포트입니다. 4173 또는 80 을 사용하세요.`);
  } else {
    const code = await canListen(port);
    if (code && !(await isOurServer(port))) {
      errors.push(`PORT=${port} 를 다른 프로그램이 이미 사용 중이거나 열 수 없습니다(${code}). 80 이라면 IIS 를 확인하세요.`);
    }
  }

  // 2. DB
  const dbUrl = env.DATABASE_URL || '';
  if (!dbUrl || /<DB_|<[A-Z_]+>/.test(dbUrl)) {
    errors.push('DATABASE_URL 에 실제 접속 정보가 입력되지 않았습니다.');
  } else {
    const dbName = dbUrl.match(/database=([^;]+)/i)?.[1] || '';
    if (/TEST|DEV/i.test(dbName)) {
      warnings.push(`DATABASE_URL 이 테스트 DB(${dbName})를 가리킵니다. 운영 전환 시 DUKSAN 으로 바꾸세요.`);
    }
  }

  // 3. 세션 비밀키
  const secret = env.AUTH_SECRET || '';
  if (secret.length < 32 || /change|dev-secret|replace-with/i.test(secret)) {
    errors.push('AUTH_SECRET 이 32자 미만이거나 예시 문구 그대로입니다. 새 무작위 값을 입력하세요.');
  }
  const candidates = [process.env.PORTAL_DIR, path.resolve(root, '..', 'DUKSAN-Portal'), 'C:\\DUKSAN-Portal'].filter(Boolean);
  const portalEnv = candidates.map((dir) => readEnv(path.join(dir, '.env'))).find(Boolean);
  if (!portalEnv) {
    warnings.push('DUKSAN-Portal 의 .env 를 찾지 못해 AUTH_SECRET 중복 여부를 확인하지 못했습니다. 두 값이 서로 다른지 직접 확인하세요.');
  } else if (secret && portalEnv.AUTH_SECRET === secret) {
    errors.push('AUTH_SECRET 이 DUKSAN Portal 과 같습니다. 일반 사용자가 관리자 콘솔에 들어갈 수 있으므로 반드시 다른 값을 쓰세요.');
  }

  // 4. 연결 주소
  const portal = parseUrl('PORTAL_URL', { required: true });
  const bi = parseUrl('BI_URL', { required: false });
  parseUrl('WMS_URL', { required: false });
  if (portal && bi && portal.host === bi.host) {
    errors.push('BI_URL 이 덕산 포탈과 같은 주소입니다. BI 를 운영하지 않으면 BI_URL 을 비우세요.');
  }

  // 5. 덕산 포탈 자동 로그인(SSO)
  const ssoSecret = env.SSO_EXCHANGE_SECRET || '';
  if (!ssoSecret) {
    warnings.push('SSO_EXCHANGE_SECRET 이 없어 덕산 포탈에서 다시 로그인해야 합니다. node scripts/link-sso.mjs 로 설정하세요.');
  } else if (ssoSecret.length < 32 || ssoSecret === secret || ssoSecret === portalEnv?.AUTH_SECRET) {
    errors.push('SSO_EXCHANGE_SECRET 이 32자 미만이거나 AUTH_SECRET 과 같습니다. node scripts/link-sso.mjs --renew 로 다시 만드세요.');
  } else if (portalEnv && portalEnv.SSO_EXCHANGE_SECRET !== ssoSecret) {
    errors.push('SSO_EXCHANGE_SECRET 이 덕산 포탈과 다릅니다. node scripts/link-sso.mjs 로 맞추세요.');
  } else if (portalEnv && portalEnv.GLOBAL_PORTAL_INTERNAL_URL !== `http://127.0.0.1:${port}`) {
    warnings.push(`덕산 포탈의 GLOBAL_PORTAL_INTERNAL_URL 이 이 서버의 포트(${port})와 다릅니다. node scripts/link-sso.mjs 로 맞추세요.`);
  }
  const dbOf = (url) => (url || '').match(/database=([^;]+)/i)?.[1]?.trim().toUpperCase() || '';
  if (portalEnv && dbOf(portalEnv.DATABASE_URL) !== dbOf(env.DATABASE_URL)) {
    errors.push(`두 포탈의 DB가 다릅니다 (글로벌: ${dbOf(env.DATABASE_URL) || '없음'}, 덕산 포탈: ${dbOf(portalEnv.DATABASE_URL) || '없음'}). 같은 DB를 써야 합니다.`);
  }

  // 6. 클라우드 관문 기능
  if (env.CLOUD_GATEWAY_ENABLED === 'true') {
    warnings.push('CLOUD_GATEWAY_ENABLED=true 입니다. 해외 직원·바이어 로그인이 열립니다. 65번 사내 서버에서는 꺼 두세요.');
  }
  if (!bi) console.log('  - DUKSAN BI: 미운영(BI_URL 비어 있음). 화면에서 숨겨집니다.');
}

for (const w of warnings) console.log(`[주의] ${w}`);
for (const e of errors) console.log(`[오류] ${e}`);
if (errors.length > 0) process.exit(1);
console.log(`  ✓ 사전 점검 통과 (PORT=${port})`);
