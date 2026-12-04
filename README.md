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
4. To run a manual check with WhatsApp notifications, run `npm run check` or `npm run check:local`.
   To open the date picker yourself, use `MANUAL_NAV=1 npm run check`.

## Cloud (GitHub Actions, free on a public repo)
Add repo secrets: `PORTAL_USERNAME`, `PORTAL_PASSWORD`, `TEXTMEBOT_APIKEY`, `NOTIFY_NUMBERS`, `TARGET_URL`.
Run the workflow once via Actions -> check-tickets -> Run workflow. Public repo: logs are public,
so this code never prints personal data, and no screenshots are uploaded.
Scheduled checks send alerts for newly green dates.

Limits: the portal may block cloud IPs (HTTP 403) or require OTP/CAPTCHA; the script stops rather than bypass them.

## Local background mode (what actually runs)
The portal blocks GitHub-hosted runners (HTTP 403/405), so scheduled GitHub runs are disabled.
`scripts/run-check.sh` runs via launchd on the Mac: every 10 minutes (alerts only when a date is green)
and daily at 20:00 (a "No slots open" confirmation). Use `scripts/run-check.sh manual` to run the wrapper with a confirmation.
Logs: `~/Library/Logs/sabarimala-checker.log`.
Change `StartInterval` in `~/Library/LaunchAgents/com.sabarimala.check.plist` to the desired number of seconds.
Reload the job to apply the new interval.

```sh
launchctl bootout "gui/$(id -u)/com.sabarimala.check"
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/com.sabarimala.check.plist"
```

To stop both automatic jobs, use the following commands. Disabling them keeps them stopped after you sign in again.

```sh
launchctl disable "gui/$(id -u)/com.sabarimala.check"
launchctl disable "gui/$(id -u)/com.sabarimala.daily"
launchctl bootout "gui/$(id -u)/com.sabarimala.check"
launchctl bootout "gui/$(id -u)/com.sabarimala.daily"
```

To restart the periodic job every 5 minutes, set `StartInterval` to 300 and run the following commands.
Use 600 for 10 minutes.

```sh
/usr/libexec/PlistBuddy -c 'Set :StartInterval 300' "$HOME/Library/LaunchAgents/com.sabarimala.check.plist"
launchctl enable "gui/$(id -u)/com.sabarimala.check"
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/com.sabarimala.check.plist"
```

Automatic checks run while the Mac is on and you’re logged in.
