import { cva } from "class-variance-authority";
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/** Class helpers without "use client", so server components can call them. */
export const cn = (...inputs: ClassValue[]): string => twMerge(clsx(inputs));

export const buttonStyles = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-45 select-none",
  {
    variants: {
      variant: {
        primary: "bg-flow text-white hover:bg-[#2f84b6] active:bg-[#27749f]",
        secondary: "border-2 border-line bg-surface text-sky hover:border-flow",
        ghost: "text-muted hover:text-text hover:bg-surface",
        danger: "border border-bad/40 text-bad hover:bg-bad/10",
      },
      size: { sm: "h-9 px-4 text-sm", md: "h-11 px-5 text-base", lg: "h-14 px-8 text-lg" },
    },
    defaultVariants: { variant: "primary", size: "md" },
  },
);
