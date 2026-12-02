/**
 * Pure AVR bootloader flashers (STK500v1 for ATmega328P / Uno,
 * STK500v2 for ATmega2560 / MegaPi) over any Transport.
 */

import { sliceIntoPages, type FlashPage } from './intel-hex.js';

export interface FlashTransport {
  write(data: Uint8Array): Promise<void>;
  read(): AsyncIterable<Uint8Array>;
  setSignals?(signals: {
    dataTerminalReady?: boolean;
    requestToSend?: boolean;
  }): Promise<void>;
}

export interface FlashProgress {
  phase: 'reset' | 'sync' | 'write' | 'verify' | 'done';
  current: number;
  total: number;
  message: string;
}

export interface FlashOptions {
  /** Skip DTR/RTS reset pulse (useful for tests). */
  skipReset?: boolean;
  /** Verify written pages via READ_PAGE / CMD_READ_FLASH_ISP (default true). */
  verify?: boolean;
  /** Progress callback. */
  onProgress?: (progress: FlashProgress) => void;
  /** Per-command timeout in ms (default 1000). */
  timeoutMs?: number;
}

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

class ByteReader {
  private readonly buf: number[] = [];
  private waiter: (() => void) | null = null;
  private ended = false;

  constructor(iterable: AsyncIterable<Uint8Array>) {
    void (async () => {
      try {
        for await (const chunk of iterable) {
          for (let i = 0; i < chunk.length; i++) {
            this.buf.push(chunk[i]!);
          }
          if (this.waiter) {
            const w = this.waiter;
            this.waiter = null;
            w();
          }
        }
      } catch {
        // Stream ended
      } finally {
        this.ended = true;
        if (this.waiter) {
          const w = this.waiter;
          this.waiter = null;
          w();
        }
      }
    })();
  }

  drain(): void {
    this.buf.length = 0;
  }

  async readExact(count: number, timeoutMs: number): Promise<Uint8Array> {
    const deadline = Date.now() + timeoutMs;
    while (this.buf.length < count) {
      if (this.ended) {
        throw new Error('Serial stream closed while waiting for bootloader response');
      }
      const rem = deadline - Date.now();
      if (rem <= 0) {
        throw new Error(
          `Bootloader response timeout (expected ${count} bytes, got ${this.buf.length})`,
        );
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          if (this.waiter === wake) this.waiter = null;
          resolve();
        }, rem);
        const wake = () => {
          clearTimeout(timer);
          resolve();
        };
        this.waiter = wake;
      });
    }
    return new Uint8Array(this.buf.splice(0, count));
  }
}

async function pulseAvrReset(transport: FlashTransport, skipReset?: boolean): Promise<void> {
  if (skipReset || !transport.setSignals) return;
  await transport.setSignals({ dataTerminalReady: false, requestToSend: false });
  await delay(100);
  await transport.setSignals({ dataTerminalReady: true, requestToSend: true });
  await delay(50);
}

// ── STK500v1 (Uno / ATmega328P / Optiboot) ──────────────────────────────────

const V1_OK = 0x10;
const V1_INSYNC = 0x14;
const V1_CRC_EOP = 0x20;

export async function flashStk500v1(
  transport: FlashTransport,
  image: Uint8Array,
  opts: FlashOptions = {},
): Promise<void> {
  const timeoutMs = opts.timeoutMs ?? 1000;
  const verify = opts.verify ?? true;
  const pages: FlashPage[] = sliceIntoPages(image, 128);
  const reader = new ByteReader(transport.read());

  opts.onProgress?.({
    phase: 'reset',
    current: 0,
    total: pages.length,
    message: 'Resetting Uno into Optiboot bootloader…',
  });
  await pulseAvrReset(transport, opts.skipReset);
  reader.drain();

  opts.onProgress?.({
    phase: 'sync',
    current: 0,
    total: pages.length,
    message: 'Syncing with STK500v1 bootloader…',
  });

  let synced = false;
  for (let attempt = 0; attempt < 12; attempt++) {
    reader.drain();
    await transport.write(new Uint8Array([0x30, V1_CRC_EOP]));
    try {
      const resp = await reader.readExact(2, 200);
      if (resp[0] === V1_INSYNC && resp[1] === V1_OK) {
        synced = true;
        break;
      }
    } catch {
      await delay(50);
    }
  }
  if (!synced) {
    throw new Error('Failed to sync with STK500v1 bootloader (is Uno connected at 115200 baud?)');
  }

  async function expectAck(cmdLabel: string): Promise<void> {
    const resp = await reader.readExact(2, timeoutMs);
    if (resp[0] !== V1_INSYNC || resp[1] !== V1_OK) {
      throw new Error(`STK500v1 ${cmdLabel} failed: 0x${resp[0]!.toString(16)} 0x${resp[1]!.toString(16)}`);
    }
  }

  await transport.write(new Uint8Array([0x50, V1_CRC_EOP]));
  await expectAck('ENTER_PROGMODE');

  for (let i = 0; i < pages.length; i++) {
    const p = pages[i]!;
    const wordAddr = p.address >> 1;
    await transport.write(
      new Uint8Array([0x55, wordAddr & 0xff, (wordAddr >> 8) & 0xff, V1_CRC_EOP]),
    );
    await expectAck('LOAD_ADDRESS');

    const cmd = new Uint8Array(5 + p.data.length);
    cmd[0] = 0x64;
    cmd[1] = (p.data.length >> 8) & 0xff;
    cmd[2] = p.data.length & 0xff;
    cmd[3] = 0x46; // 'F' = flash
    cmd.set(p.data, 4);
    cmd[4 + p.data.length] = V1_CRC_EOP;
    await transport.write(cmd);
    await expectAck('PROG_PAGE');

    opts.onProgress?.({
      phase: 'write',
      current: i + 1,
      total: pages.length,
      message: `Writing flash page ${i + 1}/${pages.length}…`,
    });
  }

  if (verify) {
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i]!;
      const wordAddr = p.address >> 1;
      await transport.write(
        new Uint8Array([0x55, wordAddr & 0xff, (wordAddr >> 8) & 0xff, V1_CRC_EOP]),
      );
      await expectAck('LOAD_ADDRESS (verify)');

      await transport.write(
        new Uint8Array([
          0x74,
          (p.data.length >> 8) & 0xff,
          p.data.length & 0xff,
          0x46,
          V1_CRC_EOP,
        ]),
      );
      const resp = await reader.readExact(2 + p.data.length, timeoutMs);
      if (resp[0] !== V1_INSYNC || resp[resp.length - 1] !== V1_OK) {
        throw new Error(`STK500v1 READ_PAGE framing error at page ${i}`);
      }
      for (let b = 0; b < p.data.length; b++) {
        if (resp[1 + b] !== p.data[b]) {
          throw new Error(
            `Flash verify mismatch at byte 0x${(p.address + b).toString(16)}`,
          );
        }
      }
      opts.onProgress?.({
        phase: 'verify',
        current: i + 1,
        total: pages.length,
        message: `Verifying flash page ${i + 1}/${pages.length}…`,
      });
    }
  }

  await transport.write(new Uint8Array([0x51, V1_CRC_EOP]));
  await expectAck('LEAVE_PROGMODE');
  opts.onProgress?.({
    phase: 'done',
    current: pages.length,
    total: pages.length,
    message: `Flashed ${image.length} bytes (${pages.length} pages) successfully.`,
  });
}

// ── STK500v2 (MegaPi / ATmega2560 / wiring) ─────────────────────────────────

export async function flashStk500v2(
  transport: FlashTransport,
  image: Uint8Array,
  opts: FlashOptions = {},
): Promise<void> {
  const timeoutMs = opts.timeoutMs ?? 1500;
  const verify = opts.verify ?? true;
  const pages: FlashPage[] = sliceIntoPages(image, 256);
  const reader = new ByteReader(transport.read());
  let seq = 1;

  function buildFrame(body: Uint8Array): { seqUsed: number; frame: Uint8Array } {
    const s = seq;
    seq = (seq + 1) & 0xff;
    const frame = new Uint8Array(6 + body.length);
    frame[0] = 0x1b;
    frame[1] = s;
    frame[2] = (body.length >> 8) & 0xff;
    frame[3] = body.length & 0xff;
    frame[4] = 0x0e;
    frame.set(body, 5);
    let cksum = 0;
    for (let i = 0; i < 5 + body.length; i++) cksum ^= frame[i]!;
    frame[5 + body.length] = cksum;
    return { seqUsed: s, frame };
  }

  async function transact(body: Uint8Array, customTimeout = timeoutMs): Promise<Uint8Array> {
    const { seqUsed, frame } = buildFrame(body);
    await transport.write(frame);
    const hdr = await reader.readExact(5, customTimeout);
    if (hdr[0] !== 0x1b || hdr[1] !== seqUsed || hdr[4] !== 0x0e) {
      throw new Error(`STK500v2 bad response header: ${Array.from(hdr).join(',')}`);
    }
    const len = (hdr[2]! << 8) | hdr[3]!;
    const rest = await reader.readExact(len + 1, customTimeout);
    let cksum = 0;
    for (let i = 0; i < 5; i++) cksum ^= hdr[i]!;
    for (let i = 0; i < len; i++) cksum ^= rest[i]!;
    if (cksum !== rest[len]) {
      throw new Error('STK500v2 response checksum mismatch');
    }
    return rest.subarray(0, len);
  }

  opts.onProgress?.({
    phase: 'reset',
    current: 0,
    total: pages.length,
    message: 'Resetting MegaPi into STK500v2 bootloader…',
  });
  await pulseAvrReset(transport, opts.skipReset);
  if (!opts.skipReset) await delay(100);
  reader.drain();

  opts.onProgress?.({
    phase: 'sync',
    current: 0,
    total: pages.length,
    message: 'Syncing with STK500v2 bootloader…',
  });

  let signedOn = false;
  for (let attempt = 0; attempt < 8; attempt++) {
    reader.drain();
    try {
      const resp = await transact(new Uint8Array([0x01]), 300);
      if (resp[0] === 0x01 && resp[1] === 0x00) {
        signedOn = true;
        break;
      }
    } catch {
      await delay(60);
    }
  }
  if (!signedOn) {
    throw new Error('Failed to sign on to STK500v2 bootloader (MegaPi)');
  }

  const enterResp = await transact(
    new Uint8Array([0x10, 0xc8, 0x64, 0x19, 0x20, 0x00, 0x53, 0x03, 0xac, 0x53, 0x00, 0x00]),
  );
  if (enterResp[0] !== 0x10 || enterResp[1] !== 0x00) {
    throw new Error(`STK500v2 ENTER_PROGMODE failed (status 0x${enterResp[1]?.toString(16)})`);
  }

  async function loadAddress(byteAddr: number): Promise<void> {
    const wordAddr = byteAddr >>> 1;
    // Bit 31 (0x80) selects extended addressing (>64KW) on ATmega2560.
    const b3 = ((wordAddr >>> 24) & 0xff) | 0x80;
    const b2 = (wordAddr >>> 16) & 0xff;
    const b1 = (wordAddr >>> 8) & 0xff;
    const b0 = wordAddr & 0xff;
    const r = await transact(new Uint8Array([0x06, b3, b2, b1, b0]));
    if (r[0] !== 0x06 || r[1] !== 0x00) {
      throw new Error('STK500v2 CMD_LOAD_ADDRESS failed');
    }
  }

  for (let i = 0; i < pages.length; i++) {
    const p = pages[i]!;
    await loadAddress(p.address);
    const body = new Uint8Array(10 + p.data.length);
    body[0] = 0x13; // CMD_PROGRAM_FLASH_ISP
    body[1] = (p.data.length >> 8) & 0xff;
    body[2] = p.data.length & 0xff;
    body[3] = 0xc1; // mode: paged + timed
    body[4] = 0x0a; // delay ms
    body[5] = 0x40; // cmd1 (Load Page)
    body[6] = 0x4c; // cmd2 (Write Page)
    body[7] = 0x00; // cmd3
    body[8] = 0xff; // poll1
    body[9] = 0xff; // poll2
    body.set(p.data, 10);
    const r = await transact(body);
    if (r[0] !== 0x13 || r[1] !== 0x00) {
      throw new Error(`STK500v2 CMD_PROGRAM_FLASH_ISP failed at page ${i}`);
    }
    opts.onProgress?.({
      phase: 'write',
      current: i + 1,
      total: pages.length,
      message: `Writing flash page ${i + 1}/${pages.length}…`,
    });
  }

  if (verify) {
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i]!;
      await loadAddress(p.address);
      const r = await transact(
        new Uint8Array([0x14, (p.data.length >> 8) & 0xff, p.data.length & 0xff, 0x20]),
      );
      if (r[0] !== 0x14 || r[1] !== 0x00 || r.length < 2 + p.data.length) {
        throw new Error(`STK500v2 CMD_READ_FLASH_ISP failed at page ${i}`);
      }
      for (let b = 0; b < p.data.length; b++) {
        if (r[2 + b] !== p.data[b]) {
          throw new Error(
            `Flash verify mismatch at byte 0x${(p.address + b).toString(16)}`,
          );
        }
      }
      opts.onProgress?.({
        phase: 'verify',
        current: i + 1,
        total: pages.length,
        message: `Verifying flash page ${i + 1}/${pages.length}…`,
      });
    }
  }

  await transact(new Uint8Array([0x11, 0x01, 0x01]));
  opts.onProgress?.({
    phase: 'done',
    current: pages.length,
    total: pages.length,
    message: `Flashed ${image.length} bytes (${pages.length} pages) successfully.`,
  });
}
