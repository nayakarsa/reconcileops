import type { Config } from "tailwindcss";

const rgb = (varName: string) => `rgb(var(${varName}) / <alpha-value>)`;

const config: Config = {
  darkMode: "class",
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/features/**/*.{js,ts,jsx,tsx,mdx}",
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
        ink: rgb("--c-ink"),
        body: rgb("--c-body"),
        muted: rgb("--c-muted"),
        faint: rgb("--c-faint"),
        line: {
          DEFAULT: rgb("--c-line"),
          strong: rgb("--c-line-strong"),
        },
        canvas: rgb("--c-canvas"),
        subtle: rgb("--c-subtle"),
        sunken: rgb("--c-sunken"),
        accent: {
          DEFAULT: rgb("--c-accent"),
          hover: rgb("--c-accent-hover"),
          soft: rgb("--c-accent-soft"),
          line: rgb("--c-accent-line"),
        },
        good: {
          DEFAULT: rgb("--c-good"),
          soft: rgb("--c-good-soft"),
          line: rgb("--c-good-line"),
        },
        warn: {
          DEFAULT: rgb("--c-warn"),
          soft: rgb("--c-warn-soft"),
          line: rgb("--c-warn-line"),
          solid: rgb("--c-warn-solid"),
        },
        bad: {
          DEFAULT: rgb("--c-bad"),
          soft: rgb("--c-bad-soft"),
          line: rgb("--c-bad-line"),
        },
      },
    },
  },
  plugins: [],
};

export default config;
