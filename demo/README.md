# NexQL demo database

A PostgreSQL 17 database with an invented online shop, Larkspur Supply, for
trying NexQL, recording demos and writing examples. Every person, email
address and order in it is made up; email addresses use the reserved
`example.com`, `example.net` and `example.org` domains.

## Start it

From the root of this repository, with Docker running:

```bash
docker compose -f demo/docker-compose.yml up -d --wait
```

The first start loads the data, which takes about 20 to 40 seconds; the command
returns once the database is ready. Later starts take a second. `make demo-up`
runs the same command.

Without Docker Compose:

```bash
docker run -d --name nexql-demo -p 127.0.0.1:5499:5432 \
  -e POSTGRES_USER=demo -e POSTGRES_PASSWORD=demo -e POSTGRES_DB=shop \
  -v "$PWD/demo/initdb:/docker-entrypoint-initdb.d:ro" \
  postgres:17-alpine -c shared_preload_libraries=pg_stat_statements
```

## Connect

| | |
|---|---|
| Host | `localhost` |
| Port | `5499` |
| Database | `shop` |
| User / password | `demo` / `demo` (owner, can write) |
| Read-only user / password | `demo_readonly` / `demo_readonly` (can only read, enforced by the server) |
| SSL | off |

```text
postgres://demo:demo@localhost:5499/shop?sslmode=disable
```

The port is bound to `127.0.0.1` only. If 5499 is taken, start it with
`NEXQL_DEMO_PORT=5500 docker compose -f demo/docker-compose.yml up -d --wait`
and change the port in `demo/.nexql/config.toml`.

**VS Code extension.** Open the `demo` folder in VS Code and run
**NexQL: Import Connections from .nexql/config.toml (nexql-mcp)**. You get two
connections: `shop-prod`, labelled production and read-only, and `shop-dev`,
writable. The password for both is `demo`. Then open `tour.sql`, connect it to
`shop-prod` and run the statements one at a time with Ctrl+Enter.

**nexql-mcp.** Use the read-only login, so an agent cannot change anything:

```bash
DATABASE_URL="postgres://demo_readonly:demo_readonly@localhost:5499/shop?sslmode=disable" \
  npx -y nexql-mcp@latest doctor
```

**NexQL Desktop and psql** take the connection string above. `make demo-psql`
opens psql inside the container.

## What is in it

| Table | Rows | Notes |
|---|---:|---|
| `store.customers` | 25,000 | Signed up between January 2024 and December 2026 |
| `store.categories` | 12 | Four departments with two categories each |
| `store.products` | 600 | `attributes` is `jsonb` with a GIN index |
| `store.orders` | 250,000 | `status` is an enum; steady growth over three years |
| `store.order_items` | about 480,000 | `line_total` is a generated column |
| `store.payments` | about 240,000 | One per paid order |
| `store.reviews` | about 54,000 | Mostly four and five stars |
| `analytics.events` | 1,000,000 | Website clickstream for 2026, partitioned by month |

Also: the views `analytics.daily_revenue` and `store.customer_summary`, the
materialized view `analytics.monthly_category_revenue`, the function
`store.customer_lifetime_value(integer)`, a trigger on `store.customers`,
comments on every table, and `pg_stat_statements` for the dashboard.

Garden products sell more from March to August and coffee gear in November and
December, so revenue by department per month makes a chart with a shape.

`analytics.events` has **no index on `customer_id`, on purpose**: looking up one
customer reads every partition, which makes a clear EXPLAIN example. Statement
3 in `tour.sql` shows it.

The data comes from a fixed random seed, so a fresh database has the same rows
every time (for the same PostgreSQL major version). That keeps screenshots and
article numbers reproducible.

## Stop or start over

| Command | What it does |
|---|---|
| `make demo-down` | Stops the container and keeps the data |
| `make demo-reset` | Stops the container and removes its data volume; the next start loads fresh data |
| `make demo-psql` | Opens psql in the running container |

The database takes about 330 MB.
