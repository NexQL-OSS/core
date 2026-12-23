-- functions, tables, quoted names
SELECT count(*), lower(u.name), public.my_fn(u.id), "Audit"."Fn"(1)
FROM public."User ""Accounts""" u, app.orders AS o,  items
LEFT JOIN LATERAL generate_series(1, 3) g ON true
JOIN ONLY archive.events e ON e.id = u.id
WHERE u.id IN (1, 2) AND EXISTS (SELECT 1) AND u.id = ANY($1);

SELECT *
FROM
    reporting.daily_totals
WHERE day IS DISTINCT FROM current_date AND extract(epoch FROM created_at) > 0;

INSERT INTO accounts (id, balance) VALUES (:id, 1_000) ON CONFLICT (id) DO UPDATE SET balance = excluded.balance RETURNING *;
UPDATE ONLY accounts SET balance = 0;
CREATE TABLE IF NOT EXISTS app.line_items (
    id bigint GENERATED ALWAYS AS IDENTITY,
    label varchar(10),
    price numeric(10,2) REFERENCES catalog.prices (id)
);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_items ON app.line_items (lower(label));
