-- Rola w panelu admina. NULL = właściciel (pełny administrator), jak dotychczas.
-- support i finance logują się jak admin (role=admin, 2FA), ale nie zapisują limitów ani podglądu pojemności.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS panel_role text;
ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_panel_role_chk;
ALTER TABLE accounts ADD CONSTRAINT accounts_panel_role_chk CHECK (panel_role IS NULL OR panel_role IN ('owner', 'support', 'finance'));
