#!/bin/sh
# Document counts of every collection in every database except admin/config/local, one line `db.collection count`, sorted.
# Read-only. Used by REPLSET-QNAP.md to prove that switching mongod to a replica set (and back) kept every document:
# run it before and after, then `diff` the two files. Prints names and numbers only, never the connection string.
#
# Environment (same as init-replset.sh): MONGO_ADMIN_URI or MONGO_ADMIN_URI_FROM=<container>, MONGO_CONTAINER (docker exec mongosh).
#   ssh $Q "MONGO_ADMIN_URI_FROM=glucohost-staging-orchestrator-1 MONGO_CONTAINER=glucohost-staging-mongo-1 sh -s" < backend/ops/mongo/count-docs.sh > counts-before.txt
main() {
  command -v docker >/dev/null 2>&1 || PATH="$PATH:/share/CACHEDEV1_DATA/.qpkg/container-station/bin"
  if [ -z "${MONGO_ADMIN_URI:-}" ] && [ -n "${MONGO_ADMIN_URI_FROM:-}" ]; then
    MONGO_ADMIN_URI=$(docker inspect "$MONGO_ADMIN_URI_FROM" --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null | sed -n 's/^MONGO_ADMIN_URI=//p' | head -n 1)
  fi
  if [ -z "${MONGO_ADMIN_URI:-}" ]; then
    echo "ERROR: set MONGO_ADMIN_URI (or MONGO_ADMIN_URI_FROM=<container with MONGO_ADMIN_URI in its environment>)" >&2
    return 1
  fi
  export MONGO_ADMIN_URI
  JS='
const raw = process.env.MONGO_ADMIN_URI || "";
const m = /^mongodb:\/\/(?:[^@/]*@)?([^/?]+)(\/?)/.exec(raw);
if (!m) { print("ERROR: MONGO_ADMIN_URI must start with mongodb://"); quit(1); }
let uri = m[2] ? raw : raw.slice(0, m[0].length) + "/" + raw.slice(m[0].length);
if (!/[?&]directConnection=/.test(uri)) uri += (uri.includes("?") ? "&" : "?") + "directConnection=true";
let conn;
try { conn = new Mongo(uri); conn.getDB("admin").runCommand({ ping: 1 }); } catch (e) { print("ERROR: cannot connect to mongod: " + String(e.codeName || e.message).replace(/mongodb(\+srv)?:\/\/\S+/g, "mongodb://***")); quit(1); }
// a member that is not primary yet (right after a restart with --replSet) still answers the count
conn.setReadPref("primaryPreferred");
const lines = [];
for (const d of conn.getDB("admin").adminCommand({ listDatabases: 1, nameOnly: true }).databases) {
  if (["admin", "config", "local"].includes(d.name)) continue;
  const db = conn.getDB(d.name);
  for (const c of db.getCollectionInfos({ type: "collection" }, { nameOnly: true })) {
    if (c.name.startsWith("system.")) continue;
    lines.push(d.name + "." + c.name + " " + db.getCollection(c.name).countDocuments({}));
  }
}
print(lines.sort().join("\n"));
'
  if [ -n "${MONGO_CONTAINER:-}" ]; then
    out=$(docker exec -e MONGO_ADMIN_URI "$MONGO_CONTAINER" mongosh --quiet --nodb --norc --eval "$JS")
  else
    out=$(mongosh --quiet --nodb --norc --eval "$JS")
  fi
  rc=$?
  if [ "$rc" -ne 0 ]; then
    printf '%s\n' "$out" >&2
    return "$rc"
  fi
  printf '%s\n' "$out" | LC_ALL=C sort
}
main </dev/null
