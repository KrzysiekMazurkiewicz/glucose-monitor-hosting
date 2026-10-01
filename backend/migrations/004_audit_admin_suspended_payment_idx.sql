-- Flaga paidWhileAdminSuspended / unrefundedPayments (GET /v1/admin/accounts) dopasowuje wpisy audytu do płatności po meta->>'paymentId'.
-- Częściowy indeks tylko dla tej jednej akcji (mały, bez narzutu na resztę audit_log).
CREATE INDEX audit_log_admin_suspended_payment_idx ON audit_log ((meta->>'paymentId')) WHERE action = 'payment.received_on_admin_suspended';
