# Ei-Ei-Ai User Guide

Ei-Ei-Ai is a browser-based studio for EggBot and EggDuino plotters. No Inkscape or desktop plugins are required—connect over USB (WebSerial in Chrome/Edge) and design, simulate, calibrate, and plot in one tab.

---

## 1. Quick Start

**Hosted WebUI (recommended):** Open **[https://www.rene-bohne.de/ei-ei-ai/](https://www.rene-bohne.de/ei-ei-ai/)** in Chrome, Edge, or Brave. Use the **Flasher** tab to flash `eieiai` firmware onto an Arduino Uno, Makeblock MegaPi, or ESP32 (`Wemos D1 R32`, `ESP32-S3`, `MKS DLC32`, `MKS TinyBee`) directly over USB, or see the board quick-start guides for [Uno + CNC Shield v3](uno-cnc-shield.md), [MegaPi](megapi.md), [Wemos D1 R32](esp32-d1-r32.md), [BTT SKR Pico](skr-pico.md), and [MKS DLC32 / TinyBee](mks-dlc32-tinybee.md).

**Or run locally from source:**

```sh
cd webui
npm install
npm run dev
```

Open the local URL shown by Vite in Chrome or Edge.

---

## 2. Settings Tab — Hardware Setup & Calibration

Before plotting on a real device, configure your machine in the **Settings** tab:

1. **Hardware Connection & Motor Axis Wiring:**
   - Choose **`Auto-detect (USB)`** (WebSerial) or **`Auto-detect (Wi-Fi)`** (LAN WebSocket on port `81`, with hostname/IP such as `eieiai.local` or `192.168.x.x`) in the top-right dropdown, then click **Connect**.
   - The top-bar status pill and Settings **Hardware Connection** badge show whether you are connected via **USB** or **Wi-Fi**, along with the detected board profile (for example `Ei-Ei-Ai (Wemos D1 R32 · ESP32)`).
   - Use the **Save Project** / **Load Project** icon buttons in the top bar at any time to download or restore an `eggbot-project.json` backup of your artwork layers, pens, egg dimensions, plot speed, and machine settings.
   - Choose **Motor Axis Wiring**:
     - **Standard:** Motor 1 = Egg Rotation, Motor 2 = Pen Arm.
     - **Swapped:** Motor 2 = Egg Rotation, Motor 1 = Pen Arm.
2. **Wi-Fi & Network (ESP32 targets):**
   - When connected to a Wi-Fi-capable `eieiai` controller, the **Wi-Fi & Network** card appears in **Settings**.
   - Toggle **Enable Wi-Fi**, set **Hostname** (`<hostname>.local`), **Setup AP SSID / Password** (`192.168.4.1`), and **Home Wi-Fi SSID / Password** (passwords are write-only and never read back from the device).
   - Clicking **Save Wi-Fi Settings** immediately connects the ESP32 to your home Wi-Fi and displays the live **DHCP IP address** as a clickable link in the card header.
2. **Motor Settings (Motor 1 & Motor 2):**
   - Set **Steps / Revolution** (typically `200` for 1.8° steppers) and **Microstepping** (`1` to `1/32` matching your CNC Shield jumpers).
   - Toggle **Invert motor direction** if an axis moves opposite to the expected direction.
   - Expand **GPIO Pinout Reference** to view or note your board's Step/Dir/Enable pins.
   - **Performance & Acceleration (`eieiai` firmware):** Choose **Precision**, **Balanced**, **Fast**, or **Custom** (with expandable Max Speed, Max Accel, and Junction Deviation) to tune line crispness vs. speed.
3. **Pen Servo & Trim:**
   - **Pen Up Position / Pen Down Position:** Sets the exact servo angle/position when the pen is lifted off the egg vs. resting on the egg. Use **Test Pen Up** and **Test Pen Down** to check that the nib lifts cleanly and touches the egg with light spring pressure.
     - *Tip for legacy `EggDuino` (and gentler drops in general):* Keep **Pen Up** only **2–3 mm** above the shell (for example `15000` vs. `14000` instead of `18000` vs. `14000`). A smaller lift distance reduces drop speed and nib bounce even without firmware servo ramping.
   - **Invert servo direction:** Flips up/down if your servo horn is mounted backwards.
   - **Pen-Up Wait / Delay (ms) & Pen-Down Wait / Delay (ms):**
     - These are **pause timers**, *not* servo movement speeds.
     - After the controller tells the servo to lift or lower, it **waits** this many milliseconds before starting the next motor move.
     - *Why this matters:* If **Pen-Down Wait** is too short, the egg starts rotating before the pen has finished touching down, leaving a faint gap at the start of a line. If **Pen-Up Wait** is too short, the pen drags slightly as it lifts. Typical values are `150–300 ms`.
   - **Servo Lift Speed & Servo Drop Speed (`0 = max`, requires `eieiai` firmware):**
     - Controls **how fast the servo arm itself sweeps** between Pen Up and Pen Down so delicate fineliner tips land gently instead of slamming or bouncing onto the eggshell.
     - **`0` (default):** Instant/full hardware servo speed (no ramping).
     - **`1–500` (lower = slower & gentler):** Smoothly ramps the servo pulse every `20 ms`. For a typical `18000 → 14000` swing:
       - `200` → ~`0.28 s` smooth drop
       - `100` → ~`0.56 s` gentle drop
       - `50` → ~`0.84 s` very slow drop
     - **Important:** When using a slow **Servo Drop Speed**, set **Pen-Down Wait / Delay (ms)** to at least the drop duration (e.g., `300–350 ms` for speed `200`, or `600 ms` for speed `100`) so the plotter waits until the pen has fully landed before moving the egg or arm.
     - *(Note: Legacy `EggDuino` firmware does not implement hardware servo speed ramping and always moves at full speed; upgrading to `eieiai` via the **Flasher** tab enables smooth servo ramping.)*
4. **Machine Geometry & Arm Kinematics:**
   - Select **herbert_b1 (3D Printed EggDuino)**, **Original EggBot**, or **Custom** to set arm length, pivot height, and chuck/tailstock cup diameters.
5. **Manual Control & Jogging:**
   - Select a step/angle increment (`1 step` to `360°`) and use **Egg -/+** and **Arm -/+** to position the pen arm centered on top of the egg's equator.
   - Use **Disable Motors / Enable Motors** to release or lock the stepper drivers (the button reflects live motor state).
   - Click **Set Home (0,0)** to establish the park reference.

> **Important:** Always park the pen **up** on top of the equator `(0, 0)` before starting a print. The WebUI automatically returns the pen arm to `(0, 0)` after every print and abort.

---

## 3. Main Tab — Design, Simulate & Plot

1. **Artwork & Layers:**
   - **Load SVG:** Import any clean vector SVG. Calibration patterns (`test-equator-line.svg`, `test-meridian-lines.svg`, etc.) live in `designs/`, and themed collections live in `designs/easter/`, `designs/xmas/` (sized for the `60 mm` Sphere preset), and `designs/general/`.
   - **+ Text / + Graphic:** Add editable vector text layers or geometric stamps.
     - **Open Single-Line Fonts:** Choose from 4 built-in stroke fonts plus 12 MIT-licensed **Hershey & EMS** single-line fonts (*Sans*, *Serif*, *Italic*, *Bold*, *Script*, *Cursive*, *Gothic*, *EMS Allure*, *EMS Readability*, *EMS Tech*) — fast, clean single-stroke lettering with no double outlines.
     - **Upload Your Own Font (`.ttf` / `.otf` / `.woff`):** Click **+ Upload Font (.ttf / .otf)** in the Text layer editor to load any font file directly in your browser (client-side via `opentype.js`). Use **Outline Only** for crisp hollow letters or **Parallel / Cross-Hatch / Concentric** fill to shade them in.
   - **Layers & Selected Layer Editor:** Select any layer to show/hide, reorder, delete, or edit it live—including **Text**, **Font**, **Size**, **Color** (pen or custom), **X / Y**, **Scale X (%)**, **Scale Y / Arm (%)**, **Rotate (°)**, and **Mirror H / V**.
   - **✨ AI Prompt:** Generates a graphic-design-friendly prompt with your exact SVG `viewBox`, aspect ratio, seamless wrap-around instructions, and pen hex colors so any AI chat can output a plot-ready SVG.
   - **All Layers · Surface Placement (`Move X/Y (°)`, `Scale X / Rot (%)`, `Scale Y / Arm (%)`, `Rotate (°)`):**
     - **Independent Rotation vs. Arm scaling:** Adjust **Scale Y / Arm (%)** without changing **Scale X / Rot (%)** so you can shrink or stretch a design vertically to fit safely between the chuck and tailstock cups while keeping a `360°` wrap-around pattern aligned around the equator.
2. **Egg / Ball Dimensions:**
   - Pick **Chicken Egg**, **Duck Egg**, **Sphere / Ball**, or **Custom**, and set Height, Diameter, and Latitude Range.
   - Toggle **Flip egg 180° in mount** if you clamped the pointed end into the left motor chuck.
3. **Pens & Colors:**
   - Select your primary pen and set its **Tip Width (mm)**, **Pen Fill Algorithm** (`Outline Only`, `Parallel Hatch`, `Cross-Hatch`, or `Concentric / Spiral`), **Hatch Angle (°)**, **Speed (%)** (`25–200%`), and **Depth Offset** (`-2000..+2000` EBB servo units for per-pen pressure/contact).
   - Uncheck **Use single pen for all SVG colors** to assign different pens (each with its own nib width, fill algorithm, and hatch angle) to different SVG colors—multi-pen jobs pause automatically for pen swaps.
4. **Processing Algorithms:**
   - Keep **Spherical / egg distortion compensation** and **Minimize pen-up travel (2-opt)** enabled for clean, fast plots.
5. **Two-Step 3D Preview:**
   - **1. Surface Projection:** Drag to spin the egg and verify placement.
   - **2. Virtual Eggbot Simulator:** Watch the full 3D machine execute the processed motor/servo commands with physical pen-tip contact and spring-pressure line widening. Adjust simulation speed (`0.25×`–`50×`), scrub the timeline, or export timestamped **`eieiai_<name>_<timestamp>.gcode`** / **`.ebb`** files for offline plotting.
6. **Hardware Execution:**
   - **Stream (USB / Wi-Fi streaming):** Streams moves live from the browser to the controller.
   - **Upload+Run (ESP32 LittleFS):** On controllers advertising `"job-storage"`, the **Flash** badge shows free on-device storage and **Upload+Run** uploads the `.ebb` file to ESP32 LittleFS flash so the controller executes it autonomously with zero network jitter—even if you close or reload the browser tab. Reconnecting restores live progress and **Pause / Resume / Abort** controls.
   - **Live 3D Simulator Sync & Unified Progress:** Both **Stream** and **Upload+Run** display live percentage progress in the **Hardware** bar badge and synchronize the 3D simulator view. Web Worker pacing keeps serial streaming at full speed even if you switch to another browser tab.
   - Adjust the **Hardware Speed** slider (`0.10×`–`5.00×`) **live during the print** in both **Stream** and **Upload+Run** modes (`job.speed`) to tune ink flow and motor smoothness.
   - Use **Pause / Resume** or **Abort** at any time; Abort stops motion, raises the pen, and returns to `(0, 0)`.
   - **Multi-client & Password Protection:** ESP32 controllers reject competing WebSocket connections while a client is active, lock out external motion/config changes during a plot, and support an optional **Device Access Password** in **Settings → Wi-Fi & Hostname → Controller Access Protection**.
