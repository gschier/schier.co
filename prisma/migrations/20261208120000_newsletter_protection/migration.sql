-- Confirmed signup, bounces and complaints, and the signup throttle
-- (BRIEF.md, Newsletter protection). Every subscriber already here gets
-- pending = false from the column's default, so counts as confirmed; no
-- row is otherwise changed.

-- AlterTable
ALTER TABLE "newsletter_subscribers" ADD COLUMN     "confirm_sent_at" TIMESTAMP(3),
ADD COLUMN     "confirm_token" TEXT,
ADD COLUMN     "confirmed_at" TIMESTAMP(3),
ADD COLUMN     "pending" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "soft_bounces" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "suppressed_at" TIMESTAMP(3),
ADD COLUMN     "suppressed_reason" TEXT NOT NULL DEFAULT '';

-- CreateTable
CREATE TABLE "newsletter_signups" (
    "id" SERIAL NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "email" TEXT NOT NULL,
    "client" TEXT NOT NULL,
    "sent" BOOLEAN NOT NULL,
    "held" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "newsletter_signups_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "newsletter_signups_created_at_idx" ON "newsletter_signups"("created_at");

-- CreateIndex
CREATE INDEX "newsletter_signups_email_created_at_idx" ON "newsletter_signups"("email", "created_at");

-- CreateIndex
CREATE INDEX "newsletter_signups_client_created_at_idx" ON "newsletter_signups"("client", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "newsletter_subscribers_confirm_token_key" ON "newsletter_subscribers"("confirm_token");
