/**
 * Visible e-mail. The address may wrap only before "@" (a `<wbr>`), never inside the local part
 * or the domain, and never with a hyphen. `translate="no"` keeps the browser from rewriting it.
 */
export function EmailAddress({ email }: { email: string }) {
  const at = email.lastIndexOf('@');
  const local = at > 0 ? email.slice(0, at) : email;
  const domain = at > 0 ? email.slice(at + 1) : '';
  return (
    <span className="hyphens-none break-normal" translate="no">
      <span className="whitespace-nowrap">{local}</span>
      {domain ? (
        <>
          <wbr />
          <span className="whitespace-nowrap">@{domain}</span>
        </>
      ) : null}
    </span>
  );
}
