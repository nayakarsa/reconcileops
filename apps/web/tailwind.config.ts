import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ["var(--font-sans)", "ui-sans-serif", "system-ui", "sans-serif"],
        // Figures and IDs use the UI face with equal-width digits; real code blocks are set in globals.css.
        mono: [
          ["var(--font-sans)", "ui-sans-serif", "system-ui", "sans-serif"].join(", "),
          { fontFeatureSettings: '"tnum"' },
        ],
      },
      colors: {
        ink: "#14161F",
        body: "#454A5A",
        muted: "#646A7C",
        faint: "#9499A8",
        line: { DEFAULT: "#E7E9EF", strong: "#CFD3DE" },
        canvas: "#F3F4F8",
        subtle: "#F7F8FB",
        sunken: "#EDEFF4",
        accent: { DEFAULT: "#3352E8", hover: "#2540C4", soft: "#ECEFFE", line: "#A9B6F8" },
        good: { DEFAULT: "#0B7355", soft: "#E3F5EE", line: "#A8DDCB" },
        warn: { DEFAULT: "#935200", soft: "#FDF2DD", line: "#F0D49C", solid: "#E59A1C" },
        bad: { DEFAULT: "#BF321C", soft: "#FDEDE9", line: "#F5C3B8" },
      },
    },
  },
  plugins: [],
};

export default config;
