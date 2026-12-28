-- NexQL demo tour. Connect this file to "shop (PROD)" and run one statement at
-- a time with Ctrl+Enter (Cmd+Enter on macOS). Every name in this database is
-- invented.

-- 1. Revenue per department and month in 2026. Open the chart from the results.
SELECT
    date_trunc('month', o.created_at)::date AS month,
    coalesce(parent.name, c.name) AS department,
    round(sum(i.line_total)) AS revenue
FROM store.orders o
JOIN store.order_items i ON i.order_id = o.id
JOIN store.products p ON p.id = i.product_id
JOIN store.categories c ON c.id = p.category_id
LEFT JOIN store.categories parent ON parent.id = c.parent_id
WHERE o.status IN ('paid', 'shipped', 'delivered')
  AND o.created_at >= '2026-01-01'
GROUP BY 1, 2
ORDER BY 1, 2;

-- 2. Best-rated products with at least 50 reviews.
SELECT p.name, c.name AS category, count(*) AS reviews, round(avg(r.rating), 2) AS rating
FROM store.reviews r
JOIN store.products p ON p.id = r.product_id
JOIN store.categories c ON c.id = p.category_id
GROUP BY p.id, c.name
HAVING count(*) >= 50
ORDER BY rating DESC, reviews DESC
LIMIT 10;

-- 3. A plan worth fixing: analytics.events has no index on customer_id, so this
--    reads every monthly partition.
EXPLAIN (ANALYZE, BUFFERS)
SELECT event_type, count(*)
FROM analytics.events
WHERE customer_id = 4242
GROUP BY event_type;

-- 4. Funnel: how many sessions reached each step this month.
SELECT event_type, count(DISTINCT session_id) AS sessions
FROM analytics.events
WHERE occurred_at >= '2026-12-01'
GROUP BY event_type
ORDER BY sessions DESC;

-- 5. A mistake NexQL stops: no WHERE clause, on a production connection.
UPDATE store.products SET price = price * 1.10;
