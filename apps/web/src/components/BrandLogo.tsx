import React from "react";

const SIZE_MAP = {
  sm: { box: "h-7 w-7 p-0.5 rounded-lg", px: 24 },
  md: { box: "h-8 w-8 p-1 rounded-lg", px: 28 },
  lg: { box: "h-10 w-10 p-1 rounded-xl", px: 36 },
} as const;

export function BrandMark({
  size = "md",
  className = "",
}: {
  size?: "sm" | "md" | "lg";
  className?: string;
}) {
  const cfg = SIZE_MAP[size];

  return (
    <span
      className={`inline-flex items-center justify-center bg-[#FFFFFF] border border-line shrink-0 overflow-hidden ${cfg.box} ${className}`}
    >
      <img
        src="/images/nayakarsa-logo.webp"
        alt="Nayakarsa"
        width={cfg.px}
        height={cfg.px}
        fetchPriority="high"
        className="h-full w-full object-contain"
      />
    </span>
  );
}
