BEGIN;
CREATE FUNCTION mbox.seed_inventory_barcode_permission() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO mbox.staff_permission_definitions(tenant_id,store_id,code,name,category,description,status)
 VALUES(NEW.tenant_id,NEW.id,'inventory.barcode.bind','绑定库存条码','inventory','将实物包装码绑定到已建档物料','active')
 ON CONFLICT(tenant_id,store_id,code) DO NOTHING;
 RETURN NEW;
END $$;
CREATE TRIGGER stores_seed_inventory_barcode_permission AFTER INSERT ON mbox.stores FOR EACH ROW EXECUTE FUNCTION mbox.seed_inventory_barcode_permission();
INSERT INTO mbox.staff_permission_definitions(tenant_id,store_id,code,name,category,description,status)
 SELECT tenant_id,id,'inventory.barcode.bind','绑定库存条码','inventory','将实物包装码绑定到已建档物料','active' FROM mbox.stores
 ON CONFLICT(tenant_id,store_id,code) DO NOTHING;
UPDATE mbox.normalized_schema_metadata SET schema_version='393',updated_at=clock_timestamp() WHERE singleton=true;
COMMIT;
