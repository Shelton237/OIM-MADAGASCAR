import type { ButtonHTMLAttributes } from "react";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "secondary" | "primary" | "success" | "danger" | "ghost";
  size?: "md" | "sm";
}

export function Button({ variant = "secondary", size = "md", type = "button", ...rest }: ButtonProps) {
  return <button type={type} className="ui-btn" data-variant={variant} data-size={size} {...rest} />;
}
