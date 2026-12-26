import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './db.js';

const env = process.env;

function toBool(value, fallback = false) {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

const nodeEnv = env.NODE_ENV || 'development';
const isProduction = nodeEnv === 'production';
const dbPath = env.HRM_DB || path.join(ROOT, 'data', 'hrm.sqlite');

export const config = {
  env: nodeEnv,
  isProduction,
  port: Number(env.PORT || 4000),
  host: env.HOST || '0.0.0.0',
  dbPath,
  /**
   * Demo data (50 employees, branches, and the four demo logins) installs only
   * when explicitly enabled. It defaults on for local development and off in
   * production, so a real install starts empty and waits for the setup screen.
   */
  demo: env.HRM_DEMO !== undefined ? toBool(env.HRM_DEMO) : !isProduction,
  /**
   * auto   : Secure only when the request arrived over HTTPS (correct behind a proxy)
   * always : always Secure (explicit opt-in)
   * never  : never Secure (plain-HTTP testing only)
   */
  cookieMode: env.COOKIE_SECURE === undefined ? 'auto' : toBool(env.COOKIE_SECURE) ? 'always' : 'never',
  trustProxy: toBool(env.TRUST_PROXY, isProduction),
  sessionHours: Number(env.SESSION_HOURS || 12),
  publicUrl: env.PUBLIC_URL || '',
  companyName: env.COMPANY_NAME || '',
  get randomTempPasswords() {
    return toBool(process.env.HRM_RANDOM_TEMP_PASSWORDS);
  },
};

/**
 * Session tokens are stored as a hash peppered with a server secret, so a copy
 * of the database alone cannot be replayed as a live session. The secret comes
 * from SESSION_SECRET, or is generated once and kept beside the database with
 * owner-only permissions, so a small install does not need to invent one.
 */
let cachedSecret = null;
export function sessionSecret() {
  if (cachedSecret) return cachedSecret;
  if (env.SESSION_SECRET && env.SESSION_SECRET.length >= 32) {
    cachedSecret = env.SESSION_SECRET;
    return cachedSecret;
  }
  if (isProduction && env.SESSION_SECRET) {
    throw new Error('SESSION_SECRET must be at least 32 characters');
  }
  const secretFile = path.join(path.dirname(dbPath), 'session.secret');
  try {
    cachedSecret = fs.readFileSync(secretFile, 'utf8').trim();
    if (cachedSecret.length >= 32) return cachedSecret;
  } catch {
    /* generate below */
  }
  cachedSecret = crypto.randomBytes(48).toString('hex');
  fs.mkdirSync(path.dirname(secretFile), { recursive: true });
  fs.writeFileSync(secretFile, cachedSecret, { mode: 0o600 });
  return cachedSecret;
}

/** Whether the session cookie should carry the Secure flag for this request. */
export function secureCookieFor(req) {
  if (config.cookieMode === 'never') return false;
  if (config.cookieMode === 'always') return true;
  if (req.socket?.encrypted) return true;
  if (config.trustProxy) {
    const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    if (proto === 'https') return true;
  }
  return false;
}

export function describeConfig() {
  return [
    `env=${config.env}`,
    `port=${config.port}`,
    `db=${config.dbPath}`,
    `demo=${config.demo ? 'on' : 'off'}`,
    `secureCookies=${config.cookieMode}`,
    `trustProxy=${config.trustProxy ? 'on' : 'off'}`,
  ].join(' ');
}
