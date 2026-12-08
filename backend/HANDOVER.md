# Handover log: branch `feature/office-info`

Covers both repositories: this backend and the React frontend (`College-AI-Project-React`).

**Status:** finished and pushed to GitHub. **Not merged, not deployed, and no SQL has been run on the live database.**
**Last updated:** 2026-12-09 01:12 IST

Adds four pages for the office user (**Infrastructure**, **Scholarship**, **Accreditation**, **NEP Information**), their **View** buttons for the Nodal officer and Principal, their sections in the PDF report, and fixes to the PDF itself.

## Where the code is

| | Backend | Frontend |
|---|---|---|
| Repository | `AisheGasckk/admin-back` | `Ram082004/College-AI-Project-React` |
| Branch | `feature/office-info` | `feature/office-info` |
| Last code commit | `afb3352` (later commits change this file only) | `c46ed2d` |
| Already contains | `main` up to `1366f3d` | `master` up to `26d8667` |
| Merge into | `main` | `master` |

If `main` or `master` has moved past those commits, merge it into the branch first and check the build.

**How it was tested:** on a local copy of the live data (MariaDB 11.4, `DB_MODE=direct`). Not tested on the live server or in bridge mode.

## Deploy checklist (in this order)

1. Export a backup of the live database (Hostinger phpMyAdmin).
2. In phpMyAdmin, run scripts 2 to 5 listed under [Database changes](#database-changes), in that order. Run script 1 first if the live database does not have the Basic Information changes yet.
3. If the live backend runs with `DB_MODE=bridge`, update `aishe-bridge/index.php` (not in either repository) to allow `nep_information`, `nep_programmes`, `accreditation_status`, `accreditation_details`, `scholarship_status`, `scholarship_counts` and `infrastructure_items`. The new code uses `INSERT ... ON DUPLICATE KEY UPDATE` and a `DELETE` with a `NOT EXISTS` subquery, so check that the bridge accepts both. **Bridge mode has not been tested.**
4. Merge `feature/office-info` into `main` (backend) and `master` (frontend).
5. Deploy the backend first, then the frontend.
6. Check: the office user's **Infrastructure**, **Scholarship**, **Accreditation** and **NEP Information** pages load; the Nodal officer and Principal can click **View** on their rows in Office Submission; the Report shows sections **J: Infrastructure**, **K: Scholarships and Fellowships**, **L: Accreditation** and **M: NEP Information** for the chosen year; the downloaded PDF breaks its pages between rows.

Work already on `main` that is not part of this branch has its own needs:

- Basic Information: the `BANK_ENC_KEY` environment variable on the server, for bank details.
- Financial Information (backend `1366f3d`, frontend `26d8667`): its messages ask for `DB-UPDATE-FINANCIAL-2026-12-09.sql` and a new `aishe-bridge/index.php`. Neither file is in this repository. Ask its author.

## Database changes

| Order | Script in `backend/scripts/sql/` | Belongs to | Changes | Local | Live |
|---|---|---|---|---|---|
| 1 | `2026-12-08-basic-information.sql` | Basic Information (already on `main`) | New columns and 3 new tables | Applied | Not in the live export of 2026-12-08 23:27. Check before running. |
| 2 | `2026-12-08-nep-information.sql` | **This branch** | 2 new tables | Applied 2026-12-08 23:53 | **Not run** |
| 3 | `2026-12-09-accreditation.sql` | **This branch** | 2 new tables | Applied 2026-12-09 00:18 | **Not run** |
| 4 | `2026-12-09-scholarship.sql` | **This branch** | 2 new tables | Applied 2026-12-09 00:33 | **Not run** |
| 5 | `2026-12-09-infrastructure.sql` | **This branch** | 1 new table | Applied 2026-12-09 00:47 | **Not run** |

All of these scripts are safe to run twice. Script 1 ends with a check query that should list 34 rows. Scripts 2 to 5 only create new tables; their full SQL is below.

### NEP Information SQL

No existing table is altered. Locking the page adds a row to the existing `office_submission` table with `type = 'NEP Information'` (that column is already `VARCHAR(50)`).

```sql
-- One Yes/No answer per section and academic year.
-- male / female / transgender are used by the 'skill' section only.
CREATE TABLE IF NOT EXISTS nep_information (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  academic_year VARCHAR(20)  NOT NULL,
  section       VARCHAR(20)  NOT NULL COMMENT 'skill, internship, apprenticeship',
  answer        TINYINT(1)   NOT NULL COMMENT '1 = Yes, 0 = No',
  male          INT UNSIGNED NOT NULL DEFAULT 0,
  female        INT UNSIGNED NOT NULL DEFAULT 0,
  transgender   INT UNSIGNED NOT NULL DEFAULT 0,
  updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_nep_section (academic_year, section)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Rows of the internship and apprenticeship tables.
CREATE TABLE IF NOT EXISTS nep_programmes (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  academic_year VARCHAR(20)  NOT NULL,
  section       VARCHAR(20)  NOT NULL COMMENT 'internship, apprenticeship',
  discipline    VARCHAR(3)   NOT NULL,
  credits       INT UNSIGNED NULL     COMMENT 'internship only',
  partner       VARCHAR(255) NULL     COMMENT 'apprenticeship only',
  male          INT UNSIGNED NOT NULL DEFAULT 0,
  female        INT UNSIGNED NOT NULL DEFAULT 0,
  transgender   INT UNSIGNED NOT NULL DEFAULT 0,
  updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_nep_programmes (academic_year, section)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

Undo (deletes everything entered in NEP Information):

```sql
DROP TABLE IF EXISTS nep_programmes;
DROP TABLE IF EXISTS nep_information;
DELETE FROM office_submission WHERE type = 'NEP Information';
```

### Accreditation SQL

No existing table is altered. Locking the page adds a row to `office_submission` with `type = 'Accreditation'`.

```sql
-- "Whether Institution accredited", one answer per academic year.
CREATE TABLE IF NOT EXISTS accreditation_status (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  academic_year VARCHAR(20) NOT NULL,
  accredited    TINYINT(1)  NOT NULL COMMENT '1 = Yes, 0 = No',
  updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_accreditation_year (academic_year)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Rows of the Accreditation Details table. Dropdown values are stored as text,
-- so the choices can change without changing this table.
CREATE TABLE IF NOT EXISTS accreditation_details (
  id             INT AUTO_INCREMENT PRIMARY KEY,
  academic_year  VARCHAR(20)  NOT NULL,
  body           VARCHAR(30)  NOT NULL COMMENT 'Accreditation Body',
  name           VARCHAR(255) NOT NULL,
  score_provided TINYINT(1)   NOT NULL COMMENT '1 = Yes, 0 = No',
  max_score      DECIMAL(8,2) NULL,
  score          DECIMAL(8,2) NULL,
  cycle          VARCHAR(10)  NOT NULL,
  status         VARCHAR(30)  NOT NULL,
  valid_until    DATE         NOT NULL COMMENT 'Date of Accreditation Validity',
  grade          VARCHAR(10)  NOT NULL,
  updated_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_accreditation_details (academic_year)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

Undo (deletes everything entered in Accreditation):

```sql
DROP TABLE IF EXISTS accreditation_details;
DROP TABLE IF EXISTS accreditation_status;
DELETE FROM office_submission WHERE type = 'Accreditation';
```

### Scholarship SQL

No existing table is altered. Locking a tab adds a row to `office_submission` with `type = 'Scholarships'` or `'Fellowships'`.

```sql
-- "Whether Institution maintains scholarships / fellowships data".
CREATE TABLE IF NOT EXISTS scholarship_status (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  academic_year VARCHAR(20) NOT NULL,
  type          VARCHAR(20) NOT NULL COMMENT 'scholarship, fellowship',
  maintained    TINYINT(1)  NOT NULL COMMENT '1 = Yes, 0 = No',
  updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_scholarship_status (academic_year, type)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Student numbers: one row for each line of the table and each category column.
-- The "Total" column on screen is not stored (General + SC + ST + OBC).
CREATE TABLE IF NOT EXISTS scholarship_counts (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  academic_year VARCHAR(20)  NOT NULL,
  type          VARCHAR(20)  NOT NULL COMMENT 'scholarship, fellowship',
  student_group VARCHAR(10)  NOT NULL COMMENT 'TOTAL, PWBD, MUSLIM, OTHER',
  category      VARCHAR(10)  NOT NULL COMMENT 'GEN, EWS, SC, ST, OBC',
  male          INT UNSIGNED NOT NULL DEFAULT 0,
  female        INT UNSIGNED NOT NULL DEFAULT 0,
  transgender   INT UNSIGNED NOT NULL DEFAULT 0,
  updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_scholarship_counts (academic_year, type, student_group, category)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

Undo (deletes everything entered in Scholarships and Fellowships):

```sql
DROP TABLE IF EXISTS scholarship_counts;
DROP TABLE IF EXISTS scholarship_status;
DELETE FROM office_submission WHERE type IN ('Scholarships', 'Fellowships');
```

### Infrastructure SQL

No existing table is altered. Locking the page adds a row to `office_submission` with `type = 'Infrastructure'`.

```sql
-- One row for each item of the form and academic year. A new item on the AISHE
-- form needs only a code change, not a new column.
CREATE TABLE IF NOT EXISTS infrastructure_items (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  academic_year VARCHAR(20) NOT NULL,
  item          VARCHAR(40) NOT NULL COMMENT 'for example playground, library_books, iqac',
  available     TINYINT(1)  NULL COMMENT '1 = ticked or Yes, 0 = not ticked or No, NULL = number only item',
  value         DECIMAL(12,2) NULL COMMENT 'count or measure',
  updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_infrastructure_item (academic_year, item)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

Undo (deletes everything entered in Infrastructure):

```sql
DROP TABLE IF EXISTS infrastructure_items;
DELETE FROM office_submission WHERE type = 'Infrastructure';
```

## What was built: Infrastructure

A new office sidebar page with the four parts of the AISHE Infrastructure form (61 answers), saved per academic year.

- A ticked facility needs a count of at least 1 (Drinking Water may have 0 water coolers). The count box is off until ticked.
- Auditorium capacity and the three library figures open only when the facility is ticked.
- Other number boxes may be left blank.
- Toilets for girls or disabled persons cannot exceed the total.
- The Disaster Management, IQAC and RFID questions must be answered. The three Disaster Management sub-questions apply only on "Yes".
- Save, Lock, unlock, View and the report work as for the other sections. Report section **J: Infrastructure**, in two columns.

The items are listed in `infrastructureController.js` and `infrastructure.js`; change them together. A new item needs no database change.

| Method and path (under `/api/office`) | Body | Purpose |
|---|---|---|
| `GET /infrastructure` | | Items and lock state. Staff may pass `?year=` |
| `POST /infrastructure` | `items` | Save |
| `POST /infrastructure/lock` | | Lock the page |

## What was built: Scholarship

A new office sidebar page with two tabs, **Scholarships** and **Fellowships**, saved per academic year. Both ask whether the institution maintains the data and, for Yes, show the same table as the AISHE portal.

- Columns: General Including EWS, EWS, SC, ST, OBC, each Male / Female / Trans. The Total columns are calculated (General + SC + ST + OBC) and not stored.
- Lines: Total, PwBD, Muslim Minority, Other Minority.
- EWS cannot exceed General, and no line can exceed the Total line.
- Each tab has its own Save and Lock and its own row in Office Submission, with **View** for the Nodal officer and Principal.
- PDF report (Admin): one tick box adds section **K: Scholarships and Fellowships**.

**Why `category_master` is not used:** it has no EWS category, and adding one would put EWS into the existing enrollment and staff dropdowns. Its "General Category" line also means something different from this table's "Total". The lines and columns are listed in `scholarshipController.js` and `scholarship.js`; change them together.

| Method and path (under `/api/office`), `:type` is `scholarship` or `fellowship` | Body | Purpose |
|---|---|---|
| `GET /scholarship/:type` | | Answer, numbers and lock state. Staff may pass `?year=` |
| `POST /scholarship/:type` | `maintained`, `counts` | Save |
| `POST /scholarship/:type/lock` | | Lock the tab |

## What was built: Accreditation

A new office sidebar page, saved per academic year: "Whether Institution accredited" (Yes / No) and, for Yes, a table of accreditations.

| Field | Choices (taken from the AISHE portal) |
|---|---|
| Accreditation Body | National Assessment and Accreditation Council, Indian Council of Agricultural Research, Others |
| Name | Free text |
| Is Score Provided | Yes, No |
| Maximum Score, Score | Required only when a score is provided. Up to 2 decimals, Score not above Maximum |
| Cycle of Accreditation | Cycle 1 to Cycle 5 |
| Status of Accreditation | Valid, Invalid |
| Date of Accreditation Validity | Date |
| Grade | A++, A+, A, B++, B+, B, C, D |

The choices are listed in both `accreditationController.js` and `accreditation.js`; change them together.

- **Save** replaces all rows for the year in one step (at most 20). Saving "No" removes them, after a confirmation.
- **Lock** needs a saved page with no unsaved changes. Only the office user can lock; the Nodal officer unlocks from Office Submission. Principal access is view-only.
- Nodal officer and Principal: **View** on the Accreditation row in Office Submission.
- PDF report (Admin): an "Accreditation" tick box adds section **L: Accreditation**.

| Method and path (under `/api/office`) | Body | Purpose |
|---|---|---|
| `GET /accreditation` | | Answer, rows and lock state. Staff may pass `?year=` |
| `POST /accreditation` | `accredited`, `rows` | Save |
| `POST /accreditation/lock` | | Lock the page |

## What was built: NEP Information

A new office sidebar page with three Yes/No sections, saved per academic year.

| Section | When the answer is Yes |
|---|---|
| Skills offered in collaboration with industry | Male, female and transgender counts |
| Internship degree programme | One or more rows: discipline, credits, counts |
| Apprenticeship embedded programme | One or more rows: discipline, partner industry, counts |

Rules:

- Skill "Yes" needs a total above zero. Internship or apprenticeship "Yes" needs at least one row.
- Submitting "No" deletes that section's rows.
- Deleting the last row of a "Yes" section removes its answer, so it must be submitted again.
- Lock is allowed once all three sections are submitted. Only the office user can lock.
- While locked, saves return `423`. The Nodal officer unlocks from Office Submission.
- Principal access is view-only.

**Admin and Principal view:** in **Office Submission**, the NEP Information row has a **View** button that shows the answers, rows, totals and lock state below the table, for the academic year chosen on that screen. Read-only; there is no separate menu item.

**PDF report (Admin):** a "NEP Information" tick box adds section **M: NEP Information** for the report's academic year. Figures are printed only for sections submitted with "Yes".

### API (all under `/api/office`)

| Method and path | Body | Purpose |
|---|---|---|
| `GET /nep` | | Answers, rows and lock state for the current year. Staff may pass `?year=` for another year |
| `POST /nep/answer` | `section`, `answer`, and for skill: `male`, `female`, `transgender` | Submit a section |
| `POST /nep/programmes` | `section`, `discipline`, `credits` or `partner`, counts | Add a row |
| `PUT /nep/programmes/:id` | Same as above | Update a row |
| `DELETE /nep/programmes/:id` | | Delete a row |
| `POST /nep/lock` | | Lock the page |

## What was built: PDF report fixes

These change the whole report, including the sections that were already on `master`.

- **Size:** `compress: true`; the file went from about 90 MB to a few MB at the same resolution.
- **Page breaks:** `pageBreaks.js` chooses where each page ends, so rows and staff records are not split and headings stay with their tables. Some pages therefore end with blank space. To keep another block on one page, give it `pageBreakInside: "avoid"`.
- **Text position:** text was drawn too low. `pdfdownload.js` now overrides Tailwind's `img { display: block }` while the page is captured.

## Local testing (optional)

Put `REACT_APP_API_URL=http://localhost:5000` in the frontend's `.env.development.local` to send API calls to a local backend (`src/utils/localApi.js`). Without it, and in production builds, the frontend calls the live server as before.

## Existing files touched (watch for merge conflicts)

| Repository | File | Change |
|---|---|---|
| Backend | `office-backend/route/officeRoute.js` | Six NEP routes; three each for Accreditation, Scholarship and Infrastructure |
| Frontend | `src/office/frontend/OfficeDashboard.js` | Four sidebar buttons and pages; `min-w-0` on the content area so wide tables scroll inside it |
| Frontend | `src/Admin-Frontend/components/officesubmission.js` | "Infrastructure", "Scholarships", "Fellowships", "Accreditation" and "NEP Information" submission types and View buttons |
| Frontend | `src/principle/frontend/principleofficesubmission.js` | "Infrastructure", "Scholarships", "Fellowships", "Accreditation" and "NEP Information" submission types and View buttons |
| Frontend | `src/Admin-Frontend/template/pdfdownload.js` | Infrastructure, Scholarship, Accreditation and NEP tick boxes and data; compressed PDF; pages broken between rows; text position fix |
| Frontend | `src/Admin-Frontend/template/PdfReportTable.js` | Includes the Infrastructure, Scholarship, Accreditation and NEP sections |
| Frontend | `src/index.js` | Loads the local testing switch |

New files: `office-backend/controllers/nepController.js`, the NEP SQL script, `src/office/frontend/nep_information.js`, `src/Admin-Frontend/components/nepview.js`, `src/Admin-Frontend/template/PdfReportNep.js`, `src/utils/localApi.js`, `accreditationController.js`, the Accreditation SQL script, `src/office/frontend/accreditation.js`, `src/Admin-Frontend/components/accreditationview.js`, `src/Admin-Frontend/components/viewpanel.js`, `src/Admin-Frontend/template/PdfReportAccreditation.js`, `scholarshipController.js`, the Scholarship SQL script, `src/office/frontend/scholarship.js`, `src/Admin-Frontend/components/scholarshipview.js`, `src/Admin-Frontend/template/PdfReportScholarship.js`, `infrastructureController.js`, the Infrastructure SQL script, `src/office/frontend/infrastructure.js`, `src/Admin-Frontend/components/infrastructureview.js`, `src/Admin-Frontend/template/PdfReportInfrastructure.js`, `src/Admin-Frontend/template/pageBreaks.js`.

## Open items

- [ ] Confirm the discipline names against the AISHE portal dropdown. The names in `nep_information.js` were written from the backend's 22 codes.
- [ ] Every field of an accreditation row is required, including Grade (the portal's list stops at D). Confirm this suits ICAR and Others.
- [ ] Choosing "Yes" for IQAC or RFID may open more boxes on the AISHE portal. The form copy used here showed none.
- [ ] The Financial Information page cannot be tested locally until its SQL script is available.

Found in the existing report (on `master`, not changed by this branch):

- [ ] The academic year list is fixed in code (2024-2025 to 2026-2027) and opens on 2024-2025.

## Change log (newest first)

### 2026-12-09 01:12 IST: Pushed for handover
- **Commits:** this file only. Both `feature/office-info` branches pushed to GitHub.
- **Done:** final handover notes. `main` and `master` were not changed.
- **SQL:** none.
- **Tested:** SQL in this file compared with the four scripts; backend files pass a syntax check; the frontend production build compiles.

### 2026-12-09 01:09 IST: PDF report page breaks and text position
- **Commits:** frontend `c46ed2d`
- **Done:** New `pageBreaks.js` chooses where each page ends, so table rows and staff records are not split and headings stay with their tables. Also fixed text being drawn too low in the PDF: Tailwind's `img { display: block }` upsets how `html2canvas` measures fonts, so `pdfdownload.js` overrides it while capturing. The Infrastructure tables use a tighter line height and stay on one page.
- **SQL:** none.
- **Tested:** both years downloaded locally (2024-2025: 14 pages, was 13; 2025-2026: 7 pages). No row or small table cut.

### 2026-12-09 00:55 IST: Smaller PDF report
- **Commits:** frontend `bf952b0`
- **Done:** `compress: true` in `pdfdownload.js`. Page images are now stored with lossless compression: same resolution, 1.3 MB for 6 pages in local testing (about 90 MB before).
- **SQL:** none.
- **Tested:** PDF download (14 s) and the last page rendered from the file.

### 2026-12-09 00:51 IST: Merged `master` into the frontend branch
- **Commits:** frontend `fcadf62` (brings in `26d8667`, the Financial Information screens)
- **Done:** three files conflicted; kept both sides. `master` re-lettered the report (Non-Teaching Staff is now I), so Infrastructure, Scholarships, Accreditation and NEP are now J, K, L and M.
- **SQL:** none from this branch.
- **Tested:** build; office menu and this branch's four pages; Office Submission rows; report headings. The Financial Information page returns "database is not updated" locally, as its script is not in the repository.

### 2026-12-09 00:50 IST: Infrastructure
- **Commits:** backend `afb3352`, frontend `72693a8`
- **Done:** office page, API, lock and unlock, View in Office Submission, report section.
- **SQL:** `2026-12-09-infrastructure.sql` (1 new table), applied locally at 00:47.
- **Tested:** API validation, lock, unlock and role limits. In the browser, the office page, View for Nodal officer and Principal, report preview and PDF download. The frontend production build compiles.

### 2026-12-09 00:39 IST: Scholarship
- **Commits:** backend `00698c6`, frontend `dc90e96`
- **Done:** office sidebar page with Scholarships and Fellowships tabs, API, lock and unlock, View in Office Submission, report section I (Accreditation moves to J, NEP to K).
- **SQL:** `2026-12-09-scholarship.sql` (2 new tables), applied locally at 00:33.
- **Tested:** API validation, lock, unlock and role limits. In the browser, both tabs, View for Nodal officer and Principal, report preview and PDF download. The frontend production build compiles.

### 2026-12-09 00:25 IST: Merged `main` into the backend branch
- **Commits:** backend `df838fb` (brings in `1366f3d`, the Financial Information API)
- **Done:** `officeRoute.js` conflicted because both sides added routes at the same place; kept both.
- **SQL:** none from this branch. The Financial Information script is not in the repository and was not applied locally.
- **Tested:** the backend starts and the Accreditation API checks pass. Financial Information was not tested.

### 2026-12-09 00:25 IST: Accreditation
- **Commits:** backend `5edba37`, frontend `dfea5a7`
- **Done:** office sidebar page, API, lock and unlock, View in Office Submission, report section I (NEP moves to J).
- **SQL:** `2026-12-09-accreditation.sql` (2 new tables), applied locally at 00:18.
- **Tested:** API validation, lock, unlock and role limits. In the browser, the office page, View for Nodal officer and Principal, report preview and PDF download. The frontend production build compiles.

### 2026-12-09 00:14 IST: NEP inside Office Submission and in the PDF report
- **Commits:** backend `84abf2f`, frontend `649c27d`
- **Done:** View button on the NEP row for Nodal officer and Principal; separate menu items removed; NEP section in the report.
- **SQL:** none.
- **Tested:** View, unlock and lock on the Admin screen, Principal view, report preview for two years and with NEP unticked, PDF download. The frontend production build compiles.

### 2026-12-09 00:08 IST: Merged `master` into the branch
- **Commits:** frontend `baeb50b` (brings in `8e78d6f`, the Basic Information screens)
- **Done:** four files conflicted. Kept `master`'s dashboards and added "NEP Information" to its submission types. `master` has its own version of the Unlock button fix, which replaced `435176d`.
- **SQL:** none.
- **Tested:** the Basic Information screens open for office, Nodal officer and Principal against the local backend.

### 2026-12-09 00:05 IST: NEP view for Admin and Principal
- **Commits:** backend `d1a6426`, frontend `e044343`
- **Done:** read-only NEP Information screen in both dashboards, including earlier academic years.
- **SQL:** none.
- **Tested:** both screens in the browser, the year list with temporary data for a second year, and API role limits. The frontend production build compiles.

### 2026-12-09 00:01 IST: Unlock button fix and browser testing
- **Commits:** frontend `435176d`
- **Done:** on the Admin Office Submission screen the button always said "Lock", so locked submissions could not be unlocked there. This affected Teaching Staff, Non-Teaching Staff and Department Enrollment too, and was already on `master`.
- **SQL:** none.
- **Tested in the browser:** all three NEP sections submitted with "Yes" and the page locked; Admin and Principal see the NEP row; Admin unlock and lock again.

### 2026-12-08 23:58 IST: NEP Information
- **Commits:** backend `b870c3b`, frontend `1509483`
- **Done:** office sidebar page, API, lock and unlock.
- **SQL:** `2026-12-08-nep-information.sql` (2 new tables), applied locally at 23:53.
- **Tested:** API checks for add, update, delete, "No", validation, lock, Admin unlock and role limits. In the browser, the internship section (add and submit). The frontend production build compiles.

### 2026-12-08 23:58 IST: Local testing switch
- **Commits:** frontend `91c78c4`
- **Done:** setting `REACT_APP_API_URL=http://localhost:5000` in `.env.development.local` sends API calls to a local backend. Without it nothing changes, and the production build still calls the live server.
- **SQL:** none.

### 2026-12-08 23:20 IST: Branches and local setup
- **Commits:** none. Branched from frontend `ac0f11c` and backend `830059a`.
- **Done:** local database loaded from a live export taken at 23:27.
- **SQL:** `2026-12-08-basic-information.sql` applied to the local database only (23:44).

## Adding an entry

Add one at the top of the change log for every commit, and update "Last updated". For a SQL change, also add a row to the Database changes table.

```
### YYYY-MM-DD HH:MM IST: short title
- **Commits:** backend `hash`, frontend `hash`
- **Done:**
- **SQL:** script name and what it changes, or "none"
- **Tested:**
```
