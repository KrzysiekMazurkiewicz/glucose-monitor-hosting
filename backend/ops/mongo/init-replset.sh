#!/bin/sh
# Turns a mongod started with `--replSet rs0` into a working single-member replica set (rs.initiate). Needed only for
# GLUCOSE_SOURCE=changestream (MongoDB change streams require a replica set). Runbook: REPLSET-QNAP.md in this directory.
#
# Idempotent: an initialised set is only checked (exit 0), nothing is changed twice. A mongod without --replSet is left alone (exit 3).
# Prints one status line per step and never the connection string or a password.
#
# Environment:
#   MONGO_ADMIN_URI       root connection string, e.g. mongodb://mongoadmin:<pw>@mongo:27017/?authSource=admin (the orchestrator's MONGO_ADMIN_URI)
#   MONGO_ADMIN_URI_FROM  instead of MONGO_ADMIN_URI: name of a container whose environment holds MONGO_ADMIN_URI (read with docker inspect, also when stopped)
#   MONGO_CONTAINER       run mongosh inside this container (docker exec; the QNAP host has no mongosh). Empty = local mongosh.
#   RS_NAME               replica set name, must equal mongod --replSet (default rs0)
#   RS_HOST               member address exactly as the clients (Nightscout containers, orchestrator, backup) reach it: mongo:27017 on the
#                         QNAP stack, mongo-saas:27017 in backend/docker-compose.yml. Default: first host of MONGO_ADMIN_URI.
#
# Usage on the QNAP (from a computer with the repo clone, like backend/deploy/release/*):
#   ssh $Q "MONGO_ADMIN_URI_FROM=glucohost-staging-orchestrator-1 MONGO_CONTAINER=glucohost-staging-mongo-1 RS_HOST=mongo:27017 sh -s" < backend/ops/mongo/init-replset.sh
# Exit codes: 0 PRIMARY, 1 usage or connection error, 2 member of another replica set, 3 mongod without --replSet, 4 no PRIMARY within 60 s,
#             5 initialised with a different member address than RS_HOST (clients would look for the wrong host; see REPLSET-QNAP.md).
# The whole script is one function called with </dev/null, so it can be piped through `ssh ... sh -s` (bash 3.2 in POSIX mode on the QNAP).
main() {
  command -v docker >/dev/null 2>&1 || PATH="$PATH:/share/CACHEDEV1_DATA/.qpkg/container-station/bin"
  if [ -z "${MONGO_ADMIN_URI:-}" ] && [ -n "${MONGO_ADMIN_URI_FROM:-}" ]; then
    MONGO_ADMIN_URI=$(docker inspect "$MONGO_ADMIN_URI_FROM" --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null | sed -n 's/^MONGO_ADMIN_URI=//p' | head -n 1)
  fi
  if [ -z "${MONGO_ADMIN_URI:-}" ]; then
    echo "ERROR: set MONGO_ADMIN_URI (or MONGO_ADMIN_URI_FROM=<container with MONGO_ADMIN_URI in its environment>)"
    return 1
  fi
  export MONGO_ADMIN_URI
  RS_NAME=${RS_NAME:-rs0}
  RS_HOST=${RS_HOST:-}
  export RS_NAME RS_HOST
  # The JavaScript reads everything from process.env: the connection string is never part of a command line (ps, shell history).
  JS='
const fail = (code, msg) => { print(msg); quit(code); };
const scrub = (e) => String((e && (e.codeName || e.message)) || e).replace(/mongodb(\+srv)?:\/\/\S+/g, "mongodb://***");
const raw = process.env.MONGO_ADMIN_URI || "";
const name = process.env.RS_NAME || "rs0";
const m = /^mongodb:\/\/(?:[^@/]*@)?([^/?]+)(\/?)/.exec(raw);
if (!m) fail(1, "ERROR: MONGO_ADMIN_URI must start with mongodb:// (mongodb+srv is not supported here)");
let host = process.env.RS_HOST || m[1].split(",")[0];
if (!/:\d+$/.test(host)) host += ":27017";
// direct connection: before rs.initiate the member is not a primary yet, so normal server selection would time out
let uri = m[2] ? raw : raw.slice(0, m[0].length) + "/" + raw.slice(m[0].length);
if (!/[?&]directConnection=/.test(uri)) uri += (uri.includes("?") ? "&" : "?") + "directConnection=true";
let admin;
try { admin = new Mongo(uri).getDB("admin"); admin.runCommand({ ping: 1 }); } catch (e) { fail(1, "ERROR: cannot connect to mongod: " + scrub(e)); }
// mongosh runs this as async code: the result has to be assigned inside try, a bare `return admin.runCommand(c)` escapes the catch
const cmd = (c) => { try { const r = admin.runCommand(c); return r; } catch (e) { return { ok: 0, code: e.code, codeName: e.codeName, errmsg: scrub(e) }; } };
let hello = cmd({ hello: 1 });
if (hello.setName && hello.setName !== name) fail(2, "ERROR: mongod already belongs to replica set " + hello.setName + ", expected " + name + "; nothing changed");
if (!hello.setName) {
  const st = cmd({ replSetGetStatus: 1 });
  if (st.code === 76) fail(3, "ERROR: mongod runs without --replSet (start it with docker-compose.mongo-replset.yml first); nothing changed");
  if (st.code !== 94) fail(1, "ERROR: unexpected replica set state: " + (st.codeName || st.errmsg || "unknown"));
  const r = cmd({ replSetInitiate: { _id: name, members: [{ _id: 0, host: host }] } });
  if (!r.ok) fail(1, "ERROR: replSetInitiate failed: " + (r.codeName || "") + " " + scrub(r.errmsg || ""));
  print("initiated replica set " + name + " with member " + host);
} else {
  print("replica set " + name + " already initiated, nothing to do");
}
for (let i = 0; i < 60; i++) {
  hello = cmd({ hello: 1 });
  if (hello.isWritablePrimary) {
    const members = (cmd({ replSetGetConfig: 1 }).config || { members: [] }).members.map((x) => x.host);
    if (!members.includes(host)) fail(5, "ERROR: replica set " + name + " is PRIMARY but its members are " + members.join(",") + ", not " + host + " (see REPLSET-QNAP.md, troubleshooting)");
    fail(0, "OK: replica set " + name + " PRIMARY, members: " + members.join(","));
  }
  sleep(1000);
}
fail(4, "ERROR: no PRIMARY after 60 s (check: docker logs of the mongo container)");
'
  if [ -n "${MONGO_CONTAINER:-}" ]; then
    docker exec -e MONGO_ADMIN_URI -e RS_NAME -e RS_HOST "$MONGO_CONTAINER" mongosh --quiet --nodb --norc --eval "$JS"
  else
    mongosh --quiet --nodb --norc --eval "$JS"
  fi
}
main </dev/null
