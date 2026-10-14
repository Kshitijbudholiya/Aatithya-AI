# Aatithya AI — Admin Panel (mock / demo version)

Front-end only. There is **no backend**: every API call is answered inside the browser by a mock server
(`src/mock/`) that mirrors the real API's routes, roles and response shapes. Demo data (3 branches, ~1,400 calls,
room and table reservations, knowledge base, service health, audit log) is generated relative to today each time the
page loads, so charts and calendars always look current. Changes you make (bookings, KB edits, users, agent
config…) live in memory and reset on reload.

## Run

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # static site in dist/ — host it anywhere (relative paths, hash routing)
```

## Sign in

Use the role buttons on the login page, or type a username with password `admin12345`:
`admin` (Super Admin), `manager` (Branch Manager), `frontdesk` (Front Desk), `analyst` (Analyst).
Each role sees only the pages and branches its permissions allow.

## What is real vs. simulated

- Real in the browser: all pages, role-based access, branch scoping, bookings with overbooking/conflict checks,
  drag-to-move table bookings, charts, date ranges, **Excel export** (a genuine .xlsx built in the browser),
  agent draft → publish → rollback, knowledge-base versions and CSV import.
- Simulated: provider health probes, live calls and their audio (a placeholder tone), and the agent test console
  (it searches the knowledge base instead of calling an LLM).

## Moving to a real backend

The only file that talks to the "server" is `src/api.ts`. Replace its `request()` and `mediaUrl()` with `fetch`
calls to your API (the full Django backend in the other project already implements these routes) and delete
`src/mock/`.

Files: `src/mock/server.ts` (routes), `store.ts` (seed data), `defaults.ts` (roles, agent defaults), `xlsx.ts` (Excel writer).
