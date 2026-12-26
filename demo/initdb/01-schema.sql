-- NexQL demo database: schema.
--
-- "Larkspur Supply" is an invented online store. Every name, email address and
-- order in this database is made up. Email addresses use the reserved
-- example.com / example.net / example.org domains.
--
-- Runs once, the first time the container starts with an empty volume.

\set ON_ERROR_STOP on

CREATE EXTENSION IF NOT EXISTS pg_stat_statements;

CREATE SCHEMA store;
COMMENT ON SCHEMA store IS 'Customers, catalogue, orders and payments of the Larkspur Supply web shop.';

CREATE SCHEMA analytics;
COMMENT ON SCHEMA analytics IS 'Website events and reporting views built on the store schema.';

-- Types -----------------------------------------------------------------------

CREATE TYPE store.order_status AS ENUM ('pending', 'paid', 'shipped', 'delivered', 'cancelled', 'refunded');
CREATE TYPE store.payment_method AS ENUM ('card', 'upi', 'paypal', 'wallet', 'bank_transfer');
CREATE TYPE analytics.event_type AS ENUM ('page_view', 'search', 'add_to_cart', 'checkout_started', 'purchase');

CREATE DOMAIN store.email AS text
    CHECK (VALUE ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$');

-- Tables ----------------------------------------------------------------------

CREATE TABLE store.customers (
    id             integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    email          store.email NOT NULL,
    full_name      text        NOT NULL,
    country        char(2)     NOT NULL,
    city           text        NOT NULL,
    marketing_opt_in boolean   NOT NULL DEFAULT false,
    signed_up_at   timestamptz NOT NULL,
    updated_at     timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE store.customers IS 'People with an account at the shop. One row per account.';
COMMENT ON COLUMN store.customers.country IS 'ISO 3166-1 alpha-2 country code of the default shipping address.';
COMMENT ON COLUMN store.customers.signed_up_at IS 'When the account was created.';

CREATE TABLE store.categories (
    id         smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name       text NOT NULL UNIQUE,
    slug       text NOT NULL UNIQUE,
    parent_id  smallint REFERENCES store.categories (id)
);
COMMENT ON TABLE store.categories IS 'Product categories. parent_id builds a two-level tree.';

CREATE TABLE store.products (
    id           integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    sku          text          NOT NULL UNIQUE,
    name         text          NOT NULL,
    category_id  smallint      NOT NULL REFERENCES store.categories (id),
    price        numeric(10,2) NOT NULL CHECK (price > 0),
    cost         numeric(10,2) NOT NULL CHECK (cost > 0),
    stock        integer       NOT NULL DEFAULT 0 CHECK (stock >= 0),
    attributes   jsonb         NOT NULL DEFAULT '{}',
    is_active    boolean       NOT NULL DEFAULT true,
    created_at   timestamptz   NOT NULL
);
COMMENT ON TABLE store.products IS 'Catalogue. price is the current list price in USD; cost is what the shop pays.';
COMMENT ON COLUMN store.products.attributes IS 'Free-form facts such as colour, material and weight_g.';

CREATE TABLE store.orders (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    customer_id   integer            NOT NULL REFERENCES store.customers (id),
    status        store.order_status NOT NULL,
    subtotal      numeric(12,2)      NOT NULL DEFAULT 0,
    shipping      numeric(8,2)       NOT NULL DEFAULT 0,
    total         numeric(12,2)      NOT NULL DEFAULT 0,
    ship_country  char(2)            NOT NULL,
    created_at    timestamptz        NOT NULL,
    shipped_at    timestamptz,
    delivered_at  timestamptz,
    CHECK (shipped_at IS NULL OR shipped_at >= created_at),
    CHECK (delivered_at IS NULL OR delivered_at >= shipped_at)
);
COMMENT ON TABLE store.orders IS 'One row per checkout. total = subtotal + shipping, in USD.';

CREATE TABLE store.order_items (
    order_id    bigint        NOT NULL REFERENCES store.orders (id) ON DELETE CASCADE,
    line_no     smallint      NOT NULL,
    product_id  integer       NOT NULL REFERENCES store.products (id),
    quantity    smallint      NOT NULL CHECK (quantity > 0),
    unit_price  numeric(10,2) NOT NULL,
    line_total  numeric(12,2) GENERATED ALWAYS AS (quantity * unit_price) STORED,
    PRIMARY KEY (order_id, line_no)
);
COMMENT ON TABLE store.order_items IS 'Lines of an order. unit_price is the price paid, which can differ from the current list price.';

CREATE TABLE store.payments (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id     bigint               NOT NULL UNIQUE REFERENCES store.orders (id),
    method       store.payment_method NOT NULL,
    amount       numeric(12,2)        NOT NULL,
    paid_at      timestamptz          NOT NULL,
    refunded_at  timestamptz
);
COMMENT ON TABLE store.payments IS 'Captured payments. At most one per order; refunded_at is set for refunded orders.';

CREATE TABLE store.reviews (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    product_id  integer     NOT NULL REFERENCES store.products (id),
    customer_id integer     NOT NULL REFERENCES store.customers (id),
    rating      smallint    NOT NULL CHECK (rating BETWEEN 1 AND 5),
    title       text        NOT NULL,
    body        text,
    created_at  timestamptz NOT NULL
);
COMMENT ON TABLE store.reviews IS 'Product reviews left after delivery.';

-- Website events, one partition per month of 2026.
CREATE TABLE analytics.events (
    id           bigint GENERATED ALWAYS AS IDENTITY,
    occurred_at  timestamptz          NOT NULL,
    session_id   uuid                 NOT NULL,
    customer_id  integer,
    event_type   analytics.event_type NOT NULL,
    properties   jsonb                NOT NULL DEFAULT '{}',
    PRIMARY KEY (id, occurred_at)
) PARTITION BY RANGE (occurred_at);
COMMENT ON TABLE analytics.events IS 'Clickstream from the shop website. customer_id is NULL for visitors who were not signed in.';

DO $$
DECLARE
    m date;
BEGIN
    FOR m IN SELECT generate_series(date '2026-01-01', date '2026-12-01', interval '1 month')::date LOOP
        EXECUTE format(
            'CREATE TABLE analytics.%I PARTITION OF analytics.events FOR VALUES FROM (%L) TO (%L)',
            'events_' || to_char(m, 'YYYY_MM'), m, (m + interval '1 month')::date);
    END LOOP;
END
$$;
CREATE TABLE analytics.events_default PARTITION OF analytics.events DEFAULT;

-- Functions and triggers -------------------------------------------------------

CREATE FUNCTION store.touch_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    NEW.updated_at := now();
    RETURN NEW;
END
$$;

CREATE TRIGGER customers_touch_updated_at
    BEFORE UPDATE ON store.customers
    FOR EACH ROW EXECUTE FUNCTION store.touch_updated_at();

CREATE FUNCTION store.customer_lifetime_value(p_customer_id integer) RETURNS numeric
LANGUAGE sql STABLE AS $$
    SELECT coalesce(sum(total), 0)
    FROM store.orders
    WHERE customer_id = p_customer_id
      AND status IN ('paid', 'shipped', 'delivered');
$$;
COMMENT ON FUNCTION store.customer_lifetime_value(integer) IS 'Sum of totals of a customer''s paid, shipped and delivered orders.';
