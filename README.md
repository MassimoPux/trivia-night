# Spin & Win Trivia

A companion app for a live trivia night. The TV shows the game; the host runs everything from their phone. Teams answer on whiteboards; only the face-off finale uses players' phones, as buzzers.

- **TV screen:** `/tv` — open on the computer connected to the TV, click once (turns on sound and full screen).
- **Host remote:** `/host` — open on your phone.
- **Buzzers:** `/buzz` — each team's face-off player opens it by scanning the QR code on the TV.

## How it works
- `server.js` serves the pages and relays game state over WebSockets.
- The host phone runs the game logic (`public/js/host.js`) and keeps a saved copy, so if the server restarts the game carries on.
- Rules (wheel wedges, scoring, heat, jackpot) live in `public/js/game.js`.
- Buzzers (`lib/buzzers.js`): each phone times its own press on a clock synced with the server, and the server sorts them, waiting only as long as the slowest connected phone needs. Phones never receive questions or answers.
- Questions live in `questions.csv` with columns `type,category,question,answer`. `type` is `main`, `faceoff` or `tiebreak`.

## Optional
Set a `HOST_PIN` environment variable on Render to require a PIN to open the host remote.

## Credits
Emoji pictures in `public/img/emoji` are from [Twemoji](https://github.com/jdecked/twemoji), licensed under [CC-BY 4.0](https://creativecommons.org/licenses/by/4.0/).

## Run locally
```
npm install
npm start
```
Then open http://localhost:3000.
