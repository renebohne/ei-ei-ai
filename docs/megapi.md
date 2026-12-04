# Quick Start: Makeblock MegaPi (ATmega2560)

The **Makeblock MegaPi** (ATmega2560) has dedicated stepper driver slots (**Port 1** and **Port 2**) with software-controlled microstepping (`MS1/MS2/MS3`), reset, and sleep pins, plus an analog-header servo port (`A6`).

---

## 1. Hardware & Pinout

| Signal | MegaPi Slot | ATmega2560 Pin |
|---|---|---|
| **Motor 1 (Egg)** | **Port 1** | Step `D12` · Dir `D11` · En `D35` (`MS1=D34`, `MS2=D33`, `MS3=D32`, `RST=D31`, `SLP=D18`) |
| **Motor 2 (Arm)** | **Port 2** | Step `D8` · Dir `D7` · En `D36` (`MS1=D37`, `MS2=D40`, `MS3=D41`, `RST=D38`, `SLP=D19`) |
| **Pen Servo** | **A6** | `A6` (`D60`) |

> **Microstepping:** Unlike CNC Shield v3, MegaPi controls `MS1/MS2/MS3` from firmware — changing **Microstepping** in the WebUI **Settings** tab updates the driver pins automatically.

---

## 2. Flashing `eieiai` Firmware

### Option A: Browser WebFlasher (Easiest)

1. Open **[https://www.rene-bohne.de/ei-ei-ai/](https://www.rene-bohne.de/ei-ei-ai/)** in Chrome, Edge, or Brave.
2. Open the **Flasher** tab.
3. Select **Makeblock MegaPi (`megapi`)**.
4. Click **Flash Firmware** and select your MegaPi USB serial port (`115200` baud `STK500v2`).

### Option B: PlatformIO CLI

```sh
pio run -d firmware -e megapi -t upload
```

---

## 3. WebUI Setup & Calibration

1. Click **Connect** in the top bar (`9600` baud).
2. **Auto-detect** recognizes MegaPi automatically (or choose **`Ei-Ei-Ai (Makeblock MegaPi)`** in **Settings**).
3. Calibrate **Pen Up / Down**, **Servo Drop Speed**, and motor directions, then click **Save to Board EEPROM**.
4. Jog the pen arm to the egg's equator, click **Set Home (0,0)**, and plot from **Main**.
