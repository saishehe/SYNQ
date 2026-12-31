# Testing

For: developers and reviewers. What is tested, how to run it, and the last results. Feature by feature status is in [IMPLEMENTATION_STATUS.md](../IMPLEMENTATION_STATUS.md).

## Run

```bash
npm run typecheck
npm test              # rules, database, access, money, failures; about 30 s
npm run test:e2e      # whole journeys in Chrome, desktop and phone size; about 2.5 min
npm run test:load     # speed under load; about 15 s
```

All but the first **erase `atmos_test`**, never `atmos_dev`. Run them one after another, not together.

## Last results: 31 Dec 2026

| Check | Result |
|---|---|
| Typecheck | Passed |
| API, database, access, money and failures | 207 passed, 0 failed |
| Web rules, with map directions | 38 passed, 0 failed |
| Browser journeys, desktop and phone size | 126 passed, 0 skipped, in one run of 2.4 minutes |
| Load | 0 failed actions |

## Speed of the campus map

Measured in Chrome on the Apple M4 laptop, with a moving route on screen: 60 frames a second at both sizes, also with the processor slowed four times. The view is drawn in at most 73 steps a frame, and not at all while nothing moves. The 3D part is a separate 250 KB download. **A real mid-range phone was not tried:** slowing the processor does not slow the graphics chip.

## Speed under load

Measured by `npm run test:load` on an Apple M4 laptop with 10 cores and 16 GB, which also ran the database and the thousand simulated phones. **It is not a measurement of your host or of campus Wi-Fi.** Run it again on the chosen server.

5,000 accounts, 1,000 live screens open throughout:

| Action | At once | Done, failed | Half within | 95% within |
|---|---|---|---|---|
| Sign in | 20 | 100, 0 | 88 ms | 143 ms |
| Open attendee screens | 50 | 8,000, 0 | 15 ms | 42 ms |
| Add an SWD refill | 10 | 300, 0 | 7 ms | 13 ms |
| Pay one busy stall | 50 | 300, 0 | 73 ms | 92 ms |
| Open a pass for the first time | 20 | 400, 0 | 59 ms | 98 ms |
| Scan at a gate | 8 | 400, 0 | 12 ms | 30 ms |
| Emergency alert reaches a live screen | 1,000 | 1,000, 0 | 207 ms | 256 ms |
| That screen shows it | 1,000 | 1,000, 0 | 708 ms | 981 ms |

The ledger balanced afterwards. The last row includes a random wait of up to 0.8 s, added so that every phone does not ask at once.

## How the browser tests work

They use the built app in production mode, on its own port, with a rebuilt database. Every person in a journey has a separate window. Most set-up goes through the same API the screens use; the steps being tested are done by clicking and typing.

| File | Journeys |
|---|---|
| `auth.spec.ts` | Registration, each role's dashboard, giving and removing access while the person is signed in |
| `journeys.spec.ts` | Public home page; room and equipment requests; a pro-show from quota to gate; cash and SWD refills; a guest's room; announcements; queues |
| `operations.spec.ts` | Club event approval; pro-show refusal and approval; workflow builder; help ticket with photo; emergency alert; offline cash; every screen of every role at both sizes |
| `payments.spec.ts` | Paying a stall, receipts, refunds, dropped connections |
| `entry.spec.ts`, `camera.spec.ts` | Ticket to gate, rotating code, invited artist, school group, scanning with a simulated camera |
| `offline.spec.ts` | See [OFFLINE_TEST.md](OFFLINE_TEST.md) |
| `campus.spec.ts` | Search, place details and directions in 3D and 2D; phones without 3D; what each role sees; a guest's way to their hostel; routes kept by DOSH; no connection |
| `command.spec.ts` | Live figures, department views, alerts, who may open it |

## Not tested

- Real phones, real cameras in poor light, and Safari on iPhone.
- Campus Wi-Fi, and more than 1,000 live screens.
- A public host: HTTPS, its proxy and its own backups.
- Screen readers. Labels, keyboard focus and contrast were built in, but no audit was done.
- Outside security testing.
