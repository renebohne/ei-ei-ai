import type { EbbClient } from '../ebb/client.js';
import { flashStk500v1, flashStk500v2 } from '../flash/avr-programmer.js';
import { flashEsp32Image, requestEspSerialPort } from '../flash/esp-programmer.js';
import { FLASH_TARGETS, findFlashTarget } from '../flash/flash-targets.js';
import { parseIntelHex } from '../flash/intel-hex.js';
import type { DetectionResult } from '../profiles/detect.js';
import { openFlashTransport } from '../transport/webserial.js';

export interface FlasherTabDeps {
  getSession: () => { result: DetectionResult; client: EbbClient } | null;
  onBeforeFlash?: () => Promise<void>;
}

export interface FlasherTabController {
  element: HTMLElement;
}

export function createFlasherTab(deps: FlasherTabDeps): FlasherTabController {
  const root = document.createElement('div');
  root.className = 'settings-grid';

  const optionsHtml = FLASH_TARGETS.map(
    (t) => `<option value="${t.id}">${t.label}</option>`,
  ).join('');

  const flashCard = document.createElement('section');
  flashCard.className = 'card';
  flashCard.style.gridColumn = '1 / -1';
  flashCard.innerHTML = `
    <div class="card-header">
      <div>
        <h2 class="card-title">Firmware Flasher</h2>
        <p class="card-subtitle">Flash Ei-Ei-Ai firmware directly from your browser — no Arduino IDE or PlatformIO needed</p>
      </div>
      <span class="pill-badge" data-role="flash-badge">WebSerial</span>
    </div>
    <label class="field">
      <span class="field-label">Target Board</span>
      <select class="select" data-role="flash-board">${optionsHtml}</select>
    </label>
    <p class="muted" data-role="flash-hint" style="font-size:0.82rem;margin:6px 0 0;"></p>
    <div style="display:flex;align-items:center;gap:10px;margin-top:12px;flex-wrap:wrap;">
      <button type="button" class="btn btn-primary" data-role="flash-btn">Flash Firmware</button>
      <span class="muted" data-role="flash-status" style="font-size:0.85rem;">Select your board and click Flash Firmware.</span>
    </div>
    <progress data-role="flash-progress" max="100" value="0" style="width:100%;margin-top:10px;display:none;"></progress>
  `;

  const flashBoardEl = flashCard.querySelector<HTMLSelectElement>('[data-role="flash-board"]')!;
  const flashBadgeEl = flashCard.querySelector<HTMLElement>('[data-role="flash-badge"]')!;
  const flashHintEl = flashCard.querySelector<HTMLElement>('[data-role="flash-hint"]')!;
  const flashBtn = flashCard.querySelector<HTMLButtonElement>('[data-role="flash-btn"]')!;
  const flashStatusEl = flashCard.querySelector<HTMLElement>('[data-role="flash-status"]')!;
  const flashProgressEl = flashCard.querySelector<HTMLProgressElement>('[data-role="flash-progress"]')!;

  const syncTargetUi = (): void => {
    const info = findFlashTarget(flashBoardEl.value);
    flashHintEl.textContent = info.hint;
    if (info.protocol === 'uf2') {
      flashBadgeEl.textContent = 'UF2';
      flashBtn.textContent = 'Download .uf2';
    } else if (info.protocol === 'esptool') {
      flashBadgeEl.textContent = 'WebSerial · esptool';
      flashBtn.textContent = 'Flash Firmware';
    } else {
      flashBadgeEl.textContent = 'WebSerial · STK500';
      flashBtn.textContent = 'Flash Firmware';
    }
  };
  flashBoardEl.addEventListener('change', syncTargetUi);
  syncTargetUi();

  flashBtn.addEventListener('click', async () => {
    const info = findFlashTarget(flashBoardEl.value);
    flashBtn.disabled = true;
    flashProgressEl.style.display = info.protocol === 'uf2' ? 'none' : 'block';
    flashProgressEl.value = 0;
    let transport: Awaited<ReturnType<typeof openFlashTransport>> | null = null;
    try {
      if (deps.getSession() && deps.onBeforeFlash && info.protocol !== 'uf2') {
        flashStatusEl.textContent = 'Disconnecting active session…';
        await deps.onBeforeFlash();
      }

      const url = `./firmware/${info.file}`;
      flashStatusEl.textContent = `Loading ${info.file}…`;
      const resp = await fetch(url);
      if (!resp.ok) {
        throw new Error(`Failed to load ${url} (HTTP ${resp.status}).`);
      }

      if (info.protocol === 'uf2') {
        const blob = await resp.blob();
        const dlUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = dlUrl;
        a.download = info.file;
        a.click();
        URL.revokeObjectURL(dlUrl);
        flashStatusEl.textContent = `Downloaded ${info.file} — copy it to the RPI-RP2 USB drive.`;
        return;
      }

      if (info.protocol === 'esptool') {
        const image = new Uint8Array(await resp.arrayBuffer());
        flashStatusEl.textContent = 'Select the ESP32 USB serial port in the browser prompt…';
        const port = await requestEspSerialPort();
        await flashEsp32Image(port, image, {
          baudrate: info.baud,
          onProgress: (p) => {
            flashStatusEl.textContent = p.message;
            if (p.total > 0) {
              flashProgressEl.value =
                p.phase === 'done' ? 100 : Math.round((p.written / p.total) * 100);
            }
          },
        });
        return;
      }

      const image = parseIntelHex(await resp.text());
      flashStatusEl.textContent = 'Select the USB serial port in the browser prompt…';
      transport = await openFlashTransport(info.baud);
      const flashFn = info.protocol === 'stk500v2' ? flashStk500v2 : flashStk500v1;
      await flashFn(transport, image, {
        verify: true,
        onProgress: (p) => {
          flashStatusEl.textContent = p.message;
          if (p.total > 0) {
            const base = p.phase === 'verify' ? 50 : p.phase === 'done' ? 100 : 0;
            const span = p.phase === 'write' || p.phase === 'verify' ? 50 : 0;
            flashProgressEl.value =
              p.phase === 'done' ? 100 : base + Math.round((p.current / p.total) * span);
          }
        },
      });
    } catch (err) {
      flashStatusEl.textContent = `Flash failed: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      if (transport) {
        await transport.close().catch(() => {});
      }
      flashBtn.disabled = false;
    }
  });

  root.append(flashCard);
  return { element: root };
}
