# The video

A captioned video of about 73 seconds (1080 x 1350, for a social feed), with its own soundtrack,
in four parts:

1. **Today.** Every organisation runs its own GPUs and spills over to one central data centre.
   A missile takes the data centre: its work is lost, new work is refused.
2. **With Hydra.** The same loss with the mesh on: the work runs on idle GPUs across the
   country, nothing is lost.
3. **The hard part.** More than 600 government organisations, most of whom see joining as a
   problem: one tile each, and one turns blue.
4. **What Hydra does.** That organisation's phone: you just bought 80 GPUs, do it yourself is
   the wrong choice, Hydra sets them up, your endpoint, the confidential flag.

Everything on the map and the phone is a real recording of the demo. The pace is calm on
purpose: one thing changes at a time, and busy moments play slower than real time.

```sh
cd tools/video && npm install
ADMIN_PASSWORD=... PORT=3200 node server.mjs                                    # the demo
HYDRA_PASSWORD=... node record.mjs http://localhost:3200 raw-outage outage      # part 1
HYDRA_PASSWORD=... node record.mjs http://localhost:3200 raw-rescue rescue      # part 2
HYDRA_PASSWORD=... node record.mjs http://localhost:3200 raw-phone phone-only   # part 4
node render.mjs --outage raw-outage --board raw-rescue --onboard raw-phone --play raw-phone --out hydra.mp4
node render.mjs ... --stills 0,12,30 --out stills                       # single frames, to review
node render.mjs ... --audio-only --video silent.mp4 --out hydra.mp4     # a new soundtrack only
```

`record.mjs` plays one session in headless Chrome and saves every frame Chrome paints, with
Chrome's own time stamps, so the phone, the big screen and every tap share one clock.
`outage` and `rescue` record the big screen only (every organisation a bot; the mesh stays off,
or goes on before the missile). `phone-only` records the phone onboarding as Amsterdam without
the big screen; `phone` records both. Big-screen-only takes are lighter, so smoother: under load
Chrome paints fewer frames a second and the video stutters, so check the gaps between frames
before rendering a take.

`render.mjs` draws the video frame by frame from `compose.html` and `compose.js` and pipes the
frames to ffmpeg. Everything is placed relative to each take's own events (pick, join, start,
missile, ...), so a new recording needs no new numbers. It stops when a caption would wrap to
three lines.

`audio.mjs` writes the soundtrack from scratch on the video's cues (no samples, nothing to
license): soft pads and a pulse, a whoosh and an impact for the missile, a low drone after the
loss, bells and clicks for the switch and the phone, levelled to about -16 LUFS for a feed.

The organisations carry the demo's own names. For a version without them, start the server with
`NAMES=generic` (Ministry, Province, Water board, ...) and record with `GENERIC=1`, so the phone's
wording follows.

The password is never in this repository. Set `CHROME_PATH` when Chrome is elsewhere.
