# Ei-Ei-Ai JSON Management Channel (`protocol/json-channel.md`)

Additive, line-based JSON management channel for `eieiai` companion firmware (`uno`, `megapi`, `esp32s3`, and `eieiai-sim`).

## 1. Framing & Routing

- **Line-start disambiguation:** Any incoming line whose first non-whitespace byte is `{` is routed to the JSON management channel. All other lines route to the EBB parser (`protocol/ebb-commands.md`).
- **Requests:** Single-line JSON object terminated by `\n` (or `\r\n`).
- **Responses:** Single-line JSON object terminated by `\r\n`.
- **Error envelope:** Any invalid JSON or rejected command returns:
  ```json
  {"ok":false,"cmd":"<cmd-or-unknown>","error":"<code_slug>","detail":"<human_reason>"}
  ```
- **Zero interference:** JSON lines never emit `OK\r\n`, and EBB commands never emit JSON.

---

## 2. Commands

### 2.1 `hello`
Queries firmware identity, board/MCU profile, and supported capabilities.

Request:
```json
{"cmd":"hello"}
```
Response:
```json
{"ok":true,"cmd":"hello","protocol":1,"firmware":"eieiai-0.1.0","board":"megapi","mcu":"atmega2560","capabilities":["json","lookahead","eeprom","baud-115200"]}
```

### 2.2 `status`
Queries live machine state, step positions, FIFO occupancy, pen state, and fault status.

Request:
```json
{"cmd":"status"}
```
Response:
```json
{"ok":true,"cmd":"status","state":"IDLE","eggSteps":0,"armSteps":0,"queueDepth":0,"queueCap":16,"penDown":false,"motorsEnabled":false,"lastError":null}
```
`state` is one of `"BOOT"`, `"IDLE"`, `"RUNNING"`, `"PAUSED"`, `"ESTOP"`, `"FAULT"`.

### 2.3 `config.get`
Returns the active `MachineConfig` and its origin (`"stored"`, `"default_empty"`, or `"default_corrupt"`).
On WebSerial connect to an `eieiai` device, the WebUI calls `config.get` and imports the device's `MachineSettings`.

Request:
```json
{"cmd":"config.get"}
```
Response:
```json
{"ok":true,"cmd":"config.get","configSource":"stored","config":{...}}
```

### 2.4 `config.set`
Atomically validates and applies a `MachineConfig` at runtime (allowed only when `state === "IDLE"`). When `"persist": true`, commits the validated config to non-volatile storage (EEPROM / NVS / LittleFS). If any field is invalid (e.g. `stepsPerRev <= 0`, duplicate pins, reserved UART pins `D0`/`D1`), the entire update is rejected without mutating the active configuration.

Request:
```json
{"cmd":"config.set","persist":true,"config":{...}}
```
Success response:
```json
{"ok":true,"cmd":"config.set","persisted":true}
```
Validation error response:
```json
{"ok":false,"cmd":"config.set","error":"invalid_config","detail":"stepsPerRev must be > 0 and UART pin D0 is reserved"}
```

### 2.5 `config.reset`
Restores compile-time `BoardProfile` defaults and clears/rewrites persistent storage (allowed only when `state === "IDLE"`).

Request:
```json
{"cmd":"config.reset"}
```
Response:
```json
{"ok":true,"cmd":"config.reset","configSource":"default_empty"}
```

### 2.6 `es.clear`
Explicitly clears a latched `ESTOP` state back to `IDLE` (issue 051). Keeps the pen raised, resets the queued `TP` target to up, and leaves motor power unchanged. Safe no-op returning `IDLE` if already `IDLE`.

Request:
```json
{"cmd":"es.clear"}
```
Response:
```json
{"ok":true,"cmd":"es.clear","state":"IDLE"}
```

---

## 3. `MachineConfig` Schema (1:1 with WebUI `MachineSettings`)

| Field | Type | Description |
|---|---|---|
| `eggAxis` | `"motor1" \| "motor2"` | Which stepper rotates the egg/ball |
| `motor1`, `motor2` | object | `stepsPerRev` (>0), `microstepping` (1\|2\|4\|8\|16\|32), `invertDirection` (bool), `pins` (`{step, dir, enable}`) |
| `servo` | object | `upPosition`, `downPosition`, `invertDirection`, `raiseDelayMs`, `lowerDelayMs`, `pin` |
| `motion` | object | `maxSpeedSps`, `maxAccelSps2`, `junctionDeviation` |
| `safety` | object | `idleTimeoutMs` |
