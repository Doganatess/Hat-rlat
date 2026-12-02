import crypto from 'node:crypto';

function safeTimingEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export async function verifyCronRequestAuth(options: {
  authorizationHeader?: string;
}): Promise<{authorized: boolean; method: 'cron_secret' | 'none'; reason?: string}> {
  const cronSecret = process.env.CRON_SECRET?.trim() || '';
  if (!cronSecret) {
    return {
      authorized: false,
      method: 'none',
      reason: 'CRON_SECRET ortam değişkeni tanımlı değil.',
    };
  }

  const authHeader = options.authorizationHeader?.trim() || '';
  if (!authHeader.startsWith('Bearer ')) {
    return {
      authorized: false,
      method: 'none',
      reason: 'Authorization: Bearer <CRON_SECRET> başlığı eksik.',
    };
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (token && safeTimingEqual(token, cronSecret)) {
    return {authorized: true, method: 'cron_secret'};
  }

  return {
    authorized: false,
    method: 'cron_secret',
    reason: 'Geçersiz CRON_SECRET anahtarı.',
  };
}
