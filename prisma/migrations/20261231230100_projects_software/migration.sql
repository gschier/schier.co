-- The software that was written into src/routes/projects.tsx, as projects to
-- edit like any other: its words, links, icons, revenue and order as they
-- were. Only into an empty table, and the rest only before any version is
-- kept, so running this again changes nothing: not what has been edited
-- since, and not what has been deleted.
--
-- The page gave no dates. Those here are what its author's own posts say;
-- where none does, there is none:
--   Yaak             next-stop-yaak (May 2024): released "5 months ago"
--   Kabook!          2020-review: "I launched a new app ReadRally"
--   Platform Pixels  platform-pixels-update-1: "an initial version ... in
--                    late 2013"
--   Insomnia         going-indie-again: "the indie project I started in
--                    2014, grew to $20k MRR, then Sold to Kong in July of
--                    2019"
--   Forkjoy          follow-these-apps-app-changelogs-in-rss (April 2013):
--                    "Last September a small team and I started ForkJoy"
-- "Ongoing" is the five the page said are still maintained.

INSERT INTO "projects" ("id", "position", "slug", "title", "content", "image", "categories", "started", "ended", "ongoing", "status", "website", "revenue", "published")
SELECT v."id", v."position", v."slug", v."title", v."content", '/static/images/projects/' || v."icon" || '.png', ARRAY['Software'], v."started", v."ended", v."ongoing", v."status", v."website", v."revenue", true
FROM (VALUES
    ('prj_software0001', 1, 'yaak', 'Yaak API Client', 'yaak',
     'An app to interact with network APIs',
     '2023', '', true, '', 'https://yaak.app', '$5k/month'),
    ('prj_software0002', 2, 'kabook', 'Kabook!', 'readrally',
     'An app to keep track of the books in your life',
     '2020', '', true, '', 'https://readrally.app', '$50/month'),
    ('prj_software0003', 3, 'code-salad', 'Code Salad', 'codesalad',
     'A website for programming tutorials, projects, and tips!',
     '', '', true, '', 'https://codesalad.dev', '$0/month'),
    ('prj_software0004', 4, 'platform-pixels', 'Platform Pixels', 'platformpixels',
     'A 2D cross-platform adventure game with high difficulty because games are too easy these days.',
     '2013', '', true, '', 'https://platformpixels.com', '$??/month'),
    ('prj_software0005', 5, 'to-read', 'To Read', 'toread',
     'An Android app for tracking the books you want to read. Basically, a to-do list specific to books.',
     '', '', true, '', 'https://play.google.com/store/apps/details?id=com.gregschier.toread', '$100/month ads + IAP'),
    ('prj_software0006', 6, 'insomnia', 'Insomnia', 'insomnia',
     'A cross-platform desktop app to help software developers interact with HTTP-based APIs.' || E'\n\n' || '[Acquired](/blog/indie-to-acquisition)! 🎉',
     '2014', '2019-07', false, 'Acquired', 'https://insomnia.rest', '$20k/month when acquired'),
    ('prj_software0007', 7, 'forkjoy', 'Forkjoy', 'forkjoy',
     'A mobile/web app to help people find the best food in the city. It contained full restaurant menus, prices, etc, and users could upload photos.' || E'\n\n' || 'Shut down because we ran out of funding and couldn’t generate revenue',
     '2012-09', '', false, 'Retired', 'https://www.youtube.com/watch?v=vwnVEIfIfOU', '$0/month'),
    ('prj_software0008', 8, 'victoria-bus', 'Victoria Bus', 'vicbus',
     'An Android app for my hometown of Victoria to access public transit schedules, before Google Maps took over' || E'\n\n' || 'Shut down because Google Maps offered something way better',
     '', '', false, 'Retired', '', '$50/month'),
    ('prj_software0009', 9, 'plans4ramps', 'Plans4Ramps', 'plans4ramps',
     'The first real website I made. I built many BMX ramps growing up made this site to teach others how to do the same. It had step-by-step instructions, materials lists, and 3D renders of each step.' || E'\n\n' || 'Shut down because I lost the code',
     '', '', false, 'Retired', 'https://www.youtube.com/watch?v=GH7L61jILYk', '$40/month ads')
) AS v("id", "position", "slug", "title", "icon", "content", "started", "ended", "ongoing", "status", "website", "revenue")
WHERE NOT EXISTS (SELECT 1 FROM "projects");

-- The one post the page linked to.
INSERT INTO "project_posts" ("project_id", "post_id")
SELECT 'prj_software0006', b."id" FROM "blog_posts" b
WHERE b."slug" = 'indie-to-acquisition'
  AND EXISTS (SELECT 1 FROM "projects" WHERE "id" = 'prj_software0006')
  AND NOT EXISTS (SELECT 1 FROM "project_revisions");

-- Each as it is now is its first version.
INSERT INTO "project_revisions" ("project_id", "number", "saved_at", "action", "slug", "title", "content", "summary", "image", "accent", "categories", "started", "ended", "ongoing", "status", "website", "source_url", "revenue", "published")
SELECT "id", 1, "updated_at", 'baseline', "slug", "title", "content", "summary", "image", "accent", "categories", "started", "ended", "ongoing", "status", "website", "source_url", "revenue", "published"
FROM "projects"
WHERE NOT EXISTS (SELECT 1 FROM "project_revisions");
