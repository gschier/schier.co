-- A post's own accent color (BRIEF.md, Mono and post colors), and the same in
-- each saved version. This only adds: every post and version there is has
-- none, which is the site's own rust, and the site before this one runs on
-- as it did with the columns there.

-- AlterTable
ALTER TABLE "blog_posts" ADD COLUMN     "accent" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "post_revisions" ADD COLUMN     "accent" TEXT NOT NULL DEFAULT '';
