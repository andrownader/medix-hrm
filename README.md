# MEDIX HRM

Arabic-first HR and payroll for one company: attendance, leave, approvals, loans, deductions,
payroll, payslips and reports. Arabic (right to left) and English, light and dark, on phone and
computer.

## How it is built

```mermaid
flowchart TB
    subgraph people["Who uses it"]
        staff["Staff, managers, HR, owner<br/>phone or computer"]
        kiosk["Kiosk tablet<br/>shows the check-in QR"]
    end

    subgraph cf["Cloudflare Workers"]
        assets["Static files<br/>public/ : HTML, CSS, JavaScript<br/>Arabic and English screens"]
        worker["Front Worker<br/>cloudflare/worker.js<br/>only passes requests on"]
        subgraph object["Durable Object: one for the company"]
            guard["Gate<br/>sign-in limit, sessions, page permissions"]
            app["Application code in src/<br/>attendance, leave, approvals, loans,<br/>payroll, payslip PDF, Excel, reports"]
            alarm["Alarm every 30 minutes<br/>notifications, yearly leave, holidays"]
            db[("SQLite database<br/>all data and documents")]
        end
        secrets["Secrets<br/>SESSION_SECRET, IMPORT_KEY"]
    end

    subgraph dev["Development"]
        github["GitHub repository"]
        tests["Tests on Node.js<br/>and on a local Worker"]
        wrangler["Wrangler deploy"]
    end

    backup["Backup file, JSON<br/>downloaded by the owner"]

    staff -->|"pages"| assets
    staff -->|"/api/*"| worker
    kiosk -->|"/api/*"| worker
    worker --> guard --> app
    app <--> db
    alarm --> app
    secrets -.-> object
    db -.-> backup
    github --> tests --> wrangler --> cf
```

| Layer | What it uses |
| --- | --- |
| Screens | Plain HTML, CSS and JavaScript modules. No framework, no build step |
| Server | JavaScript in one Cloudflare Durable Object, behind a small Worker |
| Database | SQLite inside the Durable Object |
| Sign-in | The app's own accounts and sessions; passwords stored as scrypt hashes |
| Payslips and Excel | Own PDF and XLSX writers, with an embedded Arabic font |
| Timed work | Durable Object alarm |
| Runtime packages | None. Wrangler is the only development package |

The same `src/` code also runs on Node.js with a local SQLite file. That version is for development
and tests; two small adapters in `cloudflare/` make it run on Cloudflare.

## Folders

| Folder | What is in it |
| --- | --- |
| `src/` | All rules and the API, shared by both versions |
| `public/` | The screens |
| `cloudflare/` | The Worker, the Durable Object, the adapters and the database schema |
| `assets/` | The Arabic font used in payslips |
| `scripts/` | Test runner, schema generator, data preparation |
| `tests/` | Tests, all on made-up data |
| `docs/` | Design, build plan and build reports |

## Run it on your computer

Needs Node.js 22.5 or newer.

```bash
npm install
npm run dev            # Node version with made-up data: http://localhost:4000
npm run cloud:dev      # Cloudflare version, running locally
npm test               # every test, side by side
```

`npm run demo` fills an empty local database with a made-up lab: every department, shift and office,
and a sign-in for each kind of person, the same as a copy made for trying. `npm run dev` fills it with
the plain made-up employees the automated tests count on. The demo
sign-ins of either one are shown on the sign-in screen and exist only there.

After changing the database structure, run `npm run cloud:schema`; a test fails if you forget.

## Deploy

```bash
npx wrangler secret put SESSION_SECRET     # 32 or more random characters
npm run cloud:deploy
```

Deploy outside working hours: it restarts the system for a moment.

## Backup and recovery

- The owner downloads everything as one JSON file from `/api/admin/backup`.
- Cloudflare keeps 30 days of history. `/api/admin/recover` returns to a chosen moment; it works only
  while the `IMPORT_KEY` secret is set. Send `{ "time": "..." }`; the answer holds an `undo` value that
  can be sent back as `{ "bookmark": "..." }`. The moment is approximate: changes made shortly before it
  can be lost too, so check afterwards. History starts a minute or two after the first data is loaded.

## Rules for this repository

It is public. No real employee data, passwords, keys or backups may be committed. Secrets live only in
Cloudflare. `data/`, databases, exports, password lists and backups are ignored by Git.

## Documents

| | |
| --- | --- |
| [docs/SYSTEM.md](docs/SYSTEM.md) | What the system does, who does what, and how it is made |
| [docs/SAFE-CHANGES.md](docs/SAFE-CHANGES.md) | Changing it from another computer without breaking anything (Arabic and English) |

## From a change to the live site

1. Work on a branch and open a pull request. GitHub runs the checks: nothing private, the Worker builds,
   the tests, and every page as every role on a phone and a computer, and say on the run's page which parts the
   change touches.
2. Cloudflare gives the branch a copy of its own, at `https://<branch>-medix-hrm.andrownader.workers.dev`,
   with its own storage and made-up people, whose sign-ins are listed on its sign-in page. Try it there.
3. Merge. Cloudflare deploys `master` to the live site while `cloudflare/auto-deploy.json` says `"live": true`,
   then checks that the site answers.

| Command | What it does |
| --- | --- |
| `npm run changed` | which parts of the system your change touches, and what to take care of |
| `npm run guard` | that, and every check, ending in one clear line |
| `npm run check` | the checks and tests, without a browser |
| `npm run check:browser` | every page, every role (`BROWSER=chrome` uses the installed Chrome) |
| `npx wrangler preview` | makes or updates the copy of the branch you are on |
| `npx wrangler rollback` | puts the version before this one back on the live site |

GitHub's computers run on UTC and the company on Cairo time. A test that reads the computer's own clock passes
in Egypt and fails there: `TZ=UTC npm run check` shows it before the push.
