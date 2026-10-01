import json,urllib.request,urllib.error,sys
A='http://127.0.0.1:3000/v1'
def call(method,path,body=None,token=None,headers=None):
    h={'content-type':'application/json'}
    if token:h['authorization']='Bearer '+token
    h.update(headers or {})
    r=urllib.request.Request(A+path,data=json.dumps(body).encode() if body is not None else None,method=method,headers=h)
    try:
        x=urllib.request.urlopen(r);return x.status,json.loads(x.read() or b'null'),dict(x.headers)
    except urllib.error.HTTPError as e:
        b=e.read();return e.code,(json.loads(b) if b else None),dict(e.headers)
def totp():
    d=json.load(urllib.request.urlopen('http://127.0.0.1:3001/totp'));return d if isinstance(d,str) else (d.get('code') or d.get('totp'))
def login(pw='admin-password-123',code=None):
    return call('POST','/admin/login',{'email':'admin@smoke.test','password':pw,'totp':code or totp()})
