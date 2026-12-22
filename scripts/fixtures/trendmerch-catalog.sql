    BEGIN;
    INSERT INTO products(id,category_id,name,slug,base_price,status,selling_mode)
    VALUES ('04000000-0000-0000-0000-000000000001','03000000-0000-0000-0000-000000000003','Fcom Synthetic Tee','fcom-synthetic-tee',50000,'active','ready_stock');
    INSERT INTO product_images(id,product_id,object_key,url,alt_text,image_type,is_primary)
    VALUES ('04000000-0000-0000-0000-000000000009','04000000-0000-0000-0000-000000000001','fcom-fixture/tee.jpg','https://example.test/fcom-tee.jpg','Synthetic tee','gallery',true);
    INSERT INTO product_options(id,product_id,name,sort_order) VALUES
    ('04000000-0000-0000-0000-000000000002','04000000-0000-0000-0000-000000000001','Size',0),
    ('04000000-0000-0000-0000-000000000003','04000000-0000-0000-0000-000000000001','Color',1);
    INSERT INTO product_option_values(id,product_option_id,label) VALUES
    ('04000000-0000-0000-0000-000000000004','04000000-0000-0000-0000-000000000002','M'),
    ('04000000-0000-0000-0000-000000000005','04000000-0000-0000-0000-000000000002','L'),
    ('04000000-0000-0000-0000-000000000006','04000000-0000-0000-0000-000000000003','Blue');
    INSERT INTO product_variants(id,product_id,sku,combination_key,shipping_weight_grams) VALUES
    ('04000000-0000-0000-0000-000000000007','04000000-0000-0000-0000-000000000001','FCOM-M-BLUE','04000000-0000-0000-0000-000000000004:04000000-0000-0000-0000-000000000006',200),
    ('04000000-0000-0000-0000-000000000008','04000000-0000-0000-0000-000000000001','FCOM-L-BLUE','04000000-0000-0000-0000-000000000005:04000000-0000-0000-0000-000000000006',200);
    INSERT INTO variant_option_values(variant_id,option_value_id) VALUES
    ('04000000-0000-0000-0000-000000000007','04000000-0000-0000-0000-000000000004'),
    ('04000000-0000-0000-0000-000000000007','04000000-0000-0000-0000-000000000006'),
    ('04000000-0000-0000-0000-000000000008','04000000-0000-0000-0000-000000000005'),
    ('04000000-0000-0000-0000-000000000008','04000000-0000-0000-0000-000000000006');
    INSERT INTO inventory_balances(variant_id,location_id,on_hand_quantity,reserved_quantity)
    SELECT id,'00000000-0000-0000-0000-000000000001',10,0 FROM product_variants WHERE product_id='04000000-0000-0000-0000-000000000001';
    INSERT INTO inventory_movements(id,variant_id,location_id,quantity_delta,reason,source_type,actor_type,idempotency_key,resulting_on_hand_quantity)
    SELECT gen_random_uuid(),id,'00000000-0000-0000-0000-000000000001',10,'initial_stock','fcom_fixture','system',sku,10 FROM product_variants WHERE product_id='04000000-0000-0000-0000-000000000001';
    COMMIT;
