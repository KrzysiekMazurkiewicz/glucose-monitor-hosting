/** Full-page navigation to an external payment page (Stripe Checkout; the mock checkout in dev). Isolated so tests can spy on it. */
export const redirect = {
  to(url: string): void {
    window.location.assign(url);
  },
};
