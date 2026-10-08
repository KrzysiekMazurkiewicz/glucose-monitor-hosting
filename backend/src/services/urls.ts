/** Szablony URL z configu. Podstawiamy tylko nasze znaczniki; `{CHECKOUT_SESSION_ID}` zostaje dosłownie – podstawia je Stripe (success_url). */
export type CheckoutCtx = 'order' | 'renewal' | 'upgrade';

export const magicLinkUrl = (template: string, token: string) => template.split('{token}').join(encodeURIComponent(token));
/** link z maila „potwierdź adres” (AUD-001): hash route jak magic link, front przenosi go na /auth/verify-email (lib/hashRoute) */
export const emailVerificationUrl = (appUrl: string, token: string) => `${appUrl.replace(/\/$/, '')}/#/auth/verify-email?token=${encodeURIComponent(token)}`;
/** ekran logowania (mail „hasło zmienione”: jeśli to nie Ty – zaloguj się linkiem i ustaw nowe) */
export const loginPageUrl = (appUrl: string) => `${appUrl.replace(/\/$/, '')}/login`;

export const checkoutReturnUrl = (template: string, ctx: CheckoutCtx) => template.split('{ctx}').join(ctx);
