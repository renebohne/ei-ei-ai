# Quick Start: BIGTREETECH SKR Pico v1.0 (RP2040)

The **BTT SKR Pico v1.0** is a compact RP2040 controller with **4× onboard TMC2209** stepper drivers over a shared single-wire UART bus — super quiet, no external driver boards needed, and drag-and-drop `.uf2` flashing.

---

## 1. Hardware & Pinout

`eieiai` configures the onboard TMC2209 drivers automatically at boot over `Serial2` (`TX=GPIO8`, `RX=GPIO9`, `115200` baud) using your configured microstepping (`1..32` mapped to TMC2209 `MRES`, with StealthChop enabled):

| Signal | SKR Pico Header | RP2040 Pin | TMC2209 UART Addr |
|---|---|---|---|
| **Motor 1 (Egg)** | `X` socket | Step `GPIO11` · Dir `GPIO10` · En `GPIO12` | `0` |
| **Motor 2 (Arm)** | `Y` socket | Step `GPIO6` · Dir `GPIO5` · En `GPIO7` | `2` |
| **Pen Servo** | `SERVOS` 3-pin header | `GPIO29` | — |
| **TMC2209 UART** | Internal bus | `TX=GPIO8`, `RX=GPIO9` | Shared (`0` & `2`) |

> **Reserved pins:** `GPIO8` and `GPIO9` are reserved for the internal TMC2209 UART bus and cannot be reassigned.

---

## 2. Building & Flashing `eieiai` (.uf2 Drag-and-Drop)

1. Build the firmware with [PlatformIO](https://platformio.org/):

   ```sh
   pio run -d firmware -e skr_pico
   ```

   This generates `firmware/.pio/build/skr_pico/firmware.uf2`.

2. Put the SKR Pico in bootloader mode:
   - Place the **BOOT** jumper (or hold the `BOOTSEL` button while plugging in USB / pressing `RESET`).
   - A USB drive named **`RPI-RP2`** appears on your computer.
3. Copy `firmware/.pio/build/skr_pico/firmware.uf2` onto the **`RPI-RP2`** drive. The board reboots automatically into `eieiai`.
4. Remove the `BOOT` jumper if you installed one.

*(Alternatively, once flashed once, `pio run -d firmware -e skr_pico -t upload` can also upload over USB.)*

---

## 3. WebUI Setup (`eieiai` vs. `grblHAL`)

- **With `eieiai` firmware (recommended for EggBot):**
  1. Click **Connect** in the top bar (USB CDC serial).
  2. In **Settings**, select **`Ei-Ei-Ai (BTT SKR Pico · RP2040)`** (or let **Auto-detect** pick it up).
  3. Set **Microstepping** (`1`–`32`) in **Settings** — `eieiai` applies it directly to the TMC2209 drivers via UART when saved/applied.
  4. Calibrate **Pen Up / Down**, **Servo Drop Speed**, and **Set Home (0,0)**.

- **If keeping `grblHAL` on your SKR Pico:**
  - Select the **`BTT SKR Pico (grblHAL)`** profile in **Settings** (`115200` baud G-Code mode).
