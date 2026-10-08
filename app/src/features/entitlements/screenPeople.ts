import { createContext, useContext } from 'react';

/**
 * Set by ScreenGate (AUD-025): whether the person (subscription id) has the plan screen being shown. The screen lists only those people, the way
 * `regionOffers` leaves out the people whose region does not offer AAPS. `null` outside a gated screen and on a screen every person keeps
 * (`hasFreePart`): nobody is left out.
 */
export const ScreenPeopleContext = createContext<((subscriptionId: string) => boolean) | null>(null);

export function useScreenPeople(): ((subscriptionId: string) => boolean) | null {
  return useContext(ScreenPeopleContext);
}
