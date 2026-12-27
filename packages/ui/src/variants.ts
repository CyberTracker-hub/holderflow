import { cva } from "class-variance-authority";
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/** Class helpers without "use client", so server components can call them. */
export const cn = (...inputs: ClassValue[]): string => twMerge(clsx(inputs));

/** Buttons have a clear ink edge and small corners. Primary is the one orange thing on a page. */
export const buttonStyles = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md border-2 font-semibold transition-[background-color,transform] active:translate-y-px disabled:cursor-not-allowed disabled:opacity-45 disabled:active:translate-y-0 select-none",
  {
    variants: {
      variant: {
        primary: "border-pine bg-signal text-pine shadow-[3px_3px_0_0_var(--color-pine)] hover:bg-[#ff7c40] active:shadow-[1px_1px_0_0_var(--color-pine)]",
        secondary: "border-pine bg-surface text-pine hover:bg-paper-2",
        ghost: "border-transparent text-muted hover:text-text hover:bg-paper-2",
        danger: "border-bad bg-surface text-bad hover:bg-bad/10",
      },
      size: { sm: "h-9 px-3.5 text-sm", md: "h-11 px-5 text-base", lg: "h-13 px-7 text-lg" },
    },
    defaultVariants: { variant: "primary", size: "md" },
  },
);
