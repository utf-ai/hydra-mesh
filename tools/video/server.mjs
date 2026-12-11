// A Hydra server for recording the public video. Same code and rules as the live demo; only the
// labels differ: the ten organisations carry kinds of government body instead of the names of
// real municipalities, so a public video names no government body.
// usage: ADMIN_PASSWORD=... PORT=3200 node tools/video/server.mjs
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

for (const o of ORGS) o.name = KINDS[o.id] ?? o.name;

const password = process.env.ADMIN_PASSWORD;
if (!password) {
  console.error('Set ADMIN_PASSWORD first.');
  process.exit(2);
}
const port = Number(process.env.PORT) || 3200;
const { httpServer } = createHydraServer({ password });
httpServer.listen(port, () => console.log(`Hydra video server on http://localhost:${port}`));
