// Leave a Hydra server clean: every municipality free, back to the lobby, the mesh on.
// usage: HYDRA_PASSWORD=... node cleanup.mjs <baseUrl>
import { io } from 'socket.io-client';

const BASE = process.argv[2] ?? 'http://localhost:3123';
const PASSWORD = process.env.HYDRA_PASSWORD;
if (!PASSWORD) {
  console.error('Set HYDRA_PASSWORD to the presenter password first.');
  process.exit(2);
}

const res = await fetch(`${BASE}/admin/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ password: PASSWORD }),
});
if (!res.ok) throw new Error(`login ${res.status}`);
const cookie = res.headers.get('set-cookie').split(';')[0];
const s = io(`${BASE}/admin`, { transports: ['websocket'], extraHeaders: { cookie }, forceNew: true });
await new Promise((r, j) => {
  s.once('init', r);
  s.once('connect_error', j);
});
s.emit('releaseAll');
s.emit('resetAll');
const snap = await new Promise((r) => {
  const on = (x) => {
    if (!x.started && x.joined === 0) {
      s.off('snapshot', on);
      r(x);
    }
  };
  s.on('snapshot', on);
});
console.log(`clean: started=${snap.started} joined=${snap.joined} meshOn=${snap.meshOn} attacked=${snap.attacked} running=${snap.totals.running}`);
s.disconnect();
process.exit(0);
