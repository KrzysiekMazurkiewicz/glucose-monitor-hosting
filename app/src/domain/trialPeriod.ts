/**
 * Długość okresu próbnego. Ta sama liczba co `TRIAL_PERIOD_DAYS` w backendzie
 * (`backend/src/domain/trial.ts`). Cennik i kreator biorą dni z `GET /v1/plans`
 * (`trialDays`); ta stała jest tylko zapasem, gdy odpowiedź jej nie poda.
 */
export const TRIAL_PERIOD_DAYS = 14;
