import { Check } from "lucide-react";

export const ONBOARDING_STEPS = ["Verify Email", "Choose a Username", "Account type", "Connect wallet"] as const;

/**
 * Horizontal progress for the four steps after sign up. `current` is the zero based index into ONBOARDING_STEPS.
 * Done steps are a filled accent circle with a check, the current step a filled accent circle, later steps an
 * outlined circle. A thin line joins the circles. Labels are small and wrap to two lines on narrow phones.
 */
export function OnboardingStepper({ current }: { current: number }) {
  return (
    <ol aria-label="Progress" className="flex w-full max-w-[30rem]">
      {ONBOARDING_STEPS.map((name, i) => {
        const state = i < current ? "done" : i === current ? "current" : "todo";
        return (
          <li key={name} aria-current={state === "current" ? "step" : undefined} className="relative flex min-w-0 flex-1 flex-col items-center gap-1.5">
            {i < ONBOARDING_STEPS.length - 1 && <span className="absolute left-1/2 top-[0.5625rem] h-px w-full bg-border" aria-hidden />}
            <span
              className={`relative flex size-[1.125rem] items-center justify-center rounded-full border ${
                state === "todo" ? "border-border bg-bg" : "border-primary bg-primary text-primary-text"
              } ${state === "current" ? "ring-4 ring-primary/20" : ""}`}
              aria-hidden
            >
              {state === "done" && <Check className="size-3" strokeWidth={3} />}
            </span>
            <span className={`px-1 text-center text-[11px] leading-tight md:text-xs ${state === "current" ? "font-medium text-fg" : "text-muted"}`}>{name}</span>
            <span className="sr-only">{state === "done" ? "Completed" : state === "todo" ? "Not started" : "Current step"}</span>
          </li>
        );
      })}
    </ol>
  );
}
