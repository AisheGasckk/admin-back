# Handover log: branch `feature/office-info`

Covers both repositories: this backend and the React frontend (`College-AI-Project-React`).

**Status:** in progress. Tested on a local setup only. **Not pushed, not merged, not deployed.**
**Last updated:** 2026-12-09 00:14 IST

## Deploy checklist (in this order)

1. Export a backup of the live database (Hostinger phpMyAdmin).
2. Run the SQL scripts listed under [Database changes](#database-changes) in phpMyAdmin.
3. If the live backend runs with `DB_MODE=bridge`, update `aishe-bridge/index.php` (not in either repository) to allow `nep_information` and `nep_programmes`. The new code uses `INSERT ... ON DUPLICATE KEY UPDATE` and a `DELETE` with a `NOT EXISTS` subquery, so check that the bridge accepts both. **Bridge mode has not been tested.**
4. Merge `feature/office-info` into `main` (backend) and `master` (frontend).
5. Deploy the backend first, then the frontend.
6. Check: the office user's **NEP Information** page loads; the Nodal officer and Principal can click **View** on the NEP row in Office Submission; the Report shows section **I: NEP Information** for the chosen year.

The Basic Information work already on `main` (not part of this branch) also needs the `BANK_ENC_KEY` environment variable on the server for bank details.

## Database changes

| Order | Script in `backend/scripts/sql/` | Belongs to | Changes | Local | Live |
|---|---|---|---|---|---|
| 1 | `2026-12-08-basic-information.sql` | Basic Information (already on `main`) | New columns and 3 new tables | Applied | Not in the live export of 2026-12-08 23:27. Check before running. |
| 2 | `2026-12-08-nep-information.sql` | **This branch** | 2 new tables | Applied 2026-12-08 23:53 | **Not run** |

Both scripts are safe to run twice.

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

### Undo (only if needed)

This deletes everything entered in NEP Information.

```sql
DROP TABLE IF EXISTS nep_programmes;
DROP TABLE IF EXISTS nep_information;
DELETE FROM office_submission WHERE type = 'NEP Information';
```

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

**PDF report (Admin):** a "NEP Information" tick box adds section **I: NEP Information** for the report's academic year. Figures are printed only for sections submitted with "Yes".

### API (all under `/api/office`)

| Method and path | Body | Purpose |
|---|---|---|
| `GET /nep` | | Answers, rows and lock state for the current year. Staff may pass `?year=` for another year |
| `POST /nep/answer` | `section`, `answer`, and for skill: `male`, `female`, `transgender` | Submit a section |
| `POST /nep/programmes` | `section`, `discipline`, `credits` or `partner`, counts | Add a row |
| `PUT /nep/programmes/:id` | Same as above | Update a row |
| `DELETE /nep/programmes/:id` | | Delete a row |
| `POST /nep/lock` | | Lock the page |

## Existing files touched (watch for merge conflicts)

| Repository | File | Change |
|---|---|---|
| Backend | `office-backend/route/officeRoute.js` | Six NEP routes |
| Frontend | `src/office/frontend/OfficeDashboard.js` | Sidebar button and page |
| Frontend | `src/Admin-Frontend/components/officesubmission.js` | "NEP Information" submission type and View button |
| Frontend | `src/principle/frontend/principleofficesubmission.js` | "NEP Information" submission type and View button |
| Frontend | `src/Admin-Frontend/template/pdfdownload.js` | NEP tick box and data |
| Frontend | `src/Admin-Frontend/template/PdfReportTable.js` | Includes the NEP section |
| Frontend | `src/index.js` | Loads the local testing switch |

New files: `office-backend/controllers/nepController.js`, the NEP SQL script, `src/office/frontend/nep_information.js`, `src/Admin-Frontend/components/nepview.js`, `src/Admin-Frontend/template/PdfReportNep.js`, `src/utils/localApi.js`.

## Open items

- [ ] Confirm the discipline names against the AISHE portal dropdown. The names in `nep_information.js` were written from the backend's 22 codes.

Found in the existing report (on `master`, not changed by this branch):

- [ ] The downloaded PDF is very large: about 75 MB for 5 pages in local testing, about 90 MB with the NEP page. Each page is saved as an uncompressed image.
- [ ] Section letters **D** and **E** are each used twice (Residential Facility and Bank Details, then Enrollment and Examination).
- [ ] The academic year list is fixed in code (2024-2025 to 2026-2027) and opens on 2024-2025.

## Change log (newest first)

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
