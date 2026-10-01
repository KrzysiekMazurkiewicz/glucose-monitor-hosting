-- Znacznik „zwrot obsłużony” dla wpłat odebranych na koncie zawieszonym przez admina (audit payment.received_on_admin_suspended).
-- NULL = jeszcze niezwrócona (flaga paidWhileAdminSuspended w adminie świeci); ustawiany wyłącznie przez POST /v1/admin/payments/:id/mark-refunded.
ALTER TABLE payments ADD COLUMN refund_handled_at timestamptz NULL;
