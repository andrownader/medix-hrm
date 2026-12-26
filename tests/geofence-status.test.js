/**
 * A check-in with no lab point must not claim to be inside.
 *
 * The rule is that GPS is a signal, never a gate: inside passes, outside is
 * flagged, and a fix that cannot be measured is "unavailable". Before this, a
 * phone fix taken while the branch had no coordinates produced distance null and
 * therefore "inside" — the record looked verified when nothing had been compared.
 * This drives the real route against a real database, both ways.
 *
 * Run with: node tests/geofence-status.test.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, run, get } from '../src/db.js';
import { geofenceFor } from '../src/api/attendance.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const DB_FILE = process.env.TEST_DB_GEOFENCE || path.join(ROOT, 'data', 'test-geofence.sqlite');

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    failed += 1;
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${JSON.stringify(detail)}` : ''}`);
  }
}

if (fs.existsSync(DB_FILE)) fs.rmSync(DB_FILE, { force: true });
const db = openDatabase(DB_FILE);

const LAB = { lat: 30.0838733, lng: 31.2827204 };
const withPoint = { branch_lat: LAB.lat, branch_lng: LAB.lng, geofence_radius_m: 100 };
const noPoint = { branch_lat: null, branch_lng: null, geofence_radius_m: 100 };

const atPoint = geofenceFor(db, withPoint, { latitude: LAB.lat, longitude: LAB.lng });
check('a fix at the lab point is inside', atPoint.locationStatus === 'inside', atPoint);
check('and its distance is zero metres', Math.round(atPoint.distance) === 0, atPoint.distance);

const farAway = geofenceFor(db, withPoint, { latitude: LAB.lat + 0.0036, longitude: LAB.lng });
check('a fix 400 m away is outside the 100 m ring', farAway.locationStatus === 'outside', farAway);
check('and it is still a usable fix, not a rejection', farAway.hasFix === true && Math.round(farAway.distance) === 400, farAway);

// The owner's live radius: 50 metres at the head office. A punch just inside it
// passes, one just outside is still refused.
const fifty = { branch_lat: LAB.lat, branch_lng: LAB.lng, geofence_radius_m: 50 };
const metresToDegrees = (metres) => metres / 111320;
const insideFifty = geofenceFor(db, fifty, { latitude: LAB.lat + metresToDegrees(30), longitude: LAB.lng });
check('a fix 30 m away is inside the 50 m ring', insideFifty.locationStatus === 'inside', insideFifty);
const outsideFifty = geofenceFor(db, fifty, { latitude: LAB.lat + metresToDegrees(60), longitude: LAB.lng });
check('a fix 60 m away is outside the 50 m ring', outsideFifty.locationStatus === 'outside', outsideFifty);
check('and the ring it measured against is the 50 m one', outsideFifty.radius === 50, outsideFifty.radius);

const noBranch = geofenceFor(db, noPoint, { latitude: LAB.lat, longitude: LAB.lng });
check('a fix with no lab point set is unavailable, never inside', noBranch.locationStatus === 'unavailable', noBranch);
check('and it stores no distance to compare against', noBranch.distance === null, noBranch);

const noFix = geofenceFor(db, withPoint, {});
check('a punch with no coordinates is unavailable too', noFix.locationStatus === 'unavailable', noFix);

// The stored record keeps the same vocabulary the screen shows.
check('the statuses are exactly inside, outside and unavailable', ['inside', 'outside', 'unavailable'].includes(atPoint.locationStatus) && ['inside', 'outside', 'unavailable'].includes(farAway.locationStatus) && ['inside', 'outside', 'unavailable'].includes(noBranch.locationStatus));

console.log('');
console.log(`Result: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
