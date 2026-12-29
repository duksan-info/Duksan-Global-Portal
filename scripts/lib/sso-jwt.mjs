import {
  createPrivateKey,
  createPublicKey,
  createSign,
  createVerify,
  generateKeyPairSync,
  randomUUID,
} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

let cachedKeys = null;
const consumedTickets = new Map();

function cleanupConsumedTickets() {
  const now = Date.now();
  for (const [jti, expMs] of consumedTickets.entries()) {
    if (expMs <= now) consumedTickets.delete(jti);
  }
}

export function getSsoKeyPair(dataDir) {
  if (cachedKeys) return cachedKeys;

  const envPriv = process.env.SSO_PRIVATE_KEY_PEM;
  if (envPriv) {
    const privateKey = createPrivateKey(envPriv.replace(/\\n/g, '\n'));
    const publicKey = createPublicKey(privateKey);
    const jwk = publicKey.export({ format: 'jwk' });
    cachedKeys = {
      kid: process.env.SSO_KEY_ID || 'duksan-global-rs256-env',
      privateKey,
      publicKey,
      publicJwk: { ...jwk, alg: 'RS256', use: 'sig', kid: process.env.SSO_KEY_ID || 'duksan-global-rs256-env' },
    };
    return cachedKeys;
  }

  fs.mkdirSync(dataDir, { recursive: true });
  const keyFile = path.join(dataDir, 'sso-rs256.key.json');

  if (fs.existsSync(keyFile)) {
    const stored = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
    const privateKey = createPrivateKey(stored.privateKeyPem);
    const publicKey = createPublicKey(privateKey);
    const jwk = publicKey.export({ format: 'jwk' });
    cachedKeys = {
      kid: stored.kid,
      privateKey,
      publicKey,
      publicJwk: { ...jwk, alg: 'RS256', use: 'sig', kid: stored.kid },
    };
    return cachedKeys;
  }

  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const kid = `duksan-rs256-${randomUUID().slice(0, 8)}`;
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });

  fs.writeFileSync(
    keyFile,
    JSON.stringify({ kid, privateKeyPem, publicKeyPem, createdAt: new Date().toISOString() }, null, 2),
    { mode: 0o600 }
  );

  const jwk = publicKey.export({ format: 'jwk' });
  cachedKeys = {
    kid,
    privateKey,
    publicKey,
    publicJwk: { ...jwk, alg: 'RS256', use: 'sig', kid },
  };
  return cachedKeys;
}

export function issueSsoTicket({
  dataDir,
  issuer,
  audience,
  user,
  permissions,
  dbName = null,
  lang = 'ko',
  ttlSeconds = 60,
}) {
  const { kid, privateKey } = getSsoKeyPair(dataDir);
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

export function verifyAndConsumeSsoTicket({ dataDir, ticket, expectedAudience, consume = true }) {
  cleanupConsumedTickets();
  const parts = String(ticket || '').split('.');
  if (parts.length !== 3) return { valid: false, reason: 'MALFORMED_TOKEN' };

  const [encodedHeader, encodedPayload, signature] = parts;
  const { publicKey } = getSsoKeyPair(dataDir);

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
