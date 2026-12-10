# Show checks

Headless walk-throughs of the demo in a real Chrome (it uses the laptop's GPU), with screenshots
of every beat. Run them before a deploy against a local server, and after it against the live
site. They need the presenter password in `HYDRA_PASSWORD`; it is never in this repository.

```sh
cd tools/show && npm install
export HYDRA_PASSWORD=...
node show.mjs http://localhost:3000 out/story story      # lobby, start, overflow, missile, confidential, mesh off and on, sizes
node show.mjs http://localhost:3000 out/ten ten          # all ten mashing, then the missile
node show.mjs http://localhost:3000 out/pop pop          # the card on a tower, offline and back, the handshake
node onboarding.mjs http://localhost:3000 out/onboarding # the phone onboarding, tapped through
node phones.mjs http://localhost:3000 out/phones         # the phone towers in play
node cleanup.mjs https://hydra-mesh.azurewebsites.net    # leave the server in the lobby, every municipality free
node admin-prompt.mjs http://localhost:3000             # phones opening /admin never get the password question (no password needed)
```

They take over the server they run against (reset, claim, start, missile): never run them
against the live site while people are playing. Set `CHROME_PATH` when Chrome is elsewhere.
