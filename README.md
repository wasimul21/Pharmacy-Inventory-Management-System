# PharmaCare – Pharmacy Inventory Management System

A desktop application for managing a pharmacy: medicines, stock, sales, customers, prescriptions and reports.

**Tech stack:** HTML + CSS + JavaScript (UI) · Node.js (backend) · SQLite (database) · Electron (desktop app)

## Features

- Role-based login (Admin / Staff)
- Dashboard with summary cards and alerts
- Medicine management with batch, expiry date and rack/shelf location
- Generic-name search and alternative medicine suggestions
- Expired medicine blocking and low-stock warnings
- POS cart with automatic stock updates
- Invoice printing and Save as PDF
- Customer ledger and due payment receiving
- Prescription image upload and records
- Sales return management
- Sales reports with profit and due tracking

## Install (for users)

1. Download `PharmaCare Setup 2.0.0.exe` from the **Releases** page of this repository.
2. Run the installer and follow the steps.
3. Open **PharmaCare** from the Desktop or Start Menu.

No separate Node.js installation is needed.

## Default Login

| Role  | Username | Password |
|-------|----------|----------|
| Admin | admin    | admin123 |
| Staff | staff    | staff123 |

> **Change these passwords before using the app in a real pharmacy.**

## Where is my data stored?

When installed, all data is stored here:

```
C:\Users\<your name>\AppData\Roaming\PharmaCare
├── pharmacy.db        (database)
└── prescriptions\     (prescription images)
```

To back up your data, copy this folder. To restore, copy it back.

## Run from source (for developers)

Requirements: Node.js 22.5 or newer.

```bash
npm install
npm start
```

Run only the backend:

```bash
npm run server
```

Windows shortcut: double-click `start.bat`.

## Build the .exe installer

```bash
npm install
npm run dist
```

Or double-click `build.bat`. The installer is created in the `dist` folder as `PharmaCare Setup 2.0.0.exe`.

## Project Structure

```
├── main.js          Electron main process (starts server, opens window)
├── preload.js       Safe bridge between the window and Electron
├── server.js        Node.js backend and SQLite database logic
├── package.json     Dependencies and build settings
├── build.bat        One-click build script (Windows)
├── start.bat        One-click run script (Windows)
└── public/
    ├── index.html   App layout
    ├── style.css    Styling
    └── app.js       Frontend logic
```

## License

MIT