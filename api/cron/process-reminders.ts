import type {VercelRequest, VercelResponse} from '@vercel/node';
import {verifyCronRequestAuth} from '../../server/cronAuth.ts';
import {isDatabaseConfigured} from '../../server/db.ts';
import {isVapidConfigured, processDueReminders} from '../../server/pushScheduler.ts';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    res.status(405).json({error: 'Yalnızca POST isteği desteklenir.'});
    return;
  }

  const authHeader = req.headers.authorization;
  const authResult = await verifyCronRequestAuth({
    authorizationHeader: Array.isArray(authHeader) ? authHeader[0] : authHeader,
  });

  if (!authResult.authorized) {
    res.status(401).json({error: authResult.reason || 'Yetkisiz zamanlayıcı isteği.'});
    return;
  }

  if (!isDatabaseConfigured()) {
    res.status(503).json({error: 'TURSO_DATABASE_URL tanımlı değil.'});
    return;
  }

  if (!isVapidConfigured()) {
    res.status(503).json({error: 'VAPID_PUBLIC_KEY veya VAPID_PRIVATE_KEY tanımlı değil.'});
    return;
  }

  try {
    const summary = await processDueReminders();
    res.status(200).json({ok: true, ...summary});
  } catch (err) {
    console.error('[Cron Hatası]', err);
    res.status(500).json({error: 'Zamanlayıcı çalıştırılırken sunucu hatası oluştu.'});
  }
}
