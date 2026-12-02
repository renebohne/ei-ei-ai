# EggDuino / EBB Serial Protocol

The firmware speaks a **text-based Eggbot/EBB-style command protocol** over the
Arduino USB serial port. It is not a binary packet protocol: there are no framing
bytes, sequence numbers, checksums, or CRCs.

Source references below are relative to the `EggDuino/` firmware directory.

## 1. Transport and framing

- **Baud rate:** `9600` (`EggDuino.ino:89`). No other UART settings are
  configured, so effectively 8N1, no flow control.
- **Host → firmware:** one ASCII line per command:

  ```text
  COMMAND,arg1,arg2,...\r
  ```

  The line is terminated by **carriage return** (`0x0D`), not by newline alone.

- **Firmware → host:** short ASCII lines, each ending in `\r\n`.
- **Delimiter:** comma `,` (`SerialCommand.cpp:36`).
- **CRLF works** because the `\r` triggers parsing and the following `\n` is
  ignored. **LF-only does not** execute the command.
- Commands are **case-sensitive**: `v` is lowercase; the rest are uppercase.
- Input buffer is 63 printable characters; command name max is 20 characters
  (`SerialCommand.h:37-39`).

The parser lives in `SerialCommand::readSerial()`
(`SerialCommand.cpp:73-128`). It accumulates only printable characters, splits
the buffer on commas, compares the first token against the registered command
table, then calls the handler. Arguments are fetched by handlers via
`SCmd.next()` (`SerialCommand.cpp:142-144`).

## 2. Handshake / identity

The host identifies the device by sending:

```text
v\r
```

The firmware replies with one line and **no ACK**:

```text
EBBv13_and_above Protocol emulated by Eggduino-Firmware V1.6a\r\n
```

That string is defined at `EggDuino.ino:29` and sent by `sendVersion()` at
`Functions.ino:253-256`. The code comment says it implements the EBB v13 command
style (`EggDuino.ino:10-11`); the README calls it Eggbot protocol 2.1.0
(`README.md:16`). The README specifically tells you to test with `v` plus a
carriage return (`README.md:62-64`).

There is no background/unsolicited telemetry. Everything is request/response or
query/response.

## 3. Response conventions

Two primitives are used throughout (`Helper_Functions.ino:33-39`):

```text
OK\r\n
unknown CMD\r\n
```

Commands that set or move something generally reply `OK`. Query commands reply
with the value first and then `OK`, for example:

```text
QP\r      →  1\r\nOK\r\n
QN\r      →  0\r\nOK\r\n
```

## 4. Command set

Registered in `makeComInterface()` (`Functions.ino:2-20`):

| Command | Syntax | Meaning | Reply |
|---|---|---|---|
| `v` | `v\r` | Version / identity string | Version line, no `OK` |
| `EM` | `EM,0\r` / `EM,1\r` | Motors off/on | `OK` |
| `EM` | `EM,x,0\r` / `EM,x,1\r` | Same, but uses the **second** argument | `OK` |
| `SC` | `SC,4,value\r` | Set pen-down servo position | `OK` |
| `SC` | `SC,5,value\r` | Set pen-up servo position | `OK` |
| `SC` | `SC,6\|7,value\r` | Accepted but ignored | `OK` |
| `SC` | `SC,11\|12,value\r` | Stores servo rate, currently unused | `OK` |
| `SP` | `SP,0[,delay]\r` | Pen up | `OK` |
| `SP` | `SP,1[,delay]\r` | Pen down | `OK` |
| `SM` | `SM,duration,penSteps,rotSteps\r` | Coordinated stepper move | `OK` before motion |
| `SE` | `SE\r` | Accepted but unimplemented | `OK` |
| `TP` | `TP[,delay]\r` | Toggle pen | `OK` |
| `PO` | `PO\r` | Engraver command, unimplemented | `OK` |
| `NI` | `NI\r` | Intended: increment node count | `OK` |
| `ND` | `ND\r` | Intended: decrement node count | `OK` |
| `SN` | `SN,count\r` | Set node count | `OK` |
| `QN` | `QN\r` | Query node count | value line + `OK` |
| `SL` | `SL,layer\r` | Set layer | `OK` |
| `QL` | `QL\r` | Query layer | value line + `OK` |
| `QP` | `QP\r` | Query pen state | `1` = up, `0` = down, then `OK` |
| `QB` | `QB\r` | Query PRG button, then clear it | `0`/`1` + `OK` |
| anything else | — | Unknown command | `unknown CMD` |

Notes on the less obvious ones:

- `SC` converts EBB servo values to PWM servo values with
  `(value - 6000) / 133.3` (`Functions.ino:227` and `:231`).
- `EM` with two arguments deliberately uses the **second** value; the code calls
  this out as a “cheat” at `Functions.ino:199`.
- `SE` and `PO` return fake ACKs so the host stays happy even though they are not
  implemented.
- `NI`/`ND` currently do not actually change `nodeCount`; they use
  `nodeCount=nodeCount++` / `nodeCount=nodeCount--` (`Functions.ino:75-83`).
- `QP` returns `1` for pen **up** and `0` for pen down. The README notes that pen
  up/down may need to be inverted in the Inkscape extension settings
  (`README.md:72-73`).

## 5. Motion behavior

The main command for drawing is `SM`:

```text
SM,<durationMs>,<penStepsEBB>,<rotStepsEBB>\r
```

Parsed by `parseSMArgs()` (`Helper_Functions.ino:61-81`):

- `durationMs` is the time for the move.
- `penStepsEBB` and `rotStepsEBB` are step counts in EBB coordinates.
- With the default 16× microstep jumpers, `rotStepCorrection` and
  `penStepCorrection` are both `1`, so EBB steps map directly to firmware steps
  (`EggDuino.ino:82-83`).
- If both step counts are zero, the firmware simply calls `delay(durationMs)`
  (`Functions.ino:99-102`).

Important timing detail: `SM` sends `OK` **before** the new move starts
(`Functions.ino:97`, `:104`). However, it first calls `moveToDestination()`, so
it blocks until any previous move has finished. `SP` and `TP` also call
`moveToDestination()` first. The actual step pulsing happens in `loop()` via
`moveOneStep()` (`EggDuino.ino:94-97`, `Helper_Functions.ino:119-131`).

Motor limits are set to 2000 steps/s and 10000 steps/s²
(`Helper_Functions.ino:10-13`). The source warns that the Inkscape extension
misbehaves above 1000 steps/s (`EggDuino.ino:15`). There is no homing sequence
and no collision detection (`EggDuino.ino:12-13`).

The 2000 steps/s limit is enforced by the vendored `AccelStepper` copy:
`setSpeed()` clamps to `_maxSpeed` (`AccelStepper.cpp:289-302`), so an
over-speed `SM` silently takes **longer** than its commanded duration.
Host-facing consequences are collected in §9.

## 6. Example conversation

```text
Host:     v\r
Firmware: EBBv13_and_above Protocol emulated by Eggduino-Firmware V1.6a\r\n

Host:     EM,1\r
Firmware: OK\r\n

Host:     QP\r
Firmware: 1\r\n
Firmware: OK\r\n

Host:     SP,1,300\r
Firmware: OK\r\n
          [pen moves down, then firmware delays ~300 ms]

Host:     SM,1000,0,-200\r
Firmware: OK\r\n
          [rotation motor moves asynchronously in loop()]
```

## 7. Practical quirks

- A missing argument often means **no response at all** (`EM`, `SC`), while other
  malformed commands return `unknown CMD`.
- `SP` with an invalid first argument can emit both `unknown CMD` and `OK`
  because the code continues after the error (`Functions.ino:128-141`).
- Arguments use `atoi()`, so non-numeric text becomes `0`; there is no
  validation.
- No checksum means corrupted arguments cannot be detected.
- Printable characters beyond the 63-char buffer are silently discarded;
  the truncated 63-char line still executes (`SerialCommand.cpp:117-126`).
- `SERIALCOMMAND_DEBUG` is disabled; enabling it would echo received characters
  and corrupt the protocol stream (`SerialCommand.h:41-42`).
- Buttons are optional and compiled out by default (`EggDuino.ino:45-47`). When
  enabled, `QB` reports a pending PRG button press and clears it after reporting
  (`Functions.ino:32-36`).
- No host-side source is included in this repo; the real counterpart is the
  external Inkscape Eggbot extension. The README explains patching
  `ebb_serial.py` so it detects the Arduino USB VID:PID (`README.md:75-82`).

In short: **9600 baud, CR-terminated ASCII commands, comma-separated decimal
arguments, `OK`/`unknown CMD` responses, EBB/Eggbot command semantics, and a
version handshake via `v\r`.**

## 8. Boot state, power, and motor control

From a code review of `EggDuino/` (Dec 2026):

- **Boot (`initHardware`, `Helper_Functions.ino:1-17`):** serial at 9600; both
  motor-enable pins driven HIGH → motors **disabled** (CNC Shield enable is
  active-low); servo attached and written to `penUpPos` (52° — "up");
  `setMaxSpeed(2000)` / `setAcceleration(10000)` — the acceleration value is
  never used, all motion is constant-velocity (§5).
- **No watchdog, no disconnect timeout, no persistence.** The EEPROM helpers
  are stubs (`Helper_Functions.ino:19-31`): pen positions reset to the
  compiled-in 52°/60° defaults on every boot, and hosts must re-send
  `SC,4`/`SC,5` each session.
- **Auto-enable on first move.** `prepareMove()` enables motors if disabled
  (`Helper_Functions.ino:83-86`); they stay enabled until `EM,0` or power
  cycle. A host that disappears mid-job leaves the motors energized.
- **Directions are wiring-defined.** `step1()` sets the dir pin HIGH for
  positive steps (`AccelStepper.cpp:372-382`); which physical way is
  "positive" depends on coil wiring — the README fix is "swap the wires of
  one pair" (`README.md:44`). There is no inversion config in the firmware.
- **The firmware is unit-blind.** It only counts steps; mm and degrees lived
  in the host. At 16× jumpers with a 200-step motor, one revolution is 3200
  steps. Pen-axis steps/mm is a mechanical property of the build and must be
  measured — it is not recoverable from this folder.
- **Vendored-library caveat.** The bundled `AccelStepper` is a 2015-era
  snapshot: its `setSpeed()` clamps to `_maxSpeed` (`AccelStepper.cpp:289-302`)
  and `step1()` emits ~1 µs pulses, direction set first. These are
  properties of this copy, not of upstream AccelStepper.

## 9. Host-facing constraints (legacy profile limits)

What any host talking to this firmware must respect. These numbers feed the
WebUI legacy profile (issues 017/018/020/022).

- **`OK` is the only status signal** — there is no `QM`/`QG`/`QS`/`ES`. `SM`
  blocks on the previous move before ACKing, so a strict send → wait-`OK`
  loop is the only safe strategy. Streaming during motion or delays
  overflows the 64-byte RX buffer silently and starves `moveOneStep()`
  (`Helper_Functions.ino:119-124`).
- **Speed clamp.** Move speed is `|steps|·1000/duration` steps/s, clamped to
  ±2000 by `setSpeed()`. An over-speed move silently takes **longer** than
  its commanded duration — plan ≤ 2000 steps/s on legacy.
- **Argument width.** `SM` arguments are parsed with `atoi()` into 16-bit
  `int` (`Helper_Functions.ino:61-81`) — keep |steps| ≤ 32767 per axis per
  command.
- **Dead times with serial unserviced:** the pre-ACK blocking wait;
  `delay(duration)` for a zero-step `SM` (`Functions.ino:99-102`); and after
  every `SP`/`TP` ACK a `delay(arg)` — **500 ms by default**
  (`Functions.ino:133-142`, `:158-162`). Never write into these windows.
- **Poll-loop stepping.** At most one step per motor per `loop()` pass; no
  timer or ISR. Step timing degrades whenever the loop is busy (serial
  drain, delays).
- **`QP`/`TP` go stale after `SC,5`.** The `penState == penUpPos`
  comparisons (`Functions.ino:22-30`, `:165-173`) break once `penUpPos` is
  redefined: `QP` can report `0` while the pen is up at the old angle, and
  `TP` can flip to pen-down regardless. Re-issue `SP` after any `SC,5`.
- **Port-open auto-reset.** Opening the serial port asserts DTR → the Uno
  resets → ~1.5–2 s of bootloader silence before `v` answers. The README's
  workaround was "disable autoreset" (`README.md:66`); a web host should
  instead wait after open and re-probe.
- **`QB` always answers `0` on stock builds** — buttons are compiled out by
  default (§7; the button pin conflicts with the rotation step pin).
- **Detection cannot rely on VID/PID.** The Inkscape extension needed source
  patching to find an Arduino at all (`README.md:75-82`). Enumerate ports and
  probe with `v`.

## 10. Comparison with the official EBB protocol

Checked against the official
[EBB (EiBotBoard) Command Set, Firmware v3.0+](https://evil-mad.github.io/EggBot/ebb.html).

EggDuino implements a **small, EBB-inspired subset**, not the full protocol
documented for current EBB firmware.

### Same / similar

- **Text, ASCII, no binary framing/checksum by default.** Both use
  comma-separated ASCII commands over USB serial. EggDuino terminates commands
  on `\r` and replies with `\r\n` (`SerialCommand.cpp:33,36,73-128`,
  `Helper_Functions.ino:33-39`).
- **EBB-style command names and general meaning.** EggDuino registers
  `v, EM, SC, SP, SM, SE, TP, NI, ND, SN, QN, SL, QL, QP, QB`
  (`Functions.ino:2-20`), which are recognizable EBB/EggBot commands.
- **Version handshake is EBB-like.** `v\r` returns
  `EBBv13_and_above Protocol emulated by Eggduino-Firmware V1.6a\r\n`
  (`EggDuino.ino:29`, `Functions.ino:253-256`). Official EBB `V` returns
  `EBBv13_and_above EB Firmware Version ...` in legacy mode, or `V,...` in
  future mode.
- **Core drawing flow is similar.** Hosts can enable motors, set/query the pen,
  and issue stepper moves with `SM,duration,axis1,axis2`.

### Key differences

| Area | Official EBB v3.0+ | EggDuino |
|---|---|---|
| Command case | Case insensitive | Case sensitive; commands are registered as `v`, `EM`, ... and matched with `strncmp` (`Functions.ino:3-18`, `SerialCommand.cpp:99`) |
| Line ending | `CR` or `NL` ends a command | Only `\r` triggers parsing; `\n` is ignored as non-printable, so LF-only does not execute (`SerialCommand.cpp:80,117`) |
| Version command | `V` query, legacy/future response formats | Only `v` handler; returns version string only, no `OK` (`Functions.ino:3,253-256`) |
| Response format | Legacy/future syntax modes, structured errors like `!n Err:...` | Simple `OK\r\n` / `unknown CMD\r\n`; queries usually print the value then `OK` (`Helper_Functions.ino:33-39`) |
| Buffer/protocol limits | Max command 256 bytes, 10-digit numeric parameters, optional checksums (`CU,54`) | 63-byte input buffer, 20-char command name, no checksums, `atoi()` parsing (`SerialCommand.h:37-39`, handlers in `Functions.ino`) |
| Command coverage | Large command set (`QM`, `QG`, `QS`, `CS`, `HM`, `LM`, `LT`, `XM`, etc.) | Small subset only; many official commands are missing |
| `SM` semantics | Added to FIFO motion queue; optional `Clear`; 32-bit arguments; official timing/rate/error behavior | `SM,duration,penSteps,rotSteps`; parses three arguments, sends `OK` before motion, blocks waiting for the previous move, then starts an AccelStepper move (`Functions.ino:85-105`, `Helper_Functions.ino:83-131`) |
| `SP` semantics | `SP,Value[,Duration[,PortBPin]]`; `0` = pen down/Servo_Max, `1` = pen up/Servo_Min; `2`/`3` immediate variants; FIFO behavior | `SP,0[,delay]` does pen **up**, `SP,1[,delay]` does pen **down**; default delay 500 ms; blocks on the current move and delays after ACK (`Functions.ino:107-146`). The README also notes pen up/down is mixed/inverted in practice (`README.md:72-73`) |
| `SC` semantics | Rich parameter set in 83.3 ns servo units (`SC,4/5/...`) | Only handles 4, 5, 6, 7, 11, 12; 4/5 convert `(value-6000)/133.3` to servo PWM; 11/12 are stored but unused (`Functions.ino:214-251`) |
| `EM` semantics | `EM,Enable1,Enable2`, sets global microstep mode, FIFO/auto-enable behavior | Simple motor enable/disable; with two arguments it uses the second argument as on/off (`Functions.ino:175-212`) |
| `SE`/`PO` meaning | `SE` controls engraver PWM; `PO` is Pin Output in EBB | Both are stubs returning fake `OK`; the `PO` comment says “Engraver command, not implemented” (`Functions.ino:8-10,262-264`) |
| `SL`/`QL` | Layer/variable storage with optional index (`SL,Value[,Index]`, `QL[,Index]`) | Single `layer` value only: `SL,<layer>`, `QL` (`Functions.ino:38-54`) |
| `NI`/`ND` | Node count increment/decrement (deprecated in v3, but defined) | Present, but the implementation is buggy: `nodeCount=nodeCount++/--` (`Functions.ino:75-83`) |
| `QB`/`QP` | Official queries; `QB` is deprecated in v3 in favor of `QG` | Implemented as simple value+`OK`; `QB` clears button state after reading (`Functions.ino:22-36`) |
| Motion model | EBB firmware FIFO/motion queue with documented command execution model | Arduino loop + AccelStepper; `moveOneStep()` runs in `loop()`, and motion commands block/wait differently (`EggDuino.ino:94-97`, `Helper_Functions.ino:119-131`) |

### Bottom line

EggDuino is **compatible in spirit and in a few common EggBot commands**, which
is why it can work with EggBot/Inkscape workflows after setup and patching. But
it is **not wire-compatible as a full EBB v3.0+ implementation**: command
coverage, response format, queue/timing semantics, and several command details
differ. For host software, treat it as “Eggduino’s EBB v13-ish emulation,” not
as a drop-in modern EBB.
