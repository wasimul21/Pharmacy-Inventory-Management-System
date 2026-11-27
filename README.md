# PharmaCare – Pharmacy Inventory Management System (Desktop)

HTML + CSS + JavaScript (UI) · Node.js (backend) · SQLite (database) · Electron (desktop window)

## Run in VS Code (no browser needed)
Requirements: **Node.js 22.5 or newer** (https://nodejs.org, LTS) and internet for the first install.

    npm install      # one time only (downloads Electron)
    npm start        # opens the PharmaCare desktop window

Or press **F5** in VS Code, or double-click `start.bat` (Windows).

Run only the backend (and open http://localhost:3000 yourself): `npm run server`

| Role  | Username | Password |
|-------|----------|----------|
| Admin | admin    | admin123 |
| Staff | staff    | staff123 |

Database: `pharmacy.db` (auto-created with sample data; delete it to reset).
Prescription photos: `prescriptions/` folder.

## Features
- Role-based login (Admin / Staff), dashboard with 4 cards + alerts
- Medicine CRUD with batch, expiry, rack/shelf location, Rx-required flag
- Generic-name search & alternative suggestion when a brand is unavailable
- Expiry (expired or <30 days) -> red + blocked from sale; Low stock (<10) warning
- POS cart, auto stock minus, invoice print / Save as PDF
- Customer ledger (due / khata) with payment receiving
- Prescription upload (mandatory for Rx medicines) + prescription records page
- Sales return by invoice with stock plus (cash refund or adjust against due)
- Sales report by date range (net of returns, profit, due given/collected)
