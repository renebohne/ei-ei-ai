# Quick Start: Arduino Uno R3 + CNC Shield v3

The **Arduino Uno R3 + CNC Shield v3** is the classic DIY EggBot/EggDuino controller and the easiest board to get running — you can flash it directly from your browser with zero software installation.

---

## 1. Hardware & Wiring

| Signal | CNC Shield v3 Label | Arduino Pin | Notes |
|---|---|---|---|
| **Motor 1 (Egg) Step / Dir** | `X.STEP` / `X.DIR` | `D2` / `D5` | Default Egg rotation axis |
| **Motor 2 (Arm) Step / Dir** | `Y.STEP` / `Y.DIR` | `D3` / `D6` | Default Pen arm axis |
| **Stepper Enable (Shared)** | `EN` | `D8` | Active-LOW (`LOW` = enabled) |
| **Pen Servo** | `Z+` (or `SpnEn` on some shields) | `D12` (legacy `D4` optional) | 5V servo signal |

### Microstepping Jumpers (A4988 / DRV8825)

Under each stepper driver socket on the CNC Shield v3 are three jumper pairs (**M0, M1, M2**):

- **A4988** (`1/16` recommended): install **all 3 jumpers** (`M0 + M1 + M2`).
- **DRV8825** (`1/16` or `1/32`): install **M2** only for `1/16`, or **all 3** for `1/32`.
- Match the **Microstepping** setting in the WebUI **Settings** tab to your jumpers.

> **Tip:** Set your stepper driver `Vref` potentiometer before installing motors (`~0.5–0.7 V` for typical NEMA 17s on A4988) and always power off 12V before unplugging stepper motors.

---

## 2. Flashing `eieiai` Firmware

### Option A: Browser WebFlasher (Easiest)

1. Open the WebUI in Chrome, Edge, or Brave: **[https://www.rene-bohne.de/ei-ei-ai/](https://www.rene-bohne.de/ei-ei-ai/)**
2. Open the **Flasher** tab.
3. Select **Arduino Uno (`uno`)**.
4. Click **Flash Firmware** and select your Uno USB serial port (`115200` baud `STK500v1`).

### Option B: PlatformIO CLI

```sh
pio run -d firmware -e uno -t upload
```

---

## 3. WebUI Setup & Calibration

1. Click **Connect** in the top bar and choose your Uno's USB port (`9600` baud).
   - **Auto-detect** recognizes `eieiai` automatically (or choose **`Ei-Ei-Ai (Uno + CNC Shield v3)`** in **Settings**).
   - If your Uno still runs legacy `EggDuino`, it is auto-detected as `eggduino-legacy` and works too — upgrading to `eieiai` adds hardware servo speed ramping (`SC,11`/`SC,12`), EEPROM pin/limit persistence, and a 16-action non-blocking queue.
2. Open **Settings** and test:
   - **Test Pen Up** / **Test Pen Down** (adjust `Up` / `Down` positions so the nib clears the egg by 2–3 mm).
   - **Servo Drop Speed** (e.g. `150–250` for gentle landings, with **Pen-Down Wait** set to `300 ms`).
   - **Jog controls** (`Egg -/+`, `Arm -/+`) to verify motor direction and **Motor Axis Wiring** (`Standard` vs. `Swapped`).
3. Click **Save to Board EEPROM** so your pinout, servo limits, and motor settings persist across power cycles.
4. Center the pen arm at the egg equator and click **Set Home (0,0)**, then head to **Main** to load an SVG and plot!
