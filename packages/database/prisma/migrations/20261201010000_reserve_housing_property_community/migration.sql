ALTER TABLE "reserve_housings"
  ADD COLUMN "property_community_id" UUID,
  ADD CONSTRAINT "reserve_housings_property_community_id_fkey"
    FOREIGN KEY ("property_community_id") REFERENCES "property_communities"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
