import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { can } from './auth.js';
import { config } from './config.js';
import { badRequest } from './http.js';

/**
 * Employee documents: contracts, national IDs, certificates and the like.
 *
 * The bytes are stored on the row in employee_documents, so the backup the owner
 * downloads (a single database file) carries every document with its record.
 * The helpers below keep reading and cleaning up the older on-disk layout, so a
 * document uploaded before the change still opens.
 */
export const MAX_DOCUMENT_BYTES = 7 * 1024 * 1024;

/** The document kinds the upload form offers. */
export const DOCUMENT_TYPES = ['contract', 'national_id', 'certificate', 'insurance', 'medical', 'other'];

export function documentsRoot() {
  return path.join(path.dirname(config.dbPath), 'documents');
}

function safeExtension(filename) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  return /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : '';
}

/** The name shown to people: the file's own name, without any path part. */
export function displayName(filename) {
  return path.basename(String(filename || '')).slice(0, 180) || 'document';
}

export function saveDocument({ employeeId, filename, dataBase64 }) {
  if (typeof dataBase64 !== 'string' || !dataBase64) throw badRequest('الملف مطلوب');
  const encoded = dataBase64.includes(',') ? dataBase64.slice(dataBase64.indexOf(',') + 1) : dataBase64;
  let bytes;
  try {
    bytes = Buffer.from(encoded, 'base64');
  } catch {
    throw badRequest('تعذّر قراءة الملف');
  }
  if (!bytes.length) throw badRequest('الملف فارغ');
  if (bytes.length > MAX_DOCUMENT_BYTES) throw badRequest('الحد الأقصى للملف 7 ميجابايت');

  // The bytes go on the row itself: a database backup then carries the document
  // with its record, and there is no second store to lose or to keep in step.
  const stored = `doc-${crypto.randomBytes(8).toString('hex')}${safeExtension(filename)}`;
  return { content: bytes, byteSize: bytes.length, storedName: stored };
}

/** Absolute path for a stored document, refusing anything that escapes the root. */
export function absoluteDocumentPath(relativePath) {
  const root = documentsRoot();
  const absolute = path.resolve(root, String(relativePath || ''));
  if (absolute !== root && !absolute.startsWith(root + path.sep)) throw badRequest('مسار غير صالح');
  return absolute;
}

export function removeDocumentFile(relativePath) {
  try {
    fs.unlinkSync(absoluteDocumentPath(relativePath));
  } catch {
    /* the row is the record; a missing file is not an error worth failing on */
  }
}

/**
 * Papers belong to the person, HR, the owner and the system manager. A manager's
 * card of his own team has none of them. Two kinds are marked on the screen as
 * restricted: a national ID scan and a medical report. A contract says the pay, so
 * the finance manager opens that one and nothing else.
 */
export const RESTRICTED_TYPES = ['national_id', 'medical'];

export function isRestrictedType(docType) {
  return RESTRICTED_TYPES.includes(String(docType || ''));
}

/** Whether this viewer may download this document. */
export function canDownloadDocument(user, doc, employeeId) {
  if (!user) return false;
  if (user.employeeId != null && Number(user.employeeId) === Number(employeeId)) return true;
  if (can(user, 'employees.view_personal')) return true;
  return String(doc?.doc_type ?? doc?.docType) === 'contract' && can(user, 'employees.view_sensitive');
}

export function shapeDocument(row) {
  return {
    id: row.id,
    docType: row.doc_type,
    title: row.title,
    storedName: displayName(row.file_path),
    mimeType: row.mime_type || null,
    byteSize: Number(row.byte_size || 0),
    uploadedAt: row.uploaded_at,
  };
}
