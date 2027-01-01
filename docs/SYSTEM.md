# MEDIX HRM: what the system does and how it is made

State: 1 January 2027. Made-up names only; the repository is public.
For changing the code safely, read [SAFE-CHANGES.md](SAFE-CHANGES.md). For the first design of the Cloudflare version, `docs/superpowers/specs/`.

## Who uses it

One sign-in page for everybody: an employee types his code or his sign-in name, everybody else his sign-in name.

| Role | Key | What he does |
| --- | --- | --- |
| صاحب العمل | `owner` | Last signature on leave, first signature on loans, approves the month's payroll and managers' deductions, adds bonuses and holiday gifts, chooses who manages what |
| مدير النظام | `super_admin` | Sees and does everything, and signs for somebody who is away, under his own name |
| المدير الإداري | `admin_manager` | Over all the managers in all the branches: signs their leave and permits, asks for deductions on them |
| الموارد البشرية | `hr_manager` | People, attendance, leave rules, official holidays. Never sees any money |
| المدير المالي | `finance_manager` | Writes pay, prepares and prints payroll, second signature on loans, postpones loans, makes deductions |
| مدير الحسابات | `accountant` | Last signature on loans, records part payments, approves and pays the fellowship fund |
| مدير قسم | `department_manager` | Sees his own people only: attendance, leave, permits; asks for deductions on them |
| موظف | `employee` | His own attendance, leave, permits, loans, fund and payslip |
| مندوب | `representative` | Loans, the fund and his payslip. No attendance, leave or permits |

Salaries are seen by the owner, the system manager and the finance manager only. `src/permissions.js` holds the permissions, `src/pages.js` the pages each role opens; the server checks both on every request.

## What it does

### Requests and who signs them
| Request | Road |
| --- | --- |
| Employee's leave | substitute of the same department, branch and shift → his manager → owner. HR is told |
| Manager's leave | administrative manager → owner. PCR managers first name one of the others, who also stands in for them |
| Administrative manager's leave | owner |
| Permit | one signature, the direct manager. HR is told |
| Loan | owner (may change it) → finance → accounts. Nobody else knows of it |
| Fellowship fund | accounts manager alone, who pays it in cash |
| Manager's deduction | owner. Finance's own deduction counts at once and the owner is told |
| Month's payroll | finance prepares and sends, the owner approves |

A seat with nobody at work in it goes to the system manager, and the record says so. Each step notifies whoever is next and whoever asked.

### Pay
- Three ways: by the shift (each person has his own price for each shift), by the month, by the hour. A representative is paid a fixed part, a percentage of the value of his work, or both.
- Four numbers on a screen, each counted from the day it changes: an hour late × 3, an hour early × 3, an hour of overtime × 1, a day absent × 3 shifts. With an approved permit nothing is taken.
- A day of somebody paid by the month is his salary over thirty.
- An official holiday is a paid day for the people it belongs to, by the religion on the card, and is paid double when worked, unless a day off is taken instead. The calendar follows Egyptian law: the Muslim feasts are everybody's, and Christians have days of their own.
- A day with one punch and its shift over is not paid until the missing time is written. Finance and the owner read whose days these are before the month is sent and approved.
- Also in the month: bonuses and holiday gifts, incentives, insurance, a loan's instalment, deductions, and an advance already paid.
- An approved month never changes. It gives payslips (PDF), the bank's own Excel sheet, and the cash sheet with a place to sign.

### Loans
Instalments come off each approved month until nothing is left. A second loan may be asked for while one is being repaid; its instalments start after the last one of the first. Finance can postpone a month, change a month's amount or change the instalment. When a month's pay cannot cover the instalment, what was really taken is recorded and the rest goes to the end of the loan. Money paid back by hand is recorded with a receipt and never comes off the salary.

### Attendance
Check-in by phone inside the branch's circle, or with the code on the door's screen. Forgotten punches are written by HR with a reason. Each person may have hours of his own, several shifts, a fixed weekly day off, and leave to punch from anywhere.

### Leave
Regular, casual and sick. Each person has a number of days a week or a month that cost nothing, set by HR on his card; those above come off his balance, or his pay, as the setting says. An official holiday added inside an approved leave gives its day back by itself. Sick leave is never deducted and may carry photos of the report.

### Photos
Made small in the browser, kept in the database, deleted by the timer after the number of days in Settings (90 to start). A request still waiting keeps its photos.

### Reports and the log
Attendance, lateness, absence, leave balances, departments, branches, payroll, cash, loans and the fund, each as PDF, Excel and CSV. Every change is in the audit log with who made it and what it was before.

## How it is made

Plain JavaScript modules, no framework and no build step. `README.md` has the drawing and the table of layers.

| Where | What |
| --- | --- |
| `src/api/` | One file for each subject: reads the request, checks the permission, answers |
| `src/services/` | The rules more than one page needs: who manages whom, who signs, leave days, pay rules, photos |
| `src/payroll.js` | The one pay formula |
| `src/migrations.js` | What an existing database gets when a new version starts on it |
| `src/pdf/`, `src/report-pdf.js`, `src/payslip-pdf.js` | Printed papers, with the Arabic font inside |
| `public/js/views/` | One file for each page; `public/js/ui.js` holds the shared pieces, `public/js/words/` the words in both languages |
| `cloudflare/` | The Worker, the one Durable Object that holds the database, and the timer |
| `tests/` | The rules as tests, and `tests/browser/check.mjs` for every page as every role |
| `scripts/parts.mjs` | Which files make each part of the system; `npm run changed` reads it |

### The database
SQLite inside one Durable Object. It upgrades itself: `cloudflare/hrm-object.js` runs the `applyUpdate…` steps of `src/migrations.js` at every start, in one transaction, all of it or nothing; each step can run again without changing anything. On Cloudflare foreign keys are always on, so a table that others point at is never dropped or rebuilt.

After a change of layout: `npm run cloud:schema`.

### Every thirty minutes
Reminders and waiting signatures, the yearly leave grant, old door codes, old photos.

## State of the work

See the pull requests for what is live. The tests run on one steady day, so the calendar never fails them; `TEST_DAY=2027-03-01 npm test` tries another, where some of the made-up months do not fit. Known and left as they are: three old tests that always fail (`import-hourly`, `migration`, `shift-rates`) and are listed by name in `scripts/test-all.mjs`; email and WhatsApp messages are built and switched off.
