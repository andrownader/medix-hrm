/** Thin fetch wrapper: JSON in, JSON out, one place for error handling. */
import { trackRequest } from './feedback.js';

export class ApiError extends Error {
  constructor(status, payload) {
    super(payload?.error?.message || 'Request failed');
    this.status = status;
    this.code = payload?.error?.code;
    this.details = payload?.error?.details;
  }
}

let onUnauthorized = () => {};
let onSetupRequired = () => {};
let onChanged = () => {};
/** Told after every change the server accepted, so counters can catch up. */
export function setChangedHandler(fn) {
  onChanged = fn;
}
export function setUnauthorizedHandler(fn) {
  onUnauthorized = fn;
}
export function setSetupRequiredHandler(fn) {
  onSetupRequired = fn;
}

// Small saves nobody waits for: the theme, the language, a glance at the bell.
const QUIET = ['/api/auth/preferences', '/api/auth/logout', '/api/notifications?limit=1'];

async function request(method, path, body, settings = {}) {
  // `asks`: sent like a change because it carries a form, and changes nothing.
  const write = method !== 'GET' && !settings.asks;
  const done = QUIET.includes(path) ? () => {} : trackRequest({ write });
  let ok = false;
  try {
    const payload = await send(method, path, body, settings);
    ok = true;
    if (write) onChanged(path);
    return payload;
  } finally {
    done(ok);
  }
}

async function send(method, path, body, settings) {
  const options = {
    method,
    credentials: 'same-origin',
    headers: { 'x-requested-with': 'fetch' },
  };
  if (body !== undefined) {
    options.headers['content-type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(path, options);
  } catch {
    throw new ApiError(0, { error: { message: 'network' } });
  }
  if (response.status === 204) return null;
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = { error: { message: text } };
  }
  if (!response.ok) {
    // A failed sign-in is answered with 401 too. Sending that through the
    // session-expired handler re-rendered the login screen and wiped the reason,
    // so a wrong PIN looked like nothing happened.
    if (response.status === 401 && !settings.keepOnUnauthorized) onUnauthorized();
    if (payload?.error?.code === 'setup_required') onSetupRequired();
    throw new ApiError(response.status, payload);
  }
  return payload;
}

/**
 * A file download that can fail with a reason.
 *
 * A plain link works until the server refuses — and the bank file is refused
 * whenever an employee has no account number, with the names in the answer. A
 * fetch keeps that answer, so the screen can show who is missing instead of
 * dropping the person on a page of JSON.
 */
async function download(path) {
  const done = trackRequest({ write: true });
  let ok = false;
  try {
    const file = await fetchFile(path);
    ok = true;
    return file;
  } finally {
    done(ok);
  }
}

async function fetchFile(path) {
  let response;
  try {
    response = await fetch(path, { credentials: 'same-origin', headers: { 'x-requested-with': 'fetch' } });
  } catch {
    throw new ApiError(0, { error: { message: 'network' } });
  }
  if (!response.ok) {
    const text = await response.text();
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = { error: { message: text } };
    }
    if (response.status === 401) onUnauthorized();
    throw new ApiError(response.status, payload);
  }
  const disposition = String(response.headers.get('content-disposition') || '');
  const utf8 = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  const plain = disposition.match(/filename="([^"]+)"/i);
  const filename = utf8 ? decodeURIComponent(utf8[1]) : plain ? plain[1] : 'download';
  return { blob: await response.blob(), filename };
}

export const api = {
  get: (path) => request('GET', path),
  post: (path, body = {}) => request('POST', path, body),
  patch: (path, body = {}) => request('PATCH', path, body),
  del: (path) => request('DELETE', path),

  setupStatus: () => request('GET', '/api/setup/status'),
  setup: (payload) => request('POST', '/api/setup', payload),
  // A code or a username, with a PIN or a password: the server tells them apart.
  login: (name, secret) =>
    request('POST', '/api/auth/login', { employee_code: name, pin: secret }, { keepOnUnauthorized: true }),
  changePassword: (currentPassword, newPassword) =>
    request('POST', '/api/auth/change-password', { currentPassword, newPassword }),
  changePin: (currentPin, newPin) =>
    request('POST', '/api/auth/pin', { current_pin: currentPin, new_pin: newPin }),
  employeeAccount: (id) => request('GET', `/api/employees/${id}/account`),
  leaveAdjustments: (id, year) => request('GET', `/api/employees/${id}/leave-adjustments${year ? `?year=${year}` : ''}`),
  addLeaveAdjustment: (id, payload) => request('POST', `/api/employees/${id}/leave-adjustments`, payload),
  removeLeaveAdjustment: (id, adjustmentId) => request('DELETE', `/api/employees/${id}/leave-adjustments/${adjustmentId}`),
  issueEmployeePin: (id, payload = {}) => request('POST', `/api/employees/${id}/account/pin`, payload),
  setEmployeeAccountActive: (id, isActive) =>
    request('POST', `/api/employees/${id}/account/active`, { is_active: isActive }),
  kioskDevices: () => request('GET', '/api/kiosk/devices'),
  authoriseKiosk: (payload) => request('POST', '/api/kiosk/devices', payload),
  rotateKiosk: (id) => request('POST', `/api/kiosk/devices/${id}/rotate`, {}),
  revokeKiosk: (id) => request('POST', `/api/kiosk/devices/${id}/revoke`, {}),
  logout: () => request('POST', '/api/auth/logout', {}),
  me: () => request('GET', '/api/auth/me'),
  meta: () => request('GET', '/api/meta'),
  dashboard: () => request('GET', '/api/dashboard'),

  today: () => request('GET', '/api/attendance/today'),
  checkIn: (payload) => request('POST', '/api/attendance/check-in', payload),
  checkOut: (payload) => request('POST', '/api/attendance/check-out', payload),
  attendance: (params) => request('GET', `/api/attendance?${new URLSearchParams(params)}`),
  missingPunches: (params) => request('GET', `/api/attendance-missing?${new URLSearchParams(params)}`),
  cancelAttendanceDay: (id, reason) => request('POST', `/api/attendance/${id}/cancel`, { reason }),
  correctAttendance: (id, payload) => request('POST', `/api/attendance/${id}/correct`, payload),

  payrollReadiness: () => request('GET', '/api/payroll/readiness'),
  payrollReadinessOne: (id) => request('GET', `/api/payroll/readiness/${id}`),
  payrollRuns: () => request('GET', '/api/payroll/runs'),
  payrollRun: (id) => request('GET', `/api/payroll/runs/${id}`),
  createPayrollRun: (payload) => request('POST', '/api/payroll/runs', payload),
  recomputePayrollRun: (id) => request('POST', `/api/payroll/runs/${id}/recompute`, {}),
  approvePayrollRun: (id) => request('POST', `/api/payroll/runs/${id}/approve`, {}),
  deletePayrollRun: (id) => request('DELETE', `/api/payroll/runs/${id}`),
  loansMine: () => request('GET', '/api/loans/mine'),
  loans: (params = {}) => request('GET', `/api/loans?${new URLSearchParams(params)}`),
  loan: (id) => request('GET', `/api/loans/${id}`),
  requestLoan: (payload) => request('POST', '/api/loans', payload),
  adjustLoan: (id, payload) => request('POST', `/api/loans/${id}/adjust`, payload),
  cancelLoan: (id) => request('POST', `/api/loans/${id}/cancel`, {}),
  /** Any file the server makes, such as a receipt: refused with its reason instead of a page of JSON. */
  file: (path) => download(path),

  users: () => request('GET', '/api/users'),
  audit: (limit = 100) => request('GET', `/api/audit?limit=${limit}`),
  createUser: (payload) => request('POST', '/api/users', payload),
  credentialSheet: () => request('POST', '/api/users/credential-sheet'),
  updateUser: (id, payload) => request('PATCH', `/api/users/${id}`, payload),
  resetUserPassword: (id) => request('POST', `/api/users/${id}/reset-password`, {}),
  updateUserPages: (id, pages) => request('PATCH', `/api/users/${id}/pages`, { pages }),

  inbox: () => request('GET', '/api/approvals/inbox'),
  approval: (id) => request('GET', `/api/approvals/${id}`),
  decide: (id, payload) => request('POST', `/api/approvals/${id}/decide`, payload),

  employees: (params) => request('GET', `/api/employees?${new URLSearchParams(params)}`),
  employee: (id) => request('GET', `/api/employees/${id}`),
  createEmployee: (payload) => request('POST', '/api/employees', payload),
  updateEmployee: (id, payload) => request('PATCH', `/api/employees/${id}`, payload),
  importPreview: (payload) => request('POST', '/api/imports/employees/preview', payload),
  importCommit: (payload) => request('POST', '/api/imports/employees/commit', payload),
  importAccounts: (payload) => request('POST', '/api/imports/employees/accounts', payload),

  leaves: (params = {}) => request('GET', `/api/leaves?${new URLSearchParams(params)}`),
  requestLeave: (payload) => request('POST', '/api/leaves', payload),
  cancelLeave: (id) => request('POST', `/api/leaves/${id}/cancel`, {}),
  substitutes: () => request('GET', '/api/leaves/substitutes'),
  leaveShifts: () => request('GET', '/api/leaves/shifts'),
  leaveEntitlements: (year) => request('GET', `/api/leave-entitlements${year ? `?year=${year}` : ''}`),
  saveLeaveEntitlements: (payload) => request('PATCH', '/api/leave-entitlements', payload),
  balanceCheck: (year) => request('GET', `/api/leaves/balance-check${year ? `?year=${year}` : ''}`),
  balances: (employeeId) =>
    request('GET', `/api/leaves/balances${employeeId ? `?employee_id=${employeeId}` : ''}`),

  report: (type, params) => request('GET', `/api/reports/${type}?${new URLSearchParams(params)}`),
  reportCsvUrl: (type, params) => `/api/reports/${type}/export.csv?${new URLSearchParams(params)}`,
  uploadEmployeeDocument: (id, payload) => request('POST', `/api/employees/${id}/documents`, payload),
  deleteEmployeeDocument: (id, docId) => request('DELETE', `/api/employees/${id}/documents/${docId}`),
  employeeDocumentUrl: (id, docId) => `/api/employees/${id}/documents/${docId}/file`,
  reportXlsxUrl: (type, params) => `/api/reports/${type}/export.xlsx?${new URLSearchParams(params)}`,
  reportPdfUrl: (type, params) => `/api/reports/${type}/export.pdf?${new URLSearchParams(params)}`,
  reportEmployees: () => request('GET', '/api/reports/employees'),

  notifications: () => request('GET', '/api/notifications'),
  readAll: () => request('POST', '/api/notifications/read-all', {}),

  departments: (params = {}) => request('GET', `/api/departments?${new URLSearchParams(params)}`),
  departmentSuggestions: () => request('GET', '/api/departments/suggestions'),
  shifts: () => request('GET', '/api/shifts'),
  payrollBulkIncentives: ({ year, month, percent }) =>
    request(
      'GET',
      `/api/payroll/incentives/bulk?year=${year}&month=${month}${percent != null ? `&percent=${percent}` : ''}`,
    ),
  savePayrollBulkIncentives: (payload) => request('POST', '/api/payroll/incentives/bulk', payload),
  updatePayrollBulkIncentive: (employeeId, payload) =>
    request('PATCH', `/api/payroll/incentives/bulk/${employeeId}`, payload),
  payrollAdvances: ({ year, month, percent }) =>
    request(
      'GET',
      `/api/payroll/advances?year=${year}&month=${month}${percent != null ? `&percent=${percent}` : ''}`,
    ),
  savePayrollAdvance: (payload) => request('POST', '/api/payroll/advances', payload),
  updatePayrollAdvance: (employeeId, payload) => request('PATCH', `/api/payroll/advances/${employeeId}`, payload),
  removePayrollAdvance: (employeeId, year, month) =>
    request('DELETE', `/api/payroll/advances/${employeeId}?year=${year}&month=${month}`),
  payrollIncentives: (year, month) =>
    request('GET', `/api/payroll/incentives?year=${year}&month=${month}`),
  addPayrollIncentive: (payload) => request('POST', '/api/payroll/incentives', payload),
  deletePayrollIncentive: (id) => request('DELETE', `/api/payroll/incentives/${id}`),
  payrollRuns: () => request('GET', '/api/payroll/runs'),
  payrollRun: (id) => request('GET', `/api/payroll/runs/${id}`),
  createPayrollRun: (payload) => request('POST', '/api/payroll/runs', payload),
  createShift: (payload) => request('POST', '/api/shifts', payload),
  bulkDecideApprovals: (payload) => request('POST', '/api/approvals/bulk', payload),
  updateShift: (id, payload) => request('PATCH', `/api/shifts/${id}`, payload),
  createDepartment: (payload) => request('POST', '/api/departments', payload),
  updateDepartment: (id, payload) => request('PATCH', `/api/departments/${id}`, payload),
  archiveDepartment: (id) => request('POST', `/api/departments/${id}/archive`, {}),
  restoreDepartment: (id) => request('POST', `/api/departments/${id}/restore`, {}),

  settings: () => request('GET', '/api/settings'),
  saveSettings: (settings) => request('PATCH', '/api/settings', { settings }),
  branches: () => request('GET', '/api/branches'),
  createBranch: (payload) => request('POST', '/api/branches', payload),
  saveBranch: (id, payload) => request('PATCH', `/api/branches/${id}`, payload),
  prefs: (payload) => request('PATCH', '/api/auth/preferences', payload),

  notificationChannels: () => request('GET', '/api/notification-channels'),
  notificationOutbox: () => request('GET', '/api/notification-outbox'),
  runNotificationRules: () => request('POST', '/api/notifications/run-rules', {}),
  penalties: () => request('GET', '/api/penalties'),
  createPenalty: (payload) => request('POST', '/api/penalties', payload),
  updatePenalty: (id, payload) => request('PATCH', `/api/penalties/${id}`, payload),
  disablePenalty: (id) => request('DELETE', `/api/penalties/${id}`),
  bankTemplate: () => request('GET', '/api/payroll/bank-template'),
  uploadBankTemplate: (payload) => request('POST', '/api/payroll/bank-template', payload),
  bankTemplateUrl: () => '/api/payroll/bank-template/file',
  bankFileUrl: (runId, format) => `/api/payroll/runs/${runId}/bank-file${format === 'csv' ? '?format=csv' : ''}`,
  bankFile: (runId, format) => download(`/api/payroll/runs/${runId}/bank-file${format === 'csv' ? '?format=csv' : ''}`),
  /** One employee's payslip as a PDF file. */
  payslipPdf: (lineId) => download(`/api/payslips/${lineId}/pdf`),
  /** The whole month's payslips, one employee per page. */
  runPayslipsPdf: (runId) => download(`/api/payslips/run/${runId}/pdf`),
  put: (path, payload) => request('PUT', path, payload),
  permits: () => request('GET', '/api/permission-requests'),
  createPermit: (payload) => request('POST', '/api/permission-requests', payload),
  holidays: () => request('GET', '/api/holidays'),
  createHoliday: (payload) => request('POST', '/api/holidays', payload),
  updateHoliday: (id, payload) => request('PATCH', `/api/holidays/${id}`, payload),
  deleteHoliday: (id) => request('DELETE', `/api/holidays/${id}`),
  /** Whom a change of a holiday would touch. Nothing is saved. */
  previewHoliday: (payload) => request('POST', '/api/holidays/preview', payload, { asks: true }),

  // Manager deductions: raised by a manager, decided by the owner, taken in payroll.
  deductions: (year, month) => request('GET', `/api/deductions?year=${year}&month=${month}`),
  createDeduction: (payload) => request('POST', '/api/deductions', payload),
  approveDeduction: (id) => request('POST', `/api/deductions/${id}/approve`, {}),
  rejectDeduction: (id, note) => request('POST', `/api/deductions/${id}/reject`, { note }),
};
