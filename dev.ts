import 'dotenv/config';
import {createServer as createViteServer} from 'vite';
import {createApiApp} from './server/app.ts';

async function startLocalDevServer() {
  const app = createApiApp();
  const port = Number(process.env.PORT || 3000);

  const vite = await createViteServer({
    server: {middlewareMode: true},
    appType: 'spa',
  });
  app.use(vite.middlewares);

  app.listen(port, '0.0.0.0', () => {
    console.log(`Hatırlat yerel geliştirme sunucusu 0.0.0.0:${port} adresinde çalışıyor.`);
  });
}

startLocalDevServer().catch((err) => {
  console.error('Yerel geliştirme sunucusu başlatılamadı:', err);
  process.exit(1);
});
