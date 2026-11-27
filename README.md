# PharmaCare – Pharmacy Inventory Management System

HTML + CSS + JavaScript (UI) · Node.js (Backend) · SQLite (Database) · Electron (Desktop Application)

## Run in VS Code

Requirements: Node.js 22.5 or newer.

```bash
npm install
npm start
```

Or press F5 in VS Code, or double-click `start.bat` (Windows).

Run only the backend:

```bash
npm run server
```

## Login Credentials

| Role | Username | Password |
|---|---|---|
| Admin | admin | admin123 |
| Staff | staff | staff123 |

## Database

- Database: `pharmacy.db`
- Prescription photos: `prescriptions/` folder.

## Features

- Role-based login (Admin / Staff).
- Dashboard with 4 cards and alerts.
- Medicine CRUD with batch, expiry and rack/shelf location.
- Generic-name search and alternative suggestions.
- Expired medicine blocking and low-stock warnings.
- POS cart and automatic stock updates.
- Invoice printing and PDF saving.
- Customer ledger and payment receiving.
- Prescription upload and records.
- Sales return management.
- Sales reports with profit and due tracking.