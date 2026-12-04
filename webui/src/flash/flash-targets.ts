export type FlashTargetId =
  | 'uno'
  | 'megapi'
  | 'esp32-d1-r32'
  | 'mks-dlc32'
  | 'mks-tinybee'
  | 'esp32s3'
  | 'skr-pico';

export type FlashProtocol = 'stk500v1' | 'stk500v2' | 'esptool' | 'uf2';

export interface FlashTargetInfo {
  id: FlashTargetId;
  label: string;
  protocol: FlashProtocol;
  baud: number;
  file: string;
  hint: string;
}

export const FLASH_TARGETS: readonly FlashTargetInfo[] = [
  {
    id: 'uno',
    label: 'Arduino Uno + CNC Shield v3 (ATmega328P · STK500v1)',
    protocol: 'stk500v1',
    baud: 115200,
    file: 'eieiai-uno.hex',
    hint: 'Flashes directly over WebSerial at 115200 baud.',
  },
  {
    id: 'megapi',
    label: 'Makeblock MegaPi (ATmega2560 · STK500v2)',
    protocol: 'stk500v2',
    baud: 115200,
    file: 'eieiai-megapi.hex',
    hint: 'Flashes directly over WebSerial at 115200 baud.',
  },
  {
    id: 'esp32-d1-r32',
    label: 'Wemos D1 R32 + CNC Shield v3 (ESP32 · esptool)',
    protocol: 'esptool',
    baud: 460800,
    file: 'eieiai-esp32-d1-r32.bin',
    hint: 'Flashes merged ESP32 image at 0x0 over WebSerial. Hold BOOT if connection waits.',
  },
  {
    id: 'mks-dlc32',
    label: 'MKS DLC32 v2.0/v2.1 (ESP32 + I2SO · esptool)',
    protocol: 'esptool',
    baud: 460800,
    file: 'eieiai-mks-dlc32.bin',
    hint: 'Flashes merged ESP32 image at 0x0 over WebSerial. Hold BOOT if connection waits.',
  },
  {
    id: 'mks-tinybee',
    label: 'MKS TinyBee v1.0 (ESP32 + I2SO · esptool)',
    protocol: 'esptool',
    baud: 460800,
    file: 'eieiai-mks-tinybee.bin',
    hint: 'Flashes merged ESP32 image at 0x0 over WebSerial. Hold BOOT if connection waits.',
  },
  {
    id: 'esp32s3',
    label: 'ESP32-S3 DevKitC (ESP32-S3 · esptool)',
    protocol: 'esptool',
    baud: 460800,
    file: 'eieiai-esp32s3.bin',
    hint: 'Flashes merged ESP32-S3 image at 0x0 over WebSerial. Hold BOOT if needed.',
  },
  {
    id: 'skr-pico',
    label: 'BTT SKR Pico v1.0 (RP2040 · UF2)',
    protocol: 'uf2',
    baud: 0,
    file: 'eieiai-skr-pico.uf2',
    hint: 'Downloads firmware.uf2 — hold BOOTSEL / install BOOT jumper and copy to the RPI-RP2 USB drive.',
  },
];

export function findFlashTarget(id: string): FlashTargetInfo {
  return FLASH_TARGETS.find((t) => t.id === id) ?? FLASH_TARGETS[0]!;
}
