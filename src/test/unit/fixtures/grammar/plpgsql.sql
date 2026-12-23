CREATE OR REPLACE FUNCTION app.settle(p_id int) RETURNS SETOF record
LANGUAGE plpgsql AS $body$
DECLARE
    v_total numeric := 0;
    r record;
BEGIN
    SELECT sum(amount) INTO STRICT v_total FROM ledger WHERE account_id = p_id;
    FOR r IN EXECUTE $q$ SELECT * FROM "Ledger" WHERE note = 'x' $q$ LOOP
        CONTINUE WHEN r.amount IS NULL;
        RETURN NEXT r;
    END LOOP;
    IF v_total > 0 THEN
        RAISE NOTICE 'total: %', v_total;
    ELSIF v_total = 0 THEN
        PERFORM pg_sleep(1);
    ELSE
        GET DIAGNOSTICS v_total = ROW_COUNT;
    END IF;
EXCEPTION WHEN OTHERS THEN
    RETURN QUERY SELECT 1;
END;
$body$;

COMMENT ON TABLE ledger IS $$it's the ledger$$;
DO $$
BEGIN
    -- don't stop here
    NULL;
END $$;
SELECT 'after';

MERGE INTO stock s USING delta d ON s.id = d.id
WHEN MATCHED THEN UPDATE SET qty = s.qty + d.qty
WHEN NOT MATCHED THEN INSERT VALUES (d.id, d.qty);
REPACK TABLE stock;
REFRESH MATERIALIZED VIEW CONCURRENTLY totals;
SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY qty), count(*) FILTER (WHERE qty > 0),
       lag(qty) IGNORE NULLS OVER (), lead(qty) RESPECT NULLS OVER () FROM stock;
