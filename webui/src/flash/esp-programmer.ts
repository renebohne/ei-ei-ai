import { ESPLoader, Transport } from 'esptool-js';

export type EspSerialPort = ConstructorParameters<typeof Transport>[0];

export interface EspFlashProgress {
  phase: 'connect' | 'write' | 'done';
  written: number;
  total: number;
  message: string;
}

export async function requestEspSerialPort(): Promise<EspSerialPort> {
  const nav = (typeof navigator !== 'undefined' ? navigator : undefined) as
    | { serial?: { requestPort: () => Promise<EspSerialPort> } }
    | undefined;
  if (!nav?.serial) {
    throw new Error('WebSerial is not available in this browser.');
  }
  return nav.serial.requestPort();
}

export async function flashEsp32Image(
  port: EspSerialPort,
  image: Uint8Array,
  opts: {
    baudrate?: number;
    onProgress?: (p: EspFlashProgress) => void;
  } = {},
): Promise<void> {
  const baudrate = opts.baudrate ?? 460800;
  const transport = new Transport(port, false);
  const terminal = {
    clean: () => {},
    writeLine: (_data: string) => {},
    write: (_data: string) => {},
  };

  opts.onProgress?.({
    phase: 'connect',
    written: 0,
    total: image.length,
    message: 'Connecting to ESP32 ROM bootloader… (hold BOOT if needed)',
  });

  const loader = new ESPLoader({
    transport,
    baudrate,
    romBaudrate: 115200,
    terminal,
  });

  try {
    const chipName = await loader.main();
    opts.onProgress?.({
      phase: 'write',
      written: 0,
      total: image.length,
      message: `Flashing ${chipName} (${Math.round(image.length / 1024)} KB)…`,
    });

    await loader.writeFlash({
      fileArray: [{ data: image, address: 0x0 }],
      flashMode: 'keep',
      flashFreq: 'keep',
      flashSize: 'detect',
      eraseAll: false,
      compress: true,
      reportProgress: (_fileIndex, written, total) => {
        const pct = total > 0 ? Math.round((written / total) * 100) : 0;
        opts.onProgress?.({
          phase: 'write',
          written,
          total,
          message: `Writing ${chipName}… ${pct}%`,
        });
      },
    });

    await loader.after('hard_reset');
    opts.onProgress?.({
      phase: 'done',
      written: image.length,
      total: image.length,
      message: `Done! ${chipName} flashed and reset.`,
    });
  } finally {
    await transport.disconnect().catch(() => {});
  }
}
