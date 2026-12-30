'use client';
import { sanitizeAmount } from '@/lib/formatters';

interface AmountInputProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  onMax?: () => void;
  maxDisabled?: boolean;
  /** Shown at the right of the label, for example the available balance */
  hint?: string;
  error?: string;
}

const AmountInput = ({ id, label, value, onChange, onMax, maxDisabled, hint, error }: AmountInputProps) => (
  <div>
    <div className="mb-2 flex flex-wrap justify-between gap-x-4 text-sm text-text-secondary-dark">
      <label htmlFor={id} className="font-medium">{label}</label>
      {hint && <span>{hint}</span>}
    </div>
    <div className="relative">
      <input
        id={id}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        placeholder="0.0"
        value={value}
        onChange={(event) => onChange(sanitizeAmount(event.target.value))}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${id}-error` : undefined}
        className={`field text-lg ${onMax ? 'pr-20' : ''} ${error ? 'border-red-500 focus:border-red-500' : ''}`}
      />
      {onMax && (
        <button
          type="button"
          onClick={onMax}
          disabled={maxDisabled}
          className="absolute inset-y-0.5 right-0.5 cursor-pointer rounded-md px-4 text-sm font-bold text-tfuel transition-colors hover:bg-tfuel/15 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Max
        </button>
      )}
    </div>
    {error && <p id={`${id}-error`} className="mt-1 text-sm text-red-400">{error}</p>}
  </div>
);

export default AmountInput;
