import type { OpenOptions, Transport } from './types.js';

export interface WebSocketLike {
  binaryType: string;
  readonly readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  send(data: string | Uint8Array): void;
  close(): void;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

export function normalizeWebSocketUrl(hostOrUrl: string, defaultPort = 81): string {
  const trimmed = hostOrUrl.trim();
  if (!trimmed) {
    throw new Error('WebSocket host or IP address is required.');
  }
  if (/^wss?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  const hasPort = /:\d+$/.test(trimmed);
  return `ws://${trimmed}${hasPort ? '' : `:${defaultPort}`}/`;
}

export class WebSocketTransport implements Transport {
  private readonly url: string;
  private readonly factory: WebSocketFactory;

  private ws: WebSocketLike | null = null;
  private state: 'idle' | 'opening' | 'open' | 'closed' | 'disconnected' = 'idle';
  private readonly queue: Uint8Array[] = [];
  private ended = false;
  private wakeup: (() => void) | null = null;
  private disconnectCb: (() => void) | null = null;

  constructor(
    hostOrUrl: string,
    factory: WebSocketFactory = (u) => new WebSocket(u) as unknown as WebSocketLike,
  ) {
    this.url = normalizeWebSocketUrl(hostOrUrl);
    this.factory = factory;
  }

  async open(_options: OpenOptions): Promise<void> {
    if (this.state === 'opening' || this.state === 'open') {
      throw new Error('WebSocketTransport: open() while already open');
    }
    this.state = 'opening';
    this.queue.length = 0;
    this.ended = false;

    const ws = this.factory(this.url);
    ws.binaryType = 'arraybuffer';

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      ws.onopen = () => {
        if (settled) return;
        settled = true;
        this.ws = ws;
        this.state = 'open';
        resolve();
      };
      ws.onerror = () => {
        if (settled) return;
        settled = true;
        this.state = 'idle';
        reject(new Error(`Failed to connect to ${this.url}`));
      };
      ws.onclose = () => {
        if (!settled) {
          settled = true;
          this.state = 'idle';
          reject(new Error(`Connection closed while opening ${this.url}`));
          return;
        }
        if (this.state === 'open') {
          this.state = 'disconnected';
          this.endStream();
          this.disconnectCb?.();
        }
      };
      ws.onmessage = (ev) => {
        const chunk = toBytes(ev.data);
        if (chunk.length > 0) {
          this.queue.push(chunk);
          this.wakeup?.();
          this.wakeup = null;
        }
      };
    });
  }

  async close(): Promise<void> {
    if (this.state === 'closed' || this.state === 'idle') {
      this.state = 'closed';
      this.endStream();
      return;
    }
    this.state = 'closed';
    this.endStream();
    try {
      this.ws?.close();
    } catch {
      // ignore close errors
    }
    this.ws = null;
  }

  async write(data: Uint8Array): Promise<void> {
    if (this.state !== 'open' || !this.ws) {
      throw new Error('WebSocketTransport: write() while not open');
    }
    this.ws.send(data);
  }

  async *read(): AsyncIterable<Uint8Array> {
    while (true) {
      while (this.queue.length > 0) {
        yield this.queue.shift()!;
      }
      if (this.ended) return;
      await new Promise<void>((resolve) => {
        this.wakeup = resolve;
      });
    }
  }

  onDisconnect(cb: () => void): void {
    this.disconnectCb = cb;
  }

  private endStream(): void {
    this.ended = true;
    this.wakeup?.();
    this.wakeup = null;
  }
}

function toBytes(data: unknown): Uint8Array {
  if (typeof data === 'string') {
    return new TextEncoder().encode(data);
  }
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return new Uint8Array(0);
}
