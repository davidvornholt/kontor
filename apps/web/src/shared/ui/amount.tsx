import { formatAmount, isOutgoing } from '../format';

// An amount as the statement prints it: money in in green, money out with a
// minus sign. The sign is what carries the meaning, not the colour.
export const Amount = ({
  amount,
  currency,
  className = '',
}: {
  readonly amount: string;
  readonly currency: string;
  readonly className?: string;
}) => (
  <span
    className={`printer whitespace-nowrap ${isOutgoing(amount) ? '' : 'text-credit'} ${className}`}
  >
    {formatAmount(amount, currency)}
  </span>
);
