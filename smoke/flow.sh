cd "$(dirname "${BASH_SOURCE[0]}")"; ML="$(mktemp)"
A=http://127.0.0.1:3000/v1; J='-H content-type:application/json'; R=$RANDOM
E=smoke$R@example.test
S=$(curl -s $J -X POST $A/signup -d "{\"email\":\"$E\",\"password\":\"correct horse battery\",\"locale\":\"pl\",\"timezone\":\"Europe/Warsaw\",\"consents\":{\"terms\":true,\"privacy\":true,\"healthData\":true}}")
TOKEN=$(echo $S | python3 -c "import sys,json;print(json.load(sys.stdin)['session']['token'])")
AID=$(echo $S | python3 -c "import sys,json;print(json.load(sys.stdin)['accountId'])")
C=$(curl -s $J -H "authorization: Bearer $TOKEN" -H "idempotency-key: smoke-ok-$R-$RANDOM" -X POST $A/checkout -d "{\"planId\":\"standard-month-eur\",\"subdomain\":\"smoke-$R\",\"apiSecret\":\"my-very-secret-api-123\",\"method\":\"card\",\"settings\":{\"units\":\"mmol\",\"timezone\":\"Europe/Warsaw\",\"language\":\"pl\"},\"instanceSettings\":{\"units\":\"mmol\",\"bgLow\":3.1,\"bgTargetBottom\":4.4,\"bgTargetTop\":10,\"bgHigh\":14.4,\"alarmLow\":false}}")
SUB=$(echo $C | python3 -c "import sys,json;print(json.load(sys.stdin)['subscriptionId'])")
echo "account=$AID sub=$SUB email=$E"
echo "== pay webhook"; curl -s -X POST http://127.0.0.1:3001/pay?sub=$SUB; echo
sleep 2
echo "== /me after payment"; curl -s -H "authorization: Bearer $TOKEN" $A/me | python3 -c "import sys,json;d=json.load(sys.stdin);print(d.get('role'),(d.get('subscription') or {}).get('status'),(d.get('instance') or {}).get('status'))"
echo "== magic link"; curl -s -o /dev/null -w "request HTTP %{http_code}\n" $J -X POST $A/auth/magic-link -d "{\"email\":\"$E\"}"; sleep 3
curl -s http://127.0.0.1:3001/outbox-db | python3 - "$E" "$ML" <<'PY'
import sys,json
d=[x for x in json.load(sys.stdin) if x['to_email']==sys.argv[1] and x['template']=='magic_link']
print('mails:',len(d), d[-1]['status'] if d else ''); 
if d:
  l=d[-1]['payload']['link']; print('link:',l[:60]+'…'); open(sys.argv[2],'w').write(l.split('token=')[1])
PY
T=$(cat "$ML"); rm -f "$ML"
curl -s -w '\nHTTP %{http_code}\n' $J -X POST $A/auth/magic-link/verify -d "{\"token\":\"$T\"}" | cut -c1-160
echo "-- replay"; curl -s -w ' HTTP %{http_code}\n' $J -X POST $A/auth/magic-link/verify -d "{\"token\":\"$T\"}" | python3 -c "import sys;print(sys.stdin.read()[:260])"
echo $TOKEN > token.txt; echo $AID > aid.txt; echo $SUB > sub.txt; echo $E > email.txt
