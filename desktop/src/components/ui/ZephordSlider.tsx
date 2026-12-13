import type { CSSProperties } from "react";

interface ZephordSliderProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  size?: "sm" | "md";
  disabled?: boolean;
  title?: string;
  ariaLabel?: string;
  className?: string;
}

export function ZephordSlider({
  value,
  min,
  max,
  step = 1,
  onChange,
  size = "md",
  disabled = false,
  title,
  ariaLabel,
  className = "w-full",
}: ZephordSliderProps) {
  const span = max - min;
  const pct =
    span > 0
      ? Math.max(0, Math.min(100, ((value - min) / span) * 100))
      : 0;

  const sliderStyle = {
    "--zp-slider-pct": `${pct}%`,
  } as CSSProperties;

  return (
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      disabled={disabled}
      title={title}
      aria-label={ariaLabel}
      style={sliderStyle}
      onChange={(e) => onChange(Number(e.target.value))}
      className={`zp-slider ${size === "sm" ? "zp-slider-sm" : ""} ${className}`}
    />
  );
}
