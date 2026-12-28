-- NexQL demo database: data.
--
-- All rows are generated here from a fixed random seed, so a fresh start of the
-- same PostgreSQL major version always produces the same data. Dates run from
-- 2024-01-01 to 2026-12-24.

\set ON_ERROR_STOP on

SELECT setseed(0.4242);

-- Categories: 4 top-level, 8 below them ------------------------------------------

INSERT INTO store.categories (name, slug)
VALUES ('Kitchen', 'kitchen'), ('Outdoor', 'outdoor'), ('Home office', 'home-office'), ('Garden', 'garden');

INSERT INTO store.categories (name, slug, parent_id)
SELECT t.name, t.slug, c.id
FROM (VALUES
    (1, 'Coffee & tea',   'coffee-tea',   'kitchen'),
    (2, 'Cookware',       'cookware',     'kitchen'),
    (3, 'Camping',        'camping',      'outdoor'),
    (4, 'Cycling',        'cycling',      'outdoor'),
    (5, 'Desks & chairs', 'desks-chairs', 'home-office'),
    (6, 'Lighting',       'lighting',     'home-office'),
    (7, 'Planters',       'planters',     'garden'),
    (8, 'Tools',          'tools',        'garden')
) AS t(n, name, slug, parent)
JOIN store.categories c ON c.slug = t.parent
ORDER BY t.n;

-- Customers: 25,000 ------------------------------------------------------------------

CREATE TEMP TABLE first_names AS
SELECT row_number() OVER () AS n, v AS name
FROM unnest(ARRAY['Aarav','Ada','Aiko','Amara','Ana','Arjun','Ben','Bruno','Carmen','Chen','Chloe','Dara','Diego','Elena','Emeka',
    'Eva','Farah','Felix','Grace','Hana','Hugo','Imani','Ines','Isaac','Ivy','Jonas','Juno','Kai','Kavya','Leila',
    'Leo','Lina','Luca','Maya','Mateo','Mei','Mila','Nadia','Nina','Noah','Omar','Oscar','Priya','Rafael','Rania',
    'Rohan','Rosa','Sami','Sara','Sofia','Tariq','Tess','Theo','Uma','Vera','Wen','Yara','Yusuf','Zara','Zoe']) AS v;

CREATE TEMP TABLE last_names AS
SELECT row_number() OVER () AS n, v AS name
FROM unnest(ARRAY['Abbott','Adeyemi','Alvarez','Bauer','Bianchi','Brennan','Castillo','Chowdhury','Costa','Dahl','Das','Dubois',
    'Eriksen','Fischer','Garcia','Haddad','Hansen','Hayes','Ito','Iyer','Jensen','Kaur','Kim','Kowalski','Larsen',
    'Lopez','Mbeki','Mehta','Moreau','Murphy','Nair','Nakamura','Novak','Okafor','Olsen','Park','Patel','Pereira',
    'Quinn','Rao','Reyes','Rossi','Sato','Schmidt','Shah','Silva','Singh','Suzuki','Tanaka','Torres','Varga','Vogel',
    'Walsh','Weber','Xu','Yamada','Young','Zhang','Ziegler','Zimmer']) AS v;

-- Ordered roughly by share of customers: the first rows come up most often.
CREATE TEMP TABLE places (n int PRIMARY KEY, country char(2), city text);
INSERT INTO places VALUES
    (1,'US','Austin'), (2,'IN','Bengaluru'), (3,'GB','Leeds'), (4,'US','Chicago'), (5,'DE','Hamburg'), (6,'IN','Pune'),
    (7,'US','Denver'), (8,'CA','Calgary'), (9,'US','Portland'), (10,'AU','Brisbane'), (11,'FR','Lyon'), (12,'IN','Chennai'),
    (13,'NL','Utrecht'), (14,'US','Boston'), (15,'GB','Bristol'), (16,'DE','Leipzig'), (17,'IN','Hyderabad'), (18,'JP','Fukuoka'),
    (19,'CA','Halifax'), (20,'SE','Malmo'), (21,'ES','Valencia'), (22,'AU','Perth'), (23,'BR','Curitiba'), (24,'US','Seattle');

INSERT INTO store.customers (email, full_name, country, city, marketing_opt_in, signed_up_at, updated_at)
SELECT
    lower(f.name || '.' || l.name || r.i) || '@' || (ARRAY['example.com', 'example.net', 'example.org'])[1 + r.i % 3],
    f.name || ' ' || l.name,
    p.country,
    p.city,
    r.opt_in,
    r.signed_up_at,
    r.signed_up_at
FROM (
    SELECT
        i,
        1 + floor(random() * 60)::int AS fn,
        1 + floor(random() * 60)::int AS ln,
        1 + floor(power(random(), 1.6) * 24)::int AS pn,
        random() < 0.35 AS opt_in,
        -- More sign-ups as the shop grows.
        timestamptz '2024-01-01 00:00+00'
            + (timestamptz '2026-12-15 00:00+00' - timestamptz '2024-01-01 00:00+00') * power(random(), 0.8) AS signed_up_at
    FROM generate_series(1, 25000) AS i
    OFFSET 0
) r
JOIN first_names f ON f.n = r.fn
JOIN last_names l ON l.n = r.ln
JOIN places p ON p.n = r.pn
ORDER BY r.signed_up_at;

-- Products: 600 ----------------------------------------------------------------------

CREATE TEMP TABLE product_words AS
SELECT * FROM (VALUES
    ('coffee-tea',   ARRAY['Pour-over Kettle','Burr Grinder','French Press','Tea Infuser','Milk Frother','Cold Brew Jar','Espresso Tamper','Dripper']),
    ('cookware',     ARRAY['Cast Iron Skillet','Dutch Oven','Saucepan','Chef Knife','Cutting Board','Wok','Baking Sheet','Stock Pot']),
    ('camping',      ARRAY['Tent','Sleeping Bag','Camp Stove','Headlamp','Water Filter','Trekking Poles','Dry Bag','Camp Chair']),
    ('cycling',      ARRAY['Bike Light','Saddle Bag','Mini Pump','Helmet','Bottle Cage','Multi-tool','Bike Lock','Rain Jacket']),
    ('desks-chairs', ARRAY['Standing Desk','Task Chair','Monitor Arm','Footrest','Desk Mat','Cable Tray','Laptop Stand','Drawer Unit']),
    ('lighting',     ARRAY['Desk Lamp','Floor Lamp','Light Bar','Pendant Light','Clip Lamp','Smart Bulb','Lantern','Wall Sconce']),
    ('planters',     ARRAY['Ceramic Planter','Hanging Pot','Raised Bed','Window Box','Seed Tray','Self-watering Pot','Trough','Plant Stand']),
    ('tools',        ARRAY['Pruning Shears','Hand Trowel','Garden Fork','Hose Reel','Leaf Rake','Watering Can','Kneeler','Loppers'])
) AS t(slug, nouns);

INSERT INTO store.products (sku, name, category_id, price, cost, stock, attributes, is_active, created_at)
SELECT
    upper(left(w.slug, 3)) || '-' || lpad(r.i::text, 4, '0'),
    (ARRAY['Alder','Basalt','Cedar','Drift','Ember','Fjord','Granite','Harbor','Iris','Juniper','Kestrel','Linden','Moss','Nimbus','Orchard'])[r.adj]
        || ' ' || w.nouns[r.noun],
    c.id,
    r.price,
    round(r.price * (0.35 + r.margin * 0.3)::numeric, 2),
    r.stock,
    jsonb_build_object(
        'colour', (ARRAY['black','white','sage','sand','rust','slate','oak'])[r.colour],
        'material', (ARRAY['steel','aluminium','cotton','ceramic','bamboo','recycled plastic'])[r.material],
        'weight_g', r.weight_g
    ) || CASE WHEN r.i % 7 = 0 THEN '{"limited_edition": true}'::jsonb ELSE '{}'::jsonb END,
    r.i % 23 <> 0,
    timestamptz '2023-10-01 00:00+00' + (timestamptz '2026-11-30 00:00+00' - timestamptz '2023-10-01 00:00+00') * random()
FROM (
    SELECT
        i,
        -- Some categories have more products than others.
        1 + floor(power(random(), 1.3) * 8)::int AS cat,
        1 + floor(random() * 15)::int AS adj,
        1 + floor(random() * 8)::int AS noun,
        round((8 + power(random(), 3) * 350)::numeric, 0) - 0.01 AS price,
        random() AS margin,
        floor(random() * 400)::int AS stock,
        1 + floor(random() * 7)::int AS colour,
        1 + floor(random() * 6)::int AS material,
        (50 + floor(random() * 9000))::int AS weight_g
    FROM generate_series(1, 600) AS i
    OFFSET 0
) r
JOIN product_words w ON w.slug = (ARRAY['coffee-tea','cookware','camping','cycling','desks-chairs','lighting','planters','tools'])[r.cat]
JOIN store.categories c ON c.slug = w.slug
ORDER BY r.i;

-- Orders: 250,000 --------------------------------------------------------------------

-- Order times grow steadily over the three years. Each order goes to one of the
-- customers who had signed up by then (ids follow sign-up order, and the sign-up
-- times above follow power(random(), 0.8), so the share signed up by a time is
-- known).
INSERT INTO store.orders (customer_id, status, ship_country, created_at)
SELECT
    c.id,
    'pending',
    c.country,
    greatest(r.at, c.signed_up_at + interval '5 minutes')
FROM (
    SELECT
        i,
        at,
        1 + floor(random() * greatest(1, 25000 * power(extract(epoch FROM at - timestamptz '2024-01-01 00:00+00')
            / extract(epoch FROM timestamptz '2026-12-15 00:00+00' - timestamptz '2024-01-01 00:00+00'), 1.25)))::int AS cust
    FROM (
        SELECT i, timestamptz '2024-01-03 00:00+00'
            + (timestamptz '2026-12-24 18:00+00' - timestamptz '2024-01-03 00:00+00') * power(random(), 0.75) AS at
        FROM generate_series(1, 250000) AS i
        OFFSET 0
    ) t
    OFFSET 0
) r
JOIN store.customers c ON c.id = least(r.cust, 25000)
ORDER BY 4, r.i;

-- Status follows the age of the order.
UPDATE store.orders o SET
    status = s.status,
    shipped_at = CASE WHEN s.status IN ('shipped', 'delivered', 'refunded') THEN o.created_at + s.ship_delay END,
    delivered_at = CASE WHEN s.status IN ('delivered', 'refunded') THEN o.created_at + s.ship_delay + s.transit END
FROM (
    SELECT
        id,
        CASE
            WHEN roll < 0.04 THEN 'cancelled'
            WHEN age < interval '1 day' AND roll < 0.5 THEN 'pending'
            WHEN age < interval '2 days' THEN 'paid'
            WHEN age < interval '6 days' THEN 'shipped'
            WHEN roll > 0.98 THEN 'refunded'
            ELSE 'delivered'
        END::store.order_status AS status,
        make_interval(hours => 6 + floor(random() * 40)::int) AS ship_delay,
        make_interval(days => 1 + floor(random() * 4)::int, hours => floor(random() * 12)::int) AS transit
    FROM (
        SELECT id, random() AS roll, timestamptz '2026-12-24 18:00+00' - created_at AS age
        FROM store.orders
        ORDER BY id
        OFFSET 0
    ) x
) s
WHERE s.id = o.id;

-- Order items: 1 to 4 lines per order. Popular products come up more often,
-- garden goods sell more from March to August and coffee & tea gear in
-- November and December.
CREATE TEMP TABLE category_products AS
SELECT c.slug, array_agg(p.id ORDER BY p.id) AS ids
FROM store.products p JOIN store.categories c ON c.id = p.category_id
GROUP BY c.slug;

INSERT INTO store.order_items (order_id, line_no, product_id, quantity, unit_price)
SELECT
    l.order_id,
    l.line_no,
    p.id,
    1 + floor(power(random(), 3) * 3)::int,
    -- Some lines were bought during a sale.
    CASE WHEN random() < 0.15 THEN round(p.price * 0.8, 2) ELSE p.price END
FROM (
    SELECT
        o.id AS order_id,
        g.line_no,
        CASE
            WHEN extract(month FROM o.created_at) BETWEEN 3 AND 8 AND pick.season < 0.2
                THEN (ARRAY['planters', 'tools'])[1 + floor(pick.which * 2)::int]
            WHEN extract(month FROM o.created_at) IN (11, 12) AND pick.season < 0.1
                THEN 'coffee-tea'
            ELSE (ARRAY['coffee-tea','cookware','camping','cycling','desks-chairs','lighting','planters','tools'])[1 + floor(pick.which * 8)::int]
        END AS slug,
        pick.product
    FROM (
        SELECT id, created_at, 1 + floor(power(random(), 2) * 4)::int AS lines FROM store.orders ORDER BY id OFFSET 0
    ) o
    CROSS JOIN LATERAL generate_series(1, o.lines) AS g(line_no)
    CROSS JOIN LATERAL (
        SELECT random() + 0 * o.id + 0 * g.line_no AS season, random() AS which, power(random(), 1.5) AS product
    ) pick
    ORDER BY o.id, g.line_no
    OFFSET 0
) l
JOIN category_products cp ON cp.slug = l.slug
JOIN store.products p ON p.id = cp.ids[1 + floor(l.product * cardinality(cp.ids))::int]
ORDER BY l.order_id, l.line_no;

UPDATE store.orders o SET
    subtotal = i.subtotal,
    shipping = CASE WHEN i.subtotal >= 75 THEN 0 ELSE 6.95 END,
    total = i.subtotal + CASE WHEN i.subtotal >= 75 THEN 0 ELSE 6.95 END
FROM (
    SELECT order_id, sum(line_total) AS subtotal FROM store.order_items GROUP BY order_id
) i
WHERE i.order_id = o.id;

-- Payments: one for every order that was paid ---------------------------------------------

INSERT INTO store.payments (order_id, method, amount, paid_at, refunded_at)
SELECT
    o.id,
    CASE
        WHEN o.ship_country = 'IN' AND r.m < 0.6 THEN 'upi'
        WHEN r.m < 0.55 THEN 'card'
        WHEN r.m < 0.75 THEN 'paypal'
        WHEN r.m < 0.92 THEN 'wallet'
        ELSE 'bank_transfer'
    END::store.payment_method,
    o.total,
    o.created_at + make_interval(secs => 20 + floor(r.d * 600)::int),
    CASE WHEN o.status = 'refunded' THEN o.delivered_at + make_interval(days => 3 + floor(r.d * 10)::int) END
FROM (SELECT id, random() AS m, random() AS d FROM store.orders ORDER BY id OFFSET 0) r
JOIN store.orders o ON o.id = r.id
WHERE o.status IN ('paid', 'shipped', 'delivered', 'refunded')
ORDER BY o.id;

-- Reviews: about 12% of delivered lines -------------------------------------------------

INSERT INTO store.reviews (product_id, customer_id, rating, title, body, created_at)
SELECT
    r.product_id,
    r.customer_id,
    r.rating,
    (ARRAY['Not what I hoped','Does the job','Pretty good','Really happy with it','Love it'])[r.rating],
    CASE WHEN r.with_body THEN
        (ARRAY['Arrived quickly.','Smaller than the photos suggest.','Solid build quality.','Would buy again.',
               'Took a while to set up.','Great value for the price.','The colour is lovely.','Instructions could be clearer.'])[r.b1]
        || ' ' ||
        (ARRAY['Using it every day.','Returned the first one, the replacement is fine.','Gift for a friend, they liked it.',
               'Packaging was all paper, nice.','A bit noisy.','Exactly as described.'])[r.b2]
    END,
    r.created_at
FROM (
    SELECT
        i.product_id,
        o.customer_id,
        -- Mostly 4 and 5 stars.
        (ARRAY[1,2,3,3,4,4,4,5,5,5,5,5])[1 + floor(random() * 12)::int] AS rating,
        random() < 0.7 AS with_body,
        1 + floor(random() * 8)::int AS b1,
        1 + floor(random() * 6)::int AS b2,
        o.delivered_at + make_interval(days => 1 + floor(random() * 20)::int) AS created_at,
        random() AS pick
    FROM store.order_items i
    JOIN store.orders o ON o.id = i.order_id
    WHERE o.status = 'delivered'
    ORDER BY i.order_id, i.line_no
    OFFSET 0
) r
WHERE r.pick < 0.12
ORDER BY r.created_at;

-- Website events: 1,000,000 across 2026 ------------------------------------------------

-- About 8 events per session. Sessions of signed-in visitors carry a customer id.
INSERT INTO analytics.events (occurred_at, session_id, customer_id, event_type, properties)
SELECT
    s.started_at + make_interval(secs => e.step * (15 + floor(random() * 90)::int)),
    s.session_id,
    s.customer_id,
    e.event_type,
    CASE e.event_type
        WHEN 'page_view' THEN jsonb_build_object('path', (ARRAY['/', '/sale', '/c/kitchen', '/c/outdoor', '/c/home-office', '/c/garden', '/p/' || e.product_id])[1 + floor(random() * 7)::int])
        WHEN 'search' THEN jsonb_build_object('query', (ARRAY['kettle','tent','desk lamp','planter','bike light','skillet','chair','grinder'])[1 + floor(random() * 8)::int])
        ELSE jsonb_build_object('product_id', e.product_id)
    END
FROM (
    SELECT
        n,
        md5('nexql-demo-session-' || n)::uuid AS session_id,
        CASE WHEN random() < 0.6 THEN 1 + floor(random() * 25000)::int END AS customer_id,
        timestamptz '2026-01-01 00:00+00' + (timestamptz '2026-12-24 12:00+00' - timestamptz '2026-01-01 00:00+00') * power(random(), 0.85) AS started_at
    FROM generate_series(1, 125000) AS n
    OFFSET 0
) s
CROSS JOIN LATERAL (
    SELECT
        step,
        CASE
            WHEN step = 0 THEN 'page_view'
            WHEN roll < 0.62 THEN 'page_view'
            WHEN roll < 0.78 THEN 'search'
            WHEN roll < 0.92 THEN 'add_to_cart'
            WHEN roll < 0.97 THEN 'checkout_started'
            ELSE 'purchase'
        END::analytics.event_type AS event_type,
        1 + floor(power(random(), 1.5) * 600)::int AS product_id
    FROM (SELECT step, random() + 0 * s.n AS roll FROM generate_series(0, 7) AS step) steps
) e
ORDER BY s.n, e.step;

-- Product stock reflects recent sales a little.
UPDATE store.products SET stock = 0 WHERE id % 37 = 0;
