const links = [
  { href: '/whitepaper', label: 'Whitepaper' },
  { href: '/terms-of-service', label: 'Terms' },
  { href: '/privacy-policy', label: 'Privacy' },
  { href: 'https://x.com/smartTFuel', label: 'Twitter' },
  { href: 'https://discord.gg/ydnAHjJppw', label: 'Discord' },
];

const Footer = () => {
  return (
    <footer className="mt-8 w-full max-w-5xl px-4 sm:px-6 md:mt-16 lg:px-8">
      <div className="border-theta-top flex flex-col items-center gap-3 py-6 text-center text-gray-color md:flex-row md:justify-between md:py-8">
        <nav aria-label="Footer" className="flex flex-wrap items-center justify-center md:gap-x-1 md:order-2">
          {links.map((link) => (
            <a
              key={link.href}
              href={link.href}
              className="px-1.5 py-3 text-sm transition-colors hover:text-white"
              {...(link.href.startsWith('http') ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
            >
              {link.label}
            </a>
          ))}
        </nav>
        <p className="text-sm">© {new Date().getFullYear()} sTFuel Protocol. All rights reserved.</p>
      </div>
    </footer>
  );
};

export default Footer;
