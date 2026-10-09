import { useState } from 'react';
import { Button } from '@/components/ui/button';

/**
 * Deleting one entry from a read-only list (a person whose plan lacks the screen keeps their entries – owner's decision 9.10.2026): the first click
 * asks, "Yes, delete" removes – the same two steps as in the edit dialogs. `testId` names the first button, `${testId}-yes` the second.
 */
export function ConfirmDelete({ text, label, ask, yes, cancel, busy, onDelete, testId }: {
  text: string;
  /** the accessible name of the first button (what is deleted) */
  label: string;
  ask: string;
  yes: string;
  cancel: string;
  busy?: boolean;
  onDelete: () => void;
  testId: string;
}) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return <Button type="button" variant="ghost" size="sm" aria-label={label} onClick={() => setAsking(true)} data-testid={testId}>{text}</Button>;
  }
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span className="text-[0.85rem] font-semibold text-accent">{ask}</span>
      <Button type="button" variant="outlineDanger" size="sm" disabled={busy} onClick={onDelete} data-testid={`${testId}-yes`}>{yes}</Button>
      <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setAsking(false)}>{cancel}</Button>
    </span>
  );
}
