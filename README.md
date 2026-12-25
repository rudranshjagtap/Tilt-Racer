# Tilt Rush

A behind-the-car pseudo-3D racer that you steer with your hand through the webcam. Each race has a randomly generated road (curves, hills, traffic, 4 scenery themes) and ends at a finish line after a set distance. Two or more PCs on the same LAN can race each other.

## Requirements
- [Node.js](https://nodejs.org) 18 or newer
- A webcam (or use the keyboard)
- Chrome or Edge is recommended

## Run it (one PC)
```bash
cd tilt-rush
npm install        # needs internet once: downloads the hand tracker library
npm start
```
Open **http://localhost:3000**, allow the camera, try your hand in the **Hand check** (left, right, gas and brake light up when the game sees them), then press **Start race**. To play with the keyboard, change **Controls** under **Advanced**.

## Controls
| Hand | Action |
|---|---|
| One palm facing the camera, tilt left or right | Steer |
| Two hands holding an imaginary wheel, turn it | Steer (wheel mode; starts once both whole hands are in the picture) |
| Open hand | Accelerate |
| Fist | Brake |
| Half-closed / hand out of view | Coast |
| Tilt into a bend at speed + hold a fist | Drift: tilt more to slide wider and turn tighter. Open your hand to straighten out |

The keyboard always works too: arrows or WASD. The host (the player on the PC running the server) presses **Esc** to pause the race for everyone, and again to carry on; anyone else can press it twice to leave. Press **M** to mute and **P** to see the frame rate and the worst freeze of the race. To drift on the keyboard, hold Down while turning at speed, and let go to straighten out. The small camera box in the corner shows the tracked hand and a yellow steering needle, and a sign under the car shows what the game reads: GAS, BRAKE, REVERSE or COAST. **HAND LOST** means the camera can't see your hand.

## Race a friend on LAN
Your friend doesn't install anything. Both PCs must be on the same WiFi or router.

1. **Host PC:** `npm start`. The terminal prints a line such as `Friends open: https://192.168.1.20:3000`. Play at http://localhost:3000 yourself.
2. **Friend's PC:** open that `https://` address in Chrome or Edge.
3. The browser says "Your connection is not private", because the certificate was made on the host PC instead of by a public authority. Click **Advanced**, then **Proceed**. Only do this for an address your friend gave you on your own network.
4. Allow the camera and leave **Race server** (under **Advanced**) empty. Both names show up in the lobby list.
5. Anyone presses **Start race**. Whoever presses it decides the distance and whether there is **traffic** (off by default), both under **Advanced**. Both games get the same seed, so the road and traffic are identical, and the countdown starts together.

(Browsers only allow the webcam on `localhost` or HTTPS, which is why friends need the `https://` address. A friend can also run their own copy at http://localhost:3000 and type the host's address, such as `192.168.1.20:3000`, into **Race server** and press **Join server**.)

If the friend can't connect, allow Node.js through the host's firewall (Windows asks the first time you run `npm start`; choose *Private networks*).

To **reverse**, keep braking (fist, or Down) after the car has stopped.

The **exhaust** burns while you drift, and spits fire when you let off the gas at speed, shift up or come out of a drift.

The **minimap** (top right) shows the road ahead: white is straight, yellow is a bend, red is a sharp bend. The dots are your friends.

Crashes damage your car: after 3 it looks dented, after 6 it looks wrecked, and friends see it too. Damage doesn't slow you down and is repaired for the next race.

Cars are "ghosts" to each other (no collisions between players). The position, standings list, progress bar and results screen show who's ahead. The results also show everyone's top speed and longest drift, and **Rematch** starts the same road again once everyone has finished.

## How it works

### From hand to car
```mermaid
flowchart TD
    cam["<b>Webcam</b><br/>640 x 480 pictures"]
    subgraph worker["Background thread (hand-worker.js)"]
        track["<b>MediaPipe Hand Landmarker</b><br/>finds 21 points on each hand"]
    end
    subgraph hand["Reading the hand (hand.js)"]
        mode{"Both whole hands<br/>in the picture<br/>for 0.35 s?"}
        one["<b>One hand</b><br/>steer = tilt of the palm"]
        wheel["<b>Wheel mode</b><br/>steer = angle between the hands"]
        pedal["<b>Gas and brake</b><br/>open hand = gas, fist = brake,<br/>in between = coast"]
        smooth["<b>Smoothing, every drawn frame</b><br/>big movements are followed fast,<br/>small shakes are evened out"]
    end
    keys["Keyboard<br/>(always works too)"]
    input["<b>Two numbers, -1 to 1</b><br/>steer and throttle (main.js)"]
    physics["<b>Car physics</b><br/>grip, drift, crashes (physics.js)"]
    screen["Road and car on screen<br/>(game.js, car3d.js)"]
    friends["Friends on the LAN<br/>20 updates a second (server.js)"]

    cam -->|newest picture, one at a time| track
    track --> mode
    mode -->|no| one
    mode -->|yes| wheel
    one --> pedal
    wheel --> pedal
    pedal --> smooth
    smooth --> input
    keys --> input
    input --> physics
    physics --> screen
    physics --> friends
```

- **Why a background thread:** finding a hand takes much longer than drawing a frame. On its own thread it can't freeze the game, and a slow picture only delays the next picture.
- **Why two trackers:** following one hand is about twice as fast as looking for two, so one-hand steering uses a one-hand tracker and only looks for a second hand twice a second.
- **When the hand is lost:** steering returns to the middle and the car coasts. In wheel mode, one hand may disappear for up to 0.3 seconds first.

### Files
- `server.js`: serves the game over HTTP and HTTPS on one port, the local copy of MediaPipe, and a WebSocket relay at `/ws` (lobby, synced race start, positions at 20 Hz, finish times).
- `public/game.js`: seeded track generator and segment-based pseudo-3D renderer. Cars, scenery, road textures and hills are the Blender renders in `assets/sprites` (listed in `manifest.json`).
- `public/car3d.js`: the racers' cars as a live 3D model (`public/models/coupe.glb`, the Blender coupe) drawn with three.js. Also builds the dented and wrecked versions. If it can't load, the car pictures are used.
- `public/hand-worker.js`: runs the hand tracker on a background thread, so it can't hold up the game.
- `public/hand.js`: MediaPipe Hand Landmarker. It turns palm tilt (or the angle between two hands) into steering, and finger openness into gas or brake.
- `public/sound.js`: engine, wind, crash, countdown and finish sounds, all generated with Web Audio (no audio files).
- `public/physics.js`: how the car moves: grip, drifting, jumps over crests, suspension, guard rails, crashes and damage.
- `public/main.js`: input mixing, networking and HUD.

### Tuning
- In `hand.js`: `ONE_HAND_LOCK` / `WHEEL_LOCK` (degrees for full lock), `DEADZONE`, smoothing (`FOLLOW_...`), and the open/fist thresholds in `toThrottle`.
- In `physics.js`: grip, drift, gravity, jump, hitbox (`FORGIVE`) and the number of crashes for each damage look, all at the top of the file. The body movement numbers (yaw and pitch) are there too.
- In `game.js`: camera height and distance (`CAM_H`, `PLAYER_Z`), steepest hills (`MAX_CLIMB`) and how far the minimap looks ahead (`MAP_AHEAD`).

## Next: ESP32 gyro controller
The game reads only two numbers, `steer` and `throttle` (-1 to 1). An ESP32 + MPU6050 can feed the same values: the ESP32 sends tilt over WiFi (UDP) to `server.js`, which forwards it to the player's browser as another option in **Controls**.

### Damaged car images
`assets/blend/scripts/damage_sprites.py` dents and scratches the Blender coupe and renders `car_*_d1.png` and `car_*_d2.png`. Run it the same way as `render_sprites.py`.
