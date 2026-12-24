import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * 같은 서버의 덕산 포탈로 넘어갈 때 쓰는 일회용 SSO 코드 저장소
 *
 * - 코드는 의미 없는 난수입니다. 사용자 ID, 이름, 사번은 주소에 넣지 않습니다.
 * - 60초 안에 한 번만 쓸 수 있고, 확인에 실패해도 즉시 폐기합니다.
 * - nonce 쿠키로 '코드를 발급받은 브라우저'에서만 쓸 수 있게 묶습니다.
 * - 메모리에만 보관하므로 글로벌 포털을 재시작하면 남은 코드는 모두 무효가 됩니다.
 */
const CODE_TTL_MS = 60_000;
const MAX_PENDING_CODES = 5_000;
const pending = new Map();

export const SSO_NONCE_COOKIE = 'duksan_sso_nonce';

const sha256 = (value) => createHash('sha256').update(String(value)).digest();

function cleanup() {
  const now = Date.now();
  for (const [key, entry] of pending) {
    if (entry.expiresAt <= now) pending.delete(key);
  }
  // Map 은 넣은 순서를 유지하므로 가장 오래된 코드부터 버립니다.
  for (const key of pending.keys()) {
    if (pending.size < MAX_PENDING_CODES) break;
    pending.delete(key);
  }
}

export function issueSsoCode({ service, user, bound }) {
  cleanup();
  const code = randomBytes(32).toString('base64url');
  const nonce = bound ? randomBytes(32).toString('base64url') : null;
  pending.set(sha256(code).toString('hex'), {
    service,
    user,
    nonceHash: nonce ? sha256(nonce) : null,
    expiresAt: Date.now() + CODE_TTL_MS,
  });
  return { code, nonce, ttlSeconds: CODE_TTL_MS / 1000 };
}

export function redeemSsoCode({ code, service, nonce }) {
  const key = sha256(code || '').toString('hex');
  const entry = pending.get(key);
  if (!entry) return { ok: false, reason: 'UNKNOWN_OR_USED_CODE' };
  pending.delete(key);
  if (entry.expiresAt <= Date.now()) return { ok: false, reason: 'EXPIRED_CODE', user: entry.user };
  if (entry.service !== service) return { ok: false, reason: 'SERVICE_MISMATCH', user: entry.user };
  if (entry.nonceHash && !timingSafeEqual(entry.nonceHash, sha256(nonce || ''))) {
    return { ok: false, reason: 'BROWSER_MISMATCH', user: entry.user };
  }
  return { ok: true, user: entry.user };
}
