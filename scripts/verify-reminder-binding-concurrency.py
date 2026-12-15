#!/usr/bin/env python3
"""Real PostgreSQL races on a disposable local database; no provider requests."""

import json
import os
import subprocess
import sys
import time
import uuid
from urllib.parse import unquote, urlparse


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


require(os.environ.get("BACKGROUND_REMINDER_LOCAL_TEST") == "1", "Local test opt-in is required")
require(not os.environ.get("VERCEL"), "Never run these fixtures in a deployed environment")
database = urlparse(os.environ.get("DATABASE_URL", ""))
require(database.scheme in ("postgres", "postgresql"), "A local PostgreSQL URL is required")
require(database.hostname in ("127.0.0.1", "localhost") and database.port in (54322, 55432),
        "Only the disposable local PostgreSQL ports are allowed")
require(database.path not in ("", "/") and database.username, "Database and role are required")
# Do not pass the DSN on the command line or inherit a libpq service/host override.
pg_env = {key: value for key, value in os.environ.items() if not key.startswith("PG")}
pg_env.update(PGHOST=database.hostname, PGPORT=str(database.port),
              PGDATABASE=unquote(database.path[1:]), PGUSER=unquote(database.username),
              PGPASSWORD=unquote(database.password or ""), PGSSLMODE="disable")
psql = [os.environ.get("PSQL", "psql"), "-X", "-w", "-qAt", "-v", "ON_ERROR_STOP=1"]
processes = []
prefix = "p0-race-" + uuid.uuid4().hex
user_id, session_id = str(uuid.uuid4()), str(uuid.uuid4())
nodes = ["__" + prefix + "_first__", "__" + prefix + "_second__"]


def quote(value):
    return "'" + str(value).replace("'", "''") + "'"


def query(statement, label="query"):
    result = subprocess.run(psql, input=statement, text=True, capture_output=True,
                            env={**pg_env, "PGAPPNAME": prefix + "-" + label}, timeout=15)
    require(result.returncode == 0, "Local SQL failed during " + label)
    return result.stdout.strip()


def parse_result(output):
    lines = [line for line in output.splitlines() if line.startswith("{")]
    require(bool(lines), "Expected a JSON assertion result")
    return json.loads(lines[-1])


def start(statement, label, keep_open=False):
    process = subprocess.Popen(psql, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                               stderr=subprocess.PIPE, text=True,
                               env={**pg_env, "PGAPPNAME": prefix + "-" + label})
    processes.append(process)
    process.stdin.write(statement + "\n")
    process.stdin.flush()
    if not keep_open:
        process.stdin.close()
        process.stdin = None
    return process


def finish(process, label):
    output, _ = process.communicate(timeout=15)
    require(process.returncode == 0, "Concurrent SQL failed during " + label)
    return parse_result(output)


def wait_for(label, event):
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        active = query("select exists(select 1 from pg_stat_activity where application_name="
                       + quote(prefix + "-" + label) + " and " + event + ");", "observe")
        if active == "t":
            return
        time.sleep(0.025)
    raise RuntimeError("Expected concurrent lock ordering was not observed: " + label)


def endpoint(suffix):
    return "https://web.push.apple.com/" + prefix + "-" + suffix


def sync(ep, revision, mode, service=None, intent=None, at=None):
    args = [quote(user_id), quote(session_id), quote(ep), "repeat('A',87)", "repeat('B',22)",
            str(revision), quote(intent or uuid.uuid4()), quote(mode),
            quote(service) if service else "null", "null", "null"]
    name = "public.sync_background_reminder_binding"
    if at:
        name = "background_reminder_private.sync_binding_at"
        args.append(quote(at))
    return "select to_jsonb(r) from " + name + "(" + ",".join(args) + ") r;"


def hold(ep, label):
    # Keep a transaction open after a marker query. The observer checks this
    # exact marker, avoiding timing/sleep assumptions even on a slow CI runner.
    statement = ("begin; select service_rehearsal_private.lock_participant(" + quote(user_id) + ");"
                 " select background_reminder_private.lock_endpoint(" + quote(ep) + ");"
                 " select null /* P0_LOCKS_READY */;")
    process = start(statement, label, keep_open=True)
    wait_for(label, "state='idle in transaction' and query like '%P0_LOCKS_READY%'")
    return process


def release(process, statement):
    process.stdin.write(statement + " commit;\n")
    process.stdin.flush()
    process.stdin.close()
    process.stdin = None


def state(ep):
    return parse_result(query("select to_jsonb(r) from public.get_background_reminder_binding_state("
                              + ",".join([quote(user_id), quote(session_id), quote(ep),
                                          "repeat('A',87)", "repeat('B',22)"]) + ") r;", "state"))


try:
    query("insert into auth.users(id,email,raw_user_meta_data) values("
          + quote(user_id) + "," + quote(prefix + "@example.invalid") + ",'{\"display_name\":\"P0 race fixture\"}');"
          "insert into auth.sessions(id,user_id,created_at,updated_at) values("
          + quote(session_id) + "," + quote(user_id) + ",clock_timestamp(),clock_timestamp());"
          "update public.profiles set is_active=true where id=" + quote(user_id) + ";"
          "insert into public.user_roles(user_id,role) values(" + quote(user_id) + ",'admin') on conflict do nothing;",
          "setup")

    ep = endpoint("cas")
    next_intent = str(uuid.uuid4())
    writer = hold(ep, "cas-first")
    follower = start(sync(ep, 0, "admin-test", "主二堂", next_intent), "cas-second")
    wait_for("cas-second", "wait_event_type='Lock'")
    release(writer, sync(ep, 0, "admin-test", "主一堂"))
    first, second = finish(writer, "cas-first"), finish(follower, "cas-second")
    require(first["outcome"] == "bound" and first["revision"] == 1
            and second["outcome"] == "conflict" and second["revision"] == 1,
            "Concurrent CAS writes must have exactly one winner")
    recovered = parse_result(query(sync(ep, 1, "admin-test", "主二堂", next_intent), "cas-reconcile"))
    require(recovered["outcome"] == "bound" and recovered["revision"] == 2
            and recovered["service_type"] == "主二堂", "Current intent must reconcile after a conflict")
    print("PASS two-connection CAS collision and current-target reconciliation", flush=True)

    # This reproduces the old default-clock-before-wait bug. The OFF statement
    # begins before the registration updates its timestamp, but executes later.
    ep = endpoint("off-wait")
    require(parse_result(query(sync(ep, 0, "admin-test", "主一堂"), "off-setup"))["revision"] == 1,
            "OFF fixture registration failed")
    writer = hold(ep, "off-register")
    stopper = start("select json_build_object('stopped',public.disable_admin_timeline_reminder_device("
                    + quote(user_id) + "," + quote(ep) + "));", "off-stop")
    wait_for("off-stop", "wait_event_type='Lock'")
    release(writer, sync(ep, 1, "admin-test", "主二堂"))
    finish(writer, "off-register")
    stopped = finish(stopper, "off-stop")
    actual = state(ep)
    require(stopped["stopped"] and not actual["enabled"] and actual["revision"] == 3,
            "An OFF queued before a newer registration must still stop it after acquiring the lock")
    print("PASS OFF uses a fresh clock after waiting for registration", flush=True)

    ep = endpoint("first-off")
    stopper = hold(ep, "first-off-stop")
    late = start(sync(ep, 0, "admin-test", "主一堂"), "first-off-late")
    wait_for("first-off-late", "wait_event_type='Lock'")
    release(stopper, sync(ep, 0, "off"))
    stopped, rejected = finish(stopper, "first-off-stop"), finish(late, "first-off-late")
    require(stopped["outcome"] == "disabled" and stopped["revision"] == 1
            and rejected["outcome"] == "conflict" and not state(ep)["enabled"],
            "First-ever OFF must create a tombstone before a delayed initial ON")
    print("PASS first OFF fences a delayed initial registration", flush=True)

    query("insert into public.timeline_nodes(id,service_type,time,title,sort_order,is_active) values("
          + quote(nodes[0]) + ",'主一堂','11:00','P0 race first',0,true),("
          + quote(nodes[1]) + ",'主二堂','11:00','P0 race second',0,true);", "node-setup")
    ep = endpoint("switch-take")
    require(parse_result(query(sync(ep, 0, "admin-test", "主一堂", at="2030-01-06 10:30:00+08"),
                               "take-setup"))["outcome"] == "bound", "Take fixture registration failed")
    query("select count(*) from public.claim_admin_timeline_reminders('2030-01-06 11:00:00+08',50);", "claim")
    delivery = query("select l.id from background_reminder_private.admin_test_deliveries l "
                     "join background_reminder_private.admin_test_devices d on d.id=l.device_id "
                     "where d.endpoint=" + quote(ep) + " and l.scheduled_at='2030-01-06 11:00:00+08';", "claim-id")
    require(bool(delivery), "Expected one pending claim")
    switcher = hold(ep, "take-switch")
    taker = start("select json_build_object('taken',count(*)) from public.take_admin_timeline_reminder("
                  + quote(delivery) + ",'2030-01-06 11:00:02+08');", "take-old")
    wait_for("take-old", "wait_event_type='Lock'")
    release(switcher, sync(ep, 1, "admin-test", "主二堂", at="2030-01-06 11:00:01+08"))
    switched, taken = finish(switcher, "take-switch"), finish(taker, "take-old")
    require(switched["outcome"] == "bound" and switched["service_type"] == "主二堂" and taken["taken"] == 0,
            "A take waiting behind a service switch must recheck and reject the old claim")
    print("PASS service switch invalidates an old claim waiting for take", flush=True)

    # A fresh fixture verifies that serialization still consumes a claim once.
    ep = endpoint("double-take")
    query(sync(ep, 0, "admin-test", "主一堂", at="2030-01-06 10:30:00+08"), "double-setup")
    query("select count(*) from public.claim_admin_timeline_reminders('2030-01-06 11:00:00+08',50);", "double-claim")
    delivery = query("select l.id from background_reminder_private.admin_test_deliveries l "
                     "join background_reminder_private.admin_test_devices d on d.id=l.device_id "
                     "where d.endpoint=" + quote(ep) + " and l.scheduled_at='2030-01-06 11:00:00+08';", "double-id")
    statement = ("select json_build_object('taken',count(*)) from public.take_admin_timeline_reminder("
                 + quote(delivery) + ",'2030-01-06 11:00:02+08');")
    taker_a, taker_b = start(statement, "double-a"), start(statement, "double-b")
    results = [finish(taker_a, "double-a")["taken"], finish(taker_b, "double-b")["taken"]]
    require(sorted(results) == [0, 1], "Concurrent workers must consume exactly one claim")
    print("PASS concurrent workers consume a claim once", flush=True)
finally:
    for process in processes:
        if process.poll() is None:
            process.terminate()
            try:
                process.communicate(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.communicate()
    # Cleanup is limited to this run's generated identifiers, even on failure.
    query("delete from public.timeline_nodes where id in (" + ",".join(quote(n) for n in nodes) + ");"
          "delete from auth.sessions where user_id=" + quote(user_id) + ";"
          "delete from auth.users where id=" + quote(user_id) + ";", "cleanup")

print("PASS all local binding concurrency checks; fixtures cleaned", flush=True)
