/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/client/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'Roboto', 'sans-serif'],
        mono: ['JetBrains Mono', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'Monaco', 'Consolas', 'monospace'],
      },
      colors: {
        stb: {
          bg: '#060913',
          panel: '#0b1120',
          card: '#111827',
          elevated: '#1a2336',
          border: '#1e293b',
          accent: '#38bdf8',
          indigo: '#6366f1',
        },
      },
    },
  },
  plugins: [],
};
