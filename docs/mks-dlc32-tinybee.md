# Quick Start: MKS DLC32 & MKS TinyBee (ESP32 + I2SO)

Both the **MKS DLC32 (v2.0 / v2.1)** and **MKS TinyBee (v1.0)** are ESP32 controllers that drive their stepper sockets through **74HC595 shift registers (`I2SO`)**. `eieiai` supports both boards natively via `I2SO.x` pin mapping and hardware timer stepping.

---

## 1. Hardware & Pinout

### MKS DLC32 (v2.0 / v2.1)

Uses 1× 74HC595 shift register (`BCK=GPIO16`, `WS=GPIO17`, `DATA=GPIO21`):

| Signal | Board Socket | `eieiai` Default Pin |
|---|---|---|
| **Motor 1 (Egg)** | `X` driver | Step `I2SO.1` · Dir `I2SO.2` · En `I2SO.0` |
| **Motor 2 (Arm)** | `Y` driver | Step `I2SO.5` · Dir `I2SO.6` · En `I2SO.0` |
| **Pen Servo** | `TTL / PWM` header | `GPIO32` |

*(Optional `Z` socket is available at `I2SO.3` Step / `I2SO.4` Dir; `Probe` is `GPIO22`.)*

### MKS TinyBee (v1.0)

Uses 3× daisy-chained 74HC595 shift registers (`BCK=GPIO25`, `WS=GPIO26`, `DATA=GPIO27`):

| Signal | Board Socket | `eieiai` Default Pin |
|---|---|---|
| **Motor 1 (Egg)** | `X` driver | Step `I2SO.1` · Dir `I2SO.2` · En `I2SO.0` |
| **Motor 2 (Arm)** | `Y` driver | Step `I2SO.4` · Dir `I2SO.5` · En `I2SO.3` |
| **Pen Servo** | `3D Touch` header (`IO2`) | `GPIO2` |

### Common Notes

- **Microstepping jumpers:** Install the microstepping jumpers under your `X` and `Y` stepper drivers (`M0/M1/M2`) and match the **Microstepping** value in the WebUI **Settings** tab.
- **Reserved GPIOs:** Do not reassign the servo pin to the shift-register bus (`GPIO16/17/21` on DLC32; `GPIO25/26/27` on TinyBee).

---

## 2. Building & Flashing `eieiai`

Requires [PlatformIO](https://platformio.org/):

```sh
# For MKS DLC32:
pio run -d firmware -e mks_dlc32 -t upload

# For MKS TinyBee:
pio run -d firmware -e mks_tinybee -t upload
```

---

## 3. WebUI Setup (`eieiai` vs. `FluidNC`)

- **With `eieiai` firmware (recommended):**
  1. Click **Connect** in the WebUI top bar (`9600` baud USB).
  2. **Auto-detect** identifies `"mks-dlc32"` or `"mks-tinybee"` (or pick **`Ei-Ei-Ai (MKS DLC32 · ESP32)`** / **`Ei-Ei-Ai (MKS TinyBee · ESP32)`** in **Settings**).
  3. Calibrate **Pen Up / Down**, **Servo Drop Speed**, and motor directions, then click **Save to Board** (persists to ESP32 NVS flash).
  4. Jog to the egg's equator, click **Set Home (0,0)**, and plot from **Main**.

- **If keeping `FluidNC` on your MKS board:**
  - Select **`MKS DLC32 / TinyBee (FluidNC)`** in **Settings** (`115200` baud G-Code mode), or export `.gcode` from the simulator.

---

## 4. Wi-Fi Setup Portal (`192.168.4.1`) & Station Mode

On every boot, `eieiai` on ESP32 serves a Wi-Fi Access Point named **`eieiai`** (`192.168.4.1`) for **60 seconds**:

1. If a **Home Wi-Fi SSID** is already saved, the board starts in **AP+STA** mode immediately—connecting to your home Wi-Fi right away while keeping `192.168.4.1` reachable for 60 seconds, then switching to pure **Station (STA)** mode.
2. Otherwise, connect to **`eieiai`** and open **`http://192.168.4.1/`** (or configure Wi-Fi over USB in WebUI **Settings → Wi-Fi & Network**, which switches to STA immediately on save).
3. Once on your LAN, connect via **`Auto-detect (Wi-Fi)`** in the WebUI top bar using `<hostname>.local` or the DHCP IP address, and use **Upload+Run** to upload `.ebb` jobs to LittleFS flash for autonomous plotting (with optional **Device Access Password** protection in **Settings**).

