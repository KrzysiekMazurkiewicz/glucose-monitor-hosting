import { fileURLToPath, pathToFileURL } from 'node:url'; import path from 'node:path'; import { existsSync } from 'node:fs';
const HERE = path.dirname(fileURLToPath(import.meta.url)); const ROOT = process.env.REPO_ROOT ?? path.resolve(HERE, '..'); // układ repo: <root>/{app,backend,qa,smoke}
const { chromium } = await import(pathToFileURL(path.join(ROOT, 'app/node_modules/playwright/index.mjs')).href);
const CHROME = process.env.CHROME_PATH ?? (existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined);
const out=path.join(HERE,'shots'), F='http://localhost:4173';
const R=Math.floor(Math.random()*9000+1000), email=`front${R}@example.test`, sub=`front-${R}`, SEC='correct-horse-battery-1';
const b=await chromium.launch(CHROME ? {executablePath:CHROME} : {}); const ctx=await b.newContext({viewport:{width:1100,height:900}}); const page=await ctx.newPage();
const reqs=[]; page.on('response',r=>{if(r.url().includes(':3000'))reqs.push(`${r.request().method()} ${new URL(r.url()).pathname} ${r.status()}`)});
page.on('console',m=>{if(m.type()==='error')console.log('console.error:',m.text().slice(0,200))});
const log=(...a)=>console.log(...a);
await page.goto(F+'/order/1'); await page.waitForSelector('#plan-standard'); await page.locator('#plan-standard').click();
await page.getByRole('button',{name:/^continue/i}).click(); await page.waitForURL(/order\/2/);
await page.locator('#f-email').fill(email); await page.locator('#f-pw').fill(SEC);
for (const id of ['#c-terms','#c-health','#c-adult']) await page.locator(id).click();
await page.getByRole('button',{name:/^continue/i}).click(); await page.waitForURL(/order\/3/);
await page.locator('#f-sub').fill(sub); await page.waitForSelector('[data-testid=sub-status]'); await page.waitForTimeout(800);
log('subdomain status:', (await page.getByTestId('sub-status').innerText()).replace(/\s+/g,' '));
await page.locator('#f-sec').fill(SEC);
// instance settings: mmol + 40 -> server 422 out_of_range shown at field (client validation bypassed by using a valid value first, then see server)
await page.screenshot({path:out+'/front-step3.png',fullPage:true});
await page.getByRole('button',{name:/^continue/i}).click(); await page.waitForURL(/order\/4/);
const pp = await page.getByRole('radio',{name:/paypal/i}).count(); log('PayPal option visible (paypal disabled in caps):', pp);
await page.locator('#c-renew').click(); await page.screenshot({path:out+'/front-step4.png',fullPage:true});
await page.getByTestId('pay-submit').click();
await page.waitForURL(/checkout\.fake\.invalid/,{timeout:15000}).catch(()=>{});
log('redirected to:', page.url());
await page.screenshot({path:out+'/front-after-pay-click.png'}).catch(()=>{});
// simulate Stripe return (success) -> front must poll /me and go to provisioning after webhook
const subId=await (await fetch('http://127.0.0.1:3001/checkouts')).json();
log('checkouts known to backend:', subId.length);
log('API calls:\n  '+reqs.join('\n  '));
globalThis.__E=email; 
await b.close(); console.log(JSON.stringify({email,sub,SEC}));
