# Ei-Ei-Ai

**Ei** (German: *egg*) + **AI** — a browser-based pen plotter studio and firmware for **EggBots** and **EggDuino** hardware.

Import SVGs, add single-stroke text or stamps, preview on a 3D egg or ornament, flash your controller over USB, and plot directly from Chrome or Edge. **No Inkscape, no plugins, no Arduino IDE required.**

**[Launch the WebUI & WebFlasher](https://www.rene-bohne.de/ei-ei-ai/)** · **[Latest Firmware Release](https://github.com/renebohne/ei-ei-ai/releases)** · **[User Guide](docs/user-guide.md)**

---

## Supported Hardware

| Controller | Board / Shield / Drivers | Flashing | Protocol | Guide |
|---|---|---|---|---|
| **Arduino Uno R3** | CNC Shield v3 (A4988 / DRV8825) | WebFlasher (`STK500v1`) or PlatformIO | `eieiai` (EBB + JSON) | [Uno Quick Start](docs/uno-cnc-shield.md) |
| **Makeblock MegaPi** | ATmega2560 (Port 1 & 2) | WebFlasher (`STK500v2`) or PlatformIO | `eieiai` (EBB + JSON) | [MegaPi Quick Start](docs/megapi.md) |
| **Wemos D1 R32 (ESP32)** | CNC Shield v3 (Uno R3 form factor) | PlatformIO (`esp32_d1_r32`) | `eieiai` (EBB + JSON) | [D1 R32 Quick Start](docs/esp32-d1-r32.md) |
| **BTT SKR Pico v1.0** | RP2040 + 4× TMC2209 (UART) | `.uf2` drag-and-drop (`RPI-RP2`) | `eieiai` (or `grblHAL`) | [SKR Pico Quick Start](docs/skr-pico.md) |
| **MKS DLC32 (v2.0/v2.1)** | ESP32 + 74HC595 (`I2SO`) | PlatformIO (`mks_dlc32`) | `eieiai` (or `FluidNC`) | [MKS DLC32 / TinyBee](docs/mks-dlc32-tinybee.md) |
| **MKS TinyBee (v1.0)** | ESP32 + 3× 74HC595 (`I2SO`) | PlatformIO (`mks_tinybee`) | `eieiai` (or `FluidNC`) | [MKS DLC32 / TinyBee](docs/mks-dlc32-tinybee.md) |
| **ESP32-S3 DevKitC** | Native GPIOs | PlatformIO (`esp32s3`) | `eieiai` (EBB + JSON) | — |
| **Legacy EggDuino** | Existing `Eggduino-Firmware` | Optional (keep or upgrade) | Auto-detected (`eggduino-legacy`) | [Uno Quick Start](docs/uno-cnc-shield.md) |
| **Stock EBB** | Original EiBotBoard | Keep stock firmware | Auto-detected (`ebb3`) | — |

---

## Quick Start

1. **Open the WebUI** in a WebSerial-capable browser (Chrome, Edge, or Brave):
   **[https://www.rene-bohne.de/ei-ei-ai/](https://www.rene-bohne.de/ei-ei-ai/)**
2. **Flash firmware with the built-in WebFlasher (for Uno or MegaPi):**
   Open the **Flasher** tab, pick **Arduino Uno** or **Makeblock MegaPi**, click **Flash Firmware**, and select your USB port.
3. **Connect & calibrate:**
   Click **Connect** in the top bar. Open **Settings** to check motor direction, axis wiring (Standard vs. Swapped), pen up/down servo positions, and jog controls. Settings can be saved directly to EEPROM on the board.
4. **Design & plot:**
   In **Main**, load an SVG (or pick one of the built-in designs/stamps or add text), preview it in 2D/3D with the built-in simulator, and click **Send to Hardware**.

---

## Features

- **Artwork & Personalization:** Import multi-color SVGs, add single-line stroke text (**16 built-in + Hershey/EMS fonts**) or **upload your own `.ttf` / `.otf` / `.woff` fonts**, drop graphic stamps, mirror/rotate/place, and scale **Rotation (X)** and **Arm (Y)** axes independently on the egg surface.
- **Toolpath Processing:** Outline, parallel hatch, cross-hatch, and concentric spiral fills; spherical latitude compensation (prevents pinching near the poles); 2-opt pen-up travel optimization.
- **3D & Flat Preview + Simulator:** Interactive Three.js 3D egg/sphere preview synced with a flat unrolled view and a step-accurate virtual EggBot simulator (tracks live hardware progress and parks at `(0, 0)` on finish/abort).
- **Multi-Pen & Safe Plotting:** Automatic pause prompts for pen swaps, live plot speed slider (`0.10×–5.00×`), Web Worker pacing (keeps full speed even in background Chrome tabs), Pause/Resume, Abort (lifts pen and returns to `(0, 0)` home), and a **Disable Motors** button available at any time.
- **Smooth Servo Ramping (`eieiai` firmware):** Configurable **Servo Drop / Lift Speed** (`SC,11` / `SC,12`) for gentle pen landings, plus non-blocking 16-action FIFO, EEPROM-persisted pinout/limits, hardware watchdog, and host-disconnect safety timeout.
- **Built-in WebFlasher:** Flash `uno` or `megapi` firmware over WebSerial without installing Arduino IDE or PlatformIO.
- **G-Code & Config Export:** Save/load full machine & job setups as JSON.

---

## Example & Calibration Designs

35 plot-ready SVGs are included in [`designs/`](designs/README.md) and selectable directly from the **Examples…** dropdown in the WebUI:

- **Calibration (`designs/`):** [`test-equator-line.svg`](designs/test-equator-line.svg), [`test-meridian-lines.svg`](designs/test-meridian-lines.svg), [`test-grid-circles.svg`](designs/test-grid-circles.svg), [`test-hatch-solids.svg`](designs/test-hatch-solids.svg), [`test-curves-rings.svg`](designs/test-curves-rings.svg)
- **[`designs/easter/`](designs/easter/):** 10 Easter egg designs (e.g. [`01-spring-carousel.svg`](designs/easter/01-spring-carousel.svg))
- **[`designs/xmas/`](designs/xmas/):** 10 Christmas ornament designs sized for a `60 mm` sphere (e.g. [`01-yule-ribbon.svg`](designs/xmas/01-yule-ribbon.svg))
- **[`designs/general/`](designs/general/):** 10 geometric & botanical designs (e.g. [`01-mandala-band.svg`](designs/general/01-mandala-band.svg))

---

## Documentation

- [User Guide](docs/user-guide.md) — setup, calibration, and plotting walkthrough
- **Board Quick-Start Guides:**
  - [Arduino Uno R3 + CNC Shield v3](docs/uno-cnc-shield.md)
  - [Makeblock MegaPi](docs/megapi.md)
  - [Wemos D1 R32 (ESP32) + CNC Shield v3](docs/esp32-d1-r32.md)
  - [BTT SKR Pico v1.0 (RP2040 + TMC2209)](docs/skr-pico.md)
  - [MKS DLC32 & MKS TinyBee (ESP32 + I2SO)](docs/mks-dlc32-tinybee.md)
- [SVG Preparation Guide](docs/svg-guide.md) — preparing clean vector artwork for egg plotting
- [Hardware Verification](docs/hardware-verification.md) — Uno + MegaPi serial & logic-analyzer test results
- [EBB Protocol Reference](protocol/ebb-commands.md) and [Legacy Firmware Notes](EBB_PROTOCOL.md)

---

## Local Development & Building from Source

### WebUI (`webui/`)

```sh
cd webui
npm ci
npm run dev        # local dev server (WebSerial works on localhost)
npm test -- --run  # Vitest unit & end-to-end design tests
npm run typecheck
npm run build
```

### Firmware (`firmware/`)

Requires [PlatformIO](https://platformio.org/):

```sh
pio test -d firmware -e native         # run unit + golden-trace tests on host
pio run -d firmware -e uno             # build Arduino Uno + CNC Shield v3
pio run -d firmware -e megapi          # build Makeblock MegaPi (ATmega2560)
pio run -d firmware -e esp32_d1_r32    # build Wemos D1 R32 (ESP32 + CNC Shield v3)
pio run -d firmware -e esp32s3         # build ESP32-S3 DevKitC
pio run -d firmware -e mks_dlc32       # build MKS DLC32 (ESP32 + I2SO)
pio run -d firmware -e mks_tinybee     # build MKS TinyBee (ESP32 + I2SO)
pio run -d firmware -e skr_pico        # build BTT SKR Pico (RP2040 .uf2)
```

### Protocol Fixtures (`protocol/`)

```sh
node tools/replay/replay.js --validate
node tools/replay/replay.js --self-test
```

---

## License & 3D Preview Assets

- **Code & Firmware:** See [LICENSE](LICENSE).
- **3D Preview Models (`webui/public/models/herbert_b1/`):** Subset of the `herbert_b1` EggBot/EggDuino STL files used for the WebUI 3D preview, licensed under **Creative Commons – Attribution – Non-Commercial (`CC-BY-NC`)** by `herbert_b1`. These are **not** the complete printable set — if you want to 3D-print the machine, grab the complete original files from Thingiverse: [https://www.thingiverse.com/thing:3431363](https://www.thingiverse.com/thing:3431363).
