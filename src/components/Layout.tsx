'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect } from 'react';
import { mountHaptic, triggerHaptic } from '@/lib/haptics';

interface LayoutProps {
  children: React.ReactNode;
}

const navItems = [
  { href: '/photography', label: 'Photography' },
  { href: '/music', label: 'Music' },
  { href: '/mountains', label: 'Mountains' },
  { href: '/journal', label: 'Journal' },
];

const focusRing =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white';

export default function Layout({ children }: LayoutProps) {
  const pathname = usePathname();
  const isHome = pathname === '/';

  useEffect(() => {
    mountHaptic();
  }, []);

  const isActive = (path: string) => pathname.startsWith(path);

  return (
    <div className="relative min-h-screen overflow-hidden bg-white">
      <a
        href="#main-content"
        className="fixed left-4 top-3 z-[100] -translate-y-20 rounded-[2px] bg-gray-950 px-4 py-2 text-sm text-white transition-transform focus:translate-y-0 focus:shadow-paper focus:outline-none focus:ring-2 focus:ring-gray-400 focus:ring-offset-2"
      >
        Skip to main content
      </a>
      <header className="flex h-[var(--site-header-height)] flex-col justify-center gap-0.5 px-4 md:flex-row md:items-center md:justify-between md:px-8 [@media(orientation:landscape)_and_(max-height:500px)]:flex-row [@media(orientation:landscape)_and_(max-height:500px)]:items-center [@media(orientation:landscape)_and_(max-height:500px)]:justify-between">
        <Link
          href="/"
          onClick={triggerHaptic}
          aria-current={isHome ? 'page' : undefined}
          className={`-mx-1 inline-flex min-h-11 items-center self-start rounded-sm px-1 [@media(orientation:landscape)_and_(max-height:500px)]:self-auto text-[1.15rem] tracking-[0.005em] text-gray-950 transition-colors duration-200 hover:text-gray-600 md:self-auto ${focusRing}`}
        >
          Bowen Hou
        </Link>
        <nav aria-label="Primary">
          <ul className="flex gap-3 min-[360px]:gap-4 sm:gap-5 md:gap-7">
            {navItems.map((item) => {
              const active = isActive(item.href);
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    onClick={triggerHaptic}
                    aria-current={active ? 'page' : undefined}
                    className={`inline-flex min-h-11 items-center rounded-sm text-[0.88rem] min-[360px]:text-[0.95rem] transition-colors duration-200 ${focusRing} ${
                      active
                        ? 'text-gray-950'
                        : 'text-gray-600 hover:text-gray-950'
                    }`}
                  >
                    <span
                      className={`relative after:absolute after:inset-x-0 after:-bottom-1 after:h-px after:bg-current after:transition-transform after:duration-200 after:ease-out after:content-[''] motion-reduce:after:transition-none ${
                        active ? 'after:scale-x-100' : 'after:scale-x-0'
                      }`}
                    >
                      {item.label}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      </header>

      <main
        id="main-content"
        tabIndex={-1}
        className="w-full pl-4 pr-4 py-8 focus:outline-none md:pl-8 md:pr-8"
      >
        {children}
      </main>
    </div>
  );
}
