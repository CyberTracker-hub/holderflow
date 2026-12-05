import { cva } from "class-variance-authority";
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/** Class helpers without "use client", so server components can call them. */
export const cn = (...inputs: ClassValue[]): string => twMerge(clsx(inputs));

export const buttonStyles = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 select-none",
  {
    variants: {
      variant: {
        primary: "bg-flow text-ink hover:bg-[#3df0b8] active:bg-[#00c98c]",
        secondary: "border border-line bg-surface text-text hover:border-muted/60",
        ghost: "text-muted hover:text-text hover:bg-surface",
        danger: "border border-bad/40 text-bad hover:bg-bad/10",
      },
      size: { sm: "h-8 px-3 text-sm", md: "h-10 px-4 text-base", lg: "h-12 px-6 text-base" },
    },
    defaultVariants: { variant: "primary", size: "md" },
  },
);
