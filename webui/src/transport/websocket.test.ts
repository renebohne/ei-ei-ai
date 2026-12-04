import { describe, expect, it, vi } from 'vitest';
import {
  WebSocketTransport,
  normalizeWebSocketUrl,
  type WebSocketLike,
} from './websocket.js';

class FakeWebSocket implements WebSocketLike {
  binaryType = 'blob';
  readyState = 0;
  onopen: ((ev: unknown) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  readonly sent: Uint8Array[] = [];

  send(data: string | Uint8Array): void {
    this.sent.push(
      typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data),
    );
  }
  close(): void {
    this.readyState = 3;
    this.onclose?.({});
  }
  simulateOpen(): void {
    this.readyState = 1;
    this.onopen?.({});
  }
  simulateMessage(text: string): void {
    this.onmessage?.({ data: text });
  }
  simulateDrop(): void {
    this.readyState = 3;
    this.onclose?.({});
  }
}

describe('WebSocketTransport', () => {
  it('normalizes hostnames, IPs, and explicit ws:// URLs', () => {
    expect(normalizeWebSocketUrl('192.168.1.42')).toBe('ws://192.168.1.42:81/');
    expect(normalizeWebSocketUrl('eieiai.local')).toBe('ws://eieiai.local:81/');
    expect(normalizeWebSocketUrl('ws://192.168.4.1:81/')).toBe('ws://192.168.4.1:81/');
    expect(() => normalizeWebSocketUrl('   ')).toThrow();
  });

  it('streams writes, reads, and fires onDisconnect on drop (not on close)', async () => {
    let ws!: FakeWebSocket;
    const t = new WebSocketTransport('192.168.1.42', () => {
      ws = new FakeWebSocket();
      queueMicrotask(() => ws.simulateOpen());
      return ws;
    });
    const onDisc = vi.fn();
    t.onDisconnect(onDisc);

    await t.open({ baud: 115200 });
    await t.write(new TextEncoder().encode('v\r'));
    expect(new TextDecoder().decode(ws.sent[0])).toBe('v\r');

    const received: string[] = [];
    const reader = (async () => {
      for await (const chunk of t.read()) {
        received.push(new TextDecoder().decode(chunk));
      }
    })();

    ws.simulateMessage('EBBv13_and_above eieiai-0.1.0\r\n');
    ws.simulateDrop();
    await reader;

    expect(received).toEqual(['EBBv13_and_above eieiai-0.1.0\r\n']);
    expect(onDisc).toHaveBeenCalledTimes(1);
  });
});
