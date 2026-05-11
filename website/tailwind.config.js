import forms from '@tailwindcss/forms';
import containerQueries from '@tailwindcss/container-queries';

/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        surface: "#f7f9fb",
        "surface-container-lowest": "#ffffff",
        "surface-container-low": "#f2f4f6",
        "surface-container": "#eceef0",
        "surface-container-high": "#e6e8ea",
        "surface-container-highest": "#e0e3e5",
        "on-surface": "#191c1e",
        "on-surface-variant": "#4d4635",
        "outline-variant": "#d0c5af",
        outline: "#7f7663",
        primary: "#735c00",
        "primary-container": "#d4af37",
        "on-primary": "#ffffff",
        "on-primary-container": "#554300",
        secondary: "#565e74",
        error: "#ba1a1a",
      },
      fontFamily: {
        display: ["Space Grotesk", "sans-serif"],
        body: ["Manrope", "Inter", "sans-serif"],
      },
      maxWidth: {
        "container-max": "1440px",
      },
    },
  },
  plugins: [
    forms,
    containerQueries,
  ],
}
