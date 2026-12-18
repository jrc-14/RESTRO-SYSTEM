# Restro – real-time ordering + kitchen dashboard

Customers order at `/`. Kitchen staff sign in at `/kitchen` and see orders appear live on any device.

Stack: React + Vite, Supabase (Postgres, Realtime, Auth, Row Level Security, pg_cron).

## 1. Manual setup (about 15 minutes)

### A. Create the Supabase project
1. https://supabase.com -> New project (pick a region near you).

### B. Create the database
Open **SQL Editor** and run these files, in order (paste each, click Run):
1. `supabase/migrations/001_schema.sql`
2. `supabase/migrations/002_expiry_cleanup.sql` – needs **pg_cron**. If it errors, go to
   *Database -> Extensions*, enable `pg_cron`, then run it again.
3. `supabase/seed.sql` – sample menu (optional; edit in *Table Editor -> menu_items*).

Verify: *Database -> Publications -> supabase_realtime* should list `orders`; and run
`select * from cron.job;` – you should see `restro-delete-expired-orders`.

### C. Create the kitchen login
1. *Authentication -> Users -> Add user* -> email + password -> tick **Auto Confirm User**.
2. In SQL Editor, authorise that user as staff (use their email):
   ```sql
   insert into public.staff (user_id)
   select id from auth.users where email = 'cook@yourrestaurant.com';
   ```
   Repeat for every staff member. Anyone not in `staff` sees nothing, even if signed in.
3. *Authentication -> Sign In / Providers* -> turn **off "Allow new users to sign up"**
   (extra hardening; the `staff` table already blocks strangers).

### D. Environment variables
Copy `.env.example` to `.env` and fill in from *Project Settings -> API*:
```
VITE_SUPABASE_URL=...
VITE_SUPABASE_ANON_KEY=...   # the anon / publishable key ONLY
```
Never use the `service_role` key anywhere in this project.

### E. Run locally
```
npm install
npm run dev
```
Customer page: http://localhost:5173/ - Kitchen: http://localhost:5173/kitchen

## 2. Deploy
**Vercel:** import the repo (or `vercel`), add the two `VITE_` variables in Project Settings -> Environment Variables, deploy. `vercel.json` handles `/kitchen` routing.
**Netlify:** build command `npm run build`, publish directory `dist`, add the two variables. `public/_redirects` handles routing.
Then, in Supabase *Authentication -> URL Configuration*, set Site URL to your deployed address.

## 3. Test across two devices
1. Phone: open the site, add dishes, fill name + phone, Place order -> note the order ID (RO-XXXXXX).
2. Laptop: open `/kitchen`, sign in. The order is already listed. Place another order on the phone and watch it appear without refreshing (amber pulse, optional chime via "Sound off/on").
3. Tap **Start preparing** on the laptop; open `/kitchen` on a third device - it shows the same status.
4. Turn Wi-Fi off on the laptop: the pill says "Reconnecting…" and a banner appears; turn it on: it re-syncs by itself.
5. Expiry test (SQL Editor): `update orders set expires_at = now() - interval '1 minute' where order_code = 'RO-XXXXXX';`
   The order vanishes from the dashboard at once (RLS hides it), and is physically deleted within a minute (`select count(*) from orders where order_code='RO-XXXXXX'` -> 0).

## 4. How the requirements are met
| Requirement | Implementation |
|---|---|
| Server timestamps, UTC | `created_at` / `expires_at` set by a DB trigger with `now()` (timestamptz); clients cannot set them |
| Exactly 24h expiry | `expires_at = created_at + 24h`; pg_cron deletes expired rows every minute; RLS also hides expired rows so they never show even if cleanup is late |
| No device clock | Dashboard timers use the server clock offset (`server_time()` RPC) |
| Real time, multi-device | Supabase Realtime on `orders`; snapshot reload on every (re)connect, on tab focus, when the network returns, and every 15 s as a fallback |
| Duplicate orders | Button locks while sending + idempotency key; the server returns the original order for a repeated key |
| Server validation | `place_order()` checks name, phone, table, notes, quantities, dish existence/availability; prices come from `menu_items`, never from the browser |
| Privacy | Customers have no read access to `orders`; they only get their own receipt back from `place_order()` |
| Staff-only access | Supabase Auth + `staff` allowlist + RLS; staff can update **only** the `status` column |
| Secrets | Only the anon key is in the frontend |
| Abuse brake | Max 5 orders per phone number per 10 minutes |

## 5. Notes and limits
- Orders are placed by anyone who can reach the site (typical for table ordering). The phone-number limit is a basic brake; for a public deployment consider adding Cloudflare Turnstile / hCaptcha.
- A customer cannot look their order up later or see its status (by design, to protect privacy). Show the order ID and let staff call it out.
- Supabase free projects pause after a week of inactivity; upgrade or keep the project active for a live restaurant.
- Change currency with `VITE_CURRENCY` (default INR).
