/**
 * The reception kiosk. It holds a device credential (id + secret) that an
 * admin authorised once, asks the server for a fresh QR every window, and
 * draws it. Nothing here identifies an employee: the phone does that.
 */

const params = new URLSearchParams(location.search);
const STORAGE_KEY = 'hrm.kiosk.device';

function loadDevice() {
  const fromUrlId = params.get('d');
  const fromUrlSecret = params.get('s');
  if (fromUrlId && fromUrlSecret) {
    const device = { id: fromUrlId, secret: fromUrlSecret };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(device));
    // The secret never stays in the address bar once it is stored.
    history.replaceState(null, '', '/kiosk.html');
    return device;
  }
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (stored?.id && stored?.secret) return stored;
  } catch {
    /* ignore a broken value */
  }
  return null;
}

const state = {
  device: loadDevice(),
  timer: null,
  refreshTimer: null,
  deadline: 0,
  startedAt: 0,
};

const el = {
  branch: document.getElementById('kiosk-branch'),
  qr: document.getElementById('kiosk-qr'),
  hint: document.getElementById('kiosk-hint'),
  error: document.getElementById('kiosk-error'),
  progress: document.getElementById('kiosk-progress'),
  setup: document.getElementById('kiosk-setup'),
  setupSecret: document.getElementById('setup-secret'),
  setupSave: document.getElementById('setup-save'),
};

function showError(message) {
  el.error.hidden = !message;
  el.error.textContent = message || '';
}

async function call(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      'content-type': 'application/json',
      'x-kiosk-device': state.device?.id || '',
      'x-kiosk-secret': state.device?.secret || '',
      ...(options.headers || {}),
    },
  });
  if (response.status === 403) throw new Error('device_not_authorised');
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new Error(payload?.error?.message || 'request_failed');
  }
  return response.json();
}

function drawQr(text) {
  // qrcode-generator: type 0 = auto version, 'M' = error correction level.
  const qr = window.qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  el.qr.innerHTML = qr.createImgTag(8, 8);
}

function tick() {
  const total = state.windowSeconds * 1000;
  const left = Math.max(0, total - (performance.now() - state.startedAt));
  el.progress.style.width = `${Math.round((left / total) * 100)}%`;
  if (left <= 0) {
    clearInterval(state.timer);
    requestToken();
  }
}

async function requestToken() {
  try {
    showError('');
    const data = await call('/api/kiosk/token', { method: 'POST', body: '{}' });
    state.windowSeconds = data.windowSeconds;
    state.startedAt = performance.now();
    state.deadline = state.startedAt + data.windowSeconds * 1000;
    const origin = location.origin;
    drawQr(`${origin}/checkin.html?t=${encodeURIComponent(data.token)}`);
    el.branch.textContent = `${data.branchAr || ''} · ${data.label}`;
    el.setup.hidden = true;
    el.hint.hidden = false;
    clearInterval(state.timer);
    state.timer = setInterval(tick, 1000);
    tick();
    clearTimeout(state.refreshTimer);
    // Ask for the next token a moment before this one dies, so the screen is never blank.
    state.refreshTimer = setTimeout(requestToken, Math.max(5000, (state.windowSeconds - 4) * 1000));
  } catch (error) {
    clearInterval(state.timer);
    clearTimeout(state.refreshTimer);
    el.qr.replaceChildren();
    if (error.message === 'device_not_authorised') {
      el.branch.textContent = 'جهاز غير مصرّح';
      el.setup.hidden = false;
      el.hint.hidden = true;
      showError('الجهاز غير مصرّح. أعِد تجهيزه برمز من الموارد البشرية.');
      return;
    }
    showError('تعذّر الاتصال بالخادم، سأحاول مرة أخرى.');
    setTimeout(requestToken, 5000);
  }
}

el.setupSave?.addEventListener('click', async () => {
  const raw = el.setupSecret.value.trim();
  if (!raw) return;
  // The setup code is "deviceId:secret", handed out once by the admin.
  const [id, secret] = raw.includes(':') ? raw.split(':') : [params.get('d'), raw];
  if (!id || !secret) {
    showError('رمز التجهيز غير صحيح');
    return;
  }
  state.device = { id, secret };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.device));
  requestToken();
});

if (!state.device) {
  el.branch.textContent = 'جهاز غير مصرّح';
  el.setup.hidden = false;
  el.hint.hidden = true;
  showError('افتح رابط التجهيز الذي أصدرته الموارد البشرية على هذا الجهاز.');
} else {
  requestToken();
}
