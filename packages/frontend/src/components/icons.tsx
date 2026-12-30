import type { ReactNode, SVGProps } from 'react';

const Icon = ({ children, ...props }: SVGProps<SVGSVGElement> & { children: ReactNode }) => (
  <svg
    viewBox="0 0 24 24"
    width="24"
    height="24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.8}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    {...props}
  >
    {children}
  </svg>
);

export const HomeIcon = (props: SVGProps<SVGSVGElement>) => (
  <Icon {...props}><path d="M4 10.5 12 4l8 6.5V20h-5.5v-6h-5v6H4z" /></Icon>
);
export const StatsIcon = (props: SVGProps<SVGSVGElement>) => (
  <Icon {...props}><path d="M5 20v-8M12 20V4M19 20v-5" strokeWidth={3} /></Icon>
);
export const DocumentIcon = (props: SVGProps<SVGSVGElement>) => (
  <Icon {...props}><path d="M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6" /></Icon>
);
export const WalletIcon = (props: SVGProps<SVGSVGElement>) => (
  <Icon {...props}><path d="M4 6h14v3M4 6v13h16V9H4M16 14h.01" /></Icon>
);
export const ArrowRightIcon = (props: SVGProps<SVGSVGElement>) => (
  <Icon {...props}><path d="M5 12h14M13 6l6 6-6 6" /></Icon>
);
export const ChevronDownIcon = (props: SVGProps<SVGSVGElement>) => (
  <Icon {...props}><path d="m6 9 6 6 6-6" /></Icon>
);
export const CloseIcon = (props: SVGProps<SVGSVGElement>) => (
  <Icon {...props}><path d="M6 6l12 12M18 6 6 18" /></Icon>
);
