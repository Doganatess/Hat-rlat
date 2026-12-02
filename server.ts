import {createApiApp} from './server/app.ts';

// Vercel-compatible serverless Express export (no app.listen, no setInterval)
const app = createApiApp();

export default app;
