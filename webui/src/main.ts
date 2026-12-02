import './ui/app.css';
import { EbbClient } from './ebb/client.js';
import { detectDevice } from './profiles/detect.js';
import { PROFILES } from './profiles/profiles.js';
import type { ProfileId } from './profiles/profiles.js';
import { createPersistentStores } from './persist/persistent-stores.js';
import { ResponseFramer } from './transport/framing.js';
import type { FramingProfile } from './transport/framing.js';
import { WebSerialTransport } from './transport/webserial.js';
import type { SerialLike } from './transport/webserial.js';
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
  const transport = new WebSerialTransport({ serial });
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
    return { result, client, transport };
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
  objectProfiles: stores.objectProfiles,
});

registerServiceWorker();
