import type { ButtonHTMLAttributes } from "react";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "secondary" | "primary" | "success" | "danger" | "ghost";
  size?: "md" | "sm";
}

export function Button({ variant = "secondary", size = "md", type = "button", ...rest }: ButtonProps) {
  return <button type={type} className="ui-btn" data-variant={variant} data-size={size} {...rest} />;
}

export interface IconButtonProps extends Omit<ButtonProps, "aria-label" | "title" | "size"> {
  /** Accessible name, also shown as the tooltip: the icon never carries the meaning alone. */
  label: string;
}

/** Square icon-only action for table rows. */
export function IconButton({ label, ...rest }: IconButtonProps) {
  return <Button size="sm" data-icon-only="" aria-label={label} title={label} {...rest} />;
}
