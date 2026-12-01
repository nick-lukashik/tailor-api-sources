-- Links are read on https only (pods reach the web on 443): an http link and its key become https, port 80
-- dropped, as the intake now does (httpsLink, vacancyUrlKey). Prod had no such row on 2026-12-02, so one
-- statement each, no batches.
UPDATE "raw_items"
SET "url" = regexp_replace("url", '^http://([^/?#]*?)(:80)?([/?#]|$)', 'https://\1\3', 'i')
WHERE "url" ~* '^http://';
--> statement-breakpoint
UPDATE "raw_items"
SET "url_key" = regexp_replace("url_key", '^http://([^/?#]*?)(:80)?([/?#]|$)', 'https://\1\3', 'i')
WHERE "url_key" ~* '^http://';
