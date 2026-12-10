import crypto from 'node:crypto';
import { createHydraServer } from './src/app.js';

const production = process.env.NODE_ENV === 'production';
const port = Number(process.env.PORT) || 3000;

let password = process.env.ADMIN_PASSWORD;
if (!password) {
  if (production) {
    console.error('ADMIN_PASSWORD is not set: refusing to start without a presenter password.');
    process.exit(1);
  }
  password = crypto.randomBytes(6).toString('base64url');
  console.log(`No ADMIN_PASSWORD set. Presenter password for this run: ${password}`);
}

const { httpServer } = createHydraServer({
  password,
  secret: process.env.SESSION_SECRET || undefined,
  durationMs: (Number(process.env.REQUEST_SECONDS) || 10) * 1000,
  production,
});

httpServer.listen(port, () => {
  console.log(`Hydra demo on http://localhost:${port}  (big screen: /admin)`);
});
