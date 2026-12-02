/**
 * FakeSerial self-check — issue 016, RED-phase harness verification.
 *
 * `webserial.test.ts` is red because `./webserial.js` does not exist yet.
 * This file deliberately does NOT import it: instead it drives `./fake-serial.js`
 * with bare Web Streams (Node's real ReadableStream/WritableStream), proving
 * NOW that the fake's plumbing — chunk delivery, the close-while-locked
 * Chromium mirror, the disconnect event followed by stream teardown, the
 * one-shot picker rejection — behaves as documented. A red webserial suite
 * therefore means "adapter missing", never "harness broken" (red-for-the-
 * right-reason discipline), and any future edit to the fake has a guard.
 */

import { describe, it, expect } from 'vitest';
import { FakeSerial, FakeSerialPort } from './fake-serial.js';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const dec = (b: Uint8Array): string => new TextDecoder().decode(b);

describe('FakeSerial — harness self-check (no webserial.js import by design)', () => {
  it('requestPort records options, hands out its port, and rejects one-shot on demand', async () => {
    const serial = new FakeSerial();
    serial.rejectNextRequestPort = new Error('NotFoundError: user closed the picker');
    await expect(serial.requestPort({ filters: [{ usbVendorId: 0x2341 }] })).rejects.toThrow(
      'NotFoundError',
    );
    expect(serial.requestPortCalls).toBe(1);

    const port = await serial.requestPort();
    expect(port).toBe(serial.port);
    expect(serial.requestPortCalls).toBe(2);
    expect(serial.lastRequestOptions).toBeUndefined();
  });

  it('records open baud rates and accepts writes through a real WritableStream', async () => {
    const port = new FakeSerialPort();
    await port.open({ baudRate: 115200 });
    expect(port.openCalls).toBe(1);
    expect(port.lastBaudRate).toBe(115200);

    const writer = port.writable.getWriter();
    await writer.write(enc('v\r'));
    writer.releaseLock();
    expect(port.written.map(dec)).toEqual(['v\r']);
  });

  it('rejects writes while writeError is set', async () => {
    const port = new FakeSerialPort();
    port.writeError = new Error('simulated OS write failure');
    const writer = port.writable.getWriter();
    await expect(writer.write(enc('v\r'))).rejects.toThrow('simulated OS write failure');
    writer.releaseLock();
  });

  it('delivers enqueued chunks in order and records source cancels', async () => {
    const port = new FakeSerialPort();
    const reader = port.readable.getReader();
    port.enqueue(enc('a'));
    port.enqueue(enc('b'));
    expect(dec((await reader.read()).value!)).toBe('a');
    expect(dec((await reader.read()).value!)).toBe('b');

    await reader.cancel('transport done');
    expect(port.readableCancelReasons).toEqual(['transport done']);
    reader.releaseLock();
    await port.close(); // unlocked now: close resolves
    expect(port.closeCalls).toBe(1);
  });

  it('rejects close() while a stream is locked — the Chromium mirror', async () => {
    const port = new FakeSerialPort();
    const reader = port.readable.getReader();
    await expect(port.close()).rejects.toThrow(/locked/);
    await reader.cancel();
    reader.releaseLock();
    await port.close(); // resolves once the host has released the stream
  });

  it('simulateDisconnect fires listeners once, then the readable drains and ends', async () => {
    const port = new FakeSerialPort();
    let fires = 0;
    port.addEventListener('disconnect', () => {
      fires += 1;
    });
    const reader = port.readable.getReader();

    port.enqueue(enc('OK\r\n'));
    port.simulateDisconnect();
    expect(fires).toBe(1);
    expect(dec((await reader.read()).value!)).toBe('OK\r\n'); // buffered byte still drains
    expect((await reader.read()).done).toBe(true);

    port.simulateDisconnect(); // one unplug, one event
    expect(fires).toBe(1);
  });
});
