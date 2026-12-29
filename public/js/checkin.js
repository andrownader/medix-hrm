/**
 * The page the QR opens. It checks the person in with the scanned token. If the
 * phone is not signed in it asks for the employee code and PIN and then finishes
 * the same check-in, so a scan is never lost.
 */

const token = new URLSearchParams(location.search).get('t') || '';
const el = {
  title: document.getElementById('ci-title'),
  sub: document.getElementById('ci-sub'),
  body: document.getElementById('ci-body'),
};

const FALLBACK_KEY = 'hrm.checkin.pending';

function remember(payload) {
  sessionStorage.setItem(FALLBACK_KEY, JSON.stringify(payload));
}

function recalled() {
  try {
    return JSON.parse(sessionStorage.getItem(FALLBACK_KEY) || 'null');
  } catch {
    return null;
  }
}

function clearRemembered() {
  sessionStorage.removeItem(FALLBACK_KEY);
}

function location_() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (position) =>
        resolve({
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          accuracy: position.coords.accuracy,
        }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 30000 },
    );
  });
}

async function post(path, body) {
  const response = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' },
    body: JSON.stringify(body || {}),
  });
  const payload = await response.json().catch(() => null);
  return { status: response.status, payload };
}

function showResult(payload) {
  el.title.textContent = 'تم تسجيل حضورك';
  el.sub.textContent = '';
  const record = payload.record || {};
  const rows = [
    ['الموظف', payload.employeeName || ''],
    ['الوقت', record.checkInAt ? new Date(record.checkInAt).toLocaleTimeString('ar-EG') : ''],
    ['الشفت', payload.shiftName || ''],
  ];
  const notes = [];
  if (payload.locationStatus === 'inside') notes.push({ text: 'الموقع: داخل نطاق الفرع', tone: 'ci-ok' });
  if (payload.locationStatus === 'outside')
    notes.push({ text: `الموقع: خارج نطاق الفرع (${payload.distanceMeters ?? '?'} متر) وسُجّل كملاحظة`, tone: 'ci-warn' });
  if (payload.locationStatus === 'unavailable')
    notes.push({ text: 'الموقع غير متاح على هذا الهاتف، وسُجّل الحضور بدون تحقق من الموقع', tone: 'ci-warn' });

  el.body.replaceChildren();
  for (const [label, value] of rows) {
    const row = document.createElement('div');
    row.className = 'ci-sub';
    row.textContent = `${label}: ${value}`;
    el.body.append(row);
  }
  for (const note of notes) {
    const line = document.createElement('div');
    line.className = note.tone;
    line.textContent = note.text;
    el.body.append(line);
  }
  const done = document.createElement('div');
  done.className = 'ci-note';
  done.textContent = 'يمكنك إغلاق هذه الصفحة.';
  el.body.append(done);
}

async function attempt(tokenValue) {
  el.sub.textContent = 'جارٍ تسجيل الحضور…';
  const position = await location_();
  const payload = { method: 'qr', qr_token: tokenValue, ...(position || {}) };
  const result = await post('/api/attendance/check-in', payload);
  if (result.status === 200) {
    clearRemembered();
    showResult(result.payload);
    return true;
  }
  if (result.status === 401) {
    remember(payload);
    askCredentials();
    return false;
  }
  el.sub.textContent = '';
  const error = document.createElement('div');
  error.className = 'ci-error';
  error.textContent = result.payload?.error?.message || 'تعذّر تسجيل الحضور';
  el.body.replaceChildren(error);
  return false;
}

function askCredentials(message) {
  el.title.textContent = 'من أنت؟';
  el.sub.textContent = message || 'اكتب كود الموظف والرقم السري لإتمام تسجيل الحضور';
  const code = document.createElement('input');
  code.placeholder = 'كود الموظف (EMP-0000)';
  code.autocomplete = 'username';
  const pin = document.createElement('input');
  pin.type = 'password';
  pin.inputMode = 'numeric';
  pin.placeholder = 'الرقم السري';
  pin.autocomplete = 'current-password';
  const button = document.createElement('button');
  button.className = 'btn primary';
  button.type = 'button';
  button.textContent = 'تسجيل الحضور';
  const error = document.createElement('div');
  error.className = 'ci-error';
  error.hidden = true;

  button.addEventListener('click', async () => {
    button.disabled = true;
    error.hidden = true;
    const login = await post('/api/auth/login', {
      employee_code: code.value.trim(),
      pin: pin.value.trim(),
    });
    if (login.status !== 200) {
      button.disabled = false;
      error.hidden = false;
      error.textContent = login.payload?.error?.message || 'كود أو رقم سري غير صحيح';
      return;
    }
    const pending = recalled() || { method: 'qr', qr_token: token };
    if (login.payload?.user?.mustChangePin) {
      // A first PIN has to become the person's own before it counts. It is done
      // here, on the same screen, because sending them into the app would lose
      // the scan and the ninety-second window with it.
      button.disabled = false;
      askNewPin(pin.value.trim(), pending);
      return;
    }
    const result = await post('/api/attendance/check-in', pending);
    button.disabled = false;
    if (result.status === 200) {
      clearRemembered();
      showResult(result.payload);
      return;
    }
    error.hidden = false;
    error.textContent = result.payload?.error?.message || 'تعذّر تسجيل الحضور';
  });

  el.body.replaceChildren(code, pin, button, error);
}

/**
 * The first PIN, chosen on the spot.
 *
 * HR issues a PIN; the person replaces it with one only they know before it is
 * ever used for a punch. Same screen, same scan, so the token is not lost.
 */
function askNewPin(currentPin, pending) {
  el.title.textContent = 'اختر رقمك السري';
  el.sub.textContent = 'الرقم اللي معاك مؤقت. اختار رقم جديد من ٤ لـ ٦ أرقام، وبعدها يتم تسجيل حضورك.';
  const fresh = document.createElement('input');
  fresh.type = 'password';
  fresh.inputMode = 'numeric';
  fresh.placeholder = 'الرقم السري الجديد';
  fresh.autocomplete = 'new-password';
  const button = document.createElement('button');
  button.className = 'btn primary';
  button.type = 'button';
  button.textContent = 'حفظ وتسجيل الحضور';
  const error = document.createElement('div');
  error.className = 'ci-error';
  error.hidden = true;

  button.addEventListener('click', async () => {
    button.disabled = true;
    error.hidden = true;
    const changed = await post('/api/auth/pin', { current_pin: currentPin, new_pin: fresh.value.trim() });
    if (changed.status !== 200) {
      button.disabled = false;
      error.hidden = false;
      error.textContent = changed.payload?.error?.message || 'تعذّر تغيير الرقم السري';
      return;
    }
    const result = await post('/api/attendance/check-in', pending);
    button.disabled = false;
    if (result.status === 200) {
      clearRemembered();
      showResult(result.payload);
      return;
    }
    error.hidden = false;
    error.textContent = result.payload?.error?.message || 'تم تغيير الرقم، لكن تعذّر تسجيل الحضور';
  });

  el.body.replaceChildren(fresh, button, error);
}

if (!token) {
  el.title.textContent = 'رمز غير صالح';
  el.sub.textContent = 'افتح الصفحة بمسح رمز البوابة مرة أخرى.';
} else {
  attempt(token);
}
