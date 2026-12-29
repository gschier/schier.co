-- Every saved version of every post (BRIEF.md, Saves and versions). This
-- only adds: no post is changed, and the site before this one runs on as it
-- did with the table there. Run whole or not at all.

-- CreateTable
CREATE TABLE "post_revisions" (
    "post_id" VARCHAR(25) NOT NULL,
    "number" INTEGER NOT NULL,
    "saved_at" TIMESTAMP(3) NOT NULL,
    "action" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT '',
    "client" TEXT NOT NULL DEFAULT '',
    "restored" INTEGER,
    "changed" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "image" TEXT NOT NULL,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "date" TIMESTAMP(3) NOT NULL,
    "edited_at" TIMESTAMP(3) NOT NULL,
    "stage" INTEGER NOT NULL,
    "published" BOOLEAN NOT NULL,
    "unlisted" BOOLEAN NOT NULL,
    "media" TEXT[] DEFAULT ARRAY[]::TEXT[],

    CONSTRAINT "post_revisions_pkey" PRIMARY KEY ("post_id","number")
);

-- AddForeignKey
ALTER TABLE "post_revisions" ADD CONSTRAINT "post_revisions_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "blog_posts"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- Each post as it is now is its first version. A save the old site makes
-- after this and before the new one takes over is not lost either: the new
-- one keeps a post as it finds it before changing it
-- (src/server/postHistory.ts).
INSERT INTO "post_revisions" ("post_id", "number", "saved_at", "action", "slug", "title", "content", "summary", "image", "tags", "date", "edited_at", "stage", "published", "unlisted", "media")
SELECT p."id", 1, p."updated_at", 'baseline', p."slug", p."title", p."content", p."summary", p."image", COALESCE(p."tags", ARRAY[]::TEXT[]), p."date", p."edited_at", p."stage", p."published", p."unlisted",
       ARRAY(SELECT m."key" FROM "post_media" m WHERE m."post_id" = p."id" ORDER BY m."position")
FROM "blog_posts" p;
