interface StatsCardProps {
  label: string;
  value: string;
  subtitle?: string;
  color?: 'tfuel' | 'theta' | 'secondary' | 'white';
  loading?: boolean;
  className?: string;
}

const colors = {
  tfuel: 'text-tfuel-color',
  theta: 'text-theta-color',
  secondary: 'text-secondary-color',
  white: 'text-white-color',
};

const StatsCard = ({ label, value, subtitle, color = 'white', loading = false, className = '' }: StatsCardProps) => (
  <div className={`flex min-w-0 flex-col gap-1 rounded-xl border border-border-dark/50 bg-card-dark p-4 md:gap-2 md:p-6 ${className}`}>
    <p className="text-sm font-medium text-text-secondary-dark md:text-base">{label}</p>
    {loading ? (
      <div role="status" aria-label={`Loading ${label}`} className="h-8 w-24 animate-pulse rounded bg-white/10 md:h-9" />
    ) : (
      <p className={`text-2xl font-bold md:text-3xl ${colors[color]}`}>{value}</p>
    )}
    {subtitle && <p className="text-xs text-text-secondary-dark md:text-sm">{subtitle}</p>}
  </div>
);

export default StatsCard;
