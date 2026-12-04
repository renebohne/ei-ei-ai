import { describe, expect, it } from 'vitest';
import {
  flashStk500v1,
  flashStk500v2,
  type FlashTransport,
} from './avr-programmer.js';
import { FLASH_TARGETS, findFlashTarget } from './flash-targets.js';
import { parseIntelHex, sliceIntoPages } from './intel-hex.js';

function makeIntelHexRecord(type: number, addr: number, data: number[]): string {
  const bytes = [data.length, (addr >> 8) & 0xff, addr & 0xff, type, ...data];
  const sum = bytes.reduce((a, b) => (a + b) & 0xff, 0);
  const cksum = (-sum) & 0xff;
  return (
    ':' +
    [...bytes, cksum].map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join('')
  );
}

class FakeBootloaderTransport implements FlashTransport {
  private readonly queue: Uint8Array[] = [];
  private waiter: (() => void) | null = null;
  private closed = false;

  constructor(private readonly onWrite: (bytes: Uint8Array) => Uint8Array | null) {}

  pushResponse(resp: Uint8Array): void {
    this.queue.push(resp);
    if (this.waiter) {
      const w = this.waiter;
      this.waiter = null;
      w();
    }
  }

  async write(data: Uint8Array): Promise<void> {
    const reply = this.onWrite(data);
    if (reply && reply.length > 0) this.pushResponse(reply);
  }

  async *read(): AsyncIterable<Uint8Array> {
    while (!this.closed) {
      if (this.queue.length > 0) {
        yield this.queue.shift()!;
      } else {
        await new Promise<void>((r) => {
          this.waiter = r;
        });
      }
    }
  }

  close(): void {
    this.closed = true;
    this.waiter?.();
  }
}

describe('intel-hex parser & slicer', () => {
  it('parses data, extended linear address, and EOF records', () => {
    const hex = [
      makeIntelHexRecord(0x00, 0x0000, [0x12, 0x34, 0x56]),
      makeIntelHexRecord(0x04, 0x0000, [0x00, 0x01]), // +0x10000
      makeIntelHexRecord(0x00, 0x0002, [0xab, 0xcd]),
      ':00000001FF',
    ].join('\n');
    const img = parseIntelHex(hex);
    expect(img.length).toBe(0x10004);
    expect(img[0]).toBe(0x12);
    expect(img[1]).toBe(0x34);
    expect(img[2]).toBe(0x56);
    expect(img[3]).toBe(0xff);
    expect(img[0x10002]).toBe(0xab);
    expect(img[0x10003]).toBe(0xcd);
  });

  it('rejects bad checksums and missing EOF', () => {
    expect(() => parseIntelHex(':010000000100\n:00000001FF')).toThrow(/checksum/);
    expect(() => parseIntelHex(makeIntelHexRecord(0x00, 0, [1]))).toThrow(/EOF/);
  });

  it('slices into aligned pages and skips all-0xFF pages', () => {
    const img = new Uint8Array(512);
    img.fill(0xff);
    img[0] = 0xaa;
    img[300] = 0xbb;
    const pages = sliceIntoPages(img, 128);
    expect(pages.map((p) => p.address)).toEqual([0, 256]);
  });
});

describe('STK500v1 & STK500v2 flashers', () => {
  it('flashes and verifies a 128-byte page via STK500v1', async () => {
    const flash = new Uint8Array(256).fill(0xff);
    let curWordAddr = 0;

    const transport = new FakeBootloaderTransport((bytes) => {
      const cmd = bytes[0];
      if (cmd === 0x30 || cmd === 0x50 || cmd === 0x51) {
        return new Uint8Array([0x14, 0x10]);
      }
      if (cmd === 0x55) {
        curWordAddr = bytes[1]! | (bytes[2]! << 8);
        return new Uint8Array([0x14, 0x10]);
      }
      if (cmd === 0x64) {
        const len = (bytes[1]! << 8) | bytes[2]!;
        flash.set(bytes.subarray(4, 4 + len), curWordAddr * 2);
        return new Uint8Array([0x14, 0x10]);
      }
      if (cmd === 0x74) {
        const len = (bytes[1]! << 8) | bytes[2]!;
        const out = new Uint8Array(2 + len);
        out[0] = 0x14;
        out.set(flash.subarray(curWordAddr * 2, curWordAddr * 2 + len), 1);
        out[1 + len] = 0x10;
        return out;
      }
      return null;
    });

    const image = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
    await flashStk500v1(transport, image, { skipReset: true, verify: true });
    transport.close();

    expect(Array.from(flash.subarray(0, 4))).toEqual([0xde, 0xad, 0xbe, 0xef]);
  });

  it('flashes and verifies a 256-byte page via STK500v2', async () => {
    const flash = new Uint8Array(512).fill(0xff);
    let curByteAddr = 0;

    function wrap(seq: number, body: Uint8Array): Uint8Array {
      const out = new Uint8Array(6 + body.length);
      out[0] = 0x1b;
      out[1] = seq;
      out[2] = (body.length >> 8) & 0xff;
      out[3] = body.length & 0xff;
      out[4] = 0x0e;
      out.set(body, 5);
      let c = 0;
      for (let i = 0; i < 5 + body.length; i++) c ^= out[i]!;
      out[5 + body.length] = c;
      return out;
    }

    const transport = new FakeBootloaderTransport((frame) => {
      const seq = frame[1]!;
      const body = frame.subarray(5, frame.length - 1);
      const cmd = body[0]!;
      if (cmd === 0x01) return wrap(seq, new Uint8Array([0x01, 0x00]));
      if (cmd === 0x10 || cmd === 0x11) return wrap(seq, new Uint8Array([cmd, 0x00]));
      if (cmd === 0x06) {
        const wordAddr =
          ((body[1]! & 0x7f) << 24) | (body[2]! << 16) | (body[3]! << 8) | body[4]!;
        curByteAddr = wordAddr * 2;
        return wrap(seq, new Uint8Array([0x06, 0x00]));
      }
      if (cmd === 0x13) {
        const len = (body[1]! << 8) | body[2]!;
        flash.set(body.subarray(10, 10 + len), curByteAddr);
        return wrap(seq, new Uint8Array([0x13, 0x00]));
      }
      if (cmd === 0x14) {
        const len = (body[1]! << 8) | body[2]!;
        const resp = new Uint8Array(2 + len);
        resp[0] = 0x14;
        resp[1] = 0x00;
        resp.set(flash.subarray(curByteAddr, curByteAddr + len), 2);
        return wrap(seq, resp);
      }
      return null;
    });

    const image = new Uint8Array([0xca, 0xfe, 0xba, 0xbe]);
    await flashStk500v2(transport, image, { skipReset: true, verify: true });
    transport.close();

    expect(Array.from(flash.subarray(0, 4))).toEqual([0xca, 0xfe, 0xba, 0xbe]);
  });

  it('exposes all 7 firmware targets for the WebFlasher', () => {
    expect(FLASH_TARGETS.map((t) => t.id)).toEqual([
      'uno',
      'megapi',
      'esp32-d1-r32',
      'mks-dlc32',
      'mks-tinybee',
      'esp32s3',
      'skr-pico',
    ]);
    expect(findFlashTarget('mks-dlc32').protocol).toBe('esptool');
    expect(findFlashTarget('mks-tinybee').protocol).toBe('esptool');
    expect(findFlashTarget('esp32-d1-r32').protocol).toBe('esptool');
    expect(findFlashTarget('skr-pico').protocol).toBe('uf2');
  });
});
