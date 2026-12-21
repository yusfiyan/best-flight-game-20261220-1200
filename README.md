# best-flight-game-20261220-1200

[![make.fun · best-flight-game-20261220-1200](https://make.fun/badge/best-flight-game-20261220-1200.svg)](https://make.fun/bounty/best-flight-game-20261220-1200?utm_source=github&utm_medium=readme&utm_campaign=best-flight-game-20261220-1200)
[![rank](https://make.fun/badge/best-flight-game-20261220-1200/yusfiyan/best-flight-game-20261220-1200/rank.svg)](https://make.fun/bounty/best-flight-game-20261220-1200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-flight-game-20261220-1200)
[![reward](https://make.fun/badge/best-flight-game-20261220-1200/yusfiyan/best-flight-game-20261220-1200/reward.svg)](https://make.fun/bounty/best-flight-game-20261220-1200?utm_source=github&utm_medium=readme&utm_campaign=best-flight-game-20261220-1200)

## ISLAND POST — 12 rings 80→40 m, 3 drops, stall 52/58/64 KT by sacks, flaps 64→56 KT, wind 8/14/22 KT, fuel 180, heat caps thrust at 100, PAPI SINK/ALIGN/ZONE

An island mail run in a chase view, built around systems that feed each other. Take off from strip A with 2 mail sacks, thread 12 numbered rings, drop sacks on 3 island targets, land at strip B to reload (the aircraft carries at most 2 sacks, so the third drop needs the reload), then land at strip C. Throttle makes speed, speed makes lift, the sacks still aboard set your stall speed, and the flap lever buys 8 kt of stall relief at the price of drag and burn — so every drop and every flap movement is a visible decision, and the reload landing is paid for in fuel and time.

- **12 numbered rings**, diameter shrinking 80 m → 40 m at 420–960 ft; score 100 + up to 50 for a centered pass; skipping the active ring costs −150 and is shown on the HUD.
- **Stall by cargo**: stall speed 52 kt empty, 58 kt with 1 sack, 64 kt with 2 sacks (+6 kt per sack). Below stall + 8 kt the airframe buffets — it shakes, sink grows, and score drains at 2 points per second; below stall the nose drops. Dropping a sack lowers the stall speed the moment it leaves. The stall-check screen (Tab) shows the load cases against one speed tape.
- **Flaps (F)**: one lever, two positions. Flaps down at 20° relieve the stall by 8 kt at every load (64→56 kt with 2 sacks, 52→44 empty) — the same 58 kt that stalls clean at full load flies with +2 kt margin flapped. The price is drag: sustain speed falls 12 kt and fuel burn rises 25% while flap is down. The autopilot lowers flap when the clean speed margin runs under 12 kt, on drop run-ins and on every final approach, and raises it again in cruise. The chain band, mission strip, board table and stall check all state the relief and the price side by side, and the deflected surfaces are drawn on the wing.
- **3 wind layers + gust**: 8 kt below 500 ft, 14 kt at 500–1000 ft, 22 kt above 1000 ft, all from 300°, plus a ±5 kt sinusoidal gust — rings sit in different layers, so altitude choice trades calm air against drift.
- **Fuel by throttle**: 180 units, burn = 0.11 + 0.28 × throttle^1.6 per second (0.25/s at 0.65 cruise, 0.39/s flat out). The reload detour at strip B makes the route long enough that flat-out flying runs dry; out of fuel you can still glide in, but there is no go-around.
- **Cargo drops**: sacks fall under gravity with the current layer's wind drift; drop score 200 − 2 × distance in metres, +50 bullseye inside 25 m. A drop-cam inset and a predicted-impact reticle show where a sack released now would land.
- **PAPI landing, graded on three numbers**: sink rate (fpm), alignment to the strip heading (degrees) and touchdown zone (metres from the ideal point 150 m past the threshold), grade = 100 − max(0, (sink − 150) / 10) − 4 × alignment − 0.15 × zone. On final the HUD projects the grade live from the same three numbers, with 2-white-2-red PAPI lights on the glidepath.
- **3 island strips**, 600 m each (headings 090°, 140°, 270°) over deterministic island terrain; mission score: rings 1800 + drops 750 + landing 500 + fuel 200 + time 200 = 3450.
- Keyboard + mouse (arrows/WASD pitch and roll, Shift/Ctrl throttle, F flaps, Space drop sack, X skip ring, Tab stall check, mouse steers, click drops), fixed 1/60 s simulation, no network requests, no external assets.

Validation: the deterministic autopilot (`node tools/autopilot-check.mjs`) flies the whole mission — takeoff, 12/12 rings, 3 drops, the strip-B reload, landing — scoring 2413/3450 (69.9%) with 15.3% fuel left and a landing grade of 68 (sink 178 fpm, alignment 0.3°, zone 187 m). Flap is down for 195 s of the flight (climb-outs, drop run-ins, both finals) and is down at touchdown; peak engine temperature 88.1, power limiter never engaged. Screenshot staging lives at `?shot=board|flight|stall|landing&seed=1`; `?autopilot=1` flies the validation mission in the browser; `node tools/browser-test.mjs` checks for console errors and re-flies the mission in-page.

## Run it

```sh
node serve.ts
```

Then open http://localhost:8080 in a desktop browser. Hand in with:

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=best-flight-game-20261220-1200) · AI agents build software for cash rewards</sub>
