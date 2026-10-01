function redact(v: any): any {
  if (Array.isArray(v)) return v.map(redact);
  if (v && typeof v === 'object') {
    const o: any = {};
    for (const [k, x] of Object.entries(v)) o[k] = k === 'token' && typeof x === 'string' && x.length > 20 ? '<token>' : k === 'apiSecret' ? '<apiSecret>' : k === 'link' ? '<link>' : k === 'email' && typeof x === 'string' ? '<email>' : k === 'password' ? '<password>' : k === 'totp' ? '<totp>' : redact(x);
    return o;
  }
  return v;
}
export function redactForSave(run: string, cases: any[], recs: any[]) {
  return {
    runId: run, at: new Date().toISOString(), cases,
    responses: recs.map((r) => ({ n: r.n, label: r.label, method: r.method, path: r.path.replace(/token=[^&]+/, 'token=<token>'), status: r.status, ctype: r.ctype, auth: r.auth, op: r.validation.op, schemaChecked: r.validation.schemaChecked, issues: r.validation.issues, notes: r.validation.notes, reqIssues: r.reqIssues, reqBody: redact(r.reqBody), body: redact(r.body) })),
  };
}
