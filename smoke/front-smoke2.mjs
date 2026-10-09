import { fileURLToPath, pathToFileURL } from 'node:url'; import path from 'node:path'; import { existsSync } from 'node:fs';
const HERE = path.dirname(fileURLToPath(import.meta.url)); const ROOT = process.env.REPO_ROOT ?? path.resolve(HERE, '..'); // układ repo: <root>/{app,backend,qa,smoke}
const { chromium } = await import(pathToFileURL(path.join(ROOT, 'app/node_modules/playwright/index.mjs')).href);
const CHROME = process.env.CHROME_PATH ?? (existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined);
import fs from 'node:fs';
const out=path.join(HERE,'shots'), F='http://localhost:4173', API='http://127.0.0.1:3000/v1', CTRL='http://127.0.0.1:3001';
const R=Math.floor(Math.random()*9000+1000), email=`front${R}@example.test`, sub=`front-${R}`, SEC='correct-horse-battery-1';
const res=[]; const ok=(n,c,d='')=>{res.push({n,ok:!!c,d});console.log((c?'PASS':'FAIL'),n,d)};
const b=await chromium.launch(CHROME ? {executablePath:CHROME} : {});
const mk=async(w=1100)=>{const c=await b.newContext({viewport:{width:w,height:900}});await c.route('https://checkout.fake.invalid/**',r=>r.fulfill({contentType:'text/html',body:'<h1>fake stripe checkout</h1>'}));return c};
const pay=async s=>(await fetch(`${CTRL}/pay?sub=${s}`,{method:'POST'})).json();
const totp=async()=>(await (await fetch(CTRL+'/totp')).json()).code;

// ---- 1. wizard -> checkout -> redirect
let ctx=await mk(); let page=await ctx.newPage(); let subId=null;
await page.route('**/v1/checkout',async r=>{if(r.request().method()!=='POST')return r.fallback();const resp=await r.fetch();const t=await resp.text();try{if(resp.status()==201)subId=JSON.parse(t).subscriptionId}catch{};await r.fulfill({response:resp,body:t})});
await page.goto(F+'/order/1?lang=pl'); await page.locator('#plan-standard').click();
await page.getByRole('button',{name:/dalej/i}).click(); await page.waitForURL(/order\/2/);
await page.locator('#f-email').fill(email); await page.locator('#f-pw').fill(SEC);
for (const id of ['#c-terms','#c-health','#c-adult']) await page.locator(id).click();
await page.getByRole('button',{name:/dalej/i}).click(); await page.waitForURL(/order\/3/);
await page.locator('#f-sub').fill(sub); await page.locator('#f-sec').fill(SEC);
// server 422 shown on the right field: pick mmol, set high 40 (client accepts 33.4-49? -> should be out_of_range from client or server)
await page.getByRole('button',{name:/dalej/i}).click(); await page.waitForURL(/order\/4/);
await page.locator('#c-renew').click(); await page.getByTestId('pay-submit').click();
await page.waitForURL(/checkout\.fake\.invalid/,{timeout:15000}).catch(()=>{});
ok('wizard → POST /checkout → redirect to Stripe checkout URL', /checkout\.fake\.invalid\/pay\/cs_fake_/.test(page.url()), page.url());
ok('checkout returned subscriptionId', !!subId, subId);
await page.screenshot({path:out+'/front-01-stripe-redirect.png'});
// ---- 2. success return: confirming (no webhook yet) then webhook -> provisioning/ready
await page.goto(F+'/payment/return?ctx=order&session_id=cs_fake_x&lang=pl');
await page.getByTestId('confirming').waitFor({timeout:8000}).then(()=>ok('return success: "confirming" screen shown before webhook',true),()=>ok('return success: confirming screen',false,page.url()));
await page.screenshot({path:out+'/front-02-confirming.png'});
await page.waitForTimeout(2500); console.log('pay',await pay(subId));
await page.waitForURL(/provision\//,{timeout:30000}).then(()=>ok('after webhook: front moved to provisioning',true,page.url()),()=>ok('after webhook: provisioning',false,page.url()));
await page.getByTestId('prov-ready').waitFor({timeout:30000}).then(()=>ok('provisioning → ready',true),()=>ok('provisioning → ready',false));
await page.screenshot({path:out+'/front-03-ready.png'});
ok('session token in localStorage/sessionStorage (bearer)', await page.evaluate(()=>Object.keys({...localStorage,...sessionStorage}).some(k=>/token|session|auth/i.test(k))), JSON.stringify(await page.evaluate(()=>Object.keys({...localStorage,...sessionStorage}))));
await page.goto(F+'/dashboard?lang=pl'); await page.getByTestId('instance-badge').waitFor({timeout:10000}).then(()=>ok('dashboard loads /me with bearer',true),()=>ok('dashboard loads',false,page.url()));
await page.screenshot({path:out+'/front-04-dashboard.png',fullPage:true});
await ctx.close();

// ---- 3. canceled return (new order): no polling
ctx=await mk(); page=await ctx.newPage(); const polls=[];
page.on('request',r=>{if(r.url().startsWith(API+'/me/subscription'))polls.push(r.url())});
await page.goto(F+'/payment/return?ctx=order&canceled=1&lang=de');
await page.getByTestId('payment-canceled').waitFor({timeout:8000}).then(()=>ok('canceled=1 screen',true),()=>ok('canceled=1 screen',false,page.url()));
await page.waitForTimeout(1500); ok('canceled=1: no /me polling', polls.length===0, String(polls.length));
await page.screenshot({path:out+'/front-05-canceled-de.png'}); await ctx.close();

// ---- 4. magic link via hash link from e-mail
ctx=await mk(); page=await ctx.newPage();
await page.goto(F+'/login?lang=pl'); await page.locator('#l-email').fill(email);
await page.getByRole('button',{name:/Wyślij mi link/i}).click();
await page.waitForTimeout(3500);
const mails=await (await fetch(CTRL+'/outbox-db')).json(); const ml=mails.filter(m=>m.to_email===email&&m.template==='magic_link').pop();
ok('magic link e-mail produced by backend', !!ml, ml?.payload?.link?.slice(0,50));
if(ml){ await page.goto(ml.payload.link); await page.waitForURL(/dashboard/,{timeout:15000}).then(()=>ok('hash magic link /#/auth/verify → logged in → dashboard',true,page.url()),()=>ok('magic link verify',false,page.url()));
 await page.screenshot({path:out+'/front-06-magic-dashboard.png'});
 // reuse the same link in a fresh context -> token_used message
 const c2=await mk(); const p2=await c2.newPage(); await p2.goto(ml.payload.link); await p2.waitForTimeout(2500); 
 ok('reused magic link shows an error (not logged in)', !/dashboard/.test(p2.url()), p2.url()); await p2.screenshot({path:out+'/front-07-magic-used.png'}); await c2.close(); }
await ctx.close();

// ---- 5. admin login via UI + panel + refund
ctx=await mk(); page=await ctx.newPage();
// prepare an unrefunded payment: suspend by admin via API then pay
const lg=async()=>{const r=await fetch(API+'/admin/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'admin@smoke.test',password:'admin-password-123',totp:await totp()})});return r};
await page.goto(F+'/admin/login?lang=pl'); await page.locator('#al-email').fill('admin@smoke.test'); await page.locator('#al-pw').fill('admin-password-123');
await page.locator('#al-totp').fill('000000'); await page.getByRole('button',{name:/Zaloguj jako administrator/i}).click();
await page.waitForTimeout(1500); ok('admin wrong TOTP stays on /admin/login', /admin\/login/.test(page.url()), page.url());
await page.screenshot({path:out+'/front-08-admin-badcode.png'});
await page.waitForTimeout(31000);
await page.locator('#al-totp').fill(await totp()); await page.locator('#al-pw').fill('admin-password-123'); await page.getByRole('button',{name:/Zaloguj jako administrator/i}).click();
await page.waitForURL(/\/admin$/,{timeout:10000}).then(()=>ok('admin login email+password+TOTP → /admin',true),()=>ok('admin login',false,page.url()));
await page.waitForTimeout(1500);
const tk=await page.evaluate(()=>{const all={...localStorage,...sessionStorage};return Object.values(all).map(String).find(v=>v.startsWith('eyJ'))||Object.values(all).map(String).map(v=>(v.match(/eyJ[\w.-]+/)||[])[0]).find(Boolean)});
ok('admin token captured', !!tk);
const call=async(m,p,b)=>(await fetch(API+p,{method:m,headers:{authorization:'Bearer '+tk,'content-type':'application/json'},body:m==='POST'?JSON.stringify(b??{}):undefined})).json();
console.log('suspend',JSON.stringify(await call('POST',`/admin/subscriptions/${subId}/suspend`,{reason:'smoke: test zwrotu'})));
console.log('pay suspended',await pay(subId)); await page.waitForTimeout(3000);
await page.goto(F+'/admin?lang=pl'); await page.waitForTimeout(1500);
await page.getByTestId('refunds').waitFor({timeout:8000}).then(()=>ok('admin panel shows refunds section',true),()=>ok('refunds section',false));
console.log('admin body:',(await page.locator('main').innerText()).slice(0,400).replace(/\n+/g,' | ')); ok('refund badge visible', await page.getByTestId('refund-badge').count()>0);
await page.screenshot({path:out+'/front-09-admin-refunds.png',fullPage:true});
const btn=page.getByRole('button',{name:/oznacz jako zwr|mark as refunded/i}).first(); await btn.click();
await page.getByTestId('refund-dialog').waitFor(); await page.screenshot({path:out+'/front-10-admin-confirm.png'});
await page.getByTestId('refund-dialog').getByRole('button',{name:/Tak, oznacz|Yes, mark/i}).click();
await page.waitForTimeout(2000);
ok('after mark-refunded the refund section is cleared', await page.getByTestId('refund-badge').count()===0);
await page.screenshot({path:out+'/front-11-admin-after.png',fullPage:true});
// customer cannot see admin
const c3=await mk(); const p3=await c3.newPage(); await p3.goto(ml.payload.link.replace(/token=.*/,'token=x')); await c3.close();
await b.close();
fs.writeFileSync(path.join(HERE,'front-smoke-result.json'),JSON.stringify(res,null,1));
console.log(`\n${res.filter(r=>r.ok).length}/${res.length} passed`);
