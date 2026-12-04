# Hardware-in-the-Loop (HIL) Verification

Recorded on **2026-12-02** against firmware commit `4537da6` (`eieiai-0.1.0`).

## Device Under Test

| Item | Value |
|---|---|
| Board | Arduino Uno R3 (`ATmega328P`, 16 MHz, 2 KB RAM) |
| USB-Serial | `VID:PID 2341:0043`, `/dev/cu.usbmodem11101`, `9600` baud |
| Build size | RAM `1627 / 2048 B` (`79.4%`), Flash `22538 / 32256 B` (`69.9%`) |
| Logic analyzer | 8-ch FX2LP Saleae clone (`0x0925:0x3881`, `fx2lafw` via `sigrok-cli 0.7.2`) |

---

## 1. Serial Protocol & EEPROM Test (No Extra Hardware)

Tested with PlatformIO's Python + `pyserial` (`~/.platformio/penv/bin/python`), waiting `2.2 s` after port open for the Uno's DTR bootloader reset.

### Observed Results

| Check | Command(s) | Observed Result |
|---|---|---|
| Version | `v\r` | `EBBv13_and_above Protocol emulated by eieiai V0.1` |
| Handshake | `{"cmd":"hello"}\n` | `board:"uno"`, `mcu:"atmega328p"`, `capabilities:["json","lookahead","eeprom","baud-115200"]` |
| Boot safety | `{"cmd":"status"}\n` | `state:"IDLE"`, `eggSteps:0`, `armSteps:0`, `penDown:false`, `motorsEnabled:false`, `queueCap:8` |
| Config read | `{"cmd":"config.get"}\n` | Valid 560-byte JSON (`motion:{maxSpeedSps:2000,maxAccelSps2:8000,junctionDeviation:50}`) |
| Stepper move | `EM,1,1` → `SM,200,400,-200` | `QM` → `QM,0,0,0,0`; `QS` → `400,-200`; `motorsEnabled:true` |
| Pen up/down | `SP,0,250` → `QP` → `SP,1,250` → `QP` | `QP` transitioned `0` (down) → `1` (up) |
| Mid-move E-Stop | `SM,1000,1000,1000` → (150 ms) → `ES` | `ES` → `1,0,0,837,837`; `status` → `ESTOP`, `eggSteps:563`, `armSteps:-37`, `penDown:false`; `es.clear` → `IDLE` |
| Clear steps | `CS` → `QS` | `0,0` |
| EEPROM persist | `config.set` (`persist:true`, `raiseDelayMs:260`) → DTR reset → `config.get` → `config.reset` | After reboot: `configSource:"stored"`, `raiseDelayMs:260`; after reset: `default_empty` |
| Error recovery | `BOGUS\r`, `{bad\n`, `v\r` | `unknown CMD`, `{"ok":false,"cmd":"unknown","error":"malformed_json"}`, `v\r` recovered cleanly |

### Reproducing the Serial Test

```sh
~/.platformio/penv/bin/python - <<'PY'
import serial, time, json

ser = serial.Serial('/dev/cu.usbmodem11101', 9600, timeout=2.0)
time.sleep(2.2)
ser.reset_input_buffer()

def send_ebb(cmd):
    ser.write(cmd.encode() + b'\r')
    ser.flush()
    lines = []
    while True:
        line = ser.readline().decode(errors='replace').strip()
        if not line:
            break
        lines.append(line)
        if line == 'OK' or line.startswith('!') or cmd.lower() == 'v':
            break
    return lines

def send_json(obj_or_raw):
    raw = obj_or_raw if isinstance(obj_or_raw, str) else json.dumps(obj_or_raw, separators=(',', ':'))
    ser.write(raw.encode() + b'\n')
    ser.flush()
    return json.loads(ser.readline().decode(errors='replace').strip())

assert send_ebb('v')[0].startswith('EBBv13_and_above Protocol emulated by eieiai')
assert send_json({'cmd': 'hello'})['board'] == 'uno'
st = send_json({'cmd': 'status'})
assert st['state'] == 'IDLE' and st['motorsEnabled'] is False and st['penDown'] is False

send_ebb('EM,1,1')
send_ebb('SM,200,400,-200')
time.sleep(0.35)
assert send_ebb('QM')[0] == 'QM,0,0,0,0'
assert send_ebb('QS')[0] == '400,-200'

send_ebb('SP,0,250'); time.sleep(0.3); assert send_ebb('QP')[0] == '0'
send_ebb('SP,1,250'); time.sleep(0.3); assert send_ebb('QP')[0] == '1'

send_ebb('SM,1000,1000,1000'); time.sleep(0.15); send_ebb('ES')
assert send_json({'cmd': 'status'})['state'] == 'ESTOP'
assert send_json({'cmd': 'es.clear'})['state'] == 'IDLE'
send_ebb('CS'); assert send_ebb('QS')[0] == '0,0'

assert send_json({'cmd': 'config.set', 'persist': True, 'config': {'servo': {'raiseDelayMs': 260}}})['ok']
ser.dtr = False; time.sleep(0.1); ser.dtr = True; time.sleep(2.2); ser.reset_input_buffer()
cfg = send_json({'cmd': 'config.get'})
assert cfg['configSource'] == 'stored' and cfg['config']['servo']['raiseDelayMs'] == 260
assert send_json({'cmd': 'config.reset'})['ok']
ser.close()
print('ALL HARDWARE TESTS PASSED!')
PY
```

---

## 2. Logic Analyzer Pin Verification

### Wiring (Uno → 8-ch FX2LP Analyzer)

| Analyzer Channel | Uno Pin | Signal |
|---|---|---|
| `D0` / `CH0` | `D2` | Motor 1 (Egg) **STEP** |
| `D1` / `CH1` | `D5` | Motor 1 (Egg) **DIR** |
| `D2` / `CH2` | `D3` | Motor 2 (Arm) **STEP** |
| `D3` / `CH3` | `D6` | Motor 2 (Arm) **DIR** |
| `D4` / `CH4` | `D8` | **ENABLE** (shared, active-LOW) |
| `D5` / `CH5` | `D4` | **SERVO** PWM (50 Hz) |
| `GND` | `GND` | Ground |

### Capture & Observed Waveforms

Captured **3.2 s at 1 MHz** (`3,200,000` samples) with `sigrok-cli -d fx2lafw --config samplerate=1M --channels D0,D1,D2,D3,D4,D5 --time 3200 -O csv` while sending:
`EM,1,1` → `SM,200,100,-50` → `SM,200,-60,30` → `SP,0,100` → `SP,1,100` → `EM,0,0`.

- **Initial state (`D0..D5`):** `(0, 0, 0, 0, 1, 0)` — `D8` (ENABLE) booted `HIGH` (disabled).
- **`D8` (ENABLE / `D4`):** Dropped `1 → 0` at `458.0 ms` (`EM,1,1`) and returned `0 → 1` at `2413.2 ms` (`EM,0,0`).
- **`D2` / `D5` (Motor 1 STEP / DIR):** **160** rising edges total:
  - `100` rising edges with `DIR = 1` (`SM,200,100,-50`)
  - `60` rising edges with `DIR = 0` (`SM,200,-60,30`)
- **`D3` / `D6` (Motor 2 STEP / DIR):** **80** rising edges total:
  - `50` rising edges with `DIR = 0` (`SM,200,100,-50`)
  - `30` rising edges with `DIR = 1` (`SM,200,-60,30`)
- **`D4` (SERVO PWM / `D5`):** **154** pulses at `20.57–20.99 ms` period (~48 Hz):
  - Pen Up (`16000`): **`1512–1513 µs`**
  - Pen Down (`20000`): **`1872–1873 µs`**

### Reproducing the Logic Analyzer Capture

Prerequisite: `brew install sigrok-cli` (verify with `sigrok-cli --scan`).

```sh
~/.platformio/penv/bin/python - <<'PY'
import serial, subprocess, time
from collections import Counter

out_csv = '/tmp/eieiai_la_test.csv'
ser = serial.Serial('/dev/cu.usbmodem11101', 9600, timeout=1.0)
time.sleep(2.2)
ser.reset_input_buffer()

def send(cmd):
    ser.write(cmd.encode() + b'\r')
    ser.flush()
    return ser.readline().decode(errors='replace').strip()

proc = subprocess.Popen([
    'sigrok-cli', '-d', 'fx2lafw',
    '--config', 'samplerate=1M',
    '--channels', 'D0,D1,D2,D3,D4,D5',
    '--time', '3200',
    '-O', 'csv', '-o', out_csv
], stdout=subprocess.PIPE, stderr=subprocess.PIPE)

time.sleep(0.55); send('EM,1,1')
time.sleep(0.15); send('SM,200,100,-50')
time.sleep(0.40); send('SM,200,-60,30')
time.sleep(0.40); send('SP,0,100')
time.sleep(0.50); send('SP,1,100')
time.sleep(0.40); send('EM,0,0')

proc.communicate(timeout=15)
ser.close()
assert proc.returncode == 0

m1, m2, en, pulses = [], [], [], []
prev = None
rise = None
idx = 0
with open(out_csv) as f:
    for line in f:
        if not line or line[0] not in '01':
            continue
        d0, d1, d2, d3, d4, d5 = (line[i] == '1' for i in (0, 2, 4, 6, 8, 10))
        if prev is not None:
            p0, p1, p2, p3, p4, p5 = prev
            if not p0 and d0: m1.append(d1)
            if not p2 and d2: m2.append(d3)
            if p4 != d4: en.append((idx, int(p4), int(d4)))
            if not p5 and d5: rise = idx
            elif p5 and not d5 and rise is not None:
                pulses.append(idx - rise); rise = None
        prev = (d0, d1, d2, d3, d4, d5)
        idx += 1

print('ENABLE transitions:', en)
print('M1 steps:', len(m1), 'DIR=1:', sum(m1), 'DIR=0:', len(m1) - sum(m1))
print('M2 steps:', len(m2), 'DIR=1:', sum(m2), 'DIR=0:', len(m2) - sum(m2))
print('Servo widths (us):', sorted(Counter(pulses).items()))
PY
```

---

## 3. MegaPi EggBot Hardware-in-the-Loop Verification

Recorded on **2026-12-02** against a real Makeblock **MegaPi** (`ATmega2560`, 16 MHz, `/dev/cu.usbserial-1110`, `9600` baud) wired to an EggBot (`Port 1`: `D12/D11/D35`, `Port 2`: `D8/D7/D36`, Servo: `A6`).

### Observed Results

- **Flash & RAM:** `pio run -d firmware -e megapi -t upload --upload-port /dev/cu.usbserial-1110` succeeded (`37298` bytes Flash / `14.7%`, `1977` bytes RAM / `24.1%`; bumped to `2201` bytes RAM / `26.9%` after `kMaxJsonLine = 640`).
- **Serial & Motion Suite:**
  - `hello` reported `board:"megapi"`, `mcu:"atmega2560"`, `queueCap:16`.
  - Egg axis (`SM,400,200,0` → `SM,400,-200,0`) and Arm axis (`SM,400,0,150` → `SM,400,0,-150`) moved cleanly and returned `QS` to `0,0`.
  - Pen servo (`SP,0,300` / `SP,1,300`) actuated `QP` `0` → `1` and moved smoothly on `A6`.
  - Mid-move `ES` (`SM,1000,400,200` → `ES` after `150 ms`) aborted immediately (`1,0,0,335,168`), `es.clear` restored `IDLE`, and `SM,400,-65,-32` returned to `0,0`.
  - EEPROM `config.set` (`persist:true`) survived hardware DTR reset (`configSource:"stored"`).
- **Sustained `QM`-paced stress test:** `50` consecutive `SP`/`SM`/`QM` commands (`10` cycles over `6.38 s`) completed with zero timeouts or resets.
- **WebUI end-to-end plotting fixes verified on MegaPi EggBot:**
  - `SC,4`/`SC,5` and `servo.invert_dir` applied live to Timer2 PWM.
  - `TIMER1_COMPA_vect` clears `OCIE1A` and re-enables `sei()` during `StepGenerator::next()` math, eliminating servo jitter while stepping.
  - `runHardwarePlot()` paces via `QM` every 4 commands, displays `RUNNING · Motors ON` in the topbar, clears `ESTOP` and returns to `(0,0)` on **Abort**, and avoids double-inverting `motor.invertDirection` when connected to `eieiai`.

---

## 4. Long-Job Soak & Recovery Checks (Issue 036)

- **Firmware 12.5-minute soak (`firmware/test/test_machine/test_machine.cpp`):** `test_twelve_minute_soak_with_pauses_preserves_exact_steps` simulates `2,500` moves × `300 ms` (`750,000 ms` / `12.5 min`) with periodic mid-move `requestPause()` / `resume()` transitions and verifies exact step totals (`pio test -d firmware -e native`: `140/140` passed).
- **WebUI soak, pause/resume & reconnect (`webui/src/job/long-job-hardening.test.ts`):** verifies a `1,000+` action job through `planJob` + `JobStreamer` (`completed === total`), mid-job `pause()` / `resume()` across `eieiai` and legacy profiles, and mid-job disconnect (`EbbCommandError('SM', 'disconnected', ...)` → `error` state) followed by clean recovery on a fresh client.

---

## 5. Malformed-Input & Fuzz Robustness (Issue 037)

- **SVG fuzz corpus (`webui/src/svg/fuzz.test.ts`):** tests malformed XML, empty/non-SVG roots, `1e308`/`Infinity`/`NaN` coordinates and transforms (`skewX(90)`, `matrix(0,0,0,0,0,0)`), and `10,000`-level nested `<g>` elements (`importSvg` converted to iterative DOM traversal with finite-matrix and finite-point guards).
- **Serial & streamer robustness (`webui/src/ebb/robustness.test.ts`):** tests wrong-baud binary noise, NULs, `10 KB` overlong lines, `EbbClient` command timeout recovery (`timeout` → `unavailable`), and mid-stream disconnect in `JobStreamer`.
- **Firmware parser fuzz corpus (`firmware/test/test_ebb_parser/test_ebb_parser.cpp`):** `test_parser_fuzz_corpus_recovers_per_line` verifies per-line recovery after high-bit noise, `200`-byte overlong lines, out-of-range/malformed arguments, and JSON fragments (`pio test -d firmware -e native`: `141/141` passed).

---

## 6. Fast USB Job Upload (Issue 056)

- **115200 baud upgrade:** `eieiai` firmware supports `{"cmd":"baud","rate":115200}` (and `9600`), flushing TX before switching `Serial` baud; WebUI `connect()` automatically upgrades USB `eieiai` sessions that advertise `baud-115200` + `job-storage` to `115200` baud (with automatic `9600` fallback if the USB-UART driver resets on reopen).
- **Larger ESP32 JSON line & upload chunks:** `kMaxJsonLine` increased to `1280` bytes on `ESP32`, and `uploadEbbJobToDevice` (`webui/src/job/device-job.ts`) uses `450`-char `job.chunk` payloads (~16× faster USB flash upload).

---

## 7. SKR Pico v1.0 (RP2040) Hardware-in-the-Loop Verification (Issue 041)

Recorded on **2026-12-04** against a real **BIGTREETECH SKR Pico v1.0** (`RP2040`, `/dev/cu.usbmodem101`, `9600` baud, `board = bigtreetech_SKR_Pico` in `firmware/platformio.ini`):

- **Build & Flash:** `pio run -d firmware -e skr_pico` succeeded (`RAM: 4.3%`, `Flash: 2.9%`, `61484` bytes); flashed and verified `100% OK` via `picotool load -v -x`.
- **Serial, Motion, Servo & E-Stop:**
  - `hello` reported `board:"skr-pico"`, `mcu:"rp2040"`, `capabilities:["json","lookahead","eeprom","baud-115200"]`; `v` reported `EBBv13_and_above Protocol emulated by eieiai V0.1`.
  - `config.get` returned `D11/D10/D12` (M1), `D6/D5/D7` (M2), `D29` (Servo).
  - `SM,200,200,150` → `QS` `200,150` → `SM,200,-200,-150` → `QS` `0,0`.
  - `SP,0,100` → `QP` `0`; `SP,1,100` → `QP` `1`.
  - Mid-move `ES` (`SM,500,400,0`) aborted cleanly (`1,0,0,278,0`), and `es.clear` restored `IDLE` (`QS` `122,0`).
- **Portability Proof:** `core/` and `protocol/` remained completely untouched; `pio test -d firmware -e native` passed `142/142`.

---

## 8. Uno & MegaPi Follow-Up HIL + Web Flasher Bundle (2026-12-04)

- **Arduino Uno + CNC Shield v3 (`/dev/cu.usbmodem11101`, `ATmega328P`, `9600` baud):**
  - `hello` reported `board:"uno"`, `mcu:"atmega328p"`; `config.get` returned `D2/D5/D8` (M1), `D3/D6/D8` (M2), `D4` (Servo).
  - `SM,200,200,150` → `QS` `200,150` → `SM,200,-200,-150` → `QS` `0,0`; `SP,0,100` → `QP` `0` and `SP,1,100` → `QP` `1`.
  - Mid-move `ES` (`SM,500,400,200`) aborted (`1,0,0,289,145`), `es.clear` restored `IDLE`, and return move zeroed `QS`.
  - `20`-move `QM`-paced burst completed with `QS` at `0,0`; `config.set` (`persist:true`, `motor2.invertDirection:true`) survived DTR reset (`configSource:"stored"`) and restored cleanly via `config.reset`.
- **ESP32 D1 R32 (`/dev/cu.wchusbserial10`):** flashed `esp32_d1_r32` and verified live `9600 → 115200` baud switching via `{"cmd":"baud","rate":115200}`.
- **WebUI & Web Flasher fixes:**
  - `WebSerialTransport.open()` asserts `DTR=true, RTS=true` (`webui/src/transport/webserial.ts`) for native USB CDC (RP2040) compatibility while keeping ESP32 auto-reset circuits idle.
  - `Settings → Connection` displays `Config: <source>` sync status (`webui/src/ui/settings-tab.ts`, `webui/src/ui/shell.ts`), and `webui/public/firmware/` + `manifest.json` were rebuilt across all 7 targets (`uno`, `megapi`, `esp32-d1-r32`, `mks-dlc32`, `mks-tinybee`, `esp32s3`, `skr-pico`).
