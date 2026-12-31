# Security and failures

For: reviewers, and whoever runs ATMOS during the fest. Describes what is built and how each claim was checked. Who may do what is in [PERMISSIONS.md](PERMISSIONS.md).

## What protects what

| Risk | Protection | Checked by |
|---|---|---|
| Someone opens a page or route they should not | The server decides on every request, from the database. Hiding a button is only a convenience | `auth.test.ts`: every route against 13 kinds of user |
| A new route is added without a rule | It cannot be registered without a policy, and the test fails until it is added to a second, hand-written table | `auth.test.ts` |
| A person gives themselves more access | Only Super Admin grants. PostgreSQL also checks who granted, and refuses permissions outside a department's list | `auth.test.ts`, `schema.test.ts` |
| Access lingers after it is removed | Account, session and permissions are read again for each request; open screens leave their live channels | `auth.test.ts`, `auth.spec.ts` |
| A department or club sees another's work | Records are filtered by the caller's own memberships; others get 404 | `auth.test.ts`, `ops.test.ts` |
| A stall sees who paid, or another stall's sales | The stall comes from the session, never the request. No stall response has a name, email, phone or student ID | `payments.test.ts`, `auth.test.ts` |
| A stall takes money | Only the signed-in attendee can approve, for the exact amount the server set. PostgreSQL refuses a stall's account that tries | `payments.test.ts` |
| A payment is repeated or raced | One key per approval, row locks, a balance that cannot go below zero | `payments.test.ts`: many copies at once, two phones, shared items |
| The books are altered | The app's database role cannot change or delete ledger entries or write balances | `schema.test.ts`, `npm run db:check` |
| A forged, altered or copied pass | Two signatures: the server's on the pass, the phone's on each code | `entry.test.ts` |
| A guard's phone is taken | It holds the public key and initials only, can be switched off, and stops by itself within 12 hours | `entry.test.ts`, `offline.spec.ts` |
| A password is guessed | Argon2id; 10 failures for one address and email in 15 minutes | `auth.test.ts` |
| A session is stolen | 15-minute access token held in memory; refresh token in a cookie scripts cannot read, used once. Reuse ends the session | `auth.test.ts` |
| Too many requests | Signed-in people are counted one by one, everyone else by network address, so a shared campus address does not lock people out | `http.test.ts` |
| SQL injection | Every value is a parameter | Code review |
| Script injection | React escapes text; a content security policy blocks outside scripts | Code review |
| A harmful upload | Type is read from the file's bytes, 5 MB limit, random name, access checked on every download | `ops.test.ts` |
| Secrets in logs or errors | Passwords, tokens and cookies are removed from logs. Unexpected errors say only "Something went wrong" | `http.test.ts`, `auth.test.ts` |

## What is not protected

Tell the organisers about these before the fest.

- **A screenshot of a pass works for up to about one minute,** once, if it is used before its owner.
- **Two phones without a connection can each admit the same pass.** It is flagged for DOSH after both reconnect, not prevented.
- **Email addresses are not verified.** Someone can register another student's address. Check a person's identity before giving them department access.
- **No second sign-in step for Super Admin.** Use a long, unique password.
- **Uploaded photos are stored as they are,** including any location the camera added. The people handling a help ticket can open its photo.
- **A malicious guard on shift** can admit someone without scanning.
- **Whoever owns the database** can change anything in it. Keep `MIGRATION_DATABASE_URL` off the running server.
- **No outside security test has been done.**

## When something fails

"Drill" means the failure was caused on purpose against the real server program and the result checked, in `apps/api/test/failures.test.ts`.

| Failure | What people see | What happens to records | Checked |
|---|---|---|---|
| Database stops | "The service is temporarily unavailable" (503). Status page shows it. Gates go on with their offline lists | Unfinished work is undone. Nothing is half-saved | Drill |
| Database returns | Everything works again without a restart, including live updates | Repeating a payment with the same key charges once | Drill |
| Server starts before the database | It starts, reports the database as down and connects when it can | – | Drill |
| Server is killed during payments | The phone does not know the outcome. It asks, or sends the same approval again | Each approval charged exactly once; ledger balances | Drill |
| One database connection drops mid-payment | That payment fails | Nothing charged; repeating works | `payments.test.ts` |
| Phone loses signal while paying | "Checking" until it learns the outcome | The payment finished or it did not; never twice | `payments.test.ts`, `payments.spec.ts` |
| Phone is offline | Payments and SWD refills are refused. **Nothing is kept to send later** | – | `offline.spec.ts` |
| Offline cash refill | Saved on the counter's device with a receipt code; not spendable | Added once after sync, to the shift in which it was taken | `ops.test.ts`, `operations.spec.ts` |
| Live connection drops | "Offline" at the top. Screens reload when it returns | – | `connectivity.spec.ts` |
| Two people change the same thing | One succeeds; the other is told why | – | `ops.test.ts`, `schema.test.ts` |
| Ledger does not add up | DOSM and Super Admin get a critical alert within five minutes | – | `payments.test.ts` |
| Disk for uploads is lost | Photos and posters cannot be opened | All other records are safe | Not tested |

## If it happens at the fest

1. **Site down:** gates keep scanning with their lists. DOSM keeps taking cash refills. Stalls cannot take wallet payments, so agree beforehand what they do instead.
2. **Look at** `/status`, then `/health/ready`, then the server log. Search it for the request ID shown with an error.
3. **Database down:** start it again. ATMOS reconnects by itself.
4. **Money looks wrong:** open **Payments** (reconciliation). Do not edit the database. Mistakes are corrected with a reversal or refund.
5. **Someone's access must stop now:** **Admin → People → Suspend.** It applies to their next request.
6. **Signing key leaked, database restored:** see [DEPLOYMENT.md](DEPLOYMENT.md#recovery).
