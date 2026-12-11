# Hydra demo

A live demo for the Hydra pitch: ten municipalities share their GPUs through one mesh.
People in the room pick a municipality on their phone and send requests; the big screen
shows the mesh as a small game. The numbers are invented; nothing here touches real data.

**Live:** https://hydra-mesh.azurewebsites.net (one address for everyone).

- On a phone: pick a municipality, go through a half-minute onboarding (you just bought GPUs:
  do it yourself, or connect to Hydra?) and wait in the lobby. When the presenter presses
  Start, tap **Send** and, once it lights up, the red **Burst**. Confidential or not.
- With more people than municipalities, the rest see "All 10 municipalities are taken" and who
  plays; a municipality that comes free appears on their screen at once.
- On a laptop the same page shows a small **Admin** button (never on a phone). The right
  password switches that laptop to the admin view: the big screen for the projector.
  The password is the app setting `ADMIN_PASSWORD`; it is not in this repository.

## The rules of the game

- Each municipality owns a fixed number of GPUs, from 10 (Middelburg) to 80 (Amsterdam). One GPU
  runs five requests at a time (LLM serving batches requests), so Amsterdam runs 400 at once,
  Middelburg 50, the central data centre (300 GPUs) 1,500. A request takes about 10 seconds.
- What a phone sends follows the size of its town, as a bigger organisation has more AI work.
  **Send** is 4% of the town's capacity a tap (Amsterdam +16, Middelburg +2): 5 taps in a row,
  then one back every quarter second, so mashing mostly works. **Burst** is half the capacity
  at once (Amsterdam +200, Middelburg +25) and then recharges for 20 s while Send keeps working;
  the first one unlocks 5 to 10 s after Start, at a different moment on each phone.
- Measured with `tools/compare.mjs`: someone mashing turns their own town red in about 5 s and
  spills about 40% of their work onto the network. Three people mashing never fill the country
  (peak about 34%, nothing refused); all ten going all-out fill it in about 9 s.
- The game starts as today: every organisation has its own GPUs and the central data centre,
  and the mesh is off. The presenter switches it on during the show.
- A request runs on the sender's own GPUs first. What does not fit goes to the central data
  centre (300 GPUs, today's model), with or without the mesh. When that is full or gone and the
  mesh is on, the rest goes to the town hall with the most free room (the nearest on a tie).
- A confidential request may only leave the sender for a confidential node (the shield):
  Amsterdam, Rotterdam, Utrecht and Groningen.
- What fits nowhere is refused. With the mesh off, every municipality is on its own.
- Load colours: green below 50 percent busy, yellow up to 85, red above.
- The central data centre can be hit by a missile, once per game. Its running requests move to
  the town halls over the mesh; what finds no room yet waits up to 15 s for a free GPU and moves
  the moment one frees up. With the mesh off they are lost. Together the ten town halls have
  more GPUs (390) than the data centre (300).
- A town hall can go offline too (a fire, sabotage, a power cut), with the same rescue.

## The phone onboarding

Between picking a municipality and the lobby, each phone plays a short scene so people feel
what Hydra takes off their hands. All of it is make-believe: nothing is installed, the
endpoint is an invented address (`hydra.internal`) and the API keys are random strings that
open nothing.

1. "You just bought 80 GPUs." Their own tower drops in, block by block. Then the question: do
   it yourself (pick and install a model, make it fast, serve many people at once, keep it
   running, hire AI engineers) or join Hydra?
2. Do it yourself is the wrong answer, with a wink: "Wrong choice. Choose the other one.",
   then "Still the wrong one.", then "The blue one. Trust us." The Hydra button pulses.
3. Join Hydra: one "Setting up" screen of a few seconds. The hardware is analysed, the model
   that fits the GPUs is installed (Mistral Small 4, Gemma 4 31B or Mistral Medium 3.5, by
   the size of the town; `MODELS` in `public/js/phone.js`), it is optimised for concurrency
   and speed, and connected to the mesh. The moment it connects, the town's tower rises on
   the big screen ("Connected to Hydra").
4. "Your AI is live": the endpoint, and as many API keys as they like to share with their
   software vendors. Continue goes to the lobby; the phone shows the model from then on.

A phone that comes back (a reload, a lost connection) does not see the scene again for the
same municipality. Once the presenter has started the game, a phone still in the scene can
skip to it. Back to the lobby wipes all of it: every phone picks again.

## The big screen

A white 3D scale model of the Netherlands (three.js, served from the installed package).

- Every organisation is a tower of blocks on its town, **one block per GPU**, so its height is
  its capacity: Amsterdam's 80 GPUs stand nine floors high, Middelburg's 10 barely one. The
  central data centre is one wide block of 300.
- A block lights up while its GPU runs requests. Own requests light it in the town's load colour
  (green, yellow, red); other organisations' requests light it blue (dark blue when
  confidential). So a red tower is a full town, and blue blocks in a quiet town are the mesh at
  work.
- Requests fly as blue drops: along the grey lines on the ground to the data centre, along the
  blue arcs of the mesh between neighbouring towns (around any town that is down), and back
  home as pale drops when done. Confidential ones are dark blue diamonds.
- The lobby looks down on the map, with the address on the left and a QR code to scan on the
  right. A town that someone picked says "Setting up…" while its phone is in the onboarding,
  and its tower rises when it is connected. Start tilts the model
  and raises every tower, then draws the lines to the data centre, then the mesh.
- The missile flies in with a red target ring, the data centre bursts into dark rubble, and its
  work flies out to the towns. Back to the lobby rebuilds it, block by block.
- A caption beside the map names each moment once ("Amsterdam is full", "The mesh takes over",
  "Nothing lost"); four numbers on the left count the whole country.
- Each phone shows its own tower the same way, so people find themselves on the wall.

The flat 2D board is still there at `/admin/flat`, behind the same password. The 3D board
switches to it by itself on a laptop without WebGL.

## Admin view

| Control | What it does |
| --- | --- |
| Start (in the lobby) | Starts the game, whether 2 or all 10 municipalities have joined. Until then phones can only pick and wait |
| Missile attack | Destroys the central data centre, once. Every phone gets an alert. Back to the lobby rebuilds it |
| Mesh switch (or the M key) | Turns the mesh on or off for everyone, as often as you like. The game starts with it off |
| Leaderboard (the L key, or the menu) | Who shared (ran for others) and who used (ran elsewhere), sorted, live |
| Click a tower or its name | Send or Burst as that municipality, without the phones' limits (for one without a phone, or when the room's wifi fails), take it offline or bring it back, put it back on the list |
| Menu (the three dots) | Leaderboard; back to the lobby, a fresh start (every phone back to the list, data centre rebuilt, mesh off, all online, counts to zero; a phone that was asleep finds out when it wakes); log out |

## Run of show (about three minutes)

1. Everyone scans the QR code, picks a municipality and goes through the onboarding (about half
   a minute; let them laugh at the wrong answer). As each phone connects, its tower rises on
   the big screen. Press Start: the model tilts, every tower stands and the lines to the data
   centre draw themselves. The mesh is off: this is today.
2. "Everyone, tap Send as fast as you can." Each tower fills and turns red in about five seconds
   and what does not fit runs down the grey lines into the central data centre: one big basket.
3. "Your red button lights up in a few seconds: hit Burst." Waves roll into the data centre;
   once it is full, requests are refused.
4. Switch the mesh on: the arcs between the towns appear, and what does not fit now runs on the
   idle GPUs of other towns.
5. Press Missile attack. The data centre is destroyed; its running requests fly to the towns
   over the mesh and light up their idle blocks in blue (what finds no room waits for a free GPU
   and follows a moment later), and every phone in the room buzzes. The traffic keeps going.
6. "Eindhoven, switch to Confidential and burst": only the shielded town halls take it; the
   others fade.
7. Switch the mesh off: as soon as a town is full, its taps are refused. "You miss the mesh,
   right?" Switch it back on (and off and on as often as you like).
8. Open the Leaderboard (or press L): who shared, who used. The government can cap the users and
   pay the sharers back.

Before the real run: menu, "Back to the lobby (reset)": everyone who tried it earlier picks again
and sees the onboarding again. The presenter's laptop never counts as one of the ten. If the
room's wifi fails, click the town halls and use Send and Burst yourself (no limits for the
presenter).

## Screens

| | |
| --- | --- |
| ![Onboarding: you just bought 80 GPUs](docs/screens/phone-onboarding-bought.png) | ![Do it yourself: the wrong answer](docs/screens/phone-onboarding-wrong-choice.png) |
| ![Join Hydra: setting up, in seconds](docs/screens/phone-onboarding-setting-up.png) | ![The endpoint and the API keys](docs/screens/phone-onboarding-endpoint.png) |
| ![The moment a phone connects, its tower rises](docs/screens/board-connected.png) | ![Lobby: a tower stands for each connected municipality, and a QR code to join](docs/screens/board-lobby.png) |
| ![Start: every tower stands, the lines and the mesh are drawn](docs/screens/board-start.png) | |
| ![Amsterdam and Rotterdam full, their overflow in the data centre](docs/screens/board-data-centre.png) | ![The missile and its target ring](docs/screens/board-missile.png) |
| ![The data centre in rubble, its work lighting up the towns in blue](docs/screens/board-rescue.png) | ![Confidential requests reach only confidential nodes](docs/screens/board-confidential.png) |
| ![Mesh off: requests refused](docs/screens/board-mesh-off.png) | ![All ten mashing: every town at capacity](docs/screens/board-ten-people-mashing.png) |
| ![Leaderboard](docs/screens/board-leaderboard.png) | |
| ![Phone in the lobby](docs/screens/phone-lobby.png) | ![Phone: Amsterdam's tower full, Burst recharging](docs/screens/phone-play.png) |
| ![Phone: the alert, and Middelburg running work for others](docs/screens/phone-missile-alert.png) | |

## Run it locally

```sh
npm install
ADMIN_PASSWORD=choose-one npm start   # http://localhost:3000
npm test
```

`REQUEST_SECONDS` changes how long a request takes (default 10). The phone limits are in
`src/throttle.js`; `node tools/compare.mjs` replays rooms of 3 to 10 people against them, and
`node tools/simulate.mjs` shows each scenario second by second. `tools/show` walks through the
demo in a headless Chrome; `tools/video` records a session and renders it into a short video.

## Hosting

The live demo runs on Azure App Service (Linux, Node 22, plan B1, West Europe) with WebSockets
and Always On, HTTPS only. It has no publishing passwords and no link to this repository:
nothing here can deploy to it. UTF deploys it by hand from a trusted machine:

```sh
git archive --format=zip -o app.zip HEAD
az webapp deploy -g <resource-group> -n <app> --src-path app.zip --type zip --async true
```

Without `--async true` the CLI can wait for many minutes after the deployment has finished;
check the live site instead (the build takes about three minutes). GitHub Actions runs the
tests on every push and pull request; it never deploys.

## Sources

- Map: CBS/PDOK province boundaries 2025, the same file as the pitch deck's map
  (`tools/make_map.py` turns it into `public/js/map-data.js`).
- Logo and Libre Franklin: the UTF brand kit, used as they are.

## Licence

The code is open source under the European Union Public Licence 1.2 ([LICENSE](LICENSE)). Not
covered by it:

- the UTF logo and icon and the Pionative logo in `public/brand`: trademarks of UTF ai B.V.
  and of Pionative, included so the demo looks like itself, not licensed for other use;
- Libre Franklin in `public/brand`: SIL Open Font License 1.1
  ([LibreFranklin-OFL.txt](public/brand/LibreFranklin-OFL.txt));
- three.js, installed from npm, and `public/js/scene/rounded-box.js`, copied from it: MIT,
  Copyright 2010-2026 Three.js Authors;
- the province shapes in `public/js/map-data.js`: CBS/PDOK open data.
