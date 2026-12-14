import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "./utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-[12.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-zinc-500 disabled:pointer-events-none disabled:opacity-45 cursor-pointer",
  {
    variants: {
      variant: {
        default: "bg-[#18181B] text-zinc-100 border border-[#27272A] hover:bg-zinc-800 hover:border-zinc-700",
        primary: "bg-zinc-100 text-[#09090B] border border-zinc-100 font-semibold hover:bg-zinc-200",
        outline: "bg-transparent text-zinc-200 border border-[#27272A] hover:bg-[#18181B] hover:border-zinc-700",
        ghost: "bg-transparent border border-transparent text-zinc-400 hover:bg-[#18181B] hover:text-zinc-100",
        destructive: "bg-rose-500/10 text-rose-400 border border-rose-500/25 hover:bg-rose-500/20",
      },
      size: {
        default: "h-8 px-3 py-1.5",
        sm: "h-7 px-2.5 text-xs",
        lg: "h-10 px-4 text-sm",
        icon: "h-8 w-8 p-0",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return <Comp className={cn(buttonVariants({ variant, size, className }))} ref={ref} {...props} />;
  },
);
Button.displayName = "Button";

export { buttonVariants };
