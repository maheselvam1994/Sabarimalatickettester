# Sabarimala slot checker

Opens the Virtual-Q calendar and sends a WhatsApp message via TextMeBot when a date in
`WATCH_START..WATCH_END` (default 10–15 Jan 2027) turns green, as a HIGH PRIORITY message. Manual checks also send “No slots open (no green dates)”
each time the entire watched range is verified and no date is available.

## Local test
1. `npm install && npx playwright install chromium`
2. `cp .env.example .env` and fill it in (`.env` is git-ignored).
3. First run, to see the calendar and tune selectors:
   `HEADED=1 MANUAL_NAV=1 npm run inspect`
   Complete login if prompted, open Virtual-Q, click Select Date, and press Enter. It prints detected cells and saves
   `artifacts/` (git-ignored).
4. To run a manual check with WhatsApp notifications, run `HEADED=1 npm run check:local`.
   To open the date picker yourself, use `HEADED=1 MANUAL_NAV=1 npm run check:local`.

## Cloud (GitHub Actions, free on a public repo)
Add repo secrets: `PORTAL_USERNAME`, `PORTAL_PASSWORD`, `TEXTMEBOT_APIKEY`, `NOTIFY_NUMBERS`, `TARGET_URL`.
Run the workflow once via Actions -> check-tickets -> Run workflow. Public repo: logs are public,
so this code never prints personal data, and no screenshots are uploaded.
Scheduled checks send alerts for newly green dates.

Limits: the portal may block cloud IPs (HTTP 403) or require OTP/CAPTCHA; the script stops rather than bypass them.

## Local background mode (what actually runs)
The portal blocks GitHub-hosted runners (HTTP 403/405), so scheduled GitHub runs are disabled.
`scripts/run-check.sh` runs via launchd on the Mac: every 15 minutes (alerts only when a date is green)
and daily at 20:00 (a "No slots open" confirmation). Logs: `~/Library/Logs/sabarimala-checker.log`.
Stop: `launchctl bootout gui/$(id -u)/com.sabarimala.check` (and `.daily`). The Mac must be on and logged in.
