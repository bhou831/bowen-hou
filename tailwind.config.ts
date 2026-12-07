import type { Config } from 'tailwindcss';

const config: Config = {
  content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  darkMode: 'class',
  theme: {
    extend: {
      fontFamily: {
        sans: ['var(--font-spectral)'],
      },
      keyframes: {
        'fade-in': {
          from: { opacity: '0' },
          to: { opacity: '1' },
        },
        'page-enter': {
          from: { opacity: '0', transform: 'translateY(4px)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
        'fade-out': {
          from: { opacity: '1' },
          to: { opacity: '0' },
        },
        // Dialog content is centered with translate(-50%, -50%), so the
        // keyframes must carry that translate or the panel jumps mid-animation.
        'dialog-in': {
          from: {
            opacity: '0',
            transform: 'translate(-50%, calc(-50% + 6px)) scale(0.985)',
          },
          to: { opacity: '1', transform: 'translate(-50%, -50%) scale(1)' },
        },
        'dialog-out': {
          from: { opacity: '1', transform: 'translate(-50%, -50%) scale(1)' },
          to: { opacity: '0', transform: 'translate(-50%, -50%) scale(0.99)' },
        },
      },
      boxShadow: {
        paper: '0 1px 2px rgba(0, 0, 0, 0.06), 0 20px 50px rgba(0, 0, 0, 0.1)',
      },
      animation: {
        'fade-in': 'fade-in 0.2s ease-out',
        'page-enter': 'page-enter 160ms cubic-bezier(0.22, 1, 0.36, 1) both',
        'overlay-in': 'fade-in 200ms ease-out',
        'overlay-out': 'fade-out 150ms ease-out',
        'dialog-in': 'dialog-in 240ms cubic-bezier(0.22, 1, 0.36, 1)',
        'dialog-out': 'dialog-out 150ms cubic-bezier(0.22, 1, 0.36, 1)',
      },
    },
  },
  plugins: [require('@tailwindcss/typography')],
};

export default config;
