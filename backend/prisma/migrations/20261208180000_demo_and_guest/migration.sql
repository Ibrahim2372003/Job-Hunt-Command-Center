-- Demo and guest mode: a throwaway account per demo visitor, and one shared
-- read-only showcase account that guest sessions read from. Both are ordinary
-- User rows, so the existing per-user ownership checks keep them apart.

-- IF NOT EXISTS keeps this safe on a database whose tables came from
-- `prisma db push` rather than from the migrations.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "isDemo" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "isShowcase" BOOLEAN NOT NULL DEFAULT false;
