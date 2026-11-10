/**
 * The port the UI depends on. Adapters: HttpApi (real backend, paths/DTOs from backend/openapi.yaml under /v1)
 * and MockApi (in-memory, returns the SAME shapes).
 * Methods marked MOCK-ONLY have no backend endpoint yet ("brak w backendzie", see CONTRACT.md): the mock implements
 * them, the http adapter rejects them with code `not_in_backend` (or returns null where the UI can degrade).
 * Every method rejects with ApiError (RFC 7807 body) on failure.
 */
import type {
  PaymentMethodType,
  AdminActivityDto,
  AdminBuildsDto,
  AdminAccountDeletionDto, AdminClientDto, AdminClientImpactDto, AdminPersonDeletionDto, AdminSuspendResultDto, AdminWebhookResolutionDto, AdminWebhookReviewDto,
  AdminCustomerDto,
  AdminGrantDto,
  AdminGrantRequest,
  AdminInstancesDto,
  AdminLogDto,
  AdminRateLimitsDto,
  AdminLogWho,
  AdminPaymentDto,
  AdminRevenueDto,
  AdminRegionsDto,
  AdminServersDto,
  AdminSettingsDto,
  AdminLimitsPreviewDto,
  AdminLimitsPreviewRequest,
  AdminLimitsUpdate,
  AdminLimitsUpdateResult,
  AdminAttentionDto,
  AdminWebhookDto,
  AdminWebhookPageDto,
  AdminWebhookQueueStatus,
  AdminWebhookRetryDto,
  AdminLoginRequest,
  MarkRefundedResultDto,
  AdminCustomersPageDto,
  AdminCustomersQuery,
  AdminEventDto,
  AdminMetricsDto,
  BackupsDto,
  ChangePlanRequest,
  ChangePlanResultDto,
  CheckoutRequest,
  CheckoutResponseDto,
  CountryHintDto,
  CountryResultDto,
  DeleteAccountResultDto,
  RemoveInstanceResultDto,
  ExportDto,
  GlucoseItemDto,
  InstancePrefsDto,
  DataSourceDto,
  MealCardsDto,
  DataSourcesDto,
  DataSourceUpdate,
  UploaderConfigDto,
  InstancePrefsUpdate,
  ProfileInput,
  SupplyDelivery,
  SupplyItemUpdate,
  SupplyReminderUpdate,
  AapsBuildDto,
  AapsBuildRequest,
  AapsBuildWindowAdminDto,
  AapsBuildWindowDto,
  AapsBuilderDto,
  AapsDownloadDto,
  AapsKeyDto,
  AapsStateDto,
  AapsVersionsDto,
  TherapyDto,
  AdminPlanDto,
  FeaturePreviewDto,
  AdminPlanUpdate,
  AlertPersonDto,
  AlertRecipientDto,
  AlertRecipientInput,
  AlertChannelInput,
  AlertActResult,
  AlertChannelConfirmResult,
  AlertsDto,
  AlertsUpdate,
  ModeActivateInput,
  ModeInput,
  ModesDto,
  GearDto,
  PromoCodeCreate,
  SchoolCardDto,
  HostBackupPanelDto,
  AdminBuildDetailDto,
  ShareCreatedDto,
  SharedViewDto,
  ShareInput,
  ShareLinkDto,
  ShareListDto,
  ShiftsDto,
  ShiftsInput,
  ShiftSlot,
  SchoolCardInput,
  TeacherViewDto,
  IceCardDto,
  IceCardInput,
  IcePublicCardDto,
  PromoCodeDto,
  PromoQuoteDto,
  GearListDto,
  JournalDto,
  JournalEntryDto,
  JournalEntryInput,
  JournalEntryPatch,
  JournalKind,
  IntakeInput,
  IntakePatch,
  MedicationDto,
  MedicationInput,
  MedicationPatch,
  MedsFilterKind,
  MedsIntakeItemDto,
  MedsReadingItemDto,
  MedsViewDto,
  ReadingInput,
  ReadingPatch,
  ReportDto,
  VisitQuestionDto,
  VisitQuestionsDto,
  InvoiceDto,
  JoinWaitlistRequest,
  LoginRequest,
  MeDto,
  PaymentCapabilitiesDto,
  PaymentMethodInfoDto,
  OnboardingDto,
  OnboardingInput,
  PushSubscriptionInput,
  PushSubscriptionsDto,
  AppDeviceStatusDto,
  AppDevicesDto,
  AppPairingCodeDto,
  PaymentDto,
  PlansCatalogDto,
  RenewRequest,
  RenewResponseDto,
  RestartResultDto,
  SessionDto,
  SessionInfoDto,
  VerifyEmailResultDto,
  PasswordChangeRequest,
  SignupRequest,
  SignupResultDto,
  StatusDto,
  StatusExtrasDto,
  SystemVersionDto,
  SubdomainCheckDto,
  SubscriptionDto,
  UpgradeRequest,
  UpgradeResponseDto,
  WaitlistResultDto,
} from './types';

import type { MockFlags } from './mock/db';

export interface CallOptions {
  signal?: AbortSignal;
}

export interface GlucoApi {
  /* public */
  /** GET /v1/plans → `{ suggestedCurrency, items }`. `suggestedCurrency` is a hint. */
  getPlans(o?: CallOptions): Promise<PlansCatalogDto>;
  /** GET /v1/status (seats come from here – there is no /capacity) */
  getStatus(o?: CallOptions): Promise<StatusDto>;
  /** GET /v1/version (public): `{version, commit, builtAt, env}`. `builtAt` is ISO 8601 or null. No session, no CSRF. */
  getSystemVersion(o?: CallOptions): Promise<SystemVersionDto>;
  /** MOCK-ONLY: components, 30-day history, incidents. http → null (UI hides those sections) */
  getStatusExtras(o?: CallOptions): Promise<StatusExtrasDto | null>;
  /** GET /v1/billing/capabilities (public): methods (paypal only when enabled), currencies per method, blikMode, reminderDays */
  getPaymentCapabilities(o?: CallOptions): Promise<PaymentCapabilitiesDto>;
  /**
   * GET /v1/payment-methods[?currency=EUR] → items: the methods on offer with their currencies and mode (`recurring` xor `manualRenewal`). The wizard and the
   * pay dialog render exactly this list (nothing hard-coded). Without `currency` all enabled methods come back; with it only those accepting that currency.
   */
  getPaymentMethods(currency?: string, o?: CallOptions): Promise<PaymentMethodInfoDto[]>;
  /**
   * GET /v1/country/hint (public, never cached, nothing stored) → `{ country, source }`: where the visitor probably is (`CF-IPCountry`, then the region of
   * `Accept-Language`); `country` null = no hint. Pre-fills the country of the order form; the front cannot read the CF-IPCountry header itself.
   */
  getCountryHint(o?: CallOptions): Promise<CountryHintDto>;
  /** GET /v1/subdomain/{name}/available */
  checkSubdomain(name: string, o?: CallOptions): Promise<SubdomainCheckDto>;
  /** POST /v1/waitlist (202 {position}; no Idempotency-Key needed). `country`: the demand per country before a region opens (US, CA). */
  joinWaitlist(req: JoinWaitlistRequest): Promise<WaitlistResultDto>;

  /* auth */
  /** POST /v1/signup */
  signup(req: SignupRequest): Promise<SignupResultDto>;
  /** POST /v1/auth/login */
  login(req: LoginRequest): Promise<SessionInfoDto>;
  /**
   * POST /v1/admin/login – ONE step {email,password,totp}; 200 {session} (2 h, otp claim). 401 `invalid_credentials` | `totp_required`
   * (wrong / missing / already used code – ask for a NEW one), 422 `validation_error` (totp is not 6 digits), 429 `rate_limited`.
   */
  adminLogin(req: AdminLoginRequest): Promise<SessionInfoDto>;
  /** POST /v1/auth/magic-link (always 202) */
  requestMagicLink(email: string): Promise<void>;
  /**
   * POST /v1/auth/magic-link/verify {token} → {session}. Screen: features/auth/VerifyPage (/auth/verify and /#/auth/verify?token=).
   * 401 `token_expired` | `token_used` | `invalid_token`. The session is the httpOnly cookie; the response may carry a transitional Bearer `token`, which the adapter drops (nothing is stored in JS).
   */
  verifyMagicLink(token: string): Promise<SessionInfoDto>;
  /**
   * POST /v1/auth/verify-email {token} → {session, passwordReset}: the link from the "confirm your address" e-mail after sign-up (AUD-001). Screen: features/auth/VerifyPage
   * (/auth/verify-email and /#/auth/verify-email?token=). The first confirmation ends older sessions; the answer is a new session. Opened in the browser of the sign-up
   * (its session cookie goes along) the password stays; elsewhere the password set before it is removed – `passwordReset: true`, the screen asks for a new one.
   * 401 `token_expired` | `token_used` | `invalid_token`.
   */
  verifyEmail(token: string): Promise<VerifyEmailResultDto>;
  /**
   * POST /v1/auth/verify-email/code {code} (session of the sign-up) → {session}: the 6-digit code from the same e-mail typed in the wizard – the address is confirmed
   * and the password stays. 422 `verification_code_invalid` (`triesLeft`), 429 `verification_code_locked` after 5 wrong codes (the link still works).
   */
  verifyEmailCode(code: string): Promise<SessionInfoDto>;
  /** POST /v1/auth/verify-email/resend (session of the sign-up): a new link and code; 429 `verification_resend_throttled` (`retryAfterSeconds`) more often than every 60 s or over 5 an hour */
  resendEmailVerification(): Promise<void>;
  /**
   * PUT /v1/me/password {currentPassword?, newPassword} → {session}: set or change the password (confirmed address). Without `currentPassword` only right after a sign-in
   * with a link or code from the e-mail (15 min). Other sessions end; this device gets a new one. 403 `invalid_current_password` | `reauth_required`,
   * 409 `email_not_verified`, 422 `validation_error` (10–200 characters), 429 after repeated wrong current passwords.
   */
  setPassword(req: PasswordChangeRequest): Promise<SessionInfoDto>;
  /**
   * Called once at app start: GET /v1/auth/csrf (sets the gh_csrf cookie, the token is kept for X-CSRF-Token) and removal of the Bearer token older versions kept in
   * sessionStorage. Never rejects (a failing CSRF fetch is retried lazily before the first mutation).
   */
  initSession(): Promise<void>;
  /** POST /v1/auth/logout – customer and admin; revokes ALL tokens of the account server-side (token_version); a 401 (token already dead) is not an error */
  logout(): Promise<void>;
  /**
   * PUT /v1/me/country `{ country }` → `{ country }` (normalized). Allowed while the account has no country or no person yet; afterwards 409 `country_locked`
   * (support changes it). 409 `region_not_open` for a country whose region takes no people yet (US, CA), 422 `validation_error` on `country`.
   * The wizard calls it when the customer corrects the country after the wizard created the account and before the first person exists.
   */
  setCountry(country: string): Promise<CountryResultDto>;
  /** GET /v1/me folded into the UI session view (`role` customer | admin is always present) */
  getSession(o?: CallOptions): Promise<SessionDto>;

  /* customer */
  /** GET /v1/me */
  getMe(o?: CallOptions): Promise<MeDto>;
  /** GET /v1/me/subscription (`subscriptionId`: one of the account's instances, GET /v1/me/instances; omitted = the main one) */
  getSubscription(o?: CallOptions & { subscriptionId?: string }): Promise<SubscriptionDto>;
  /** POST /v1/checkout – Idempotency-Key required; paid plan → payment.checkoutUrl (one redirect to Stripe Checkout) */
  checkout(req: CheckoutRequest, key: string): Promise<CheckoutResponseDto>;
  /**
   * POST /v1/me/renew – Idempotency-Key required; billingMode=manual_renewal, or a recurring subscription whose provider subscription ended
   * (`providerSubscriptionEnded`: a new checkout of the same subscription, only a method that renews automatically); 409 suspended_by_admin for admin suspensions
   */
  renew(req: RenewRequest, key: string, subscriptionId?: string): Promise<RenewResponseDto>;
  /** POST /v1/me/cancel – end one subscription at period end (`cancel_at_period_end`). The person stays listed until then. Trial (`trial-14d`) is allowed. */
  cancelSubscription(subscriptionId?: string): Promise<SubscriptionDto>;
  /** POST /v1/me/resume */
  resumeSubscription(subscriptionId?: string): Promise<SubscriptionDto>;
  /** DELETE /v1/me {confirm:'DELETE'} → 202 (every subscription, sessions revoked). Not used to remove one person. */
  deleteAccount(): Promise<DeleteAccountResultDto>;
  /**
   * POST /v1/me/instance/remove?subscriptionId= {confirm:'DELETE'} → 202.
   * One Nightscout only: same scheduled_deletion + orchestrator purge as account deletion, but the login stays
   * (even if it was the last person) and siblings are untouched. Idempotency-Key required. Trial does not need Stripe.
   */
  removeInstance(subscriptionId: string, key: string): Promise<RemoveInstanceResultDto>;
  /** POST /v1/me/instance/restart (202, async; Idempotency-Key optional) */
  restartInstance(key: string, subscriptionId?: string): Promise<RestartResultDto>;
  /** GET /v1/me/backups (metadata only) */
  getBackups(o?: CallOptions & { subscriptionId?: string }): Promise<BackupsDto>;
  /** POST /v1/me/upgrade – trial → paid plan for one instance; Idempotency-Key required; 409 already_paid_plan | upgrade_pending | upgrade_not_allowed */
  upgrade(req: UpgradeRequest, key: string, subscriptionId?: string): Promise<UpgradeResponseDto>;
  /** GET /v1/me/payments (newest first) */
  listPayments(o?: CallOptions): Promise<PaymentDto[]>;
  /** GET /v1/me/glucose – the latest glucose snapshot of every instance of the account (oldest instance first) */
  getGlucose(o?: CallOptions): Promise<GlucoseItemDto[]>;
  /**
   * GET /v1/me/journal – own entries + read-only Nightscout entries with the glucose response, and a summary. A person without `screen_journal`
   * gets the own entries alone, read-only (no Nightscout entries, no response; owner's decision 9.10.2026)
   */
  getJournal(q: { subscriptionId?: string; days?: number; kind?: JournalKind }, o?: CallOptions): Promise<JournalDto>;
  /** POST /v1/me/journal (Idempotency-Key optional) */
  createJournalEntry(input: JournalEntryInput, key?: string, subscriptionId?: string): Promise<JournalEntryDto>;
  /** PATCH /v1/me/journal/{id} (own entries only) */
  updateJournalEntry(id: string, patch: JournalEntryPatch): Promise<JournalEntryDto>;
  /** DELETE /v1/me/journal/{id} – also without the screen (owner's decision 9.10.2026) */
  deleteJournalEntry(id: string): Promise<void>;
  /**
   * Health › Leki i pomiary (plan feature screen_meds: adding and changing are 403 screen_not_entitled without it; the view and deleting are not).
   * GET /v1/me/meds – the person's medications, the entries in a range (intakes, readings, HbA1c from the Journal) and the last intake of each medication.
   * Range: `from`/`to` (ISO, at most 366 days) or the last `days`; `kinds` filters. Nothing here is sent to Nightscout.
   */
  getMeds(q: { subscriptionId?: string; from?: string; to?: string; days?: number; kinds?: MedsFilterKind[] }, o?: CallOptions): Promise<MedsViewDto>;
  /** POST /v1/me/meds/medications (Idempotency-Key optional; 409 too_many_medications) */
  createMedication(input: MedicationInput, key?: string, subscriptionId?: string): Promise<MedicationDto>;
  /** PATCH /v1/me/meds/medications/{id} – also archive and restore (`archived`) */
  updateMedication(id: string, patch: MedicationPatch): Promise<MedicationDto>;
  /** DELETE /v1/me/meds/medications/{id} (409 medication_in_use when it has intakes: archive instead) */
  deleteMedication(id: string): Promise<void>;
  /** POST /v1/me/meds/intakes – only `medicationId` = now with the default dose (a double click with the same key is one entry) */
  createIntake(input: IntakeInput, key?: string): Promise<MedsIntakeItemDto>;
  /** PATCH /v1/me/meds/intakes/{id} */
  updateIntake(id: string, patch: IntakePatch): Promise<MedsIntakeItemDto>;
  /** DELETE /v1/me/meds/intakes/{id} (also "undo" after a quick save) */
  deleteIntake(id: string): Promise<void>;
  /** POST /v1/me/meds/readings – glucose (finger stick), weight, blood pressure, ketones, temperature (HbA1c goes through the Journal) */
  createReading(input: ReadingInput, key?: string, subscriptionId?: string): Promise<MedsReadingItemDto>;
  /** PATCH /v1/me/meds/readings/{id} */
  updateReading(id: string, patch: ReadingPatch): Promise<MedsReadingItemDto>;
  /** DELETE /v1/me/meds/readings/{id} */
  deleteReading(id: string): Promise<void>;
  /** GET /v1/me/meds/export.csv – the CSV text (medications, intakes, readings, HbA1c); also without screen_meds (one's own data, AUD-027) */
  exportMedsCsv(q: { subscriptionId?: string; days?: number }): Promise<string>;
  /** GET /v1/me/reports – 14 / 30 / 90 days */
  getReport(q: { subscriptionId?: string; days?: 14 | 30 | 90 }, o?: CallOptions): Promise<ReportDto>;
  /** GET /v1/me/reports/export.csv – the CSV text (readings + journal) */
  exportReportCsv(q: { subscriptionId?: string; days?: 14 | 30 | 90 }): Promise<string>;
  /** GET /v1/me/instance/preferences – journal in Nightscout, values, therapy reading */
  /** GET /v1/me/meal-cards – journal meals grouped by name with the averaged glucose response (Karty posiłków) */
  listMealCards(q: { subscriptionId?: string; days?: number }, o?: CallOptions): Promise<MealCardsDto>;
  /** GET /v1/me/data-sources – where the Nightscout of every person gets readings (Konfiguracja › Źródła danych); outside the plan, like the four data-source calls */
  listDataSources(o?: CallOptions): Promise<DataSourcesDto>;
  /** PUT /v1/me/data-source – LibreLinkUp / Dexcom Share are checked with the vendor first (422 data_source_rejected + errors[0].code) */
  setDataSource(body: DataSourceUpdate, subscriptionId?: string): Promise<DataSourceDto>;
  /** POST /v1/me/data-source/check – "Check again" (once a minute, 429 check_throttled) */
  checkDataSource(subscriptionId?: string): Promise<DataSourceDto>;
  /** GET /v1/me/data-source/uploader – URL + API secret for xDrip+ / AAPS / Loop, on demand */
  getUploaderConfig(subscriptionId?: string, o?: CallOptions): Promise<UploaderConfigDto>;
  /** GET /v1/me/school – the school card and teacher link of every person (Opieka › Pakiet szkolny) */
  listSchool(o?: CallOptions): Promise<{ items: SchoolCardDto[] }>;
  /** PUT /v1/me/school – 422 when high is not at least 40 above low; `showValue` = what the teacher sees (number or only the state) */
  saveSchool(body: SchoolCardInput, subscriptionId?: string): Promise<SchoolCardDto>;
  /** POST /v1/me/school/link – a new teacher link (the old one stops working) */
  createSchoolLink(subscriptionId?: string): Promise<SchoolCardDto>;
  /** DELETE /v1/me/school/link */
  revokeSchoolLink(subscriptionId?: string): Promise<SchoolCardDto>;
  /** GET /v1/school/:token – the teacher view, no login (404 for an unknown / turned-off link and when the person's plan lost the School pack); `showValue` false → no `value` / `delta5` in the response */
  getTeacherView(token: string, o?: CallOptions): Promise<TeacherViewDto>;
  /** GET /v1/me/ice – the ICE card of the people whose subscription has the screen (403 `screen_not_entitled` when none does; Opieka › Karta ICE) */
  listIce(subscriptionId?: string, o?: CallOptions): Promise<{ items: IceCardDto[] }>;
  /** PUT /v1/me/ice – the whole card; 422 for a bad phone (6 to 15 digits), birth date or too long text */
  saveIce(body: IceCardInput, subscriptionId?: string): Promise<IceCardDto>;
  /** POST /v1/me/ice/link – a new emergency link (the old one stops working); the owner's consent is sent with it, the card must be saved with a name first */
  createIceLink(subscriptionId?: string): Promise<IceCardDto>;
  /** DELETE /v1/me/ice/link – always allowed, even when the plan lost the screen; 204 */
  revokeIceLink(subscriptionId?: string): Promise<void>;
  /** GET /v1/ice/:token – what a stranger sees (public, no login); 404 for an unknown, turned-off or blocked link */
  getIcePublicCard(token: string, o?: CallOptions): Promise<IcePublicCardDto>;
  /** GET /v1/me/shifts – the on-call schedule of the account's alarm recipients (Opieka › Dyżury); only push, SMS and Telegram take an alarm over, an e-mail does not */
  getShifts(o?: CallOptions): Promise<ShiftsDto>;
  /** PUT /v1/me/shifts – 422 when the night does not start after the day or a recipient is not the account's */
  updateShifts(body: ShiftsInput): Promise<ShiftsDto>;
  /** PUT /v1/me/shifts/override – a swap for one day (yesterday to 14 days ahead); recipientId null = back to the schedule */
  setShiftOverride(body: { day: string; slot: ShiftSlot; recipientId: string | null }): Promise<ShiftsDto>;
  /** GET /v1/me/share – read-only links and who else has access (Opieka › Udostępnianie) */
  listShare(o?: CallOptions): Promise<ShareListDto>;
  /** POST /v1/me/share – 409 share_limit_reached at 20 live links; the PIN comes only in this answer */
  createShare(body: ShareInput, subscriptionId?: string): Promise<ShareCreatedDto>;
  /** DELETE /v1/me/share/:id */
  revokeShare(id: string): Promise<void>;
  /** POST /v1/me/share/:id/unlock – switches a link back on after the third PIN lock (counters from zero, the PIN stays); 404 `share_not_found` */
  unlockShare(id: string): Promise<ShareLinkDto>;
  /**
   * GET /v1/share/:token – public; 401 pin_required / pin_invalid (`pinLength`, `triesLeft`), 429 pin_locked (`retryAfterSeconds`; `blocked` after the third lock),
   * 404 for a revoked or expired link and when the person's plan lost Sharing (before any PIN, AUD-027)
   */
  getSharedView(token: string, pin: string | null, o?: CallOptions): Promise<SharedViewDto>;
  /** POST /v1/promo/check – the price with a promo code before paying (422 promo_invalid + errors[0].code) */
  checkPromo(body: { code: string; planId: string; interval?: 'month' | 'year'; currency?: 'EUR' | 'PLN' | 'USD' }): Promise<PromoQuoteDto>;
  /** GET /v1/me/alerts – alarm rules of every person, Telegram recipients, channels, history (Opieka › Powiadomienia) */
  getAlerts(o?: CallOptions): Promise<AlertsDto>;
  /** PUT /v1/me/alerts – rules and quiet hours of one person (422 validation_error for a threshold out of range); `quiet.muteLow` silences the ordinary low at night too */
  updateAlerts(body: AlertsUpdate, subscriptionId?: string): Promise<AlertPersonDto>;
  /** POST /v1/me/alerts/test – a test to every confirmed channel (once a minute, 429 test_throttled; at most 20 a day per account, 429 test_daily_limit) */
  sendAlertTest(subscriptionId?: string): Promise<{ id: string; queued: boolean }>;
  /** POST /v1/me/alerts/telegram/link – one-off t.me link (1 h); with `recipientId` the chat joins that person; 503 telegram_unavailable */
  createTelegramLink(recipientId?: string): Promise<{ url: string; expiresAt: string }>;
  /** PATCH /v1/me/alerts/recipients/:id – mute, rename, the person's language and unit (null = like the account / the person) */
  updateAlertRecipient(id: string, body: { enabled?: boolean; name?: string; locale?: string | null; units?: 'mg/dl' | 'mmol' | null }): Promise<AlertRecipientDto>;
  deleteAlertRecipient(id: string): Promise<void>;
  /** POST /v1/me/alerts/recipients – a new person, optionally with an SMS or e-mail channel; 422 invalid_phone / invalid_email, 409 recipient_limit_reached */
  addAlertRecipient(body: AlertRecipientInput): Promise<AlertRecipientDto>;
  /** POST /v1/me/alerts/recipients/:id/channels – SMS or e-mail for an existing person; 409 channel_limit_reached */
  addAlertChannel(recipientId: string, body: AlertChannelInput): Promise<AlertRecipientDto>;
  /** PATCH /v1/me/alerts/recipients/:id/channels/:channelId – on / off (on clears a permanent failure), priority */
  updateAlertChannel(recipientId: string, channelId: string, body: { enabled?: boolean; priority?: number }): Promise<AlertRecipientDto>;
  /** DELETE /v1/me/alerts/recipients/:id/channels/:channelId */
  deleteAlertChannel(recipientId: string, channelId: string): Promise<void>;
  /** POST /v1/alerts/act – public: "On it" / "Snooze" / "Undo" with the token from a push button or an e-mail link; 401 invalid_token */
  actOnAlert(body: { token: string; action: 'ack' | 'snooze' | 'undo' }): Promise<AlertActResult>;
  /** POST /v1/me/alerts/recipients/:id/channels/:channelId/verify – the 6-digit code from the confirmation SMS (AUD-006); 422 invalid_code (attemptsLeft), 409 code_locked / code_expired */
  verifyAlertChannel(recipientId: string, channelId: string, code: string): Promise<AlertRecipientDto>;
  /** POST /v1/me/alerts/recipients/:id/channels/:channelId/resend – a new confirmation link (e-mail) or code (SMS); 429 verification_resend_throttled, 503 sms_unavailable */
  resendAlertChannelVerification(recipientId: string, channelId: string): Promise<AlertRecipientDto>;
  /** POST /v1/alerts/confirm – public: the recipient confirms the e-mail address with the token from the confirmation e-mail; 401 token_used / token_expired / invalid_token */
  confirmAlertChannel(body: { token: string }): Promise<AlertChannelConfirmResult>;
  /** POST /v1/alerts/unsubscribe – public: the unsubscribe link of an alarm e-mail switches that e-mail channel off; 401 invalid_token */
  unsubscribeAlertChannel(body: { token: string }): Promise<{ ok: true }>;
  /** GET /v1/me/modes – Opieka › Tryby of one person: bounds, base thresholds, presets, own modes, the mode in force (with the effective thresholds) and the history. 403 screen_not_entitled without the screen feature */
  getModes(subscriptionId?: string, o?: CallOptions): Promise<ModesDto>;
  /** POST /v1/me/modes – a new mode (422 validation_error with the field and range, 409 mode_name_taken, 409 mode_limit_reached); answers with the whole screen */
  createMode(body: ModeInput, subscriptionId?: string): Promise<ModesDto>;
  /** PUT /v1/me/modes/:id – same rules as creating; a mode already in force keeps its own snapshot */
  updateMode(id: string, body: ModeInput, subscriptionId?: string): Promise<ModesDto>;
  /** DELETE /v1/me/modes/:id – a mode in force ends at once (the base thresholds apply again) */
  deleteMode(id: string, subscriptionId?: string): Promise<ModesDto>;
  /** POST /v1/me/modes/:id/activate – one mode in force per person; `durationMin` or `endsAt`, neither = 7 days */
  activateMode(id: string, body: ModeActivateInput, subscriptionId?: string): Promise<ModesDto>;
  /** POST /v1/me/modes/deactivate – ends the mode in force */
  deactivateMode(subscriptionId?: string): Promise<ModesDto>;
  /** GET /v1/me/gear – devices from Nightscout and the supplies at home of every person (Konfiguracja › Sprzęt i zapasy) */
  listGear(o?: CallOptions): Promise<GearListDto>;
  /** PUT /v1/me/gear/item – stock now (a correction) and the life of one piece */
  setSupplyItem(body: SupplyItemUpdate, subscriptionId?: string): Promise<GearDto>;
  /** POST /v1/me/gear/delivery – a delivery added to the stock */
  addSupplyDelivery(body: SupplyDelivery, key?: string, subscriptionId?: string): Promise<GearDto>;
  /** PUT /v1/me/gear/reminder – the e-mail N days before the stock runs out */
  setSupplyReminder(body: SupplyReminderUpdate, subscriptionId?: string): Promise<GearDto>;
  getInstancePrefs(subscriptionId?: string, o?: CallOptions): Promise<InstancePrefsDto>;
  /** PUT /v1/me/instance/preferences – 422 confirmation_required, 409 loop_detected */
  updateInstancePrefs(body: InstancePrefsUpdate, subscriptionId?: string): Promise<InstancePrefsDto>;
  /** GET /v1/me/therapy – Nightscout profile, loop state, daily bolus / basal / TDD / carbs */
  getTherapy(q: { subscriptionId?: string; days?: number }, o?: CallOptions): Promise<TherapyDto>;
  updateTherapyProfile(body: ProfileInput, subscriptionId?: string): Promise<TherapyDto>;

  /* AAPS app – contract: src/api/AAPS-API.md */
  /** GET /v1/me/aaps?subscriptionId= */
  getAaps(subscriptionId: string, o?: CallOptions): Promise<AapsStateDto>;
  /** GET /v1/me/aaps/versions */
  getAapsVersions(o?: CallOptions): Promise<AapsVersionsDto>;
  /** GET /v1/me/aaps/builds?subscriptionId= – newest first */
  listAapsBuilds(subscriptionId: string, o?: CallOptions): Promise<AapsBuildDto[]>;
  /** GET /v1/me/aaps/builds/{id}?subscriptionId= – a build of another person of the same account is a 404 `aaps_build_not_found` */
  getAapsBuild(id: string, subscriptionId: string, o?: CallOptions): Promise<AapsBuildDto>;
  /** POST /v1/me/aaps/builds (Idempotency-Key) */
  createAapsBuild(body: AapsBuildRequest, key: string): Promise<AapsBuildDto>;
  /** DELETE /v1/me/aaps/builds/{id}?subscriptionId= – cancels a queued or running build */
  cancelAapsBuild(id: string, subscriptionId: string): Promise<void>;
  /** POST /v1/me/aaps/builds/{id}/download?subscriptionId= – one-time link + QR */
  aapsDownload(id: string, subscriptionId: string): Promise<AapsDownloadDto>;
  /** POST /v1/me/aaps/keys – generates a key { subscriptionId, name, password } */
  createAapsKey(body: { subscriptionId: string; name: string; password: string }): Promise<AapsKeyDto>;
  /** POST /v1/me/aaps/keys/upload – multipart: subscriptionId, name, password, file (.jks) */
  uploadAapsKey(body: { subscriptionId: string; name: string; password: string; file: File }): Promise<AapsKeyDto>;
  /** POST /v1/me/aaps/keys/{id}/backup?subscriptionId= – one-time link to the encrypted copy. No body by default; `password` is optional (must be the key's password, 422 `validation_error` field `password` otherwise) – required when the server runs with AAPS_BACKUP_REQUIRE_PASSWORD */
  aapsKeyBackup(id: string, subscriptionId: string, password?: string): Promise<AapsDownloadDto>;
  /** DELETE /v1/me/aaps/keys/{id}?subscriptionId= */
  deleteAapsKey(id: string, subscriptionId: string): Promise<void>;
  /** DELETE /v1/me/aaps/files/{buildId}?subscriptionId= */
  deleteAapsFile(buildId: string, subscriptionId: string): Promise<void>;
  /** POST /v1/me/aaps/versions/refresh – refetches the tag list from GitHub; shared throttle (default 5 min): 429 `refresh_throttled` + Retry-After / `retryAfterSeconds`; 503 `versions_unavailable` */
  refreshAapsVersions(): Promise<AapsVersionsDto>;
  /** GET /v1/me/aaps/builder – read-only build window, `next_window_start`, `builderEnabled`, `available`, `inWindow`, `queue` */
  getAapsBuilder(o?: CallOptions): Promise<AapsBuilderDto>;
  /** DELETE /v1/me/aaps/files?subscriptionId= – every APK of the person; keys stay */
  deleteAllAapsFiles(subscriptionId: string): Promise<void>;
  /** GET /v1/me/visit-questions?subscriptionId= – the questions alone, without the report: no `screen_reports` needed (read-only, owner's decision 9.10.2026) */
  listVisitQuestions(subscriptionId?: string, o?: CallOptions): Promise<VisitQuestionsDto>;
  /** POST /v1/me/visit-questions */
  addVisitQuestion(text: string, subscriptionId?: string): Promise<VisitQuestionDto>;
  /** PATCH /v1/me/visit-questions/{id} */
  setVisitQuestionDone(id: string, done: boolean): Promise<VisitQuestionDto>;
  /** DELETE /v1/me/visit-questions/{id} – also without `screen_reports` (owner's decision 9.10.2026) */
  deleteVisitQuestion(id: string): Promise<void>;

  /* MOCK-ONLY – "brak w backendzie" */
  /** full data export; http → metadata from GET /v1/me/backups with `downloadUrl: null` (support contact) */
  requestExport(key: string, backupId?: string): Promise<ExportDto>;
  getExport(id: string, o?: CallOptions): Promise<ExportDto>;
  listInvoices(o?: CallOptions): Promise<InvoiceDto[]>;
  changePlan(req: ChangePlanRequest, key: string): Promise<ChangePlanResultDto>;
  changeApiSecret(secret: string, key: string): Promise<void>;
  /**
   * recurring subscriptions: pay / update the card after a failed charge, or change it any time. http → POST /v1/me/payment-method, `payment.checkoutUrl`
   * is a short-lived Stripe customer portal address (nothing is charged by this call). `subscriptionId` picks the person (default: the main one).
   */
  updatePaymentMethod(key: string, subscriptionId?: string): Promise<RenewResponseDto>;
  getAdminMetrics(o?: CallOptions): Promise<AdminMetricsDto>;
  listAdminEvents(o?: CallOptions): Promise<AdminEventDto[]>;

  /* admin (real endpoints; need an admin session – see CONTRACT.md) */
  /** GET /v1/admin/aaps/build-window – admin session with 2FA; 403 `aaps_window_forbidden` otherwise */
  getAapsBuildWindow(o?: CallOptions): Promise<AapsBuildWindowAdminDto>;
  /** PUT /v1/admin/aaps/build-window – 422 `aaps_window_invalid` (errors[]: start, end, timezone, days), 403 `aaps_window_forbidden`. Does not interrupt a running build */
  updateAapsBuildWindow(body: AapsBuildWindowDto): Promise<AapsBuildWindowAdminDto>;
  /* admin console – contract: src/api/ADMIN-API.md */
  /** GET /v1/admin/instances (real; metrics only where measured): every live instance, pages of 200 read one after another; `total` is counted by the server */
  listAdminInstances(o?: CallOptions): Promise<AdminInstancesDto>;
  /** GET /v1/admin/webhooks?limit=50 (real): the 50 latest events of any status, a preview only – what waits for a human is read by status (`listAdminWebhooksByStatus`) */
  listAdminWebhooks(o?: CallOptions): Promise<AdminWebhookDto[]>;
  /** GET /v1/admin/webhooks?status=&limit=&offset= (real): the events in one status, newest first, paged, with the total – so a case older than the latest 50 never falls out of view (AUD-020) */
  listAdminWebhooksByStatus(q: { status: AdminWebhookQueueStatus; limit?: number; offset?: number }, o?: CallOptions): Promise<AdminWebhookPageDto>;
  /** POST /v1/admin/webhooks/{id}/retry (real, owner of the panel only): a `failed` event is processed again, once (409 `not_failed` when it is not failed any more); 502 `webhook_retry_failed` when it throws again */
  retryAdminWebhook(id: number): Promise<AdminWebhookRetryDto>;
  /** POST /v1/admin/subscriptions/{id}/retry-provisioning (real): a failed set-up starts again (409 `transition_not_allowed` when the subscription is not failed) */
  retryAdminProvisioning(subscriptionId: string): Promise<void>;
  /** GET /v1/admin/attention (real): counts of the open cases from the server's own list of sources (events to review, failed events, failed set-ups, failed provider orders) */
  getAdminAttention(o?: CallOptions): Promise<AdminAttentionDto>;
  /**
   * POST /v1/admin/webhooks/{id}/resolve (real) – manual review: approve = apply, reject = record without effect. `reason` is the admin's own and required for BOTH (3–500 characters after trimming, else 422 `validation_error` on
   * `reason`; audited): the "Approve" and the "Reject" dialogs of the panel ask for it, nothing sends a fixed phrase.
   * The answer is the stored event: an approval that left the event in `manual_review` has `resolution: null` (nothing changed). 409 `not_in_review` when somebody was first.
   */
  resolveAdminWebhook(id: number, resolution: 'approve' | 'reject', reason: string): Promise<AdminWebhookResolutionDto>;
  /** GET /v1/admin/webhooks/{id}/review – the customer, the amount received and the amounts expected, and the reason an event waits (the "Approve" dialog) */
  getAdminWebhookReview(id: number, o?: CallOptions): Promise<AdminWebhookReviewDto>;
  /** GET /v1/admin/servers (nodes with their region and the server registry, read-only) */
  getAdminServers(o?: CallOptions): Promise<AdminServersDto>;
  /** GET /v1/admin/regions – counters per data region (people, clients, servers, seats), read-only */
  getAdminRegions(o?: CallOptions): Promise<AdminRegionsDto>;
  /** GET /v1/admin/activity */
  getAdminActivity(o?: CallOptions): Promise<AdminActivityDto>;
  /** GET /v1/admin/grants */
  listAdminGrants(o?: CallOptions): Promise<AdminGrantDto[]>;
  /** POST /v1/admin/grants */
  createAdminGrant(body: AdminGrantRequest): Promise<AdminGrantDto>;
  /** POST /v1/admin/grants/{id}/extend { months } */
  extendAdminGrant(id: string, months: number): Promise<AdminGrantDto>;
  /** DELETE /v1/admin/grants/{id} */
  revokeAdminGrant(id: string): Promise<void>;
  /** GET /v1/admin/revenue */
  getAdminRevenue(o?: CallOptions): Promise<AdminRevenueDto>;
  /** GET /v1/admin/payments */
  listAdminPayments(o?: CallOptions): Promise<AdminPaymentDto[]>;
  /** GET /v1/admin/aaps/builds */
  getAdminBuilds(o?: CallOptions): Promise<AdminBuildsDto>;
  /** GET /v1/admin/aaps/builds/:id – error details for the admin (404 aaps_build_not_found) */
  getAdminBuild(id: string, o?: CallOptions): Promise<AdminBuildDetailDto>;
  /** GET /v1/admin/logs?who= */
  listAdminLogs(who: AdminLogWho | 'all', o?: CallOptions): Promise<AdminLogDto[]>;
  /** GET /v1/admin/rate-limits – rejected (429) requests per route over the last hour */
  getAdminRateLimits(o?: CallOptions): Promise<AdminRateLimitsDto>;
  /** GET /v1/admin/settings */
  getAdminSettings(o?: CallOptions): Promise<AdminSettingsDto>;
  /** GET /v1/admin/plans – the price list with subscribers per plan */
  getAdminPlans(o?: CallOptions): Promise<{ items: AdminPlanDto[] }>;
  /** PUT /v1/admin/plans/:id – the whole module (422 too_small / trial_plan / not_trial / plus_yearly_only / unknown_feature) */
  updateAdminPlan(id: string, body: AdminPlanUpdate): Promise<AdminPlanDto>;
  /** POST /v1/admin/plans/:id/features/preview – how many customers a feature change would touch; nothing is saved */
  previewAdminPlanFeatures(id: string, body: { features: string[]; featureRemoval?: 'retain' | 'end_of_period' }): Promise<FeaturePreviewDto>;
  getPromoCodes(o?: CallOptions): Promise<{ items: PromoCodeDto[] }>;
  /** GET /v1/admin/backups – the QNAP backup script's manifest; 503 backup_not_configured when the paths are not set */
  getHostBackups(o?: CallOptions): Promise<HostBackupPanelDto>;
  /** POST /v1/admin/backups/run – 202; 429 backup_run_too_soon (5 min) */
  runHostBackup(): Promise<{ requested_at: string }>;
  /** DELETE /v1/admin/backups/:id { confirm: true } – 202; 409 last_ok_backup, 404 backup_not_found */
  deleteHostBackup(id: string): Promise<{ requested_at: string }>;
  /** POST /v1/admin/promo-codes – 409 promo_exists */
  createPromoCode(body: PromoCodeCreate): Promise<PromoCodeDto>;
  updatePromoCode(code: string, body: { active: boolean }): Promise<PromoCodeDto>;
  /**
   * PUT /v1/admin/settings/seats { total, version? }. Owner only (support and finance get 403). total is 0..1000: it replaces the config start value and may exceed
   * the node memory budget; below the taken seats it is a ceiling for NEW signups only. 422 `validation_failed` above 1000 (`max` on the problem, `errors[].field` = `total`,
   * code `max`). `version` (the `seats.version` last read) is optional: a stale one is 409 `stale_version` with the current `version`.
   */
  updateAdminSeats(total: number, version?: number): Promise<AdminSettingsDto>;
  /**
   * PUT /v1/admin/settings/limits. Partial fields plus required `version`.
   * 200 `{ limits }` (new version). 409 `stale_version` (`version` is the current one).
   * 422 `validation_failed` with `errors[{ field, code: min|max|type }]` and `bounds` for the fields that failed.
   * 403 for Support / Finance.
   */
  updateAdminLimits(body: AdminLimitsUpdate): Promise<AdminLimitsUpdateResult>;
  /** POST /v1/admin/settings/limits/preview. No side effects. Omit `accounts` to preview today’s active accounts. */
  previewAdminLimits(body: AdminLimitsPreviewRequest, o?: CallOptions): Promise<AdminLimitsPreviewDto>;
  /** GET /v1/admin/clients/{subscriptionId} */
  getAdminClient(subscriptionId: string, o?: CallOptions): Promise<AdminClientDto>;
  /** PUT /v1/admin/clients/{subscriptionId}/note { note } */
  setAdminNote(subscriptionId: string, note: string): Promise<void>;
  /**
   * GET /v1/admin/accounts, ONE page: `limit` accounts (default 50, max 200) from `offset`, with `total` and the sums per status and per region counted by the server
   * over all pages. `q`, `status` and `region` are filtered by the server (client rows without a subscription are left out).
   */
  listAdminCustomerPage(q: AdminCustomersQuery, o?: CallOptions): Promise<AdminCustomersPageDto>;
  /** GET /v1/admin/accounts, EVERY row that matches (pages of 200 accounts read one after another): the CSV, the refunds, the "needs attention" list, the grant picker */
  listAdminCustomers(q: AdminCustomersQuery, o?: CallOptions): Promise<AdminCustomerDto[]>;
  /** POST /v1/admin/subscriptions/{id}/suspend { reason } (sets suspensionReason=admin). `reason` is required (3–500 characters after trimming, audited; 422 validation_error otherwise). The answer has the date the data can be deleted */
  suspendCustomer(subscriptionId: string, reason: string): Promise<AdminSuspendResultDto>;
  /** POST /v1/admin/subscriptions/{id}/unsuspend (admin suspension) or /resume (payment suspension), both with the required { reason } */
  resumeCustomer(subscriptionId: string, byAdmin: boolean, reason: string): Promise<void>;
  /** GET /v1/admin/clients/{subscriptionId}/impact – the people of the whole account and the dates the actions of the drawer will set, read when a dialog opens */
  getAdminClientImpact(subscriptionId: string, o?: CallOptions): Promise<AdminClientImpactDto>;
  /** POST /v1/admin/clients/{subscriptionId}/delete-person { confirmEmail }: ONE person of the account, by the customer's own removal path (72 h window, mail to the customer); the other people stay. Owner of the panel only (403 forbidden), 422 confirm_mismatch */
  deleteCustomerPerson(subscriptionId: string, confirmEmail: string): Promise<AdminPersonDeletionDto>;
  /** POST /v1/admin/clients/{subscriptionId}/delete-account { confirmEmail }: the whole account of this subscription (every person, every Nightscout, the data) at the next orchestrator tick, no mail to the customer. Owner of the panel only (403 forbidden for support / finance), 422 confirm_mismatch, 409 account_not_deletable */
  deleteCustomerAccount(subscriptionId: string, confirmEmail: string): Promise<AdminAccountDeletionDto>;
  /** POST /v1/admin/payments/{id}/mark-refunded (id = unrefundedPayments[].id). Idempotent (alreadyMarked). 404 payment_not_found, 409 payment_not_received_on_admin_suspended, 403 without a 2FA session */
  markPaymentRefunded(paymentId: string): Promise<MarkRefundedResultDto>;

  // ---- Pierwsze kroki (lista startowa konta)
  /** GET /v1/me/onboarding – the state of the list, computed by the server from real data (people, readings, alert rules, Telegram recipients) */
  getOnboarding(o?: CallOptions): Promise<OnboardingDto>;
  /** PUT /v1/me/onboarding – hide or restore the list, skip or restore an optional step, report the standalone display mode, confirm the "all done" message; returns the new state */
  updateOnboarding(body: OnboardingInput): Promise<OnboardingDto>;
  /** POST /v1/me/onboarding/no-data-alarm – turns the "no data" alarm on for every person whose alarm would not arrive (idempotent); 403 screen_not_entitled, 404 instance_not_found */
  enableNoDataAlarm(): Promise<OnboardingDto>;
  /** PUT /v1/me/push-subscriptions – saves this browser's push subscription (idempotent per endpoint); 409 push_not_configured without VAPID keys on the server */
  savePushSubscription(body: PushSubscriptionInput): Promise<PushSubscriptionsDto>;
  /** DELETE /v1/me/push-subscriptions – removes this browser's push subscription (unknown endpoint = no-op) */
  deletePushSubscription(endpoint: string): Promise<void>;
  /** GET /v1/me/devices – phones with the GlucareHub app on this account (404 from a server without it: the panel hides the section) */
  listAppDevices(o?: CallOptions): Promise<AppDevicesDto>;
  /** POST /v1/me/devices/:id/test – the server pushes a test to the phone within ~15 s; 409 push_not_registered, 429 test_throttled (`retryAfterSeconds`, every 30 s), 404 device_not_found */
  testAppDevice(id: string): Promise<AppDeviceStatusDto>;
  /** DELETE /v1/me/devices/:id – disconnects the phone: it stops getting data and pushes until someone signs in on it again; 404 device_not_found */
  revokeAppDevice(id: string): Promise<void>;
  /** POST /v1/me/alerts/recipients/:id/app-pairing – a code for the person's own phone with the app (B8); a new code replaces the unused one; 409 pairing_owner, caregiver_phone_limit; 404 recipient_not_found */
  createAppPairing(recipientId: string): Promise<AppPairingCodeDto>;
  /** DELETE /v1/me/alerts/recipients/:id/app-pairing – the unused code stops working (connected phones stay) */
  cancelAppPairing(recipientId: string): Promise<void>;
  /** PUT /v1/me/alerts/app-edit – may phones with the app change rules, thresholds and quiet hours (alarm actions and the test always work) */
  setAlertsAppEdit(enabled: boolean): Promise<{ appEdit: boolean }>;
  /** PUT /v1/me/alerts/sms-fallback – minutes the SMS waits for a phone with the app to confirm the alarm: 0, 2, 3, 5, 10 or 15 (422 otherwise) */
  setSmsFallback(minutes: number): Promise<{ smsFallbackMin: number }>;
}

/** Only exists in mock mode; drives demo scenarios (see features/mock). */
export interface MockControl {
  /** resets the in-memory database and applies the scenario named by ?mock=<name> (no-op when absent) */
  apply(params: URLSearchParams): void;
  /** mock "Stripe Checkout": the customer pays, declines or abandons; returns the URL to go to next */
  completePayment(paymentId: string, outcome: 'approve' | 'decline' | 'cancel'): string;
  /** flips behaviour flags at runtime (e.g. simulate a network outage) without resetting data */
  setFlags(flags: Partial<MockFlags>): void;
  /** data for the demo "hosted checkout" page; null when the payment is unknown */
  checkoutInfo(paymentId: string): { amountMinor: number; currency: string; method: PaymentMethodType; provider: 'stripe_checkout' | 'paypal' } | null;
  scenarios: readonly string[];
  /** demo: puts the AAPS screen of a person into a given state (the "state preview" bar) */
  aapsDemo(subscriptionId: string, stage: AapsDemoStage): void;
  /** demo "mailbox": the customer clicked the link from the confirmation e-mail (no real mailbox in the mock) */
  confirmEmail(): void;
  /** demo "mailbox": the code in the latest confirmation e-mail, null when none is waiting */
  verificationCode(): string | null;
}

export type AapsDemoStage = 'empty' | 'overview' | 'queue' | 'waiting' | 'building' | 'done' | 'error' | 'limit' | 'gate';
