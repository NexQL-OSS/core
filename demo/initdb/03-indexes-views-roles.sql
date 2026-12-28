-- NexQL demo database: indexes, views, roles and statistics.
--
-- Indexes are built after the data is loaded, which is faster.
--
-- On purpose there is NO index on analytics.events (customer_id). Looking up one
-- customer's events scans every partition, which makes a good EXPLAIN example:
--
--   EXPLAIN ANALYZE SELECT * FROM analytics.events WHERE customer_id = 4242;
--
-- Adding the index (in a writable connection) turns it into an index scan:
--
--   CREATE INDEX ON analytics.events (customer_id, occurred_at);

\set ON_ERROR_STOP on

-- Indexes ---------------------------------------------------------------------------

CREATE UNIQUE INDEX customers_email_key ON store.customers (lower(email));
CREATE INDEX customers_country_idx ON store.customers (country);
CREATE INDEX products_category_idx ON store.products (category_id);
CREATE INDEX products_attributes_idx ON store.products USING gin (attributes);
CREATE INDEX orders_customer_idx ON store.orders (customer_id);
CREATE INDEX orders_created_at_idx ON store.orders (created_at);
CREATE INDEX orders_open_idx ON store.orders (created_at) WHERE status IN ('pending', 'paid');
CREATE INDEX order_items_product_idx ON store.order_items (product_id);
CREATE INDEX reviews_product_idx ON store.reviews (product_id);
CREATE INDEX events_occurred_at_idx ON analytics.events (occurred_at);
CREATE INDEX events_type_idx ON analytics.events (event_type);

-- Reporting views ----------------------------------------------------------------------

CREATE VIEW analytics.daily_revenue AS
SELECT
    date_trunc('day', created_at)::date AS day,
    count(*) AS orders,
    sum(total) AS revenue
FROM store.orders
WHERE status IN ('paid', 'shipped', 'delivered')
GROUP BY 1;
COMMENT ON VIEW analytics.daily_revenue IS 'Orders and revenue (USD) per day, excluding pending, cancelled and refunded orders.';

CREATE MATERIALIZED VIEW analytics.monthly_category_revenue AS
SELECT
    date_trunc('month', o.created_at)::date AS month,
    coalesce(parent.name, c.name) AS department,
    c.name AS category,
    sum(i.line_total) AS revenue,
    sum(i.quantity) AS units
FROM store.order_items i
JOIN store.orders o ON o.id = i.order_id
JOIN store.products p ON p.id = i.product_id
JOIN store.categories c ON c.id = p.category_id
LEFT JOIN store.categories parent ON parent.id = c.parent_id
WHERE o.status IN ('paid', 'shipped', 'delivered')
GROUP BY 1, 2, 3
WITH DATA;
CREATE UNIQUE INDEX monthly_category_revenue_key ON analytics.monthly_category_revenue (month, category);
COMMENT ON MATERIALIZED VIEW analytics.monthly_category_revenue IS 'Revenue and units per category and month. Refresh with REFRESH MATERIALIZED VIEW CONCURRENTLY.';

CREATE VIEW store.customer_summary AS
SELECT
    c.id,
    c.full_name,
    c.country,
    c.signed_up_at,
    count(o.id) AS orders,
    coalesce(sum(o.total) FILTER (WHERE o.status IN ('paid', 'shipped', 'delivered')), 0) AS lifetime_value,
    max(o.created_at) AS last_order_at
FROM store.customers c
LEFT JOIN store.orders o ON o.customer_id = c.id
GROUP BY c.id;
COMMENT ON VIEW store.customer_summary IS 'One row per customer with order count, lifetime value and last order time.';

-- A read-only login --------------------------------------------------------------------

-- For tools that should not be able to change anything, whatever their settings say.
CREATE ROLE demo_readonly LOGIN PASSWORD 'demo_readonly';
ALTER ROLE demo_readonly SET default_transaction_read_only = on;
GRANT CONNECT ON DATABASE shop TO demo_readonly;
GRANT USAGE ON SCHEMA store, analytics TO demo_readonly;
GRANT SELECT ON ALL TABLES IN SCHEMA store, analytics TO demo_readonly;
GRANT pg_read_all_stats TO demo_readonly;

-- Statistics ------------------------------------------------------------------------

VACUUM (ANALYZE);
SELECT pg_stat_statements_reset();
