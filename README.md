# Ei-Ei-Ai

**Ei** (German: *egg*) + **AI** — a browser-based pen plotter studio and firmware for **EggBots** and **EggDuino** hardware.

Import SVGs, add single-stroke text or stamps, preview on a 3D egg or ornament, flash your controller over USB, and plot directly from Chrome or Edge. **No Inkscape, no plugins, no Arduino IDE required.**

**[Launch the WebUI & WebFlasher](https://www.rene-bohne.de/ei-ei-ai/)** · **[Latest Firmware Release](https://github.com/renebohne/ei-ei-ai/releases)** · **[User Guide](docs/user-guide.md)**

---

## Supported Hardware

| Controller | Board / Shield | Flash from WebUI | Protocol |
|---|---|---|---|
| **Arduino Uno R3** | CNC Shield v3 (A4988 / DRV8825) | Yes (`STK500v1`, 115200 baud) | `eieiai` (EBB + JSON config) |
| **Makeblock MegaPi** | ATmega2560 | Yes (`STK500v2`, 115200 baud) | `eieiai` (EBB + JSON config) |
| **Legacy EggDuino** | Existing `Eggduino-Firmware` | Optional (keep or upgrade) | Auto-detected (`eggduino-legacy`) |
| **Stock EBB** | Original EiBotBoard | Keep stock firmware | Auto-detected (`ebb3`) |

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

- **Artwork & Personalization:** Import multi-color SVGs, add single-line stroke text (`Sans`, `Serif`, `Mono`, `Script`) and stamps, mirror/scale/rotate/place directly on the egg surface.
- **Toolpath Processing:** Outline, parallel hatch, cross-hatch, and concentric spiral fills; spherical latitude compensation (prevents pinching near the poles); 2-opt pen-up travel optimization.
- **3D & Flat Preview + Simulator:** Interactive Three.js 3D egg/sphere preview synced with a flat unrolled view and a step-accurate virtual EggBot simulator.
- **Multi-Pen & Safe Plotting:** Automatic pause prompts for pen swaps, live plot speed slider (`0.10×–5.00×`), Pause/Resume, Abort (lifts pen and returns to `(0, 0)` home), and a **Disable Motors** button available at any time.
- **Built-in WebFlasher:** Flash `uno` or `megapi` firmware over WebSerial without installing Arduino IDE or PlatformIO.
- **G-Code & Config Export:** Save/load full machine & job setups as JSON.

---

## Documentation

- [User Guide](docs/user-guide.md) — setup, calibration, and plotting walkthrough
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
pio test -d firmware -e native   # run unit + golden-trace tests on host
pio run -d firmware -e uno       # build Arduino Uno + CNC Shield v3
pio run -d firmware -e megapi    # build Makeblock MegaPi (ATmega2560)
```

### Protocol Fixtures (`protocol/`)

```sh
node tools/replay/replay.js --validate
node tools/replay/replay.js --self-test
```

---

## License

See [LICENSE](LICENSE).
