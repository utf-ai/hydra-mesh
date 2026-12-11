// A Hydra server for recording the video: the same code and rules as the live demo. With
// NAMES=generic the ten organisations carry kinds of government body (Ministry, Province, ...)
// instead of the names of the municipalities.
// usage: ADMIN_PASSWORD=... PORT=3200 [NAMES=generic] node tools/video/server.mjs
import { ORGS } from '../../src/orgs.js';
import { createHydraServer } from '../../src/app.js';

export const KINDS = {
  amsterdam: 'Ministry',
  rotterdam: 'Agency',
  utrecht: 'Province',
  eindhoven: 'City',
  groningen: 'Safety region',
  zwolle: 'Water board',
  maastricht: 'Inspectorate',
  tilburg: 'Town',
  enschede: 'Health service',
  middelburg: 'Small town',
};

if (process.env.NAMES === 'generic') for (const o of ORGS) o.name = KINDS[o.id] ?? o.name;

const password = process.env.ADMIN_PASSWORD;
if (!password) {
  console.error('Set ADMIN_PASSWORD first.');
  process.exit(2);
}
const port = Number(process.env.PORT) || 3200;
const { httpServer } = createHydraServer({ password });
httpServer.listen(port, () => console.log(`Hydra video server on http://localhost:${port}`));
