# Offline test

For: judges and testers. The ten mandatory steps from section 20 of the specification, how they are tested automatically, and how to repeat them by hand.

## Result

Run on 30 Dec 2026 in Chrome with separate browser windows acting as phones, at desktop and phone size. **It has not yet been done with real phones, or in Safari on an iPhone.** Do that before the fest, using the steps below.

| # | Step | Result | Automatic test |
|---|---|---|---|
| 1 | Go offline | Passed. The app also reopens from nothing | `offline.spec.ts`, "an offline guard phone admits listed passes once…" |
| 2 | Scan a valid pass | Passed: **Admit**, "Decided by this phone" | Same |
| 3 | Scan a fake pass | Passed: refused | `entry.test.ts`, "reaches the same decision as the server, for every kind of code" (forged, altered, unknown key, wrong day). The browser test covers an old code and a genuine pass that is not on the list |
| 4 | Scan the same pass again | Passed: **Refuse**, "All entries on this pass are used", also after closing the app | `offline.spec.ts`, same test |
| 5 | Reconnect | Passed. The last result stays on screen | Same |
| 6 | Sync records | Passed: all five scans sent, 0 waiting | Same |
| 7 | Sync again | Passed: nothing is sent a second time | Same |
| 8 | Confirm idempotency | Passed: scans sent many times, several at once, are stored once | `entry.test.ts`, "syncs each scan once…" |
| 9 | Duplicate across devices | Passed: two offline phones admit one pass; one clash is recorded | `offline.spec.ts`, "one pass admitted by two offline phones…" |
| 10 | Clash shown to DOSH and Admin | Passed: both see it, and it keeps the reviewer's reason | Same |

Also tested: wallet payments and SWD refills are refused offline and nothing is sent later; without a list a phone admits nobody; cash taken offline is added once.

## Run the automatic tests

```bash
npx playwright test offline
```

This erases the test database, never your development one. It takes under a minute.

## Do it by hand with two or three phones

**You need:** an HTTPS address for the app (cameras and offline use do not work without it), one attendee phone, and two guard phones for steps 9 and 10.

**Before:**

1. As DOSH, under **Gates**: add a fest day covering now, two gates that admit students, a scanner group at each, and an entry window. Open both gates and assign a different guard to each for now.
2. As a student, open **Passes → Show pass** with a connection.
3. On each guard phone, sign in, name the phone and press **Use this phone to scan**. Wait for "Works offline until".

**Then:**

| # | Do | Expect |
|---|---|---|
| 1 | Put guard phone A in aeroplane mode, close the app and open it again | The gate still shows; "Offline" at the top |
| 2 | Scan the student's code | **Admit**, category and initials, "1 waiting to sync" |
| 3 | Scan any other QR code, then a photo of the student's code more than a minute old | **Refuse** both times |
| 4 | Scan the student's live code again | **Refuse**: all entries used |
| 5–6 | Leave aeroplane mode | "Syncing", then "Sync completed", 0 waiting |
| 7–8 | Turn aeroplane mode on and off again. As DOSH, look at **Footfall and scans** | Nothing new; each scan is listed once |
| 9 | With a **new** student, put both guard phones in aeroplane mode and scan that student on each | Both say **Admit**. No offline system can prevent this |
| 10 | Reconnect both. Open **Gates → Entries to review** as DOSH and as Super Admin | One entry to review, showing both gates, times and phones |

**Write down:** phone model, browser, how long a scan takes, and whether it works in sunlight and at low screen brightness.
