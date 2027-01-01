interface ZephordToggleProps {
  variant?: "switch" | "checkbox";
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  tone?: "brand" | "warning";
  ariaLabel?: string;
  id?: string;
}

export function ZephordToggle({
  variant = "switch",
  checked,
  onChange,
  disabled = false,
  tone = "brand",
  ariaLabel,
  id,
}: ZephordToggleProps) {
  const activeStyle =
    tone === "warning"
      ? "bg-amber-500 border-amber-400"
      : "bg-gradient-to-r from-purple-500 to-pink-500 border-transparent";
  const inactiveStyle = "bg-[#1c1430] border-purple-400/30";
  const stateStyle = disabled
    ? "cursor-not-allowed opacity-50"
    : "cursor-pointer";

  if (variant === "checkbox") {
    return (
      <button
        id={id}
        type="button"
        role="checkbox"
        aria-checked={checked}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => {
          if (!disabled) onChange(!checked);
        }}
        className={`inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[5px] border transition-colors duration-150 ${
          checked ? activeStyle : inactiveStyle
        } ${stateStyle}`}
      >
        {checked && (
          <svg
            viewBox="0 0 12 12"
            fill="none"
            className="h-3 w-3 text-white"
            aria-hidden="true"
          >
            <path
              d="M2.5 6.2 4.8 8.5 9.5 3.5"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        )}
      </button>
    );
  }

  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => {
        if (!disabled) onChange(!checked);
      }}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border p-0.5 transition-colors duration-150 ${
        checked ? activeStyle : inactiveStyle
      } ${stateStyle}`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-sm transition-transform duration-150 ${
          checked ? "translate-x-4" : "translate-x-0"
        }`}
      />
    </button>
  );
}
