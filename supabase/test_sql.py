import pgserver, psycopg2, uuid, json, re
srv = pgserver.get_server('/tmp/pgdata', cleanup_mode='delete')
uri = srv.get_uri()
conn = psycopg2.connect(uri); conn.autocommit = True
cur = conn.cursor()

# Supabase stand-ins
cur.execute("""
create role anon nologin; create role authenticated nologin;
create schema auth;
create table auth.users(id uuid primary key default gen_random_uuid(), email text);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.sub', true),'')::uuid $$;
create publication supabase_realtime;
grant usage on schema public, auth to anon, authenticated;
""")
def run_file(p):
    sql = open(p).read()
    if 'pg_cron' in sql:  # emulate cron absent: only test the function
        sql = sql.split("create extension")[0] + sql[sql.index("create or replace function"):sql.index("-- Re-runnable")]
    cur.execute(sql)
run_file('/home/claude/restro/supabase/migrations/001_schema.sql')
run_file('/home/claude/restro/supabase/migrations/002_expiry_cleanup.sql')
cur.execute(open('/home/claude/restro/supabase/seed.sql').read())
cur.execute("insert into auth.users(email) values ('cook@x.com'),('rando@x.com') returning id")
cook, rando = [r[0] for r in cur.fetchall()]
cur.execute("insert into staff(user_id) values (%s)", (cook,))
cur.execute("select id, price from menu_items order by sort_order limit 3")
dishes = cur.fetchall()

def as_role(role, sub=None):
    cur.execute(f"set role {role}")
    cur.execute("select set_config('request.jwt.sub', %s, false)", (str(sub) if sub else '',))
def reset(): cur.execute("reset role")

def place(key=None, name='Asha Das', phone='+91 98765 43210', table='4', notes='less spicy', items=None):
    items = items if items is not None else [{"id": str(dishes[0][0]), "qty": 2, "price": 0.01}, {"id": str(dishes[1][0]), "qty": 1}]
    try:
        cur.execute("select place_order(%s,%s,%s,%s,%s,%s)", (key or str(uuid.uuid4()), name, phone, table, notes, json.dumps(items)))
        return cur.fetchone()[0]
    except psycopg2.Error as e:
        return 'ERR:' + e.pgerror.split('\n')[0].replace('ERROR:  ','')

ok = lambda c, m: print(('PASS ' if c else 'FAIL ') + m)

as_role('anon')
k = str(uuid.uuid4())
r1 = place(k); r2 = place(k)
ok(isinstance(r1, dict) and re.match(r'RO-[A-Z2-9]{6}$', r1['order_code']), f"anon can place order: {r1['order_code'] if isinstance(r1,dict) else r1}")
ok(r1 == r2, "same idempotency key returns same order (no duplicate)")
expected = float(dishes[0][1])*2 + float(dishes[1][1])
ok(float(r1['total']) == expected, f"server prices used, client price ignored (total {r1['total']} == {expected})")
for label, kw, err in [("short name", dict(name='A'), 'invalid_name'), ("bad phone", dict(phone='abc'), 'invalid_phone'),
    ("long table", dict(table='x'*11), 'invalid_table'), ("empty cart", dict(items=[]), 'invalid_items'),
    ("qty 0", dict(items=[{"id": str(dishes[0][0]), "qty": 0}]), 'invalid_items'),
    ("qty 21", dict(items=[{"id": str(dishes[0][0]), "qty": 21}]), 'invalid_items'),
    ("unknown dish", dict(items=[{"id": str(uuid.uuid4()), "qty": 1}]), 'invalid_items'),
    ("garbage id", dict(items=[{"id": "nope", "qty": 1}]), 'invalid_items'),
    ("long notes", dict(notes='x'*501), 'invalid_instructions')]:
    ok(place(**kw) == 'ERR:' + err, f"rejects {label}")
for i in range(3): place(phone='+91 90000 00001')
ok(place(phone='+91 90000 00001') .__class__ is dict, "4th order same phone ok")
place(phone='+91 90000 00001')
ok(place(phone='+91 90000 00001') == 'ERR:rate_limited', "rate limit after 5 orders/10min")

# anon cannot read/modify orders
for sql in ["select * from orders", "update orders set status='ready'", "delete from orders", "select * from staff"]:
    try: cur.execute(sql); ok(False, f"anon blocked: {sql}")
    except psycopg2.Error: ok(True, f"anon blocked: {sql}")
    cur.execute("rollback") if not conn.autocommit else None
try: cur.execute("select delete_expired_orders()"); ok(False, "anon cannot run cleanup")
except psycopg2.Error: ok(True, "anon cannot run cleanup")

# non-staff authenticated
reset(); as_role('authenticated', rando)
cur.execute("select count(*) from orders"); 
try: n = cur.fetchone()[0]; ok(n == 0, f"non-staff sees 0 orders (sees {n})")
except Exception as e: ok(False, str(e))
cur.execute("update orders set status='ready'"); ok(cur.rowcount == 0, "non-staff updates 0 rows")

# staff
reset(); as_role('authenticated', cook)
cur.execute("select count(*) from orders"); n = cur.fetchone()[0]; ok(n >= 6, f"staff sees orders ({n})")
cur.execute("update orders set status='preparing' where order_code=%s", (r1['order_code'],)); ok(cur.rowcount == 1, "staff can update status")
for col, val in [("customer_name","'x'"),("total","0"),("expires_at","now()+interval '9 days'")]:
    try: cur.execute(f"update orders set {col}={val}"); ok(False, f"staff cannot change {col}")
    except psycopg2.Error: ok(True, f"staff cannot change {col}")
try: cur.execute("update orders set status='cooked'"); ok(False, "status check constraint")
except psycopg2.Error: ok(True, "invalid status rejected")
try: cur.execute("insert into orders(order_code,idempotency_key,customer_name,customer_phone,items,total) values ('X',gen_random_uuid(),'a','b','[]',1)"); ok(False,"staff cannot insert directly")
except psycopg2.Error: ok(True, "staff cannot insert directly")

# expiry: backdate one order (as superuser), check hidden BEFORE cleanup, then physically deleted by cleanup
reset()
cur.execute("update orders set created_at = now() - interval '24 hours 1 minute', expires_at = now() - interval '1 minute' where order_code=%s", (r1['order_code'],))
as_role('authenticated', cook)
cur.execute("select count(*) from orders where order_code=%s", (r1['order_code'],)); ok(cur.fetchone()[0] == 0, "expired order hidden from staff query even before cleanup")
cur.execute("update orders set status='ready' where order_code=%s", (r1['order_code'],)); ok(cur.rowcount == 0, "expired order cannot be updated")
reset()
cur.execute("select count(*) from orders where order_code=%s", (r1['order_code'],)); ok(cur.fetchone()[0] == 1, "row still physically present before cleanup")
cur.execute("select delete_expired_orders()"); ok(cur.fetchone()[0] == 1, "cleanup deletes expired row")
cur.execute("select count(*) from orders where order_code=%s", (r1['order_code'],)); ok(cur.fetchone()[0] == 0, "row gone from database")
cur.execute("select (expires_at - created_at) = interval '24 hours' from orders limit 1"); ok(cur.fetchone()[0], "expires_at = created_at + exactly 24h")
