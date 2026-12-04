import './ui/app.css';
import { EbbClient } from './ebb/client.js';
import { GrblClient } from './gcode/grbl-client.js';
import { detectDevice, detectGrblDevice } from './profiles/detect.js';
import { PROFILES } from './profiles/profiles.js';
import type { ProfileId } from './profiles/profiles.js';
import { createPersistentStores } from './persist/persistent-stores.js';
import { ResponseFramer } from './transport/framing.js';
import type { FramingProfile } from './transport/framing.js';
import { WebSerialTransport } from './transport/webserial.js';
import type { SerialLike } from './transport/webserial.js';
import { WebSocketTransport } from './transport/websocket.js';
import { createShell, type MachineSession } from './ui/shell.js';
import { registerServiceWorker } from './ui/pwa.js';

const root = document.querySelector<HTMLElement>('#app');
if (!root) {
  throw new Error('index.html must define the #app mount root');
}

const FRAMING_PROFILE: Record<ProfileId, FramingProfile> = {
  ebb3: 'ebb',
  'eggduino-legacy': 'legacy',
  eieiai: 'eieiai',
};

const serial = (navigator as Navigator & { serial?: SerialLike }).serial;

const connect = async (): Promise<MachineSession> => {
  // Reuse the single user-granted SerialPort across multi-baud probes (9600 EBB -> 115200 Grbl)
  // so Chrome never sees a second requestPort() call after the click user gesture has expired.
  let grantedPort: ReturnType<SerialLike['requestPort']> | null = null;
  const sessionSerial: SerialLike | undefined = serial
    ? {
        requestPort: (opts) => {
          if (!grantedPort) {
            grantedPort = serial.requestPort(opts);
          }
          return grantedPort;
        },
      }
    : undefined;
  const transport = new WebSerialTransport({ serial: sessionSerial });
  try {
    let result = await detectDevice(transport);
    let grblClient: GrblClient | undefined;
    if (result.fallback) {
      await transport.close().catch(() => {});
      const fastEbbResult = await detectDevice(transport, { baud: 115200 });
      if (!fastEbbResult.fallback) {
        result = fastEbbResult;
      } else {
        await transport.close().catch(() => {});
        const grblResult = await detectGrblDevice(transport, 115200);
        if (grblResult) {
          result = grblResult;
          grblClient = new GrblClient(transport);
        } else {
          await transport.close().catch(() => {});
          await transport.open({ baud: result.baud });
        }
      }
    }
    const makeEbbClient = () =>
      new EbbClient({
        transport,
        profile: PROFILES[result.profileId],
        framing: new ResponseFramer({
          profile: FRAMING_PROFILE[result.profileId],
          idleMs: 50,
        }),
      });
    let client = makeEbbClient();
    if (result.profileId === 'eieiai' && result.baud !== 115200) {
      try {
        const hello = await client.sendJson({ cmd: 'hello' });
        if (
          hello.ok &&
          hello.cmd === 'hello' &&
          hello.capabilities.includes('baud-115200') &&
          hello.capabilities.includes('job-storage')
        ) {
          const baudRes = await client.sendJson({ cmd: 'baud', rate: 115200 });
          if (baudRes.ok) {
            await new Promise((r) => setTimeout(r, 25));
            await client.stop().catch(() => {});
            await transport.close().catch(() => {});
            await transport.open({ baud: 115200 });
            const fastClient = makeEbbClient();
            try {
              const fastHello = await fastClient.sendJson({ cmd: 'hello' });
              if (fastHello.ok) {
                return {
                  result: { ...result, baud: 115200 },
                  client: fastClient,
                  grblClient,
                  transport,
                  connectionKind: 'usb',
                };
              }
            } catch {
              // Fall back to 9600 if driver reset the controller on reopen.
            }
            await fastClient.stop().catch(() => {});
            await transport.close().catch(() => {});
            result = await detectDevice(transport, { baud: 9600 });
            client = makeEbbClient();
          }
        }
      } catch {
        // Keep 9600 session if hello/baud upgrade is unsupported.
      }
    }
    return { result, client, grblClient, transport, connectionKind: 'usb' };
  } catch (err) {
    await transport.close().catch(() => {});
    throw err;
  }
};

const connectWifi = async (host: string): Promise<MachineSession> => {
  const transport = new WebSocketTransport(host);
  try {
    const result = await detectDevice(transport);
    const framing = new ResponseFramer({
      profile: FRAMING_PROFILE[result.profileId],
      idleMs: 50,
    });
    const client = new EbbClient({
      transport,
      profile: PROFILES[result.profileId],
      framing,
    });
    return { result, client, transport, connectionKind: 'wifi', wifiHost: host };
  } catch (err) {
    await transport.close().catch(() => {});
    throw err;
  }
};

const stores = createPersistentStores({
  indexedDB: typeof indexedDB !== 'undefined' ? indexedDB : undefined,
});

createShell({
  target: root,
  connect,
  connectWifi,
  objectProfiles: stores.objectProfiles,
});

registerServiceWorker();
