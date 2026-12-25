import type { FixedPlanRecord } from '@berth/sdk';

const times = (count: number) => (count === 1 ? 'once' : `${count} times`);

/**
 * A plan's own record in one sentence, as a subscriber reads it before
 * signing: "charged 14 times, 1 undone, 2 cancelled with a refund, price
 * never raised". The numbers are counted by the plan contract itself, each
 * when it does the thing counted, so a merchant cannot write a better
 * history than the one that happened.
 */
export function recordText(record: FixedPlanRecord): string {
  const charged = record.charges === 0 ? 'never charged yet' : `charged ${times(record.charges)}`;
  const undone = record.undone === 0 ? 'none undone' : `${record.undone} undone`;
  const cancelled =
    record.cancelled === 0 ? 'none cancelled with a refund' : `${record.cancelled} cancelled with a refund`;
  const price =
    (record.priceRises === 0 ? 'price never raised' : `price raised ${times(record.priceRises)}`) +
    (record.priceCuts === 0 ? '' : `, lowered ${times(record.priceCuts)}`);
  return `${charged}, ${undone}, ${cancelled}, ${price}`;
}

/** The day a plan was made, as a date. */
export function recordSince(record: FixedPlanRecord): string {
  return new Date(record.since * 1000).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

/** The record as a line of a page. */
export function PlanRecord(props: { record: FixedPlanRecord }) {
  return (
    <span data-plan-record>
      Its record, counted by the plan contract itself since {recordSince(props.record)}:{' '}
      <b>{recordText(props.record)}</b>.
    </span>
  );
}
