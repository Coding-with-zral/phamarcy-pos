// Cloudflare D1 helper utilities

export async function first(db, sql, params = []) {
  try {
    const bound = params.length > 0 ? db.prepare(sql).bind(...params) : db.prepare(sql);
    const row = await bound.first();
    return row || undefined;
  } catch (e) {
    console.error('D1.first Error:', e.message, 'SQL:', sql);
    return undefined;
  }
}

export async function all(db, sql, params = []) {
  try {
    const bound = params.length > 0 ? db.prepare(sql).bind(...params) : db.prepare(sql);
    const { results } = await bound.all();
    return results || [];
  } catch (e) {
    console.error('D1.all Error:', e.message, 'SQL:', sql);
    return [];
  }
}

export async function run(db, sql, params = []) {
  try {
    const bound = params.length > 0 ? db.prepare(sql).bind(...params) : db.prepare(sql);
    const result = await bound.run();
    return {
      changes: result.meta?.changes || 0,
      lastInsertRowid: Number(result.meta?.last_row_id || result.lastInsertRowid) || 0
    };
  } catch (e) {
    console.error('D1.run Error:', e.message, 'SQL:', sql);
    throw e;
  }
}

export async function exec(db, sql) {
  try {
    await db.exec(sql);
  } catch (e) {
    console.error('D1.exec Error:', e.message);
    throw e;
  }
}

export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization'
    }
  });
}

export function cors() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Max-Age': '86400'
    }
  });
}

export function hasJwtSecret(env) {
  return typeof env.JWT_SECRET === 'string' && env.JWT_SECRET.length >= 32;
}

export async function authenticate(request, env) {
  if (!hasJwtSecret(env) || !env.DB) return null;
  const authHeader = request.headers.get('authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  try {
    const payload = await verifyJwt(authHeader.slice(7), env.JWT_SECRET);
    if (!Number.isSafeInteger(payload.id) || payload.id < 1) return null;
    // Recheck account state and role instead of trusting stale session claims.
    const user = await first(env.DB,
      'SELECT id, username, role, full_name FROM users WHERE id = ? AND is_active = 1', [payload.id]);
    return user || null;
  } catch {
    return null;
  }
}

// Simple JWT verify without jsonwebtoken library
async function verifyJwt(token, secret) {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Invalid token');

  const header = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(parts[0].replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))));
  const payload = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))));

  // Require a signed, expiring HS256 token.
  if (header.alg !== 'HS256' || !Number.isSafeInteger(payload.exp) || payload.exp <= Math.floor(Date.now() / 1000)) {
    throw new Error('Token expired');
  }

  // Verify signature using Web Crypto API
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify']
  );

  const data = encoder.encode(parts[0] + '.' + parts[1]);
  const signature = Uint8Array.from(atob(parts[2].replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));

  const valid = await crypto.subtle.verify('HMAC', key, signature, data);
  if (!valid) throw new Error('Invalid signature');

  return payload;
}

// Simple JWT sign
export async function signJwt(payload, secret, expiresIn = 604800) {
  if (!hasJwtSecret({ JWT_SECRET: secret })) throw new Error('JWT secret unavailable');
  const header = { alg: 'HS256', typ: 'JWT' };
  const now = Math.floor(Date.now() / 1000);
  const fullPayload = { ...payload, iat: now, exp: now + expiresIn };

  const encoder = new TextEncoder();
  const headerB64 = btoa(JSON.stringify(header)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const payloadB64 = btoa(String.fromCharCode(...encoder.encode(JSON.stringify(fullPayload)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(headerB64 + '.' + payloadB64));
  const sigB64 = btoa(String.fromCharCode(...new Uint8Array(signature))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  return headerB64 + '.' + payloadB64 + '.' + sigB64;
}
