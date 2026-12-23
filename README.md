# KPIcheck

A lightweight shared KPI tracker for staff and administrators. Admins define KPI targets, units, and whether higher or lower values count as meeting the target. Staff enter monthly results and see their status immediately; admins see a team-wide dashboard.

## Run locally

Requires Node.js 22.5 or newer. No third-party packages are needed.

```sh
npm start
```

Open [http://localhost:3000](http://localhost:3000). On first run, create the administrator account (passwords must be at least 12 characters). Sign in as the admin to add KPI targets and staff accounts. Staff then sign in at the same address to enter results.

## Data and deployment

Data is saved to `data/store.json` beside the app. Set `KPICHECK_DATA_FILE` to use another persistent file location and `PORT` to change the listening port. Back up this data file regularly.

For a shared deployment, use a persistent disk, serve the app over HTTPS, and set `NODE_ENV=production` so session cookies are marked Secure. The initial admin setup is only available while the data store has no users. Admins create individual staff accounts; share credentials securely and use unique passwords.

## KPI rules

Each active KPI has a numeric target, unit, and comparison rule:

- **At least**: actual result is greater than or equal to target.
- **At most**: actual result is less than or equal to target.

Results are submitted per calendar month and can be updated. Admin changes to target rules apply to the displayed status for all recorded months.

## Tests

```sh
npm test
```
