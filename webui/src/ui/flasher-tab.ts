import type { EbbClient } from '../ebb/client.js';
import { flashStk500v1, flashStk500v2 } from '../flash/avr-programmer.js';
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

  const flashCard = document.createElement('section');
  flashCard.className = 'card';
  flashCard.style.gridColumn = '1 / -1';
  flashCard.innerHTML = `
    <div class="card-header">
      <div>
        <h2 class="card-title">Firmware Flasher</h2>
        <p class="card-subtitle">Flash Ei-Ei-Ai firmware directly over WebSerial (115200 baud) — no Arduino IDE or PlatformIO needed</p>
      </div>
      <span class="pill-badge" data-role="flash-badge">WebSerial</span>
    </div>
    <label class="field">
      <span class="field-label">Target Board</span>
      <select class="select" data-role="flash-board">
        <option value="uno">Arduino Uno + CNC Shield v3 (ATmega328P · STK500v1)</option>
        <option value="megapi">Makeblock MegaPi (ATmega2560 · STK500v2)</option>
      </select>
    </label>
    <div style="display:flex;align-items:center;gap:10px;margin-top:12px;flex-wrap:wrap;">
      <button type="button" class="btn btn-primary" data-role="flash-btn">Flash Firmware</button>
      <span class="muted" data-role="flash-status" style="font-size:0.85rem;">Select your board and click Flash Firmware.</span>
    </div>
    <progress data-role="flash-progress" max="100" value="0" style="width:100%;margin-top:10px;display:none;"></progress>
  `;

  const flashBoardEl = flashCard.querySelector<HTMLSelectElement>('[data-role="flash-board"]')!;
  const flashBtn = flashCard.querySelector<HTMLButtonElement>('[data-role="flash-btn"]')!;
  const flashStatusEl = flashCard.querySelector<HTMLElement>('[data-role="flash-status"]')!;
  const flashProgressEl = flashCard.querySelector<HTMLProgressElement>('[data-role="flash-progress"]')!;

  flashBtn.addEventListener('click', async () => {
    const board = flashBoardEl.value === 'megapi' ? 'megapi' : 'uno';
    flashBtn.disabled = true;
    flashProgressEl.style.display = 'block';
    flashProgressEl.value = 0;
    let transport: Awaited<ReturnType<typeof openFlashTransport>> | null = null;
    try {
      if (deps.getSession() && deps.onBeforeFlash) {
        flashStatusEl.textContent = 'Disconnecting active session…';
        await deps.onBeforeFlash();
      }

      const url = `./firmware/eieiai-${board}.hex`;
      flashStatusEl.textContent = `Loading ${board} firmware…`;
      const resp = await fetch(url);
      if (!resp.ok) {
        throw new Error(`Failed to load ${url} (HTTP ${resp.status}).`);
      }
      const image = parseIntelHex(await resp.text());

      flashStatusEl.textContent = 'Select the USB serial port in the browser prompt…';
      transport = await openFlashTransport(115200);

      const flashFn = board === 'megapi' ? flashStk500v2 : flashStk500v1;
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
