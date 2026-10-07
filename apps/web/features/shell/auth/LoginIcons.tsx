import type { SVGProps } from "react";

/**
 * Decorative line icons of the sign-in page (24 x 24 grid, 1.7 stroke). They are drawn for this project and carry
 * no meaning of their own: the text next to them does, hence aria-hidden.
 */
type IconProps = SVGProps<SVGSVGElement>;

function Icon({ children, ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      {children}
    </svg>
  );
}

export function GlobeIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="9.5" />
      <ellipse cx="12" cy="12" rx="4.2" ry="9.5" />
      <path d="M2.5 12h19M4 7.2h16M4 16.8h16" />
    </Icon>
  );
}

export function MailIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="2.8" y="5" width="18.4" height="14" rx="2.2" />
      <path d="m3.4 6.6 8.6 6.4 8.6-6.4" />
    </Icon>
  );
}

export function LockIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="4.6" y="10.4" width="14.8" height="10.2" rx="2.4" />
      <path d="M8 10.4V7.8a4 4 0 0 1 8 0v2.6" />
      <circle cx="12" cy="15.4" r="1" fill="currentColor" stroke="none" />
    </Icon>
  );
}

export function EyeIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M1.8 12S5.8 5.2 12 5.2 22.2 12 22.2 12 18.2 18.8 12 18.8 1.8 12 1.8 12Z" />
      <circle cx="12" cy="12" r="3.2" />
    </Icon>
  );
}

export function EyeOffIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M9.9 5.5A9.6 9.6 0 0 1 12 5.2c6.2 0 10.2 6.8 10.2 6.8a17 17 0 0 1-2.9 3.6M6.4 6.9A17 17 0 0 0 1.8 12s4 6.8 10.2 6.8a9.7 9.7 0 0 0 4.1-.9" />
      <path d="M9.9 9.9a3.2 3.2 0 0 0 4.2 4.2" />
      <path d="m3 3 18 18" />
    </Icon>
  );
}

export function ArrowRightIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3.5 12h16.5M13.6 5.6 20 12l-6.4 6.4" />
    </Icon>
  );
}

export function ShieldIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" {...props}>
      <path
        d="M12 2.2 4.2 5v6.2c0 4.9 3.2 8.6 7.8 10.6 4.6-2 7.8-5.7 7.8-10.6V5L12 2.2Z"
        fill="currentColor"
      />
      <path d="m9 11.8 2.6 2.6 4.4-4.9" fill="none" stroke="#fff" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function NetworkIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="5" r="2.6" />
      <circle cx="5" cy="17.4" r="2.1" />
      <circle cx="12" cy="19.6" r="0.1" strokeWidth={3.6} />
      <circle cx="19" cy="17.4" r="2.1" />
      <path d="M12 7.7v3.4M9.6 13.6 6.6 15.9M14.4 13.6l3 2.3M7.3 18.9h1.9M14.8 18.9h1.9M10.2 11.4h3.6" />
    </Icon>
  );
}

export function PlaneIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false" {...props}>
      <path d="M12 1.6c.9 0 1.5.9 1.5 2v6.3l8.1 4.9v2.4l-8.1-2.3v4.6l2.2 1.7v1.6L12 21.7l-3.7 1.1v-1.6l2.2-1.7v-4.6l-8.1 2.3v-2.4l8.1-4.9V3.6c0-1.1.6-2 1.5-2Z" />
    </svg>
  );
}

export function ShipIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false" {...props}>
      <path d="M9 1.5h6v2.2h1.6V6H7.4V3.7H9V1.5ZM5.4 7.4h13.2v3.9l3.1 1.1-1.8 6.1c-.4 1.4-1.6 2.3-3 2.3H6.8c-1.4 0-2.6-.9-3-2.3l-1.8-6.1 3.4-1.1V7.4Zm2.4 1.9v2.4h8.4V9.3H7.8Zm-2.9 5.2.8 2.8c.1.5.5.8 1 .8h10.6c.5 0 .9-.3 1-.8l.8-2.8-6.1 1.9-3.6 1.1-3.6-1.1-.9-.3Z" />
      <path d="M2 22.4h20v1.4H2z" />
    </svg>
  );
}

export function BusIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false" {...props}>
      <path
        fillRule="evenodd"
        d="M6.4 1.6h11.2c1.5 0 2.7 1.2 2.7 2.7v14.2c0 .7-.4 1.3-1 1.6v1.4c0 .6-.5 1.1-1.1 1.1h-.6c-.6 0-1.1-.5-1.1-1.1v-1h-8v1c0 .6-.5 1.1-1.1 1.1h-.6c-.6 0-1.1-.5-1.1-1.1v-1.4c-.6-.3-1-.9-1-1.6V4.3c0-1.5 1.2-2.7 2.7-2.7Zm0 2a.7.7 0 0 0-.7.7v5.1h12.6V4.3a.7.7 0 0 0-.7-.7H6.4Zm-.7 7.8v5.9c0 .1.1.2.2.2h12.2c.1 0 .2-.1.2-.2v-5.9H5.7Zm2.6 1.6a1.3 1.3 0 1 1 0 2.6 1.3 1.3 0 0 1 0-2.6Zm7.4 0a1.3 1.3 0 1 1 0 2.6 1.3 1.3 0 0 1 0-2.6Z"
      />
    </svg>
  );
}
