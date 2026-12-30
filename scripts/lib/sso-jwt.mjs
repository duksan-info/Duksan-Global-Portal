import {
  createPrivateKey,
  createPublicKey,
  createSign,
  createVerify,
  generateKeyPairSync,
  randomUUID,
} from 'node:crypto';

let cachedKeys = null;
const consumedTickets = new Map();

function cleanupConsumedTickets() {
  const now = Date.now();
  for (const [jti, expMs] of consumedTickets.entries()) {
    if (expMs <= now) consumedTickets.delete(jti);
  }
}

function buildCachedKeyBundle(kid, privateKeyPem) {
  const privateKey = createPrivateKey(privateKeyPem);
  const publicKey = createPublicKey(privateKey);
  const jwk = publicKey.export({ format: 'jwk' });
  return {
    kid,
    privateKey,
    publicKey,
    publicJwk: { ...jwk, alg: 'RS256', use: 'sig', kid },
  };
}

export async function getSsoKeyPair(globalStore) {
  if (cachedKeys) return cachedKeys;

  const envPriv = process.env.SSO_PRIVATE_KEY_PEM;
  if (envPriv) {
    const kid = process.env.SSO_KEY_ID || 'duksan-global-rs256-env';
    cachedKeys = buildCachedKeyBundle(kid, envPriv.replace(/\\n/g, '\n'));
    return cachedKeys;
  }

  if (!globalStore) {
    throw new Error('SSO 키 로드를 위한 globalStore 인스턴스가 필요합니다.');
  }

  const stored = await globalStore.getActiveSsoSigningKey();
  if (stored) {
    cachedKeys = buildCachedKeyBundle(stored.kid, stored.private_key_pem);
    return cachedKeys;
  }

  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const generatedKid = `duksan-rs256-${randomUUID().slice(0, 8)}`;
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });

  const persisted = await globalStore.saveSsoSigningKey({
    kid: generatedKid,
    privateKeyPem,
    publicKeyPem,
  });

  cachedKeys = buildCachedKeyBundle(
    persisted?.kid || generatedKid,
    persisted?.private_key_pem || privateKeyPem
  );
  return cachedKeys;
}

export async function issueSsoTicket({
  globalStore,
  issuer,
  audience,
  user,
  permissions,
  dbName = null,
  lang = 'ko',
  ttlSeconds = 60,
}) {
  const { kid, privateKey } = await getSsoKeyPair(globalStore);
  const nowSec = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT', kid };
  const payload = {
    iss: issuer,
    aud: audience,
    sub: user.userId,
    jti: randomUUID(),
    iat: nowSec,
    exp: nowSec + ttlSeconds,
    name: user.userName,
    email: user.email || user.userId,
    accountType: user.accountType || 'ERP',
    empSeq: user.empSeq || 0,
    partnerCustSeq: user.partnerCustSeq || null,
    partnerName: user.partnerName || null,
    countryCode: user.countryCode || null,
    dbName: dbName || null,
    lang,
    services: {
      portal: Boolean(permissions.portal),
      bi: Boolean(permissions.bi),
      wms: Boolean(permissions.wms),
    },
  };

  const encodedHeader = Buffer.from(JSON.stringify(header), 'utf8').toString('base64url');
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signingInput = `${encodedHeader}.${encodedPayload}`;

  const signer = createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = signer.sign(privateKey).toString('base64url');

  return {
    ticket: `${signingInput}.${signature}`,
    jti: payload.jti,
    expiresAt: (nowSec + ttlSeconds) * 1000,
    ttlSeconds,
  };
}

export async function verifyAndConsumeSsoTicket({
  globalStore,
  ticket,
  expectedAudience,
  consume = true,
}) {
  cleanupConsumedTickets();
  const parts = String(ticket || '').split('.');
  if (parts.length !== 3) return { valid: false, reason: 'MALFORMED_TOKEN' };

  const [encodedHeader, encodedPayload, signature] = parts;
  const { publicKey } = await getSsoKeyPair(globalStore);

  const verifier = createVerify('RSA-SHA256');
  verifier.update(`${encodedHeader}.${encodedPayload}`);
  verifier.end();

  const sigOk = verifier.verify(publicKey, Buffer.from(signature, 'base64url'));
  if (!sigOk) return { valid: false, reason: 'INVALID_SIGNATURE' };

  let payload;
  try {
    payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
  } catch {
    return { valid: false, reason: 'INVALID_PAYLOAD' };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp < nowSec) {
    return { valid: false, reason: 'TOKEN_EXPIRED' };
  }
  if (expectedAudience && payload.aud !== expectedAudience) {
    return { valid: false, reason: 'AUDIENCE_MISMATCH' };
  }
  if (consume) {
    if (consumedTickets.has(payload.jti)) {
      return { valid: false, reason: 'TICKET_ALREADY_USED' };
    }
    consumedTickets.set(payload.jti, payload.exp * 1000 + 60_000);
  }

  return { valid: true, claims: payload };
}
