SELECT 'it''s', 'C:\', E'a\'b\n', U&'d\0061t', B'1010', X'1FF', "col""umn";
SELECT 1, 1.5, .5, 1e-3, 1_000, 0xFF, 0o17, 0b1010, $1, :name, :'quoted';
SELECT a::text, b :: public.my_type[], c::double precision, d::timestamp with time zone;
/* outer /* nested */ still a comment */ SELECT 1; -- trailing 'quote
SELECT x->>'k', y @> z, v := 1, a || b FROM t WHERE p != q;
\dt public.*
SELECT a$b$, c$d FROM t$1;
