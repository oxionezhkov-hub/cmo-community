# CMO Ядро

The production Worker is `cmo-razbory`. Public registration starts in a private bot conversation through `https://t.me/cmo_razbory_bot?start=yadro_events` (the next three meetings) or `https://t.me/cmo_razbory_bot?start=yadro_event_<id>` (one meeting). Copy either link under **Встречи**. Owner previews continue to use `yadro_test`. The event, CRM and dialog administration page is `/yadro-admin`. Browser access requires approval by the Telegram owner. The cabinet button opens the established `/app`.

## Verify and release

Use Node 22.13+ and the pinned tools in the repository.

```sh
npm ci
npm run test:yadro
npm run check:worker
```

The first two commands run locally. The Wrangler dry run reads the currently deployed Worker using `CLOUDFLARE_API_TOKEN` with Workers Read for the configured account. It assembles the artifact under ignored `.wrangler/yadro-release/`. The GitHub workflow runs local tests on pull requests and pushes without production credentials. Deploying is a separate operator action.

For an authorized release, use a token with Workers edit access and D1 permissions. Apply the additive D1 migrations before publishing. Existing tables are retained. The migration commands do not copy any production CRM or participant data into Git.

```sh
npm run migrate:yadro
npx wrangler deploy
```

The Worker retains its existing KV, AI, D1, Durable Object and service bindings. Telegram and payment secrets stay in Cloudflare. The minute trigger delivers reminders for active public registrations and the owner test alongside the established schedules. After a meeting, the owner can mark attendance or a no-show under **Встречи → Записи**. The preset simulations do not enqueue messages for other people.

## Why the build reads the active Worker

The historical root `worker.js` in Git predates the deployed AI Sprint and moderation changes. Publishing that entry point alone would replace those changes. The Wrangler build reads the exact active version by its Cloudflare UUID, retains its modules and rebuilds the modules maintained here. It adds the authenticated browser-login hook immediately before CRM message journaling if the deployed baseline still lacks that hook. It preserves the pre-existing owner screen module for compatibility.

The build checks the deployment has one active version, that version remains active during assembly, and the bindings, cron schedules and integration points match. Unpromoted preview builds can have higher version numbers and are ignored. If a checked-in legacy runtime file listed in `legacy-source.json` changes, the build fails before it can silently omit the edit. To remove the overlay, reconcile the current live AI Sprint, moderation and other runtime sources into the repository, verify routing, bindings and schedules against production, then restore a normal source-based Wrangler entry point. Regenerating the hashes alone does not integrate an edit. Coordinate releases so a separate production deployment does not race the upload.

To inspect a privately saved production multipart export offline, use a new temporary directory. Keep both the export and the result out of Git.

```sh
node yadro/release.mjs --snapshot /tmp/cmo-worker.multipart --out /tmp/cmo-worker-check
```

## Source map

- `owner-preview/test.js` and `owner-preview/funnel.js` handle owner-only event links, registration, followups and calendar links.
- `owner-preview/reminders.js` implements per-run D1 claims for the three event reminders.
- `admin-v2.mjs`, `admin-v2.html` and `admin-login.mjs` serve the event editor, CRM, attachments and password login with a persistent 30-day browser session. Apply 0012_admin_password.sql and populate row 1 with a fresh random salt (UTF-8) and a PBKDF2-SHA256 verifier (100000 iterations, 32 bytes in lowercase hex). Rotate the salt with each password change to revoke existing sessions.
- `crm-history.mjs` journals Telegram activity using the shared D1 database.
- `backfill-crm.mjs` provides the historical KV-to-CRM import. Its default mode reports counts without writing.
- `migrations/` contains the owner test, CRM, reminders and browser session schemas. Event entries and links are maintained through the live administration interface.
