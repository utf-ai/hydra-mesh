# The video

A captioned video of about 77 seconds (1080 x 1350, for a social feed): why the network needs
organisations to join, then one organisation's phone, then the whole country on the big screen.
Everything in it is a real recording of the demo; only the organisations carry kinds of
government body (Ministry, Province, Water board, ...) instead of real names. The pace is calm on
purpose: one thing changes at a time, and busy moments play slower than real time.

```sh
cd tools/video && npm install
ADMIN_PASSWORD=... PORT=3200 node server.mjs                 # the demo, with the generic names
HYDRA_PASSWORD=... node record.mjs http://localhost:3200 raw  # one session: phone, big screen, bots
node render.mjs --board raw --out hydra.mp4                   # the video
node render.mjs --board raw --stills 0,12,30,41 --out stills  # single frames, to review
```

`record.mjs` plays one session in headless Chrome: the phone onboards as the Ministry and sends,
nine bot phones join and two of them keep sending, the presenter starts the game, switches the
mesh on and fires the missile. It saves every frame Chrome paints, with Chrome's own time stamps,
so the phone, the big screen and every tap share one clock.

`render.mjs` draws the video frame by frame from `compose.html` and `compose.js` and pipes the
frames to ffmpeg. The script places everything relative to the session's own events (pick, join,
start, missile, ...), so a new recording needs no new numbers. A session can come from more than
one take: `--onboard` for the phone's onboarding, `--play` for the phone while it sends, `--board`
for the big screen.

Recording wants a quiet machine: under load Chrome paints the big screen at fewer frames a
second, and the video stutters. Check the gaps between frames before rendering a take.

The password is never in this repository. Set `CHROME_PATH` when Chrome is elsewhere.
