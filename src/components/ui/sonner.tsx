import { Toaster as Sonner, toast } from "sonner";
import { useDevice } from "@/lib/device";

type ToasterProps = React.ComponentProps<typeof Sonner>;

// On the phone shell (below 768 px) toasts sit above the bottom tab bar and
// above a screen's ActionBar when one is up (--phone-actionbar-h), centred
// with 16 px margins, never over the tabs (Phase 1, 19 Dec 2026).
const PHONE_OFFSET = {
  bottom: "calc(var(--phone-tabbar-h) + var(--phone-actionbar-h, 0px) + 12px)",
  left: 16,
  right: 16,
};

// The app is light-only for now (a dark theme is authored but not switched on),
// so pin toasts to light — otherwise they follow the OS theme and render dark
// against the always-light UI.
const Toaster = ({ ...props }: ToasterProps) => {
  const { isPhoneLayout } = useDevice();
  const phone = isPhoneLayout ? { position: "bottom-center" as const, offset: PHONE_OFFSET, mobileOffset: PHONE_OFFSET } : {};
  return (
    <Sonner
      theme="light"
      className="toaster group"
      toastOptions={{
        classNames: {
          toast:
            "group toast group-[.toaster]:bg-background group-[.toaster]:text-foreground group-[.toaster]:border-border group-[.toaster]:shadow-lg",
          description: "group-[.toast]:text-muted-foreground",
          actionButton: "group-[.toast]:bg-primary group-[.toast]:text-primary-foreground",
          cancelButton: "group-[.toast]:bg-muted group-[.toast]:text-muted-foreground",
        },
      }}
      {...props}
      {...phone}
    />
  );
};

export { Toaster, toast };
