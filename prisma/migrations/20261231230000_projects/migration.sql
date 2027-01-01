-- The things on /projects, the posts about them, their photos and their saved
-- versions (BRIEF.md, Things I've made). This only adds: no table there was
-- is changed, and the site before this one runs on as it did beside it.

-- CreateTable
CREATE TABLE "projects" (
    "id" VARCHAR(25) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL DEFAULT '',
    "summary" TEXT NOT NULL DEFAULT '',
    "image" TEXT NOT NULL DEFAULT '',
    "accent" TEXT NOT NULL DEFAULT '',
    "categories" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "started" TEXT NOT NULL DEFAULT '',
    "ended" TEXT NOT NULL DEFAULT '',
    "ongoing" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT '',
    "website" TEXT NOT NULL DEFAULT '',
    "source_url" TEXT NOT NULL DEFAULT '',
    "revenue" TEXT NOT NULL DEFAULT '',
    "published" BOOLEAN NOT NULL DEFAULT false,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_posts" (
    "project_id" VARCHAR(25) NOT NULL,
    "post_id" VARCHAR(25) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_posts_pkey" PRIMARY KEY ("project_id","post_id")
);

-- CreateTable
CREATE TABLE "project_media" (
    "project_id" VARCHAR(25) NOT NULL,
    "key" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_media_pkey" PRIMARY KEY ("project_id","key")
);

-- CreateTable
CREATE TABLE "project_revisions" (
    "project_id" VARCHAR(25) NOT NULL,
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
    "accent" TEXT NOT NULL,
    "categories" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "started" TEXT NOT NULL,
    "ended" TEXT NOT NULL,
    "ongoing" BOOLEAN NOT NULL,
    "status" TEXT NOT NULL,
    "website" TEXT NOT NULL,
    "source_url" TEXT NOT NULL,
    "revenue" TEXT NOT NULL,
    "published" BOOLEAN NOT NULL,
    "media" TEXT[] DEFAULT ARRAY[]::TEXT[],

    CONSTRAINT "project_revisions_pkey" PRIMARY KEY ("project_id","number")
);

-- CreateIndex
CREATE UNIQUE INDEX "projects_slug_key" ON "projects"("slug");

-- CreateIndex
CREATE INDEX "project_posts_post_id_idx" ON "project_posts"("post_id");

-- AddForeignKey
ALTER TABLE "project_posts" ADD CONSTRAINT "project_posts_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "project_posts" ADD CONSTRAINT "project_posts_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "blog_posts"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "project_media" ADD CONSTRAINT "project_media_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "project_revisions" ADD CONSTRAINT "project_revisions_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
