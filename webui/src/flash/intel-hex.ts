/**
 * Pure Intel HEX parser and flash page slicer (no DOM, no I/O).
 * Supports record types 00 (Data), 01 (EOF), 02 (Extended Segment Address),
 * 04 (Extended Linear Address), and 05 (Start Linear Address).
 */

export interface FlashPage {
  /** Byte address in flash (aligned to pageSize). */
  address: number;
  /** Exactly `pageSize` bytes (unused bytes padded with 0xFF). */
  data: Uint8Array;
}

export function parseIntelHex(hexText: string): Uint8Array {
  const lines = hexText.split(/\r?\n/);
  const chunks: { addr: number; bytes: Uint8Array }[] = [];
  let upperBase = 0;
  let maxEnd = 0;
  let sawEof = false;

  for (let lineNo = 0; lineNo < lines.length; lineNo++) {
    const raw = lines[lineNo]!.trim();
    if (raw.length === 0) continue;
    if (!raw.startsWith(':')) {
      throw new Error(`Intel HEX line ${lineNo + 1}: expected ':'`);
    }
    const hex = raw.slice(1);
    if (hex.length < 10 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
      throw new Error(`Intel HEX line ${lineNo + 1}: malformed hex record`);
    }

    const byteCount = parseInt(hex.slice(0, 2), 16);
    if (hex.length !== (byteCount + 5) * 2) {
      throw new Error(`Intel HEX line ${lineNo + 1}: length mismatch`);
    }

    let sum = 0;
    const record = new Uint8Array(byteCount + 5);
    for (let i = 0; i < record.length; i++) {
      const b = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
      record[i] = b;
      sum = (sum + b) & 0xff;
    }
    if (sum !== 0) {
      throw new Error(`Intel HEX line ${lineNo + 1}: checksum mismatch`);
    }

    const addr16 = (record[1]! << 8) | record[2]!;
    const type = record[3]!;
    const payload = record.subarray(4, 4 + byteCount);

    if (type === 0x00) {
      const absAddr = upperBase + addr16;
      if (payload.length > 0) {
        chunks.push({ addr: absAddr, bytes: new Uint8Array(payload) });
        if (absAddr + payload.length > maxEnd) {
          maxEnd = absAddr + payload.length;
        }
      }
    } else if (type === 0x01) {
      sawEof = true;
      break;
    } else if (type === 0x02) {
      if (byteCount !== 2) throw new Error(`Intel HEX line ${lineNo + 1}: invalid type 02`);
      upperBase = ((payload[0]! << 8) | payload[1]!) << 4;
    } else if (type === 0x04) {
      if (byteCount !== 2) throw new Error(`Intel HEX line ${lineNo + 1}: invalid type 04`);
      upperBase = ((payload[0]! << 8) | payload[1]!) * 65536;
    } else if (type === 0x05 || type === 0x03) {
      // Start address records — ignored for raw flash binary image.
    } else {
      throw new Error(`Intel HEX line ${lineNo + 1}: unsupported record type 0x${type.toString(16)}`);
    }
  }

  if (!sawEof) {
    throw new Error('Intel HEX: missing EOF (:00000001FF) record');
  }

  const image = new Uint8Array(maxEnd);
  image.fill(0xff);
  for (const chunk of chunks) {
    image.set(chunk.bytes, chunk.addr);
  }
  return image;
}

export function sliceIntoPages(image: Uint8Array, pageSize: number): FlashPage[] {
  if (pageSize <= 0) throw new Error('pageSize must be > 0');
  const pages: FlashPage[] = [];
  for (let addr = 0; addr < image.length; addr += pageSize) {
    const page = new Uint8Array(pageSize);
    page.fill(0xff);
    const slice = image.subarray(addr, Math.min(addr + pageSize, image.length));
    page.set(slice, 0);
    // Skip blank (all-0xFF) pages.
    let allBlank = true;
    for (let i = 0; i < pageSize; i++) {
      if (page[i] !== 0xff) {
        allBlank = false;
        break;
      }
    }
    if (!allBlank) {
      pages.push({ address: addr, data: page });
    }
  }
  return pages;
}
