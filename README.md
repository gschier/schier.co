# schier.co

Greg's personal site and blog, a TanStack Start app on Railway. See
`AGENTS.md` for how to work in the repo and `BRIEF.md` for every decision.

```sh
docker compose up -d      # local Postgres on 5439
cp .env.example .env
npm install
npm run db:migrate
npm run dev               # http://localhost:3200
```

Dev needs no bucket: images are kept in `.media/`, and one a post uses but
`.media/` lacks is fetched once from `ASSETS_FALLBACK_URL` (the old CDN).

The admin pages are under `/admin`, after signing in at `/login` with a
user from the local database. `/register` makes one while
`REGISTRATION=enable`.

Every save of a post is kept as a version, to compare and go back to:
Versions in the editor, `/admin/versions/{id}`, or in the app. They are in
`post_revisions`, and only a post's deletion deletes them.

## Connecting an app to the MCP

Add `https://schier.co/mcp` to the app (in Claude Code,
`claude mcp add --transport http schier https://schier.co/mcp`). It opens the
site: sign in, check what is asking and where it goes, and press Allow. The
access lasts 30 days, then the app asks again. A client that sends
`MCP_TOKEN` as its bearer works as before.

Only the site's owner can allow an app. The owner is the account marked
`owner` in `users`: the migration marks the one account there is, and an
account made later never is. On a database with none marked (a fresh one),
OAuth is off until one is:

```sql
UPDATE users SET owner = true WHERE email = 'me@example.com';
```

To see what has access, and take it away at once:

```sql
SELECT g.id, c.name, g.redirect_uri, g.used_at, g.token_expires_at
  FROM oauth_grants g JOIN oauth_clients c ON c.id = g.client_id
  WHERE g.token_hash IS NOT NULL AND g.revoked_at IS NULL AND g.token_expires_at > now();
UPDATE oauth_grants SET revoked_at = now() WHERE id = 'oag_...';  -- one app
UPDATE oauth_grants SET revoked_at = now() WHERE revoked_at IS NULL;  -- every app
```

`MCP_OAUTH=disable` turns OAuth off, and every app's access with it;
emptying `MCP_TOKEN` turns that token off. With both, `/mcp` is off.

## Checks

The iPhone app for writing posts is in `native/`, with a README of its own.

`npm run typecheck` and `npm test` check it; the tests make their own
scratch databases on the same Postgres.
